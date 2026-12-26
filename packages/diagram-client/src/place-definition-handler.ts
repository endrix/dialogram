/**
 * "Add to Diagram" from a catalog of definitions, in the diagram: the host
 * names the node (`PlaceDefinitionAction`), and the diagram sends the create
 * operation its palette would send, at a free place in sight
 * (`free-place.ts`), with the catalog's mark (`PLACED_FROM_CATALOG_ARG`). The
 * product's create handler does the rest, as for the palette. The diagram
 * also tells the host, at each model, what its view is
 * (`VIEW_STATE_MESSAGE`), which the host answers the catalog with.
 */
import { EditorContextService, TYPES, type IActionDispatcher, type IActionHandler } from '@eclipse-glsp/client';
import { CreateNodeOperation, SetViewportAction } from '@eclipse-glsp/protocol';
import {
    PLACED_FROM_CATALOG_ARG,
    PlaceDefinitionAction,
    VIEW_STATE_MESSAGE,
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes,
    readOnlyViewRefusal,
    type DiagramViewState
} from '@dialogram/shared';
import { inject, injectable } from 'inversify';
import { canvasInSight } from './canvas-in-sight';
import { overlaysOn } from './canvas-overlays';
import { largestFreeArea, overlaps, type Rect } from './fit-geometry';
import { freePlace, nodeSizeOf, revealing } from './free-place';
import { isReadOnlyView } from './read-only-view';
import { VscodeUi } from './vscode-ui';

type Shape = { type?: unknown; bounds?: Rect; children?: unknown[] };
type ViewRoot = Shape & {
    args?: Record<string, unknown>;
    scroll?: { x: number; y: number };
    zoom?: number;
};

function validBox(box: Rect | undefined): box is Rect {
    return !!box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0;
}

/** The boxes a new node must not cover: each element of the graph's top level that has a size (nodes, frames, containers), never a wire. */
export function takenBoxes(root: ViewRoot | undefined): Rect[] {
    const boxes: Rect[] = [];
    for (const child of (root?.children ?? []) as Shape[]) {
        const type = typeof child?.type === 'string' ? child.type : '';
        if (type.startsWith('edge') || type.includes(':edge') || !validBox(child?.bounds)) {
            continue;
        }
        boxes.push({ ...child.bounds! });
    }
    return boxes;
}

/** A box that frames other nodes, or stands for a port of the graph: never a node's size. */
function framesOrBoundary(shape: Shape, type: string): boolean {
    return type.startsWith('node:structure:') || type.startsWith('node:boundary:') || type === WorkflowDiagramTypes.NODE_GROUP
        || ((shape.children ?? []) as Shape[]).some(child => typeof child?.type === 'string' && child.type.startsWith('node:'));
}

/**
 * The boxes of the drawing's nodes, at any depth, for the size a new node is
 * taken to have: each `node:` element that frames no other node, never a
 * frame, a container, or a boundary port's node. Only their sizes are read.
 */
export function nodeBoxes(root: ViewRoot | undefined): Rect[] {
    const boxes: Rect[] = [];
    const visit = (shapes: unknown[] | undefined, depth: number): void => {
        for (const shape of (shapes ?? []) as Shape[]) {
            const type = typeof shape?.type === 'string' ? shape.type : '';
            if (!type.startsWith('node:') || depth > 32) {
                continue;
            }
            if (framesOrBoundary(shape, type)) {
                visit(shape.children, depth + 1);
            } else if (validBox(shape.bounds)) {
                boxes.push({ ...shape.bounds! });
            }
        }
    };
    visit(root?.children, 0);
    return boxes;
}

/** The part of the canvas in sight that the floating panels leave free, in the canvas's pixels; undefined before the canvas is measured. */
function freePixels(root: ViewRoot | undefined, covered: (canvas: Rect) => Rect[]): Rect | undefined {
    const canvas = canvasInSight(root);
    if (!canvas) {
        return undefined;
    }
    return largestFreeArea(canvas, covered({ x: 0, y: 0, width: canvas.width, height: canvas.height }))
        ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
}

function viewportOf(root: ViewRoot | undefined): { scroll: { x: number; y: number }; zoom: number } {
    return { scroll: root?.scroll ?? { x: 0, y: 0 }, zoom: root?.zoom && root.zoom > 0 ? root.zoom : 1 };
}

/** The part of the canvas in sight that the floating panels leave free, in the model's units; undefined before the canvas is measured. */
export function visibleArea(root: ViewRoot | undefined, covered: (canvas: Rect) => Rect[] = overlaysOn): Rect | undefined {
    const pixels = freePixels(root, covered);
    if (!pixels) {
        return undefined;
    }
    const { scroll, zoom } = viewportOf(root);
    return { x: scroll.x + pixels.x / zoom, y: scroll.y + pixels.y / zoom, width: pixels.width / zoom, height: pixels.height / zoom };
}

