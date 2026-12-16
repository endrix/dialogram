/**
 * What a layered layout costs, estimated before it runs.
 *
 * The node and edge counts of a graph say little about the time its layout
 * takes. Every layer an edge skips is a dummy node to the layered algorithm
 * of ELK, so a graph of long edges is many times the graph it looks like, and
 * placement and crossing minimisation grow faster than the nodes they are
 * given. On the default preset elkjs lays out one graph of 150 nodes in 0.7 s
 * and another in 21 s.
 *
 * So a layout is costed by what it is given, pass by pass. A pass is what one
 * container lays out, its nodes and the edges among them. The nodes are
 * layered by their longest path, as ELK layers them, and the cost of the pass
 * is the sum of the layers each edge spans ({@link layerSpan}).
 * {@link estimatePassMs} turns a costed pass into milliseconds with the rates
 * of an engine ({@link LAYOUT_RATES}).
 *
 * The estimate reads a plain graph, with no positions and no sizes. That is
 * the ELK graph about to be laid out ({@link passesOfElkGraph}), or a graph a
 * product builds from its own model for content that is not laid out yet
 * (what opening a collapsed container would take). It is good to about a
 * factor of two. Its uses need no more than that: which engine takes a graph,
 * and whether elkjs may take one the server did not answer
 * (`elk-server/switching-elk.ts`).
 */
import type { ElkNode } from 'elkjs';
import type { LayoutTier } from './layout-configurator';

/** An edge between two nodes of one pass, each named by its place among the nodes of the pass. */
export interface PassEdge {
    from: number;
    to: number;
    /**
     * False for an edge whose span is no cost: one that is there to order the
     * layers (a chain through the nodes), short by construction.
     */
    counted?: boolean;
    /**
     * False for an edge that does not order the layers: one a product knows
     * to run against the flow (a value carried round a loop). Left to the
     * estimate, an edge that closes a cycle is found and treated so.
     */
    orders?: boolean;
}

/** What one layout pass is given: its nodes, in the order of the model, and the edges among them. */
export interface LayoutPass {
    nodes: number;
    edges: readonly PassEdge[];
    /**
     * Nodes that an edge ends on which is in no pass, because its other end is
     * in another container. Such an edge has no cost here, but its nodes are
     * not without one ({@link PassCost.unconnected}).
     */
    joined?: ReadonlySet<number>;
}

/** A pass, costed: its nodes, and the layers its edges span. */
export interface PassCost {
    cost: number;
    nodes: number;
    /**
     * Those of the nodes that no edge of the pass ends on. ELK has nothing to
     * order them by and no edge to route to them, so they cost a fraction of
     * the others where an engine goes with the square of a pass or worse
     * ({@link LayoutRates.unconnected}). None when absent.
     */
    unconnected?: number;
}

/**
 * The layers the counted edges of one pass span, with its nodes layered by the
 * longest path over the edges that order them.
 *
 * Where every ordering edge runs forward in the order of the model, that order
 * is a topological one and a single sweep layers the nodes. Otherwise the
 * nodes are first put in an order most edges follow ({@link placesInFlow}),
 * and an edge against it is turned round, which is what ELK does to the edges
 * of a cycle. Either way the work is linear in the pass: a module of a hundred
 * thousand operations is costed in well under a second.
 */
export function layerSpan(nodes: number, edges: readonly PassEdge[]): number {
    const ordering: PassEdge[] = [];
    let forward = true;
    for (const edge of edges) {
        const { from, to } = edge;
        if (edge.orders === false || from === to || !(from >= 0 && from < nodes && to >= 0 && to < nodes)) {
            continue;
        }
        if (to < from) {
            forward = false;
        }
        ordering.push(edge);
    }
    const place = forward ? undefined : placesInFlow(nodes, ordering);
    // The nodes an ordering edge puts after each node.
    const later: Array<number[] | undefined> = new Array(nodes);
    for (const { from, to } of ordering) {
        const turned = place !== undefined && place[from] > place[to];
        const first = turned ? to : from;
        (later[first] ??= []).push(turned ? from : to);
    }
    const layerOf = new Array<number>(nodes).fill(0);
    const raise = (node: number): void => {
        const next = layerOf[node] + 1;
        for (const after of later[node] ?? []) {
            if (layerOf[after] < next) {
                layerOf[after] = next;
            }
        }
    };
    if (place === undefined) {
        for (let node = 0; node < nodes; node++) {
            raise(node);
        }
    } else {
        const order = new Int32Array(nodes);
        for (let node = 0; node < nodes; node++) {
            order[place[node]] = node;
        }
        for (let at = 0; at < nodes; at++) {
            raise(order[at]);
        }
    }
    let span = 0;
    for (const edge of edges) {
        if (edge.counted === false) {
            continue;
        }
        const from = layerOf[edge.from];
        const to = layerOf[edge.to];
        if (from !== undefined && to !== undefined) {
            span += Math.abs(to - from);
        }
    }
    return span;
}

