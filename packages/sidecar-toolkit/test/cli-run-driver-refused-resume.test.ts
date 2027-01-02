/**
 * A run the person starts takes the view, and a resume the runtime refuses is
 * told as one.
 *
 * The run a person chose in the run history stayed on the diagram when they
 * started another (Run, Resume on a notice, the stepper's resume): the host
 * and the diagram released the choice when the run's own event stream said
 * it had started, and a run whose stream was never read (one that ends
 * before it is found) said nothing. The driver now says, at the end of a
 * process whose stream never said its start, that it made a run
 * (`run.made`), and the platform releases the choice there. A process that
 * made no run (a resume the runtime refused, a program that could not be
 * run) releases nothing: every editor keeps the run it showed. A process that
 * could not be started is told as that, with the system's reason. Its start
 * (the child's `spawn`, else its first output, else its close) is what the
 * chat's resume waits for.
 *
 * A resume the runtime refuses ends its process by itself with an error and
 * makes no run. It was told as a failed run (`Run failed: exit code 1`) with
 * an offer to fix it. Now it says that the run could not be resumed, with the
 * runtime's last line of its error output, offers only the output, and every
 * reader of its end (the chat's wait, the chat's resume tool, the platform's
 * end) says the refusal and nothing of a fix or a resume. A resume made no
 * run where the run log has no line of it and the run root no new folder; a
 * runtime writes its line at the run's end, so a resume killed outright, or
 * one that ran and failed before its line, is a failed run, resumed from the
 * folder it made. Where the platform can know no run (no run log, no run
 * root) a failed resume is told as any failed run. A first run that fails
 * before it starts is told as before.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

/** What the runtime writes to its error output when it refuses a resume, and each run's arguments. */
const runtime = vi.hoisted(() => ({
    refusal: 'Error: the workflow\'s graph is not the run\'s\n' as string,
    firstRunFails: 'with-a-run' as 'with-a-run' | 'without-a-run' | 'missing-program' | 'killed' | 'killed-with-a-folder',
    /** How a resume's process goes: refused by the runtime; killed outright with no run folder or after it made
     *  one; ended with an error after it made its folder but before its line; its program missing; refused by
     *  a child that says nothing of its start. */
    resume: 'refuse' as 'refuse' | 'killed' | 'killed-with-a-folder' | 'failed-with-a-folder' | 'missing-program' | 'refuse-no-spawn-event' | 'refuse-making-the-root'
        | 'failed-beside-another',
    /** Holds a resume's end until the test releases it. */
    gate: false,
    release: undefined as undefined | (() => void),
    started: [] as string[][],
    /** Another run makes a folder in the same run root while a first run is killed. */
    otherRun: false
}));

vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { args: string[] }) => {
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        const args = invocation.args;
        runtime.started.push(args);
        const outDir = args[args.indexOf('--out-dir') + 1];
        const missing = args.includes('--resume-from') ? runtime.resume === 'missing-program' : runtime.firstRunFails === 'missing-program';
        if (missing) {
            // As Node says a program it cannot run: an error, then a close with no start.
            const fail = (): void => {
                child.emit('error', Object.assign(new Error('spawn fake-cli ENOENT'), { code: 'ENOENT' }));
                child.emit('close', -2, null);
            };
            if (runtime.gate) {
                runtime.release = fail;
            } else {
                process.nextTick(fail);
            }
            return child;
        }
        const noSpawnEvent = args.includes('--resume-from') && runtime.resume === 'refuse-no-spawn-event';
        if (!noSpawnEvent) {
            process.nextTick(() => child.emit('spawn'));
        }
        if (args.includes('--resume-from')) {
            if (noSpawnEvent && runtime.refusal !== '') {
                // Its refusal said at once; its end when released.
                process.nextTick(() => child.stderr.emit('data', Buffer.from(runtime.refusal)));
            }
            const end = (): void => {
                const mode = runtime.resume;
                if (mode === 'refuse-making-the-root') {
                    // The run root made, empty, before the refusal.
                    fs.mkdirSync(outDir, { recursive: true });
                }
                if (mode === 'failed-beside-another') {
                    // A resume given no id ran and made its folder, and another run made one in the same root.
                    fs.mkdirSync(path.join(outDir, 'resumed-run'), { recursive: true });
                    fs.mkdirSync(path.join(outDir, 'run-of-another-file'), { recursive: true });
                }
                if (mode === 'killed-with-a-folder' || mode === 'failed-with-a-folder') {
                    // A run that ran: its folder, and no line in the run log yet.
                    fs.mkdirSync(path.join(outDir, args[args.indexOf('--run-id') + 1]), { recursive: true });
                }
                if (mode !== 'refuse-no-spawn-event') {
                    child.stderr.emit('data', Buffer.from(mode === 'refuse' || mode === 'refuse-making-the-root' ? runtime.refusal : 'fire #3 of b: started\n'));
                }
                if (mode === 'killed' || mode === 'killed-with-a-folder') {
                    child.emit('close', null, 'SIGKILL');
                } else {
                    child.emit('close', 1, null);
                }
            };
            if (runtime.gate) {
                runtime.release = end;
            } else {
                setTimeout(end, 0);
            }
            return child;
        }
        if (runtime.firstRunFails === 'with-a-run') {
            const runDir = path.join(outDir, 'r1');
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.writeFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : 'r1',
                workflowName: 'top', sourcePath: args[args.indexOf('run') + 1], startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({
                error: { message: 'ValueError: no', entityInstanceName: 'a', entityInstancePath: ['a'] }
            }));
            fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                version: 1, steps: [1, 2].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
            }));
        }
        if (runtime.firstRunFails === 'killed-with-a-folder') {
            fs.mkdirSync(path.join(outDir, args[args.indexOf('--run-id') + 1]), { recursive: true });
            if (runtime.otherRun) {
                // Another run, of another file, writing into the same run root meanwhile, written later.
                const other = path.join(outDir, 'run-of-another-file');
                fs.mkdirSync(other, { recursive: true });
                const later = new Date(Date.now() + 5000);
                fs.utimesSync(other, later, later);
            }
        }
        setTimeout(() => {
            child.stderr.emit('data', Buffer.from('Error: the input file does not exist\n'));
            if (runtime.firstRunFails === 'killed' || runtime.firstRunFails === 'killed-with-a-folder') {
                child.emit('close', null, 'SIGTERM');
            } else {
                child.emit('close', 1, null);
            }
        }, 0);
        return child;
    },
    requestWorkflowStop: () => true
}));
/** What the run's event stream says as soon as it is read; nothing by default (a stream never found). */
const stream = vi.hoisted(() => ({ says: [] as unknown[] }));
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class {
        constructor(private readonly o: { onEvent: (event: unknown) => void }) {}
        start(): void { for (const event of stream.says) this.o.onEvent(event); }
        stop(): void {}
    }
}));

