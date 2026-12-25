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

const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any; outDir: string; runId: string; file: string; startedAt: string }>);
/**
 * Whether the next run says its id in a live overlay while it runs, whether it makes its output folder at its
 * start, and whether its tool writes an id of its own in place of the one it was given.
 */
const says = vi.hoisted(() => ({ runId: true, folderAtStart: true, ignoresId: false }));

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
            // The id the run was given (the last `--run-id`, as a parser takes it), else one of its own.
            let given: string | undefined;
            args.forEach((arg, i) => {
                if (arg === '--run-id') {
                    given = args[i + 1];
                } else if (arg.startsWith('--run-id=')) {
                    given = arg.slice('--run-id='.length);
                }
            });
            const runId = given !== undefined && !says.ignoresId ? given : says.ignoresId ? `tool-${started.length + 1}` : `run-${started.length + 1}`;
            // The tool's start, on the clock the driver reads.
            const startedAt = new Date(Date.now()).toISOString();
            if (says.folderAtStart) {
                fs.mkdirSync(outDir, { recursive: true });
            }
            if (says.runId && says.folderAtStart) {
                fs.writeFileSync(path.join(outDir, 'run.wf-viewer.live.json'), JSON.stringify({
                    version: 1, running: true, runId, workflowName: 'top', sourcePath: file, startedAt
                }));
            }
            started.push({ args, child, outDir, runId, file, startedAt });
            return child;
        }
    };
});
// The id the driver gives its next run: the harness's own, so that each run reads the same named or not.
vi.mock('../src/run-id.js', () => ({ newRunId: () => `run-${started.length + 1}` }));
// The driver's synchronous writes, counted: a press and a run's end write by the asynchronous calls.
vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    const appendFileSync = vi.fn(actual.appendFileSync);
    return { ...actual, default: { ...actual, appendFileSync }, appendFileSync };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { WorkflowSourceModelStorage } from '@dialogram/diagram-server/server/diagram-glsp-module';
import { CliRunDriver, RUN_EXTRA_ARGS, type CliRunDriverConfig } from '../src/cli-run-driver';
import { parseRunStops, type RunStopRecord } from '@dialogram/shared';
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
    const startedAt = run.startedAt;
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
/** A product whose command line names no run id: the driver learns its run's id from the run's live file. */
const UNNAMED: Partial<CliRunDriverConfig> = { cliRunArgs: run => ['run', run.file, '--out-dir', run.outDir] };

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    says.runId = true;
    says.folderAtStart = true;
    says.ignoresId = false;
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

        await vi.waitFor(() => expect(fs.existsSync(path.join(run.run.outDir, 'dialogram-run-stops.jsonl'))).toBe(true));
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

    it('are each file that names the run\'s id, the tool\'s context file included, and no file that names another run or none', async () => {
        makeDriver();
        const run = await startRun();
        await learned();
        const named = (name: string, runId?: string) => {
            const file = path.join(run.run.outDir, name);
            fs.writeFileSync(file, JSON.stringify({ version: 1, ...(runId ? { runId } : {}), sourcePath: run.run.file }));
            return file;
        };
        const ours = [named('run.wf-stream.live.json', 'run-1'), named('run.wf-context.live.json', 'run-1'), named('run.wf-agent-context.live.json', 'run-1')];
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;
        expect(ours.filter(file => fs.existsSync(file))).toEqual([]);

        const second = await startRun();
        await learned();
        const theirs = [
            named.call(null, 'run.wf-stream.live.json', 'other'),
            named.call(null, 'run.wf-context.live.json')
        ];
        second.run.child.emit('close', null, 'SIGKILL');
        await second.running;
        // (written in the first run's folder: a folder each test run's file has its own)
        expect(theirs.filter(file => fs.existsSync(file))).toEqual(theirs);
    });

    it('are none of a run whose id the driver never learned, a stale file of an earlier run of the same file included', async () => {
        says.runId = false;
        makeDriver(UNNAMED);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-'));
        tempDirs.push(dir);
        const file = path.join(dir, 'top.py');
        fs.writeFileSync(file, '# top\n');
        fs.mkdirSync(path.join(dir, 'wf-out'));
        const stale = path.join(dir, 'wf-out', 'run.wf-viewer.live.json');
        fs.writeFileSync(stale, JSON.stringify({
            version: 1, running: true, runId: 'P', workflowName: 'top', sourcePath: file, startedAt: new Date(Date.now() - 3_600_000).toISOString()
        }));
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started.length).toBe(1));
        started[0].child.emit('close', null, 'SIGKILL');
        await running;

        expect(fs.existsSync(stale)).toBe(true);
    });
});

