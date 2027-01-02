// @vitest-environment happy-dom
/**
 * A node takes its firing's outcome when the firing's end says it, as the
 * Running agents strip and the chat do, and a stopped firing is drawn stopped,
 * not failed.
 *
 * The node's run state comes from two sources besides the firing's end: the
 * server's marks from the run's record (`cal-node-active` while the record
 * lists it active, `cal-node-error` where the record's error is), and the
 * published states the client's painter puts on with the same classes. A
 * firing that failed was left active in the record until the run ended, so
 * its node kept the running ring beside a card that said failed. The fold of
 * the run's events now hands the painter each firing that ended failed or
 * stopped, and the painter puts the outcome on its node as an arg of its own
 * (`FIRING_OUTCOME`), and takes nothing else off. The node is drawn with the
 * outcome over every other run state while it is on (`nodeRunState`, the node
 * view, and the postprocessor that takes the hidden classes off the drawing
 * after the platform has copied the model's classes onto it), and with them
 * again, as they are then, once it is off.
 *
 * Placement is by the firing's instance path from the run's root and the
 * view's own path (`wf:runViewPath`), on a model made by the server's real
 * transform.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND, WorkflowDiagramMetadata as M } from '@dialogram/shared';
import { RunAgentStreamActionHandler, liveFiringError, liveFiringOutcome } from '../src/editing-action-handlers';
import {
    EXECUTION_STATUS_CLASS,
    ExecutionStatesFeedbackAction,
    ExecutionStatesFeedbackCommand,
    FiringOutcomePostprocessor,
    firingErrorOf,
    applyExecutionStates,
    nodeRunState,
    setExecutionStatePainter,
    showExecutionStates,
    shownFiringOutcomes,
    __resetExecutionStatesForTests
} from '../src/execution-states';
import { ExecutionOverlayMessageBridge } from '../src/execution-overlay-message-bridge';
import { __testables } from '../src/views';
import { GraphGModelSource } from '../../diagram-server/src/model/graph-gmodel-source';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '../src/diagram-client.css'), 'utf8');

type Element = { id: string; type?: string; args?: Record<string, unknown>; cssClasses?: string[]; children?: Element[] };

/** A view's model: its root (with the run's view path, as the server sets it) and nodes whose id is not their name. */
function model(names: string[], viewPath: string[] | undefined = []): { root: Element; node: Record<string, Element> } {
    const node: Record<string, Element> = {};
    for (const name of names) {
        node[name] = { id: `node-${name}-001`, type: 'node:actor', args: { [M.ENTITY_NAME]: name }, cssClasses: ['workflow-node'] };
    }
    const root: Element = { id: 'root', args: viewPath ? { 'wf:runViewPath': viewPath } : {}, children: Object.values(node) };
    return { root, node };
}

/** What the server stamps on a node from the run's record. */
function recordSays(element: Element, status: 'running' | 'failed' | 'stopped'): void {
    const [arg, cssClass] = status === 'running' ? [M.IS_EXECUTING, 'cal-node-active']
        : status === 'failed' ? [M.IS_ERRORED, 'cal-node-error'] : [M.IS_STOPPED, 'cal-node-stopped'];
    element.args![arg] = true;
    element.cssClasses = [...(element.cssClasses ?? []), cssClass];
}

/**
 * The run-state classes of a node's drawing: every class of the model copied
 * on as the platform does, then the outcome's postprocessor.
 */
function drawn(element: Element): string {
    const vnode: any = { data: { class: Object.fromEntries((element.cssClasses ?? []).map(c => [c, true])) } };
    new FiringOutcomePostprocessor().decorate(vnode, element);
    return Object.entries(vnode.data.class).filter(([c, on]) => on && c.startsWith('cal-node-')).map(([c]) => c).sort().join(' ');
}

function send(events: Array<Record<string, unknown>>): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.src', events } as never);
}

const ended = (instance: string, outcome: string, fire = 0) => [
    { type: 'agent.message.start', instance, fire },
    { type: 'agent.message.end', instance, fire, outcome }
];

