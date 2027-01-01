/**
 * Edges drawn through a group's border as one line (`GROUP_EDGES_THROUGH`).
 *
 * An edge that crosses a group's border is cut there for the layout, one
 * piece on each side of a port on the border (group-edges.ts on the server).
 * Such a port is a dot on most frames. On one that asks for no mark it is
 * nothing, and the pieces that meet there are one line: under the pointer, or
 * selected, they are drawn so together.
 */
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';

interface Piece {
    source?: unknown;
    target?: unknown;
    selected?: boolean;
    hoverFeedback?: boolean;
}
interface BorderPort {
    type?: string;
    parent?: { args?: Record<string, unknown> };
    incomingEdges?: Iterable<Piece>;
    outgoingEdges?: Iterable<Piece>;
}

/** Whether `end`, an end of a piece, is a place on a border that edges run through with no mark. */
export function runsThroughAt(end: unknown): end is BorderPort {
    const port = end as BorderPort | undefined;
    return port?.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY
        && port.parent?.args?.[WorkflowDiagramMetadata.GROUP_EDGES_THROUGH] === true;
}

/**
 * Whether `is` holds of `edge`, or of a piece it goes on as or comes from
 * through such a border. Two lines that share a last piece share nothing
 * else: each way is followed by itself.
 */
function alongLine(edge: Piece, is: (piece: Piece) => boolean): boolean {
    const any = (piece: Piece, forward: boolean): boolean => {
        const end = forward ? piece.target : piece.source;
        return runsThroughAt(end)
            && [...(forward ? end.outgoingEdges : end.incomingEdges) ?? []].some(next => is(next) || any(next, forward));
    };
    return is(edge) || any(edge, true) || any(edge, false);
}

export const lineIsHovered = (edge: unknown): boolean => alongLine(edge as Piece, piece => piece.hoverFeedback === true);
export const lineIsSelected = (edge: unknown): boolean => alongLine(edge as Piece, piece => piece.selected === true);