describe('the run of the driver, for a product that names no id, told from another run of the same file', () => {
    it('is the run whose live file the driver read first, its id kept when a later run of the file writes there (a terminal\'s, another window\'s)', async () => {
        makeDriver({ runStop: TWICE, ...UNNAMED });
        const a = await startRun();
        await learned();
        // B, a run of the same file started 2 s after A, in the same folder: its live files replace A's.
        skew += 2000;
        const liveOfB = path.join(a.run.outDir, 'run.wf-viewer.live.json');
        const streamOfB = path.join(a.run.outDir, 'run.wf-stream.live.json');
        fs.writeFileSync(liveOfB, JSON.stringify({ version: 1, running: true, runId: 'B', workflowName: 'top', sourcePath: a.run.file, startedAt: new Date(Date.now()).toISOString() }));
        fs.writeFileSync(streamOfB, JSON.stringify({ version: 1, runId: 'B', sourcePath: a.run.file, port: 1 }));
        await press();
        await vi.waitFor(() => expect(records(a.run)).toHaveLength(1));
        expect(records(a.run)[0].runId).toBe('run-1');

        // A ends, stopped: its entry; B goes on, then fails by itself.
        const runDir = path.join(a.run.outDir, a.run.runId);
        fs.mkdirSync(runDir, { recursive: true });
        fs.appendFileSync(path.join(a.run.outDir, 'run-log.jsonl'), JSON.stringify({
            runId: a.run.runId, workflowName: 'top', sourcePath: a.run.file, outDir: runDir,
            startedAt: new Date(Date.now() - 3000).toISOString(), finishedAt: new Date().toISOString(), error: STOPPED
        }) + '\n');
        a.run.child.emit('close', null, 'SIGINT');
        await a.running;
        expect([fs.existsSync(liveOfB), fs.existsSync(streamOfB)]).toEqual([true, true]);
        fs.appendFileSync(path.join(a.run.outDir, 'run-log.jsonl'), JSON.stringify({
            runId: 'B', workflowName: 'top', sourcePath: a.run.file, outDir: path.join(a.run.outDir, 'B'),
            startedAt: new Date(Date.now() - 1000).toISOString(), finishedAt: new Date(Date.now() + 5000).toISOString(), error: { message: 'ValueError: its own' }
        }) + '\n');
        fs.rmSync(liveOfB);
        expect(await history(a.run)).toEqual(['Failed · B', 'Stopped · run-1']);
    });

    it('is not a run that started before the driver started this one: a stale live file of a killed run names no id of it', async () => {
        says.runId = false;
        makeDriver({ runStop: TWICE, ...UNNAMED });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-'));
        tempDirs.push(dir);
        const file = path.join(dir, 'top.py');
        fs.writeFileSync(file, '# top\n');
        fs.mkdirSync(path.join(dir, 'wf-out'));
        fs.writeFileSync(path.join(dir, 'wf-out', 'run.wf-viewer.live.json'), JSON.stringify({
            version: 1, running: true, runId: 'P', workflowName: 'top', sourcePath: file, startedAt: new Date(Date.now() - 3_600_000).toISOString()
        }));
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started.length).toBe(1));
        const run = started[0];
        await press();
        await vi.waitFor(() => expect(records(run)).toHaveLength(1));
        expect(records(run)[0].runId).toBeUndefined();

        await endRun({ running, run }, STOPPED, null, 'SIGINT');
        expect(await history(run)).toEqual(['Stopped · run-1']);
    });

    it('is recorded by its id once it is learned after the first press, at a later press or at the run\'s end', async () => {
        says.runId = false;
        makeDriver({ runStop: TWICE, ...UNNAMED });
        const pressedAgain = await startRun();
        await press();
        writeLive(pressedAgain.run);
        await press();
        await press();
        pressedAgain.run.child.emit('close', null, 'SIGKILL');
        await pressedAgain.running;
        expect(await history(pressedAgain.run)).toEqual(['Stopped · run-1']);

        const atTheEnd = await startRun();
        await press();
        writeLive(atTheEnd.run);
        // Ended by the signal the press sent, with no entry of its own.
        atTheEnd.run.child.emit('close', null, 'SIGINT');
        await atTheEnd.running;
        expect(await history(atTheEnd.run)).toEqual(['Stopped · run-2']);
    });
});