import { CliRunDriver, runFromChatCommandId, resumeFailedRunCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';
import { PRODUCT_LINE_MAX } from '../src/resume-at-step';
import { RUN_STOPS_FILE, indexRunStops, parseRunStops } from '@dialogram/shared';

const RUN_CMD = 'test.refusedResume.runWorkflow';

let told: Array<{ message: string; items: string[] }>;
let emitted: Array<{ uri: string; events: unknown[] }>;
let ended: Array<{ outcome: string; headline?: string; runDir?: string; resumeRefused?: boolean }>;
/** The order of what the driver did: each event it sent, each refresh it asked for, the run's end. */
let sequence: string[];
/** The fix tasks the chat was asked to start. */
let tasks: Array<{ prompt: string }>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(extra: Record<string, unknown> = {}): void {
    const config = {
        ...extra,
        settingsNamespace: 'refusedResumeTest', customEditorViewType: 'refusedResume.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: 'test.refusedResume.stop',
        agentToolConfigCommands: { set: 'test.refusedResume.set', get: 'test.refusedResume.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        cliResumeArgs: (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)]
    } as unknown as CliRunDriverConfig;
    const driver = new CliRunDriver(config, {
        overlay: { emitEvents: (uri: string, events: unknown[]) => {
            emitted.push({ uri, events });
            sequence.push(...events.map(event => String((event as { type?: unknown }).type)));
        } },
        requestRefresh: () => void sequence.push('refresh'),
        output: { show: () => {}, append: () => {}, appendLine: () => {} },
        startChatTask: async (task: { prompt: string }) => {
            tasks.push(task);
            return true;
        },
        runEnded: (end: { outcome: string; headline?: string; runDir?: string }) => {
            ended.push(end);
            sequence.push('ended');
        }
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refused-resume-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

/** A first run that fails and leaves its run; then its resume at step 1, which goes as `mode` says. */
async function aRefusedResumeOf(mode: typeof runtime.resume): Promise<{ file: string; runDir: string; result: any }> {
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
    const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
    told.length = 0;
    emitted.length = 0;
    runtime.resume = mode;
    const result = await vscode.commands.executeCommand(RUN_CMD, {
        sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1
    });
    return { file, runDir, result };
}

/** A first run that fails and leaves its run; then its resume at step 1, which the runtime refuses. */
async function aRefusedResume(): Promise<{ file: string; runDir: string; result: any }> {
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
    const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
    expect(fs.existsSync(runDir), 'the first run left its folder').toBe(true);
    told.length = 0;
    const result = await vscode.commands.executeCommand(RUN_CMD, {
        sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1
    });
    return { file, runDir, result };
}

beforeEach(() => {
    resetRegisteredCommands();
    told = [];
    emitted = [];
    ended = [];
    sequence = [];
    stream.says = [];
    tasks = [];
    runtime.started.length = 0;
    runtime.refusal = 'Error: the workflow\'s graph is not the run\'s\n';
    runtime.firstRunFails = 'with-a-run';
    runtime.resume = 'refuse';
    runtime.gate = false;
    runtime.release = undefined;
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string, ...items: string[]) => {
            told.push({ message, items: items.filter(item => typeof item === 'string') });
            return undefined;
        };
    }
    makeDriver();
});
afterEach(() => {
    for (const [kind, original] of Object.entries(originals)) {
        (vscode.window as any)[kind] = original;
    }
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const typesEmitted = (): Array<string | undefined> => emitted.flatMap(batch => batch.events.map(event => (event as { type?: string }).type));

/** The events that release the run an editor chose (`run-start-release.ts`). */
const RELEASES = ['run.started', 'run.made'];
const releases = (): Array<string | undefined> => typesEmitted().filter(type => RELEASES.includes(type as string));

/** A first run that fails and leaves its run, for the chat's resume tool. */
async function aFailedRun(): Promise<string> {
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
    return file;
}

/** The chat's resume tool on the first run's failure, the person saying Resume: it answers once the resume's process has started. */
async function resumedByTheTool(file: string): Promise<string> {
    (vscode.window as any).showInformationMessage = async () => 'Resume';
    return await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file }) as string;
}
const RESUMING = /^The run is resuming/;

describe('a run the person starts takes the view once there is a run', () => {
    it('whose stream never said its start: its driver says the run was made, before anything of its end', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(releases()).toEqual(['run.made']);
        expect(emitted.find(batch => batch.events.some(event => (event as { type?: string }).type === 'run.made'))!.uri)
            .toBe(vscode.Uri.file(file).toString());
        expect(sequence.indexOf('run.made')).toBeLessThan(sequence.indexOf('ended'));
        expect(sequence.indexOf('run.made')).toBeLessThan(sequence.lastIndexOf('refresh'));
    });

    it('whose stream said its start: released there, and not again at its end', async () => {
        stream.says = [{ type: 'run.started', runId: 'r1', seq: 1 }];
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(releases()).toEqual(['run.started']);
    });

    it('a resume killed outright after it made its folder is a run: it takes the view', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        emitted.length = 0;
        runtime.resume = 'killed-with-a-folder';
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: path.join(path.dirname(file), 'wf-out', 'r1'), atStep: 1 });
        expect(releases()).toEqual(['run.made']);
    });

    it('a resume the runtime refused made no run: nothing is released, every editor keeps its run', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        emitted.length = 0;
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: path.join(path.dirname(file), 'wf-out', 'r1'), atStep: 1 });
        expect(ended.at(-1)).toMatchObject({ resumeRefused: true });
        expect(releases()).toEqual([]);
        // What it does send, which the host's rows hold to release no editor's run.
        expect(emitted.map(batch => batch.events)).toEqual([[{ type: 'run.stream.closing', reason: 'the run ended without closing its stream' }]]);
    });

    it('a resume killed outright before it made its folder made no run: nothing is released', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        emitted.length = 0;
        runtime.resume = 'killed';
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: path.join(path.dirname(file), 'wf-out', 'r1'), atStep: 1 });
        expect(releases()).toEqual([]);
    });

    it('whose folder was there before its start is known by its run log\'s line', async () => {
        const file = topFile();
        // The runtime writes into a folder of that name again: no new folder, a new line.
        fs.mkdirSync(path.join(path.dirname(file), 'wf-out', 'r1'), { recursive: true });
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(releases()).toEqual(['run.made']);
    });

    it('where the platform can know no run (no run log, no run root), a process that started takes the view at its end', async () => {
        runtime.firstRunFails = 'without-a-run';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(fs.existsSync(path.join(path.dirname(file), 'wf-out'))).toBe(false);
        expect(releases()).toEqual(['run.made']);
    });
});

