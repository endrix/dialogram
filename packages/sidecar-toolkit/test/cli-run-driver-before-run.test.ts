/**
 * The product's answer before a run (`beforeRun`): asked once before the
 * run's process starts, at every door (the run command, the chat's run tool,
 * a resume), with the file, the workflow and the run's arguments. Go starts
 * the run, with the product's arguments for it before the person's own; stop
 * starts nothing and says nothing of a failed run; a throw, or an answer
 * that is none, is said and the run goes as asked. A second press while the
 * product answers starts no second run.
 *
 * Only the spawn is a fake, as in `cli-run-driver-one-run-args.test.ts`.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands, resetWorkspace } from './vscode-mock';

/** Every run started: its arguments and its run folder. */
const started = vi.hoisted(() => [] as Array<{ args: string[]; runDir?: string; child: any }>);
/** How the next fresh runs end, first first: a code and whether their record says an error. Default: 0, no error. */
const exits = vi.hoisted(() => [] as Array<{ code: number | null; signal?: string; error?: boolean; held?: boolean }>);

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 5200 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            const args = invocation.args;
            const end: { code: number | null; signal?: string; error?: boolean; held?: boolean } = args.includes('--resume-from') ? { code: 0 } : (exits.shift() ?? { code: 0 });
            const outIndex = args.indexOf('--out-dir');
            let runDir: string | undefined;
            if (outIndex >= 0 && !args.includes('--resume-from')) {
                const outDir = args[outIndex + 1];
                runDir = path.join(outDir, `r${started.length + 1}`);
                fs.mkdirSync(runDir, { recursive: true });
                const now = new Date().toISOString();
                fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                    runId: args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : path.basename(runDir), workflowName: 'top', sourcePath: args[args.indexOf('run') + 1],
                    startedAt: now, finishedAt: now, outDir: runDir
                }) + '\n');
                fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({
                    error: end.error ? { message: 'ValueError: no model', entityInstanceName: 'x', entityInstancePath: ['x'] } : null
                }));
                fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                    version: 1,
                    steps: [1, 2].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
                }));
            }
            started.push({ args, runDir, child });
            if (!end.held) {
                setTimeout(() => child.emit('close', end.code, end.signal ?? null), 0);
            }
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import {
    CliRunDriver,
    resumeFailedRunCommandId,
    runFromChatCommandId,
    RUN_EXTRA_ARGS,
    type CliRunDriverConfig,
    type RunWorkflowArgs
} from '../src/cli-run-driver';
import { runWorkflowTool } from '../src/sidecar-diagram-profile';
import { RUN_EXTRA_ARGS as EXPORTED_KEY } from '../src/index';

const RUN_CMD = 'test.beforeRun.runWorkflow';
const STOP_CMD = 'test.beforeRun.stop';
const ONE = ['--one-run-flag', 'its value'];
const RESUME_ARGS = (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)];