describe('the file of a run, as the driver and the history tell it', () => {
    /** A run of `top.py` in a folder opened through a symlink: the tool writes the real path. */
    async function runThroughALink(): Promise<{ running: Thenable<unknown>; run: (typeof started)[number]; linked: string; real: string }> {
        const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-real-'));
        tempDirs.push(realDir);
        const link = `${realDir}-link`;
        fs.symlinkSync(realDir, link);
        tempDirs.push(link);
        const linked = path.join(link, 'top.py');
        fs.writeFileSync(linked, '# top\n');
        const before = started.length;
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${linked}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started.length).toBe(before + 1));
        const run = started[before];
        const real = path.join(realDir, 'top.py');
        writeLive({ ...run, file: real });
        return { running, run, linked, real };
    }

    it('is the same through a symlinked folder: the run\'s id recorded, its live file taken away after a kill, the run Stopped', async () => {
        says.runId = false;
        makeDriver({ runStop: TWICE, ...UNNAMED });
        const { running, run, linked } = await runThroughALink();
        await press();
        await vi.waitFor(() => expect(records(run)).toHaveLength(1));
        expect(records(run)[0].runId).toBe('run-1');
        await press();
        await press();
        run.child.emit('close', null, 'SIGKILL');
        await running;

        expect(fs.existsSync(path.join(run.outDir, 'run.wf-viewer.live.json'))).toBe(false);
        expect(await history({ ...run, file: linked })).toEqual(['Stopped · run-1']);
    });

    it('is the same through a symlinked folder for a run the tool recorded with its real path', async () => {
        says.runId = false;
        makeDriver({ runStop: TWICE, ...UNNAMED });
        const { running, run, linked, real } = await runThroughALink();
        await press();
        await endRun({ running, run: { ...run, file: real } }, STOPPED, null, 'SIGINT');

        expect(await history({ ...run, file: linked })).toEqual(['Stopped · run-1']);
    });
    it('is the same through a symlinked folder for the run whose folder a failure names, where the product names no id', async () => {
        says.runId = false;
        const driver = makeDriver(UNNAMED);
        const { running, run, linked, real } = await runThroughALink();
        await endRun({ running, run: { ...run, file: real } }, { message: 'ValueError: its own' }, 1, null);

        expect((driver as any).failedRuns.get(linked)?.runDir).toBe(path.join(run.outDir, 'run-1'));
    });
});

