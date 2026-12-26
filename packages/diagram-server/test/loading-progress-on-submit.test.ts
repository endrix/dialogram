import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { StatusAction } from '@eclipse-glsp/protocol';
import { GEdge, GGraph, GNode, GPort, ServerLayoutKind } from '@eclipse-glsp/server';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramTypes, type LoadingUpdate } from '@dialogram/shared';
import {
    WorkflowComputedBoundsActionHandler,
    WorkflowModelSubmissionHandler,
    WorkflowRequestModelActionHandler
} from '../src/server/diagram-action-handlers';
import { LoadProgressReporter } from '../src/server/load-progress';

/**
 * Where a wait ends, and what is said of the layout on the way.
 *
 * The two long steps of a first open are the reading and the first layout,
 * and the second is the submission handler's. It says so before it starts:
 * ELK on a few hundred nodes is seconds, and "Reading top.fir" would have
 * stood over them.
 *
 * And the submission handler is where the model the reader is waiting for
 * leaves, so it is where the wait is said to be over. Not by a request nobody
 * is waiting on, whose model can leave in the middle of the reader's wait;
 * and by every failure on the way, since then no model will.
 */

/** A session's reporter, saying what it says to a list and to `order`. */
function reporterTo(told: LoadingUpdate[], order: string[] = []): LoadProgressReporter {
    const reporter = new LoadProgressReporter() as any;
    reporter.sink = (_client: string, update: LoadingUpdate) => {
        told.push(update);
        order.push(update.state === 'progress' ? 'said' : update.model ? 'over, model on its way' : 'over');
    };
    reporter.clientId = 'client-7';
    return reporter as LoadProgressReporter;
}

function submitHarness(layoutMeta: Record<string, unknown>) {
    const port = (id: string) => GPort.builder().id(id).type(WorkflowDiagramTypes.PORT_INPUT).build();
    const node = (id: string) => GNode.builder().id(id).type(WorkflowDiagramTypes.NODE_ACTOR).addChildren(port(`${id}.p`)).build();
    const edge = GEdge.builder().id('e1').sourceId('a.p').targetId('b.p').build();
    const root = GGraph.builder().id('root').addChildren(node('a'), node('b'), node('c'), edge).build();

    const store = new Map<string, unknown>([[WORKFLOW_LAYOUT_PERSISTENCE_KEY, { workflowFilePath: '/w/top.fir', networkId: 'Top', ...layoutMeta }]]);
    const order: string[] = [];
    const told: LoadingUpdate[] = [];

    const handler = new WorkflowModelSubmissionHandler() as any;
    handler.layoutEngine = { layout: async () => { order.push('layout'); } };
    handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
    handler.modelState = {
        root,
        index: { get: () => undefined, find: () => undefined },
        get: (key: string) => store.get(key),
        set: (key: string, value: unknown) => store.set(key, value)
    };
    handler.serializer = { createSchema: () => { order.push('model made'); return {}; } };
    handler.commandStack = { isDirty: false };
    handler.requestModelAction = { requestId: 'r1' };
    handler.layoutPersistence = { loadLayout: async () => new Map(), saveLayoutImmediate: async () => {} };
    handler.rerouteHandler = { runReroute: async () => { order.push('reroute'); } };
    // The layout itself is every other suite's; here it is the step that is announced.
    handler.runBoundaryFlowAndPersist = async () => { order.push('layout'); };
    handler.loadProgress = reporterTo(told, order);
    return { handler, order, told };
}

const firstOpen = {
    hasPersistedLayout: false,
    hasPersistedEdgeRoutes: false,
    didInitialLayout: false,
    hasClientBounds: true,
    allowInitialLayoutPersistence: true
};
const laidOut = { ...firstOpen, hasPersistedLayout: true, hasPersistedEdgeRoutes: true };

describe('the first layout of a diagram', () => {
    it('is said before it runs, with how much there is to lay out', async () => {
        const { handler, order, told } = submitHarness(firstOpen);

        await handler.submitModelDirectly();

        expect(order.slice(0, 2)).toEqual(['said', 'layout']);
        expect(told[0]).toEqual({ state: 'progress', message: 'Laying out the diagram', detail: '3 nodes, 1 edge' });
    });

    it('is not said again for a diagram that has its layout', async () => {
        const { handler, order, told } = submitHarness(laidOut);

        await handler.submitModelDirectly();

        expect(told).toEqual([]);
        expect(order).not.toContain('layout');
    });

    it('says the routing of a saved layout that has no routes yet', async () => {
        const { handler, order, told } = submitHarness({ ...firstOpen, hasPersistedLayout: true, hasPersistedEdgeRoutes: false });

        await handler.submitModelDirectly();

        expect(order.slice(0, 2)).toEqual(['said', 'reroute']);
        expect(told[0]).toEqual({ state: 'progress', message: 'Routing the connections', detail: '3 nodes, 1 edge' });
    });

    it('lays out all the same on a host that shows no progress', async () => {
        const { handler, order } = submitHarness(firstOpen);
        handler.loadProgress = undefined;

        await handler.submitModelDirectly();

        expect(order).toEqual(['layout', 'model made']);
    });
});

