/**
 * The path through the selection, drawn on the diagram
 * (`clientBehavior.selectionTrace`), after mlir-viewer's trace highlighter.
 *
 * Select a node and everything that leads to it is drawn in one colour
 * (upstream), everything it leads to in another (downstream), and the rest of
 * the diagram fades. The walk follows the edges port to port, both ways, as far
 * as they go: a path is a path however many nodes it passes through.
 *
 * Nested containers. An edge that crosses a group's frame is cut there, one
 * piece per frame, the pieces meeting at boundary ports on the frames (see
 * group-edges.ts on the server). The walk passes through a boundary port
 * without counting the group as a node on the path, so a path leaves one group
 * and enters another the way the edge does, through any depth of nesting, and
 * every piece of it is drawn. A node of any other type is such a frame when
 * its server says so (`TraceRole.FRAME`): a function drawn open, a block.
 *
 * Cycles. Reachability answers "what does this touch" where the graph is a
 * DAG. On a cycle it answers "everything": every successor of a state in a
 * state machine leads back to it, and in a handshake netlist every `ready`
 * wire runs against the data it answers, so every two neighbours form a
 * cycle and nothing past them is a path. So the walk reads the diagram the
 * way its reader does, along its flow: left to right, or from the top down
 * where the model says it runs down (`FLOW_DIRECTION` on the root). A wire
 * drawn back against the flow (a `ready`, a loop's feedback) is walked
 * against its arrow, as if it ran from the node it points at to the node it
 * leaves. A laid-out diagram is then a DAG, and upstream is what comes
 * before on the path, downstream what comes after. Where a cycle remains all
 * the same (a model with no layout yet), the trace is cut to the direct
 * neighbours: the edges into the node and out of it.
 *
 * What a server can say of a node or an edge (`TRACE`, a `TraceRole`). A node
 * that holds a value from one step to the next (`STOP`: a register, a state
 * variable) is reached and the walk ends there: what writes it is upstream of
 * it and what reads it downstream, but the two are not one path, or every
 * node that reads and writes it would sit on a cycle through it. An edge into
 * it or out of it keeps its arrow, every piece of it across frames: a write
 * is a write wherever the node is drawn. So does an edge the server marks
 * (`BY_ARROW`: a call, a transition between two nodes of another type than a
 * state). And no path runs along an edge that orders two nodes without
 * flowing from one to the other (`OFF`).
 *
 * A selected `STOP` is traced as any node: all that leads to what writes it,
 * and all that what reads it leads to. Where what reads it leads back to what
 * writes it (a counter), that is a cycle as any other, and the trace is cut
 * to what writes it and what reads it. A node that says it is a `FRAME` is
 * one while it holds a node: drawn closed, or empty, it stands for what it
 * would hold and is on a path as any node.
 *
 * A state of an automaton is always traced to its direct neighbours, by its
 * transitions' own direction: where it can be come to from (upstream) and
 * where it can go (downstream, with a transition that stays in it). Most
 * automata loop, so a longer path reaches every state; one that leads into a
 * loop would reach the whole loop. A transition is never turned by where its
 * states sit: an automaton is laid out from the top down, not left to right.
 *
 * A selected edge draws itself, every piece of it, and its two ends. An end
 * that leads to no node (a pin of a frame with nothing wired beyond it: an
 * argument of a function, a port of an open node that its inside leaves
 * unused) is the frame the pin sits on. A selected container draws the nodes
 * that feed it and the nodes it feeds, across its frame; what it holds stays
 * as it is, neither faded nor coloured, since selecting a parent should not
 * make every child look selected.
 *
 * The classes go on the model as GLSP feedback, as published node states do
 * (execution-states.ts): the dispatcher puts them back on every model the
 * server sends, so a relayout or an edit does not wipe the trace.
 */
