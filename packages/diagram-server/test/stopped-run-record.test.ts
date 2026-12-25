/**
 * The node a run's record names in its error, drawn as the product reads the
 * error: failed, as always, or stopped where the product says the run's stop
 * interrupted that firing (`GraphSourceAnalysis.overlayErrorStatus`). A
 * product that says nothing of it draws every such node failed, as before.
 *
 * The record also gives the client what it needs to place a firing's own end
 * in the view: the view's instance path from the run's root (`wf:runViewPath`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GModelRoot, GNode } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const tempDirs: string[] = [];
afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

/** What a stopped run's record says of its error, in the words of a run driver. */
const STOPPED = { message: 'Interrupted', entityInstanceName: 'x', byRequest: true };

async function draw(
    error: Record<string, unknown> | undefined,
    statusOf?: (error: Readonly<Record<string, unknown>>) => 'failed' | 'stopped' | undefined,
    viewTrail: object[] = [{ sourceUri: 'file:///w/top.py', workflowName: 'top' }],
    before?: (nodes: Record<string, GNode>) => void
) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-record-'));
    tempDirs.push(dir);
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
    storage.isLiveExecutionGlowEnabled = async () => false;
    const seen: unknown[] = [];
    storage.tryLoadLatestViewerOverlay = async () => ({
        runId: 'r', outDir: dir, running: false, active: [], edges: {},
        ...(error ? { error: { entityInstanceName: error.entityInstanceName, message: error.message, recorded: error } } : {})
    });
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: () => [],
            buildOverlaySignatureCandidates: () => [],
            buildOverlayNodeIdentityCandidates: (args: any) => (args?.name ? [args.name] : []),
            resolveOverlayActiveEntityName: () => undefined,
            ...(statusOf ? { overlayErrorStatus: (e: Readonly<Record<string, unknown>>) => { seen.push(e); return statusOf(e); } } : {})
        }
    });
    const root = new GModelRoot();
    root.id = 'root';
    root.args = {};
    const node = (name: string) => {
        const n = new GNode();
        n.id = name;
        n.args = { name };
        return n;
    };
    const nodes = { x: node('x'), y: node('y') };
    root.children = Object.values(nodes);
    before?.(nodes);
    await storage.applyViewerOverlayToEdges(root, '/w/top.py', 'top', viewTrail, ['top'], undefined, false, ['/w/top.py']);
    return { root, nodes, seen };
}

const state = (n: GNode) => ({
    classes: (n.cssClasses ?? []).filter(c => c.startsWith('cal-node-')),
    errored: (n.args as any)?.[WorkflowDiagramMetadata.IS_ERRORED] === true,
    stopped: (n.args as any)?.[WorkflowDiagramMetadata.IS_STOPPED] === true
});

describe("the node a run's recorded error names", () => {
    it('is failed where the product says nothing of the error, a stopped run included: as before', async () => {
        const { nodes } = await draw(STOPPED);
        expect(state(nodes.x)).toEqual({ classes: ['cal-node-error'], errored: true, stopped: false });
        expect(state(nodes.y)).toEqual({ classes: [], errored: false, stopped: false });
    });

    it('is stopped where the product reads the error as a stop, and is given the error as the record wrote it', async () => {
        const { nodes, seen } = await draw(STOPPED, e => (e.byRequest === true ? 'stopped' : 'failed'));
        expect(state(nodes.x)).toEqual({ classes: ['cal-node-stopped'], errored: false, stopped: true });
        expect(seen).toEqual([STOPPED]);
    });

    it("is failed where the product reads it as a failure, or gives no answer it knows", async () => {
        const failure = { message: 'ValueError: bad', entityInstanceName: 'x' };
        expect(state((await draw(failure, () => 'failed')).nodes.x).classes).toEqual(['cal-node-error']);
        expect(state((await draw(failure, () => undefined)).nodes.x).classes).toEqual(['cal-node-error']);
        expect(state((await draw(failure, () => 'paused' as never)).nodes.x).classes).toEqual(['cal-node-error']);
    });

    it("is failed where the product's reading throws", async () => {
        const { nodes } = await draw(STOPPED, () => { throw new Error('unreadable'); });
        expect(state(nodes.x).classes).toEqual(['cal-node-error']);
    });

    it("clears a stopped mark left from the last reading of the record", async () => {
        const { nodes } = await draw(undefined, undefined, undefined, n => {
            n.x.args = { ...n.x.args, [WorkflowDiagramMetadata.IS_STOPPED]: true };
            n.x.cssClasses = ['cal-node-stopped'];
        });
        expect(state(nodes.x)).toEqual({ classes: [], errored: false, stopped: false });
    });
});

describe("the view's path from the run's root", () => {
    it('is on the root, for the client to place a firing in the view', async () => {
        const { root } = await draw(undefined);
        expect((root.args as any)['wf:runViewPath']).toEqual([]);
        const nested = await draw(undefined, undefined, [
            { sourceUri: 'file:///w/top.py', workflowName: 'top' },
            { sourceUri: 'file:///w/mid.py', workflowName: 'middle', workflowInstanceName: 'm' }
        ]);
        expect((nested.root.args as any)['wf:runViewPath']).toEqual(['m']);
    });
});
