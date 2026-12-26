/**
 * Where a node put on the diagram without a pointer goes ("Add to Diagram"
 * from a catalog of definitions): a free place in the part of the canvas the
 * reader sees, never on another node.
 *
 * The rule: the place nearest the middle of the part of the canvas in sight
 * that the floating panels leave free (the largest such part, as Fit takes
 * it), on a grid of `GRID` model units, where the new node, a `GAP` around
 * it, covers no node, frame or container. Where no such place is in sight,
 * the place a `GAP` to the right of everything drawn, level with its top.
 * Where what is in sight is too small to hold the node (a view zoomed far
 * in), the places looked over are those around the middle of what is in
 * sight, as far out as three of the node's rooms. The node's size is the size of the
 * drawing's nodes (never a frame's or a container's), the median of their
 * widths and heights, or a task node's when there is none. A place not
 * wholly in sight is shown by moving the view (`revealing`). Plain geometry,
 * in the model's units, so that it is tested alone.
 */
import { overlaps, type Rect } from './fit-geometry';

/** The grid the place is on, in model units. */
export const GRID = 10;
/** The room kept around the new node, in model units. */
export const GAP = 30;
/** The size of a node when the drawing has none to measure. */
export const NODE_SIZE = { width: 150, height: 60 } as const;

/** The size a new node is taken to have: the median width and height of the drawing's nodes. */
export function nodeSizeOf(nodes: readonly Rect[]): { width: number; height: number } {
    if (nodes.length === 0) {
        return { ...NODE_SIZE };
    }
    const median = (values: number[]): number => {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)];
    };
    return { width: median(nodes.map(node => node.width)), height: median(nodes.map(node => node.height)) };
}

function onGrid(value: number): number {
    return Math.round(value / GRID) * GRID;
}

/**
 * The part of the canvas looked over for a place: what is in sight, or,
 * where that cannot hold the node, the area around its middle three of the
 * node's rooms (the node and its `GAP`) wide and high.
 */
function lookedOver(visible: Rect, size: { width: number; height: number }): Rect | undefined {
    if (![visible.x, visible.y, visible.width, visible.height].every(Number.isFinite) || visible.width <= 0 || visible.height <= 0) {
        return undefined;
    }
    if (visible.width >= size.width && visible.height >= size.height) {
        return visible;
    }
    const width = Math.max(visible.width, 3 * (size.width + 2 * GAP));
    const height = Math.max(visible.height, 3 * (size.height + 2 * GAP));
    return { x: visible.x + (visible.width - width) / 2, y: visible.y + (visible.height - height) / 2, width, height };
}

/**
 * The viewport that shows `box` (a place given, in model units), or
 * undefined where it is wholly in sight already. `free` is the part of the
 * canvas the floating panels leave free, in the canvas's pixels; the view
 * is scrolled to put the box in its middle, at the zoom it has, or zoomed
 * out only as far as the box and a `GAP` around it need.
 */
export function revealing(
    box: Rect,
    view: { scroll: { x: number; y: number }; zoom: number; free: Rect }
): { scroll: { x: number; y: number }; zoom: number } | undefined {
    const { scroll, zoom, free } = view;
    if (!(zoom > 0) || !(free.width > 0) || !(free.height > 0)) {
        return undefined;
    }
    const inSight = { x: scroll.x + free.x / zoom, y: scroll.y + free.y / zoom, width: free.width / zoom, height: free.height / zoom };
    if (box.x >= inSight.x && box.y >= inSight.y
        && box.x + box.width <= inSight.x + inSight.width && box.y + box.height <= inSight.y + inSight.height) {
        return undefined;
    }
    const fits = Math.min(free.width / (box.width + 2 * GAP), free.height / (box.height + 2 * GAP));
    const shown = Math.min(zoom, fits);
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return {
        scroll: { x: middle.x - (free.x + free.width / 2) / shown, y: middle.y - (free.y + free.height / 2) / shown },
        zoom: shown
    };
}

/**
 * The top-left corner of a free place for a node of `size` in `visible` (the
 * part of the canvas in sight, in model units), clear of every box of
 * `taken` by `GAP`; else the place to the right of them all.
 */
export function freePlace(
    visible: Rect | undefined,
    taken: readonly Rect[],
    size: { width: number; height: number }
): { x: number; y: number } {
    const clear = (x: number, y: number): boolean => {
        const room: Rect = { x: x - GAP, y: y - GAP, width: size.width + 2 * GAP, height: size.height + 2 * GAP };
        return !taken.some(box => overlaps(room, box));
    };
    const area = visible ? lookedOver(visible, size) : undefined;
    if (area) {
        const centreX = area.x + (area.width - size.width) / 2;
        const centreY = area.y + (area.height - size.height) / 2;
        // The grid's step grows with what is in sight, so that a canvas zoomed far out is looked over in as many steps.
        const step = Math.max(GRID, onGrid(Math.max(area.width, area.height) / 60));
        const candidates: Array<{ x: number; y: number; distance: number }> = [];
        const left = Math.ceil(area.x / step) * step;
        const top = Math.ceil(area.y / step) * step;
        for (let x = left; x + size.width <= area.x + area.width; x += step) {
            for (let y = top; y + size.height <= area.y + area.height; y += step) {
                candidates.push({ x, y, distance: Math.hypot(x - centreX, y - centreY) });
            }
        }
        candidates.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x);
        const found = candidates.find(candidate => clear(candidate.x, candidate.y));
        if (found) {
            return { x: found.x, y: found.y };
        }
    }
    if (taken.length === 0) {
        // Nothing drawn and nothing in sight: a margin in, never the origin itself.
        return { x: onGrid((visible?.x ?? 0) + GAP), y: onGrid((visible?.y ?? 0) + GAP) };
    }
    const right = Math.max(...taken.map(box => box.x + box.width));
    const topmost = Math.min(...taken.map(box => box.y));
    return { x: onGrid(right + GAP * 2), y: onGrid(topmost) };
}