import { TraceRole, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { FeedbackCommand, IFeedbackActionDispatcher, ISelectionListener, TYPES } from '@eclipse-glsp/client';
import type { Action, CommandExecutionContext, Disposable, GModelRoot } from '@eclipse-glsp/sprotty';
import { inject, injectable, optional } from 'inversify';
import { standsWhereItsNodeDoes } from './feedback-direction';
import { clientBehavior } from './profile';
import { keptInSight } from './selection-links';

/** A model element as far as tracing goes. */
export interface TraceElement {
    id: string;
    type?: string;
    children?: readonly TraceElement[];
    sourceId?: string;
    targetId?: string;
    cssClasses?: string[];
    /** Where the element is drawn, relative to the element that holds it. */
    position?: { x: number; y: number };
    size?: { width: number; height: number };
    args?: Record<string, unknown>;
}

/** One step along an edge: the port at its other end, and the edge. */
type Hop = { port: string; edge: string };

/** The diagram as a graph of ports, which is what an edge joins. */
export interface TraceGraph {
    /** A port, or a node an edge ends on directly, to the node it belongs to. */
    ownerOf: Map<string, string>;
    /** A node to its ports, and to itself when an edge ends on it directly. */
    portsOf: Map<string, string[]>;
    /** The edges as the model has them: from source port to target port. */
    forward: Map<string, Hop[]>;
    backward: Map<string, Hop[]>;
    /**
     * The edges as the diagram reads them, along its flow: an edge drawn back
     * against it is turned around. What the walks follow.
     */
    flowForward: Map<string, Hop[]>;
    flowBackward: Map<string, Hop[]>;
    /** The edges a path can run along. */
    edges: Map<string, { source: string; target: string }>;
    /** The edges no path runs along (`TraceRole.OFF`), with their ends as the model has them. */
    offWalk: Map<string, { source: string; target: string }>;
    /** Ports on a frame (a group's, or a node's that is only a frame), walked through without counting it. */
    passThrough: Set<string>;
    /** Every node, to the node that holds it (absent at the root). */
    parentOf: Map<string, string | undefined>;
    /** Nodes that hold other nodes. */
    containers: Set<string>;
    /** The states of an automaton: each traced to its direct neighbours, by its transitions' direction. */
    states: Set<string>;
    /** Nodes a path ends at (`TraceRole.STOP`): reached, and not walked on from. */
    stops: Set<string>;
}

/** What one selection draws, by element id. */
export interface Trace {
    /** The selection itself (with an edge, every piece of it). */
    focus: Set<string>;
    upstream: Set<string>;
    downstream: Set<string>;
    /** What a selected container holds: left as it is. */
    scope: Set<string>;
}

/** Tracing stops growing past this many nodes and edges, to keep a huge graph responsive. */
const MAX_TRACED = 2500;

export namespace TraceCss {
    export const FOCUS = 'wf-trace-focus';
    export const UPSTREAM = 'wf-trace-upstream';
    export const DOWNSTREAM = 'wf-trace-downstream';
    export const SCOPE = 'wf-trace-scope';
    /** Off the trace. */
    export const FADED = 'wf-trace-faded';
}

function startsWith(element: TraceElement, prefix: string): boolean {
    return typeof element.type === 'string' && element.type.startsWith(prefix);
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) {
        list.push(value);
    } else {
        map.set(key, [value]);
    }
}

/** Whether an element holds a node, however deep under what is not one (a compartment). */
function holdsNode(element: TraceElement): boolean {
    return (element.children ?? []).some(child => startsWith(child, 'node')
        || (!startsWith(child, 'port') && !startsWith(child, 'edge') && holdsNode(child)));
}

