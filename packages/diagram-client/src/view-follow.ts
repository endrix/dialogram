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
 * - It keeps in sight the nodes the reader saw before the model came (those
 *   with their middle on the canvas), wherever the new model puts them, and
 *   what the model adds: a new node, and both ends of a new edge. A node
 *   beside an overlay (the palette button) or under one (the chat card)
 *   counts too.
 * - When all of that is still in sight as it was, nothing moves: a node seen
 *   whole clear of the overlays is still whole there, one seen in part still
 *   has its middle there, and one that was beside or under an overlay is
 *   still on the canvas as it was (whole, or its middle). That is the usual
 *   case: a run's overlay, a save, an edit where the reader is looking. A
 *   node left under the chat card does not move the view at every edit.
 * - Otherwise it brings all of it in, a margin inside the part of the canvas
 *   no overlay covers (the palette, the chat card), so that no node it keeps
 *   ends up under an overlay. When that fits at the zoom there is, the view
 *   pans just far enough. It zooms out only when it does not fit, and never
 *   zooms in.
 * - When it zooms out, it centres what it keeps in sight in that part of the
 *   canvas, as Fit does. The view moves anyway then, and the shortest move
 *   left the drawing against one edge with the room on the other side.
 * - It never zooms out further than the zoom from which the nodes' names
 *   are drawn (`NAME_ZOOM`), or than the zoom there is when that is already
 *   lower: the names the reader was reading stay. When what it keeps in
 *   sight does not fit at that zoom, it leaves out the nodes that were
 *   beside or under an overlay; when that does not fit either, it brings in
 *   what was added alone; then the added node nearest the view; and when
 *   nothing was added, the middle of what was seen.
 *
 * Which models it follows is the caller's to say (`ViewFollow`): not the
 * first view of a view, nor a view navigated to, nor the answer to a toggle
 * (toggle-anchor.ts keeps the node pressed under the pointer), nor what the
 * reader's own move of a node changes.
 *
 * The geometry here is plain, in the model's units and the canvas's pixels,
 * and tested alone.
 */
import { inject, injectable, optional } from 'inversify';
import { TYPES, limitViewport, type IActionHandler, type ViewerOptions } from '@eclipse-glsp/client';
import { ChangeBoundsOperation, type Action } from '@eclipse-glsp/protocol';
import { canvasInSight } from './canvas-in-sight';
import { overlaysOn } from './canvas-overlays';
import { DiagramSurfaceHost } from './diagram-surface-host';
import { FIT_MARGIN, largestFreeArea, viewportCentredIn, type Rect } from './fit-geometry';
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