describe('the start of a run\'s process', () => {
    it('is the child\'s start, before it says anything or ends: the chat\'s resume answers then', async () => {
        const file = await aFailedRun();
        runtime.gate = true;
        const said = await resumedByTheTool(file);
        expect(said).toMatch(RESUMING);
        expect(runtime.release).toBeTypeOf('function');
        runtime.release!();
        await vi.waitFor(() => expect(told.map(t => t.message).join()).toMatch(/could not be resumed/));
    });

    it('of a child that says nothing of its start is its first output', async () => {
        const file = await aFailedRun();
        runtime.resume = 'refuse-no-spawn-event';
        runtime.gate = true;
        const said = await resumedByTheTool(file);
        expect(said).toMatch(RESUMING);
        runtime.release!();
        await vi.waitFor(() => expect(told.map(t => t.message).join()).toMatch(/could not be resumed/));
    });

    it('of a child that says nothing of its start, nor anything else, is its close', async () => {
        const file = await aFailedRun();
        runtime.resume = 'refuse-no-spawn-event';
        runtime.refusal = '';
        expect(await resumedByTheTool(file)).toMatch(RESUMING);
        await vi.waitFor(() => expect(told.map(t => t.message).join()).toMatch(/could not be resumed/));
    });

    it('of a silent child that is refused is told as a refusal', async () => {
        runtime.resume = 'refuse-no-spawn-event';
        runtime.refusal = '';
        const { runDir } = await aRefusedResume();
        expect(told[0].message).toBe(`The run in ${runDir} could not be resumed: its process ended with exit code 1 and said nothing.`);
    });

    it('never comes for a process that could not be started, which is told with the system\'s reason and releases nothing', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        emitted.length = 0;
        told.length = 0;
        runtime.resume = 'missing-program';
        const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
        expect(releases()).toEqual([]);
        // What it does send, which the host's rows hold to release no editor's run.
        expect(emitted.map(batch => batch.events)).toEqual([[{ type: 'run.stream.closing', reason: 'the run ended without closing its stream' }]]);
        const message = `The run in ${runDir} could not be resumed: its program could not be run (spawn fake-cli ENOENT).`;
        expect(told).toEqual([{ message, items: ['Show Output'] }]);
        expect(result).toEqual({ error: message, told: true });
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: message });
        expect(ended.at(-1)).not.toHaveProperty('resumeRefused');
    });

    it('never comes for a first run whose program is missing, told as a run that could not be started and releasing nothing', async () => {
        runtime.firstRunFails = 'missing-program';
        const file = topFile();
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(releases()).toEqual([]);
        const message = 'The run of top could not be started: its program could not be run (spawn fake-cli ENOENT).';
        expect(told).toEqual([{ message, items: ['Show Output'] }]);
        expect(result).toEqual({ error: message, told: true });
    });

    it('a chat waiting on a run whose program is missing is told it did not start, with no fix', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
        runtime.resume = 'missing-program';
        runtime.gate = true;
        const resuming = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
        await vi.waitFor(() => expect(runtime.release).toBeTypeOf('function'));
        const waiting = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as Promise<string>;
        await new Promise(resolve => setTimeout(resolve, 20));
        runtime.release!();
        await resuming;
        expect(await waiting).toBe(`The run of top did not start: The run in ${runDir} could not be resumed: its program could not be run (spawn fake-cli ENOENT). `
            + 'Its output is in the chat\'s Run tab.');
    });

    it('a chat run whose program is missing is told it did not start, with no fix', async () => {
        runtime.firstRunFails = 'missing-program';
        const file = topFile();
        const said = await vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as string;
        expect(said).toBe('The run did not start: The run of top could not be started: its program could not be run (spawn fake-cli ENOENT).');
    });
});

