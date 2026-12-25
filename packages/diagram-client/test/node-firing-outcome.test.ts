// @vitest-environment happy-dom
/**
 * A node takes its firing's outcome when the firing's end says it, as the
 * Running agents strip and the chat do, and a stopped firing is drawn stopped,
 * not failed.
 *
 * The node's run state is drawn from classes: the server puts the run's on it
 * from the run's record (`cal-node-active` while the record lists it active,
 * `cal-node-error` where the record's error is), and the client's painter puts
 * the published states' on it with the same classes. A firing that failed was
 * left active in the record until the run ended, so its node kept the running
 * ring beside a card that said failed. The fold of the run's events now feeds
 * the same painter each firing that ended failed or stopped: on its node the
 * painter takes off the run-state classes the record put there and puts its
 * own, and gives back what it took when the outcome is withdrawn (a later
 * firing runs, a run starts again). Where the record and the firing's end
 * disagree, the firing's end is drawn: it is the firing's own, and it is what
 * the strip and the chat beside the node say.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import {
    EXECUTION_STATUS_CLASS,
    ExecutionStatesFeedbackAction,
    applyExecutionStates,
    setExecutionStatePainter,
    shownFiringOutcomes,
    __resetExecutionStatesForTests
} from '../src/execution-states';
import { ExecutionOverlayMessageBridge } from '../src/execution-overlay-message-bridge';
import { __testables } from '../src/views';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '../src/diagram-client.css'), 'utf8');

type Element = { id: string; type?: string; args?: Record<string, unknown>; cssClasses?: string[]; children?: Element[] };

/** A view's model: its root (with the run's view path, as the server sets it) and nodes named by instance. */
function model(names: string[], viewPath?: string[]): { root: Element; node: Record<string, Element> } {
    const node: Record<string, Element> = {};
    for (const name of names) {
        node[name] = { id: name, type: 'node:actor', args: { [WorkflowDiagramMetadata.ENTITY_NAME]: name }, cssClasses: ['workflow-node'] };
    }
    const root: Element = { id: 'root', args: viewPath ? { 'wf:runViewPath': viewPath } : {}, children: Object.values(node) };
    return { root, node };
}

/** What the server stamps on a node the record lists active. */
function running(element: Element): void {
    element.args![WorkflowDiagramMetadata.IS_EXECUTING] = true;
    element.cssClasses = [...(element.cssClasses ?? []), 'cal-node-active'];
}

/** What the server stamps on the node the record's error names. */
function errored(element: Element): void {
    element.args![WorkflowDiagramMetadata.IS_ERRORED] = true;
    element.cssClasses = [...(element.cssClasses ?? []), 'cal-node-error'];
}

const runState = (element: Element) => ({
    classes: (element.cssClasses ?? []).filter(c => c.startsWith('cal-node-')),
    executing: element.args?.[WorkflowDiagramMetadata.IS_EXECUTING] === true,
    errored: element.args?.[WorkflowDiagramMetadata.IS_ERRORED] === true,
    stopped: element.args?.[WorkflowDiagramMetadata.IS_STOPPED] === true
});

function send(events: Array<Record<string, unknown>>): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events } as never);
}

/** The painter's last call: what the bridge registers as feedback. */
let painted: { states: unknown[]; outcomes: unknown[] } | undefined;

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
    painted = undefined;
    setExecutionStatePainter((states, outcomes) => {
        painted = { states: [...states], outcomes: [...(outcomes ?? [])] };
    });
});

afterEach(() => {
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
});

/** Paint the painter's last outcomes on `root`, as the feedback command does after each model. */
function paint(root: Element): void {
    applyExecutionStates(root as never, [], false, (painted?.outcomes ?? []) as never);
}

