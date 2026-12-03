/**
 * The selection's path (`clientBehavior.selectionTrace`), after mlir-viewer's
 * trace highlighter.
 *
 * Pinned here:
 *
 *  - a node traces every path through it: all it leads from upstream, all it
 *    leads to downstream, the rest faded;
 *  - the walk reads a laid-out diagram left to right: a wire drawn back to
 *    the left (a handshake's `ready`, a loop's feedback) is walked against
 *    its arrow, so the trace follows the data past it;
 *  - on a cycle that remains (no layout) the walk comes back to the start
 *    and would light everything, so the trace is cut to the direct neighbours;
 *  - nested groups: the models are split by the server's own
 *    `splitEdgesAtGroups`, so the pieces and boundary ports are the ones the
 *    client is sent. A path crosses frames, at any depth, with every piece
 *    and boundary port on it drawn, and no group counted as a node on it;
 *  - a selected edge draws all its pieces and its two ends; a selected
 *    container draws what feeds it and what it feeds, and leaves what it
 *    holds as it is;
 *  - a container is never faded, since its opacity would fade its members;
 *  - the classes go on as feedback, only when the product asks, are withdrawn
 *    on the next selection, and take off only what they put on.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraceRole, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { splitEdgesAtGroups } from '../../diagram-server/src/model/group-edges';
import {
    applyTraceClasses,
    buildTraceGraph,
    computeTrace,
    SelectionTraceFeedbackAction,
    SelectionTraceFeedbackCommand,
    SelectionTraceListener,
    traceClasses,
    traceClassesOf,
    TraceCss,
    type TraceElement
} from '../src/selection-trace';

type El = TraceElement & { children?: El[] };

function node(name: string): El {
    return {
        id: name,
        type: WorkflowDiagramTypes.NODE_ACTOR,
        children: [
            { id: `${name}.in`, type: WorkflowDiagramTypes.PORT_INPUT },
            { id: `${name}.out`, type: WorkflowDiagramTypes.PORT_OUTPUT }
        ]
    };
}

function group(name: string, ...members: El[]): El {
    return { id: name, type: WorkflowDiagramTypes.NODE_GROUP, children: members };
}

function edge(from: string, to: string): El {
    return { id: `${from}->${to}`, type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: `${from}.out`, targetId: `${to}.in` };
}

/** A graph root holding `children`, its group-crossing edges split as the server splits them. */
function model(...children: El[]): El {
    splitEdgesAtGroups(children as any);
    return { id: 'root', type: WorkflowDiagramTypes.GRAPH, children };
}

function trace(root: El, ...selected: string[]) {
    const graph = buildTraceGraph(root);
    const result = computeTrace(graph, selected);
    return { graph, result: result!, classes: result ? traceClasses(graph, result) : {} };
}

const sorted = (set: Iterable<string>) => [...set].sort();

/**
 * A node laid out at `x`, as the server places it: its `in` port on the
 * west side, its `out` port on the east, and a handshake pair beside them,
 * the output `rdy` on the west (it answers the input) and the input `ack` on
 * the east.
 */
function placed(name: string, x: number): El {
    return {
        id: name,
        type: WorkflowDiagramTypes.NODE_ACTOR,
        position: { x, y: 0 },
        size: { width: 60, height: 40 },
        children: [
            { id: `${name}.in`, type: WorkflowDiagramTypes.PORT_INPUT, position: { x: -2, y: 10 }, size: { width: 4, height: 4 } },
            { id: `${name}.out`, type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: 58, y: 10 }, size: { width: 4, height: 4 } },
            { id: `${name}.rdy`, type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: -2, y: 20 }, size: { width: 4, height: 4 } },
            { id: `${name}.ack`, type: WorkflowDiagramTypes.PORT_INPUT, position: { x: 58, y: 20 }, size: { width: 4, height: 4 } }
        ]
    };
}

/** The `ready` wire answering `edge(to, from)`: drawn from `from`'s west side back to `to`'s east side. */
function ready(from: string, to: string): El {
    return { id: `${from}.rdy->${to}.ack`, type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: `${from}.rdy`, targetId: `${to}.ack` };
}

