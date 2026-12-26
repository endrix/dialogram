/**
 * A layout change is undone (and redone) only in the view it was made in.
 * The undo stack outlives a load: another instance of a nested workflow
 * shown in place, a child opened and left, a source changed on disk. A
 * change's patch names places in the drawing's tree, and its undo writes
 * the record of the view shown: applied in another view, it wrote that
 * view a record it never had, and left its own view's record moved; applied
 * to a drawing that has changed since, it threw. Each such undo now does
 * nothing, says why, and stays the edit to undo: back in its view, it acts.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ELK from 'elkjs/lib/elk.bundled.js';
import { afterEach, describe, expect, it } from 'vitest';
import { DefaultGModelSerializer, GModelIndex, GNode } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { WorkflowDiagramTypes } from '@dialogram/shared';
import { URI } from 'vscode-uri';
import { LayoutPersistenceService, flushLayoutPersistence } from '../src/services/layout-persistence-service';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { WorkflowDiagramConfiguration } from '../src/server/diagram-configuration';
import { runBoundaryFlowLayout } from '../src/operations/boundary-flow-layout';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf, persistLayout } from '../src/server/layout-snapshot';
import { CompoundCommandThatMayChangeNothing, WorkflowCommandStack } from '../src/server/command-stack';
import { WorkflowUndoRedoActionHandler } from '../src/server/undo-redo-action-handler';
import { load } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function modelStateOf(): any {
    const store = new Map<unknown, unknown>();
    let root: any;
    const ids = (): GModelIndex => {
        const at = new GModelIndex();
        if (root) {
            at.indexRoot(root);
        }
        return at;
    };
    return {
        set: (k: unknown, v: unknown) => store.set(k, v), get: (k: unknown) => store.get(k),
        updateRoot: (r: unknown) => { root = r; }, get root() { return root; },
        index: {
            get: (id: string) => ids().find(id), find: (id: string) => ids().find(id),
            findByClass: (id: string, cls: any) => { const e = ids().find(id); return e instanceof cls ? e : undefined; }
        }
    };
}

const all = (root: any): any[] => [root, ...((root?.children ?? []) as any[]).flatMap(all)];
const firstNode = (root: any): any => all(root).find(e => e instanceof GNode && nodeLayoutKeyOf(e)
    && !String(e.type).startsWith('node:structure') && e.type !== WorkflowDiagramTypes.NODE_GROUP);

/**
 * One editor session over `block.src`, a workflow `top.src` uses twice (`b2`,
 * `b3`), shown in place: one storage, one model state, one undo stack.
 */
