/**
 * What of a graph could not be drawn, for the words a person reads.
 *
 * A producer's graph can be refused whole (two elements of one id, a node
 * without a list of ports) or in part (a connection whose end is no element
 * of the graph). The server says it where every other fault of a graph is
 * said: the card over an empty canvas, the bar over the last graph drawn,
 * the chip over a graph with something left out, and the host's problems.
 * A product that knows more of its producer gives the sentence
 * (the server's `graphProblem` option); the platform's is plain.
 */

/** An element of the graph a problem is about, as its producer gave it. */
export interface GraphProblemPart {
    kind: 'node' | 'port' | 'connection' | 'group';
    id: string;
    /** What the diagram calls it: a node's or a group's label, a port's name. */
    name?: string;
    /** The label of a port's node. */
    node?: string;
    /** A port's side. */
    direction?: 'in' | 'out';
}

export interface GraphProblem {
    /**
     * - `same-id`: two elements have one id; nothing is drawn. `parts` are
     *   the two (one where the other could not be found).
     * - `unreadable`: a part of the graph is missing or of another type;
     *   nothing is drawn.
     * - `failed`: the graph reads well and drawing it failed all the same,
     *   by a fault of the platform or of a file beside the source.
     * - `no-graph`: the producer gave none, or failed in a way it did not say.
     * - `loose-connection`: a connection's end is no element of the graph:
     *   the connection is left out, the rest is drawn. `parts` are the
     *   connection, then the end that is there, if one is.
     */
    kind: 'same-id' | 'unreadable' | 'failed' | 'no-graph' | 'loose-connection';
    /** The file whose graph it is, as an absolute path. */
    file: string;
    parts: GraphProblemPart[];
    /** For who made the producer: the ids, the place in the graph. */
    detail: string;
}