/**
 * The place of each node in an order that most edges follow: the greedy
 * heuristic of Eades, Lin and Smyth, which is how ELK chooses the edges of a
 * cycle to reverse. A node with no edge left to leave by goes to the end, one
 * with none left to arrive by goes to the front, and where neither is left the
 * node with the most edges out over edges in goes to the front. The edges
 * that run against the order are the ones ELK reverses.
 *
 * Which edges are reversed decides the depth of the layering, and so the
 * cost. Breaking the cycles depth first instead layers a netlist of 1,200
 * cells seven times deeper than ELK draws it.
 */
function placesInFlow(nodes: number, edges: readonly PassEdge[]): Int32Array {
    // The edges out of and into each node, as one array a direction.
    const outStart = new Int32Array(nodes + 1);
    const inStart = new Int32Array(nodes + 1);
    for (const { from, to } of edges) {
        outStart[from + 1]++;
        inStart[to + 1]++;
    }
    for (let node = 0; node < nodes; node++) {
        outStart[node + 1] += outStart[node];
        inStart[node + 1] += inStart[node];
    }
    const outOf = new Int32Array(edges.length);
    const into = new Int32Array(edges.length);
    const outFill = outStart.slice(0, nodes);
    const inFill = inStart.slice(0, nodes);
    for (const { from, to } of edges) {
        outOf[outFill[from]++] = to;
        into[inFill[to]++] = from;
    }
    const outLeft = new Int32Array(nodes);
    const inLeft = new Int32Array(nodes);
    let most = 0;
    for (let node = 0; node < nodes; node++) {
        outLeft[node] = outStart[node + 1] - outStart[node];
        inLeft[node] = inStart[node + 1] - inStart[node];
        most = Math.max(most, outLeft[node], inLeft[node]);
    }
    // The nodes with edges both ways, in a list for each surplus of edges out.
    const NONE = -1;
    const head = new Int32Array(2 * most + 1).fill(NONE);
    const next = new Int32Array(nodes).fill(NONE);
    const previous = new Int32Array(nodes).fill(NONE);
    const listOf = new Int32Array(nodes).fill(NONE);
    let top = NONE;
    const list = (node: number): void => {
        const at = outLeft[node] - inLeft[node] + most;
        listOf[node] = at;
        previous[node] = NONE;
        next[node] = head[at];
        if (head[at] !== NONE) {
            previous[head[at]] = node;
        }
        head[at] = node;
        if (at > top) {
            top = at;
        }
    };
    const unlist = (node: number): void => {
        if (previous[node] !== NONE) {
            next[previous[node]] = next[node];
        } else {
            head[listOf[node]] = next[node];
        }
        if (next[node] !== NONE) {
            previous[next[node]] = previous[node];
        }
        listOf[node] = NONE;
    };
    const sources: number[] = [];
    const sinks: number[] = [];
    for (let node = 0; node < nodes; node++) {
        if (inLeft[node] === 0) {
            sources.push(node);
        } else if (outLeft[node] === 0) {
            sinks.push(node);
        } else {
            list(node);
        }
    }
    const place = new Int32Array(nodes);
    const placed = new Uint8Array(nodes);
    let front = 0;
    let back = nodes - 1;
    // Takes a node out: each neighbour loses an edge, and one left with no
    // edge in, or none out, is free to be placed in its turn.
    const take = (node: number, at: number): void => {
        place[node] = at;
        placed[node] = 1;
        for (let edge = outStart[node]; edge < outStart[node + 1]; edge++) {
            const to = outOf[edge];
            if (placed[to]) {
                continue;
            }
            inLeft[to]--;
            if (listOf[to] !== NONE) {
                unlist(to);
                if (inLeft[to] === 0) {
                    sources.push(to);
                } else {
                    list(to);
                }
            }
        }
        for (let edge = inStart[node]; edge < inStart[node + 1]; edge++) {
            const from = into[edge];
            if (placed[from]) {
                continue;
            }
            outLeft[from]--;
            if (listOf[from] !== NONE) {
                unlist(from);
                if (outLeft[from] === 0) {
                    sinks.push(from);
                } else {
                    list(from);
                }
            }
        }
    };
    while (front <= back) {
        if (sinks.length > 0) {
            take(sinks.pop()!, back--);
        } else if (sources.length > 0) {
            take(sources.pop()!, front++);
        } else {
            while (head[top] === NONE) {
                top--;
            }
            const node = head[top];
            unlist(node);
            take(node, front++);
        }
    }
    return place;
}