/**
 * The feedback as the bridge registers it: the last one withdrawn from the
 * model shown, then the new one applied; a new model gets the one registered.
 */
function feedback() {
    let registered: { states: any[]; outcomes: any[] } | undefined;
    const shown = {
        root: undefined as Element | undefined,
        setModel(root: Element) {
            shown.root = root;
            if (registered) applyExecutionStates(root, registered.states, false, registered.outcomes);
        }
    };
    setExecutionStatePainter((states, outcomes = []) => {
        if (registered && shown.root) applyExecutionStates(shown.root, registered.states, true, registered.outcomes);
        registered = states.length > 0 || outcomes.length > 0 ? { states: [...states], outcomes: [...outcomes] } : undefined;
        if (registered && shown.root) applyExecutionStates(shown.root, registered.states, false, registered.outcomes);
    });
    return shown;
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
});

afterEach(() => {
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
});

describe('a stopped state in the stock overlay', () => {
    it('is a status of its own, drawn with a class of its own', () => {
        expect(EXECUTION_STATUS_CLASS.stopped).toBe('cal-node-stopped');
        const { root, node } = model(['a']);
        applyExecutionStates(root as never, [{ nodeId: 'node-a-001', status: 'stopped' }]);
        expect(drawn(node.a)).toBe('cal-node-stopped');
    });

    it("is drawn in the colour Stop has while a run is stopping, dashed, as a failed node's red is drawn", () => {
        const rule = css.match(/\.workflow-node\.cal-node-stopped \.node-body\s*\{([^}]*)\}/)?.[1] ?? '';
        expect(rule).toMatch(/stroke:\s*var\(--vscode-editorWarning-foreground/);
        expect(rule).toMatch(/stroke-dasharray:\s*6 3/);
        expect(css).toMatch(/\.workflow-node\.selected\.cal-node-stopped \.node-body/);
    });

    it('is read with every run state in a word a screen reader reads, the outcome over the rest', () => {
        expect(nodeRunState({ args: { [M.IS_STOPPED]: true }, cssClasses: [] }).word).toBe('stopped');
        expect(nodeRunState({ args: {}, cssClasses: ['cal-node-stopped', 'cal-node-error'] }).word).toBe('stopped');
        expect(nodeRunState({ args: {}, cssClasses: ['cal-node-error'] }).word).toBe('failed');
        expect(nodeRunState({ args: {}, cssClasses: ['cal-node-active'] }).word).toBe('running');
        expect(nodeRunState({ args: {}, cssClasses: ['cal-node-finished'] }).word).toBe('succeeded');
        // A fault in the source is not a run's failure.
        expect(nodeRunState({ args: {}, cssClasses: ['cal-node-graph-error'] }).word).toBeUndefined();
        const under = nodeRunState({ args: { [M.FIRING_OUTCOME]: 'failed', [M.IS_STOPPED]: true }, cssClasses: ['cal-node-active', 'cal-node-stopped'] });
        expect(under).toEqual({ executing: false, finished: false, failed: true, stopped: false, word: 'failed' });
    });
});

