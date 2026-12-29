import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RequestModelAction, SelectAction, StatusAction } from '@eclipse-glsp/protocol';
import { NodeActionDispatchScope } from '@eclipse-glsp/server/node';
import {
    RELOAD_REQUEST_ID_PREFIX,
    reloadOfRequestId,
    type DiagramModelSource,
    type GraphDocument,
    type LoadingUpdate,
    type ModelSourceOptions
} from '@dialogram/shared';
import { EDITOR_CLOSED, LoadAbandoned, LoadCancellation, NEWER_REQUEST } from '../src/server/load-cancellation';
import { LoadCancellingActionDispatcher } from '../src/server/load-cancelling-dispatcher';
import { LoadProgressReporter } from '../src/server/load-progress';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { WorkflowRequestModelActionHandler } from '../src/server/diagram-action-handlers';

/**
 * A load whose reader has gone.
 *
 * A product's `getGraph` can take seconds (a compiler, a worker, a server).
 * When the diagram's editor closes, or the reader asks for another graph
 * before this one has come, the product is told through the signal it was
 * handed, and nothing of the abandoned load is drawn: not over the newer
 * load's graph, and not into an editor that has gone.
 */

const SOURCE = 'file:///w/Top.dsl';

const graph = (nodes: number): GraphDocument =>
    ({
        version: '1.0',
        graph: { id: 'g', nodes: Array.from({ length: nodes }, (_, i) => ({ id: `n${i}` })), edges: [] }
    }) as unknown as GraphDocument;

function reporterTo(told: LoadingUpdate[]): LoadProgressReporter {
    const reporter = new LoadProgressReporter() as any;
    reporter.sink = (_client: string, update: LoadingUpdate) => told.push(update);
    reporter.clientId = 'client-3';
    return reporter as LoadProgressReporter;
}

/**
 * A session: its storage, its cancellation, its dispatcher, as the diagram
 * module binds them. It shows a graph already unless `firstLoad`: a
 * diagram's first load is not replaced by a newer request.
 */
function session(getGraph: DiagramModelSource['getGraph'], { firstLoad = false }: { firstLoad?: boolean } = {}) {
    const told: LoadingUpdate[] = [];
    const cancellation = new LoadCancellation();
    const storage = new WorkflowSourceModelStorage() as any;
    storage.injectedModelSource = { getGraph } satisfies DiagramModelSource;
    storage.loadProgress = reporterTo(told);
    storage.loadCancellation = cancellation;
    storage.publishGraphDiagnostics = async () => undefined;
    storage.modelState = { root: firstLoad ? undefined : { id: 'shown' } };
    let built = 0;
    storage.finishLoadFromDoc = async () => { built += 1; };
    const load = (requestId: string) =>
        storage.loadSourceModel({ kind: 'requestModel', requestId, options: { sourceUri: SOURCE } }) as Promise<void>;

    // The dispatcher's queue is GLSP's and is not started here: what is
    // pinned is what it does as a request ARRIVES, before the queue.
    const dispatcher = new LoadCancellingActionDispatcher() as any;
    dispatcher.loadCancellation = cancellation;
    let reentrant = false;
    dispatcher.dispatchScope = { enter: <R>(callback: () => R) => callback(), isReentrant: () => reentrant };
    dispatcher.logger = { debug: () => undefined, error: () => undefined, warn: () => undefined };
    const dispatch = (action: unknown) => { void (dispatcher.dispatch(action) as Promise<void>).catch(() => undefined); };
    return {
        told,
        cancellation,
        load,
        built: () => built,
        dispatch,
        closeEditor: () => dispatcher.dispose(),
        inside: (callback: () => void) => { reentrant = true; try { callback(); } finally { reentrant = false; } }
    };
}

/** A `getGraph` that waits to be let go, and keeps the signal it was handed. */
function slowSource() {
    let release!: (doc: GraphDocument | undefined) => void;
    let handed: ModelSourceOptions | undefined;
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const getGraph: DiagramModelSource['getGraph'] = (_uri, options) => {
        handed = options;
        started();
        return new Promise<GraphDocument | undefined>(resolve => { release = resolve; });
    };
    return { getGraph, running, release: (doc: GraphDocument | undefined) => release(doc), handed: () => handed };
}