/** A pass, costed. */
export function costOfPass(pass: LayoutPass): PassCost {
    const connected = new Uint8Array(pass.nodes);
    for (const { from, to } of pass.edges) {
        if (from !== to && from >= 0 && from < pass.nodes && to >= 0 && to < pass.nodes) {
            connected[from] = 1;
            connected[to] = 1;
        }
    }
    pass.joined?.forEach(node => (connected[node] = 1));
    const unconnected = pass.nodes - connected.reduce((sum, node) => sum + node, 0);
    return { cost: layerSpan(pass.nodes, pass.edges), nodes: pass.nodes, ...(unconnected > 0 ? { unconnected } : {}) };
}

/**
 * What an engine takes for a pass, in milliseconds: for each layer an edge
 * spans and for each pair of them (placement by network simplex grows with
 * the square of the dummy nodes), for each node and for each pair of nodes
 * (the engines differ most there: elkjs grows with the square of a wide
 * pass, the server close to its size). A rate an engine does not show is 0.
 */
export interface LayoutRates {
    msPerSpanUnit: number;
    msPerSpanUnitSquared: number;
    msPerNode: number;
    msPerNodeSquared: number;
    /** For the cube of the nodes: what a wide pass of thousands of nodes shows on elkjs. 0 when absent. */
    msPerNodeCubed?: number;
    /**
     * The nodes of a pass with no edge, at a price of their own, up to as many
     * as were measured (`upTo`, no bound when absent). More than that are
     * priced as the connected ones are: the estimate decides what elkjs may
     * hold the host for, and is no leave for a size nobody has seen it lay
     * out. Without this rate every node is priced alike.
     */
    unconnected?: { msPerNode: number; upTo?: number };
}

/** The engines a layout runs on. */
export type LayoutEngineName = 'elkjs' | 'elk-server';

/** Rough wall-clock of one pass on an engine with these rates. */
export function estimatePassMs(pass: PassCost, rates: LayoutRates): number {
    const { cost } = pass;
    const apart = rates.unconnected;
    const alone = apart && (pass.unconnected ?? 0) <= (apart.upTo ?? Infinity) ? (pass.unconnected ?? 0) : 0;
    const nodes = pass.nodes - alone;
    return Math.round(
        cost * rates.msPerSpanUnit +
            rates.msPerSpanUnitSquared * cost * cost +
            (rates.msPerNode * nodes + rates.msPerNodeSquared * nodes * nodes + (rates.msPerNodeCubed ?? 0) * nodes * nodes * nodes) +
            (apart?.msPerNode ?? 0) * alone
    );
}

/** An option of a node of an ELK graph, under its short name or its full one. */
function optionOf(graph: ElkNode, name: string): string | undefined {
    const options = graph.layoutOptions;
    const value = options?.[`elk.${name}`] ?? options?.[`org.eclipse.elk.${name}`];
    return typeof value === 'string' ? value : undefined;
}

/**
 * How a container lays its nodes out: in layers, which is what is costed, by
 * another algorithm (a force, a tree, a box of rows), or not at all, its nodes
 * staying where they are.
 */