describe('the node, as its view draws it', () => {
    const { renderEntityNode } = __testables;
    const render = (args: Record<string, unknown>, cssClasses: string[] = []): any => renderEntityNode(
        { id: 'node-writer-001', type: 'node:actor', position: { x: 0, y: 0 }, size: { width: 120, height: 48 }, args: { [M.ENTITY_NAME]: 'writer', ...args }, cssClasses, children: [] } as any,
        { renderChildren: () => [] } as any,
        () => ({})
    );
    const classes = (vnode: any) => Object.entries(vnode.props?.class ?? {}).filter(([c, on]) => on && c.startsWith('cal-node-')).map(([c]) => c).sort();
    const title = (vnode: any) => vnode.children.find((child: any) => child?.tag === 'title')?.children?.[0];

    it('says the node and its state in a title, by its name, not its id', () => {
        expect(title(render({}, ['cal-node-error']))).toBe('writer: failed');
        expect(title(render({ [M.FIRING_OUTCOME]: 'stopped' }, ['cal-node-active']))).toBe('writer: stopped');
        expect(title(render({}, []))).toBeUndefined();
    });

    it('says why a failed firing failed, on a second line after a full stop, from the events or the record alike', () => {
        expect(title(render({ [M.FIRING_OUTCOME]: 'failed', [M.FIRING_ERROR]: 'no reply' }))).toBe('writer: failed.\nno reply');
        expect(title(render({ [M.RECORDED_FIRING_OUTCOME]: 'failed', [M.RECORDED_FIRING_ERROR]: 'no reply' }))).toBe('writer: failed.\nno reply');
        // The reason goes with the end drawn: the events' word, which gave none.
        expect(title(render({ [M.FIRING_OUTCOME]: 'failed', [M.RECORDED_FIRING_OUTCOME]: 'failed', [M.RECORDED_FIRING_ERROR]: 'no reply' }))).toBe('writer: failed');
        // A stopped firing, and a node the record's error names, say no reason.
        expect(title(render({ [M.FIRING_OUTCOME]: 'stopped', [M.FIRING_ERROR]: 'interrupted' }))).toBe('writer: stopped');
        expect(title(render({ [M.IS_ERRORED]: true, [M.RECORDED_FIRING_ERROR]: 'no reply' }))).toBe('writer: failed');
        // The events' error is cut as the record's is.
        const long = 'x'.repeat(200);
        expect(title(render({ [M.FIRING_OUTCOME]: 'failed', [M.FIRING_ERROR]: long }))).toBe(`writer: failed.\n${'x'.repeat(159)}\u2026`);
    });

    it('says what its producer adds about it, after its state, if any, and the reason', () => {
        const note = { [M.NODE_NOTE]: 'One connection of it is not drawn.' };
        expect(title(render(note))).toBe('writer.\nOne connection of it is not drawn.');
        expect(title(render(note, ['cal-node-active']))).toBe('writer: running.\nOne connection of it is not drawn.');
        expect(title(render({ ...note, [M.FIRING_OUTCOME]: 'failed', [M.FIRING_ERROR]: 'no reply' }))).toBe('writer: failed.\nno reply\nOne connection of it is not drawn.');
        expect(title(render({ ...note, [M.SYMBOL]: 'and' }))).toBe('writer.\nOne connection of it is not drawn.');
    });

    it('says why on a node drawn as a symbol too', () => {
        expect(title(render({ [M.SYMBOL]: 'and', [M.FIRING_OUTCOME]: 'failed', [M.FIRING_ERROR]: 'no reply' }))).toBe('writer: failed.\nno reply');
    });

    it("says no reason from an earlier run's record once the window has seen another run start", () => {
        const node: any = { id: 'node-writer-001', args: { [M.ENTITY_NAME]: 'writer', [M.RECORDED_FIRING_OUTCOME]: 'failed', [M.RECORDED_FIRING_ERROR]: 'no reply' }, cssClasses: [] };
        const root: any = { id: 'root', args: { [M.LIVE_RUN]: { runId: 'r2', active: true }, 'wf:viewerOverlayRunId': 'r1' }, children: [node] };
        node.parent = root;
        expect(firingErrorOf(node)).toBeUndefined();
        root.args['wf:viewerOverlayRunId'] = 'r2';
        expect(firingErrorOf(node)).toBe('no reply');
    });

    it('takes the events’ error off with the outcome, and off a node whose next outcome gave none', () => {
        const root: any = { id: 'root', type: 'graph', args: { 'wf:runViewPath': [] }, children: [{ id: 'node-writer', type: 'node:actor', args: { [M.ENTITY_NAME]: 'writer', 'wf:entityInstanceName': 'writer' }, cssClasses: [], children: [] }] };
        const writer = root.children[0];
        const failed = [{ instancePath: ['writer'], status: 'failed' as const, error: 'no reply' }];
        applyExecutionStates(root, [], false, failed);
        expect(writer.args[M.FIRING_ERROR]).toBe('no reply');
        applyExecutionStates(root, [], true, failed);
        expect(writer.args[M.FIRING_ERROR]).toBeUndefined();
        applyExecutionStates(root, [], false, failed);
        applyExecutionStates(root, [], false, [{ instancePath: ['writer'], status: 'failed' }]);
        expect(writer.args[M.FIRING_ERROR]).toBeUndefined();
        expect(writer.args[M.FIRING_OUTCOME]).toBe('failed');
    });

    it('draws a stopped node stopped, though the record also says failed', () => {
        const vnode = render({ [M.IS_STOPPED]: true, [M.IS_ERRORED]: true });
        expect(classes(vnode)).toEqual(['cal-node-error', 'cal-node-stopped']);
        expect(title(vnode)).toBe('writer: stopped');
    });

    it("draws the outcome's class and none of the states it hides", () => {
        expect(classes(render({ [M.FIRING_OUTCOME]: 'stopped' }, ['cal-node-active', 'cal-node-error']))).toEqual(['cal-node-stopped']);
        expect(classes(render({ [M.FIRING_OUTCOME]: 'failed', [M.IS_EXECUTING]: true }))).toEqual(['cal-node-error']);
    });

    it('takes the classes the outcome hides off the drawing, after the platform has copied them on', () => {
        const node: Element = { id: 'n', args: { [M.FIRING_OUTCOME]: 'stopped' }, cssClasses: ['workflow-node', 'cal-node-active', 'cal-node-error', 'cal-node-finished'] };
        expect(drawn(node)).toBe('cal-node-stopped');
        node.cssClasses!.push('cal-node-graph-error');
        expect(drawn(node)).toBe('cal-node-error cal-node-graph-error cal-node-stopped');
        delete node.args![M.FIRING_OUTCOME];
        expect(drawn(node)).toBe('cal-node-active cal-node-error cal-node-finished cal-node-graph-error');
    });
});

