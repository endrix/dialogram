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
import { CreateNodeOperation } from '@eclipse-glsp/protocol';
import {
    PLACED_FROM_CATALOG_ARG,
    PlaceDefinitionAction,
    VIEW_STATE_MESSAGE,
    WorkflowDiagramMetadata,
    readOnlyViewRefusal,
    type DiagramViewState
} from '@dialogram/shared';
import { inject, injectable } from 'inversify';
import { canvasInSight } from './canvas-in-sight';
import { overlaysOn } from './canvas-overlays';
import { largestFreeArea, type Rect } from './fit-geometry';
import { freePlace, nodeSizeOf } from './free-place';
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

/** The part of the canvas in sight that the floating panels leave free, in the model's units; undefined before the canvas is measured. */
export function visibleArea(root: ViewRoot | undefined, covered: (canvas: Rect) => Rect[] = overlaysOn): Rect | undefined {
    const canvas = canvasInSight(root);
    const zoom = root?.zoom && root.zoom > 0 ? root.zoom : 1;
    const scroll = root?.scroll ?? { x: 0, y: 0 };
    if (!canvas) {
        return undefined;
    }
    const pixels = largestFreeArea(canvas, covered({ x: 0, y: 0, width: canvas.width, height: canvas.height }))
        ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
    return { x: scroll.x + pixels.x / zoom, y: scroll.y + pixels.y / zoom, width: pixels.width / zoom, height: pixels.height / zoom };
}

/** Where a node put on `root` from the catalog goes (`free-place.ts`). */
export function placeOn(root: ViewRoot | undefined, covered?: (canvas: Rect) => Rect[]): { x: number; y: number } {
    const taken = takenBoxes(root);
    return freePlace(visibleArea(root, covered), taken, nodeSizeOf(taken));
}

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

    handle(action: unknown): void {
        if (!PlaceDefinitionAction.is(action)) {
            return;
        }
        const root = (this.editorContext as unknown as { modelRoot?: ViewRoot }).modelRoot;
        // The view may have changed since the host was told of it.
        if (isReadOnlyView(root)) {
            this.tell(readOnlyViewRefusal(action.label));
            return;
        }
        const location = placeOn(root);
        void this.actionDispatcher.dispatch(CreateNodeOperation.create(action.elementTypeId, {
            location,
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