/** `drawing` without the nodes `left` names (and the edges that end on one). */
export function withoutNodes(drawing: Drawing, left: ReadonlySet<string>): Drawing {
    if (left.size === 0) {
        return drawing;
    }
    const nodes = new Map([...drawing.nodes].filter(([id]) => !left.has(id)));
    const edges = new Map([...drawing.edges].filter(([, ends]) => !ends.some(end => left.has(end))));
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

/** Two zooms closer than this are the same zoom. */
const ZOOM_SLACK = 1e-6;

/** Whether the middle of `box` is in `frame`: more of it seen than not. */
function middleIn(box: Rect, frame: Rect): boolean {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    return x >= frame.x - SLACK && y >= frame.y - SLACK && x <= frame.x + frame.width + SLACK && y <= frame.y + frame.height + SLACK;
}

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

/** A node the reader saw: where it is now, and how it was seen. */
export interface Kept {
    box: Rect;
    /**
     * Seen whole: clear of the overlays when it was `clear`, on the canvas
     * when not.
     */
    whole: boolean;
    /**
     * Its middle clear of the overlays. When not, it was on the canvas beside
     * an overlay or under one.
     */
    clear: boolean;
}

/** What the view must keep in sight once `after` replaces `before`. */
export interface InSight {
    /**
     * The nodes seen before, where they are now: those whose middle was on
     * the canvas. A node's box can be larger than what its view draws (a
     * boundary's box holds room for its name), so a node drawn whole at the
     * edge may have its box cut.
     */
    kept: Kept[];
    /** The nodes added, and the ends of the edges added. */
    added: Rect[];
}

/**
 * What the view keeps in sight, `seen` being the part of the diagram clear of
 * the overlays and `onCanvas` the part the whole canvas shows (`seen` when
 * there are no overlays).
 */
export function keptInSight(before: Drawing, after: Drawing, seen: Rect, onCanvas: Rect = seen): InSight {
    const kept: Kept[] = [];
    for (const [id, box] of before.nodes) {
        const now = after.nodes.get(id);
        if (now && middleIn(box, onCanvas)) {
            const clear = middleIn(box, seen);
            kept.push({ box: now, whole: inside(box, clear ? seen : onCanvas), clear });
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
 * have to go lower, unless `force`, which takes `floor`.
 *
 * At the zoom there is, the view pans, on each axis, only as far as it
 * must, and centres what does not fit. At a lower zoom, `box` is centred in
 * `inner` on both axes, as Fit centres the drawing: the view moves anyway,
 * and a pan as short as it can be would leave `box` against one edge, with
 * the room the zoom made on the other side.
 */
function bringIn(box: Rect, viewport: FollowedViewport, inner: Rect, floor: number, force: boolean): FollowedViewport | undefined {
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
    if (viewport.zoom - zoom >= ZOOM_SLACK) {
        return viewportCentredIn(box, inner, zoom);
    }
    // Lower by less than the slack: the zoom there is.
    zoom = viewport.zoom;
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
            x: along(viewport.scroll.x, box.x, box.width, inner.x, inner.width),
            y: along(viewport.scroll.y, box.y, box.height, inner.y, inner.height)
        },
        zoom
    };
}

/** Those of `boxes` not in sight; all of them when every one is. */
function outOfSight(boxes: readonly Rect[], seen: Rect): readonly Rect[] {
    const out = boxes.filter(box => !inside(box, seen));
    return out.length > 0 ? out : boxes;
}

/** Of `boxes` (one at least), the one whose middle is nearest the middle of `seen`. */
function nearest(boxes: readonly Rect[], seen: Rect): Rect {
    const middle = (box: Rect) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    const to = middle(seen);
    const distance = (box: Rect) => Math.hypot(middle(box).x - to.x, middle(box).y - to.y);
    return boxes.reduce((best, box) => (distance(box) < distance(best) ? box : best));
}

export interface FollowInput {
    before: Drawing;
    after: Drawing;
    /** The view's, while `before` is drawn. */
    viewport: FollowedViewport;
    /**
     * The part of the canvas the reader sees the drawing in, clear of the
     * overlays, in the canvas's pixels.
     */
    area: Rect;
    /** The whole canvas, in its own pixels; `area` when not given. */
    canvas?: Rect;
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
    const onCanvas = input.canvas && input.canvas.width > 0 && input.canvas.height > 0 ? seenThrough(input.canvas, viewport) : seen;
    const { kept: keptNodes, added } = keptInSight(before, after, seen, onCanvas);
    // Still seen as it was, and all that was added in sight: the view stays.
    const asItWas = (node: Kept): boolean => {
        const frame = node.clear ? seen : onCanvas;
        return node.whole ? inside(node.box, frame) : middleIn(node.box, frame);
    };
    if (keptNodes.every(asItWas) && added.every(box => inside(box, seen))) {
        return undefined;
    }
    const kept = keptNodes.map(node => node.box);
    const clearKept = keptNodes.filter(node => node.clear).map(node => node.box);
    const margin = Math.max(0, Math.min(input.margin ?? FIT_MARGIN, area.width / 4, area.height / 4));
    const inner = { x: area.x + margin, y: area.y + margin, width: area.width - 2 * margin, height: area.height - 2 * margin };
    const minZoom = input.minZoom !== undefined && input.minZoom > 0 ? input.minZoom : 0;
    const floor = Math.max(minZoom, Math.min(viewport.zoom, NAME_ZOOM));
    // What was beside or under an overlay is left out first, then what was seen.
    const followed = bringIn(unionOf([...kept, ...added])!, viewport, inner, floor, false)
        ?? (clearKept.length < kept.length && clearKept.length + added.length > 0
            ? bringIn(unionOf([...clearKept, ...added])!, viewport, inner, floor, false)
            : undefined)
        ?? (added.length > 0 ? bringIn(unionOf(added)!, viewport, inner, floor, false) : undefined)
        ?? bringIn(added.length > 0 ? nearest(outOfSight(added, seen), seen) : unionOf(clearKept.length > 0 ? clearKept : kept)!, viewport, inner, floor, true);
    if (!followed) {
        return undefined;
    }
    const same = Math.abs(followed.zoom - viewport.zoom) < ZOOM_SLACK
        && Math.abs(followed.scroll.x - viewport.scroll.x) < SLACK / viewport.zoom
        && Math.abs(followed.scroll.y - viewport.scroll.y) < SLACK / viewport.zoom;
    return same ? undefined : followed;
}

/** How long the answer to the reader's own move is waited for: a large view takes a while to answer. */
export const OWN_MOVE_ANSWER_MS = 30_000;

/** A move or resize of the reader's own, until the model that answers it. */
interface OwnMove {
    /** The elements moved or resized, and where each was asked to go, in its parent. */
    wanted: Map<string, Point | undefined>;
    at: number;
}

/** The ids of `ids`' elements in `root` and of every element that holds one. */
function withHolders(root: unknown, ids: Iterable<string>): Set<string> {
    const parents = new Map<string, string>();
    const walk = (element: any, parent: string | undefined): void => {
        if (!element || typeof element !== 'object') {
            return;
        }
        const id = typeof element.id === 'string' ? element.id : undefined;
        if (id !== undefined && parent !== undefined) {
            parents.set(id, parent);
        }
        for (const child of element.children ?? []) {
            walk(child, id);
        }
    };
    walk(root, undefined);
    const held = new Set<string>();
    for (const id of ids) {
        for (let at: string | undefined = id, steps = 0; at !== undefined && steps < 64; at = parents.get(at), steps++) {
            held.add(at);
        }
    }
    return held;
}

/** Whether `root` puts every element `move` names where the reader asked it to go: the move's answer. */
function answers(root: any, move: OwnMove): boolean {
    for (const [id, wanted] of move.wanted) {
        const element = root?.index?.getById?.(id);
        if (!element) {
            return false;
        }
        if (wanted && (Math.abs(finite(element.position?.x) - wanted.x) > SLACK || Math.abs(finite(element.position?.y) - wanted.y) > SLACK)) {
            return false;
        }
    }
    return true;
}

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
 * - what the reader's own move or resize of a node changes (a
 *   `ChangeBoundsOperation`, which this hears): the nodes moved and those
 *   that hold them (a group grown to fit) are left out of what the view
 *   follows until the model that answers the move, included. What the
 *   reader put somewhere stays where they put it, and so does the view,
 *   even with the node half off the canvas or a group grown past its edge.
 *   Another model in between (a run's overlay, an agent's edit) is followed
 *   for the rest.
 */
@injectable()
export class ViewFollow implements IActionHandler {
    @inject(TYPES.ViewerOptions) @optional()
    protected readonly viewerOptions?: ViewerOptions;

    @inject(InitialViewportService) @optional()
    protected readonly initialViewport?: InitialViewportService;

    @inject(ToggleAnchor) @optional()
    protected readonly anchor?: ToggleAnchor;

    @inject(DiagramSurfaceHost) @optional()
    protected readonly surfaceHost?: DiagramSurfaceHost;

    /** The reader's last move or resize, until the model that answers it. */
    private ownMove: OwnMove | undefined;

    handle(action: Action): void {
        if (ChangeBoundsOperation.is(action)) {
            const wanted = new Map<string, Point | undefined>();
            for (const bounds of action.newBounds ?? []) {
                wanted.set(bounds.elementId, bounds.newPosition ? { x: bounds.newPosition.x, y: bounds.newPosition.y } : undefined);
            }
            this.ownMove = { wanted, at: Date.now() };
        }
    }

    /**
     * Where the view goes when `newRoot` replaces `oldRoot` in the same view,
     * or nothing when it stays.
     */
    follow(oldRoot: unknown, newRoot: unknown): FollowedViewport | undefined {
        let moved: ReadonlySet<string> = new Set();
        const ownMove = this.ownMove;
        if (ownMove && Date.now() - ownMove.at > OWN_MOVE_ANSWER_MS) {
            this.ownMove = undefined;
        } else if (ownMove) {
            moved = new Set([...withHolders(oldRoot, ownMove.wanted.keys()), ...withHolders(newRoot, ownMove.wanted.keys())]);
            if (answers(newRoot, ownMove)) {
                this.ownMove = undefined;
            }
        }
        const old = oldRoot as ViewportRoot | undefined;
        if (!old || oldRoot === newRoot || old.type === 'NONE' || typeof old.zoom !== 'number' || !old.scroll) {
            return undefined;
        }
        if (this.initialViewport?.waiting() || this.anchor?.awaits(newRoot) || this.surfaceHost?.ownView()) {
            return undefined;
        }
        const canvas = canvasInSight(oldRoot);
        if (!canvas) {
            return undefined;
        }
        const before = withoutNodes(drawingOf(oldRoot), moved);
        const after = withoutNodes(drawingOf(newRoot), moved);
        // A run's overlay, a save: nothing to bring in, and the overlays are not measured.
        if (!movedOrAdded(before, after)) {
            return undefined;
        }
        const whole = { x: 0, y: 0, width: canvas.width, height: canvas.height };
        const area = largestFreeArea(canvas, overlaysOn(canvas)) ?? whole;
        const options = this.viewerOptions;
        const followed = followViewport({
            before,
            after,
            viewport: { scroll: { ...old.scroll }, zoom: old.zoom },
            area,
            canvas: whole,
            minZoom: options?.zoomLimits?.min
        });
        if (!followed) {
            return undefined;
        }
        return limitViewport(followed, canvas, options?.horizontalScrollLimits, options?.verticalScrollLimits, options?.zoomLimits);
    }
}
