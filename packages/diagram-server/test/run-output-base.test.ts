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
import { runOutputFolder } from '../src/server/run-output-folder';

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
    it("keeps the file's folder when the product's answer is relative or it fails", () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(runOutputFolder(file, 'wf-out', () => 'p')).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
        expect(runOutputFolder(file, 'wf-out', () => { throw new Error('no project'); })).toBe(path.join(path.sep, 'p', 'src', 'wf-out'));
        expect(warn).toHaveBeenCalledTimes(1);
    });
});