async function session(doc: any) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-view-'));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, 'parts'));
    const top = path.join(dir, 'top.src');
    const block = path.join(dir, 'parts', 'block.src');
    fs.writeFileSync(top, '');
    fs.writeFileSync(block, '');
    const blockUri = URI.file(block).toString();
    const topUri = URI.file(top).toString();
    const { WorkflowSourceModelStorage } = await import('../src/server/diagram-glsp-module');
    const persistence = new LayoutPersistenceService(0);
    const modelState = modelStateOf();
    const storage: any = new (WorkflowSourceModelStorage as any)();
    let graph = JSON.parse(JSON.stringify(doc));
    storage.injectedModelSource = { getGraph: async () => JSON.parse(JSON.stringify(graph)) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', nestedNavigation: 'in-place' };
    storage.modelState = modelState;
    storage.layoutPersistence = persistence;
    for (const name of ['publishGraphDiagnostics', 'applyAgentContextToNodes', 'attachWorkflowRunHistory', 'applyViewerOverlayToEdges']) {
        storage[name] = async () => undefined;
    }
    storage.getWorkflowCallerReferences = async () => [];
    /** `block` itself, or its instance `instance` in `top`, shown in place. */
    const show = async (instance?: string): Promise<void> => {
        const trail = instance ? {
            'wf:navTrail': JSON.stringify([
                { sourceUri: topUri, workflowName: 'top' },
                { sourceUri: blockUri, workflowName: 'block', workflowInstanceName: instance }
            ])
        } : {};
        await storage.loadSourceModelDocument({ options: { sourceUri: blockUri, networkName: 'block', ...trail } }, blockUri);
    };
    // The record of `block` itself, as its first opening's layout saves it.
    await show();
    await runBoundaryFlowLayout(modelState.root, new WorkflowElkLayoutEngine(
        () => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState));
    await persistLayout(modelState, persistence, { layoutPerformed: true });
    await flushLayoutPersistence();

    const { WorkflowChangeBoundsOperationHandler } = await import('../src/operations/change-bounds-handler');
    const serializer: any = new DefaultGModelSerializer();
    serializer.diagramConfiguration = new WorkflowDiagramConfiguration();
    const handler: any = new WorkflowChangeBoundsOperationHandler();
    handler.modelState = modelState;
    handler.serializer = serializer;
    handler.diagramConfiguration = serializer.diagramConfiguration;
    // The move's routing, which writes the record of the view, the drawing whole.
    const { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } = await import('../src/operations/reroute-edges-avoid-overlaps-handler');
    const router: any = new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)();
    router.modelState = modelState;
    router.layoutPersistence = persistence;
    handler.rerouteHandler = router;
    handler.layoutPersistence = persistence;
    const stack: any = new WorkflowCommandStack();
    stack.logger = { error: () => undefined };
    const undoRedo: any = new WorkflowUndoRedoActionHandler();
    undoRedo.commandStack = stack;
    undoRedo.modelSubmissionHandler = { submitModel: async () => [] };

    const records = path.join(dir, '.layout', 'top.src.layout.json');
    const ownRecord = path.join(dir, 'parts', '.layout', 'block.src.layout.json');
    const read = (file: string): Record<string, any> => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).layouts ?? {} : {};
    return {
        show,
        modelState,
        /** The networks the record of `top` holds, the nested views' own. */
        nested: () => Object.keys(read(records)).sort(),
        nestedPlaces: (network: string) => read(records)[network]?.nodes,
        ownPlaces: () => read(ownRecord).block?.nodes,
        /** `block` opened anew from its record, as a later session opens it. */
        async reopened(): Promise<any> {
            const again: any = new (WorkflowSourceModelStorage as any)();
            const state = modelStateOf();
            Object.assign(again, { injectedModelSource: storage.injectedModelSource, storageOptions: storage.storageOptions, modelState: state, layoutPersistence: new LayoutPersistenceService(0) });
            for (const name of ['publishGraphDiagnostics', 'applyAgentContextToNodes', 'attachWorkflowRunHistory', 'applyViewerOverlayToEdges']) {
                again[name] = async () => undefined;
            }
            again.getWorkflowCallerReferences = async () => [];
            await again.loadSourceModelDocument({ options: { sourceUri: blockUri, networkName: 'block' } }, blockUri);
            return state.root;
        },
        ownRoutes: () => read(ownRecord).block?.edges,
        /** A reset of every edge's route, as the diagram's command asks it. */
        async resetRoutes(): Promise<void> {
            const { WorkflowResetEdgeRoutesOperationHandler, WORKFLOW_RESET_EDGE_ROUTES_OPERATION_KIND } = await import('../src/operations/reset-edge-routes-handler');
            const reset: any = new WorkflowResetEdgeRoutesOperationHandler();
            reset.modelState = modelState;
            reset.serializer = serializer;
            reset.layoutPersistence = persistence;
            await stack.execute(await reset.createCommand({ kind: WORKFLOW_RESET_EDGE_ROUTES_OPERATION_KIND, isOperation: true }));
            await flushLayoutPersistence();
        },
        /** The routes of every edge asked for again, as the diagram asks once a drop has landed. */
        async rerouteAgain(trigger?: 'finished'): Promise<void> {
            const { WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND } = await import('../src/operations/reroute-edges-avoid-overlaps-handler');
            const reroute: any = router;
            reroute.serializer = serializer;
            const edges = all(modelState.root).filter(e => e.type === 'edge' || String(e.type).startsWith('edge')).map(e => String(e.id));
            await stack.execute(await reroute.createCommand({ kind: WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND, isOperation: true, elementIds: edges, preview: false, trigger }));
            await flushLayoutPersistence();
        },
        /** How many edits the stack holds to undo. */
        undoable: (): number => stack.top + 1,
        /** The source changed outside the diagram, as a reload reads it. */
        edit: (change: (g: any) => void) => { change(graph); },
        /** A drop of `which` by (`dx`, `dy`); `sentWithOthers`, as the client sends one, in a compound operation. */
        async move(dx: number, dy: number, which: (root: any) => any = firstNode, sentWithOthers = false): Promise<void> {
            const node = which(modelState.root);
            const command = handler.createCommand({
                kind: 'changeBounds',
                newBounds: [{ elementId: node.id, newSize: { ...node.size }, newPosition: { x: node.position.x + dx, y: node.position.y + dy } }]
            });
            await stack.execute(sentWithOthers ? new CompoundCommandThatMayChangeNothing(command) : command);
            // The move saves its places once it has read the record
            // (change-bounds-handler.ts): wait until a record holds the node
            // where it now is (a busy machine takes its time).
            const key = nodeLayoutKeyOf(node);
            const at = absoluteOf(node);
            const holds = (file: string): boolean => {
                try {
                    const layouts = JSON.parse(fs.readFileSync(file, 'utf8')).layouts ?? {};
                    return Object.values(layouts).some((layout: any) => layout?.nodes?.[key!]?.x === at.x && layout?.nodes?.[key!]?.y === at.y);
                } catch {
                    return false;
                }
            };
            for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
                await new Promise(resolve => setTimeout(resolve, 20));
                await flushLayoutPersistence();
                if (holds(records) || holds(ownRecord)) {
                    break;
                }
            }
        },
        /** What the person sees: the actions an undo (a redo) answers with. */
        async ask(kind: 'glspUndo' | 'glspRedo'): Promise<any[]> {
            const actions = await undoRedo.execute({ kind });
            await flushLayoutPersistence();
            return actions;
        }
    };
}

