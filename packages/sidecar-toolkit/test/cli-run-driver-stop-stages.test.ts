/**
 * A run stopped by stages (`CliRunDriverConfig.runStop`): each press of Stop
 * sends the next signal to the run's process group, the diagram's Stop and a
 * notification say what the next press does, a press after the last signal
 * kills the group, and the run so stopped is reported stopped, offered to be
 * resumed where it can be, never offered to be fixed. Closing the window
 * sends the first signal. A product that says nothing is stopped as before.
 *
 * The stop is the real one (`process-control.ts`); only the spawn is a fake,
 * and `process.kill` records the signals instead of sending them.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

/** Every run started: its arguments and its child, which ends when a test says. */
const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any; runDir?: string }>);

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 4200 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            const args = invocation.args;
            if (args.includes('--resume-from')) {
                // A resumed run runs to its end.
                setTimeout(() => child.emit('close', 0, null), 0);
                started.push({ args, child });
                return child;
            }
            // A run that goes on until it is stopped, with the records a CLI
            // that stops by stages writes on its way out: a log line, a record
            // that says it was stopped, and a queue trace of three steps.
            const outDir = args[args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, `r${started.length + 1}`);
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: path.basename(runDir), workflowName: 'top', sourcePath: args[args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({ error: { message: 'KeyboardInterrupt: the run was stopped' } }));
            fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                version: 1,
                steps: [1, 2, 3].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
            }));
            started.push({ args, child, runDir });
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, runFromChatCommandId, type CliRunDriverConfig, type RunEndNotice } from '../src/cli-run-driver';
import type { WorkflowStopStages } from '../src/process-control';

const RUN_CMD = 'test.stages.runWorkflow';
const STOP_CMD = 'test.stages.stop';
const TWICE: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'] };
const RESUME_ARGS = (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)];

let signals: Array<[number, string | number | undefined]>;
let emitted: unknown[];
let ends: RunEndNotice[];
let lines: string[];
/** Each notification: its message and its buttons. */
let told: Array<{ kind: string; message: string; items: string[] }>;
/** The button pressed on a notification, by the start of its message. */
let answers: Record<string, string>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'stagesTest', customEditorViewType: 'stages.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.stages.set', get: 'test.stages.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        ...more
    };
    const driver = new CliRunDriver(config, {
        overlay: { publish: () => {}, emitEvents: (_uri: string, events: unknown[]) => void emitted.push(...events) },
        requestRefresh: () => {},
        output: {
            show: () => {},
            append: (text: string) => void lines.push(...text.split('\n').filter(Boolean)),
            appendLine: (line: string) => void lines.push(line)
        },
        runEnded: (end: RunEndNotice) => void ends.push(end)
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-stages-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

/** Starts a run of a new file, and waits for its process. */
async function startRun(): Promise<{ file: string; running: Thenable<unknown>; child: any; runDir?: string }> {
    const file = topFile();
    const before = started.length;
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(before + 1));
    return { file, running, ...started[before] };
}

const stopEvents = () => emitted.filter(event => (event as { type?: string }).type === 'dialogram.run.stop');
const errors = () => told.filter(t => t.kind === 'error');

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    signals = [];
    emitted = [];
    ends = [];
    lines = [];
    told = [];
    answers = {};
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        signals.push([pid, signal]);
        return true;
    }) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string, ...items: string[]) => {
            told.push({ kind: kind.replace(/^show|Message$/g, '').toLowerCase(), message, items });
            const key = Object.keys(answers).find(start => message.startsWith(start));
            return key ? answers[key] : undefined;
        };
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

