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
/** Whether the next run says its id in a live overlay while it runs, and whether it makes its output folder at its start. */
const says = vi.hoisted(() => ({ runId: true, folderAtStart: true }));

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
            const file = args.find(arg => arg.endsWith('.py'))!;
            // A product's own arguments may name no output folder: its runs go to the default one.
            const outDir = args.includes('--out-dir') ? args[args.indexOf('--out-dir') + 1] : path.join(path.dirname(file), 'wf-out');
            const runId = `run-${started.length + 1}`;
            if (says.folderAtStart) {
                fs.mkdirSync(outDir, { recursive: true });
            }
            if (says.runId && says.folderAtStart) {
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
        startedAt, finishedAt: new Date(Date.now()).toISOString(), error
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
    says.folderAtStart = true;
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

    it('records nothing at the window\'s close for a product that gives no stages, whose run the close leaves to go on', async () => {
        const driver = makeDriver();
        const run = await startRun();
        driver.dispose();
        await endRun(run, STOPPED, 1, null);

        expect(await history(run.run)).toEqual(['Failed · run-1']);
        expect(fs.existsSync(path.join(run.run.outDir, 'dialogram-run-stops.jsonl'))).toBe(false);
    });
});

describe('the run history of a run stopped with no stages', () => {
    it('says Stopped for a run that Stop ended (SIGTERM)', async () => {
        makeDriver();
        const run = await startRun();
        await press();
        await endRun(run, { message: 'Terminated' }, null, 'SIGTERM');

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('says Done for a run that finished before Stop reached it, and Failed for one that failed with no press', async () => {
        makeDriver();
        const finished = await startRun();
        await press();
        await endRun(finished, null, 0, null);
        const failed = await startRun();
        await endRun(failed, { message: 'ValueError: its own' }, 1, null);

        expect(await history(finished.run)).toEqual(['Done · run-1']);
        expect(await history(failed.run)).toEqual(['Failed · run-2']);
    });
});

describe('a stopped run of which the tool wrote no entry', () => {
    it('is listed as Stopped by the record, for a tool that a stop with no stages ends without a word', async () => {
        makeDriver();
        const run = await startRun();
        await press();
        run.run.child.emit('close', null, 'SIGTERM');
        await run.running;

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('is listed among the runs of the log by when it was stopped, and only in its workflow\'s history', async () => {
        makeDriver();
        const first = await startRun();
        await endRun(first, null, 0, null);
        // The next runs are of the same file, in the same folder.
        const file = first.run.file;
        const again = async () => {
            const before = started.length;
            const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
            await vi.waitFor(() => expect(started.length).toBe(before + 1));
            return { running, run: started[before] };
        };
        const killed = await again();
        await press();
        killed.run.child.emit('close', null, 'SIGTERM');
        await killed.running;
        skew += 1000;
        const last = await again();
        await endRun(last, { message: 'ValueError: its own' }, 1, null);

        expect(await history(first.run)).toEqual(['Failed · run-3', 'Stopped · run-2', 'Done · run-1']);
        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.storageOptions = { settingsNamespace: 'historyTest', operationPrefix: 'history' };
        expect((await storage.discoverWorkflowRunHistory(file, 'other')).map((entry: { runId: string }) => entry.runId)).toEqual([]);
    });
});

describe('the record of a stop that comes before the run has made its output folder', () => {
    it('is written, in the folder the run was told to write to, and the entry says Stopped once the run writes it', async () => {
        says.folderAtStart = false;
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        expect(fs.existsSync(run.run.outDir)).toBe(false);
        driver.dispose();

        expect(fs.existsSync(path.join(run.run.outDir, 'dialogram-run-stops.jsonl'))).toBe(true);
        await endRun(run, STOPPED, null, 'SIGINT');
        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('is written for a press too, and for a product whose own arguments name the folder', async () => {
        says.folderAtStart = false;
        makeDriver({ runStop: TWICE, cliRunArgs: run => ['go', run.file, `--records=${run.outDir}`] });
        const run = await startRun();
        await press();

        expect(fs.existsSync(path.join(run.run.outDir, 'dialogram-run-stops.jsonl'))).toBe(true);
        await endRun(run, STOPPED, null, 'SIGINT');
        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('makes no folder for a product whose run is not told the folder: that run writes no history there', async () => {
        says.folderAtStart = false;
        const driver = makeDriver({ runStop: TWICE, cliRunArgs: run => ['go', run.file] });
        const run = await startRun();
        driver.dispose();

        expect(fs.existsSync(run.run.outDir)).toBe(false);
        run.run.child.emit('close', null, 'SIGINT');
        await run.running;
    });
});

describe('the live files of a run that ended without taking them away', () => {
    it('are taken away by the driver once the run has ended, so that the history lists no run as Live that is over', async () => {
        makeDriver({ runStop: { signals: ['SIGINT'] } });
        const run = await startRun();
        expect(await history(run.run)).toEqual(['Live · run-1']);
        await press();
        await press();
        // Killed: the tool wrote nothing more, and its live file says it still runs.
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;

        expect(fs.existsSync(path.join(run.run.outDir, 'run.wf-viewer.live.json'))).toBe(false);
        // Not Live: Stopped, by the platform's record, though the tool wrote no entry.
        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('take away a live file that says no start, by when it was written', async () => {
        makeDriver();
        const run = await startRun();
        const stream = path.join(run.run.outDir, 'run.wf-stream.live.json');
        fs.writeFileSync(stream, JSON.stringify({ version: 1, runId: run.run.runId, sourcePath: run.run.file, port: 1 }));
        const old = path.join(run.run.outDir, 'run.wf-agent-context.live.json');
        fs.writeFileSync(old, JSON.stringify({ version: 1, runId: 'older', sourcePath: run.run.file }));
        const anHourAgo = new Date(Date.now() - 3_600_000);
        fs.utimesSync(old, anHourAgo, anHourAgo);
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;

        expect(fs.existsSync(stream)).toBe(false);
        expect(fs.existsSync(old)).toBe(true);
    });

    it('are left where they are another run\'s: one of another file, or one that started before this run', async () => {
        makeDriver();
        const run = await startRun();
        const live = path.join(run.run.outDir, 'run.wf-viewer.live.json');
        const other = (more: object) => JSON.stringify({
            version: 1, running: true, runId: 'other', workflowName: 'top', sourcePath: run.run.file, startedAt: new Date().toISOString(), ...more
        });
        fs.writeFileSync(live, other({ sourcePath: path.join(path.dirname(run.run.file), 'other.py') }));
        run.run.child.emit('close', 0, null);
        await run.running;
        expect(fs.existsSync(live)).toBe(true);

        const second = await startRun();
        const secondLive = path.join(second.run.outDir, 'run.wf-viewer.live.json');
        fs.writeFileSync(secondLive, other({ sourcePath: second.run.file, startedAt: new Date(Date.now() - 3_600_000).toISOString() }));
        second.run.child.emit('close', 0, null);
        await second.running;
        expect(fs.existsSync(secondLive)).toBe(true);
    });
});
