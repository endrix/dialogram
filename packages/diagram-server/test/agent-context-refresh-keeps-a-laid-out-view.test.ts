/**
 * An agent-context refresh of a view already laid out is not measured again.
 *
 * During a run the diagram's agent context is refreshed again and again by a
 * load that changes no node, no edge and no place, submitted quietly. A view
 * with no saved layout, not laid out and not measured, is measured first
 * when it is submitted so (its first opening's own refresh). But where the
 * layout never reaches the disk (the profile keeps no record, or its write
 * failed), every such load made a model with no places that looked the same:
 * each refresh asked the diagram for its sizes and laid it out again. Such a
 * load of the view shown, once it is laid out, keeps the places it shows, as
 * a rebuild does; a view not yet laid out is still measured, once.
 */
import 'reflect-metadata';
import { beforeAll, describe, expect, it } from 'vitest';
import { ServerLayoutKind } from '@eclipse-glsp/server';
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

// The server's modules, imported once: their first import takes seconds on a loaded machine.
let server: typeof import('../src/server/diagram-glsp-module');
let handlers: typeof import('../src/server/diagram-action-handlers');
let persistence: typeof import('../src/services/layout-persistence-service');
beforeAll(async () => {
    server = await import('../src/server/diagram-glsp-module');
    handlers = await import('../src/server/diagram-action-handlers');
    persistence = await import('../src/services/layout-persistence-service');
}, 60_000);

type Record = 'not kept' | 'write fails';