describe('a stopped state in the stock overlay', () => {
    it('is a status of its own, drawn with a class of its own', () => {
        expect(EXECUTION_STATUS_CLASS.stopped).toBe('cal-node-stopped');
        const { root, node } = model(['a']);
        applyExecutionStates(root as never, [{ nodeId: 'a', status: 'stopped' }]);
        expect(runState(node.a).classes).toEqual(['cal-node-stopped']);
    });

    it("is drawn in the colour Stop has while a run is stopping, as a failed node's red is drawn", () => {
        expect(css).toMatch(/\.workflow-node\.cal-node-stopped \.node-body[^{]*\{[^}]*stroke:\s*var\(--vscode-editorWarning-foreground/);
        expect(css).toMatch(/\.workflow-node\.selected\.cal-node-stopped \.node-body/);
    });

    it('is read by the node view, which says each run state in a word a screen reader reads', () => {
        const { entityNodeRunState } = __testables;
        expect(entityNodeRunState({ args: { [WorkflowDiagramMetadata.IS_STOPPED]: true }, cssClasses: [] })).toEqual({ stopped: true, word: 'stopped' });
        expect(entityNodeRunState({ args: {}, cssClasses: ['cal-node-stopped'] })).toEqual({ stopped: true, word: 'stopped' });
        expect(entityNodeRunState({ args: {}, cssClasses: ['cal-node-error'] }).word).toBe('failed');
        expect(entityNodeRunState({ args: {}, cssClasses: ['cal-node-active'] }).word).toBe('running');
        expect(entityNodeRunState({ args: {}, cssClasses: ['cal-node-finished'] }).word).toBe('succeeded');
        // A fault in the source is not a run's failure.
        expect(entityNodeRunState({ args: {}, cssClasses: ['cal-node-graph-error'] }).word).toBeUndefined();
        expect(entityNodeRunState({ args: {}, cssClasses: [] })).toEqual({ stopped: false, word: undefined });
    });
});

describe("a firing's end, on its node", () => {
    it('a failed firing turns its node failed while another agent still runs, the ring taken off', () => {
        const { root, node } = model(['writer', 'answerer']);
        running(node.writer);
        running(node.answerer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.start', instance: 'answerer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error', error: 'boom' }
        ]);
        paint(root);
        expect(runState(node.writer)).toEqual({ classes: ['cal-node-error'], executing: false, errored: true, stopped: false });
        expect(runState(node.answerer)).toEqual({ classes: ['cal-node-active'], executing: true, errored: false, stopped: false });
    });

    it('a stopped firing turns its node stopped, not failed', () => {
        const { root, node } = model(['answerer']);
        running(node.answerer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'answerer', fire: 0 },
            { type: 'agent.message.end', instance: 'answerer', fire: 0, outcome: 'stopped', stopReason: 'cancelled' }
        ]);
        paint(root);
        expect(runState(node.answerer)).toEqual({ classes: ['cal-node-stopped'], executing: false, errored: false, stopped: true });
    });

    it('a firing that ended well leaves its node to the record, as before', () => {
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'ended', stopReason: 'end_turn' }
        ]);
        expect(shownFiringOutcomes()).toEqual([]);
    });

    it("where the record says failed and the firing's end stopped, the node says stopped, and the record's mark comes back when it is withdrawn", () => {
        const { root, node } = model(['answerer']);
        errored(node.answerer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'answerer', fire: 0 },
            { type: 'agent.message.end', instance: 'answerer', fire: 0, outcome: 'stopped', stopReason: 'cancelled' }
        ]);
        const outcomes = painted!.outcomes;
        paint(root);
        expect(runState(node.answerer)).toEqual({ classes: ['cal-node-stopped'], executing: false, errored: false, stopped: true });
        applyExecutionStates(root as never, [], true, outcomes as never);
        expect(runState(node.answerer)).toEqual({ classes: ['cal-node-error'], executing: false, errored: true, stopped: false });
    });

    it('a later firing of the node withdraws it, and the ring it took off comes back', () => {
        const { root, node } = model(['writer']);
        running(node.writer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error' }
        ]);
        const outcomes = painted!.outcomes;
        paint(root);
        expect(runState(node.writer).executing).toBe(false);
        send([{ type: 'agent.message.start', instance: 'writer', fire: 1 }]);
        expect(shownFiringOutcomes()).toEqual([]);
        expect(painted!.outcomes).toEqual([]);
        applyExecutionStates(root as never, [], true, outcomes as never);
        expect(runState(node.writer)).toEqual({ classes: ['cal-node-active'], executing: true, errored: false, stopped: false });
    });

    it('a run that starts again clears them', () => {
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error' }
        ]);
        expect(shownFiringOutcomes()).toHaveLength(1);
        send([{ type: 'run.started' }]);
        expect(shownFiringOutcomes()).toEqual([]);
        expect(painted!.outcomes).toEqual([]);
    });

    it('a run driver that never says stopped draws no stopped node: its firings ended, its run failed', () => {
        const { root, node } = model(['writer', 'reader']);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.start', instance: 'reader', fire: 0 },
            { type: 'agent.message.end', instance: 'reader', fire: 0, stopReason: 'end_turn' },
            { type: 'agent.message.end', instance: 'writer', fire: 0, stopReason: 'error', error: 'boom' },
            { type: 'run.finished', status: 'failed' }
        ]);
        paint(root);
        expect(shownFiringOutcomes()).toEqual([{ instancePath: ['writer'], status: 'failed' }]);
        expect(runState(node.writer).classes).toEqual(['cal-node-error']);
        expect(runState(node.reader).classes).toEqual([]);
    });

    it('a firing still running when the run is stopped is drawn stopped', () => {
        const { root, node } = model(['answerer']);
        running(node.answerer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'answerer', fire: 0 },
            { type: 'run.finished', status: 'stopped' }
        ]);
        paint(root);
        expect(runState(node.answerer).classes).toEqual(['cal-node-stopped']);
    });

    it('paints once however often it is applied, and is told the painter only when it changes', () => {
        const calls: number[] = [];
        setExecutionStatePainter((_states, outcomes) => calls.push((outcomes ?? []).length));
        const { root, node } = model(['writer']);
        running(node.writer);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error' }
        ]);
        send([{ type: 'agent.message.delta', instance: 'other', delta: 'x' }]);
        const outcomes = shownFiringOutcomes();
        applyExecutionStates(root as never, [], false, outcomes);
        applyExecutionStates(root as never, [], false, outcomes);
        expect(node.writer.cssClasses).toEqual(['workflow-node', 'cal-node-error']);
        expect(calls.filter(n => n === 1)).toHaveLength(1);
    });
});