describe('the records file', () => {
    it('takes a record after a record cut short on a line of its own', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        const file = path.join(run.run.outDir, 'dialogram-run-stops.jsonl');
        fs.writeFileSync(file, '{"sourcePath":"/elsewhere/top.py","startedAtMs":17');
        await press();
        await endRun(run, STOPPED, null, 'SIGINT');

        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('is made small again past its bound, one record a run for the runs recorded last, each run read the same', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        const file = path.join(run.run.outDir, 'dialogram-run-stops.jsonl');
        const old = (i: number, more: object) => JSON.stringify({ sourcePath: run.run.file, startedAtMs: i, stoppedAtMs: i + 1, runId: `old-${i}`, stopped: true, ...more });
        const lines: string[] = [];
        for (let i = 0; lines.join('\n').length < 600 * 1024; i++) {
            lines.push(old(i, {}), old(i, { stopped: false }));
        }
        fs.writeFileSync(file, lines.join('\n') + '\n');
        await press();
        await endRun(run, STOPPED, null, 'SIGINT');

        const kept = records(run.run);
        expect(fs.statSync(file).size).toBeLessThan(512 * 1024);
        expect(kept.length).toBeLessThanOrEqual(1000);
        expect(kept.at(-1)).toMatchObject({ runId: 'run-1', stopped: true });
        expect(kept.filter(record => record.runId?.startsWith('old-')).every(record => record.stopped === false)).toBe(true);
        expect(await history(run.run)).toEqual(['Stopped · run-1']);
    });

    it('is written by the asynchronous calls at a press and at the run\'s end, and by the synchronous ones at the window\'s close only', async () => {
        const append = fs.appendFileSync as unknown as ReturnType<typeof vi.fn>;
        const toRecords = () => append.mock.calls.filter(call => String(call[0]).endsWith('dialogram-run-stops.jsonl')).length;
        append.mockClear();
        makeDriver({ runStop: TWICE });
        const pressed = await startRun();
        await press();
        await endRun(pressed, { message: 'ValueError: its own' }, 1, null);
        expect(await history(pressed.run)).toEqual(['Failed · run-1']);
        expect(toRecords()).toBe(0);

        const driver = makeDriver({ runStop: TWICE });
        const closed = await startRun();
        driver.dispose();
        expect(toRecords()).toBe(1);
        await endRun(closed, STOPPED, null, 'SIGINT');
    });
});

describe('a run listed by its record alone', () => {
    it('is listed under the workflow its live file named when the driver named none, and under no other', async () => {
        makeDriver();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-'));
        tempDirs.push(dir);
        const file = path.join(dir, 'top.py');
        fs.writeFileSync(file, '# top\n');
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        await vi.waitFor(() => expect(started.length).toBe(1));
        await press();
        started[0].child.emit('close', null, 'SIGTERM');
        await running;

        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.storageOptions = { settingsNamespace: 'historyTest', operationPrefix: 'history' };
        const listed = async (workflow: string) => (await storage.discoverWorkflowRunHistory(file, workflow)).map((entry: { runId: string }) => entry.runId);
        expect(await listed('top')).toEqual(['run-1']);
        expect(await listed('other')).toEqual([]);
    });

    it('is not listed where no record named its workflow: its file may hold several', async () => {
        makeDriver();
        const run = await startRun();
        const file = path.join(run.run.outDir, 'dialogram-run-stops.jsonl');
        fs.writeFileSync(file, JSON.stringify({ sourcePath: run.run.file, startedAtMs: 1, stoppedAtMs: 2, runId: 'nameless', stopped: true }) + '\n');
        run.run.child.emit('close', 0, null);
        await run.running;

        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.storageOptions = { settingsNamespace: 'historyTest', operationPrefix: 'history' };
        for (const workflow of ['top', 'other']) {
            expect((await storage.discoverWorkflowRunHistory(run.run.file, workflow)).map((entry: { runId: string }) => entry.runId)).toEqual([]);
        }
    });
});