let lines: string[];
let told: Array<{ kind: string; message: string; items: string[] }>;
let answers: Record<string, string>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'beforeRunTest', customEditorViewType: 'beforeRun.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.beforeRun.set', get: 'test.beforeRun.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        ...more
    };
    const driver = new CliRunDriver(config, {
        overlay: { publish: () => {}, emitEvents: () => {} },
        requestRefresh: () => {},
        output: {
            show: () => {},
            append: (text: string) => void lines.push(...text.split('\n').filter(Boolean)),
            appendLine: (line: string) => void lines.push(line)
        }
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'before-run-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

/** Runs the run command with `args` and waits for its end. */
async function run(args: RunWorkflowArgs | Record<string, unknown>): Promise<string[]> {
    const before = started.length;
    await vscode.commands.executeCommand(RUN_CMD, args);
    expect(started.length).toBe(before + 1);
    return started[before].args;
}

/** The output's line of the command as run (the last one). */
const commandLines = () => lines.filter(line => line.startsWith('[wf-lang] fake-cli '));

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    exits.length = 0;
    lines = [];
    told = [];
    answers = {};
    // The driver's own runtime flag: agent tools, on.
    vscode.workspace.getConfiguration = ((_section?: string) => ({
        get: <T>(key: string, defaultValue?: T): T | undefined => (key === 'agentTools' ? (true as T) : defaultValue)
    })) as any;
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
    resetWorkspace();
    for (const [kind, original] of Object.entries(originals)) {
        (vscode.window as any)[kind] = original;
    }
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

import type { BeforeRunAnswer, BeforeRunQuestion } from '../src/cli-run-driver';

/** A product's `beforeRun` that records each question and gives the answers queued, first first (default: go). */
function product(...queued: Array<BeforeRunAnswer | (() => Promise<BeforeRunAnswer>) | Error>) {
    const asked: BeforeRunQuestion[] = [];
    const beforeRun = async (question: BeforeRunQuestion): Promise<BeforeRunAnswer> => {
        asked.push(question);
        const next = queued.shift();
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next();
        return next ?? { go: true };
    };
    return { asked, beforeRun };
}

const loud = () => told.filter(each => each.kind === 'error' || each.kind === 'warning');

describe('the product asked before a run', () => {
    it('is not asked where it gives no beforeRun, and the run is as it always was', async () => {
        makeDriver();
        const args = await run({ sourceUri: `file://${topFile()}`, workflowName: 'top' });
        expect(args.at(-1)).toBe('--agent-tools');
        expect(lines.some(line => line.includes('Given by the product'))).toBe(false);
    });

    it('is asked once, before the process starts, with the file, the workflow and the arguments as they will be given', async () => {
        const p = product(async () => {
            // Asked before the spawn: nothing has started yet.
            expect(started).toHaveLength(0);
            return { go: true };
        });
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        const args = await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });

        expect(p.asked).toHaveLength(1);
        expect(p.asked[0]).toEqual({
            door: 'product', file, workflowName: 'top', args,
            again: { sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE }
        });
        expect(p.asked[0].resumeFrom).toBeUndefined();
    });

    it('go with arguments: added for this run only, before the person\'s own, and said in the output', async () => {
        const p = product({ go: true, args: ['--allow-missing-models'] });
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        const args = await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });

        expect(args.slice(-3)).toEqual(['--allow-missing-models', ...ONE]);
        expect(lines).toContain('[wf-lang] Given by the product for this run: "--allow-missing-models"');
        const next = await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        expect(next).not.toContain('--allow-missing-models');
    });

    it('stop: no process, no run folder, no notification of the platform\'s, and the run command answers with what the product said', async () => {
        const p = product({ go: false, said: 'something it needs is not here.' });
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        const answer = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });

        expect(answer).toEqual({ error: 'something it needs is not here.' });
        expect(started).toHaveLength(0);
        expect(fs.readdirSync(path.dirname(file))).toEqual(['top.py']);
        expect(lines).toContain('[wf-lang] Not started: something it needs is not here.');
        expect(told).toEqual([]);
    });

    it('stop with nothing said: a line of its own, and still nothing loud', async () => {
        makeDriver({ beforeRun: product({ go: false }).beforeRun });
        const answer = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' });
        expect(answer).toEqual({ error: 'the product did not start it.' });
        expect(started).toHaveLength(0);
        expect(loud()).toEqual([]);
    });

    it('stop, at the chat\'s run tool: the tool is told the run did not start, in the product\'s words', async () => {
        makeDriver({ beforeRun: product({ go: false, said: 'something it needs is not here; the user was asked to fetch it.' }).beforeRun });
        const file = topFile();
        const said = await vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 5 });
        expect(said).toBe('The run did not start: something it needs is not here; the user was asked to fetch it.');
        expect(started).toHaveLength(0);
    });

    it('go at the chat\'s run tool after a wait (a download the person chose): the run starts and the tool waits for its end', async () => {
        let release!: () => void;
        const waited = new Promise<void>(resolve => { release = resolve; });
        makeDriver({ beforeRun: product(async () => { await waited; return { go: true }; }).beforeRun });
        const file = topFile();
        const said = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 5 });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(started).toHaveLength(0);
        release();
        expect(String(await said)).toMatch(/^The run of top /);
        expect(started).toHaveLength(1);
    });

    it('is asked on a resume too, with the run folder it continues', async () => {
        const p = product();
        makeDriver({ cliResumeArgs: RESUME_ARGS, beforeRun: p.beforeRun });
        const file = topFile();
        await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0].runDir!;
        const resumed = await run({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 0 });

        expect(p.asked).toHaveLength(2);
        expect(p.asked[1].resumeFrom).toBe(runDir);
        expect(p.asked[1].args).toEqual(resumed);
    });

    it('a throw is said, and the run goes as asked: a check that could not be made stops no run', async () => {
        makeDriver({ beforeRun: product(new Error('the tool has no such command')).beforeRun });
        const args = await run({ sourceUri: `file://${topFile()}`, workflowName: 'top' });
        expect(args.at(-1)).toBe('--agent-tools');
        expect(lines).toContain('[wf-lang] The product\'s check before the run could not be made (the tool has no such command); the run starts as asked.');
    });

    for (const [what, answer, said] of [
        ['an answer that is none', { maybe: true }, '[wf-lang] The product\'s answer before the run says neither go nor stop; the run starts as asked.'],
        ['arguments that are not a list of strings', { go: true, args: ['--n', 3] }, '[wf-lang] The arguments the product gave this run are ignored: they are not a list of strings (a list with number in it).']
    ] as const) {
        it(`${what} is said, and the run goes without it`, async () => {
            makeDriver({ beforeRun: product(answer as unknown as BeforeRunAnswer).beforeRun });
            const args = await run({ sourceUri: `file://${topFile()}`, workflowName: 'top' });
            expect(args.at(-1)).toBe('--agent-tools');
            expect(lines).toContain(said);
        });
    }

    it('a second press while the product answers starts no second run, and is told the first waits', async () => {
        let release!: (answer: BeforeRunAnswer) => void;
        const p = product(() => new Promise<BeforeRunAnswer>(resolve => { release = resolve; }));
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        const first = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(p.asked).toHaveLength(1));
        const second = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });

        expect(second).toEqual({ error: 'A workflow run is waiting to start: answer or cancel it first.' });
        expect(p.asked).toHaveLength(1);
        release({ go: true });
        await first;
        expect(started).toHaveLength(1);
        // Answered: the next press is a run of its own again.
        await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        expect(p.asked).toHaveLength(2);
    });
});