describe('a selected node', () => {
    it('traces every path through it, both ways, and fades the rest', () => {
        const root = model(node('a'), node('b'), node('c'), node('d'), node('x'),
            edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('x', 'd'));
        const { result, classes } = trace(root, 'b');
        expect(sorted(result.upstream)).toEqual(['a', 'a->b']);
        expect(sorted(result.downstream)).toEqual(['b->c', 'c', 'c->d', 'd']);
        expect(classes.x).toEqual([TraceCss.FADED]);
        expect(classes['x->d']).toEqual([TraceCss.FADED]);
        expect(classes.b).toEqual([TraceCss.FOCUS]);
    });

    it('is traced from a port of it too', () => {
        const root = model(node('a'), node('b'), edge('a', 'b'));
        expect(sorted(trace(root, 'b.in').result.upstream)).toEqual(['a', 'a->b']);
    });

    it('follows an edge that ends on a node itself, not on a port', () => {
        const root = model(node('a'), node('b'),
            { id: 'a=>b', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'a', targetId: 'b' });
        expect(sorted(trace(root, 'a').result.downstream)).toEqual(['a=>b', 'b']);
    });

    it('on a cycle, shows only the edges into it and out of it', () => {
        // s1 -> s2 -> s3 -> s1, and s3 -> s4: reachability would mark all four both ways.
        const root = model(node('s1'), node('s2'), node('s3'), node('s4'),
            edge('s1', 's2'), edge('s2', 's3'), edge('s3', 's1'), edge('s3', 's4'));
        const { result } = trace(root, 's1');
        expect(sorted(result.upstream)).toEqual(['s3', 's3->s1']);
        expect(sorted(result.downstream)).toEqual(['s1->s2', 's2']);
    });

    it('walks a wire drawn back to the left against its arrow, so a handshake is no cycle', () => {
        // a -> b -> c with the data, each ready answering back to the left:
        // by the arrows alone every neighbour pair is a cycle and the trace
        // from b would stop at a and c.
        const root = model(placed('a', 0), placed('b', 100), placed('c', 200), placed('d', 300),
            edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), ready('b', 'a'), ready('c', 'b'), ready('d', 'c'));
        const { result } = trace(root, 'b');
        expect(sorted(result.upstream)).toEqual(['a', 'a->b', 'b.rdy->a.ack']);
        expect(sorted(result.downstream)).toEqual(['b->c', 'c', 'c->d', 'c.rdy->b.ack', 'd', 'd.rdy->c.ack']);
    });

    it('reads a wire by where its nodes stand, so two nodes that overlap across the page do not turn it', () => {
        // b sits under a, a little to the right: b's input port is left of
        // a's output port, but b is not left of a.
        const root = model(placed('a', 0), placed('b', 50), edge('a', 'b'));
        const { result } = trace(root, 'a');
        expect(sorted(result.upstream)).toEqual([]);
        expect(sorted(result.downstream)).toEqual(['a->b', 'b']);
    });

    it('reads a loop left to right: its feedback wire is on the downstream side of the node it enters', () => {
        // s1 -> s2 -> s3 -> s1 laid out left to right, the wire back to s1
        // drawn right to left, and s3 -> s4.
        const root = model(placed('s1', 0), placed('s2', 100), placed('s3', 200), placed('s4', 300),
            edge('s1', 's2'), edge('s2', 's3'), edge('s3', 's1'), edge('s3', 's4'));
        const s1 = trace(root, 's1').result;
        expect(sorted(s1.upstream)).toEqual([]);
        expect(sorted(s1.downstream)).toEqual(['s1->s2', 's2', 's2->s3', 's3', 's3->s1', 's3->s4', 's4']);
        // From inside the loop, the feedback wire joins a node downstream to
        // one upstream and is on no path through s2: it stays off the trace.
        const s2 = trace(root, 's2').result;
        expect(sorted(s2.upstream)).toEqual(['s1', 's1->s2']);
        expect(sorted(s2.downstream)).toEqual(['s2->s3', 's3', 's3->s4', 's4']);
    });
});

describe('a selected state of an automaton', () => {
    /** A state at `x`, the transitions ending on it directly, as an automaton's do. */
    const state = (name: string, x: number): El => ({
        id: name, type: WorkflowDiagramTypes.NODE_STATE, position: { x, y: 0 }, size: { width: 60, height: 30 }
    });
    const transition = (from: string, to: string): El =>
        ({ id: `${from}=>${to}`, type: WorkflowDiagramTypes.EDGE_TRANSITION, sourceId: from, targetId: to });

    it('traces where it is come to from and where it goes, one transition each way, by the transitions’ direction', () => {
        // s1 -> s2 -> s3 -> s1, s3 -> s4, and s2 stays in s2. s3 sits left of s2,
        // so a wire would be read against its arrow; a transition is not.
        const root = model(state('s1', 0), state('s2', 300), state('s3', 100), state('s4', 400),
            transition('s1', 's2'), transition('s2', 's3'), transition('s3', 's1'), transition('s3', 's4'), transition('s2', 's2'));
        const { result, classes } = trace(root, 's2');
        expect(sorted(result.upstream)).toEqual(['s1', 's1=>s2']);
        // Staying in s2 is where it goes.
        expect(sorted(result.downstream)).toEqual(['s2=>s2', 's2=>s3', 's3']);
        for (const id of ['s4', 's3=>s1', 's3=>s4']) {
            expect(classes[id], id).toEqual([TraceCss.FADED]);
        }
    });

    it('is traced as a state when it holds a node, and its transitions are not turned for a selected container', () => {
        const held = { ...state('s2', 300), children: [{ ...node('inner'), position: { x: 5, y: 5 }, size: { width: 10, height: 10 } }] } as El;
        const root = model(state('s1', 0), held, state('s3', 100), transition('s1', 's2'), transition('s2', 's3'));
        const { result } = trace(root, 's2');
        expect(sorted(result.upstream)).toEqual(['s1', 's1=>s2']);
        expect(sorted(result.downstream)).toEqual(['s2=>s3', 's3']);
        // A group around s3 traced as a container: s2 => s3, drawn back to the left, still leads into it.
        const framed = model(state('s2', 300), group('g', state('s3', 100)), transition('s2', 's3'));
        expect(sorted(trace(framed, 'g').result.upstream)).toContain('s2');
    });

    it('beside the links of what is selected, leaves all they keep in sight as it is', () => {
        // The row x is linked to the transition a => b; c is none of it.
        const root = model(state('a', 0), state('b', 200), state('c', 400), node('x'), transition('a', 'b'), transition('b', 'c'));
        root.args = { [WorkflowDiagramMetadata.SELECTION_LINKS]: [{ id: 'l1', from: 'x', to: 'a=>b' }] };
        const classes = traceClassesOf(root, ['x']);
        for (const id of ['a=>b', 'a', 'b']) {
            expect(classes[id], id).toEqual([TraceCss.SCOPE]);
        }
        expect(classes['c']).toEqual([TraceCss.FADED]);
        expect(classes['b=>c']).toEqual([TraceCss.FADED]);
    });
});