describe('the signal a product is handed', () => {
    it('is handed to every load, unaborted', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('open-1');
        await source.running;

        expect(source.handed()?.signal).toBeInstanceOf(AbortSignal);
        expect(source.handed()?.signal?.aborted).toBe(false);
        source.release(graph(3));
        await loading;
        expect(s.built()).toBe(1);
    });

    it('is aborted when the editor closes, and nothing is drawn', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('open-1');
        await source.running;
        s.closeEditor();

        const signal = source.handed()!.signal!;
        expect(signal.aborted).toBe(true);
        expect((signal.reason as Error).name).toBe('AbortError');
        expect((signal.reason as Error).message).toBe(EDITOR_CLOSED);

        // The product may answer anyway; it is drawn for nobody.
        source.release(graph(3));
        await expect(loading).rejects.toBeInstanceOf(LoadAbandoned);
        expect(s.built()).toBe(0);
        // Nor is the wait said to be over: there is no diagram to say it to.
        expect(s.told.some(update => update.state === 'done')).toBe(false);
    });

    it('is aborted when a newer request for the model arrives, while this one still loads', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('open-1');
        await source.running;
        // A save: the host asks again. GLSP would queue it behind this load.
        s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'refresh-17' }));

        const signal = source.handed()!.signal!;
        expect(signal.aborted).toBe(true);
        expect((signal.reason as Error).message).toBe(NEWER_REQUEST);
        source.release(graph(3));
        await expect(loading).rejects.toBeInstanceOf(LoadAbandoned);
        expect(s.built()).toBe(0);
        // The newer load speaks for the indicator now: this one does not end it.
        expect(s.told.some(update => update.state === 'done')).toBe(false);
    });

    it('turns a producer that stops by throwing into an abandoned load, not a failure', async () => {
        const s = session(async (_uri, options) => {
            await new Promise<void>((_resolve, reject) => {
                options.signal?.addEventListener('abort', () => reject(options.signal!.reason), { once: true });
                setTimeout(() => s.closeEditor(), 0);
            });
            return graph(1);
        });

        await expect(s.load('open-1')).rejects.toBeInstanceOf(LoadAbandoned);
        expect(s.told.some(update => update.state === 'done')).toBe(false);
    });

    it('is not aborted by a request nobody is waiting on, nor by any other action', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('open-1');
        await source.running;
        s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'refresh-live-overlay-4' }));
        s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE, agentContextOnly: true }, requestId: 'refresh-9' }));
        s.dispatch(SelectAction.create({ selectedElementsIDs: ['n0'] }));
        s.dispatch(StatusAction.create('', { severity: 'NONE' }));

        expect(source.handed()!.signal!.aborted).toBe(false);
        source.release(graph(3));
        await loading;
        expect(s.built()).toBe(1);
    });

    it('is not aborted by a request made from inside the session (it runs within the load)', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('open-1');
        await source.running;
        s.inside(() => s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'inner-1' })));

        expect(source.handed()!.signal!.aborted).toBe(false);
        source.release(graph(1));
        await loading;
    });

    it('leaves a background load running when the reader asks again, and stops it when the editor closes', async () => {
        const source = slowSource();
        const s = session(source.getGraph);

        const loading = s.load('refresh-live-overlay-1');
        await source.running;
        s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'refresh-2' }));
        expect(source.handed()!.signal!.aborted).toBe(false);

        s.closeEditor();
        expect(source.handed()!.signal!.aborted).toBe(true);
        source.release(graph(1));
        await expect(loading).rejects.toBeInstanceOf(LoadAbandoned);
    });

    it('does not ask the product at all for a load that starts after the editor closed', async () => {
        let asked = 0;
        const s = session(async () => { asked += 1; return graph(1); });
        s.closeEditor();

        await expect(s.load('open-1')).rejects.toBeInstanceOf(LoadAbandoned);
        expect(asked).toBe(0);
        expect(s.told).toEqual([]);
    });

    it('forgets a load once it is over, so a later request aborts nothing it should not', async () => {
        const handed: AbortSignal[] = [];
        const s = session(async (_uri, options) => { handed.push(options.signal!); return graph(1); });

        await s.load('open-1');
        s.dispatch(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'refresh-1' }));

        expect(handed[0].aborted).toBe(false);
    });
});