describe("a firing's end, on its node, beside its other sources", () => {
    it('a failed firing turns its node failed while another agent still runs, the ring hidden', () => {
        const shown = feedback();
        const { root, node } = model(['writer', 'other']);
        recordSays(node.writer, 'running');
        recordSays(node.other, 'running');
        shown.setModel(root);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'other', fire: 0 }, ...ended('writer', 'failed')]);
        expect(drawn(node.writer)).toBe('cal-node-error');
        expect(drawn(node.other)).toBe('cal-node-active');
    });

    it('a firing that ended well leaves its node to its other sources', () => {
        const shown = feedback();
        const { root, node } = model(['writer']);
        recordSays(node.writer, 'running');
        shown.setModel(root);
        send([{ type: 'run.started' }, ...ended('writer', 'ended')]);
        expect(drawn(node.writer)).toBe('cal-node-active');
    });

    it('a published state taken off under an outcome stays off once the outcome goes', () => {
        const shown = feedback();
        const { root, node } = model(['a']);
        shown.setModel(root);
        send([{ type: 'run.started' }]);
        showExecutionStates([{ nodeId: 'node-a-001', status: 'running' }]);
        expect(drawn(node.a)).toBe('cal-node-active');
        send([{ type: 'agent.message.start', instance: 'a', fire: 1 }, { type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'failed', error: 'boom' }]);
        expect(drawn(node.a)).toBe('cal-node-error');
        showExecutionStates([]);
        expect(drawn(node.a)).toBe('cal-node-error');
        send([{ type: 'agent.message.start', instance: 'a', fire: 2 }]);
        expect(drawn(node.a)).toBe('');
    });

    it('a published state changed under an outcome is the one drawn once the outcome goes', () => {
        const shown = feedback();
        const { root, node } = model(['a']);
        shown.setModel(root);
        send([{ type: 'run.started' }]);
        showExecutionStates([{ nodeId: 'node-a-001', status: 'succeeded' }]);
        send([{ type: 'agent.message.start', instance: 'a', fire: 1 }, { type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'stopped' }]);
        expect(drawn(node.a)).toBe('cal-node-stopped');
        showExecutionStates([{ nodeId: 'node-a-001', status: 'failed' }]);
        expect(drawn(node.a)).toBe('cal-node-stopped');
        send([{ type: 'run.started' }]);
        expect(drawn(node.a)).toBe('cal-node-error');
    });

    it("the record's state under an outcome, in either direction, is the one drawn once the outcome goes", () => {
        const shown = feedback();
        send([{ type: 'run.started' }]);
        const first = model(['a']);
        recordSays(first.node.a, 'running');
        shown.setModel(first.root);
        send([{ type: 'agent.message.start', instance: 'a', fire: 1 }, { type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'stopped' }]);
        expect(drawn(first.node.a)).toBe('cal-node-stopped');
        const failedRecord = model(['a']);
        recordSays(failedRecord.node.a, 'failed');
        shown.setModel(failedRecord.root);
        expect(drawn(failedRecord.node.a)).toBe('cal-node-stopped');
        send([{ type: 'agent.message.start', instance: 'a', fire: 2 }]);
        expect(drawn(failedRecord.node.a)).toBe('cal-node-error');

        send([{ type: 'run.started' }]);
        const stoppedRecord = model(['a']);
        recordSays(stoppedRecord.node.a, 'stopped');
        shown.setModel(stoppedRecord.root);
        send([{ type: 'agent.message.start', instance: 'a', fire: 1 }, { type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'failed' }]);
        expect(drawn(stoppedRecord.node.a)).toBe('cal-node-error');
        send([{ type: 'run.started' }]);
        expect(drawn(stoppedRecord.node.a)).toBe('cal-node-stopped');
    });

    it('paints once however often it is applied, and is told the painter only when it changes', () => {
        const calls: number[] = [];
        setExecutionStatePainter((_states, outcomes) => calls.push((outcomes ?? []).length));
        const { root, node } = model(['writer']);
        send([{ type: 'run.started' }, ...ended('writer', 'failed')]);
        send([{ type: 'agent.message.delta', instance: 'other', delta: 'x' }]);
        const outcomes = shownFiringOutcomes();
        applyExecutionStates(root as never, [], false, outcomes);
        applyExecutionStates(root as never, [], false, outcomes);
        expect(node.writer.args![M.FIRING_OUTCOME]).toBe('failed');
        expect(node.writer.cssClasses).toEqual(['workflow-node']);
        expect(calls.filter(n => n === 1)).toHaveLength(1);
    });

    it('gives a painter handed in late the outcomes already there', () => {
        send([{ type: 'run.started' }, ...ended('writer', 'stopped')]);
        const told: unknown[] = [];
        setExecutionStatePainter((_states, outcomes) => told.push(outcomes));
        expect(told).toEqual([[{ instancePath: ['writer'], status: 'stopped' }]]);
    });

    it('a node holding a failed firing and a stopped one says failed', () => {
        const { root, node } = model(['m']);
        applyExecutionStates(root as never, [], false, [
            { instancePath: ['m', 'x'], status: 'stopped' },
            { instancePath: ['m', 'y'], status: 'failed' },
            { instancePath: ['m', 'z'], status: 'stopped' }
        ]);
        expect(drawn(node.m)).toBe('cal-node-error');
    });
});

