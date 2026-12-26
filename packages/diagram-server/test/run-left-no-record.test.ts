/**
 * A run whose run log's line says it left no record in its folder
 * (`recordWritten: false`, a runtime that gave up writing it at a stop at
 * once): the history lists it as such, as it lists any run, with `left no
 * record` after its time; and the diagram with no run chosen shows that run,
 * from its overlay where its folder holds one, and no overlay where it holds
 * none, never the run before it as the latest. A line without the field
 * reads as before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const tempDirs: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

async function writeJson(filePath: string, value: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(value), 'utf-8');
}

/** `<root>/wf.py` and its runs in `<root>/wf-out`. */
async function project(): Promise<{ root: string; file: string; outDir: string }> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run-left-no-record-')));
    tempDirs.push(root);
    const file = path.join(root, 'wf.py');
    await fs.writeFile(file, '# wf stub\n', 'utf-8');
    return { root, file, outDir: path.join(root, 'wf-out') };
}

/** A run of `file`: its log line (with `extra`), and its overlay where `overlay` is true. */
async function writeRun(outDir: string, file: string, runId: string, finishedAt: string, extra: Record<string, unknown>, overlay: boolean): Promise<void> {
    const runDir = path.join(outDir, runId);
    await fs.mkdir(runDir, { recursive: true });
    if (overlay) {
        await writeJson(path.join(runDir, 'run.wf-viewer.json'), {
            version: 1, runId, outDir: runDir, workflowName: 'wf', sourcePath: file, running: false, edges: {}
        });
    }
    await fs.appendFile(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
        runId, workflowName: 'wf', sourcePath: file, outDir: runDir, startedAt: finishedAt, finishedAt, ...extra
    }) + '\n', 'utf-8');
}

const STOPPED_AT_ONCE = { error: { message: 'Interrupted', stoppedAtOnce: true } };

function storage(): any {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const made = new (WorkflowSourceModelStorage as any)();
    made.storageOptions = { settingsNamespace: 'wfLang', operationPrefix: 'wfpy' };
    return made;
}

const labels = async (file: string) => (await storage().discoverWorkflowRunHistory(file, 'wf', ['wf'], [file]))
    .map((run: { label: string }) => run.label.split(' · ').filter((_: string, i: number) => i !== 2).join(' · '));

describe('a run whose log line says it left no record', () => {
    it('is listed as a run that left no record, after its time, the runs before it as before', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', { ...STOPPED_AT_ONCE, recordWritten: false }, true);
        expect(await labels(file)).toEqual(['Failed · r2 · left no record', 'Done · r1']);
        const [r2] = await storage().discoverWorkflowRunHistory(file, 'wf', ['wf'], [file]);
        expect(r2.label).toBe('Failed · r2 · 2026-12-26 11:00:00Z · left no record');
    });

    it('with its overlay in its folder: shown as the latest run', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', { ...STOPPED_AT_ONCE, recordWritten: false }, true);
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r2');
    });

    it('without an overlay: no overlay is shown, not the run before it as the latest; chosen, none either', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', { ...STOPPED_AT_ONCE, recordWritten: false }, false);
        expect(await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'])).toBeUndefined();
        expect(await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'], 'r2')).toBeUndefined();
        // The run before it, chosen, is shown.
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'], 'r1'))?.runId).toBe('r1');
    });

    it("of another workflow: this workflow's latest is shown", async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await fs.appendFile(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
            runId: 'other', workflowName: 'another', sourcePath: file, outDir: path.join(outDir, 'other'),
            startedAt: '2026-12-26T11:00:00Z', finishedAt: '2026-12-26T11:00:00Z', ...STOPPED_AT_ONCE, recordWritten: false
        }) + '\n', 'utf-8');
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
    });
});

describe('one rule for the history and the diagram: the run’s last line says no record, and its folder holds none', () => {
    const NR = { ...STOPPED_AT_ONCE, recordWritten: false };
    const line = (outDir: string, file: string, runId: string, at: string, extra: Record<string, unknown>) =>
        fs.appendFile(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
            runId, workflowName: 'wf', sourcePath: file, outDir: path.join(outDir, runId), startedAt: at, finishedAt: at, ...extra
        }) + '\n', 'utf-8');

    it('a line that says no record of a folder that holds one: read as a run that wrote its record', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', NR, false);
        await writeJson(path.join(outDir, 'r2', 'run.wf-run.json'), STOPPED_AT_ONCE);
        expect(await labels(file)).toEqual(['Failed · r2', 'Done · r1']);
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
    });

    it('two lines of one run: the last is read, in the history and the diagram alike', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', NR, false);
        await line(outDir, file, 'r2', '2026-12-26T11:00:01Z', { ...STOPPED_AT_ONCE, recordWritten: true });
        expect(await labels(file)).toEqual(['Failed · r2', 'Done · r1']);
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
        // The other way round: its last line says no record.
        const other = await project();
        await writeRun(other.outDir, other.file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(other.outDir, other.file, 'r2', '2026-12-26T11:00:00Z', STOPPED_AT_ONCE, false);
        await line(other.outDir, other.file, 'r2', '2026-12-26T11:00:01Z', NR);
        expect(await labels(other.file)).toEqual(['Failed · r2 · left no record', 'Done · r1']);
        expect(await storage().tryLoadLatestViewerOverlay(other.file, 'wf', [other.file], ['wf'])).toBeUndefined();
    });

    it('only the latest line stops the scan: an older run that left no record does not hide the runs before it', async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r0', '2026-12-26T09:00:00Z', {}, true);
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', NR, false);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', {}, false);
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r0');
    });
});

describe('an overlay is its line’s run’s only (true before this change too)', () => {
    it("a line whose folder holds another run's overlay does not show that run in its place", async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', { ...STOPPED_AT_ONCE, recordWritten: false }, false);
        await writeJson(path.join(outDir, 'r2', 'run.wf-viewer.json'), {
            version: 1, runId: 'r1', outDir: path.join(outDir, 'r1'), workflowName: 'wf', sourcePath: file, running: false, edges: {}
        });
        expect(await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'])).toBeUndefined();
    });

    it("an ordinary line whose folder holds another run's overlay is passed over, as one without an overlay", async () => {
        const { file, outDir } = await project();
        await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
        await writeRun(outDir, file, 'r3', '2026-12-26T10:30:00Z', {}, true);
        await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', {}, false);
        await writeJson(path.join(outDir, 'r2', 'run.wf-viewer.json'), {
            version: 1, runId: 'r1', outDir: path.join(outDir, 'r1'), workflowName: 'wf', sourcePath: file, running: false, edges: {}
        });
        expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r3');
    });
});

describe('a log line without the field, or with it true, reads as before', () => {
    for (const [what, extra] of [['without the field', {}], ['with it true', { recordWritten: true }]] as const) {
        it(`${what}: no words of a record, and a run without an overlay is passed over for the one before`, async () => {
            const { file, outDir } = await project();
            await writeRun(outDir, file, 'r1', '2026-12-26T10:00:00Z', {}, true);
            await writeRun(outDir, file, 'r2', '2026-12-26T11:00:00Z', { ...STOPPED_AT_ONCE, ...extra }, false);
            expect(await labels(file)).toEqual(['Failed · r2', 'Done · r1']);
            expect((await storage().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
        });
    }
});
