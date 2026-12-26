// The folder the runs of a file are read from: the run-output setting, a
// relative one under the folder the product names (`runOutputBase`), else
// under the file's own folder, the rule the run driver writes runs by
// (`run-output-folder.ts`). A product whose files sit in a folder of their
// project (`<project>/src/wf.py`) names the project, and the viewer overlay,
// the agent context and the run history all read the project's `wf-out`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { runOutputFolder, runOutputFolders } from '../src/server/run-output-folder';

const tempDirs: string[] = [];
const originalConfiguration = vscode.workspace.getConfiguration;

afterEach(async () => {
    (vscode.workspace as any).getConfiguration = originalConfiguration;
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

async function writeJson(filePath: string, value: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(value), 'utf-8');
}

/** `<root>/src/wf.py`, and one run of it in `<root>/<outDir>`: its log entry, overlay and agent context. */
async function project(outDir = 'wf-out'): Promise<{ root: string; file: string }> {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run-output-base-')));
    tempDirs.push(root);
    const file = path.join(root, 'src', 'wf.py');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '# wf stub\n', 'utf-8');
    const runDir = path.join(root, outDir, 'r1');
    await writeJson(path.join(runDir, 'run.wf-viewer.json'), {
        version: 1, runId: 'r1', outDir: runDir, workflowName: 'wf', sourcePath: file, running: false, edges: {}
    });
    await writeJson(path.join(runDir, 'run.wf-agent-context.json'), {
        version: 1, runId: 'r1', workflowName: 'wf', sourcePath: file,
        agents: [{ instanceName: 'writer', entityName: 'Writer', fireCount: 1, contextBudget: 0, truncationStrategy: 'none', chatHistory: [] }]
    });
    await fs.writeFile(path.join(root, outDir, 'run-log.jsonl'), JSON.stringify({
        runId: 'r1', workflowName: 'wf', sourcePath: file, outDir: runDir,
        startedAt: '2026-07-20T00:00:00Z', finishedAt: '2026-07-20T00:00:01Z'
    }) + '\n', 'utf-8');
    return { root, file };
}

function storageWith(options: Record<string, unknown> = {}): any {
    const storage = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'wfLang', operationPrefix: 'wfpy', ...options };
    return storage;
}

/** The settings: `values` by key, the caller's fallback for any other. */
function settings(values: Record<string, string>): void {
    (vscode.workspace as any).getConfiguration = () => ({
        get: <T>(key: string, fallback?: T) => (key in values ? values[key] as T : fallback)
    });
}

describe('the run folder the server reads runs from', () => {
    it("reads the viewer overlay from the product's folder", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project();
        const overlay = await storageWith({ runOutputBase: () => root }).tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']);
        expect(overlay?.runId).toBe('r1');
        expect(overlay?.outDir).toBe(path.join(root, 'wf-out', 'r1'));
    });

    it("reads the agent context from the product's folder", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project();
        const context = await storageWith({ runOutputBase: () => root }).tryLoadAgentContext(file, 'wf', ['wf'], [file]);
        expect(context?.agents.map((agent: { instanceName: string }) => agent.instanceName)).toEqual(['writer']);
    });

    it("lists the run history of the product's folder", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project();
        const history = await storageWith({ runOutputBase: () => root }).discoverWorkflowRunHistory(file, 'wf', ['wf'], [file]);
        expect(history.map((run: { runId: string }) => run.runId)).toEqual(['r1']);
    });

    it("reads the product's own setting key, not another's", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('runs');
        settings({ runOutputDir: 'not-these', outputFolder: 'runs' });
        const storage = storageWith({ runOutputBase: () => root, runOutputDirSettingKey: 'outputFolder' });
        expect((await storage.tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
    });

    it("keeps the file's own folder for a product that names none", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { file } = await project();
        expect(await storageWith().resolveRunOutputDir(file, vscode)).toBe(path.join(path.dirname(file), 'wf-out'));
        expect(await storageWith().tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'])).toBeUndefined();
    });
});

describe('runOutputFolder', () => {
    const file = path.join(path.sep, 'p', 'src', 'wf.py');
    it('keeps an absolute setting', () => {
        expect(runOutputFolder(file, path.join(path.sep, 'runs'), () => path.join(path.sep, 'p'))).toBe(path.join(path.sep, 'runs'));
    });
    it("reads a relative one under the product's folder, else the file's", () => {
        expect(runOutputFolder(file, 'wf-out', () => path.join(path.sep, 'p'))).toBe(path.join(path.sep, 'p', 'wf-out'));
        expect(runOutputFolder(file, 'wf-out')).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
    });
    it('reads wf-out when the setting is not a string', () => {
        expect(runOutputFolder(file, undefined)).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
    });
    it("keeps the file's folder when the product's answer is relative or it fails, and says so once a base", () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const relative = (): string => 'p';
        const failing = (): string => { throw new Error('no project'); };
        for (let tick = 0; tick < 3; tick++) {
            expect(runOutputFolder(file, 'wf-out', relative)).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
            expect(runOutputFolder(file, 'wf-out', failing)).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
        }
        expect(warn).toHaveBeenCalledTimes(2);
        expect(String(warn.mock.calls[0])).toContain('"p" is not an absolute path');
        expect(String(warn.mock.calls[1])).toContain('no project');
    });
    it('names the folder a base moved the runs away from, and none where it moved nothing', () => {
        const base = (): string => path.join(path.sep, 'p');
        expect(runOutputFolders(file, 'wf-out', base)).toEqual({ current: path.join(path.sep, 'p', 'wf-out'), former: path.join(path.sep, 'p', 'src', 'wf-out') });
        expect(runOutputFolders(file, 'wf-out')).toEqual({ current: path.join(path.sep, 'p', 'src', 'wf-out') });
        expect(runOutputFolders(file, 'wf-out', () => path.join(path.sep, 'p', 'src'))).toEqual({ current: path.join(path.sep, 'p', 'src', 'wf-out') });
        expect(runOutputFolders(file, path.join(path.sep, 'runs'), base)).toEqual({ current: path.join(path.sep, 'runs') });
    });
});

