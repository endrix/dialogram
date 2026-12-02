/**
 * How much text the diagram draws at the zoom it is looked at.
 *
 * Zoomed out, a view of a few hundred nodes is a page of text too small to
 * read, and drawing it is most of what the browser does on every pan and
 * zoom step. So the text comes in by level, as in the mlir-viewer:
 *
 * - `far`, below {@link NAME_ZOOM}: no text on the nodes, only their boxes,
 *   ports and wires (a group's frame keeps its title, the structure of the
 *   view);
 * - `mid`, up to {@link DETAIL_ZOOM}: each node's name (its header, a
 *   boundary's name, a symbol's caption and operator) and the pills a run
 *   puts on the edges (a queue's depth, the open button);
 * - `near`, from {@link DETAIL_ZOOM}: everything, the ports' names, the type
 *   under a node and a structure's condition line, its badges, what a wire
 *   carries and its bits.
 *
 * Text a product's own views draw is tagged {@link ZOOM_TEXT_CLASSES}: a
 * name `zoom-name`, a detail `zoom-detail`.
 *
 * The root says which (`detail-far`, `detail-mid`, `detail-near` on the
 * diagram's svg, from `DetailGraphView`) and the stylesheet hides the rest
 * (`display: none`, so the browser neither lays it out nor paints it). Only
 * the diagram on screen:
 * the hidden render the client measures sizes in draws everything, and so
 * does an export (svg-export.ts lifts the class while it copies).
 */
import type { VNode } from 'snabbdom';

/** The zoom from which the nodes' names are drawn. */
export const NAME_ZOOM = 0.5;

/** The zoom from which everything is drawn: the ports' names and the rest. */
export const DETAIL_ZOOM = 0.8;

export type DetailLevel = 'far' | 'mid' | 'near';

/**
 * The classes a product puts on text its own views draw: `name`, drawn from
 * {@link NAME_ZOOM} (what a node is called); `detail`, drawn only from
 * {@link DETAIL_ZOOM} (an expression, a reset value, anything a reader
 * zooms in for).
 */
export const ZOOM_TEXT_CLASSES = {
    name: 'zoom-name',
    detail: 'zoom-detail'
} as const;

/** The classes the diagram's svg carries, one per level. */
export const DETAIL_CLASSES: Readonly<Record<DetailLevel, string>> = {
    far: 'detail-far',
    mid: 'detail-mid',
    near: 'detail-near'
};

/** The level of detail at `zoom`; everything when the zoom is not known. */
export function detailLevel(zoom: unknown): DetailLevel {
    if (typeof zoom !== 'number' || !Number.isFinite(zoom)) {
        return 'near';
    }
    return zoom < NAME_ZOOM ? 'far' : zoom < DETAIL_ZOOM ? 'mid' : 'near';
}

/**
 * `vnode` (the diagram's svg) with the class of the level at `zoom`. Only on
 * screen: a hidden render measures what it draws, and must draw everything.
 */
export function markDetail(vnode: VNode | undefined, zoom: unknown, targetKind: string | undefined): VNode | undefined {
    if (!vnode || targetKind !== 'main') {
        return vnode;
    }
    const level = detailLevel(zoom);
    const data = (vnode.data ??= {});
    const classes = { ...(data.class ?? {}) };
    for (const [each, name] of Object.entries(DETAIL_CLASSES)) {
        classes[name] = each === level;
    }
    data.class = classes;
    return vnode;
}

/** Set while a full-detail export draws the diagram (svg-export-command.ts). */
let everything = false;

/**
 * Whether the diagram is being drawn for a full-detail export, whatever the
 * zoom. A product whose own views leave things out below a zoom (ports, a
 * body table, an edge's labels: a render budget the stylesheet cannot lift)
 * draws them while this is true.
 */
export function drawsEverything(): boolean {
    return everything;
}

/** What {@link drawsEverything} answers: set and cleared by the export alone. */
export function setDrawsEverything(on: boolean): void {
    everything = on;
}

/** The detail classes `element` carries, taken off while `body` runs and put back after: an export draws everything. */
export function withFullDetail<T>(element: { classList?: DOMTokenList } | null | undefined, body: () => T): T {
    const list = element?.classList;
    const lifted = list ? Object.values(DETAIL_CLASSES).filter(name => list.contains(name)) : [];
    lifted.forEach(name => list!.remove(name));
    try {
        return body();
    } finally {
        lifted.forEach(name => list!.add(name));
    }
}