function layoutOf(container: ElkNode): 'layered' | 'other' | 'none' {
    const algorithm = optionOf(container, 'algorithm');
    if (algorithm === undefined || /(^|\.)layered$/.test(algorithm)) {
        return 'layered';
    }
    return /(^|\.)fixed$/.test(algorithm) ? 'none' : 'other';
}

/**
 * The nodes of an ELK graph that another algorithm than the layered one lays
 * out. The estimate has no rate for them: it says how many there are, and its
 * reader decides by that ({@link LayoutEstimate.unpriced}).
 */
export function unpricedNodesOfElkGraph(graph: ElkNode): number {
    let unpriced = 0;
    const visit = (container: ElkNode): void => {
        const children = container.children ?? [];
        if (children.length > 0 && layoutOf(container) === 'other') {
            unpriced += children.length;
        }
        children.forEach(visit);
    };
    visit(graph);
    return unpriced;
}

/**
 * The passes of an ELK graph: one for each node that holds nodes, with the
 * edges between two of them. An edge is found wherever the graph declares it,
 * and an end on a port is an end on the port's node.
 *
 * An edge between a node and a port of its own container runs to the edge of
 * the pass. ELK stands a node there for the port, and so does the pass, for
 * each port an edge of the inside ends on: a unit drawn with its blocks open
 * is laid out with twice the nodes it shows. An edge that leaves its container
 * with no port to carry it is left out, and its nodes are marked as joined.
 *
 * A container that asks for another algorithm than the layered one (nodes
 * placed where they are, a box of rows) is no layered pass, and is not costed
 * ({@link unpricedNodesOfElkGraph}).
 */
export function passesOfElkGraph(graph: ElkNode): LayoutPass[] {
    interface Place {
        pass: number;
        at: number;
        /** The place of the container, in the pass it is a node of. */
        container?: Place;
    }
    /** Where a child, or one of its ports, is in the pass of its container. */
    const placeOf = new Map<string, Place>();
    /** A port of a container, seen from inside: a node at the edge of the pass of that container. */
    const insideOf = new Map<string, Place>();
    const passes: Array<{ nodes: number; edges: PassEdge[]; joined?: Set<number> }> = [];
    const declared: Array<NonNullable<ElkNode['edges']>> = [];
    const visit = (container: ElkNode, held?: Place): void => {
        if (container.edges?.length) {
            declared.push(container.edges);
        }
        const children = container.children ?? [];
        if (children.length === 0) {
            return;
        }
        if (layoutOf(container) === 'layered') {
            const pass = passes.length;
            passes.push({ nodes: children.length, edges: [] });
            children.forEach((child, at) => {
                const place: Place = { pass, at, ...(held ? { container: held } : {}) };
                placeOf.set(child.id, place);
                for (const port of child.ports ?? []) {
                    placeOf.set(port.id, place);
                }
            });
            for (const port of container.ports ?? []) {
                insideOf.set(port.id, { pass, at: -1 });
            }
        }
        children.forEach(child => visit(child, placeOf.get(child.id)));
    };
    visit(graph);
    /** The node of an edge that is in no pass, and the containers around it, which the edge orders as well. */
    const join = (end: Place | undefined): void => {
        for (let place = end; place; place = place.container) {
            (passes[place.pass].joined ??= new Set()).add(place.at);
        }
    };
    /** The node a port of a container is inside it, made the first time an edge of the inside ends there. */
    const inside = (port: Place): number => (port.at >= 0 ? port.at : (port.at = passes[port.pass].nodes++));
    const ends = (edge: any, many: 'sources' | 'targets', one: 'source' | 'target'): string[] =>
        Array.isArray(edge[many]) ? edge[many] : typeof edge[one] === 'string' ? [edge[one]] : [];
    for (const edges of declared) {
        for (const edge of edges) {
            for (const source of ends(edge, 'sources', 'source')) {
                for (const target of ends(edge, 'targets', 'target')) {
                    const from = placeOf.get(source);
                    const to = placeOf.get(target);
                    const fromInside = insideOf.get(source);
                    const toInside = insideOf.get(target);
                    if (from && to && from.pass === to.pass) {
                        if (from.at !== to.at) {
                            passes[from.pass].edges.push({ from: from.at, to: to.at });
                        }
                    } else if (fromInside && to && fromInside.pass === to.pass) {
                        passes[to.pass].edges.push({ from: inside(fromInside), to: to.at });
                    } else if (from && toInside && from.pass === toInside.pass) {
                        passes[from.pass].edges.push({ from: from.at, to: inside(toInside) });
                    } else {
                        join(from);
                        join(to);
                    }
                }
            }
        }
    }
    return passes;
}