describe('a resume the runtime refuses', () => {
    it('is told as a resume that could not be made, with the runtime\'s last line, and offers only the output', async () => {
        const { runDir, result } = await aRefusedResume();
        const message = `The run in ${runDir} could not be resumed: Error: the workflow's graph is not the run's`;
        expect(told).toEqual([{ message, items: ['Show Output'] }]);
        expect(result).toEqual({ error: message, told: true });
        // The platform's end of the run: failed, a refused resume, with that text, and no run folder.
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: message, resumeRefused: true });
        expect(ended.at(-1)).not.toHaveProperty('runDir');
    });

    it('says its last line of error output, made one line and cut as a product\'s line is', async () => {
        runtime.refusal = `Traceback (most recent call last):\n  File "x"\nError: \u001b[31mrefused\u001b[0m\there ${'x'.repeat(PRODUCT_LINE_MAX)}\n\n`;
        const { runDir } = await aRefusedResume();
        const said = told[0].message.slice(`The run in ${runDir} could not be resumed: `.length);
        expect(said.startsWith('Error: refused here xxx')).toBe(true);
        expect(said.endsWith('…')).toBe(true);
        expect(Array.from(said)).toHaveLength(PRODUCT_LINE_MAX + 1);
    });

    it('says the exit code where the runtime said nothing', async () => {
        runtime.refusal = '\n';
        const { runDir } = await aRefusedResume();
        expect(told[0].message).toBe(`The run in ${runDir} could not be resumed: its process ended with exit code 1 and said nothing.`);
    });

    it('promises no resume and offers no fix', async () => {
        await aRefusedResume();
        expect(told[0].items).not.toContain('Fix with AI');
        expect(told[0].items).not.toContain('Resume');
    });

    it('is told to the chat waiting on it as a refusal, with where its output is and nothing of a fix or a resume', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
        runtime.gate = true;
        const resuming = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
        await vi.waitFor(() => expect(runtime.release).toBeTypeOf('function'));
        const waiting = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as Promise<string>;
        await new Promise(resolve => setTimeout(resolve, 20));
        runtime.release!();
        await resuming;
        const said = await waiting;
        expect(said).toBe(`The run of top was not resumed: The run in ${runDir} could not be resumed: Error: the workflow's graph is not the run's. `
            + 'The runtime made no run; its output is in the chat\'s Run tab. Ask the user to run the workflow again from its start.');
        expect(said).not.toMatch(/resume_failed_run|fix/i);
    });

    it('says a refusal that ends its own sentence with one full stop', async () => {
        runtime.refusal = 'Error: the workflow changed since the run.\n';
        const { file, runDir } = await aRefusedResume();
        const said = await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file }) as string;
        expect(said).toBe(`The run in ${runDir} could not be resumed: Error: the workflow changed since the run. `
            + 'The runtime made no run; its output is in the chat\'s Run tab. Ask the user to run the workflow again from its start.');
    });

    it('is not resumed again by the chat\'s resume tool, which says the refusal', async () => {
        const { file, runDir } = await aRefusedResume();
        told.length = 0;
        const said = await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file }) as string;
        expect(said).toBe(`The run in ${runDir} could not be resumed: Error: the workflow's graph is not the run's. `
            + 'The runtime made no run; its output is in the chat\'s Run tab. Ask the user to run the workflow again from its start.');
        // The person is not asked, and nothing is started.
        expect(told).toEqual([]);
        expect(runtime.started.filter(args => args.includes('--resume-from'))).toHaveLength(1);
    });

    it('is refused where the run root holds runs but no run log', async () => {
        const { file } = await aRefusedResume();
        fs.rmSync(path.join(path.dirname(file), 'wf-out', 'run-log.jsonl'));
        told.length = 0;
        const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
        expect(told[0].message).toBe(`The run in ${runDir} could not be resumed: Error: the workflow's graph is not the run's`);
    });
});

describe('a resume refused whose runtime made the run root first', () => {
    it('is refused: the root holds no run', async () => {
        runtime.firstRunFails = 'without-a-run';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const elsewhere = path.join(path.dirname(file), 'elsewhere', 'r1');
        fs.mkdirSync(elsewhere, { recursive: true });
        fs.writeFileSync(path.join(elsewhere, 'run.wf-queues.json'), JSON.stringify({
            version: 1, steps: [1, 2].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
        }));
        runtime.resume = 'refuse-making-the-root';
        told.length = 0;
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: elsewhere, atStep: 1 });
        expect(fs.existsSync(path.join(path.dirname(file), 'wf-out'))).toBe(true);
        expect(told[0].message).toBe(`The run in ${elsewhere} could not be resumed: Error: the workflow's graph is not the run's`);
    });
});

