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
 * The node's size is the size of the drawing's nodes, the median of their
 * widths and heights, or a task node's when there is none. Plain geometry,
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
    if (visible && visible.width >= size.width && visible.height >= size.height) {
        const centreX = visible.x + (visible.width - size.width) / 2;
        const centreY = visible.y + (visible.height - size.height) / 2;
        // The grid's step grows with what is in sight, so that a canvas zoomed far out is looked over in as many steps.
        const step = Math.max(GRID, onGrid(Math.max(visible.width, visible.height) / 60));
        const candidates: Array<{ x: number; y: number; distance: number }> = [];
        const left = Math.ceil(visible.x / step) * step;
        const top = Math.ceil(visible.y / step) * step;
        for (let x = left; x + size.width <= visible.x + visible.width; x += step) {
            for (let y = top; y + size.height <= visible.y + visible.height; y += step) {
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