/** One run of `file` in the run-output folder `outDir`: its overlay, queue trace and log line. */
async function writeRun(outDir: string, file: string, runId: string, finishedAt: string): Promise<void> {
    const runDir = path.join(outDir, runId);
    await writeJson(path.join(runDir, 'run.wf-viewer.json'), {
        version: 1, runId, outDir: runDir, workflowName: 'wf', sourcePath: file, running: false, edges: {}
    });
    await fs.appendFile(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
        runId, workflowName: 'wf', sourcePath: file, outDir: runDir, startedAt: finishedAt, finishedAt
    }) + '\n', 'utf-8');
}

describe('the runs written before a product named a base', () => {
    it('stay listed, after the new ones', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        await writeRun(path.join(root, 'wf-out'), file, 'r2', '2026-07-21T00:00:01Z');
        const history = await storageWith({ runOutputBase: () => root }).discoverWorkflowRunHistory(file, 'wf', ['wf'], [file]);
        expect(history.map((run: { runId: string }) => run.runId)).toEqual(['r2', 'r1']);
    });

    it('are listed alone while no run has gone to the new folder, and the latest is shown', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        const storage = storageWith({ runOutputBase: () => root });
        expect((await storage.discoverWorkflowRunHistory(file, 'wf', ['wf'], [file])).map((run: { runId: string }) => run.runId)).toEqual(['r1']);
        expect((await storage.tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r1');
    });

    it('are shown, and resumed, from where they are when chosen from the history', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        await writeRun(path.join(root, 'wf-out'), file, 'r2', '2026-07-21T00:00:01Z');
        const overlay = await storageWith({ runOutputBase: () => root }).tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf'], 'r1');
        expect(overlay?.runId).toBe('r1');
        // The folder the stepper resumes from (`queueTrace.runDir` is the overlay's).
        expect(overlay?.outDir).toBe(path.join(root, 'src', 'wf-out', 'r1'));
    });

    it("give their agents' context", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        const context = await storageWith({ runOutputBase: () => root }).tryLoadAgentContext(file, 'wf', ['wf'], [file]);
        expect(context?.agents.map((agent: { instanceName: string }) => agent.instanceName)).toEqual(['writer']);
    });

    it("are listed by the runs' own times among the new ones: a run a terminal started in the file's own folder after the base among them", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        await writeRun(path.join(root, 'wf-out'), file, 'r2', '2026-07-21T00:00:01Z');
        await writeRun(path.join(root, 'src', 'wf-out'), file, 'r3', '2026-07-22T00:00:01Z');
        const storage = storageWith({ runOutputBase: () => root });
        expect((await storage.discoverWorkflowRunHistory(file, 'wf', ['wf'], [file])).map((run: { runId: string }) => run.runId)).toEqual(['r3', 'r2', 'r1']);
        // The latest run shown is the latest by its time, whichever folder it is in.
        expect((await storage.tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r3');
    });

    it("show a run going on in the file's own folder, Live in the history, before the folder holds a log", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project();
        const former = path.join(root, 'src', 'wf-out');
        await writeJson(path.join(former, 'run.wf-viewer.live.json'), {
            version: 1, runId: 'r4', outDir: path.join(former, 'r4'), workflowName: 'wf', sourcePath: file, running: true, edges: {}, startedAt: '2026-07-22T00:00:00Z'
        });
        const storage = storageWith({ runOutputBase: () => root });
        expect((await storage.tryLoadLatestViewerOverlay(file, 'wf', [file], ['wf']))?.runId).toBe('r4');
        expect((await storage.discoverWorkflowRunHistory(file, 'wf', ['wf'], [file])).map((run: { label: string }) => run.label.split(' · ').slice(0, 2).join(' · '))).toEqual(['Live · r4', 'Done · r1']);
    });

    it('give the agents of the latest run by its time, whichever folder it is in', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project('src/wf-out');
        const current = path.join(root, 'wf-out');
        await writeRun(current, file, 'r0', '2026-07-19T00:00:01Z');
        await writeJson(path.join(current, 'r0', 'run.wf-agent-context.json'), {
            version: 1, runId: 'r0', workflowName: 'wf', sourcePath: file,
            agents: [{ instanceName: 'older', entityName: 'Writer', fireCount: 1, contextBudget: 0, truncationStrategy: 'none', chatHistory: [] }]
        });
        const context = await storageWith({ runOutputBase: () => root }).tryLoadAgentContext(file, 'wf', ['wf'], [file]);
        expect(context?.agents.map((agent: { instanceName: string }) => agent.instanceName)).toEqual(['writer']);
    });

    it('are not looked for in a folder that holds no run log, nor where the base moved nothing', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const { root, file } = await project();
        await fs.mkdir(path.join(root, 'src', 'wf-out'), { recursive: true });
        expect(await storageWith({ runOutputBase: () => root }).resolveRunOutputDirs(file, [file], vscode)).toEqual([path.join(root, 'wf-out')]);
        expect(await storageWith({ runOutputBase: () => path.dirname(file) }).resolveRunOutputDirs(file, [file], vscode)).toEqual([path.join(root, 'src', 'wf-out')]);
        expect(await storageWith().resolveRunOutputDirs(file, [file], vscode)).toEqual([path.join(root, 'src', 'wf-out')]);
    });
});