/**
 * The option sets a layout is priced by: the three presets of the
 * configurator, and `untangled`, which is the default preset with the
 * placement the Untangled and Free Ports layouts ask for
 * (`UNTANGLED_ELK_OPTIONS`).
 */
export type LayoutPreset = LayoutTier | 'untangled';

/**
 * The preset an ELK graph is laid out with, read off the options that carry
 * the cost (`layout-configurator.ts`). No crossing minimisation is the fast
 * preset and network-simplex placement the default one. Of the rest, a graph
 * that keeps the order of its model is the `untangled` one, which takes about
 * three times the middle preset, and anything else lays out at the pace of the
 * middle preset. Read off the graph, not off its size, so that a layout that
 * sets its own options is costed by what it asks for.
 */
export function presetOfElkGraph(graph: ElkNode): LayoutPreset {
    if (optionOf(graph, 'layered.crossingMinimization.strategy') === 'NONE') {
        return 'fast';
    }
    if (optionOf(graph, 'layered.nodePlacement.strategy') === 'NETWORK_SIMPLEX') {
        return 'default';
    }
    const order = optionOf(graph, 'layered.considerModelOrder.strategy');
    return order !== undefined && order !== 'NONE' ? 'untangled' : 'middle';
}

/** What a layout of an ELK graph is estimated to take, on each engine. */
export interface LayoutEstimate {
    /** The nodes of every pass, and the layers their edges span. */
    nodes: number;
    cost: number;
    preset: LayoutPreset;
    elkjsMs: number;
    serverMs: number;
    /**
     * The nodes another algorithm than the layered one lays out. They are in
     * neither time: a graph of them alone is estimated at nothing.
     */
    unpriced: number;
}

/**
 * Estimate the layout of an ELK graph. The passes are summed: a container is
 * a layered layout of its own, whether ELK runs them one after the other or
 * in one hierarchy-aware pass.
 */
export function estimateElkLayout(
    graph: ElkNode,
    rates: Readonly<Record<LayoutEngineName, LayoutRates>> = LAYOUT_RATES[presetOfElkGraph(graph)]
): LayoutEstimate {
    const estimate: LayoutEstimate = { nodes: 0, cost: 0, preset: presetOfElkGraph(graph), elkjsMs: 0, serverMs: 0, unpriced: unpricedNodesOfElkGraph(graph) };
    for (const pass of passesOfElkGraph(graph)) {
        const costed = costOfPass(pass);
        estimate.nodes += costed.nodes;
        estimate.cost += costed.cost;
        estimate.elkjsMs += estimatePassMs(costed, rates.elkjs);
        estimate.serverMs += estimatePassMs(costed, rates['elk-server']);
    }
    return estimate;
}

/** A duration for a message: `850 ms`, `12 s`, `7 min`, `3 h`. */
export function formatLayoutMs(ms: number): string {
    if (ms < 1000) {
        return `${Math.round(ms)} ms`;
    }
    if (ms < 90_000) {
        return `${Math.round(ms / 1000)} s`;
    }
    if (ms < 5_400_000) {
        return `${Math.round(ms / 60_000)} min`;
    }
    return `${Math.round(ms / 3_600_000)} h`;
}

