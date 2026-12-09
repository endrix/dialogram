/**
 * The view follows a model that moves the drawing.
 *
 * A model that replaces the one drawn, in the same view, can be laid out
 * anew: an agent's edit through the diagram tools is (the server lays the
 * whole view out after it), and a reload after the source changed, an undo
 * or a redo can move nodes and add them too. The view used to keep its scroll
 * and zoom whatever moved, so the node the edit added, or the node the reader
 * was looking at, could land past the edge of the canvas.
 *
 * So the view follows, as little as it can:
 *
 * - It keeps in sight the nodes the reader saw whole before the model came,
 *   wherever the new model puts them, and what the model adds: a new node,
 *   and both ends of a new edge.
 * - When all of that is in sight already, nothing moves. That is the usual
 *   case: a run's overlay, a save, an edit where the reader is looking.
 * - Otherwise the view pans just far enough to bring it in, a margin inside
 *   the part of the canvas no overlay covers (the palette, the chat card).
 *   It zooms out only when that does not fit at the zoom there is, and never
 *   zooms in.
 * - It zooms out no further than the zoom from which the nodes' names are
 *   drawn (`NAME_ZOOM`), or than the zoom there is when that is already
 *   lower: the names the reader was reading stay. Past that, it brings in
 *   what was added alone (or, when nothing was added, the middle of what
 *   was seen), at the zoom that takes.
 *
 * Which models it follows is the caller's to say (`ViewFollow`): not the
 * first view of a view, nor a view navigated to, nor the answer to a toggle
 * (toggle-anchor.ts keeps the node pressed under the pointer), nor the answer
 * to the reader's own move of a node.
 *
 * The geometry here is plain, in the model's units and the canvas's pixels,
 * and tested alone.
 */
import { inject, injectable, optional } from 'inversify';
import { TYPES, limitViewport, type IActionHandler, type ViewerOptions } from '@eclipse-glsp/client';
import { ChangeBoundsOperation, type Action } from '@eclipse-glsp/protocol';
import { canvasInSight } from './canvas-in-sight';
import { overlaysOn } from './canvas-overlays';
import { FIT_MARGIN, largestFreeArea, type Rect } from './fit-geometry';
import { InitialViewportService } from './initial-viewport-service';
import { ToggleAnchor } from './toggle-anchor';
import { NAME_ZOOM } from './zoom-detail';

export type Point = { x: number; y: number };
export type FollowedViewport = { scroll: Point; zoom: number };

/**
 * What of a model the view follows: its nodes, each by its id, where it is
 * in the diagram; its edges, each by what it joins, with the nodes at its
 * two ends.
 */
export interface Drawing {
    nodes: ReadonlyMap<string, Rect>;
    /**
     * An edge by its source and target (`source→target`, numbered from the
     * second that joins the same two), not by its id: a producer may number
     * its edges, and an edge added before others would renumber them all.
     */
    edges: ReadonlyMap<string, readonly string[]>;
}

/** What an element is: the part of its type before the first colon (`node:task` is a node). */
function kindOf(type: unknown): string {
    return typeof type === 'string' ? type.split(':')[0] : '';
}

function finite(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The nodes and edges of a model. A node's place is its position and its
 * parents', up to the root (a node in a group, in a frame, in a
 * compartment); one with no size yet is not drawn and is left out. An edge's
 * ends are the nodes that hold the ports it joins.
 */
export function drawingOf(root: unknown): Drawing {
    const nodes = new Map<string, Rect>();
    const parents = new Map<string, string>();
    const kinds = new Map<string, string>();
    const edgeEnds: Array<{ source: string; target: string }> = [];
    const walk = (element: any, x: number, y: number, parent: string | undefined): void => {
        if (!element || typeof element !== 'object') {
            return;
        }
        const id = typeof element.id === 'string' ? element.id : undefined;
        const kind = kindOf(element.type);
        if (id !== undefined) {
            kinds.set(id, kind);
            if (parent !== undefined) {
                parents.set(id, parent);
            }
        }
        // The root's own place is the canvas's, not the drawing's.
        const left = element === root ? 0 : x + finite(element.position?.x);
        const top = element === root ? 0 : y + finite(element.position?.y);
        if (kind === 'node' && id !== undefined) {
            const width = finite(element.size?.width);
            const height = finite(element.size?.height);
            if (width > 0 && height > 0) {
                nodes.set(id, { x: left, y: top, width, height });
            }
        } else if (kind === 'edge' && typeof element.sourceId === 'string' && typeof element.targetId === 'string') {
            edgeEnds.push({ source: element.sourceId, target: element.targetId });
        }
        for (const child of element.children ?? []) {
            walk(child, left, top, id);
        }
    };
    walk(root, 0, 0, undefined);

    const nodeOf = (id: string): string | undefined => {
        for (let at: string | undefined = id, steps = 0; at !== undefined && steps < 64; at = parents.get(at), steps++) {
            if (kinds.get(at) === 'node' && nodes.has(at)) {
                return at;
            }
        }
        return undefined;
    };
    const edges = new Map<string, readonly string[]>();
    for (const { source, target } of edgeEnds) {
        const joins = `${source}→${target}`;
        let key = joins;
        for (let n = 2; edges.has(key); n++) {
            key = `${joins}#${n}`;
        }
        edges.set(key, [nodeOf(source), nodeOf(target)].filter((end): end is string => end !== undefined));
    }
    return { nodes, edges };
}