describe('nested groups', () => {
    it('follows a path out of one group and into another, every piece drawn, no group on it', () => {
        const root = model(group('A', node('a')), group('B', node('b')), node('c'),
            edge('a', 'b'), edge('b', 'c'));
        const { result, classes } = trace(root, 'a');
        expect(sorted(result.downstream)).toEqual(sorted([
            'b', 'c',
            // a -> b: out of A, across (the middle piece keeps the edge's id), into B.
            'A::out::a.out::piece', 'a->b', 'B::in::b.in::piece',
            // b -> c: out of B to c at the root.
            'B::out::b.out::piece', 'b->c',
            // The boundary ports the pieces meet at.
            'A::out::a.out', 'B::in::b.in', 'B::out::b.out'
        ]));
        expect(classes.A).toBeUndefined();
        expect(classes.B).toBeUndefined();
    });

    it('crosses two frames on each side', () => {
        // a in A1 in A, b in B1 in B.
        const root = model(group('A', group('A1', node('a'))), group('B', group('B1', node('b'))), edge('a', 'b'));
        const { graph, result } = trace(root, 'b');
        expect(result.upstream).toContain('a');
        expect([...graph.edges.keys()].every(id => result.upstream.has(id))).toBe(true);
        expect(sorted([...result.upstream].filter(id => graph.passThrough.has(id))).length).toBe(4);
    });

    it('reaches only the side a shared way in leads to', () => {
        // x and y both enter G to reach m: they share one boundary port and one piece.
        const root = model(node('x'), node('y'), group('G', node('m')), node('z'), edge('x', 'm'), edge('y', 'm'), edge('x', 'z'));
        expect(sorted(trace(root, 'm').result.upstream).filter(id => !id.includes('::') && !id.includes('->'))).toEqual(['x', 'y']);
        const fromY = trace(root, 'y').result.downstream;
        expect(fromY).toContain('m');
        expect(fromY).not.toContain('z');
    });

    it('a selected piece draws the whole edge and its two ends', () => {
        const root = model(group('A', node('a')), group('B', node('b')), node('c'), edge('a', 'b'), edge('a', 'c'));
        const { graph, result } = trace(root, 'a->b');
        expect(sorted(result.upstream)).toEqual(['a']);
        expect(sorted(result.downstream)).toEqual(['b']);
        const pieces = [...graph.edges.keys()].filter(id => result.focus.has(id));
        expect(pieces).toContain('a->b');
        expect(pieces.length).toBe(3);
        expect(result.focus).not.toContain('a->c');
    });

    it('reaches a group an edge ends at, and leaves what that group holds as it is', () => {
        // x -> A (the group), A -> B (group to group), b1 -> c: edges that end at a frame, not at a member.
        const toGroup = (from: string, to: string): El => ({
            id: `${from}=>${to}`, type: WorkflowDiagramTypes.EDGE_CONNECTION,
            sourceId: from.startsWith('g') ? from : `${from}.out`, targetId: to
        });
        const root = model(node('x'), group('gA', node('a1')), group('gB', node('b1')), node('c'), node('far'),
            toGroup('x', 'gA'), toGroup('gA', 'gB'), edge('b1', 'c'));
        const selected = trace(root, 'x');
        // The group is on the path, as a node an edge ends at is.
        expect(selected.result.downstream.has('gA')).toBe(true);
        expect(selected.result.downstream.has('x=>gA')).toBe(true);
        // What it holds is neither on the path nor faded.
        expect(selected.classes.a1).toEqual([TraceCss.SCOPE]);
        expect(selected.classes.far).toEqual([TraceCss.FADED]);

        // The edge itself, selected: its two ends are x and the group.
        const edgeSelected = trace(root, 'x=>gA');
        expect(sorted(edgeSelected.result.upstream)).toEqual(['x']);
        expect(sorted(edgeSelected.result.downstream)).toEqual(['gA']);
        expect(edgeSelected.classes.a1).toEqual([TraceCss.SCOPE]);
    });

    it('a selected container draws what feeds it and what it feeds, and leaves what it holds alone', () => {
        const root = model(node('x'), group('G', node('g1'), node('g2')), node('y'), node('far'),
            edge('x', 'g1'), edge('g1', 'g2'), edge('g2', 'y'), edge('y', 'far'));
        const { result, classes } = trace(root, 'G');
        expect(result.upstream).toContain('x');
        expect(result.downstream).toContain('y');
        // One hop: what it feeds, not everything after that.
        expect(result.downstream).not.toContain('far');
        expect(sorted([...result.scope].filter(id => !id.includes('::')))).toEqual(['g1', 'g1->g2', 'g2']);
        expect(classes.g1).toEqual([TraceCss.SCOPE]);
        expect(classes.far).toEqual([TraceCss.FADED]);
        expect(result.upstream).not.toContain('g1');
        expect(result.downstream).not.toContain('g2');
    });
});

