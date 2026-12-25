// The folder a relative run-output setting is read from (`runOutputBase`, a
// profile option): a product whose files sit in a folder of their project
// (`<project>/src/flow.py`) names the project, and every place the driver
// names a run's folder takes it: the run's `--out-dir`, the live overlay it
// watches, a run started in a terminal it follows, and the run a failed run
// is resumed from. A product that names none keeps the file's own folder.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands, resetWorkspace } from './vscode-mock';

/** Each spawn: a plain run fails, leaving its record in the `--out-dir` it was given; a resumed run succeeds. */
const spawns: string[][] = [];
vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { args: string[] }) => {
        spawns.push(invocation.args);
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        const fails = !invocation.args.includes('--resume-from');
        if (fails) {
            const outDir = invocation.args[invocation.args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, 'r1');
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.writeFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: invocation.args.includes('--run-id') ? invocation.args[invocation.args.indexOf('--run-id') + 1] : 'r1', workflowName: 'top', sourcePath: invocation.args[invocation.args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({ error: { message: 'ValueError: no' } }));
            fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                version: 1,
                steps: [1, 2, 3].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
            }));
        }
        setTimeout(() => child.emit('close', fails ? 1 : 0, null), 0);
        return child;
    },
    requestWorkflowStop: () => true
}));