/** Where a node put on `root` from the catalog goes, and its size (`free-place.ts`); `pending`, places given that the model has not drawn yet, count as taken. */
export function placeOn(
    root: ViewRoot | undefined,
    covered?: (canvas: Rect) => Rect[],
    pending: readonly Rect[] = []
): { x: number; y: number } {
    return placeWithSize(root, covered, pending).at;
}

function placeWithSize(
    root: ViewRoot | undefined,
    covered: ((canvas: Rect) => Rect[]) | undefined,
    pending: readonly Rect[]
): { at: { x: number; y: number }; size: { width: number; height: number } } {
    const size = nodeSizeOf(nodeBoxes(root));
    return { at: freePlace(visibleArea(root, covered), [...takenBoxes(root), ...pending], size), size };
}

/** The viewport that shows a node of `size` placed at `at` on `root`, or undefined where it is in sight. */
export function revealPlace(
    root: ViewRoot | undefined,
    box: Rect,
    covered: (canvas: Rect) => Rect[] = overlaysOn
): { scroll: { x: number; y: number }; zoom: number } | undefined {
    const free = freePixels(root, covered);
    return free ? revealing(box, { ...viewportOf(root), free }) : undefined;
}

/** How long a place given is kept from the next press while the model does not draw the node there. */
export const PLACE_KEPT_MS = 30000;

/** The view the diagram draws, as the host is told it. */
export function viewStateOf(root: ViewRoot | undefined): DiagramViewState {
    const args = root?.args ?? {};
    const view = args['wf:workflowName'] ?? args[WorkflowDiagramMetadata.WORKFLOW_NAME];
    const sourceUri = args['sourceUri'];
    const workflowFile = args['wf:workflowFile'];
    return {
        ...(typeof sourceUri === 'string' && sourceUri !== '' ? { sourceUri } : {}),
        ...(typeof workflowFile === 'string' && workflowFile !== '' ? { workflowFile } : {}),
        ...(typeof view === 'string' && view !== '' ? { view } : {}),
        readOnly: isReadOnlyView(root)
    };
}

@injectable()
export class PlaceDefinitionActionHandler implements IActionHandler {
    @inject(EditorContextService)
    protected readonly editorContext!: EditorContextService;

    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    /** Says `text` to the person, as a notice of the host's. */
    protected tell(text: string): void {
        VscodeUi.instance.infoMessage(text);
    }

    /**
     * The places given to presses whose node the model does not show yet: two
     * presses before the first create comes back get a place each. A place
     * is kept until a model draws a box over it, or `PLACE_KEPT_MS`.
     */
    protected readonly given: Array<{ box: Rect; until: number }> = [];

    /** The covered parts of the canvas (the floating panels). */
    protected covered(canvas: Rect): Rect[] {
        return overlaysOn(canvas);
    }

    handle(action: unknown): void {
        if (!PlaceDefinitionAction.is(action)) {
            return;
        }
        const root = (this.editorContext as unknown as { modelRoot?: ViewRoot & { id?: string } }).modelRoot;
        // The view may have changed since the host was told of it.
        if (isReadOnlyView(root)) {
            this.tell(readOnlyViewRefusal(action.label));
            return;
        }
        const now = Date.now();
        const taken = takenBoxes(root);
        for (let index = this.given.length - 1; index >= 0; index--) {
            const kept = this.given[index];
            if (kept.until < now || taken.some(box => overlaps(box, kept.box))) {
                this.given.splice(index, 1);
            }
        }
        const covered = (canvas: Rect) => this.covered(canvas);
        const { at, size } = placeWithSize(root, covered, this.given.map(kept => kept.box));
        const box = { ...at, ...size };
        this.given.push({ box, until: now + PLACE_KEPT_MS });
        // A place out of sight (a view zoomed far in, or full) is shown: the view moves to it before it is drawn there.
        const shows = revealPlace(root, box, covered);
        if (shows && typeof root?.id === 'string') {
            void this.actionDispatcher.dispatch(SetViewportAction.create(root.id, shows, { animate: true }));
        }
        void this.actionDispatcher.dispatch(CreateNodeOperation.create(action.elementTypeId, {
            location: at,
            args: { ...action.args, [PLACED_FROM_CATALOG_ARG]: true }
        }));
    }
}

/** Tells the host, at each model, what the view is (`VIEW_STATE_MESSAGE`). */
@injectable()
export class ViewStateReporter {
    modelRootChanged(root: unknown): void {
        VscodeUi.instance.post({ type: VIEW_STATE_MESSAGE, payload: viewStateOf(root as ViewRoot) });
    }
}