describe('a trace beside the selection’s links', () => {
    // a -> b on the diagram; v and w are joined to a only by links drawn on
    // selection; a2 is another drawing of what a draws; z is none of these.
    const linked = (): El => {
        const same = { [WorkflowDiagramMetadata.SAME_AS]: 'the-action' };
        const root = model({ ...node('a'), args: same }, node('b'), node('v'), node('w'), { ...node('a2'), args: same }, node('z'), edge('a', 'b'));
        root.args = { [WorkflowDiagramMetadata.SELECTION_LINKS]: [{ id: 'l1', from: 'v', to: 'a' }, { id: 'l2', from: 'a', to: 'w' }, { id: 'l3', from: 'z', to: 'b' }] };
        return root;
    };

    it('leaves what the links lead to, and the other drawings of the selection, unfaded', () => {
        const classes = traceClassesOf(linked(), ['a']);
        expect(classes['b']).toEqual([TraceCss.DOWNSTREAM]);
        for (const id of ['v', 'w', 'a2']) {
            expect(classes[id], id).toEqual([TraceCss.SCOPE]);
        }
        // Neither on the path nor at the end of a link of the selection.
        expect(classes['z']).toEqual([TraceCss.FADED]);
    });

    it('fades them as any node off the path when the selection has no link to them', () => {
        const classes = traceClassesOf(linked(), ['b']);
        expect(classes['a']).toEqual([TraceCss.UPSTREAM]);
        // z is at the other end of b's link; v, w and a2 are not b's.
        expect(classes['z']).toEqual([TraceCss.SCOPE]);
        for (const id of ['v', 'w', 'a2']) {
            expect(classes[id], id).toEqual([TraceCss.FADED]);
        }
    });
});

describe('the classes on the model', () => {
    it('go on and come off, leaving the classes the element had', () => {
        const root = model(node('a'), node('b'), edge('a', 'b'));
        root.children![0].cssClasses = ['mine', TraceCss.FOCUS];
        const { classes } = trace(root, 'b');
        applyTraceClasses(root, classes);
        expect(root.children![0].cssClasses).toEqual(['mine', TraceCss.FOCUS, TraceCss.UPSTREAM]);
        applyTraceClasses(root, classes, true);
        // FOCUS was there before the trace: not the trace's to take off.
        expect(root.children![0].cssClasses).toEqual(['mine', TraceCss.FOCUS]);
    });
});

describe('the trace on a model rebuilt under the same selection', () => {
    it('is worked out again from that model, and comes off whole', () => {
        const before = model(node('a'), node('b'), edge('a', 'b'));
        const { classes } = trace(before, 'b');
        const action = SelectionTraceFeedbackAction.create(classes, false, ['b']);
        // Rebuilt: a new node and edge into b that the first model did not have.
        const after = model(node('a'), node('c'), node('b'), edge('a', 'b'), edge('c', 'b'));
        new SelectionTraceFeedbackCommand(action).execute({ root: after } as any);
        expect(after.children!.find(c => c.id === 'c')!.cssClasses).toContain(TraceCss.UPSTREAM);
        new SelectionTraceFeedbackCommand(SelectionTraceFeedbackAction.create(classes, true)).execute({ root: after } as any);
        const traced = (element: any): boolean => [TraceCss.UPSTREAM, TraceCss.DOWNSTREAM, TraceCss.FOCUS, TraceCss.FADED, TraceCss.SCOPE]
            .some(cssClass => (element.cssClasses ?? []).includes(cssClass)) || (element.children ?? []).some(traced);
        expect(traced(after)).toBe(false);
    });
});

