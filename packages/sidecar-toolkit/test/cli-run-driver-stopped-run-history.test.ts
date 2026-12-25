/**
 * A run stopped by stages is a stopped run in the run history too, whether a
 * press of Stop stopped it or the window's close did, though the tool records
 * it as it records any run that ended on an error. The run driver records the
 * stops it sent (`RUN_STOPS_FILE`), the history reads them: "Stopped" for a
 * run the platform stopped, "Failed" for one that failed by itself, after a
 * press too, "Done" for one that finished.
 *
 * The driver and the history are the real ones; the spawn is a fake whose
 * run writes the files a tool writes: its live overlay while it runs, and
 * at its end its record in the run log.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any; outDir: string; runId: string; file: string }>);
/** Whether the next run says its id in a live overlay while it runs. */
const says = vi.hoisted(() => ({ runId: true }));

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 7200 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            const args = invocation.args;
            const outDir = args[args.indexOf('--out-dir') + 1];
            const file = args[args.indexOf('run') + 1];
            const runId = `run-${started.length + 1}`;
            fs.mkdirSync(outDir, { recursive: true });
            if (says.runId) {
                fs.writeFileSync(path.join(outDir, 'run.wf-viewer.live.json'), JSON.stringify({
                    version: 1, running: true, runId, workflowName: 'top', sourcePath: file, startedAt: new Date().toISOString()
                }));
            }
            started.push({ args, child, outDir, runId, file });
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { WorkflowSourceModelStorage } from '@dialogram/diagram-server/server/diagram-glsp-module';
import { CliRunDriver, type CliRunDriverConfig } from '../src/cli-run-driver';
import type { WorkflowStopStages } from '../src/process-control';

const RUN_CMD = 'test.history.runWorkflow';
const STOP_CMD = 'test.history.stop';
const TWICE: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'] };

let skew: number;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}): CliRunDriver {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'historyTest', customEditorViewType: 'history.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.history.set', get: 'test.history.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        ...more
    };
    const driver = new CliRunDriver(config, {
        overlay: { publish: () => {}, emitEvents: () => {} },
        requestRefresh: () => {},
        output: { show: () => {}, append: () => {}, appendLine: () => {} }
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

/** Starts a run of a new file, and waits for its process. */
async function startRun(): Promise<{ running: Thenable<unknown>; run: (typeof started)[number] }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    const before = started.length;
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(before + 1));
    return { running, run: started[before] };
}

/** The run ends as a tool ends it: its record in the run log (with `error` or none), then its process. */
async function endRun(
    { running, run }: { running: Thenable<unknown>; run: (typeof started)[number] },
    error: { message: string } | null,
    code: number | null,
    signal: string | null
): Promise<void> {
    fs.rmSync(path.join(run.outDir, 'run.wf-viewer.live.json'), { force: true });
    const runDir = path.join(run.outDir, run.runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({ runId: run.runId, error }));
    const startedAt = new Date(Date.now() - 50).toISOString();
    fs.appendFileSync(path.join(run.outDir, 'run-log.jsonl'), JSON.stringify({
        runId: run.runId, workflowName: 'top', sourcePath: run.file, outDir: runDir,
        startedAt, finishedAt: new Date().toISOString(), error
    }) + '\n');
    run.child.emit('close', code, signal);
    await running;
}

/** The run history of the run's file, as the diagram's Runs list shows it. */
async function history(run: (typeof started)[number]): Promise<string[]> {
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'historyTest', operationPrefix: 'history' };
    const runs = await storage.discoverWorkflowRunHistory(run.file, 'top');
    return runs.map((entry: { label: string }) => entry.label.split(' · ').slice(0, 2).join(' · '));
}

async function press(): Promise<void> {
    skew += 1000;
    await vscode.commands.executeCommand(STOP_CMD);
}

const STOPPED = { message: 'Interrupted: the run was asked to stop' };

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    says.runId = true;
    skew = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = () => Promise.resolve(undefined);
    }
});
afterEach(() => {
    vi.restoreAllMocks();
    for (const [kind, original] of Object.entries(originals)) {
        (vscode.window as any)[kind] = original;
    }
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('the run history of a run stopped by stages', () => {
    it('says Stopped for a run the window\'s close stopped', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        driver.dispose();
        await endRun(run, STOPPED, null, 'SIGINT');

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('says Stopped for a run the window\'s close stopped before the run said its id', async () => {
        says.runId = false;
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        driver.dispose();
        await endRun(run, STOPPED, null, 'SIGINT');

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('says Stopped for a run a press of Stop stopped', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        await press();
        await endRun(run, STOPPED, null, 'SIGINT');

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('says Failed for a run that failed by itself after a press, and Done for one that finished', async () => {
        makeDriver({ runStop: TWICE });
        const failed = await startRun();
        await press();
        await endRun(failed, { message: 'ValueError: its own' }, 1, null);
        const finished = await startRun();
        await press();
        await endRun(finished, null, 0, null);

        expect(await history(failed.run)).toEqual(['Failed · run-1']);
        expect(await history(finished.run)).toEqual(['Done · run-2']);
    });

    it('says Failed for a run that failed with no stop, and keeps each run apart', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const failed = await startRun();
        await endRun(failed, { message: 'ValueError: its own' }, 1, null);
        const closed = await startRun();
        driver.dispose();
        await endRun(closed, STOPPED, null, 'SIGINT');

        expect(await history(failed.run)).toEqual(['Failed · run-1']);
        expect(await history(closed.run)).toEqual(['Stopped · run-2']);
    });

    it('records nothing for a product that gives no stages: its run is told as before', async () => {
        const driver = makeDriver();
        const run = await startRun();
        driver.dispose();
        await endRun(run, STOPPED, 1, null);

        expect(await history(run.run)).toEqual(['Failed · run-1']);
        expect(fs.existsSync(path.join(run.run.outDir, 'dialogram-run-stops.jsonl'))).toBe(false);
    });
});