describe('the run the driver names, its id given to its command line', () => {
    it('is its own from the start: a run of the same file started just after it, and seen first, is never taken for it', async () => {
        says.runId = false;
        makeDriver({ runStop: TWICE });
        const a = await startRun();
        expect(a.run.args.slice(a.run.args.indexOf('--run-id'), a.run.args.indexOf('--run-id') + 2)).toEqual(['--run-id', 'run-1']);
        // B, a terminal's run of the same file in the same folder, started after A and writing its live files before A does.
        skew += 10;
        const liveFile = path.join(a.run.outDir, 'run.wf-viewer.live.json');
        const streamOfB = path.join(a.run.outDir, 'run.wf-stream.live.json');
        fs.writeFileSync(liveFile, JSON.stringify({ version: 1, running: true, runId: 'B', workflowName: 'top', sourcePath: a.run.file, startedAt: new Date(Date.now()).toISOString() }));
        fs.writeFileSync(streamOfB, JSON.stringify({ version: 1, runId: 'B', sourcePath: a.run.file, port: 1 }));
        await learned();
        await press();
        await vi.waitFor(() => expect(records(a.run)).toHaveLength(1));
        // No file has carried A's id yet: the record names none, and never B's.
        expect(records(a.run)[0].runId).toBeUndefined();

        // A writes its live file now, over B's; then it is killed, with no entry of its own.
        writeLive(a.run);
        await press();
        await press();
        a.run.child.emit('close', null, 'SIGKILL');
        await a.running;
        expect(records(a.run).map(record => record.runId)).not.toContain('B');
        expect(records(a.run).at(-1)?.runId).toBe('run-1');
        expect([fs.existsSync(liveFile), fs.existsSync(streamOfB)]).toEqual([false, true]);

        // B fails by itself: Failed, and A Stopped.
        fs.appendFileSync(path.join(a.run.outDir, 'run-log.jsonl'), JSON.stringify({
            runId: 'B', workflowName: 'top', sourcePath: a.run.file, outDir: path.join(a.run.outDir, 'B'),
            startedAt: new Date(Date.now() - 1000).toISOString(), finishedAt: new Date(Date.now() + 5000).toISOString(), error: { message: 'ValueError: its own' }
        }) + '\n');
        expect(await history(a.run)).toEqual(['Failed · B', 'Stopped · run-1']);
    });

    it('is the run whose folder its failure names, not a run of the same file that ended after it', async () => {
        const driver = makeDriver();
        const a = await startRun();
        skew += 10;
        fs.appendFileSync(path.join(a.run.outDir, 'run-log.jsonl'), JSON.stringify({
            runId: 'B', workflowName: 'top', sourcePath: a.run.file, outDir: path.join(a.run.outDir, 'B'),
            startedAt: new Date(Date.now()).toISOString(), finishedAt: new Date(Date.now() + 5000).toISOString(), error: null
        }) + '\n');
        await endRun(a, { message: 'ValueError: its own' }, 1, null);

        expect((driver as any).failedRuns.get(a.run.file)?.runDir).toBe(path.join(a.run.outDir, 'run-1'));
    });
});

describe('the id a person gives one run of their own', () => {
    /** Starts a run of a new file with `oneRun` as the arguments for this run only. */
    async function startRunWith(oneRun: string[]): Promise<{ running: Thenable<unknown>; run: (typeof started)[number] }> {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-'));
        tempDirs.push(dir);
        const file = path.join(dir, 'top.py');
        fs.writeFileSync(file, '# top\n');
        const before = started.length;
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: oneRun });
        await vi.waitFor(() => expect(started.length).toBe(before + 1));
        return { running, run: started[before] };
    }

    /** The ids a command line gives by `--run-id`, in order. */
    const idsOn = (args: string[]): string[] => args.flatMap((arg, i) => arg === '--run-id' ? [args[i + 1]] : arg.startsWith('--run-id=') ? [arg.slice(9)] : []);

    const products: Array<[string, Partial<CliRunDriverConfig>]> = [
        ['the runtime\'s own arguments', {}],
        ['a product\'s arguments that give the id after its flag', { cliRunArgs: run => ['run', run.file, '--out-dir', run.outDir, '--run-id', run.runId] }],
        ['a product\'s arguments that give the id after an =', { cliRunArgs: run => ['run', run.file, '--out-dir', run.outDir, `--run-id=${run.runId}`] }]
    ];
    for (const [product, more] of products) {
        for (const oneRun of [['--run-id', 'mine'], ['--run-id=mine']]) {
            it(`is the run's, alone on the line, with ${product} and ${oneRun.join(' ')}: a stopped run Stopped, its live file taken away`, async () => {
                makeDriver({ runStop: { signals: ['SIGINT'] }, ...more });
                const run = await startRunWith(oneRun);
                expect(idsOn(run.run.args)).toEqual(['mine']);
                await press();
                await vi.waitFor(() => expect(records(run.run)).toHaveLength(1));
                expect(records(run.run)[0].runId).toBe('mine');
                await press();
                run.run.child.emit('close', null, 'SIGKILL');
                await run.running;

                expect(fs.existsSync(path.join(run.run.outDir, 'run.wf-viewer.live.json'))).toBe(false);
                expect(await history(run.run)).toEqual(['Stopped · mine']);
            });
        }
    }
});