describe('the end of a wait', () => {
    it('is said when the model is made, before it is sent', async () => {
        // Before, so that the diagram keeps its indicator until the picture
        // is there, and takes it down at that model and at no other.
        const { handler, order, told } = submitHarness(firstOpen);

        await handler.submitModelDirectly();

        expect(order).toEqual(['said', 'layout', 'model made', 'over, model on its way']);
        expect(told.at(-1)).toEqual({ state: 'done', model: true });
    });

    it('is said for a wait the load began, whose submit says nothing itself', async () => {
        const { handler, told } = submitHarness(laidOut);
        (handler.loadProgress as LoadProgressReporter).say({ message: 'Reading top.fir' });

        await handler.submitModelDirectly();

        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }, { state: 'done', model: true }]);
    });

    it('is not said for a submit nobody waited for', async () => {
        // One follows every edit. An end said for each is a message per keystroke.
        const { handler, told } = submitHarness(laidOut);

        await handler.submitModelDirectly();

        expect(told).toEqual([]);
    });

    it('is not said by the submit of a request nobody is waiting on, nor is its layout', async () => {
        // The storage asks again by itself, with the callers of a workflow it
        // has found, and that request submits a model of its own at once.
        const { handler, order, told } = submitHarness(firstOpen);
        (handler.loadProgress as LoadProgressReporter).say({ message: 'Reading top.fir' });

        await handler.submitQuietly();

        expect(order).toEqual(['said', 'layout', 'model made']);
        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }]);
    });

    it('is said by the reader’s own submit while such a request is still in flight', async () => {
        // The session does not handle one request at a time: that refresh is
        // dispatched from inside the load that started the search for
        // callers, and the sizes the diagram measured come back, and the
        // reader's model leaves, while it is still at work. Kept as "a
        // background request is in flight", it swallowed the reader's end,
        // and the indicator counted on for good.
        const { handler, told } = submitHarness(firstOpen);
        (handler.loadProgress as LoadProgressReporter).say({ message: 'Reading top.fir' });
        let finish!: () => void;
        const atWork = new Promise<void>(resolve => { finish = resolve; });
        handler.runBoundaryFlowAndPersist = async () => { await atWork; };
        const quiet = handler.submitQuietly();

        await handler.submitModelDirectly();

        expect(told.at(-1)).toEqual({ state: 'done', model: true });
        finish();
        await quiet;
        expect(told.filter(update => update.state === 'done')).toHaveLength(1);
    });

    it('is said with no model when the submit fails', async () => {
        const { handler, told } = submitHarness(firstOpen);
        const failure = new Error('the model could not be serialised');
        handler.serializer = { createSchema: () => { throw failure; } };

        await expect(handler.submitModelDirectly()).rejects.toBe(failure);

        expect(told.at(-1)).toEqual({ state: 'done' });
    });
});

describe('a request nobody is waiting on, for a view not laid out yet', () => {
    // The first opening of a view with no saved layout loads it twice: the
    // reader's load, and the storage's own once it has found the view's
    // callers. When the second read the layout file before the first one's
    // layout was saved, its model had no place for any node, and its quiet
    // submit sent it as it was: every node at the origin, the boundary ports
    // behind a node, until a layout by hand.
    const notLaidOut = { ...firstOpen, hasClientBounds: false };

    it('asks the diagram for its sizes, so that the first layout runs on it', async () => {
        const { handler, order } = submitHarness(notLaidOut);
        handler.modelFactory = { createModel: () => undefined };

        const actions = await handler.submitQuietly();

        expect(actions.map((action: { kind: string }) => action.kind)).toContain('requestBounds');
        expect(order).toEqual(['model made']);
    });

    it('says nothing of a wait, as before', async () => {
        const { handler, told } = submitHarness(notLaidOut);
        handler.modelFactory = { createModel: () => undefined };
        (handler.loadProgress as LoadProgressReporter).say({ message: 'Reading top.fir' });

        await handler.submitQuietly();

        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }]);
    });

    it('is submitted as it is when the view has its layout, or its sizes', async () => {
        for (const meta of [{ ...laidOut, hasClientBounds: false }, { ...notLaidOut, didInitialLayout: true }]) {
            const { handler } = submitHarness(meta);
            handler.modelFactory = { createModel: () => undefined };

            const actions = await handler.submitQuietly();

            expect(actions.map((action: { kind: string }) => action.kind)).not.toContain('requestBounds');
        }
    });

    it('is submitted as it is where no first layout is to be saved, or the diagram does not measure', async () => {
        const kept = submitHarness({ ...notLaidOut, allowInitialLayoutPersistence: false });
        kept.handler.modelFactory = { createModel: () => undefined };
        expect((await kept.handler.submitQuietly()).map((action: { kind: string }) => action.kind)).not.toContain('requestBounds');

        // A diagram the server lays out alone: submitted quietly, its wait not ended.
        const unmeasured = submitHarness(notLaidOut);
        unmeasured.handler.modelFactory = { createModel: () => undefined };
        unmeasured.handler.diagramConfiguration = { ...unmeasured.handler.diagramConfiguration, needsClientLayout: false };
        (unmeasured.handler.loadProgress as LoadProgressReporter).say({ message: 'Reading top.fir' });
        expect((await unmeasured.handler.submitQuietly()).map((action: { kind: string }) => action.kind)).not.toContain('requestBounds');
        expect(unmeasured.told).toEqual([{ state: 'progress', message: 'Reading top.fir' }]);
    });
});