describe('where a firing is placed in a view, on a model made by the transform', () => {
    const port = (id: string, name: string, direction: string) => ({ id, name, direction });
    /**
     * A node `a`; a node `i` drawn open, holding a member `a`; a node `c` that
     * holds `x` and is closed; the unit's own input port, named `a` too; a
     * node whose id is not its name (`n7`, named `w`).
     */
    function transformed(viewPath: string[] | undefined): { root: any; at: (key: string) => any } {
        const graph: any = new GraphGModelSource({ settingsNamespace: 't', operationPrefix: 't' } as any).transform({
            version: '1.1',
            graph: {
                id: 'root',
                nodes: [
                    { id: 'a', kind: 'task', label: 'a', scope: 'root', ports: [port('a:x', 'x', 'in')] },
                    { id: 'i', kind: 'task', label: 'i', scope: 'root', ports: [port('i:x', 'x', 'in')],
                        meta: { inner: { open: true, nodes: [{ id: 'a', kind: 'task', label: 'a', ports: [port('ia:x', 'x', 'in')] }], edges: [] } } },
                    { id: 'c', kind: 'task', label: 'c', scope: 'root', ports: [port('c:x', 'x', 'in')],
                        meta: { inner: { nodes: [{ id: 'x', kind: 'task', label: 'x', ports: [port('cx:x', 'x', 'in')] }], edges: [] } } },
                    { id: 'n7', kind: 'task', label: 'w', scope: 'root', ports: [port('n7:x', 'x', 'in')] },
                    { id: 'in_a', kind: 'wf-input', label: 'a', scope: 'root', ports: [port('in_a:out', 'a', 'out')] }
                ],
                edges: [],
                subgraphs: [{ id: 'root', kind: 'root', parent: null, controlNodeId: null }]
            }
        } as any).graph;
        graph.args = viewPath ? { 'wf:runViewPath': viewPath } : {};
        const found: Record<string, any> = {};
        const walk = (element: any, frame: string | undefined): void => {
            for (const child of element.children ?? []) {
                if (!String(child.type ?? '').startsWith('node')) {
                    walk(child, frame);
                    continue;
                }
                const name = child.args?.[M.ENTITY_NAME];
                const open = child.args?.[M.OPEN_NODE_KEY] !== undefined;
                const key = child.type === 'node:boundary:input' ? `boundary ${name}` : open ? `frame ${name}` : frame ? `${frame}/${name}` : String(name);
                found[key] = child;
                walk(child, open ? String(name) : frame);
            }
        };
        walk(graph, undefined);
        expect(Object.keys(found).sort()).toEqual(['a', 'boundary a', 'c', 'frame i', 'i/a', 'w']);
        return { root: graph, at: key => found[key] };
    }
    /** The ids of the elements that carry an outcome, with it. */
    const marked = (root: any): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        const walk = (element: any) => {
            if (element.args?.[M.FIRING_OUTCOME]) out[element.id] = element.args[M.FIRING_OUTCOME];
            (element.children ?? []).forEach(walk);
        };
        walk(root);
        return out;
    };
    const place = (viewPath: string[] | undefined, ...outcomes: Array<[string, 'failed' | 'stopped']>) => {
        const view = transformed(viewPath);
        applyExecutionStates(view.root, [], false, outcomes.map(([instance, status]) => ({ instancePath: instance.split('/'), status })));
        return view;
    };

    it('a root firing on the root node of its name, not on the member or the boundary node of the same name', () => {
        const view = place([], ['a', 'stopped']);
        expect(marked(view.root)).toEqual({ [view.at('a').id]: 'stopped' });
    });

    it("a member of an open node's frame on that member, not on the root node of the same name nor on the frame", () => {
        const view = place([], ['i/a', 'failed']);
        expect(marked(view.root)).toEqual({ [view.at('i/a').id]: 'failed' });
    });

    it('a firing inside a closed node on that node', () => {
        const view = place([], ['c/x', 'failed']);
        expect(marked(view.root)).toEqual({ [view.at('c').id]: 'failed' });
    });

    it('by the name, never by the id', () => {
        const byName = place([], ['w', 'failed']);
        expect(marked(byName.root)).toEqual({ [byName.at('w').id]: 'failed' });
        expect(marked(place([], ['n7', 'failed']).root)).toEqual({});
    });

    it("in a nested view, by the view's path from the run's root; nowhere in a view it is not under", () => {
        const view = place(['m'], ['m/i/a', 'failed'], ['a', 'stopped'], ['n/a', 'stopped']);
        expect(marked(view.root)).toEqual({ [view.at('i/a').id]: 'failed' });
    });

    it("nowhere in a view with no path from the run's root, though a node there has the name", () => {
        expect(marked(place(undefined, ['a', 'failed']).root)).toEqual({});
    });

    it('is taken off again, and nothing else with it', () => {
        const view = place([], ['a', 'failed']);
        const a = view.at('a');
        recordSays(a, 'running');
        applyExecutionStates(view.root, [], true, [{ instancePath: ['a'], status: 'failed' }]);
        expect(marked(view.root)).toEqual({});
        expect(drawn(a)).toBe('cal-node-active');
    });
});

