/**
 * A Fit or Center that frames the whole drawing, whatever is selected.
 *
 * An action that names no element frames the selection where there is one
 * (the client's `viewportContentBounds`), as sprotty does, and as the
 * palette's Fit does. Some fits mean the whole drawing: the first view of a
 * view, which a selection can reach first (a product's cursor sync selects as
 * the diagram opens); the full draw of an export or a picture, which fits
 * everything into the grown canvas so that sprotty draws it; and the fit
 * after a layout preview, which shows the new layout. Without this mark each
 * of them frames only the selection.
 *
 * The mark is a field of the action, so it crosses from the server to the
 * client with it.
 */
export interface WholeDrawing {
    wholeDrawing: true;
}

/** `action`, framing the whole drawing whatever is selected ({@link WholeDrawing}). */
export function ofWholeDrawing<A extends object>(action: A): A & WholeDrawing {
    return { ...action, wholeDrawing: true };
}

/** Whether `action` frames the whole drawing whatever is selected ({@link WholeDrawing}). */
export function framesWholeDrawing(action: unknown): boolean {
    return typeof action === 'object' && action !== null && (action as Partial<WholeDrawing>).wholeDrawing === true;
}