describe('the first layout of a model a load replaces while it runs', () => {
    // The reader's load and the storage's own (after the view's callers were
    // found) can overlap: the second replaced the model while the first
    // one's layout ran. The layout went to the first model, and its end saved
    // and sent the second, which had no place for any node: every node at the
    // origin, saved so, and the second's own measuring found a saved layout
    // and kept it. The layout of a model replaced while it ran is now neither
    // saved nor sent: the model that replaced it is measured and laid out by
    // its own submit.
    function replacedWhileLaidOut(replace: boolean) {
        const { handler, order } = submitHarness({ ...firstOpen });
        const store = new Map<string, unknown>();
        const state = handler.modelState;
        const meta = state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY);
        store.set(WORKFLOW_LAYOUT_PERSISTENCE_KEY, meta);
        store.set(WORKFLOW_NETWORK_MODEL_KEY, { documentUri: 'file:///w/top.fir', workflowName: 'Top' });
        state.get = (key: string) => store.get(key);
        state.set = (key: string, value: unknown) => store.set(key, value);
        const saved: string[] = [];
        handler.layoutPersistence = {
            loadLayout: async () => undefined,
            saveLayoutImmediate: async (_file: string, networkId: string) => { saved.push(networkId); }
        };
        // The prototype's own layout and save, on a layout engine that a load interrupts.
        delete handler.runBoundaryFlowAndPersist;
        handler.loadProgress = undefined;
        const next = GGraph.builder().id('root').build();
        handler.layoutEngine = {
            layout: async () => {
                order.push('layout');
                if (replace) {
                    state.root = next;
                    store.set(WORKFLOW_LAYOUT_PERSISTENCE_KEY, { ...firstOpen, hasClientBounds: false });
                }
            }
        };
        return { handler, order, saved, store };
    }

    it('saves nothing and sends nothing', async () => {
        const { handler, order, saved, store } = replacedWhileLaidOut(true);

        const actions = await handler.submitModelDirectly();

        expect(actions).toEqual([]);
        expect(saved).toEqual([]);
        expect(order).toEqual(['layout']);
        // The model that replaced it still waits for its own first layout.
        expect(store.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY)).toMatchObject({ hasPersistedLayout: false, didInitialLayout: false });
    });

    it('is saved and sent as before when no load replaced it', async () => {
        const { handler, order, saved } = replacedWhileLaidOut(false);

        await handler.submitModelDirectly();

        expect(saved).toEqual(['Top']);
        expect(order).toEqual(['layout', 'reroute', 'model made']);
    });
});

function requestHarness(
    reporter: LoadProgressReporter | undefined,
    loadSourceModel: () => Promise<void> = async () => {},
    submitInitialModel: () => Promise<unknown[]> = async () => []
) {
    const statuses: StatusAction[] = [];
    const handler = new WorkflowRequestModelActionHandler() as any;
    handler.logger = { debug: () => {} };
    handler.modelState = { setAll: () => {}, root: { revision: 0 } };
    handler.sourceModelStorage = { loadSourceModel };
    handler.actionDispatcher = {
        dispatch: (action: any) => {
            if (action?.kind === StatusAction.KIND) {
                statuses.push(action as StatusAction);
            }
            return Promise.resolve();
        }
    };
    handler.progressService = { start: () => ({ end: () => undefined }) };
    const submits: string[] = [];
    handler.submissionHandler = {
        submitInitialModel,
        // As the real one: the end of whatever was being waited for.
        submitModelDirectly: async () => {
            submits.push('ending the wait');
            reporter?.endWithModel();
            return [];
        },
        submitQuietly: async () => {
            submits.push('quietly');
            return [];
        }
    };
    handler.loadProgress = reporter;
    return { handler, statuses, submits };
}