/** Read the ports, edges and nesting of a model. */
export function buildTraceGraph(root: TraceElement): TraceGraph {
    const graph: TraceGraph = {
        ownerOf: new Map(),
        portsOf: new Map(),
        forward: new Map(),
        backward: new Map(),
        flowForward: new Map(),
        flowBackward: new Map(),
        edges: new Map(),
        offWalk: new Map(),
        passThrough: new Set(),
        parentOf: new Map(),
        containers: new Set(),
        states: new Set(),
        stops: new Set()
    };
    /**
     * The nodes that are only a frame around what they hold: a group, and a
     * node whose server says so, while it holds a node. One that holds none
     * (drawn closed, or empty) stands for what it would hold, and is on a
     * path as any node: with its ports passed through and nothing beyond
     * them, no path would ever reach it.
     */
    const frames = new Set<string>();
    const edges: TraceElement[] = [];
    // Along the flow: across the page, or down it for a diagram that runs down.
    const down = root.args?.[WorkflowDiagramMetadata.FLOW_DIRECTION] === 'DOWN';
    const along = (position: { x: number; y: number }): number => (down ? position.y : position.x);
    const length = (size: { width: number; height: number } | undefined): number => (down ? size?.height : size?.width) ?? 0;
    /** The middle of each node and port along the flow, for a model that is laid out. */
    const middle = new Map<string, number>();

    const visit = (element: TraceElement, node: string | undefined, origin: number): void => {
        let owner = node;
        let at = origin;
        if (element !== root && element.position && typeof along(element.position) === 'number') {
            at += along(element.position);
            if (startsWith(element, 'node') || startsWith(element, 'port')) {
                middle.set(element.id, at + length(element.size) / 2);
            }
        }
        // A port on a node stands where its node does: two nodes that overlap
        // along the flow (one beside the other, or moved by hand) would
        // otherwise turn a wire between them by a few pixels of port offset.
        // A port on a frame keeps its own place; a frame is long.
        // The feedback highlight (feedback-direction.ts) reads a wire by the
        // same rule where it is used: across the page, a group for a frame.
        if (startsWith(element, 'port') && node !== undefined && middle.has(node)
            && standsWhereItsNodeDoes(element, frames.has(node))) {
            middle.set(element.id, middle.get(node)!);
        }
        const role = element.args?.[WorkflowDiagramMetadata.TRACE];
        if (startsWith(element, 'node')) {
            graph.parentOf.set(element.id, node);
            if (element.type === WorkflowDiagramTypes.NODE_STATE) {
                graph.states.add(element.id);
            }
            if (node !== undefined) {
                graph.containers.add(node);
            }
            if (element.type === WorkflowDiagramTypes.NODE_GROUP || (role === TraceRole.FRAME && holdsNode(element))) {
                frames.add(element.id);
            }
            if (role === TraceRole.STOP) {
                graph.stops.add(element.id);
            }
            owner = element.id;
        } else if (startsWith(element, 'port')) {
            if (node !== undefined) {
                graph.ownerOf.set(element.id, node);
                push(graph.portsOf, node, element.id);
                // A port on a frame is passed through, on the way to a member.
                // Not the one where edges end at the group itself: that is
                // the group's own, and reaching it is reaching the group.
                const endsAtGroup = (element as { args?: Record<string, unknown> }).args?.[WorkflowDiagramMetadata.GROUP_END] === true;
                if ((element.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY || frames.has(node)) && !endsAtGroup) {
                    graph.passThrough.add(element.id);
                }
            }
        } else if (startsWith(element, 'edge')
            && typeof element.sourceId === 'string'
            && typeof element.targetId === 'string') {
            edges.push(element);
        }
        for (const child of element.children ?? []) {
            visit(child, owner, at);
        }
    };
    visit(root, undefined, 0);

    /** The edges read by their arrows, wherever their ends are drawn. */
    const byArrow = new Set<string>();
    for (const edge of edges) {
        const source = edge.sourceId as string;
        const target = edge.targetId as string;
        const role = edge.args?.[WorkflowDiagramMetadata.TRACE];
        if (role === TraceRole.OFF) {
            graph.offWalk.set(edge.id, { source, target });
            continue;
        }
        for (const end of [source, target]) {
            // An edge that ends on a node itself, not on one of its ports.
            if (!graph.ownerOf.has(end) && graph.parentOf.has(end)) {
                graph.ownerOf.set(end, end);
                push(graph.portsOf, end, end);
            }
        }
        if (!graph.ownerOf.has(source) || !graph.ownerOf.has(target)) {
            continue;
        }
        graph.edges.set(edge.id, { source, target });
        push(graph.forward, source, { port: target, edge: edge.id });
        push(graph.backward, target, { port: source, edge: edge.id });
        // A transition: an automaton is laid out from the top down, and is read by its arrows.
        if (edge.type === WorkflowDiagramTypes.EDGE_TRANSITION || role === TraceRole.BY_ARROW) {
            byArrow.add(edge.id);
        }
    }
    for (const piece of piecesAtStops(graph)) {
        byArrow.add(piece);
    }
    for (const [edge, { source, target }] of graph.edges) {
        // Drawn back against the flow: read as running the other way.
        const [sourceAt, targetAt] = [middle.get(source), middle.get(target)];
        const turned = !byArrow.has(edge) && sourceAt !== undefined && targetAt !== undefined && targetAt < sourceAt;
        const [from, to] = turned ? [target, source] : [source, target];
        push(graph.flowForward, from, { port: to, edge });
        push(graph.flowBackward, to, { port: from, edge });
    }
    return graph;
}

/**
 * The pieces of every edge into or out of a node a path ends at, through the
 * frame ports an edge is cut at. Every piece that meets one of them at a
 * frame port is with them: the pieces of one net are read one way. A piece
 * drawn back from a port it shares with a write (to a node that reads what
 * is written) would otherwise be turned there, and that node would be read
 * as one that writes.
 */