describe('a run whose tool writes an id of its own in place of the one it was given', () => {
    it('is recorded by the id its tool wrote, once the run has ended: Stopped, and no run under the id given', async () => {
        says.ignoresId = true;
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        await press();
        await endRun(run, STOPPED, null, 'SIGINT');

        expect(await history(run.run)).toEqual(['Stopped · tool-1']);
    });

    it('has its live file taken away when it is killed, and is listed by its record under the id its tool wrote', async () => {
        says.ignoresId = true;
        makeDriver({ runStop: { signals: ['SIGINT'] } });
        const run = await startRun();
        await press();
        await press();
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;

        expect(fs.existsSync(path.join(run.run.outDir, 'run.wf-viewer.live.json'))).toBe(false);
        expect(await history(run.run)).toEqual(['Stopped · tool-1']);
    });

    it('is not listed under the id given where no file of the run ever carried it', async () => {
        says.runId = false;
        makeDriver({ runStop: { signals: ['SIGINT'] } });
        const run = await startRun();
        await press();
        await press();
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;

        expect(records(run.run).length).toBeGreaterThan(0);
        expect(records(run.run).every(record => record.runId === undefined)).toBe(true);
        expect(await history(run.run)).toEqual([]);
    });
});

describe('a run stopped once, then killed by something other than the driver, with no entry of its own', () => {
    it('is listed by its records as Failed: it ran, under its id and workflow, and did not end by the stop', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        await press();
        await vi.waitFor(() => expect(records(run.run)).toHaveLength(1));
        run.run.child.emit('close', null, 'SIGKILL');
        await run.running;

        expect(records(run.run).map(record => [record.runId, record.stopped])).toEqual([['run-1', true], ['run-1', false]]);
        expect(await history(run.run)).toEqual(['Failed · run-1']);
    });
});