/** The union of boxes; nothing for none. */
export function unionOf(boxes: readonly Rect[]): Rect | undefined {
    if (boxes.length === 0) {
        return undefined;
    }
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const box of boxes) {
        left = Math.min(left, box.x);
        top = Math.min(top, box.y);
        right = Math.max(right, box.x + box.width);
        bottom = Math.max(bottom, box.y + box.height);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Within half a unit, as Sprotty's `almostEquals` reads a place. */
const SLACK = 0.5;

function inside(box: Rect, frame: Rect): boolean {
    return box.x >= frame.x - SLACK && box.y >= frame.y - SLACK
        && box.x + box.width <= frame.x + frame.width + SLACK
        && box.y + box.height <= frame.y + frame.height + SLACK;
}

/** The part of the diagram `area` (in the canvas's pixels) shows at `viewport`. */
export function seenThrough(area: Rect, viewport: FollowedViewport): Rect {
    return {
        x: viewport.scroll.x + area.x / viewport.zoom,
        y: viewport.scroll.y + area.y / viewport.zoom,
        width: area.width / viewport.zoom,
        height: area.height / viewport.zoom
    };
}

function sameBox(a: Rect, b: Rect): boolean {
    return Math.abs(a.x - b.x) < SLACK && Math.abs(a.y - b.y) < SLACK
        && Math.abs(a.width - b.width) < SLACK && Math.abs(a.height - b.height) < SLACK;
}

/**
 * Whether `after` adds a node or an edge to `before`, or moves or resizes a
 * node of it. What it takes away is not followed: nothing comes into sight.
 */
export function movedOrAdded(before: Drawing, after: Drawing): boolean {
    for (const [id, box] of after.nodes) {
        const was = before.nodes.get(id);
        if (!was || !sameBox(was, box)) {
            return true;
        }
    }
    for (const key of after.edges.keys()) {
        if (!before.edges.has(key)) {
            return true;
        }
    }
    return false;
}

/** What the view must keep in sight once `after` replaces `before`. */
export interface InSight {
    /** The nodes seen whole before, where they are now. */
    kept: Rect[];
    /** The nodes added, and the ends of the edges added. */
    added: Rect[];
}

export function keptInSight(before: Drawing, after: Drawing, seen: Rect): InSight {
    const kept: Rect[] = [];
    for (const [id, box] of before.nodes) {
        const now = after.nodes.get(id);
        if (now && inside(box, seen)) {
            kept.push(now);
        }
    }
    const addedIds = new Set<string>();
    for (const id of after.nodes.keys()) {
        if (!before.nodes.has(id)) {
            addedIds.add(id);
        }
    }
    for (const [key, ends] of after.edges) {
        if (!before.edges.has(key)) {
            ends.forEach(end => addedIds.add(end));
        }
    }
    const added = [...addedIds].map(id => after.nodes.get(id)).filter((box): box is Rect => box !== undefined);
    return { kept, added };
}

/**
 * `box` brought into `inner` (the canvas's pixels): at the zoom there is, or
 * lower if it does not fit, but not below `floor`; nothing when it would
 * have to go lower, unless `force`, which takes `floor` and centres what
 * does not fit. The zoom turns about the middle of `area`; then the view
 * pans, on each axis, only as far as it must.
 */
function bringIn(box: Rect, viewport: FollowedViewport, area: Rect, inner: Rect, floor: number, force: boolean): FollowedViewport | undefined {
    let zoom = Math.min(
        viewport.zoom,
        box.width > 0 ? inner.width / box.width : Infinity,
        box.height > 0 ? inner.height / box.height : Infinity
    );
    if (zoom < floor) {
        if (!force) {
            return undefined;
        }
        zoom = Math.min(viewport.zoom, floor);
    }
    const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    const pivot = { x: viewport.scroll.x + middle.x / viewport.zoom, y: viewport.scroll.y + middle.y / viewport.zoom };
    const along = (scroll: number, start: number, size: number, from: number, extent: number): number => {
        if (size * zoom > extent + SLACK) {
            return start + size / 2 - (from + extent / 2) / zoom;
        }
        const at = (start - scroll) * zoom;
        if (at < from) {
            return start - from / zoom;
        }
        if (at + size * zoom > from + extent) {
            return start + size - (from + extent) / zoom;
        }
        return scroll;
    };
    return {
        scroll: {
            x: along(pivot.x - middle.x / zoom, box.x, box.width, inner.x, inner.width),
            y: along(pivot.y - middle.y / zoom, box.y, box.height, inner.y, inner.height)
        },
        zoom
    };
}

export interface FollowInput {
    before: Drawing;
    after: Drawing;
    /** The view's, while `before` is drawn. */
    viewport: FollowedViewport;
    /** The part of the canvas the reader sees the drawing in, in the canvas's pixels. */
    area: Rect;
    /** The smallest zoom the view takes. */
    minZoom?: number;
    /** Room kept between what is brought in and the edge of `area`, in screen pixels. */
    margin?: number;
}

/**
 * The viewport that keeps in sight what the reader saw and what was added,
 * or nothing when it is all in sight at the viewport there is.
 */
export function followViewport(input: FollowInput): FollowedViewport | undefined {
    const { before, after, viewport, area } = input;
    if (!(viewport.zoom > 0) || !(area.width > 0) || !(area.height > 0)) {
        return undefined;
    }
    const seen = seenThrough(area, viewport);
    const { kept, added } = keptInSight(before, after, seen);
    if ([...kept, ...added].every(box => inside(box, seen))) {
        return undefined;
    }
    const margin = Math.max(0, Math.min(input.margin ?? FIT_MARGIN, area.width / 4, area.height / 4));
    const inner = { x: area.x + margin, y: area.y + margin, width: area.width - 2 * margin, height: area.height - 2 * margin };
    const minZoom = input.minZoom !== undefined && input.minZoom > 0 ? input.minZoom : 0;
    const floor = Math.max(minZoom, Math.min(viewport.zoom, NAME_ZOOM));
    const all = unionOf([...kept, ...added])!;
    const followed = bringIn(all, viewport, area, inner, floor, false)
        ?? bringIn(unionOf(added.length > 0 ? added : kept)!, viewport, area, inner, minZoom, true);
    if (!followed) {
        return undefined;
    }
    const same = Math.abs(followed.zoom - viewport.zoom) < 1e-6
        && Math.abs(followed.scroll.x - viewport.scroll.x) < SLACK / viewport.zoom
        && Math.abs(followed.scroll.y - viewport.scroll.y) < SLACK / viewport.zoom;
    return same ? undefined : followed;
}

/** How long the answer to the reader's own move is waited for: a large view takes a while to answer. */
export const OWN_MOVE_ANSWER_MS = 30_000;

type ViewportRoot = { type?: string; zoom?: number; scroll?: Point };

/**
 * Decides which models the view follows, and where to: called by the set
 * and update commands with the model drawn and the one replacing it, in the
 * same view (a view navigated to is not followed: it goes back where it was
 * left, or gets its first view).
 *
 * Not followed:
 * - a model while the view waits for its first view, which is its own;
 * - the answer to a toggle, which the toggle's anchor scrolls;
 * - the answer to the reader's own move or resize of a node (a
 *   `ChangeBoundsOperation`, which this hears): what the reader put
 *   somewhere stays where they put it, and so does the view, even with the
 *   node half off the canvas or a group grown past its edge.
 */
@injectable()
export class ViewFollow implements IActionHandler {
    @inject(TYPES.ViewerOptions) @optional()
    protected readonly viewerOptions?: ViewerOptions;

    @inject(InitialViewportService) @optional()
    protected readonly initialViewport?: InitialViewportService;

    @inject(ToggleAnchor) @optional()
    protected readonly anchor?: ToggleAnchor;

    /** When the reader last moved or resized something, until the model that answers it. */
    private ownMoveAt: number | undefined;

    handle(action: Action): void {
        if (action.kind === ChangeBoundsOperation.KIND) {
            this.ownMoveAt = Date.now();
        }
    }

    /**
     * Where the view goes when `newRoot` replaces `oldRoot` in the same view,
     * or nothing when it stays.
     */
    follow(oldRoot: unknown, newRoot: unknown): FollowedViewport | undefined {
        const ownMove = this.ownMoveAt;
        this.ownMoveAt = undefined;
        if (ownMove !== undefined && Date.now() - ownMove <= OWN_MOVE_ANSWER_MS) {
            return undefined;
        }
        const old = oldRoot as ViewportRoot | undefined;
        if (!old || old.type === 'NONE' || typeof old.zoom !== 'number' || !old.scroll) {
            return undefined;
        }
        if (this.initialViewport?.waiting() || this.anchor?.awaits(newRoot)) {
            return undefined;
        }
        const canvas = canvasInSight(oldRoot);
        if (!canvas) {
            return undefined;
        }
        const before = drawingOf(oldRoot);
        const after = drawingOf(newRoot);
        // A run's overlay, a save: nothing to bring in, and the overlays are not measured.
        if (!movedOrAdded(before, after)) {
            return undefined;
        }
        const area = largestFreeArea(canvas, overlaysOn(canvas)) ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
        const options = this.viewerOptions;
        const followed = followViewport({
            before,
            after,
            viewport: { scroll: { ...old.scroll }, zoom: old.zoom },
            area,
            minZoom: options?.zoomLimits?.min
        });
        if (!followed) {
            return undefined;
        }
        return limitViewport(followed, canvas, options?.horizontalScrollLimits, options?.verticalScrollLimits, options?.zoomLimits);
    }
}
