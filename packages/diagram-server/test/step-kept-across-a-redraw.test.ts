/**
 * The step the person is on is kept across a redraw of the same run.
 *
 * The stepper shows one step of a run's trace. Any edit on the diagram
 * (and a save, a refresh) draws the model again with a request that names
 * no step, and the server drew the run's last step: the person was at step
 * 1, moved a node, and was shown the end of the run with no word. A request
 * that names no step now draws the step drawn last where the run is the one
 * drawn then and its trace is as it was; the last step of a new run, or of
 * a trace that grew (a run going on).
 */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GModelRoot } from '@eclipse-glsp/server';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const tempDirs: string[] = [];
afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

/** A run's folder with a trace of `steps` steps. */
async function runDir(steps: number): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'step-kept-'));
    tempDirs.push(dir);
    await writeTrace(dir, steps);
    return dir;
}

async function writeTrace(dir: string, steps: number): Promise<void> {
    await fs.writeFile(path.join(dir, 'run.wf-queues.json'), JSON.stringify({
        version: 1,
        steps: Array.from({ length: steps }, (_, i) => ({ step: i + 1, actorInstanceName: `n${i}`, queueSizes: [] }))
    }));
}

/** One editor's storage, showing the run of `run()` each time it draws. */
function editor(run: () => { runId: string; outDir: string }): { draw: (step?: number) => Promise<number | undefined> } {
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    storage.isLiveExecutionGlowEnabled = async () => false;
    storage.readJsonFileMemo = async (file: string) => JSON.parse(await fs.readFile(file, 'utf-8'));
    storage.tryLoadLatestViewerOverlay = async () => ({ ...run(), running: false, active: [], edges: {} });
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: () => [],
            buildOverlaySignatureCandidates: () => [],
            buildOverlayNodeIdentityCandidates: () => [],
            resolveOverlayActiveEntityName: () => undefined
        }
    });
    return {
        draw: async (step?: number) => {
            const root = new GModelRoot();
            root.id = 'root';
            root.children = [];
            await storage.applyViewerOverlayToEdges(root, '/w/flow.py', 'flow', [], ['flow'], step, true, ['/w/flow.py']);
            return (root.args as any)?.['wf:queueTraceStep'];
        }
    };
}

it('keeps the step the person chose when the same run is drawn again with no step asked', async () => {
    const dir = await runDir(4);
    const { draw } = editor(() => ({ runId: 'r1', outDir: dir }));
    expect(await draw()).toBe(3);
    // The stepper: step 1.
    expect(await draw(1)).toBe(1);
    // An edit on the diagram draws it again, asking no step.
    expect(await draw()).toBe(1);
    expect(await draw()).toBe(1);
});

it('draws the last step of a new run', async () => {
    const first = await runDir(4);
    const second = await runDir(6);
    let shown = { runId: 'r1', outDir: first };
    const { draw } = editor(() => shown);
    expect(await draw(1)).toBe(1);
    shown = { runId: 'r2', outDir: second };
    expect(await draw()).toBe(5);
});

it('draws the last step where the trace of the same run grew (a run going on)', async () => {
    const dir = await runDir(4);
    const { draw } = editor(() => ({ runId: 'r1', outDir: dir }));
    expect(await draw(1)).toBe(1);
    await writeTrace(dir, 5);
    expect(await draw()).toBe(4);
});

it('draws the last step of a run of another id in the same folder', async () => {
    const dir = await runDir(4);
    let shown = { runId: 'r1', outDir: dir };
    const { draw } = editor(() => shown);
    expect(await draw(1)).toBe(1);
    shown = { runId: 'r2', outDir: dir };
    expect(await draw()).toBe(3);
});

it('draws the last step of a run of the same id in another folder', async () => {
    const first = await runDir(4);
    const second = await runDir(4);
    let shown = { runId: 'r1', outDir: first };
    const { draw } = editor(() => shown);
    expect(await draw(1)).toBe(1);
    shown = { runId: 'r1', outDir: second };
    expect(await draw()).toBe(3);
});