describe('a run stopped by stages', () => {
    it('is sent the first signal on the first press, and the diagram and a notification offer the next', async () => {
        makeDriver({ runStop: TWICE, cliResumeArgs: RESUME_ARGS });
        const run = await startRun();

        const result = await vscode.commands.executeCommand(STOP_CMD);

        expect(result).toEqual({ ok: true, message: 'The run is stopping (SIGINT sent).' });
        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        expect(run.child.kill).not.toHaveBeenCalled();
        expect(stopEvents()).toEqual([{ type: 'dialogram.run.stop', state: 'stopping', next: 'Stop at once' }]);
        expect(told).toEqual([{ kind: 'information', message: 'The run is stopping (SIGINT sent).', items: ['Stop at once'] }]);
        expect(lines).toContain("[wf-lang] Stop requested (1 of 2). Sending SIGINT to the run's process group...");

        run.child.emit('close', null, 'SIGINT');
        await run.running;
    });

    it('is sent the second signal on the second press, and killed only on a third', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();

        await vscode.commands.executeCommand(STOP_CMD);
        await vscode.commands.executeCommand(STOP_CMD);
        expect(signals).toEqual([[-run.child.pid, 'SIGINT'], [-run.child.pid, 'SIGINT']]);
        expect(stopEvents().at(-1)).toEqual({ type: 'dialogram.run.stop', state: 'stopping', next: 'Kill the run' });
        expect(told.at(-1)).toEqual({ kind: 'information', message: 'The run is stopping (SIGINT sent).', items: ['Kill the run'] });

        const killed = await vscode.commands.executeCommand(STOP_CMD);
        expect(killed).toEqual({ ok: true, message: 'The run is being killed (SIGKILL).' });
        expect(signals.at(-1)).toEqual([-run.child.pid, 'SIGKILL']);

        run.child.emit('close', null, 'SIGKILL');
        await run.running;
        expect(ends).toMatchObject([{ outcome: 'stopped' }]);
    });

    it('takes the button of the stopping notification as the next press', async () => {
        makeDriver({ runStop: { signals: ['SIGINT', 'SIGINT'], offers: ['Halt now', 'Pull the plug'] } });
        answers['The run is stopping'] = 'Halt now';
        const run = await startRun();

        await vscode.commands.executeCommand(STOP_CMD);
        await vi.waitFor(() => expect(signals).toHaveLength(2));

        expect(signals).toEqual([[-run.child.pid, 'SIGINT'], [-run.child.pid, 'SIGINT']]);
        expect(stopEvents().map(event => (event as { next?: string }).next)).toEqual(['Halt now', 'Pull the plug']);
        // The second notification's button is not this press's: it kills nothing.
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(signals).toHaveLength(2);

        run.child.emit('close', null, 'SIGINT');
        await run.running;
    });

    it('ends stopped, with its records, offered to be resumed and never to be fixed', async () => {
        makeDriver({ runStop: TWICE, cliResumeArgs: RESUME_ARGS });
        const run = await startRun();
        await vscode.commands.executeCommand(STOP_CMD);

        run.child.emit('close', null, 'SIGINT');
        const result = await run.running;

        expect(result).toEqual({ ok: false, canceled: true });
        expect(ends).toEqual([{
            sourceUri: vscode.Uri.file(run.file).toString(),
            scope: 'top',
            outcome: 'stopped',
            runDir: run.runDir
        }]);
        expect(stopEvents().at(-1)).toEqual({ type: 'dialogram.run.stop', state: 'ended' });
        expect(errors()).toEqual([]);
        expect(told.at(-1)).toEqual({
            kind: 'information',
            message: 'The run of top was stopped. It can be resumed from where it stopped.',
            items: ['Resume', 'Show Output']
        });
        expect(lines).toContain('[wf-lang] Process exited (code=null, signal=SIGINT)');
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${run.runDir}; it can be resumed from where it stopped.`);
    });

    it('resumes from where it stopped when the person asks', async () => {
        makeDriver({ runStop: TWICE, cliResumeArgs: RESUME_ARGS });
        answers['The run of top was stopped.'] = 'Resume';
        const run = await startRun();
        await vscode.commands.executeCommand(STOP_CMD);
        run.child.emit('close', null, 'SIGINT');
        await run.running;

        await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.'));
        expect(started).toHaveLength(2);
        expect(started[1].args).toEqual(expect.arrayContaining(['--resume-from', run.runDir, '--at-step', '3']));
    });

    it('is said stopped, with nothing to resume, where the product cannot resume a run', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        await vscode.commands.executeCommand(STOP_CMD);
        run.child.emit('close', null, 'SIGINT');
        await run.running;

        expect(errors()).toEqual([]);
        expect(told.at(-1)).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
        expect(ends).toEqual([expect.objectContaining({ outcome: 'stopped', runDir: run.runDir })]);
    });

    it('is told to the chat that waits on it as stopped and resumable', async () => {
        makeDriver({ runStop: TWICE, cliResumeArgs: RESUME_ARGS });
        const file = topFile();
        const said = vscode.commands.executeCommand<string>(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 5 });
        await vi.waitFor(() => expect(started).toHaveLength(1));
        await vscode.commands.executeCommand(STOP_CMD);
        started[0].child.emit('close', null, 'SIGINT');

        expect(await said).toBe(`The run of top was stopped. Its records are in ${started[0].runDir}; the user can resume it from where it stopped.`);
    });

    it('is sent the first signal when the window closes, if no press sent it, and is not waited for', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();

        driver.dispose();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        run.child.emit('close', null, 'SIGINT');
        await run.running;
    });

    it('is sent nothing more when the window closes after a press', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        await vscode.commands.executeCommand(STOP_CMD);

        driver.dispose();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        run.child.emit('close', null, 'SIGINT');
        await run.running;
    });

    it('is stopped as every other run on Windows', async () => {
        makeDriver({ runStop: TWICE });
        const run = await startRun();
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        try {
            const result = await vscode.commands.executeCommand(STOP_CMD);
            expect(result).toEqual({ ok: true, message: 'Stop requested for workflow run.' });
        } finally {
            Object.defineProperty(process, 'platform', platform);
        }

        expect(signals).toEqual([]);
        expect(run.child.kill).toHaveBeenCalledWith('SIGTERM');
        expect(stopEvents()).toEqual([]);
        run.child.emit('close', 1, null);
        await run.running;
        expect(told.at(-1)?.message).toBe('Workflow run canceled.');
    });
});

describe('a run of a product that says nothing of its stop', () => {
    it('is sent SIGTERM, with no word to the diagram, and is canceled as before', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS });
        const run = await startRun();

        const result = await vscode.commands.executeCommand(STOP_CMD);

        expect(result).toEqual({ ok: true, message: 'Stop requested for workflow run.' });
        expect(signals).toEqual([[-run.child.pid, 'SIGTERM']]);
        expect(lines).toContain('[wf-lang] Stop requested. Sending SIGTERM...');
        run.child.emit('close', null, 'SIGTERM');
        await run.running;

        expect(stopEvents()).toEqual([]);
        expect(ends).toEqual([{ sourceUri: vscode.Uri.file(run.file).toString(), scope: 'top', outcome: 'stopped' }]);
        expect(told.map(t => t.message)).toEqual(['Stop requested for workflow run.', 'Workflow run canceled.']);
    });

    it('is left as it is when the window closes', async () => {
        const driver = makeDriver();
        const run = await startRun();

        driver.dispose();

        expect(signals).toEqual([]);
        run.child.emit('close', 0, null);
        await run.running;
    });
});