describe('a request for the model', () => {
    it('does not start GLSP’s own notice where the diagram says what the load is doing', async () => {
        const { handler, statuses } = requestHarness(reporterTo([]));

        await handler.execute({ kind: 'requestModel', requestId: 'open-1' } as any);

        expect(statuses.filter(status => status.severity === 'INFO')).toEqual([]);
    });

    it('starts it as before where it does not', async () => {
        const { handler, statuses } = requestHarness(undefined);

        await handler.execute({ kind: 'requestModel', requestId: 'open-1' } as any);

        expect(statuses[0]?.severity).toBe('INFO');
        expect(statuses.at(-1)?.severity).toBe('NONE');
    });

    it('made behind the reader’s back does not end their wait by failing', async () => {
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        reporter.say({ message: 'Reading top.fir' });
        const failure = new Error('the overlay could not be read');
        const { handler } = requestHarness(reporter, async () => { throw failure; });

        await expect(handler.execute({ kind: 'requestModel', requestId: 'refresh-live-overlay-1' } as any)).rejects.toBe(failure);

        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }]);
    });

    it('made behind the reader’s back and still at work does not hold the reader’s end back', async () => {
        // That request is dispatched from inside the load that started the
        // search for callers and runs alongside the queue. While it reads,
        // the sizes the diagram measured come back and the reader's model
        // leaves. A count of such requests kept per session swallowed that
        // end, and the indicator counted on for good.
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        reporter.say({ message: 'Reading top.fir' });
        let finish!: () => void;
        const reading = new Promise<void>(resolve => { finish = resolve; });
        const { handler, submits } = requestHarness(reporter, () => reading);

        const behind = handler.execute({
            kind: 'requestModel',
            requestId: 'refresh-caller-refs-1',
            options: { agentContextOnly: true }
        } as any);
        // Meanwhile, from the queue: the reader's own submit.
        await handler.submissionHandler.submitModelDirectly();

        expect(told.at(-1)).toEqual({ state: 'done', model: true });
        finish();
        await behind;
        expect(submits).toEqual(['ending the wait', 'quietly']);
        expect(told.filter(update => update.state === 'done')).toHaveLength(1);
    });

    it('ends the wait of a load with nothing to draw and nothing to submit', async () => {
        // The first load of a session whose file has no graph to give: the
        // storage has said it is reading, there is no model to submit, and
        // the submit fails for want of one. No model will end this wait.
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        const noRoot = new TypeError("Cannot set properties of undefined (setting 'revision')");
        const { handler } = requestHarness(
            reporter,
            async () => { reporter.say({ message: 'Reading top.fir' }); },
            async () => { throw noRoot; }
        );

        await expect(handler.execute({ kind: 'requestModel', requestId: 'open-1' } as any)).rejects.toBe(noRoot);

        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }, { state: 'done' }]);
    });

    it('says the wait is over when the load fails, anywhere on the way', async () => {
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        const failure = new Error('the session has no model state');
        const { handler } = requestHarness(reporter, async () => {
            reporter.say({ message: 'Reading top.fir' });
            throw failure;
        });

        await expect(handler.execute({ kind: 'requestModel', requestId: 'open-1' } as any)).rejects.toBe(failure);

        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }, { state: 'done' }]);
    });

    it('made behind the reader’s back says nothing, and its model does not end their wait', async () => {
        // The first open of a workflow other workflows call: the storage
        // asks again, for the callers it has found by then, while the layout
        // the reader is waiting for is still to run. That request submits a
        // model of its own at once.
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        reporter.say({ message: 'Reading top.fir' });
        const { handler, submits } = requestHarness(reporter);

        await handler.execute({
            kind: 'requestModel',
            requestId: 'refresh-caller-refs-1',
            options: { agentContextOnly: true }
        } as any);

        expect(submits).toEqual(['quietly']);
        expect(told).toEqual([{ state: 'progress', message: 'Reading top.fir' }]);
        // The reader's own load ends it, when its model leaves.
        reporter.endWithModel();
        expect(told.at(-1)).toEqual({ state: 'done', model: true });
    });
});

describe('the sizes the diagram measured', () => {
    it('say the wait is over when applying them fails', async () => {
        // The submit that follows them is what ends a wait. A throw before
        // it left the diagram counting the seconds of a load that was over.
        const told: LoadingUpdate[] = [];
        const reporter = reporterTo(told);
        reporter.say({ message: 'Drawing the diagram' });
        const failure = new Error('Invalid Route!');
        const handler = new WorkflowComputedBoundsActionHandler() as any;
        handler.modelState = { get root(): never { throw failure; } };
        handler.loadProgress = reporter;

        await expect(handler.execute({ kind: 'computedBounds', bounds: [] } as any)).rejects.toBe(failure);

        expect(told.at(-1)).toEqual({ state: 'done' });
    });
});
