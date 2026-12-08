/**
 * The canvas a diagram is drawn on, kept across a `SetModelAction`.
 *
 * A `SetModelAction` (a reload, each step of a run's overlay, an edit of the
 * agent chat) makes a new root, and its canvas is not measured (-1 × -1)
 * until Sprotty's `InitializeCanvasBounds` comes back after the first render
 * of it. Sprotty's `ShapeView.isVisible` holds a node against that canvas,
 * so that first render left out every node, and the diagram flashed to its
 * wires alone for 20 ms to 250 ms (a wire is drawn while the canvas is not
 * known, `routeInView`). The webview is the same size across the set: the
 * canvas it was last measured at is the one to hold a node against until
 * the new root has its own. A canvas measured at 0 × 0 (a webview measured
 * while hidden) counts as none: a node is not held against it, as a wire
 * is not.
 *
 * Copying the canvas into the new root's `canvasBounds` would not do: the
 * set command blocks every action until an `InitializeCanvasBounds`, which
 * Sprotty only sends for a root whose canvas is not measured.
 */
export const LAST_MEASURED_CANVAS = 'dialogram:lastMeasuredCanvas';

type Box = { x: number; y: number; width: number; height: number };
type CanvasRoot = { canvasBounds?: Box; [LAST_MEASURED_CANVAS]?: Box };
type Framed = { parent?: unknown; localToParent?: (box: Box) => Box };

function measured(canvas: Box | undefined): Box | undefined {
    return canvas && canvas.width > 0 && canvas.height > 0 ? canvas : undefined;
}

/**
 * The canvas a root is drawn on: its own once measured, else the one the
 * root before it was measured at (for an editor's first model, the empty
 * one it starts with, if that was measured), else none.
 */
export function canvasInSight(root: unknown): Box | undefined {
    const known = root as CanvasRoot | undefined;
    return measured(known?.canvasBounds) ?? measured(known?.[LAST_MEASURED_CANVAS]);
}

/** On a set: the new root keeps the canvas the root it replaces was drawn on. */
export function carryMeasuredCanvas(previousRoot: unknown, newRoot: unknown): void {
    const canvas = canvasInSight(previousRoot);
    if (canvas && newRoot && typeof newRoot === 'object') {
        (newRoot as CanvasRoot)[LAST_MEASURED_CANVAS] = { ...canvas };
    }
}

/**
 * A box in the frame of `parent`, carried up through it and its ancestors
 * to the canvas (the root's step applies the scroll and the zoom), as
 * Sprotty's `getAbsoluteBounds` carries it.
 */
export function boxOnCanvas(box: Box, parent: unknown): Box {
    let on = box;
    let frame = parent as Framed | undefined;
    while (frame) {
        if (typeof frame.localToParent === 'function') {
            on = frame.localToParent(on);
        }
        frame = frame.parent as Framed | undefined;
    }
    return on;
}

/**
 * Whether a node is in sight, for a view to leave out one that is not:
 * Sprotty's `isVisible`, held against `canvasInSight`. While no canvas was
 * ever measured (-1 × -1, nothing carried), a node is left out, as Sprotty
 * leaves it, so a large graph's first render still draws nothing; with a
 * canvas measured at 0 × 0 and nothing carried, it is drawn, as a wire is.
 * The hidden render, which measures, draws every node.
 */
export function shapeInView(node: unknown, context: { targetKind?: string } | undefined): boolean {
    if (context?.targetKind === 'hidden') {
        return true;
    }
    const shape = node as { bounds?: Box; parent?: unknown; root?: unknown };
    const bounds = shape.bounds;
    if (!bounds || !(bounds.width >= 0) || !(bounds.height >= 0)) {
        return true;
    }
    const own = (shape.root as CanvasRoot | undefined)?.canvasBounds;
    const neverMeasured = !!own && (own.width < 0 || own.height < 0);
    const canvas = canvasInSight(shape.root) ?? (neverMeasured ? own : undefined);
    if (!canvas) {
        return true;
    }
    const box = boxOnCanvas(bounds, shape.parent);
    return box.x <= canvas.width && box.x + box.width >= 0 && box.y <= canvas.height && box.y + box.height >= 0;
}