describe('what the fold says of a firing', () => {
    const agent = (instance: string) => RunAgentStreamActionHandler.getAgents().find(a => a.instance === instance);
    const outcomes = () => shownFiringOutcomes().map(o => `${o.instancePath.join('/')}:${o.status}`);

    it('an outcome it does not know, with a stop reason that does not decide: failed with an error, done without', () => {
        expect(liveFiringOutcome({ outcome: 'timeout', error: 'x' } as any)).toBe('failed');
        expect(liveFiringOutcome({ outcome: 'timeout', stopReason: 'end_turn', error: 'x' } as any)).toBe('failed');
        expect(liveFiringOutcome({ outcome: 'timeout', error: '  \n ' } as any)).toBe('done');
        expect(liveFiringOutcome({ outcome: 'timeout' } as any)).toBe('done');
        expect(liveFiringOutcome({ outcome: 'toString' } as any)).toBe('done');
        expect(liveFiringOutcome({ outcome: 'timeout', stopReason: 'cancelled', error: 'x' } as any)).toBe('stopped');
        expect(liveFiringOutcome({ outcome: 'ended', stopReason: 'error', error: 'x' } as any)).toBe('done');
    });

    it('keeps an error only for a firing that did not end well', () => {
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 0 }, { type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'ended', error: 'a warning' }]);
        expect(agent('a')?.status).toBe('done');
        expect(agent('a')?.error).toBeUndefined();
    });

    it('a start without a number forgets the last one, so a late end is not taken for an older firing', () => {
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 3 },
            { type: 'agent.message.start', instance: 'a' },
            { type: 'agent.message.end', instance: 'a', fire: 2, outcome: 'failed' }
        ]);
        expect(agent('a')?.status).toBe('failed');
        expect(outcomes()).toEqual(['a:failed']);
    });

    it('a late end of an earlier firing is still not taken while its number is known', () => {
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 2 }, { type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'failed' }]);
        expect(agent('a')?.status).toBe('running');
    });

    describe("after a run's end that says no status, how its process ended", () => {
        it('a firing left done is stopped when the process failed or was stopped', () => {
            for (const status of ['failed', 'stopped']) {
                send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 0 }, ...ended('b', 'ended'), { type: 'run.finished' }]);
                expect(agent('a')?.status).toBe('done');
                send([{ type: 'run.process.ended', status }]);
                expect(agent('a')?.status).toBe('stopped');
                expect(agent('b')?.status).toBe('done');
                expect(outcomes()).toEqual(['a:stopped']);
            }
        });

        it('a firing left done stays done when the process ended well', () => {
            send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 0 }, { type: 'run.finished' }, { type: 'run.process.ended', status: 'succeeded' }]);
            expect(agent('a')?.status).toBe('done');
        });

        it("a firing whose own end came keeps what that end said", () => {
            send([{ type: 'run.started' }, ...ended('a', 'ended'), { type: 'run.finished' }, { type: 'run.process.ended', status: 'failed' }]);
            expect(agent('a')?.status).toBe('done');
        });

        it("a firing that started again after the run's end is not touched", () => {
            send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 0 }, { type: 'run.finished' }, ...ended('a', 'ended', 1), { type: 'run.process.ended', status: 'failed' }]);
            expect(agent('a')?.status).toBe('done');
        });

        it("a run's end that said its status is not read again", () => {
            send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a', fire: 0 }, { type: 'run.finished', status: 'succeeded' }, { type: 'run.process.ended', status: 'failed' }]);
            expect(agent('a')?.status).toBe('done');
        });
    });
});

