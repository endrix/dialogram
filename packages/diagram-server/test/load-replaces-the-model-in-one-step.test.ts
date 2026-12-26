/**
 * A load puts the layout state, the model and the root into the session in
 * one step, at its end. It waits on files on its way there (the run's
 * records, the history), and a submit of the model shown can run during that
 * wait: the sizes the diagram measured for it, its first layout. When the
 * load had put its own layout state in first, that submit read it with the
 * root before it, marked it measured and laid out, laid out the root before
 * it, and the model of the load went out with no place for any node: every
 * node of a nested view's first opening at the origin.
 */
import 'reflect-metadata';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';

const DOCUMENT = {
    version: '1',
    graph: {
        id: 'g',
        nodes: [
            { id: 'n:src', kind: 'task', label: 'src', type: 'Source', scope: 'root', ports: [{ id: 'p:src:out', name: 'Out', direction: 'out', type: 'int' }] },
            { id: 'n:sink', kind: 'task', label: 'sink', type: 'Sink', scope: 'root', ports: [{ id: 'p:sink:in', name: 'In', direction: 'in', type: 'int' }] }
        ],
        edges: [{ id: 'e:1', from: 'p:src:out', to: 'p:sink:in', scope: 'root' }],
        subgraphs: [{ id: 'root', kind: 'workflow' }]
    }
} as unknown as PyGraphDocument;

// The server's module, imported once: its first import takes seconds on a loaded machine.
let server: typeof import('../src/server/diagram-glsp-module');
beforeAll(async () => {
    server = await import('../src/server/diagram-glsp-module');
}, 60_000);

async function loadWithAWait() {
    const { WorkflowSourceModelStorage, WORKFLOW_LAYOUT_PERSISTENCE_KEY, WORKFLOW_NETWORK_MODEL_KEY } = server;
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = { getGraph: async () => DOCUMENT };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    // The session as the model before this load left it.
    const before = { id: 'before' };
    const beforeMeta = { networkId: 'g', hasPersistedLayout: false, didInitialLayout: false, hasClientBounds: false };
    const beforeModel = { workflowName: 'before' };
    const state = new Map<unknown, unknown>([[WORKFLOW_LAYOUT_PERSISTENCE_KEY, beforeMeta], [WORKFLOW_NETWORK_MODEL_KEY, beforeModel]]);
    let root: any = before;
    storage.modelState = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
    storage.layoutPersistence = new Proxy({
        loadLayout: async () => undefined,
        loadEdgeRoutes: async () => undefined,
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined
    } as Record<string, unknown>, {
        get: (target, name: string) => name in target ? target[name] : () => undefined
    });
    storage.publishGraphDiagnostics = async () => undefined;
    storage.applyAgentContextToNodes = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];
    // The wait: the run's records, read after the model is built.
    let seenDuringTheWait: { root: unknown; meta: unknown; model: unknown } | undefined;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const inTheWait = new Promise<void>(resolve => { entered = resolve; });
    storage.applyViewerOverlayToEdges = async () => {
        entered();
        await waiting;
        return undefined;
    };
    storage.attachWorkflowRunHistory = async () => undefined;

    const loading = storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');
    await inTheWait;
    seenDuringTheWait = { root, meta: state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY), model: state.get(WORKFLOW_NETWORK_MODEL_KEY) };
    release();
    await loading;
    return {
        before: { root: before, meta: beforeMeta, model: beforeModel },
        during: seenDuringTheWait!,
        after: { root, meta: state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any, model: state.get(WORKFLOW_NETWORK_MODEL_KEY) }
    };
}

describe('a load replaces the model in one step', () => {
    it('leaves the session as the model before it left it while it waits', async () => {
        const { before, during } = await loadWithAWait();

        expect(during.root).toBe(before.root);
        expect(during.meta).toBe(before.meta);
        expect(during.model).toBe(before.model);
    });

    it('puts its own layout state, model and root in at its end', async () => {
        const { before, after } = await loadWithAWait();

        expect(after.root).not.toBe(before.root);
        expect(after.meta).not.toBe(before.meta);
        expect(after.meta).toMatchObject({ networkId: 'g', hasPersistedLayout: false, didInitialLayout: false, hasClientBounds: false });
        expect(after.model).not.toBe(before.model);
    });
});
