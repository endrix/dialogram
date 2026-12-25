/**
 * An edge whose record holds no route, in a graph that does not grow: a
 * connection added by an edit of the source between two nodes the record
 * places. The load lists it for the routing that runs once the client has
 * measured, so it is drawn routed as its neighbours are, not as one straight,
 * slanted line from port to port until one of its ends is moved.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GEdge, GModelIndex, ServerLayoutKind } from '@eclipse-glsp/server';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { WorkflowModelSubmissionHandler } from '../src/server/diagram-action-handlers';

type Point = { x: number; y: number };

/** src -> first, laid out and saved; src -> each of `added`, added since. */
function documentOf(added: readonly string[] = ['second']): PyGraphDocument {
    const sink = (name: string) => ({
        id: `n:${name}`, kind: 'task', label: name, type: 'Sink', scope: 'root',
        ports: [{ id: `p:${name}:in`, name: 'In', direction: 'in', type: 'int' }, { id: `p:${name}:out`, name: 'Out', direction: 'out', type: 'int' }]
    });
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: [
                { id: 'n:src', kind: 'task', label: 'src', type: 'Source', scope: 'root', ports: [{ id: 'p:src:out', name: 'Out', direction: 'out', type: 'int' }] },
                sink('first'),
                ...added.map(sink)
            ],
            edges: [
                { id: 'e:first', from: 'p:src:out', to: 'p:first:in', scope: 'root' },
                ...added.map(name => ({ id: `e:${name}`, from: 'p:src:out', to: `p:${name}:in`, scope: 'root' }))
            ],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
}

/** The record: every node placed, a route for src -> first only. */
const PLACES: Record<string, Point> = { src: { x: 0, y: 100 }, first: { x: 260, y: 100 }, second: { x: 260, y: 240 }, third: { x: 260, y: 380 } };

async function opened(names: readonly string[] = ['second']) {
    const { WorkflowSourceModelStorage, WORKFLOW_LAYOUT_PERSISTENCE_KEY } = await import('../src/server/diagram-glsp-module');
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = { getGraph: async () => documentOf(names) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    const state = new Map<unknown, unknown>();
    let root: any;
    storage.modelState = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
    storage.layoutPersistence = new Proxy({
        loadLayout: async () => new Map(Object.entries(PLACES).map(([name, at]) => [name, { ...at }])),
        // Any route will do: it is put back onto its ports as saved.
        loadEdgeRoutes: async () => new Map([['src|Out|first|In', [{ x: 100, y: 130 }, { x: 260, y: 130 }]]]),
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined
    } as Record<string, unknown>, {
        get: (target, name: string) => name in target ? target[name] : () => undefined
    });
    storage.publishGraphDiagnostics = async () => undefined;
    storage.applyViewerOverlayToEdges = async () => undefined;
    storage.applyAgentContextToNodes = async () => undefined;
    storage.attachWorkflowRunHistory = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];

    await storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');

    const index = new GModelIndex();
    index.indexRoot(root);
    const edges = [...(index as any).idToElement.values()].filter((element: any) => element instanceof GEdge) as any[];
    const added = edges.find(edge => edge.targetId.includes('second'));
    const kept = edges.find(edge => edge.targetId.includes('first'));
    return { root, index, state, meta: state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any, added, kept, metaKey: WORKFLOW_LAYOUT_PERSISTENCE_KEY };
}

describe('an edge whose record holds no route, in a graph that does not grow', () => {
    it('is listed by the load for the routing that runs once the client has measured', async () => {
        const { meta, added, kept } = await opened();
        expect(meta?.hasPersistedLayout).toBe(true);
        expect(Array.isArray(kept.routingPoints) && kept.routingPoints.length >= 2).toBe(true);
        expect(added.routingPoints ?? []).toEqual([]);
        expect(meta?.unroutedEdgeIds).toEqual([String(added.id)]);
        // The diagram has its own record: the route is saved with it.
        expect(meta?.unroutedEdgesUnsaved).toBe(false);
    });

    it('is routed, and only it, at the submit that follows the client\'s measuring', async () => {
        const { root, index, state, added, metaKey } = await opened();
        (state.get(metaKey) as any).hasClientBounds = true;
        const reroutes: Array<{ elementIds?: string[]; preview?: boolean }> = [];
        const handler: any = new WorkflowModelSubmissionHandler();
        handler.layoutEngine = { layout: async () => undefined };
        handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
        handler.modelState = {
            root, index: { get: () => undefined, find: (id: string) => index.find(id) },
            get: (key: unknown) => state.get(key), set: (key: unknown, value: unknown) => state.set(key, value)
        };
        handler.serializer = { createSchema: () => ({}) };
        handler.commandStack = { isDirty: false };
        handler.requestModelAction = { requestId: 'r1' };
        handler.layoutPersistence = { loadLayout: async () => undefined, saveLayoutImmediate: async () => undefined };
        handler.rerouteHandler = { runReroute: async (operation: any) => { reroutes.push(operation); } };
        handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined };

        await handler.submitModelDirectly();

        expect(reroutes.map(r => [r.elementIds, r.preview])).toEqual([[[String(added.id)], false]]);
    });
});

describe('the routing of the edges a load found without a route', () => {
    /** The submit after the client's measuring, with the real router; each write of the record. */
    async function submitted(view: 'own' | 'fallback') {
        const { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } = await import('../src/operations/reroute-edges-avoid-overlaps-handler');
        const { root, index, state, metaKey } = await opened(['second', 'third']);
        const meta = state.get(metaKey) as any;
        meta.hasClientBounds = true;
        // A view showing its fallback's layout, as the load notes it.
        if (view === 'fallback') {
            meta.unroutedEdgesUnsaved = true;
        }
        const writes: string[] = [];
        const persistence = new Proxy({ loadLayout: async () => undefined } as Record<string, unknown>, {
            get: (target, name: string) => name in target ? target[name] : async () => { writes.push(name); }
        });
        const modelState = {
            root, index: { get: (id: string) => index.find(id), find: (id: string) => index.find(id), findByClass: (id: string) => index.find(id) },
            get: (key: unknown) => state.get(key), set: (key: unknown, value: unknown) => state.set(key, value)
        };
        const router: any = new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)();
        router.modelState = modelState;
        router.layoutPersistence = persistence;
        const handler: any = new WorkflowModelSubmissionHandler();
        handler.layoutEngine = { layout: async () => undefined };
        handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
        handler.modelState = modelState;
        handler.serializer = { createSchema: () => ({}) };
        handler.commandStack = { isDirty: false };
        handler.requestModelAction = { requestId: 'r1' };
        handler.layoutPersistence = persistence;
        handler.rerouteHandler = router;
        handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined };
        await handler.submitModelDirectly();
        const routed = ['e:second', 'e:third'].map(id => (index.find(id) as any)?.routingPoints?.length ?? 0);
        return { writes, routed };
    }

    it('routes them all and writes the record once, not once an edge', async () => {
        const { writes, routed } = await submitted('own');
        expect(routed.every(points => points >= 2)).toBe(true);
        expect(writes).toEqual(['saveLayoutImmediate']);
    });

    it('routes them all and writes nothing in a view that shows its fallback\'s layout', async () => {
        const { writes, routed } = await submitted('fallback');
        expect(routed.every(points => points >= 2)).toBe(true);
        expect(writes).toEqual([]);
    });
});