describe('the request whose load was abandoned', () => {
    it('ends with nothing sent and nothing said, and without an error', async () => {
        const told: LoadingUpdate[] = [];
        const handler = new WorkflowRequestModelActionHandler() as any;
        handler.logger = { debug: () => undefined };
        handler.modelState = { setAll: () => undefined, root: { revision: 0 } };
        handler.sourceModelStorage = { loadSourceModel: async () => { throw new LoadAbandoned(NEWER_REQUEST); } };
        handler.actionDispatcher = { dispatch: () => Promise.resolve() };
        handler.progressService = { start: () => ({ end: () => undefined }) };
        const submitInitialModel = vi.fn(async () => []);
        handler.submissionHandler = { submitInitialModel };
        handler.loadProgress = reporterTo(told);
        handler.loadProgress.say({ message: 'Reading Top.dsl' });
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            await expect(handler.execute(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId: 'open-1' }))).resolves.toEqual([]);
        } finally {
            log.mockRestore();
        }

        expect(submitInitialModel).not.toHaveBeenCalled();
        expect(told.some(update => update.state === 'done')).toBe(false);
    });
});

/**
 * A session's requests through GLSP's own queue, as a client and the host
 * send them: the cancelling dispatcher, its queue and dispatch scope, the
 * platform's request handler, and the storage. The submit is a stand-in that
 * records the model it would send, and fails where the session has none, as
 * GLSP's does (`modelState.root.revision`).
 */
function queuedSession(getGraph: DiagramModelSource['getGraph']) {
    const cancellation = new LoadCancellation();
    const modelState: { root?: { id: string; revision?: number }; setAll(): void } = { setAll: () => undefined };
    const storage = new WorkflowSourceModelStorage() as any;
    storage.injectedModelSource = { getGraph } satisfies DiagramModelSource;
    storage.loadCancellation = cancellation;
    storage.modelState = modelState;
    storage.publishGraphDiagnostics = async () => undefined;
    const built: string[] = [];
    /** The options each load was drawn with: what a refresh the server makes of it copies. */
    const drawnWith: Array<Record<string, unknown>> = [];
    let drawing: Promise<void> = Promise.resolve();
    storage.finishLoadFromDoc = async (doc: GraphDocument, _uri: string, _file: string, opts: Record<string, unknown>) => {
        await drawing;
        built.push(doc.graph.id);
        drawnWith.push(opts);
        modelState.root = { id: doc.graph.id };
    };

    const shown: string[] = [];
    const failed: string[] = [];
    const handler = new WorkflowRequestModelActionHandler() as any;
    handler.logger = { debug: () => undefined };
    handler.modelState = modelState;
    handler.sourceModelStorage = storage;
    handler.actionDispatcher = { dispatch: () => Promise.resolve() };
    handler.progressService = { start: () => ({ end: () => undefined }) };
    handler.submissionHandler = {
        submitInitialModel: async () => {
            shown.push(modelState.root!.id);
            return [];
        },
        // The submit of a load that only re-applies what lies over the graph.
        submitQuietly: async () => {
            shown.push(modelState.root!.id);
            return [];
        }
    };

    const dispatcher = new LoadCancellingActionDispatcher() as any;
    dispatcher.loadCancellation = cancellation;
    dispatcher.dispatchScope = new NodeActionDispatchScope();
    dispatcher.logger = { debug: () => undefined, error: () => undefined, warn: () => undefined, info: () => undefined };
    dispatcher.clientActionForwarder = { handle: () => false };
    dispatcher.actionHandlerRegistry = { get: (kind: string) => (kind === RequestModelAction.KIND ? [handler] : []) };
    dispatcher.initialize();

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    /** An action, as one arrives; settles once the queue has handled it. */
    const send = (action: RequestModelAction): Promise<void> =>
        (dispatcher.dispatch(action) as Promise<void>)
            .catch(error => { failed.push(`${action.requestId}: ${(error as Error).message}`); });
    /** A request for the model, as one arrives; settles once the queue has handled it. */
    const request = (requestId: string): Promise<void> => send(RequestModelAction.create({ options: { sourceUri: SOURCE }, requestId }));
    return {
        request,
        send,
        storage,
        built,
        drawnWith,
        shown,
        failed,
        modelState,
        /** Hold every draw (the layout, the submit) until `release` is called. */
        holdDrawing: () => {
            let release!: () => void;
            drawing = new Promise<void>(resolve => { release = resolve; });
            return () => release();
        },
        closeEditor: () => dispatcher.dispose(),
        done: () => log.mockRestore()
    };
}