describe('the listener', () => {
    afterEach(() => {
        delete (globalThis as any).diagramIdentifier;
    });

    function listener() {
        const registered: Array<{ actions: SelectionTraceFeedbackAction[]; dispose: ReturnType<typeof vi.fn> }> = [];
        const dispatcher = {
            registerFeedback: vi.fn((_emitter: unknown, actions: SelectionTraceFeedbackAction[]) => {
                const entry = { actions, dispose: vi.fn() };
                registered.push(entry);
                return { dispose: entry.dispose };
            })
        };
        const instance = new SelectionTraceListener();
        (instance as any).feedbackDispatcher = dispatcher;
        return { instance, dispatcher, registered };
    }

    const root = () => model(node('a'), node('b'), edge('a', 'b'));

    it('draws nothing unless the product asks for it', () => {
        const { instance, dispatcher } = listener();
        instance.selectionChanged(root() as any, ['a']);
        expect(dispatcher.registerFeedback).not.toHaveBeenCalled();
    });

    it('registers the trace as feedback, once per trace, and withdraws it on the next', () => {
        (globalThis as any).diagramIdentifier = { clientBehavior: { selectionTrace: true } };
        const { instance, dispatcher, registered } = listener();
        instance.selectionChanged(root() as any, ['a']);
        expect(registered[0].actions[0].classes.b).toEqual([TraceCss.DOWNSTREAM]);
        instance.selectionChanged(root() as any, ['a']);
        expect(dispatcher.registerFeedback).toHaveBeenCalledTimes(1);
        instance.selectionChanged(root() as any, ['b']);
        expect(registered[0].dispose).toHaveBeenCalled();
        expect(registered[1].actions[0].classes.a).toEqual([TraceCss.UPSTREAM]);
        instance.selectionChanged(root() as any, []);
        expect(registered[1].dispose).toHaveBeenCalled();
        expect(dispatcher.registerFeedback).toHaveBeenCalledTimes(2);
    });
});

/**
 * What a server says of its model, for a diagram whose nodes and edges are of
 * its own types: which way it runs, and the part a node or an edge has in a
 * trace. The nodes here are plain ones on purpose: none of this goes by a type.
 */