describe('the door a run was asked for by, and what starts it again', () => {
    it('the run command: run, and its again starts the same line through the run command', async () => {
        const p = product({ go: false, said: 'later.' });
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: { In: '21' } });
        expect(p.asked[0]!.door).toBe('run');
        expect(p.asked[0]!.again).toEqual({ sourceUri: `file://${file}`, workflowName: 'top', inputs: { In: '21' } });
        expect(started).toHaveLength(0);

        const args = await run(p.asked[0]!.again);
        expect(p.asked[1]!.door).toBe('run');
        // The same run: only the run's own id and folder differ.
        const strip = (line: readonly string[]) => line.filter((_, i) => !['--run-id', '--out-dir'].includes(line[i - 1] ?? ''));
        expect(strip(args)).toEqual(strip(p.asked[0]!.args));
    });

    it('the chat\'s run tool: chat, and its again carries the chat\'s inputs and asks for none', async () => {
        const p = product({ go: false, said: 'the model is being downloaded first.' });
        makeDriver({ beforeRun: p.beforeRun });
        const file = topFile();
        await vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 5 });
        expect(p.asked[0]!.door).toBe('chat');
        expect(p.asked[0]!.again).toEqual({ sourceUri: vscode.Uri.file(file).toString(), workflowName: 'top', inputs: {}, askInputs: false });
    });

    it('the run command resuming a run (the stepper, a node\'s Rerun from Here): stepper', async () => {
        const p = product();
        makeDriver({ cliResumeArgs: RESUME_ARGS, beforeRun: p.beforeRun });
        const file = topFile();
        await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0]!.runDir!;
        await run(JSON.parse(JSON.stringify({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 })));
        expect(p.asked.map(each => each.door)).toEqual(['run', 'stepper']);
        expect(p.asked[1]!.again).toEqual({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 });
    });

    it('the chat\'s resume of a failed run: chat-resume', async () => {
        const p = product();
        makeDriver({ cliResumeArgs: RESUME_ARGS, beforeRun: p.beforeRun });
        answers["The chat's fix is in."] = 'Resume';
        const file = topFile();
        exits.push({ code: 1, error: true });
        await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), file);
        await vi.waitFor(() => expect(started).toHaveLength(2));
        expect(p.asked.map(each => each.door)).toEqual(['run', 'chat-resume']);
        expect(p.asked[1]!.again).toEqual(expect.objectContaining({ resumeFrom: started[0]!.runDir, resumeAtLastStep: true }));
    });

    it('Resume of a stopped run\'s notice: end-resume', async () => {
        const p = product();
        makeDriver({ cliResumeArgs: RESUME_ARGS, runStop: { signals: ['SIGINT', 'SIGINT'] }, beforeRun: p.beforeRun });
        answers['The run of top was stopped.'] = 'Resume';
        vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
        const file = topFile();
        exits.push({ code: null, error: true, held: true });
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started).toHaveLength(1));
        await vscode.commands.executeCommand(STOP_CMD);
        started[0]!.child.emit('close', null, 'SIGINT');
        await running;
        await vi.waitFor(() => expect(started).toHaveLength(2));
        expect(p.asked.map(each => each.door)).toEqual(['run', 'end-resume']);
        vi.restoreAllMocks();
    });
});