describe('where a firing is placed in a view', () => {
    const failed = (instance: string) => send([
        { type: 'run.started' },
        { type: 'agent.message.start', instance, fire: 0 },
        { type: 'agent.message.end', instance, fire: 0, outcome: 'failed', stopReason: 'error' }
    ]);

    it("on the nested workflow holding it, from the run's root; never on a node only named like it", () => {
        const { root, node } = model(['m', 'x']);
        failed('m/i/x');
        paint(root);
        expect(runState(node.m).classes).toEqual(['cal-node-error']);
        expect(runState(node.x).classes).toEqual([]);
    });

    it("on itself in the view of the workflow it is in (the view's path from the run's root)", () => {
        const { root, node } = model(['x'], ['m', 'i']);
        failed('m/i/x');
        paint(root);
        expect(runState(node.x).classes).toEqual(['cal-node-error']);
    });

    it('nowhere in a view it is not under', () => {
        const { root, node } = model(['x'], ['n']);
        failed('m/i/x');
        paint(root);
        expect(runState(node.x).classes).toEqual([]);
    });

    it('by its name, where an older run driver gives the name alone', () => {
        const { root, node } = model(['writer']);
        failed('writer');
        paint(root);
        expect(runState(node.writer).classes).toEqual(['cal-node-error']);
    });

    it('not on the frame of an open node', () => {
        const { root, node } = model(['m']);
        node.m.type = WorkflowDiagramTypes.NODE_GROUP;
        failed('m');
        paint(root);
        expect(runState(node.m).classes).toEqual([]);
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

    it('registers the outcomes beside the published states, and withdraws them when they go', () => {
        const feedback = fakeFeedback();
        const bridge = new ExecutionOverlayMessageBridge();
        Object.assign(bridge, { actionDispatcher: { dispatch: () => undefined }, feedbackDispatcher: feedback });
        bridge.postModelInitialization();
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error' }
        ]);
        send([{ type: 'run.started' }]);
        const outcomes = [{ instancePath: ['writer'], status: 'failed' }];
        expect(feedback.log).toEqual([
            { op: 'register', actions: [{ kind: ExecutionStatesFeedbackAction.KIND, states: [], outcomes }] },
            { op: 'cleanup', actions: [{ kind: ExecutionStatesFeedbackAction.KIND, states: [], outcomes, remove: true }] }
        ]);
    });
});