import { CliRunDriver, resumeFailedRunCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';

const RUN_CMD = 'test.base.runWorkflow';

function config(runOutputBase?: CliRunDriverConfig['runOutputBase']): CliRunDriverConfig {
    return {
        settingsNamespace: 'wfLang', customEditorViewType: 'workflow.networkDiagram',
        cliCommandSettingKey: 'wfpyCommand', cliCommandDefault: 'fake-wfpy', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: 'test.base.stop',
        agentToolConfigCommands: { set: 'test.base.set', get: 'test.base.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        cliResumeArgs: (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)],
        elicitSocket: false,
        ...(runOutputBase ? { runOutputBase } : {})
    };
}

const emitted: Array<{ uri: string; events: Array<{ type?: string }> }> = [];
function host() {
    return {
        overlay: { emitEvents: (uri: string, events: Array<{ type?: string }>) => emitted.push({ uri, events }) },
        requestRefresh: () => {},
        output: { show: () => {}, append: () => {}, appendLine: () => {} }
    } as any;
}

const temps: string[] = [];
const drivers: CliRunDriver[] = [];

/** A project: `<project>/src/flow.py`, the setting at `setting`. */
function project(setting: string = 'wf-out'): { root: string; file: string } {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-output-base-')));
    temps.push(root);
    fs.mkdirSync(path.join(root, 'src'));
    const file = path.join(root, 'src', 'flow.py');
    fs.writeFileSync(file, '# fixture\n', 'utf8');
    Object.assign(vscode.workspace, {
        getConfiguration: () => ({ get: <T>(key: string, fallback?: T) => (key === 'runOutputDir' ? setting as T : fallback) })
    });
    return { root, file };
}

function driverWith(runOutputBase?: CliRunDriverConfig['runOutputBase']): CliRunDriver {
    const driver = new CliRunDriver(config(runOutputBase), host());
    driver.registerCommands({ subscriptions: [] } as any);
    drivers.push(driver);
    return driver;
}

const originals: any = {};
let asked: string[] = [];
beforeEach(() => {
    resetRegisteredCommands();
    spawns.length = 0;
    emitted.length = 0;
    asked = [];
    originals.info = (vscode.window as any).showInformationMessage;
    originals.error = (vscode.window as any).showErrorMessage;
    (vscode.window as any).showInformationMessage = async (message: string) => {
        asked.push(message);
        return message.startsWith("The chat's fix") ? 'Resume' : undefined;
    };
    (vscode.window as any).showErrorMessage = async () => undefined;
});
afterEach(() => {
    (vscode.window as any).showInformationMessage = originals.info;
    (vscode.window as any).showErrorMessage = originals.error;
    for (const driver of drivers.splice(0)) {
        driver.dispose();
    }
    resetWorkspace();
    for (const dir of temps.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const outDirOf = (args: string[]): string => args[args.indexOf('--out-dir') + 1];

describe('the run folder a product names (runOutputBase)', () => {
    it("gives the run's --out-dir: a relative setting under the product's folder", async () => {
        const { root, file } = project();
        driverWith(() => root);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        expect(outDirOf(spawns[0])).toBe(path.join(root, 'wf-out'));
    });

    it('keeps an absolute setting as it is', async () => {
        const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-output-abs-')));
        temps.push(elsewhere);
        const { root, file } = project(path.join(elsewhere, 'runs'));
        driverWith(() => root);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        expect(outDirOf(spawns[0])).toBe(path.join(elsewhere, 'runs'));
    });

    it("keeps the file's own folder when the product names none, a relative one, or fails", async () => {
        for (const base of [undefined, () => 'relative/folder', () => { throw new Error('no project'); }]) {
            spawns.length = 0;
            resetRegisteredCommands();
            const { root, file } = project();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            driverWith(base as CliRunDriverConfig['runOutputBase']);
            await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
            warn.mockRestore();
            expect(outDirOf(spawns[0])).toBe(path.join(root, 'src', 'wf-out'));
        }
    });

    it("watches the live overlay in the product's folder", async () => {
        const { root, file } = project();
        const driver = driverWith(() => root);
        fs.mkdirSync(path.join(root, 'wf-out'));
        fs.writeFileSync(path.join(root, 'wf-out', 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r9', running: true }));
        const signatures: Array<string | undefined> = [];
        driver.onLiveOverlaySignature((_uri, signature) => signatures.push(signature));
        const watch = driver.watchLiveOverlay(vscode.Uri.file(file));
        await (driver as any).pollWatchedLiveOverlays();
        watch.dispose();
        expect(signatures.at(-1)).toMatch(/^r9\|1\|/);
    });

    it("follows a run started in a terminal that announces itself in the product's folder", async () => {
        const { root, file } = project();
        const driver = driverWith(() => root);
        const server = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write(`data: ${JSON.stringify({ seq: 1, type: 'run.started', runId: 'r7' })}\n\n`);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        try {
            fs.mkdirSync(path.join(root, 'wf-out'));
            fs.writeFileSync(path.join(root, 'wf-out', 'run.wf-stream.live.json'), JSON.stringify({
                version: 1, host: '127.0.0.1', port: (server.address() as net.AddressInfo).port,
                token: 'tok', runId: 'r7', sourcePath: file
            }));
            const uri = vscode.Uri.file(file);
            const watch = driver.watchLiveOverlay(uri);
            await (driver as any).pollWatchedLiveOverlays();
            await vi.waitFor(() => expect(emitted.flatMap(e => e.events).some(e => e.type === 'run.started')).toBe(true));
            expect((driver as any).followedRuns.has(uri.toString())).toBe(true);
            watch.dispose();
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });

    it("follows a run started in a terminal from the file's own folder after the product named a base", async () => {
        const { root, file } = project();
        const driver = driverWith(() => root);
        const server = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write(`data: ${JSON.stringify({ seq: 1, type: 'run.started', runId: 'r8' })}\n\n`);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        try {
            const former = path.join(root, 'src', 'wf-out');
            fs.mkdirSync(former);
            fs.writeFileSync(path.join(former, 'run.wf-stream.live.json'), JSON.stringify({
                version: 1, host: '127.0.0.1', port: (server.address() as net.AddressInfo).port,
                token: 'tok', runId: 'r8', sourcePath: file
            }));
            fs.writeFileSync(path.join(former, 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r8', running: true, sourcePath: file }));
            const signatures: Array<string | undefined> = [];
            driver.onLiveOverlaySignature((_uri, signature) => signatures.push(signature));
            const uri = vscode.Uri.file(file);
            const watch = driver.watchLiveOverlay(uri);
            await (driver as any).pollWatchedLiveOverlays();
            expect(signatures.at(-1)).toMatch(/^r8\|1\|/);
            await vi.waitFor(() => expect(emitted.flatMap(e => e.events).some(e => e.type === 'run.started')).toBe(true));
            expect((driver as any).followedRuns.get(uri.toString())?.runId).toBe('r8');
            watch.dispose();
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });

    it("follows the run going on in one folder, not the file a killed run left later in the other", async () => {
        const { root, file } = project();
        const driver = driverWith(() => root);
        const server = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write(`data: ${JSON.stringify({ seq: 1, type: 'run.started', runId: 'r8' })}\n\n`);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        // A port nothing listens on: the killed run's.
        const dead = net.createServer();
        await new Promise<void>(resolve => dead.listen(0, '127.0.0.1', () => resolve()));
        const deadPort = (dead.address() as net.AddressInfo).port;
        await new Promise(resolve => dead.close(resolve));
        try {
            // The run going on, a terminal's in the file's own folder, written a minute ago.
            const former = path.join(root, 'src', 'wf-out');
            fs.mkdirSync(former);
            const minuteAgo = new Date(Date.now() - 60_000);
            for (const [name, json] of [
                ['run.wf-stream.live.json', { version: 1, host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, token: 'tok', runId: 'r8', sourcePath: file }],
                ['run.wf-viewer.live.json', { runId: 'r8', running: true, sourcePath: file }]
            ] as const) {
                fs.writeFileSync(path.join(former, name), JSON.stringify(json));
                fs.utimesSync(path.join(former, name), minuteAgo, minuteAgo);
            }
            // The files a killed run left in the base's folder, written after.
            const current = path.join(root, 'wf-out');
            fs.mkdirSync(current);
            fs.writeFileSync(path.join(current, 'run.wf-stream.live.json'), JSON.stringify({
                version: 1, host: '127.0.0.1', port: deadPort, token: 'tok', runId: 'r9', sourcePath: file
            }));
            fs.writeFileSync(path.join(current, 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r9', running: true, sourcePath: file }));
            const signatures: Array<string | undefined> = [];
            driver.onLiveOverlaySignature((_uri, signature) => signatures.push(signature));
            const uri = vscode.Uri.file(file);
            const watch = driver.watchLiveOverlay(uri);
            await (driver as any).pollWatchedLiveOverlays();
            await (driver as any).pollWatchedLiveOverlays();
            await vi.waitFor(() => expect((driver as any).followedRuns.get(uri.toString())?.runId).toBe('r8'));
            expect(signatures.at(-1)).toMatch(/^r8\|1\|/);
            watch.dispose();
        } finally {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('watches the live file of this file written last, of the two folders', async () => {
        const { root, file } = project();
        const driver = driverWith(() => root);
        const current = path.join(root, 'wf-out');
        const former = path.join(root, 'src', 'wf-out');
        fs.mkdirSync(current);
        fs.mkdirSync(former);
        fs.writeFileSync(path.join(current, 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'older', running: true, sourcePath: file }));
        const anHourAgo = new Date(Date.now() - 3_600_000);
        fs.utimesSync(path.join(current, 'run.wf-viewer.live.json'), anHourAgo, anHourAgo);
        fs.writeFileSync(path.join(former, 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'newer', running: true, sourcePath: file }));
        // A newer live file of another file is not this diagram's.
        const other = path.join(root, 'src', 'other.py');
        const signatures: Array<string | undefined> = [];
        driver.onLiveOverlaySignature((_uri, signature) => signatures.push(signature));
        const watch = driver.watchLiveOverlay(vscode.Uri.file(file));
        await (driver as any).pollWatchedLiveOverlays();
        expect(signatures.at(-1)).toMatch(/^newer\|1\|/);
        fs.writeFileSync(path.join(former, 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'theirs', running: true, sourcePath: other }));
        await (driver as any).pollWatchedLiveOverlays();
        expect(signatures.at(-1)).toMatch(/^older\|1\|/);
        watch.dispose();
    });

    it("resumes a failed run from its folder under the product's folder", async () => {
        const { root, file } = project();
        driverWith(() => root);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        await vi.waitFor(() => expect(spawns).toHaveLength(2), { timeout: 4000 });
        const resumed = spawns[1];
        expect(resumed[resumed.indexOf('--resume-from') + 1]).toBe(path.join(root, 'wf-out', 'r1'));
        await vi.waitFor(() => expect(asked).toContain('Workflow run finished.'), { timeout: 4000 });
    });

    it('gives a resumed run an id of its own, as the tool gives each run, the resumed one included', async () => {
        const { root, file } = project();
        driverWith(() => root);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        await vi.waitFor(() => expect(spawns).toHaveLength(2), { timeout: 4000 });
        const idOf = (args: string[]): string => args[args.indexOf('--run-id') + 1];
        const form = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f]{16}$/;
        expect([idOf(spawns[0]), idOf(spawns[1])]).toEqual([expect.stringMatching(form), expect.stringMatching(form)]);
        expect(idOf(spawns[1])).not.toBe(idOf(spawns[0]));
        await vi.waitFor(() => expect(asked).toContain('Workflow run finished.'), { timeout: 4000 });
    });

    it("gives no live signature to a run of another file that writes to the same folder", async () => {
        const { root, file } = project();
        const other = path.join(root, 'src', 'other.py');
        fs.writeFileSync(other, '# other\n', 'utf8');
        const driver = driverWith(() => root);
        fs.mkdirSync(path.join(root, 'wf-out'));
        fs.writeFileSync(path.join(root, 'wf-out', 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r9', running: true, sourcePath: other }));
        const signatures = new Map<string, string | undefined>();
        driver.onLiveOverlaySignature((uri, signature) => signatures.set(uri, signature));
        const watches = [driver.watchLiveOverlay(vscode.Uri.file(file)), driver.watchLiveOverlay(vscode.Uri.file(other))];
        await (driver as any).pollWatchedLiveOverlays();
        watches.forEach(watch => watch.dispose());
        expect(signatures.get(vscode.Uri.file(file).toString())).toBeUndefined();
        expect(signatures.get(vscode.Uri.file(other).toString())).toMatch(/^r9\|1\|/);
    });

    it('gives the signature to the same file named through a link to its folder', async () => {
        const { root, file } = project();
        const linked = path.join(root, 'linked-src');
        fs.symlinkSync(path.join(root, 'src'), linked);
        const driver = driverWith(() => root);
        fs.mkdirSync(path.join(root, 'wf-out'));
        fs.writeFileSync(path.join(root, 'wf-out', 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r9', running: true, sourcePath: path.join(linked, 'flow.py') }));
        const signatures: Array<string | undefined> = [];
        driver.onLiveOverlaySignature((_uri, signature) => signatures.push(signature));
        const watch = driver.watchLiveOverlay(vscode.Uri.file(file));
        await (driver as any).pollWatchedLiveOverlays();
        watch.dispose();
        expect(signatures.at(-1)).toMatch(/^r9\|1\|/);
    });

    it("resumes a run written before the product named a base where it is, and writes the new run to the base's folder", async () => {
        const { root, file } = project();
        const former = path.join(root, 'src', 'wf-out', 'r0');
        fs.mkdirSync(former, { recursive: true });
        fs.writeFileSync(path.join(former, 'run.wf-queues.json'), JSON.stringify({
            version: 1,
            steps: [1, 2, 3].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
        }));
        driverWith(() => root);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: former, resumeAtLastStep: true });
        const resumed = spawns[0];
        expect(resumed[resumed.indexOf('--resume-from') + 1]).toBe(former);
        expect(outDirOf(resumed)).toBe(path.join(root, 'wf-out'));
        expect(fs.readdirSync(path.join(root, 'src', 'wf-out'))).toEqual(['r0']);
    });
});