function piecesAtStops(graph: TraceGraph): Set<string> {
    const pieces = new Set<string>();
    const seen = new Set<string>();
    for (const stop of graph.stops) {
        const stack = [...(graph.portsOf.get(stop) ?? [])];
        while (stack.length > 0) {
            const port = stack.pop()!;
            if (seen.has(port)) {
                continue;
            }
            seen.add(port);
            for (const adjacency of [graph.forward, graph.backward]) {
                for (const next of adjacency.get(port) ?? []) {
                    pieces.add(next.edge);
                    if (graph.passThrough.has(next.port)) {
                        stack.push(next.port);
                    }
                }
            }
        }
    }
    return pieces;
}

/** What a walk in one direction reached. */
interface Walk {
    nodes: Set<string>;
    edges: Set<string>;
    /** The boundary ports it passed through. */
    ports: Set<string>;
    /** It came back to a node it started from: the start sits on a cycle. */
    cyclic: boolean;
}

/**
 * Walk from the ports of `start` along `adjacency` (flowForward: downstream,
 * flowBackward: upstream). A node reached is recorded and walked on from; a
 * boundary port is passed through, unrecorded and without costing a hop, so
 * one hop still reaches the neighbour on the other side of two frames. Nodes in
 * `blocked` are not entered, and a node a path ends at (`graph.stops`) is
 * recorded and not walked on from.
 */
function walk(
    graph: TraceGraph,
    adjacency: Map<string, Hop[]>,
    start: ReadonlySet<string>,
    maxHops = Number.POSITIVE_INFINITY,
    blocked?: ReadonlySet<string>
): Walk {
    const nodes = new Set<string>();
    const edges = new Set<string>();
    const ports = new Set<string>();
    const visited = new Set<string>();
    const queue: Array<{ port: string; hops: number }> = [];
    let cyclic = false;

    for (const node of start) {
        for (const port of graph.portsOf.get(node) ?? []) {
            if (!visited.has(port)) {
                visited.add(port);
                queue.push({ port, hops: 0 });
            }
        }
    }

    for (let head = 0; head < queue.length; head++) {
        if (nodes.size + edges.size > MAX_TRACED) {
            break;
        }
        const { port, hops } = queue[head];
        for (const next of adjacency.get(port) ?? []) {
            const owner = graph.ownerOf.get(next.port);
            if (owner !== undefined && blocked?.has(owner)) {
                continue;
            }
            edges.add(next.edge);
            // Asked before the visited check: a cycle closes on a port of the
            // start, and those were visited before the walk began.
            if (owner !== undefined && start.has(owner)) {
                cyclic = true;
            }
            if (visited.has(next.port)) {
                continue;
            }
            visited.add(next.port);
            if (graph.passThrough.has(next.port)) {
                ports.add(next.port);
                queue.push({ port: next.port, hops });
            } else if (owner !== undefined) {
                nodes.add(owner);
                // A node a path ends at is reached, and not walked on from.
                if (hops + 1 < maxHops && !graph.stops.has(owner)) {
                    // The port reached is walked on from too: a wire read
                    // against its arrow lands on a port that has wires of its own.
                    for (const own of graph.portsOf.get(owner) ?? []) {
                        if (own === next.port || !visited.has(own)) {
                            visited.add(own);
                            queue.push({ port: own, hops: hops + 1 });
                        }
                    }
                }
            }
        }
    }
    for (const node of start) {
        nodes.delete(node);
    }
    return { nodes, edges, ports, cyclic };
}

function union(...sets: ReadonlyArray<Iterable<string>>): Set<string> {
    const out = new Set<string>();
    for (const set of sets) {
        for (const id of set) {
            out.add(id);
        }
    }
    return out;
}