/** A product whose every load waits to be let go; each load's signal and options are kept. */
function heldSource() {
    const calls: Array<{ signal?: AbortSignal; options: ModelSourceOptions; answer(doc: GraphDocument | undefined): void; fail(error: Error): void }> = [];
    let started: (() => void) | undefined;
    const getGraph: DiagramModelSource['getGraph'] = (_uri, options) =>
        new Promise<GraphDocument | undefined>((resolve, reject) => {
            calls.push({ signal: options.signal, options, answer: resolve, fail: reject });
            started?.();
        });
    const nextCall = (): Promise<void> => new Promise<void>(resolve => { started = resolve; });
    return { getGraph, calls, nextCall };
}

const named = (id: string): GraphDocument =>
    ({ version: '1.0', graph: { id, nodes: [], edges: [] } }) as unknown as GraphDocument;

describe('requests in the session\'s queue', () => {
    it('a request replaced while it still waits in the queue never asks the product', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;

            // A save while L1 loads (it aborts L1), and a refresh while that save still waits.
            const r2 = s.request('save-2');
            const r3 = s.request('refresh-3');
            expect(source.calls[0].signal?.aborted).toBe(true);

            asked = source.nextCall();
            source.calls[0].answer(named('L1'));
            await l1;
            await r2;
            await asked;

            // The save's load never started: the product was asked twice, for L1 and R3.
            expect(source.calls).toHaveLength(2);
            expect(source.calls[1].signal?.aborted).toBe(false);
            source.calls[1].answer(named('R3'));
            await r3;

            expect(s.built).toEqual(['R3']);
            expect(s.shown).toEqual(['R3']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('a request that arrives once the product has answered aborts nothing, and the answer is drawn', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            const release = s.holdDrawing();
            let asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;
            source.calls[0].answer(named('L1'));
            // L1 is being laid out and drawn when the save comes.
            await new Promise(resolve => setTimeout(resolve, 0));
            asked = source.nextCall();
            const r2 = s.request('save-2');

            expect(source.calls[0].signal?.aborted).toBe(false);
            release();
            await l1;
            await asked;
            source.calls[1].answer(named('R2'));
            await r2;

            expect(s.built).toEqual(['L1', 'R2']);
            expect(s.shown).toEqual(['L1', 'R2']);
            expect(source.calls[0].signal?.aborted).toBe(false);
        } finally {
            s.done();
        }
    });

    it('a diagram\'s first load is let finish when a newer request comes, so that a failing newer one leaves its picture', async () => {
        // Without the first load's exemption, the first load was abandoned for
        // the save and the save's failure left the diagram with no graph at all.
        // Let finish, it is the graph kept under the failure's bar.
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            let asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;
            asked = source.nextCall();
            const r2 = s.request('save-2');

            source.calls[0].answer(named('L1'));
            await l1;
            await asked;
            source.calls[1].fail(new Error('the compiler stopped'));
            await r2;

            expect(s.shown).toEqual(['L1', 'L1']);
            expect(s.modelState.root?.id).toBe('L1');
            expect(s.failed).toEqual([]);
            expect(source.calls[0].signal?.aborted).toBe(false);
        } finally {
            s.done();
        }
    });

    it('a diagram\'s first load is let finish, so that a newer request with nothing new sends the first picture', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            let asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;
            asked = source.nextCall();
            const r2 = s.request('save-2');

            source.calls[0].answer(named('L1'));
            await l1;
            await asked;
            source.calls[1].answer(undefined);
            await r2;

            expect(s.shown).toEqual(['L1', 'L1']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('a diagram\'s first load is still abandoned when its editor closes', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            const asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;
            s.closeEditor();

            expect(source.calls[0].signal?.aborted).toBe(true);
            source.calls[0].answer(named('L1'));
            await l1;
            expect(s.built).toEqual([]);
            expect(s.shown).toEqual([]);
        } finally {
            s.done();
        }
    });
});