describe('a run in the folder a product names (runOutputBase)', () => {
    /** `<root>/src/top.py`, whose runs go to `<root>/wf-out` by the product's base. */
    function baseProject(): { root: string; file: string } {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stop-history-base-')));
        tempDirs.push(root);
        fs.mkdirSync(path.join(root, 'src'));
        const file = path.join(root, 'src', 'top.py');
        fs.writeFileSync(file, '# top\n');
        return { root, file };
    }

    async function startRunOf(file: string): Promise<{ running: Thenable<unknown>; run: (typeof started)[number] }> {
        const before = started.length;
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started.length).toBe(before + 1));
        return { running, run: started[before] };
    }

    /** The history as the server of a product that names `root` reads it, from both folders. */
    async function historyUnder(root: string, file: string): Promise<string[]> {
        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.storageOptions = { settingsNamespace: 'historyTest', operationPrefix: 'history', runOutputBase: () => root };
        const runs = await storage.discoverWorkflowRunHistory(file, 'top');
        return runs.map((entry: { label: string }) => entry.label.split(' · ').slice(0, 2).join(' · '));
    }

    it('records a press and takes the live files away in the folder the run writes to, nothing in the file\'s own', async () => {
        const { root, file } = baseProject();
        makeDriver({ runStop: { signals: ['SIGINT'] }, runOutputBase: () => root });
        const { running, run } = await startRunOf(file);
        expect(run.outDir).toBe(path.join(root, 'wf-out'));
        await press();
        await vi.waitFor(() => expect(records(run)).toHaveLength(1));
        expect(records(run)[0].runId).toBe('run-1');
        await press();
        run.child.emit('close', null, 'SIGKILL');
        await running;

        expect(fs.existsSync(path.join(run.outDir, 'run.wf-viewer.live.json'))).toBe(false);
        expect(fs.existsSync(path.join(root, 'src', 'wf-out'))).toBe(false);
        expect(await historyUnder(root, file)).toEqual(['Stopped · run-1']);
    });

    it('records the window\'s close in the folder the run writes to', async () => {
        const { root, file } = baseProject();
        const driver = makeDriver({ runStop: TWICE, runOutputBase: () => root });
        const run = await startRunOf(file);
        driver.dispose();

        expect(run.run.outDir).toBe(path.join(root, 'wf-out'));
        expect(records(run.run).map(record => record.runId)).toEqual(['run-1']);
        expect(fs.existsSync(path.join(root, 'src', 'wf-out'))).toBe(false);
        await endRun(run, STOPPED, null, 'SIGINT');
        expect(await historyUnder(root, file)).toEqual(['Stopped · run-1']);
    });

    it('reads each run by the records of its own folder when the runs of both folders are listed', async () => {
        const { root, file } = baseProject();
        const former = path.join(root, 'src', 'wf-out');
        const current = path.join(root, 'wf-out');
        fs.mkdirSync(former);
        fs.mkdirSync(current);
        const at = (seconds: number) => Date.parse('2026-12-01T10:00:00Z') + seconds * 1000;
        const entry = (runId: string, from: number, to: number, error: { message: string } | null) => JSON.stringify({
            runId, workflowName: 'top', sourcePath: file, outDir: runId,
            startedAt: new Date(at(from)).toISOString(), finishedAt: new Date(at(to)).toISOString(), error
        }) + '\n';
        const record = (runId: string, from: number, to: number) => JSON.stringify({
            sourcePath: file, startedAtMs: at(from), stoppedAtMs: at(to), runId, workflowName: 'top', stopped: true
        }) + '\n';
        // Before the product named its base: a run stopped by the platform, and one killed that left no entry.
        fs.writeFileSync(path.join(former, 'run-log.jsonl'), entry('old-stopped', 0, 1, STOPPED));
        fs.writeFileSync(path.join(former, 'dialogram-run-stops.jsonl'), record('old-stopped', 0, 1) + record('old-killed', 3, 5));
        // After: a run that failed by itself, and one stopped by the platform.
        fs.writeFileSync(path.join(current, 'run-log.jsonl'), entry('new-failed', 8, 10, { message: 'ValueError: its own' }) + entry('new-stopped', 11, 12, STOPPED));
        fs.writeFileSync(path.join(current, 'dialogram-run-stops.jsonl'), record('new-stopped', 11, 12));

        expect(await historyUnder(root, file)).toEqual(['Stopped · new-stopped', 'Failed · new-failed', 'Stopped · old-killed', 'Stopped · old-stopped']);
    });
});

/** The records of the stops of the run's folder. */
function records(run: (typeof started)[number]): RunStopRecord[] {
    try {
        return parseRunStops(fs.readFileSync(path.join(run.outDir, 'dialogram-run-stops.jsonl'), 'utf-8'));
    } catch {
        return [];
    }
}

/** The run says its id in its live overlay, as a tool does once it has started. */
function writeLive(run: { outDir: string; runId: string; file: string; startedAt: string }): void {
    fs.mkdirSync(run.outDir, { recursive: true });
    fs.writeFileSync(path.join(run.outDir, 'run.wf-viewer.live.json'), JSON.stringify({
        version: 1, running: true, runId: run.runId, workflowName: 'top', sourcePath: run.file, startedAt: run.startedAt
    }));
}

/** The driver's look for its run's id at the run's start has had time to end (it looks every 250 ms after). */
async function learned(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 300));
}