/** A node's path: every node that leads to it and every node it leads to. */
function traceNode(graph: TraceGraph, node: string): Trace {
    const start = new Set([node]);
    if (graph.states.has(node)) {
        const from = walk(graph, graph.backward, start, 1);
        const to = walk(graph, graph.forward, start, 1);
        // A transition that stays in the state is where it goes, not where it is come to from.
        for (const edge of from.edges) {
            const ends = graph.edges.get(edge);
            if (ends && graph.ownerOf.get(ends.source) === node && graph.ownerOf.get(ends.target) === node) {
                from.edges.delete(edge);
            }
        }
        return {
            focus: start,
            upstream: union(from.nodes, from.edges, from.ports),
            downstream: union(to.nodes, to.edges, to.ports),
            scope: new Set()
        };
    }
    let up = walk(graph, graph.flowBackward, start);
    let down = walk(graph, graph.flowForward, start);
    if (up.cyclic || down.cyclic) {
        up = walk(graph, graph.flowBackward, start, 1);
        down = walk(graph, graph.flowForward, start, 1);
    }
    return {
        focus: start,
        upstream: union(up.nodes, up.edges, up.ports),
        downstream: union(down.nodes, down.edges, down.ports),
        scope: new Set()
    };
}

/**
 * An edge, every piece of it across frames, and the nodes at its two ends.
 * An end that leads to no node is the frame its last pin sits on. Such a
 * frame is where the edge ends, not a container reached whole: what it holds
 * fades as anywhere. An edge from one pin of a frame to another of it, with
 * nothing beyond either, has the frame at both ends, and the frame carries
 * both classes, as a node does that an edge both leaves and comes back to.
 */
function traceEdge(graph: TraceGraph, edge: string): Trace {
    const { source, target } = graph.edges.get(edge)!;
    const focus = new Set([edge]);
    const follow = (from: string, adjacency: Map<string, Hop[]>, ends: Set<string>, frames: Set<string>): void => {
        const stack = [from];
        const seen = new Set<string>();
        while (stack.length > 0) {
            const port = stack.pop()!;
            if (seen.has(port)) {
                continue;
            }
            seen.add(port);
            const owner = graph.ownerOf.get(port);
            if (!graph.passThrough.has(port)) {
                if (owner !== undefined) {
                    ends.add(owner);
                }
                continue;
            }
            focus.add(port);
            const onwards = adjacency.get(port) ?? [];
            if (onwards.length === 0 && owner !== undefined) {
                frames.add(owner);
            }
            for (const next of onwards) {
                focus.add(next.edge);
                stack.push(next.port);
            }
        }
    };
    const upstream = new Set<string>();
    const downstream = new Set<string>();
    const framesUp = new Set<string>();
    const framesDown = new Set<string>();
    follow(source, graph.backward, upstream, framesUp);
    follow(target, graph.forward, downstream, framesDown);
    const trace = withHeld(graph, { focus, upstream, downstream, scope: new Set() });
    return {
        ...trace,
        upstream: upstream.size > 0 ? upstream : framesUp,
        downstream: downstream.size > 0 ? downstream : framesDown
    };
}

/** The node an end of an edge is on: its port's, or itself. */
function nodeAt(graph: TraceGraph, end: string): string | undefined {
    return graph.ownerOf.get(end) ?? (graph.parentOf.has(end) ? end : undefined);
}

/**
 * An edge no path runs along: itself, and the nodes it joins. It joins two
 * nodes as its server wrote it, and is not followed across a frame.
 */
function traceOffWalk(graph: TraceGraph, edge: string): Trace {
    const { source, target } = graph.offWalk.get(edge)!;
    const at = (end: string): Set<string> => {
        const node = nodeAt(graph, end);
        return new Set(node === undefined ? [] : [node]);
    };
    return { focus: new Set([edge]), upstream: at(source), downstream: at(target), scope: new Set() };
}

/** A container: what feeds it and what it feeds, across its frame; what it holds, as it is. */
function traceContainer(graph: TraceGraph, container: string): Trace {
    const held = new Set<string>();
    for (const node of graph.parentOf.keys()) {
        for (let parent = graph.parentOf.get(node); parent !== undefined; parent = graph.parentOf.get(parent)) {
            if (parent === container) {
                held.add(node);
                break;
            }
        }
    }
    const start = new Set([container]);
    const up = walk(graph, graph.flowBackward, start, 1, held);
    const down = walk(graph, graph.flowForward, start, 1, held);
    const inside = union(held, start);
    const scope = new Set(held);
    for (const [id, { source, target }] of graph.edges) {
        if (inside.has(graph.ownerOf.get(source)!) && inside.has(graph.ownerOf.get(target)!)) {
            scope.add(id);
        }
    }
    // The edges it holds that no path runs along are its own as well.
    for (const [id, { source, target }] of graph.offWalk) {
        const [from, to] = [nodeAt(graph, source), nodeAt(graph, target)];
        if (from !== undefined && to !== undefined && inside.has(from) && inside.has(to)) {
            scope.add(id);
        }
    }
    return {
        focus: start,
        upstream: union(up.nodes, up.edges, up.ports),
        downstream: union(down.nodes, down.edges, down.ports),
        scope
    };
}