/**
 * The rates of each preset on each engine.
 *
 * Fitted (`scripts/fit-layout-rates.mjs`) to the layout of 84 generated
 * dataflow networks of 30 to 10,000 nodes, from long narrow ones to ones
 * whose edges skip most of their layers, and of the 24 smallest again with
 * the Untangled options. Each was laid out by elkjs 0.10.0 and by the server
 * of then (ELK 0.10.0, Java 25, warm) with the options the platform gives a
 * diagram (`test/layout-rates.measure.test.ts`; Node 22 on a Xeon Gold 6238T
 * at 1.9 GHz, under load).
 *
 * The same graphs were laid out again on ELK 0.12.2, by elkjs 0.12.2 and the
 * server 0.4.0, on the same machine (2026-12-16), and
 * `test/fixtures/layout-rates/measured.jsonl` holds that measurement. Graph by
 * graph, elkjs 0.12.2 took 0.99 times what 0.10.0 took at the median, half of
 * the graphs between 0.94 and 1.03 times, and the new server 0.96 times what
 * the old one took, half between 0.82 and 1.07 times. Every time is within a
 * factor of two of its estimate, on both engines, but those of the smallest
 * graph, laid out first: 354 ms on elkjs, estimated at 98 ms, and 73 ms on the
 * server, estimated at 32 ms. A fit to this measurement keeps the same terms
 * at nearby values, so the rates stay as they were fitted. Some of what was
 * measured on ELK 0.12.2, in seconds on elkjs and on the server:
 *
 * | preset    | nodes  | short edges | long edges |
 * | --------- | -----: | ----------: | ---------: |
 * | default   |     60 |  0.55, 0.12 |  2.5, 0.37 |
 * | default   |    150 |  0.74, 0.17 |    19, 2.1 |
 * | untangled |    150 |  0.53, 0.14 |  2.8, 0.36 |
 * | middle    |    450 |  0.78, 0.23 |  2.8, 0.40 |
 * | middle    |  1,000 |   1.8, 0.52 |  7.6, 0.93 |
 * | fast      |  3,500 |   6.4, 1.6  |   12, 2.2  |
 * | fast      | 10,000 |  none, 4.6  |   46, 8.6  |
 *
 * The default preset is the one whose time the span decides: network-simplex
 * placement grows with the square of the dummy nodes. Untangled keeps the
 * order of the model and places by Brandes and Köpf, at about three times the
 * middle preset. The fast preset places simply, and its time follows the
 * nodes. At 10,000 nodes elkjs gives no layout of the four deepest of the six
 * graphs: its stack ends first, which no rate tells. The server lays all six
 * out with the 64 MB its threads have (`ELK_SERVER_STACK`); with the megabyte
 * they had when the rates were fitted, it gave none of the deepest.
 *
 * The rates were then checked on seven graphs they were not fitted to, the
 * modules of a RISC-V core as written and as synthesised, of 40 to 1,225
 * nodes (`test/fixtures/layout-rates/checked.jsonl`, timed on ELK 0.12.2).
 * The estimate is 0.62 to 1.66 times the time elkjs took, and 0.49 to 1.39
 * times the server's (0.52 to 1.53 and 0.40 to 1.36 on ELK 0.10).
 *
 * A product whose diagrams are laid out with other options measures its own
 * rates and passes them to {@link estimatePassMs}.
 */
export const LAYOUT_RATES: Readonly<Record<LayoutPreset, Readonly<Record<LayoutEngineName, LayoutRates>>>> = {
    default: {
        elkjs: { msPerSpanUnit: 1.2, msPerSpanUnitSquared: 0.0073, msPerNode: 0, msPerNodeSquared: 0 },
        'elk-server': { msPerSpanUnit: 0, msPerSpanUnitSquared: 0.00073, msPerNode: 1.4, msPerNodeSquared: 0 }
    },
    middle: {
        elkjs: { msPerSpanUnit: 0.42, msPerSpanUnitSquared: 0.000025, msPerNode: 0.94, msPerNodeSquared: 0 },
        'elk-server': { msPerSpanUnit: 0.047, msPerSpanUnitSquared: 0, msPerNode: 0.41, msPerNodeSquared: 0 }
    },
    fast: {
        elkjs: { msPerSpanUnit: 0.13, msPerSpanUnitSquared: 0, msPerNode: 1.1, msPerNodeSquared: 0.00018 },
        'elk-server': { msPerSpanUnit: 0.013, msPerSpanUnitSquared: 0, msPerNode: 0.36, msPerNodeSquared: 0.00002 }
    },
    untangled: {
        elkjs: { msPerSpanUnit: 1.3, msPerSpanUnitSquared: 0, msPerNode: 1.5, msPerNodeSquared: 0 },
        'elk-server': { msPerSpanUnit: 0.21, msPerSpanUnitSquared: 0, msPerNode: 0.66, msPerNodeSquared: 0 }
    }
};