describe('what the model says of a trace', () => {
    type Flow = 'DOWN' | 'RIGHT' | undefined;

    /** A node `along` the flow, with two inputs where the flow enters it and two outputs where it leaves. */
    function at(name: string, along: number, flow: Flow, args?: Record<string, unknown>): El {
        const down = flow === 'DOWN';
        const port = (id: string, type: string, across: number, far: boolean): El => ({
            id: `${name}.${id}`,
            type,
            position: down ? { x: across, y: far ? 20 : 0 } : { x: far ? 40 : 0, y: across },
            size: { width: 4, height: 4 }
        });
        return {
            id: name,
            type: WorkflowDiagramTypes.NODE_ACTOR,
            position: down ? { x: 0, y: along } : { x: along, y: 0 },
            size: { width: 40, height: 20 },
            children: [
                port('in', WorkflowDiagramTypes.PORT_INPUT, 5, false),
                port('out', WorkflowDiagramTypes.PORT_OUTPUT, 5, true),
                port('in2', WorkflowDiagramTypes.PORT_INPUT, 15, false),
                port('out2', WorkflowDiagramTypes.PORT_OUTPUT, 15, true)
            ],
            ...(args ? { args } : {})
        };
    }

    const wire = (id: string, from: string, to: string, args?: Record<string, unknown>): El =>
        ({ id, type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: from, targetId: to, ...(args ? { args } : {}) });

    const flowing = (flow: Flow, ...children: El[]): El => ({
        id: 'root',
        type: WorkflowDiagramTypes.GRAPH,
        children,
        ...(flow ? { args: { [WorkflowDiagramMetadata.FLOW_DIRECTION]: flow } } : {})
    });

    const role = (value: string) => ({ [WorkflowDiagramMetadata.TRACE]: value });

    /** The nodes on each side of the selection. */
    function sides(root: El, ...selected: string[]) {
        const { graph, result } = trace(root, ...selected);
        const nodes = (ids: Iterable<string>) => sorted([...ids].filter(id => graph.parentOf.has(id)));
        return { up: nodes(result.upstream), down: nodes(result.downstream) };
    }

    describe('which way the diagram runs', () => {
        /** entry -> header -> body -> latch -> exit, and latch back to header. */
        const loop = (drawn: Flow, said: Flow) => flowing(said,
            at('entry', 0, drawn), at('header', 100, drawn), at('body', 200, drawn), at('latch', 300, drawn), at('exit', 400, drawn),
            wire('e0', 'entry.out', 'header.in'), wire('e1', 'header.out', 'body.in'), wire('e2', 'body.out', 'latch.in'),
            wire('back', 'latch.out', 'header.in2'), wire('e3', 'latch.out2', 'exit.in'));

        it('reads a diagram that runs down from the top down: a wire drawn back up is walked against its arrow', () => {
            expect(sides(loop('DOWN', 'DOWN'), 'body')).toEqual({ up: ['entry', 'header'], down: ['exit', 'latch'] });
            expect(sides(loop('DOWN', 'DOWN'), 'header')).toEqual({ up: ['entry'], down: ['body', 'exit', 'latch'] });
        });

        it('reads left to right when the model says so, and when it says nothing', () => {
            for (const said of ['RIGHT', undefined] as Flow[]) {
                expect(sides(loop('RIGHT', said), 'body'), String(said)).toEqual({ up: ['entry', 'header'], down: ['exit', 'latch'] });
            }
        });

        it('does not turn a wire by where it is drawn across the flow', () => {
            // Drawn down the page and read left to right: every node stands at
            // the same place across it, no wire is turned, and the loop is a
            // cycle, cut to the neighbours.
            expect(sides(loop('DOWN', undefined), 'body')).toEqual({ up: ['header'], down: ['latch'] });
        });
    });

    describe('a node that is only a frame', () => {
        /** a -> [C: b] -> d, the two edges cut at C, which is no group by its type. */
        const framed = (args?: Record<string, unknown>) => {
            const inside = at('b', 30, 'DOWN');
            const frame: El = {
                id: 'C', type: WorkflowDiagramTypes.NODE_ACTOR, position: { x: 0, y: 100 }, size: { width: 80, height: 100 },
                children: [
                    { id: 'C.in', type: WorkflowDiagramTypes.PORT_INPUT, position: { x: 20, y: 0 }, size: { width: 4, height: 4 } },
                    { id: 'C.out', type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: 20, y: 96 }, size: { width: 4, height: 4 } },
                    inside
                ],
                ...(args ? { args } : {})
            };
            return flowing('DOWN', at('a', 0, 'DOWN'), frame, at('d', 300, 'DOWN'),
                wire('a-C', 'a.out', 'C.in'), wire('C-b', 'C.in', 'b.in'), wire('b-C', 'b.out', 'C.out'), wire('C-d', 'C.out', 'd.in'));
        };

        it('is passed through, and is not on the path', () => {
            expect(sides(framed(role(TraceRole.FRAME)), 'a')).toEqual({ up: [], down: ['b', 'd'] });
            // Without the word of its server it is a node as any other, on the path.
            expect(sides(framed(), 'a').down).toContain('C');
        });

        it('lets a selected piece draw the whole edge and the nodes at its real ends', () => {
            const { result } = trace(framed(role(TraceRole.FRAME)), 'C-b');
            expect(sorted(result.focus)).toEqual(['C-b', 'C.in', 'a-C']);
            expect(sorted(result.upstream)).toEqual(['a']);
            expect(sorted(result.downstream)).toEqual(['b']);
        });

        it('selected, draws what feeds it and what it feeds, and leaves what it holds as it is', () => {
            const { result, classes } = trace(framed(role(TraceRole.FRAME)), 'C');
            expect(sorted(result.upstream)).toEqual(['a', 'a-C']);
            expect(sorted(result.downstream)).toEqual(['C-d', 'd']);
            expect(classes.b).toEqual([TraceCss.SCOPE]);
        });

        it('keeps the place of its ports: a frame is long, and a piece inside it runs from its edge', () => {
            // b sits in the upper half of C. Read from C's middle, the piece
            // from C's input to b would run back up and be turned.
            expect(sides(framed(role(TraceRole.FRAME)), 'b')).toEqual({ up: ['a'], down: ['d'] });
        });

        it('is one while it holds a node: drawn closed, it is on the path as any node and passes it on', () => {
            const closed = flowing('DOWN', at('a', 0, 'DOWN'), at('C', 100, 'DOWN', role(TraceRole.FRAME)), at('d', 200, 'DOWN'),
                wire('a-C', 'a.out', 'C.in'), wire('C-d', 'C.out', 'd.in'));
            expect(sides(closed, 'a')).toEqual({ up: [], down: ['C', 'd'] });
            expect(trace(closed, 'a').classes.C).toEqual([TraceCss.DOWNSTREAM]);
        });

        it('holds a node that sits under a compartment of it', () => {
            const root = framed(role(TraceRole.FRAME));
            const frame = root.children!.find(child => child.id === 'C')!;
            const [input, output, inside] = frame.children!;
            frame.children = [input, output, { id: 'C.body', type: 'comp:body', children: [inside] }];
            expect(sides(root, 'a')).toEqual({ up: [], down: ['b', 'd'] });
        });
    });

    describe('an edge that ends at a pin with nothing beyond it', () => {
        /** [F: arg -> b, c] with nothing wired to `arg` from outside F. */
        const argument = (frame: Partial<El>) => flowing(undefined,
            { id: 'F', position: { x: 0, y: 0 }, size: { width: 300, height: 100 }, ...frame,
                children: [
                    { id: 'F.arg', type: frame.type === WorkflowDiagramTypes.NODE_GROUP ? WorkflowDiagramTypes.PORT_GROUP_BOUNDARY : WorkflowDiagramTypes.PORT_INPUT,
                        position: { x: 0, y: 20 }, size: { width: 4, height: 4 } },
                    at('b', 100, undefined), at('c', 200, undefined)
                ] } as El,
            wire('arg', 'F.arg', 'b.in'));

        it('ends at the frame the pin sits on, and what the frame holds fades as anywhere', () => {
            for (const frame of [
                { type: WorkflowDiagramTypes.NODE_ACTOR, args: role(TraceRole.FRAME) },
                { type: WorkflowDiagramTypes.NODE_GROUP }
            ]) {
                const { result, classes } = trace(argument(frame), 'arg');
                expect(sorted(result.upstream), frame.type).toEqual(['F']);
                expect(sorted(result.downstream), frame.type).toEqual(['b']);
                // F is where the edge ends, not a container reached whole.
                expect(classes.c, frame.type).toEqual([TraceCss.FADED]);
            }
        });

        it('from one pin of a frame to another of it, has the frame at both ends', () => {
            const root = argument({ type: WorkflowDiagramTypes.NODE_ACTOR, args: role(TraceRole.FRAME) });
            root.children![0].children!.push({ id: 'F.res', type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: 296, y: 20 }, size: { width: 4, height: 4 } });
            root.children!.push(wire('through', 'F.arg', 'F.res'));
            const { result } = trace(root, 'through');
            expect(sorted(result.upstream)).toEqual(['F']);
            expect(sorted(result.downstream)).toEqual(['F']);
        });
    });

    describe('a node a path ends at', () => {
        const cell = role(TraceRole.STOP);

        it('is reached from both sides and passes nothing on', () => {
            // The cell drawn first; the write comes back into it from the far end.
            const root = flowing(undefined,
                at('cell', 0, undefined, cell), at('get', 100, undefined), at('add', 200, undefined), at('set', 300, undefined),
                wire('read', 'cell.out', 'get.in'), wire('e1', 'get.out', 'add.in'), wire('e2', 'add.out', 'set.in'),
                wire('write', 'set.out', 'cell.in'));
            expect(sides(root, 'add')).toEqual({ up: ['cell', 'get'], down: ['cell', 'set'] });
            // From the cell: what writes it, and what reads it.
            expect(sides(root, 'cell')).toEqual({ up: ['set'], down: ['get'] });
        });

        it('without the word of its server passes the path on, and the write drawn back is turned', () => {
            const root = flowing(undefined,
                at('cell', 0, undefined), at('get', 100, undefined), at('set', 200, undefined), at('far', 300, undefined),
                wire('read', 'cell.out', 'get.in'), wire('write', 'set.out', 'cell.in'), wire('on', 'get.out', 'far.in'));
            expect(sides(root, 'set')).toEqual({ up: ['cell'], down: [] });
            const stopped = flowing(undefined,
                at('cell', 0, undefined, cell), at('get', 100, undefined), at('set', 200, undefined), at('far', 300, undefined),
                wire('read', 'cell.out', 'get.in'), wire('write', 'set.out', 'cell.in'), wire('on', 'get.out', 'far.in'));
            expect(sides(stopped, 'set')).toEqual({ up: [], down: ['cell'] });
        });

        it('selected, is traced as any node: all that leads to what writes it, and all that what reads it leads to', () => {
            // w0 -> set -> [cell] -> get -> far: nothing that reads the cell leads back to it.
            const root = flowing(undefined,
                at('w0', 0, undefined), at('set', 100, undefined), at('cell', 200, undefined, cell), at('get', 300, undefined), at('far', 400, undefined),
                wire('a', 'w0.out', 'set.in'), wire('write', 'set.out', 'cell.in'), wire('read', 'cell.out', 'get.in'), wire('b', 'get.out', 'far.in'));
            expect(sides(root, 'cell')).toEqual({ up: ['set', 'w0'], down: ['far', 'get'] });
        });

        it('reads every piece that shares a frame port with a write by its arrow, so a reader drawn before the frame is no writer', () => {
            // [F: set] writes the cell and feeds `other` through one port of F, and `other` is drawn before F.
            const root = flowing(undefined,
                at('other', 0, undefined),
                { id: 'F', type: WorkflowDiagramTypes.NODE_ACTOR, args: role(TraceRole.FRAME),
                    position: { x: 100, y: 0 }, size: { width: 100, height: 60 },
                    children: [
                        { id: 'F.out', type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: 96, y: 20 }, size: { width: 4, height: 4 } },
                        at('set', 20, undefined)
                    ] },
                at('cell', 300, undefined, cell),
                wire('in', 'set.out', 'F.out'), wire('write', 'F.out', 'cell.in'), wire('also', 'F.out', 'other.in'));
            expect(sides(root, 'other')).toEqual({ up: ['set'], down: [] });
            expect(sides(root, 'cell')).toEqual({ up: ['set'], down: [] });
        });

        it('keeps the arrow of every piece of a write, across the frame it crosses', () => {
            // The cell sits above the frame, and the frame's output is at its
            // top, above the write inside it: both pieces run up the page.
            const root = flowing('DOWN',
                at('cell', 0, 'DOWN', cell),
                { id: 'act', type: WorkflowDiagramTypes.NODE_ACTOR, args: role(TraceRole.FRAME),
                    position: { x: 0, y: 100 }, size: { width: 80, height: 200 },
                    children: [
                        { id: 'act.out', type: WorkflowDiagramTypes.PORT_OUTPUT, position: { x: 60, y: 0 }, size: { width: 4, height: 4 } },
                        at('set', 150, 'DOWN')
                    ] },
                wire('w-in', 'set.out', 'act.out'), wire('w-out', 'act.out', 'cell.in'));
            expect(sides(root, 'set')).toEqual({ up: [], down: ['cell'] });
            expect(sides(root, 'cell')).toEqual({ up: ['set'], down: [] });
        });
    });

    describe('an edge read by its arrow', () => {
        /** s0 -> s1 -> s2 -> s0, the last drawn back to the left. */
        const ring = (args?: Record<string, unknown>) => flowing(undefined,
            at('s0', 0, undefined), at('s1', 100, undefined), at('s2', 200, undefined),
            wire('t0', 's0.out', 's1.in', args), wire('t1', 's1.out', 's2.in', args), wire('t2', 's2.out', 's0.in', args));

        it('is not turned by where its ends are drawn, so a ring of them is cut to the neighbours', () => {
            expect(sides(ring(role(TraceRole.BY_ARROW)), 's0')).toEqual({ up: ['s2'], down: ['s1'] });
            // Wires, read as drawn: s2 -> s0 runs back, and s0 is where the path starts.
            expect(sides(ring(), 's0')).toEqual({ up: [], down: ['s1', 's2'] });
        });
    });

    describe('an edge no path runs along', () => {
        /** a before b, an order between the two nodes themselves, and a -> c, a wire. */
        const ordered = (args?: Record<string, unknown>) => flowing(undefined,
            at('a', 0, undefined), at('b', 100, undefined), at('c', 200, undefined),
            { id: 'order', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'a', targetId: 'b', ...(args ? { args } : {}) },
            wire('a-c', 'a.out', 'c.in'));

        it('is not walked, and fades with what is off the path', () => {
            const { classes } = trace(ordered(role(TraceRole.OFF)), 'a');
            expect(sides(ordered(role(TraceRole.OFF)), 'a')).toEqual({ up: [], down: ['c'] });
            expect(classes.order).toEqual([TraceCss.FADED]);
            expect(classes.b).toEqual([TraceCss.FADED]);
            // An edge between two nodes is a path where its server does not say otherwise.
            expect(sides(ordered(), 'a')).toEqual({ up: [], down: ['b', 'c'] });
        });

        it('selected, is drawn with the two nodes it joins', () => {
            const { result, classes } = trace(ordered(role(TraceRole.OFF)), 'order');
            expect(sorted(result.focus)).toEqual(['order']);
            expect(sorted(result.upstream)).toEqual(['a']);
            expect(sorted(result.downstream)).toEqual(['b']);
            expect(classes.c).toEqual([TraceCss.FADED]);
            expect(classes['a-c']).toEqual([TraceCss.FADED]);
        });

        it('held by a selected container, is left as it is with the rest of what the container holds', () => {
            const root = flowing(undefined,
                { id: 'F', type: WorkflowDiagramTypes.NODE_ACTOR, args: role(TraceRole.FRAME),
                    position: { x: 0, y: 0 }, size: { width: 300, height: 60 },
                    children: [at('a', 20, undefined), at('b', 120, undefined)] },
                at('out', 400, undefined),
                { id: 'order', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'a', targetId: 'b', args: role(TraceRole.OFF) },
                { id: 'outside', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'b', targetId: 'out', args: role(TraceRole.OFF) },
                wire('a-b', 'a.out', 'b.in'));
            const { classes } = trace(root, 'F');
            expect(classes['a-b']).toEqual([TraceCss.SCOPE]);
            expect(classes.order).toEqual([TraceCss.SCOPE]);
            // One that leaves the container is not held by it.
            expect(classes.outside).toEqual([TraceCss.FADED]);
        });
    });
});