/**
 * The trace of the first selected element that has one: a node, a port (its
 * node), an edge or a container. `undefined` when nothing selected is any of
 * these.
 */
export function computeTrace(graph: TraceGraph, selected: readonly string[]): Trace | undefined {
    for (const id of selected) {
        if (graph.edges.has(id)) {
            return traceEdge(graph, id);
        }
        if (graph.offWalk.has(id)) {
            return withHeld(graph, traceOffWalk(graph, id));
        }
        const node = graph.parentOf.has(id) ? id : graph.ownerOf.get(id);
        if (node !== undefined && graph.parentOf.has(node)) {
            // A state is traced as a state, even one that holds nodes.
            const container = graph.containers.has(node) && !graph.states.has(node);
            return withHeld(graph, container ? traceContainer(graph, node) : traceNode(graph, node));
        }
    }
    return undefined;
}

/**
 * A container on a trace (an edge ends at it, or starts from it) is reached
 * whole: what it holds is left as it is, not faded as nodes off the trace are.
 */
function withHeld(graph: TraceGraph, trace: Trace): Trace {
    const reached = [...trace.upstream, ...trace.downstream].filter(id => graph.containers.has(id));
    if (reached.length === 0) {
        return trace;
    }
    const on = new Set(reached);
    const scope = new Set(trace.scope);
    for (const node of graph.parentOf.keys()) {
        for (let parent = graph.parentOf.get(node); parent !== undefined; parent = graph.parentOf.get(parent)) {
            if (on.has(parent)) {
                scope.add(node);
                break;
            }
        }
    }
    return { ...trace, scope };
}

/**
 * What the selection keeps in sight while its links are shown (its links'
 * ends, their edges and those edges' ends: selection-links.ts), and the other
 * drawings of what is selected, are read with the selection: they are left as
 * they are, not faded as nodes off the trace are. The rest the links leave
 * out fades by their rule, further than the trace fades it.
 */
export function withLinked(root: TraceElement, selected: readonly string[], trace: Trace): Trace {
    const kept = keptInSight(root, new Set(selected));
    if (kept.size === 0) {
        return trace;
    }
    return { ...trace, scope: new Set([...trace.scope, ...kept]) };
}

/** The trace of `selected` on `root`, with what its links lead to. */
function traceOf(root: TraceElement, graph: TraceGraph, selected: readonly string[]): Trace | undefined {
    const trace = computeTrace(graph, selected);
    return trace && withLinked(root, selected, trace);
}

/**
 * The classes a trace puts on each element. Every leaf node and edge off the
 * trace fades. A container never does: its opacity would multiply into every
 * node it holds, traced or not.
 */
export function traceClasses(graph: TraceGraph, trace: Trace): Record<string, string[]> {
    const classes: Record<string, string[]> = {};
    const add = (id: string, cssClass: string): void => {
        (classes[id] ??= []).push(cssClass);
    };
    for (const id of trace.scope) add(id, TraceCss.SCOPE);
    for (const id of trace.upstream) add(id, TraceCss.UPSTREAM);
    for (const id of trace.downstream) add(id, TraceCss.DOWNSTREAM);
    for (const id of trace.focus) add(id, TraceCss.FOCUS);
    const fade = (id: string): void => {
        if (!(id in classes)) {
            add(id, TraceCss.FADED);
        }
    };
    for (const node of graph.parentOf.keys()) {
        if (!graph.containers.has(node)) {
            fade(node);
        }
    }
    for (const edge of graph.edges.keys()) {
        fade(edge);
    }
    for (const edge of graph.offWalk.keys()) {
        fade(edge);
    }
    return classes;
}

/**
 * Puts a trace's classes on the model, or (`remove`) takes them off.
 * `selected`: what the trace is of. Given, the classes are worked out again
 * from each model the feedback is put on, so a model rebuilt under the same
 * selection (a bus opened, its member edges new) is traced as it now is, and
 * `classes` (those of the model the selection was made on) are not read. A
 * `remove` takes off whatever the trace put on, whatever `classes` says.
 */