describe('a run ended by a signal', () => {
    it('is told by the signal, in the notice, the platform\'s end and the run\'s answer', async () => {
        runtime.firstRunFails = 'killed';
        const file = topFile();
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(told[0]).toEqual({ message: 'Run failed: ended by the signal SIGTERM', items: ['Fix with AI', 'Show Output'] });
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: 'Run failed: ended by the signal SIGTERM' });
        expect(result).toEqual({ error: 'Run failed: ended by the signal SIGTERM', told: true });
    });

    it('and the fix the person asks for is told the signal', async () => {
        runtime.firstRunFails = 'killed';
        (vscode.window as any).showErrorMessage = async () => 'Fix with AI';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        await vi.waitFor(() => expect(tasks).toHaveLength(1));
        expect(tasks[0].prompt).toContain('- Error: the run was ended by the signal SIGTERM');
    });

    it('after it made its folder, with no line in the run log, takes the view, and its run is that folder, listed as failed', async () => {
        runtime.firstRunFails = 'killed-with-a-folder';
        const file = topFile();
        // An older run of the log: the killed run is drawn, not that one.
        const root = path.join(path.dirname(file), 'wf-out');
        fs.mkdirSync(path.join(root, 'r0'), { recursive: true });
        fs.writeFileSync(path.join(root, 'run-log.jsonl'), `${JSON.stringify({
            runId: 'r0', workflowName: 'top', sourcePath: file, startedAt: '2020-01-01T00:00:00.000Z', finishedAt: '2020-01-01T00:00:01.000Z'
        })}\n`);
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const made = runtime.started.at(-1)!;
        const runId = made[made.indexOf('--run-id') + 1];
        expect(releases()).toEqual(['run.made']);
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: 'Run failed: ended by the signal SIGTERM', runDir: path.join(root, runId) });
        // The history lists it by the platform's record, the latest, as failed: the run the refresh draws.
        const index = indexRunStops(parseRunStops(fs.readFileSync(path.join(root, RUN_STOPS_FILE), 'utf-8')));
        expect(index.listedByRecord).toEqual([expect.objectContaining({ runId, workflowName: 'top', stopped: false, sourcePath: file })]);
    });

    it('while another run writes into the same run root, is its own folder, the one of its id, and the other is recorded nowhere', async () => {
        runtime.firstRunFails = 'killed-with-a-folder';
        runtime.otherRun = true;
        try {
            const file = topFile();
            await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
            const made = runtime.started.at(-1)!;
            const runId = made[made.indexOf('--run-id') + 1];
            const root = path.join(path.dirname(file), 'wf-out');
            expect(ended.at(-1)).toMatchObject({ outcome: 'failed', runDir: path.join(root, runId) });
            const index = indexRunStops(parseRunStops(fs.readFileSync(path.join(root, RUN_STOPS_FILE), 'utf-8')));
            expect(index.listedByRecord.map(record => record.runId)).toEqual([runId]);
        } finally {
            runtime.otherRun = false;
        }
    });

    it('with its line in the run log, or with no folder made, has nothing recorded by the platform', async () => {
        runtime.firstRunFails = 'with-a-run';
        const logged = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${logged}`, workflowName: 'top', inputs: {} });
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', runDir: path.join(path.dirname(logged), 'wf-out', 'r1') });
        expect(fs.existsSync(path.join(path.dirname(logged), 'wf-out', RUN_STOPS_FILE))).toBe(false);
        runtime.firstRunFails = 'killed';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(fs.existsSync(path.join(path.dirname(file), 'wf-out', RUN_STOPS_FILE))).toBe(false);
    });

    it('given no run id, beside another run\'s new folder, is no folder: not drawn, not recorded, not said refused, and takes the view', async () => {
        resetRegisteredCommands();
        // A product whose own command line gives the run no id.
        makeDriver({ cliRunArgs: (run: { file: string; outDir: string }) => ['run', run.file, '--out-dir', run.outDir] });
        const { runDir } = await aRefusedResumeOf('failed-beside-another');
        const root = path.dirname(runDir);
        expect(runtime.started.at(-1)).not.toContain('--run-id');
        expect(told.map(entry => entry.message).join('\n')).not.toMatch(/could not be resumed/);
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed' });
        expect((ended.at(-1) as { runDir?: string }).runDir).toBeUndefined();
        expect(fs.existsSync(path.join(root, RUN_STOPS_FILE))).toBe(false);
        expect(releases().at(-1)).toBe('run.made');
    });

    it('of no workflow name, has nothing recorded: a record the history cannot list is not written', async () => {
        runtime.firstRunFails = 'killed-with-a-folder';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, inputs: {} });
        const made = runtime.started.at(-1)!;
        expect(made).not.toContain('--workflow');
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed' });
        expect(fs.existsSync(path.join(path.dirname(file), 'wf-out', RUN_STOPS_FILE))).toBe(false);
    });

    it('a run that exited with a code is told by its code, as before', async () => {
        runtime.firstRunFails = 'without-a-run';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(told[0].message).toBe('Run failed: exit code 1');
    });
});

describe('a resume that ran and failed', () => {
    it('killed outright with a progress line last and no run folder is a failed run, not a refusal', async () => {
        runtime.resume = 'killed';
        const { result } = await aRefusedResume();
        expect(told[0].message).not.toMatch(/could not be resumed/);
        // Told by what ended it: the signal, not an exit code it never had.
        expect(told[0].message).toBe('Run failed: ended by the signal SIGKILL');
        expect(told[0].items).toEqual(['Fix with AI', 'Show Output']);
        expect(result).toEqual({ error: 'Run failed: ended by the signal SIGKILL', told: true });
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: 'Run failed: ended by the signal SIGKILL' });
        expect(ended.at(-1)).not.toHaveProperty('resumeRefused');
    });

    it('killed outright, as the chat waiting on it is told', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const runDir = path.join(path.dirname(file), 'wf-out', 'r1');
        runtime.resume = 'killed';
        runtime.gate = true;
        const resuming = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
        await vi.waitFor(() => expect(runtime.release).toBeTypeOf('function'));
        const waiting = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as Promise<string>;
        await new Promise(resolve => setTimeout(resolve, 20));
        runtime.release!();
        await resuming;
        expect(await waiting).toMatch(/^The run of top failed: Run failed: ended by the signal SIGKILL /);
    });

    it('killed outright after it made its folder is a failed run resumed from that folder', async () => {
        runtime.resume = 'killed-with-a-folder';
        const { file } = await aRefusedResume();
        const made = runtime.started.at(-1)!;
        const folder = path.join(path.dirname(file), 'wf-out', made[made.indexOf('--run-id') + 1]);
        expect(told[0].message).not.toMatch(/could not be resumed/);
        expect(told[0].items).toContain('Fix with AI');
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', runDir: folder });
    });

    it('ended by itself with an error after it made its folder, before its line, is a failed run resumed from that folder', async () => {
        runtime.resume = 'failed-with-a-folder';
        const { file } = await aRefusedResume();
        const made = runtime.started.at(-1)!;
        const folder = path.join(path.dirname(file), 'wf-out', made[made.indexOf('--run-id') + 1]);
        expect(told[0].message).not.toMatch(/could not be resumed/);
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', runDir: folder });
        // The chat's resume tool offers to resume that folder's run.
        told.length = 0;
        await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file });
        expect(told.at(-1)?.message ?? '').not.toMatch(/could not be resumed/);
    });

    it('where the platform can know no run (no run log, no run root) is told as any failed run', async () => {
        runtime.firstRunFails = 'without-a-run';
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        expect(fs.existsSync(path.join(path.dirname(file), 'wf-out'))).toBe(false);
        // A run its product made where the platform does not look.
        const elsewhere = path.join(path.dirname(file), 'elsewhere', 'r1');
        fs.mkdirSync(elsewhere, { recursive: true });
        fs.writeFileSync(path.join(elsewhere, 'run.wf-queues.json'), JSON.stringify({
            version: 1, steps: [1, 2].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
        }));
        told.length = 0;
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: elsewhere, atStep: 1 });
        expect(told[0].message).not.toMatch(/could not be resumed/);
        expect(told[0].items).toContain('Fix with AI');
    });
});

describe('a first run that fails', () => {
    it('is told as before, with or without a run', async () => {
        for (const how of ['with-a-run', 'without-a-run'] as const) {
            runtime.firstRunFails = how;
            told.length = 0;
            const file = topFile();
            await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
            expect(told[0].items, how).toEqual(['Fix with AI', 'Show Output']);
            expect(told[0].message, how).not.toMatch(/could not be resumed/);
        }
    });
});