/**
 * A refresh asked with `reload` (`ModelSourceOptions.reload`): its value
 * travels in the request's id, reaches `getGraph` on that request alone, and
 * is not lost to a request that replaces it before it loads.
 */
describe('a refresh asked with `reload`', () => {
    const reload = (value: string): string => `${RELOAD_REQUEST_ID_PREFIX}${value}`;

    it('is known by its request id, which says its value; an id with nothing after the prefix says none', () => {
        expect(reloadOfRequestId(reload('v1'))).toBe('v1');
        expect(reloadOfRequestId(RELOAD_REQUEST_ID_PREFIX)).toBeUndefined();
        expect(reloadOfRequestId('refresh-queue-visibility-1763460000000')).toBeUndefined();
        expect(reloadOfRequestId(undefined)).toBeUndefined();
        expect(reloadOfRequestId(42)).toBeUndefined();
    });

    it('hands the product its value, where a refresh without it hands none, with the same request options', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const r1 = s.request('refresh-queue-visibility-1763460000000');
            await asked;
            source.calls[0].answer(named('R1'));
            await r1;
            asked = source.nextCall();
            const r2 = s.request(reload('v1'));
            await asked;
            source.calls[1].answer(named('R2'));
            await r2;

            expect(source.calls[0].options).not.toHaveProperty('reload');
            expect(source.calls[1].options.reload).toBe('v1');
            // Beside the value, the product is handed what it was handed before.
            expect(source.calls[1].options.requestOptions).toStrictEqual(source.calls[0].options.requestOptions);
            expect(source.calls[1].options.requestOptions).not.toHaveProperty('reload');
            expect(Object.keys(source.calls[1].options).filter(key => key !== 'reload')).toEqual(Object.keys(source.calls[0].options));
            expect(s.shown).toEqual(['R1', 'R2']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('is not carried by the refresh the server makes once it has found the graph\'s callers', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const r1 = s.request(reload('v1'));
            await asked;
            source.calls[0].answer(named('R1'));
            await r1;

            // The callers' refresh copies the options the load was drawn with
            // (`dispatchCallerReferenceRefresh`), and is sent to the session.
            let refreshed: Promise<void> | undefined;
            s.storage.actionDispatcher = { dispatch: (action: RequestModelAction) => (refreshed = s.send(action)) };
            asked = source.nextCall();
            s.storage.dispatchCallerReferenceRefresh(SOURCE, s.drawnWith[0]);
            await asked;
            source.calls[1].answer(named('R1'));
            await refreshed;

            expect(source.calls[0].options.reload).toBe('v1');
            expect(s.drawnWith[0]).not.toHaveProperty('reload');
            expect(source.calls[1].options.requestOptions).toMatchObject({ agentContextOnly: true });
            expect(source.calls[1].options).not.toHaveProperty('reload');
            expect(source.calls[1].options.requestOptions).not.toHaveProperty('reload');
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('replaced while it waits in the queue, hands its value to the request that replaced it, and to none once that one has answered', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const l1 = s.request('open-1');
            await asked;

            // The reload arrives while L1 loads, and a save while the reload still waits.
            const r2 = s.request(reload('v2'));
            const r3 = s.request('refresh-3');

            asked = source.nextCall();
            source.calls[0].answer(named('L1'));
            await l1;
            await r2;
            await asked;

            // The reload never asked the product; the save that replaced it is given its value.
            expect(source.calls).toHaveLength(2);
            expect(source.calls[1].options.reload).toBe('v2');
            source.calls[1].answer(named('R3'));
            await r3;

            // Answered: the next request is the platform's own again.
            asked = source.nextCall();
            const r4 = s.request('refresh-4');
            await asked;
            expect(source.calls[2].options).not.toHaveProperty('reload');
            source.calls[2].answer(named('R4'));
            await r4;

            expect(source.calls[0].options).not.toHaveProperty('reload');
            expect(s.shown).toEqual(['R3', 'R4']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('abandoned while the product worked on it, is owed still to the request that replaced it', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const r1 = s.request(reload('v1'));
            await asked;
            expect(source.calls[0].options.reload).toBe('v1');

            // A save while the reload loads: it aborts the reload's load.
            const r2 = s.request('refresh-2');
            expect(source.calls[0].signal?.aborted).toBe(true);
            asked = source.nextCall();
            source.calls[0].answer(named('R1'));
            await r1;
            await asked;

            expect(source.calls[1].options.reload).toBe('v1');
            source.calls[1].answer(named('R2'));
            await r2;

            asked = source.nextCall();
            const r3 = s.request('refresh-3');
            await asked;
            expect(source.calls[2].options).not.toHaveProperty('reload');
            source.calls[2].answer(named('R3'));
            await r3;

            expect(s.shown).toEqual(['R2', 'R3']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('failed by the product while still waited on, is used up: the request after it is given nothing', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const r1 = s.request(reload('v1'));
            await asked;
            expect(source.calls[0].options.reload).toBe('v1');

            // The product throws with its signal unaborted: the reload was
            // answered, with a failure, and a save after it is the platform's own.
            source.calls[0].fail(new Error('the compiler stopped'));
            await r1;
            asked = source.nextCall();
            const r2 = s.request('refresh-2');
            await asked;
            source.calls[1].answer(named('R2'));
            await r2;

            expect(source.calls[0].signal?.aborted).toBe(false);
            expect(source.calls[1].options).not.toHaveProperty('reload');
            // The failure is drawn, as a graph that says it (graph-problem.ts).
            expect(s.failed).toEqual([]);
            expect(s.shown).toEqual(['graph', 'R2']);
        } finally {
            s.done();
        }
    });

    it('is given to no load nobody waits on while it is owed, and to the request the reader waits on after it', async () => {
        const source = heldSource();
        const s = queuedSession(source.getGraph);
        try {
            s.modelState.root = { id: 'before' };
            let asked = source.nextCall();
            const r1 = s.request(reload('v1'));
            await asked;

            // A run's overlay asks behind the reload, then a save aborts the reload.
            const b2 = s.request('refresh-live-overlay-2');
            const r3 = s.request('refresh-3');
            expect(source.calls[0].signal?.aborted).toBe(true);

            asked = source.nextCall();
            source.calls[0].answer(named('R1'));
            await r1;
            await asked;
            // The overlay's load, which nobody waits on: given nothing, the value owed still.
            expect(source.calls[1].options).not.toHaveProperty('reload');
            asked = source.nextCall();
            source.calls[1].answer(named('B2'));
            await b2;
            await asked;

            expect(source.calls[2].options.reload).toBe('v1');
            source.calls[2].answer(named('R3'));
            await r3;

            expect(s.shown).toEqual(['B2', 'R3']);
            expect(s.failed).toEqual([]);
        } finally {
            s.done();
        }
    });

    it('is owed to a load the reader waits on whose request arrived with it or after it, until a load given it has answered', () => {
        const cancellation = new LoadCancellation();
        const earlier = {};
        const first = {};
        const later = {};
        // A request made from inside a load: it never arrived.
        const inner = {};
        cancellation.supersede(earlier);
        cancellation.supersede(first);
        cancellation.owe(first, 'v1');
        cancellation.supersede(later);

        expect(cancellation.reloadFor(first, 'v1', true)).toBe('v1');
        expect(cancellation.reloadFor(later, undefined, true)).toBe('v1');
        expect(cancellation.reloadFor(later, undefined, false)).toBeUndefined();
        expect(cancellation.reloadFor(earlier, undefined, true)).toBeUndefined();
        expect(cancellation.reloadFor(inner, undefined, true)).toBeUndefined();
        expect(cancellation.reloadFor(undefined, undefined, true)).toBeUndefined();

        // Abandoned, or another value answered: owed still.
        cancellation.settle('v1', false);
        cancellation.settle('v0', true);
        expect(cancellation.reloadFor(later, undefined, true)).toBe('v1');

        // A newer reload is owed in its place, and only its own answer settles it.
        const second = {};
        cancellation.supersede(second);
        cancellation.owe(second, 'v2');
        expect(cancellation.reloadFor(second, undefined, true)).toBe('v2');
        cancellation.settle('v1', true);
        expect(cancellation.reloadFor(second, undefined, true)).toBe('v2');
        cancellation.settle('v2', true);
        expect(cancellation.reloadFor(second, undefined, true)).toBeUndefined();
    });
});