export interface SelectionTraceFeedbackAction extends Action {
    kind: typeof SelectionTraceFeedbackAction.KIND;
    classes: Record<string, string[]>;
    selected?: string[];
    remove?: boolean;
}

export namespace SelectionTraceFeedbackAction {
    export const KIND = 'dialogramSelectionTraceFeedback';

    export function create(classes: Record<string, string[]>, remove = false, selected?: readonly string[]): SelectionTraceFeedbackAction {
        return { kind: KIND, classes, ...(selected ? { selected: [...selected] } : {}), ...(remove ? { remove: true } : {}) };
    }
}

/** The classes the trace of `selected` puts on `root` as it is now; empty when nothing selected is there. */
export function traceClassesOf(root: TraceElement, selected: readonly string[]): Record<string, string[]> {
    const graph = buildTraceGraph(root);
    const trace = traceOf(root, graph, selected);
    return trace ? traceClasses(graph, trace) : {};
}

/** Take off every class a trace put on `root`, whichever trace it was. */
export function removeTraceClasses(root: TraceElement): void {
    const visit = (element: TraceElement): void => {
        const added = tracedBy.get(element);
        if (added && added.size > 0) {
            element.cssClasses = (element.cssClasses ?? []).filter(cssClass => !added.has(cssClass));
            tracedBy.delete(element);
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
}

/** The classes the trace put on each element, so taking them off leaves everyone else's. */
const tracedBy = new WeakMap<object, Set<string>>();

/** Put `classes` on the elements of `root` they name (`remove`: take them off). */
export function applyTraceClasses(root: TraceElement, classes: Record<string, string[]>, remove = false): void {
    const visit = (element: TraceElement): void => {
        const wanted = classes[element.id];
        if (wanted) {
            const own = element.cssClasses ?? [];
            const added = tracedBy.get(element) ?? new Set<string>();
            if (remove) {
                const taken = new Set(wanted.filter(cssClass => added.delete(cssClass)));
                if (taken.size > 0) {
                    element.cssClasses = own.filter(cssClass => !taken.has(cssClass));
                }
            } else {
                const fresh = wanted.filter(cssClass => !own.includes(cssClass));
                if (fresh.length > 0) {
                    element.cssClasses = [...own, ...fresh];
                    fresh.forEach(cssClass => added.add(cssClass));
                    tracedBy.set(element, added);
                }
            }
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
}

/** Applies a {@link SelectionTraceFeedbackAction} to the model it is given, each time. */
@injectable()
export class SelectionTraceFeedbackCommand extends FeedbackCommand {
    static readonly KIND = SelectionTraceFeedbackAction.KIND;

    constructor(@inject(TYPES.Action) protected readonly action: SelectionTraceFeedbackAction) {
        super();
    }

    execute(context: CommandExecutionContext): GModelRoot {
        const root = context.root as unknown as TraceElement;
        if (this.action.remove === true) {
            removeTraceClasses(root);
        } else if (this.action.selected) {
            applyTraceClasses(root, traceClassesOf(root, this.action.selected));
        } else {
            applyTraceClasses(root, this.action.classes);
        }
        return context.root;
    }
}

/**
 * Draws the trace of each new selection, when the product asks for it. A new
 * trace withdraws the last one first; a selection that traces the same as the
 * last one changes nothing.
 */
@injectable()
export class SelectionTraceListener implements ISelectionListener {
    @inject(TYPES.IFeedbackActionDispatcher)
    @optional()
    protected readonly feedbackDispatcher?: IFeedbackActionDispatcher;

    private feedback?: Disposable;
    private shown = '';

    selectionChanged(root: Readonly<GModelRoot>, selectedElements: string[]): void {
        let classes: Record<string, string[]> | undefined;
        if (clientBehavior().selectionTrace === true && selectedElements.length > 0) {
            const graph = buildTraceGraph(root as unknown as TraceElement);
            const trace = traceOf(root as unknown as TraceElement, graph, selectedElements);
            classes = trace ? traceClasses(graph, trace) : undefined;
        }
        const key = classes ? JSON.stringify(classes) : '';
        if (key === this.shown) {
            return;
        }
        this.shown = key;
        this.feedback?.dispose();
        this.feedback = undefined;
        if (classes && this.feedbackDispatcher) {
            this.feedback = this.feedbackDispatcher.registerFeedback(
                this,
                [SelectionTraceFeedbackAction.create(classes, false, selectedElements)],
                [SelectionTraceFeedbackAction.create(classes, true)]
            );
        }
    }
}
