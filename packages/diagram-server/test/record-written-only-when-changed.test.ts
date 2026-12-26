/**
 * A write of the layout record that would change nothing is not made. A
 * graph with no route to save (an empty loop) was saved again, the same
 * bytes at a new time, at every opening: the routing a load runs when the
 * record holds no route writes what it routed, which is nothing.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ELK from 'elkjs/lib/elk.bundled.js';
import { afterEach, describe, expect, it } from 'vitest';
import { GModelIndex, ServerLayoutKind } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';
import { LayoutPersistenceService, flushLayoutPersistence } from '../src/services/layout-persistence-service';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { runBoundaryFlowLayout } from '../src/operations/boundary-flow-layout';
import { persistLayout } from '../src/server/layout-snapshot';
import { CASES, load } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const LONG_AGO = new Date(1_700_000_000_000);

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
        index: { get: (id: string) => ids().find(id), find: (id: string) => ids().find(id), findByClass: (id: string) => ids().find(id) }
    };
}

const engineFor = (modelState: any) => new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState);

/** Open `flow` as the editor does, with the real record on disk; then the submit after the client's measuring. */
async function openAndMeasure(doc: any, flow: string): Promise<void> {
    const { WorkflowSourceModelStorage } = await import('../src/server/diagram-glsp-module');
    const { WorkflowModelSubmissionHandler } = await import('../src/server/diagram-action-handlers');
    const { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } = await import('../src/operations/reroute-edges-avoid-overlaps-handler');
    const persistence = new LayoutPersistenceService(0);
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = { getGraph: async () => JSON.parse(JSON.stringify(doc)) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    const modelState = modelStateOf();
    storage.modelState = modelState;
    storage.layoutPersistence = persistence;
    for (const name of ['publishGraphDiagnostics', 'applyAgentContextToNodes', 'attachWorkflowRunHistory', 'applyViewerOverlayToEdges']) {
        storage[name] = async () => undefined;
    }
    storage.getWorkflowCallerReferences = async () => [];
    await storage.loadSourceModelDocument({ options: {} }, `file://${flow}`);
    modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasClientBounds = true;
    const router: any = new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)();
    router.modelState = modelState;
    router.layoutPersistence = persistence;
    const handler: any = new WorkflowModelSubmissionHandler();
    handler.layoutEngine = engineFor(modelState);
    handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
    handler.modelState = modelState;
    handler.serializer = { createSchema: () => ({}) };
    handler.commandStack = { isDirty: false };
    handler.requestModelAction = { requestId: 'r1' };
    handler.layoutPersistence = persistence;
    handler.rerouteHandler = router;
    handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined, noteSourceReloaded: () => undefined };
    await handler.submitModelDirectly();
    await flushLayoutPersistence();
}

describe('the layout record', () => {
    it('is not written again by a save of what it holds, and is by a save of something else', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-unchanged-'));
        dirs.push(dir);
        const flow = path.join(dir, 'flow.src');
        fs.writeFileSync(flow, '');
        const persistence = new LayoutPersistenceService(0);
        const places = new Map([['a', { x: 10, y: 20 }]]);
        await persistence.saveLayoutImmediate(flow, 'flow', places);
        const record = path.join(dir, '.layout', 'flow.src.layout.json');
        fs.utimesSync(record, LONG_AGO, LONG_AGO);
        await persistence.saveLayoutImmediate(flow, 'flow', new Map(places));
        expect(fs.statSync(record).mtimeMs).toBe(LONG_AGO.getTime());
        await persistence.saveLayoutImmediate(flow, 'flow', new Map([['a', { x: 11, y: 20 }]]));
        expect(fs.statSync(record).mtimeMs).not.toBe(LONG_AGO.getTime());
    });

    it('is left as it is by an opening of every frame fixture, routes or none', async () => {
        const rewritten: string[] = [];
        for (const name of CASES) {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-unchanged-'));
            dirs.push(dir);
            const flow = path.join(dir, 'flow.src');
            fs.writeFileSync(flow, '');
            const doc = load(name);
            // The record a first opening's layout saves.
            {
                const persistence = new LayoutPersistenceService(0);
                const { WorkflowSourceModelStorage } = await import('../src/server/diagram-glsp-module');
                const storage: any = new (WorkflowSourceModelStorage as any)();
                storage.injectedModelSource = { getGraph: async () => JSON.parse(JSON.stringify(doc)) };
                storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
                const modelState = modelStateOf();
                storage.modelState = modelState;
                storage.layoutPersistence = persistence;
                for (const k of ['publishGraphDiagnostics', 'applyAgentContextToNodes', 'attachWorkflowRunHistory', 'applyViewerOverlayToEdges']) {
                    storage[k] = async () => undefined;
                }
                storage.getWorkflowCallerReferences = async () => [];
                await storage.loadSourceModelDocument({ options: {} }, `file://${flow}`);
                await runBoundaryFlowLayout(modelState.root, engineFor(modelState));
                await persistLayout(modelState, persistence, { layoutPerformed: true });
                await flushLayoutPersistence();
            }
            const record = path.join(dir, '.layout', 'flow.src.layout.json');
            for (let opening = 1; opening <= 2; opening++) {
                fs.utimesSync(record, LONG_AGO, LONG_AGO);
                await openAndMeasure(doc, flow);
                if (fs.statSync(record).mtimeMs !== LONG_AGO.getTime()) {
                    rewritten.push(`${name} at opening ${opening}`);
                }
            }
        }
        expect(rewritten).toEqual([]);
    });
});