/** A session: the storage and the submission handler on one model state, its layout record as `record` says. */
function session(record: Record) {
    const { WorkflowSourceModelStorage } = server;
    const state = new Map<unknown, unknown>();
    let root: any;
    const modelState: any = {
        set: (k: unknown, v: unknown) => state.set(k, v),
        get: (k: unknown) => state.get(k),
        updateRoot: (r: unknown) => { root = r; },
        get root() { return root; },
        index: { get: () => undefined, find: () => undefined }
    };
    const kept = new persistence.LayoutPersistenceService(0, { persist: false });
    const layoutPersistence: any = record === 'not kept' ? kept : new Proxy(kept as any, {
        get: (target, name: string) => name === 'saveLayoutImmediate'
            ? async () => { throw new Error('EACCES: the layout file cannot be written'); }
            : (typeof target[name] === 'function' ? target[name].bind(target) : target[name])
    });

    const storage: any = new (WorkflowSourceModelStorage as any)();
    // The view a load draws: the document's graph id names it.
    let graphId = 'g';
    let oneNode = false;
    const graphOf = (): any => {
        const graph = (DOCUMENT as any).graph;
        return oneNode ? { ...graph, id: graphId, nodes: graph.nodes.slice(0, 1), edges: [] } : { ...graph, id: graphId };
    };
    storage.injectedModelSource = { getGraph: async () => ({ ...DOCUMENT, graph: graphOf() }) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    storage.modelState = modelState;
    storage.layoutPersistence = layoutPersistence;
    storage.publishGraphDiagnostics = async () => undefined;
    storage.applyAgentContextToNodes = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];
    storage.applyViewerOverlayToEdges = async () => undefined;
    storage.attachWorkflowRunHistory = async () => undefined;

    const handler: any = new handlers.WorkflowModelSubmissionHandler();
    // The layout gives each node a place of its own.
    handler.layoutEngine = {
        layout: async () => {
            let x = 0;
            for (const child of root.children ?? []) {
                if (String(child.type).startsWith('node')) {
                    child.position = { x: (x += 200), y: 40 };
                }
            }
        }
    };
    handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
    handler.modelState = modelState;
    handler.modelFactory = { createModel: () => undefined };
    handler.serializer = { createSchema: () => ({}) };
    handler.commandStack = { isDirty: false };
    handler.requestModelAction = { requestId: 'r1' };
    handler.layoutPersistence = layoutPersistence;
    handler.rerouteHandler = { runReroute: async () => undefined };

    const load = (agentContextOnly: boolean) => storage.loadSourceModelDocument({ options: agentContextOnly ? { agentContextOnly: true } : {} }, 'file:///w/flow.src');
    const meta = () => state.get(server.WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any;
    /** The places of the nodes shown, by id. */
    const places = () => Object.fromEntries((root.children ?? [])
        .filter((child: any) => String(child.type).startsWith('node'))
        .map((child: any) => [child.id, { ...(child.position ?? { x: 0, y: 0 }) }]));
    return { handler, load, meta, places, root: () => root, showView: (id: string) => { graphId = id; }, drawOneNode: () => { oneNode = true; } };
}

/** The first opening: loaded, measured (its sizes reported) and laid out. */
async function opened(record: Record) {
    const s = session(record);
    await s.load(false);
    const first = await s.handler.submitModel();
    expect(first.filter((a: { kind: string }) => a.kind === 'requestBounds'), 'the first opening is measured').toHaveLength(1);
    s.meta().hasClientBounds = true;
    await s.handler.submitModelDirectly();
    return s;
}

describe('an agent-context refresh of a view whose layout no file holds', () => {
    for (const record of ['not kept', 'write fails'] as const) {
        it(`is measured at most once for the model a load made, never on its refreshes (record ${record})`, async () => {
            const s = await opened(record);
            const laidOut = s.places();
            expect(new Set(Object.values(laidOut).map(p => p.x)).size, 'each node has a place of its own').toBe(Object.keys(laidOut).length);

            let measured = 0;
            for (let i = 0; i < 10; i++) {
                await s.load(true);
                const actions = await s.handler.submitQuietly();
                measured += actions.filter((a: { kind: string }) => a.kind === 'requestBounds').length;
                expect(s.places(), `refresh ${i}: the places shown`).toEqual(laidOut);
            }
            expect(measured).toBe(0);
        });
    }

    it('of a view not yet laid out is measured, once', async () => {
        const s = session('not kept');
        await s.load(false);
        await s.load(true);
        const actions = await s.handler.submitQuietly();
        expect(actions.filter((a: { kind: string }) => a.kind === 'requestBounds')).toHaveLength(1);
        // Measured, it is laid out; its next refresh keeps those places.
        s.meta().hasClientBounds = true;
        await s.handler.submitModelDirectly();
        const laidOut = s.places();
        await s.load(true);
        const again = await s.handler.submitQuietly();
        expect(again.filter((a: { kind: string }) => a.kind === 'requestBounds')).toHaveLength(0);
        expect(s.places()).toEqual(laidOut);
    });

    it('of a view not yet laid out does not take the places it has before its layout', async () => {
        // One node: no coincidence of two nodes says it has no layout; it has no place either.
        const s = session('not kept');
        s.drawOneNode();
        await s.load(false);
        await s.load(true);
        const actions = await s.handler.submitQuietly();
        expect(actions.filter((a: { kind: string }) => a.kind === 'requestBounds')).toHaveLength(1);
    });

    it('of another view than the one shown does not take its places', async () => {
        const s = await opened('not kept');
        s.showView('h');
        await s.load(true);
        expect(s.meta()).toMatchObject({ networkId: 'h', hasPersistedLayout: false });
    });

    it('of a view still shown on its fallback\'s layout reads its files again, as before', async () => {
        const s = await opened('not kept');
        s.meta().layoutIsFallback = true;
        await s.load(true);
        expect(s.meta()).toMatchObject({ hasPersistedLayout: false, didInitialLayout: false });
    });

    it('a full reload is not an agent-context refresh: it reads the layout files as before', async () => {
        const s = await opened('not kept');
        await s.load(false);
        expect(s.meta()).toMatchObject({ hasPersistedLayout: false, didInitialLayout: false, hasClientBounds: false });
    });
});