const absoluteOf = (element: any): { x: number; y: number } => {
    let x = 0;
    let y = 0;
    for (let at = element; at; at = at.parent) {
        x += at.position?.x ?? 0;
        y += at.position?.y ?? 0;
    }
    return { x, y };
};

const said = (actions: any[]): string[] => actions.filter(action => action.kind === 'message').map(action => String(action.message));

describe('an undo of a layout change', () => {
    it('does nothing in another instance shown in place, and says so; back in its instance it undoes the move', async () => {
        const at = await session(load('branch'));
        await at.show('b2');
        const fallback = collectNodePositions(at.modelState.root);
        await at.move(60, 40);
        expect(at.nested()).toEqual(['top/b2/block']);
        const moved = at.nestedPlaces('top/b2/block');

        await at.show('b3');
        const b3 = JSON.stringify(collectNodePositions(at.modelState.root));
        const answer = await at.ask('glspUndo');
        // Nothing written for b3, b2's record keeps its move, b3's drawing as it was; and the person is told.
        expect(at.nested()).toEqual(['top/b2/block']);
        expect(at.nestedPlaces('top/b2/block')).toEqual(moved);
        expect(JSON.stringify(collectNodePositions(at.modelState.root))).toBe(b3);
        expect(said(answer)).toEqual(['Nothing to undo in this view: the last layout change was made in another view (top/b2/block). Open that view to undo it.']);

        // Back in b2, the same undo acts: the drawing and b2's record as before the move.
        await at.show('b2');
        expect(said(await at.ask('glspUndo'))).toEqual([]);
        expect(collectNodePositions(at.modelState.root)).toEqual(fallback);
        expect(new Map(Object.entries(at.nestedPlaces('top/b2/block')))).toEqual(fallback);
        // And its redo too.
        expect(said(await at.ask('glspRedo'))).toEqual([]);
        expect(at.nestedPlaces('top/b2/block')).toEqual(moved);
    });

    it('does nothing in a child opened in place, and undoes the move once its view is shown again', async () => {
        const at = await session(load('branch'));
        await at.show();
        const before = at.ownPlaces();
        await at.move(60, 40);
        const moved = at.ownPlaces();
        expect(moved).not.toEqual(before);

        // Into an instance of it, shown in place: the undo there does nothing.
        await at.show('b2');
        expect(said(await at.ask('glspUndo'))).toHaveLength(1);
        expect(at.nested()).toEqual([]);
        expect(at.ownPlaces()).toEqual(moved);

        // Back: the undo acts, on the drawing and on the record.
        await at.show();
        expect(said(await at.ask('glspUndo'))).toEqual([]);
        expect(at.ownPlaces()).toEqual(before);
        expect(new Map(Object.entries(before))).toEqual(collectNodePositions(at.modelState.root));
    });

    it('does nothing, without an error, once the source has changed on disk under it, and says so', async () => {
        const at = await session(load('branch'));
        await at.show();
        await at.move(60, 40);
        const moved = at.ownPlaces();
        // A node added outside the diagram; the diagram reloads.
        at.edit(graph => {
            const copy = JSON.parse(JSON.stringify(graph.graph.nodes.find((node: any) => node.kind !== 'if' && node.kind !== 'loop' && (node.ports ?? []).length > 0)));
            copy.id = `${copy.id}-added`;
            copy.label = `${copy.label}_added`;
            copy.ports = (copy.ports ?? []).map((port: any) => ({ ...port, id: `${port.id}-added` }));
            graph.graph.nodes.unshift(copy);
        });
        await at.show();
        const drawn = JSON.stringify(collectNodePositions(at.modelState.root));
        const answer = await at.ask('glspUndo');
        expect(said(answer)).toEqual(['Cannot undo the last layout change: the diagram has changed since it was made.']);
        expect(JSON.stringify(collectNodePositions(at.modelState.root))).toBe(drawn);
        expect(at.ownPlaces()).toEqual(moved);
    });

    it('of a reset of the routes writes the routes back into the record', async () => {
        const at = await session(load('branch'));
        await at.show();
        const routes = at.ownRoutes();
        expect(Object.keys(routes ?? {}).length).toBeGreaterThan(0);
        await at.resetRoutes();
        expect(at.ownRoutes() ?? {}).toEqual({});
        expect(said(await at.ask('glspUndo'))).toEqual([]);
        expect(at.ownRoutes()).toEqual(routes);
    });

    it('of a drop that grew a group, and its redo, leave a record that opens as the window draws it', async () => {
        const member = (root: any) => all(root).find(e => e instanceof GNode && e.parent?.type === WorkflowDiagramTypes.NODE_GROUP);
        const boxes = (root: any) => Object.fromEntries(all(root).filter(e => e.size && (e.type === WorkflowDiagramTypes.NODE_GROUP || e.parent?.type === WorkflowDiagramTypes.NODE_GROUP))
            .map(e => [e.id, { ...absoluteOf(e), width: e.size.width, height: e.size.height }]));
        // A group whose pins have edges, dropped near and far (a route that
        // ends half a pixel off its last bend), and one with no edge on a
        // pin (its width is its members' alone).
        for (const [name, dx, dy] of [['group-geometry', 37, 23], ['group-geometry', 200, 60], ['group-pin-none', 37, 23]] as const) {
            const at = await session(load(name));
            await at.show();
            await at.move(dx, dy, member);
            const dropped = boxes(at.modelState.root);
            expect(boxes(await at.reopened()), name).toEqual(dropped);
            await at.ask('glspUndo');
            expect(boxes(await at.reopened()), name).toEqual(boxes(at.modelState.root));
            await at.ask('glspRedo');
            expect(boxes(at.modelState.root), name).toEqual(dropped);
            expect(boxes(await at.reopened()), name).toEqual(dropped);
        }
    });

    it('of a member dropped past its arm\'s top, onto the place of another, leaves a record that opens as the window draws it', async () => {
        const at = await session(load('loop-two-members'));
        await at.show();
        const boxes = (root: any) => Object.fromEntries(all(root).filter(e => e.size && ['loop', 'scope:scope:2', 'double', 'twice'].includes(e.id))
            .map(e => [e.id, { ...absoluteOf(e), width: e.size.width, height: e.size.height }]));
        await at.move(0, -300, (root: any) => all(root).find(e => e.id === 'double'));
        const dropped = boxes(at.modelState.root);
        expect(dropped['double']).not.toEqual({ ...dropped['twice'] });
        expect(boxes(await at.reopened())).toEqual(dropped);
        await at.ask('glspUndo');
        await at.ask('glspRedo');
        expect(boxes(at.modelState.root)).toEqual(dropped);
        expect(boxes(await at.reopened())).toEqual(dropped);
    });

    it('after a drop is one undo: the routes asked for again once it has landed change nothing, and are no edit of their own', async () => {
        const at = await session(load('branch'));
        await at.show();
        const before = collectNodePositions(at.modelState.root);
        await at.move(60, 40);
        await at.rerouteAgain('finished');
        expect(at.undoable()).toBe(1);
        expect(said(await at.ask('glspUndo'))).toEqual([]);
        expect(collectNodePositions(at.modelState.root)).toEqual(before);
    });

    it.each([false, true])('after a drop is one undo with the routes the diagram asks for once it has landed, when they change the drawing (the drop sent in a compound: %s)', async sentWithOthers => {
        const at = await session(load('branch'));
        await at.show();
        const before = { places: collectNodePositions(at.modelState.root), routes: collectEdgeRoutes(at.modelState.root) };
        // The drag's own routing was recent: the drop leaves its edges to the routes asked for after it.
        at.modelState.set('workflow.lastClientRerouteAtMs', Date.now());
        await at.move(60, 40, firstNode, sentWithOthers);
        const dropped = collectEdgeRoutes(at.modelState.root);
        await at.rerouteAgain('finished');
        const after = { places: collectNodePositions(at.modelState.root), routes: collectEdgeRoutes(at.modelState.root) };
        expect(after.routes).not.toEqual(dropped);
        expect(at.undoable()).toBe(1);
        expect(said(await at.ask('glspUndo'))).toEqual([]);
        expect({ places: collectNodePositions(at.modelState.root), routes: collectEdgeRoutes(at.modelState.root) }).toEqual(before);
        expect(said(await at.ask('glspRedo'))).toEqual([]);
        expect({ places: collectNodePositions(at.modelState.root), routes: collectEdgeRoutes(at.modelState.root) }).toEqual(after);
        // Any other routing after a drop stays an edit of its own.
        at.modelState.set('workflow.lastClientRerouteAtMs', Date.now());
        await at.move(-30, 20);
        await at.rerouteAgain();
        expect(at.undoable()).toBe(3);
    });
});