describe('the error line, as a terminal would have left it', () => {
    it.each([
        ['ansi', '\u001b[31mError: boom\u001b[0m', 'Error: boom'],
        ['osc', '\u001b]0;title\u0007Error: boom', 'Error: boom'],
        ['ctrl', 'a\u0000b\u0007c', 'abc'],
        ['rlo', 'abc\u202Edef', 'abcdef'],
        ['isolate', '\u2067abc\u2069', 'abc'],
        ['cr', '10%\r50%\rError late', 'Error late'],
        ['cr shorter', 'Loading 100%\rError', 'Errorng 100%'],
        ['crlf', 'Error one\r\nnext', 'Error one'],
        ['markup', '<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'],
        ['leadingBlank', '\n\n  real line  \n next', 'real line'],
        ['tab', 'a\tb', 'a b'],
        ['blank', '  \n\t\n  ', undefined],
        ['empty', '', undefined],
        ['escape only', '\u001b[0m', undefined]
    ])('%s', (_name, raw, line) => {
        expect(liveFiringError(raw)).toBe(line);
    });

    it('is no line for what is not text', () => {
        expect(liveFiringError({ message: 'x' })).toBeUndefined();
        expect(liveFiringError(42)).toBeUndefined();
    });
});

describe('the feedback that draws them', () => {
    function fakeFeedback() {
        const log: Array<{ op: 'register' | 'cleanup'; actions: unknown[] }> = [];
        return {
            log,
            registerFeedback: (_emitter: unknown, actions: unknown[], cleanup: unknown[]) => {
                log.push({ op: 'register', actions });
                return { dispose: () => log.push({ op: 'cleanup', actions: cleanup }) };
            }
        };
    }

    it('registers the outcomes beside the published states and the run the window saw start, and withdraws the outcomes when they go', () => {
        const feedback = fakeFeedback();
        const bridge = new ExecutionOverlayMessageBridge();
        Object.assign(bridge, { actionDispatcher: { dispatch: () => undefined }, feedbackDispatcher: feedback });
        bridge.postModelInitialization();
        send([{ type: 'run.started' }, ...ended('writer', 'failed')]);
        send([{ type: 'run.started' }]);
        const outcomes = [{ instancePath: ['writer'], status: 'failed' }];
        const liveRun = { active: true };
        const kind = ExecutionStatesFeedbackAction.KIND;
        expect(feedback.log).toEqual([
            { op: 'register', actions: [{ kind, states: [], liveRun }] },
            { op: 'cleanup', actions: [{ kind, states: [], liveRun, remove: true }] },
            { op: 'register', actions: [{ kind, states: [], outcomes, liveRun }] },
            { op: 'cleanup', actions: [{ kind, states: [], outcomes, liveRun, remove: true }] },
            { op: 'register', actions: [{ kind, states: [], liveRun }] }
        ]);
    });

    it('registers a failed firing with its error, which the command puts on its node for the title', () => {
        const feedback = fakeFeedback();
        const bridge = new ExecutionOverlayMessageBridge();
        Object.assign(bridge, { actionDispatcher: { dispatch: () => undefined }, feedbackDispatcher: feedback });
        bridge.postModelInitialization();
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', error: 'no reply\nTraceback' }
        ]);
        const registered = feedback.log.filter(entry => entry.op === 'register').at(-1)!.actions[0] as any;
        // The fold keeps the error's line, as the strip shows it.
        expect(registered.outcomes).toEqual([{ instancePath: ['writer'], status: 'failed', error: 'no reply' }]);
        const root: any = { id: 'root', type: 'graph', args: { 'wf:runViewPath': [] }, children: [{ id: 'node-writer', type: 'node:actor', args: { [M.ENTITY_NAME]: 'writer', 'wf:entityInstanceName': 'writer' }, cssClasses: [], children: [] }] };
        new ExecutionStatesFeedbackCommand(registered).execute({ root } as any);
        expect(nodeRunState(root.children[0]).error).toBe('no reply');
    });
});
