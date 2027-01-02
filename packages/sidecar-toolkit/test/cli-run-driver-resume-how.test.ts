/**
 * Wherever the platform offers a resume or says a word about one, it has asked
 * the product how that run is resumed (`cliResumeHow`), and says only that:
 * at a step (the one picked, "from where it stopped", or an earlier one, "at
 * step N"), from its start, by the product's tool with no step named (the
 * platform says only that the run can be resumed, the product's line says
 * how), or not at all (no Resume anywhere, nothing promised, the product's
 * line as the reason).
 *
 * The places: a stopped run's end (its output's line, its notice, the chat
 * tool's reply), a failed run's end (the chat tool's reply, the fix's task),
 * the chat's resume of a failed run (its question and its reply), and each
 * press (Resume, the chat's resume, the stepper's resume, "Rerun from Here").
 * The press's answer is the one done; where it is not the one offered, the
 * output says so.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands, resetWorkspace } from './vscode-mock';

/** Every run started: its arguments and its child. */
const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any; runDir?: string }>);
/**
 * How the next plain run ends (it waits to be stopped, or it fails at once)
 * and the queue trace it leaves: none, one with no step, one that is not
 * JSON, three steps of `a`, or three steps without a journal position.
 */
const plain = vi.hoisted(() => ({
    ends: 'stopped' as 'stopped' | 'failed',
    trace: 'none' as 'none' | 'no-step' | 'unreadable' | 'steps' | 'steps-without-journal'
}));

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 5600 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            const args = invocation.args;
            if (args.includes('--resume-from')) {
                // A resumed run runs to its end.
                setTimeout(() => child.emit('close', 0, null), 0);
                started.push({ args, child });
                return child;
            }
            const outDir = args[args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, `r${started.length + 1}`);
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : path.basename(runDir),
                workflowName: 'top', sourcePath: args[args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify(plain.ends === 'stopped'
                ? { error: { message: 'interrupted: the run was stopped' } }
                : { error: { message: 'ValueError: no', entityInstanceName: 'a', entityInstancePath: ['a'] } }));
            const trace = path.join(runDir, 'run.wf-queues.json');
            if (plain.trace === 'no-step') {
                fs.writeFileSync(trace, JSON.stringify({ version: 1, steps: [] }));
            } else if (plain.trace === 'unreadable') {
                fs.writeFileSync(trace, '{"version": 1, "steps": [');
            } else if (plain.trace === 'steps' || plain.trace === 'steps-without-journal') {
                fs.writeFileSync(trace, JSON.stringify({
                    version: 1,
                    steps: [1, 2, 3].map(step => ({
                        step, actorInstanceName: 'a', ...(plain.trace === 'steps' ? { journalSeq: step } : {})
                    }))
                }));
            }
            if (plain.ends === 'failed') {
                setTimeout(() => child.emit('close', 1, null), 0);
            }
            started.push({ args, child, runDir });
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, resumeFailedRunCommandId, runFromChatCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';
import { fixTask } from '../src/run-failure';

const RUN_CMD = 'test.resumeHow.runWorkflow';
const STOP_CMD = 'test.resumeHow.stop';
/** Each call of the product's `cliResumeArgs`: its arguments, as many as it was given. */
const argsCalls: unknown[][] = [];
function RESUME_ARGS(dir: string, step: number, ...rest: unknown[]): string[] {
    argsCalls.push([dir, step, ...rest]);
    return ['--resume-from', dir, '--at-step', String(step)];
}
const LINE = 'The run stopped in its first firings: it is resumed from its start, with its own inputs.';
const YES = { resume: 'from-start', line: LINE };

let lines: string[];
let told: Array<{ kind: string; message: string; items: string[] }>;
let answers: Record<string, string>;
let skew: number;
/** Each run folder the product's `cliResumeHow` was asked about with no step. */
let askedFromStart: string[];
/** Why its trace gave no step, as the product was told each time. */
let fromStartReasons: unknown[];
/** Each run folder and step the product's `cliResumeHow` was asked about. */
let askedStep: Array<[string, number]>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(product: {
    fromStart?: (runDir: string, reason: unknown) => unknown;
    step?: (runDir: string, step: number) => unknown;
    config?: Record<string, unknown>;
    host?: Record<string, unknown>;
} = {}) {
    const config = {
        settingsNamespace: 'resumeHowTest', customEditorViewType: 'resumeHow.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.resumeHow.set', get: 'test.resumeHow.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        runStop: { signals: ['SIGINT', 'SIGINT'] },
        cliResumeArgs: RESUME_ARGS,
        // One question: `fromStart` answers it for a run whose trace gives no step, `step` for one that gives a step.
        ...(product.fromStart || product.step ? {
            cliResumeHow: (runDir: string, question: { step?: number; noStep?: unknown }) => {
                if ('noStep' in question) {
                    askedFromStart.push(runDir);
                    fromStartReasons.push(question.noStep);
                    return product.fromStart?.(runDir, question.noStep);
                }
                askedStep.push([runDir, question.step!]);
                return product.step?.(runDir, question.step!);
            }
        } : {}),
        ...product.config
    } as unknown as CliRunDriverConfig;
    const driver = new CliRunDriver(config, {
        overlay: { publish: () => {}, emitEvents: () => {} },
        requestRefresh: () => {},
        output: {
            show: () => {},
            append: (text: string) => void lines.push(...text.split('\n').filter(Boolean)),
            appendLine: (line: string) => void lines.push(line)
        },
        ...product.host
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-how-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

const stepOf = (args: string[]) => args[args.indexOf('--at-step') + 1];
const resumingLines = () => lines.filter(line => line.startsWith('[wf-lang] Resuming '));
const resumes = () => started.filter(run => run.args.includes('--resume-from'));
const notice = () => told.find(t => t.message.startsWith('The run of top was stopped'));

/** A run stopped by a press; Resume pressed on the notice where it offers it. Returns the stopped run's folder. */
async function aStop(): Promise<string> {
    answers['The run of top was stopped.'] = 'Resume';
    const file = topFile();
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(1));
    skew += 1000;
    await vscode.commands.executeCommand(STOP_CMD);
    started[0].child.emit('close', null, 'SIGINT');
    await running;
    await vi.waitFor(() => expect(notice()).toBeDefined());
    return started[0].runDir!;
}

/** A run that failed; then the chat's resume, the person agreeing. Returns the failed run's folder and what the chat was told. */
async function aChatResumeOfAFailure(): Promise<{ runDir: string; said: string }> {
    plain.ends = 'failed';
    answers["The chat's fix"] = 'Resume';
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    const said = await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file }) as string;
    return { runDir: started[0].runDir!, said };
}

/** The resume started, once it has ended. */
async function theResume(): Promise<string[]> {
    await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.'));
    expect(resumes()).toHaveLength(1);
    return resumes()[0].args;
}

/** Long enough for the notice's choice to have started a run, had it offered one. */
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    plain.ends = 'stopped';
    plain.trace = 'none';
    lines = [];
    told = [];
    answers = {};
    askedFromStart = [];
    fromStartReasons = [];
    askedStep = [];
    argsCalls.length = 0;
    skew = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string, ...items: string[]) => {
            told.push({ kind: kind.replace(/^show|Message$/g, '').toLowerCase(), message, items });
            const key = Object.keys(answers).find(start => message.startsWith(start));
            return key && items.includes(answers[key]) ? answers[key] : undefined;
        };
    }
});
afterEach(() => {
    vi.restoreAllMocks();
    resetWorkspace();
    for (const [kind, original] of Object.entries(originals)) {
        (vscode.window as any)[kind] = original;
    }
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** The product's line in the rows below. */
const SAYS = 'The runtime resumes this run from a checkpoint of its own, and runs again what came after it.';
/** The answers for a run whose trace gives three steps. */
const AT_PICKED = { resume: 'at-step', step: 3, line: SAYS };
const AT_EARLIER = { resume: 'at-step', step: 1, line: SAYS };
const FROM_START = { resume: 'from-start', line: SAYS };
const BY_TOOL = { resume: 'by-tool', line: SAYS };
const NONE = { resume: 'none', line: SAYS };

/** A product that gives `answer` to every question, with or without a step. */
const always = (answer: unknown) => ({ step: () => answer, fromStart: () => answer });

/** The chat's `run_workflow` on `top`, stopped or failed; what it was told. */
async function aChatRun(ends: 'stopped' | 'failed'): Promise<{ runDir: string; said: string }> {
    plain.ends = ends;
    const file = topFile();
    const saying = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as Promise<string>;
    await vi.waitFor(() => expect(started.length).toBe(1));
    if (ends === 'stopped') {
        skew += 1000;
        await vscode.commands.executeCommand(STOP_CMD);
        started[0].child.emit('close', null, 'SIGINT');
    }
    return { runDir: started[0].runDir!, said: await saying };
}

/** A run that failed, and the task its "Fix with AI" gives the chat. */
async function aFixTask(): Promise<{ runDir: string; prompt: string }> {
    plain.ends = 'failed';
    answers['Run failed'] = 'Fix with AI';
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(tasks).toHaveLength(1));
    return { runDir: started[0].runDir!, prompt: tasks[0].prompt };
}
let tasks: Array<{ prompt: string }> = [];
const withTasks = { host: { startChatTask: async (task: { prompt: string }) => (tasks.push(task), true) } };
beforeEach(() => {
    tasks = [];
});

/** A failed run, then the stepper's resume at step 2 or "Rerun from Here" on `a` (its last firing at step 3: step 2). */
async function aStepResume(request: { atStep: number } | { resumeAtActor: string }): Promise<{ runDir: string; result: unknown }> {
    plain.ends = 'failed';
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(told.map(t => t.kind)).toContain('error'));
    const runDir = started[0].runDir!;
    const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, ...request });
    return { runDir, result };
}

/** The platform's own lines after the "Resuming" line, and the product's: no line of the platform's may name a step for a resume by the tool. */
const afterResuming = (runDir: string) => lines.slice(lines.findIndex(line => line.startsWith(`[wf-lang] Resuming ${path.basename(runDir)}`)));

describe('a stopped run: its end’s line, its notice, the chat tool’s reply, and Resume, for each answer', () => {
    const rows: Array<[string, unknown, string, string | undefined, string]> = [
        // what, answer, the end's words, the notice's words (undefined: not offered), the "Resuming" line's words
        ['at the step picked', AT_PICKED, '; it can be resumed from where it stopped.', ' It can be resumed from where it stopped.', ' at step 3'],
        ['at an earlier step', AT_EARLIER, '; it can be resumed at step 1.', ' It can be resumed at step 1.', ' at step 1'],
        ['from its start', FROM_START, '; it can be resumed from its start.', ' It can be resumed from its start.', ' from its start'],
        ['by the tool', BY_TOOL, '; it can be resumed.', ' It can be resumed.', ''],
        ['not at all', NONE, '.', undefined, '']
    ];
    for (const [what, answer, end, offered, resuming] of rows) {
        it(`${what}`, async () => {
            plain.trace = 'steps';
            makeDriver(always(answer));
            const runDir = await aStop();
            const endLine = `[wf-lang] The stopped run wrote its records in ${runDir}${end}`;
            expect(lines).toContain(endLine);
            // The product's line, once, right below the platform's.
            expect(lines[lines.indexOf(endLine) + 1]).toBe(SAYS);
            if (offered === undefined) {
                expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
                await settle();
                expect(resumes()).toEqual([]);
                expect(askedStep).toEqual([[runDir, 3]]);
                expect(lines.some(line => /can be resumed|Resuming/.test(line))).toBe(false);
                return;
            }
            expect(notice()).toEqual({ kind: 'information', message: `The run of top was stopped.${offered}`, items: ['Resume', 'Show Output'] });
            await theResume();
            // Asked when the run ended, and again at the press.
            expect(askedStep).toEqual([[runDir, 3], [runDir, 3]]);
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}${resuming}`]);
            const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)}${resuming}`);
            expect(lines[at + 1]).toBe(SAYS);
            expect(lines.filter(line => line === SAYS)).toHaveLength(2);
            const way = (answer as { resume: string }).resume;
            const step = way === 'at-step' ? (answer as { step: number }).step : way === 'from-start' ? 0 : 3;
            expect(argsCalls).toEqual([[runDir, step, way]]);
            // Answered alike at both asks: nothing said of a change.
            expect(lines.some(line => line.startsWith('[wf-lang] When the run ended'))).toBe(false);
        });
    }

    it('by the tool: no line of the platform’s names a step or says where the run restarts', async () => {
        plain.trace = 'steps';
        makeDriver(always(BY_TOOL));
        const runDir = await aStop();
        await theResume();
        const platform = lines.filter(line => /^\[wf-lang\] (The stopped run|Resuming|When the run ended)/.test(line));
        expect(platform).toEqual([
            `[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed.`,
            `[wf-lang] Resuming ${path.basename(runDir)}`
        ]);
        expect(told.map(t => t.message).filter(message => /step|where it|its start|replay/.test(message))).toEqual([]);
    });

    it('a run with no step in its trace, by the tool: offered, resumed with no step named, the tool given 0', async () => {
        makeDriver(always(BY_TOOL));
        const runDir = await aStop();
        expect(notice()!.message).toBe('The run of top was stopped. It can be resumed.');
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed.`);
        await theResume();
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}`]);
        expect(argsCalls).toEqual([[runDir, 0, 'by-tool']]);
        expect(askedFromStart).toEqual([runDir, runDir]);
    });

    it('a run with no step in its trace, not at all: no Resume, the product’s line below the end’s line', async () => {
        makeDriver(always(NONE));
        const runDir = await aStop();
        expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
        const endLine = `[wf-lang] The stopped run wrote its records in ${runDir}.`;
        expect(lines[lines.indexOf(endLine) + 1]).toBe(SAYS);
    });

    for (const [what, answer, reply] of [
        ['at the step picked', AT_PICKED, '; the user can resume it from where it stopped.'],
        ['at an earlier step', AT_EARLIER, '; the user can resume it at step 1.'],
        ['from its start', FROM_START, '; the user can resume it from its start.'],
        ['by the tool', BY_TOOL, '; the user can resume it.']
    ] as const) {
        it(`the chat tool’s reply, ${what}`, async () => {
            plain.trace = 'steps';
            makeDriver(always(answer));
            const { runDir, said } = await aChatRun('stopped');
            expect(said).toBe(`The run of top was stopped. Its records are in ${runDir}${reply} What the runtime says of the resume: ${SAYS}`);
        });
    }

    it('the chat tool’s reply, not at all: no resume said, the product’s line', async () => {
        plain.trace = 'steps';
        makeDriver(always(NONE));
        const { said } = await aChatRun('stopped');
        expect(said).toBe(`The run of top was stopped. What the runtime says of the resume: ${SAYS}`);
    });

    it('an answer without a line: the platform’s words alone, nowhere a line of the product’s', async () => {
        plain.trace = 'steps';
        makeDriver(always({ resume: 'by-tool' }));
        const runDir = await aStop();
        const endLine = `[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed.`;
        expect(lines[lines.indexOf(endLine) + 1] ?? '').not.toMatch(/^[^[]/);
        await theResume();
        const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)}`);
        expect(lines.slice(at + 1).every(line => line === '' || line.startsWith('[wf-lang]'))).toBe(true);
    });
});

describe('a failed run: the chat tool’s reply, the fix’s task, the chat’s question and its reply, for each answer', () => {
    const rows: Array<[string, unknown, string | undefined, string | undefined, string | undefined, string | undefined]> = [
        // what, answer, the chat tool's words, the fix task's words, the chat's question, its reply's words
        ['at the step picked', AT_PICKED, ' from where it failed', 'from where it failed, with what ran before replayed rather than run again.',
            'Resume the run of top from where it failed (a)? What ran before is replayed, not run again.', ' from where it failed'],
        ['at an earlier step', AT_EARLIER, ' at step 1', 'at step 1 of its queue trace, with what ran up to that step replayed rather than run again.',
            'Resume the run of top at step 1? It failed in a; what ran up to that step is replayed, not run again.', ' at step 1'],
        ['from its start', FROM_START, ' from its start', 'from its start.',
            'Resume the run of top from its start? It failed in a; it runs again from its start.', ' from its start'],
        ['by the tool', BY_TOOL, '', 'as its runtime resumes it.', `Resume the run of top? It failed in a. What the runtime says of the resume: ${SAYS}`, ''],
        ['not at all', NONE, undefined, undefined, undefined, undefined]
    ];
    for (const [what, answer, reply, task, question, resuming] of rows) {
        it(`${what}: the chat tool’s reply`, async () => {
            plain.trace = 'steps';
            makeDriver(always(answer));
            const { runDir, said } = await aChatRun('failed');
            expect(said).toBe(`The run of top failed: Run failed in a: ValueError: no Its records are in ${runDir}. `
                + (reply === undefined
                    ? 'The user is offered to have it looked at.'
                    : `The user is offered to have it looked at; after a fix, resume_failed_run resumes it${reply}.`)
                + ` What the runtime says of the resume: ${SAYS}`);
        });

        it(`${what}: the fix’s task`, async () => {
            plain.trace = 'steps';
            makeDriver({ ...always(answer), ...withTasks });
            const { prompt } = await aFixTask();
            if (task === undefined) {
                expect(prompt).not.toContain('resume_failed_run');
                expect(prompt).not.toContain(SAYS);
                return;
            }
            expect(prompt).toContain(`whether to resume the run ${task} Do not ask them yourself first.`);
            expect(prompt).toContain(`What the runtime says of the resume: ${SAYS}`);
        });

        it(`${what}: the chat’s question and its reply`, async () => {
            plain.trace = 'steps';
            makeDriver(always(answer));
            const { runDir, said } = await aChatResumeOfAFailure();
            if (question === undefined) {
                expect(said).toBe(`The failed run cannot be resumed. What the runtime says of the resume: ${SAYS} Ask the user to run the workflow again once the fix is in.`);
                expect(told.filter(t => t.message.startsWith("The chat's fix"))).toEqual([]);
                await settle();
                expect(resumes()).toEqual([]);
                return;
            }
            expect(told.find(t => t.message.startsWith("The chat's fix"))).toEqual({
                kind: 'information', message: `The chat's fix is in. ${question}`, items: ['Resume', 'Not now']
            });
            expect(said).toBe(`The run is resuming${resuming}. Its result will show on the diagram; if it fails again, the user is offered a new fix.`);
            await theResume();
            // At the failed run's end, before the person is asked, and at the press.
            expect(askedStep).toEqual([[runDir, 3], [runDir, 3], [runDir, 3]]);
            const way = (answer as { resume: string }).resume;
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}${way === 'at-step' ? ` at step ${(answer as { step: number }).step}` : way === 'from-start' ? ' from its start' : ''}`]);
        });
    }

    it('a run with no step in its trace, from its start: the question says it failed with no step it can be resumed at', async () => {
        makeDriver(always(FROM_START));
        await aChatResumeOfAFailure();
        expect(told.find(t => t.message.startsWith("The chat's fix"))!.message)
            .toBe("The chat's fix is in. Resume the run of top from its start? It failed in a with no step it can be resumed at.");
    });

    it('not at all without a line: the chat is told it cannot be resumed, with no reason made up', async () => {
        plain.trace = 'steps';
        makeDriver(always({ resume: 'none' }));
        const { said } = await aChatResumeOfAFailure();
        expect(said).toBe('The failed run cannot be resumed. Ask the user to run the workflow again once the fix is in.');
    });
});

describe('the stepper’s resume and "Rerun from Here", for each answer', () => {
    for (const [door, request] of [
        ['the stepper’s resume at step 2', { atStep: 2 }],
        ['"Rerun from Here" on a node last fired at step 3', { resumeAtActor: 'a' }]
    ] as const) {
        // what, answer, the "Resuming" line's words, the step given, the platform's line where the resume done is not at the step asked
        for (const [what, answer, resuming, given, asked] of [
            ['at the step asked', { resume: 'at-step', step: 2, line: SAYS }, ' at step 2', 2, undefined],
            ['at an earlier step', AT_EARLIER, ' at step 1', 1, '[wf-lang] Step 2 was asked for; the runtime resumes the run at step 1.'],
            ['from its start', FROM_START, ' from its start', 0, '[wf-lang] Step 2 was asked for; the runtime resumes the run from its start.'],
            ['by the tool', BY_TOOL, '', 2, '[wf-lang] Step 2 was asked for; the runtime resumes the run its own way, with no step named.']
        ] as const) {
            it(`${door}, ${what}`, async () => {
                plain.trace = 'steps';
                makeDriver(always(answer));
                const { runDir } = await aStepResume(request);
                await theResume();
                expect(askedStep.at(-1)).toEqual([runDir, 2]);
                expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}${resuming}`]);
                expect(afterResuming(runDir)[1]).toBe(SAYS);
                // The platform's own line, below the product's: the step asked was not what was done.
                const askedLines = lines.filter(line => line.startsWith('[wf-lang] Step '));
                expect(askedLines).toEqual(asked === undefined ? [] : [asked]);
                if (asked !== undefined) {
                    expect(afterResuming(runDir)[2]).toBe(asked);
                }
                expect(argsCalls).toEqual([[runDir, given, answer.resume]]);
                // Nothing was offered at this door: nothing is said of a change.
                expect(lines.some(line => line.startsWith('[wf-lang] When the run ended'))).toBe(false);
            });
        }

        it(`${door}, by the tool without a line: the platform still says the step asked was not what was done`, async () => {
            plain.trace = 'steps';
            makeDriver(always({ resume: 'by-tool' }));
            const { runDir } = await aStepResume(request);
            await theResume();
            expect(afterResuming(runDir).slice(0, 2)).toEqual([
                `[wf-lang] Resuming ${path.basename(runDir)}`,
                '[wf-lang] Step 2 was asked for; the runtime resumes the run its own way, with no step named.'
            ]);
        });

        it(`${door}, without the field: no line of a step asked, as before`, async () => {
            plain.trace = 'steps';
            makeDriver();
            const { runDir } = await aStepResume(request);
            await theResume();
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 2`]);
            expect(lines.filter(line => line.startsWith('[wf-lang] Step '))).toEqual([]);
            expect(argsCalls).toEqual([[runDir, 2]]);
        });

        it(`${door}, not at all: refused with the product’s line as the reason, nothing runs`, async () => {
            plain.trace = 'steps';
            makeDriver(always(NONE));
            const { runDir, result } = await aStepResume(request);
            expect(result).toEqual({ error: `The run in ${runDir} cannot be resumed. What the runtime says of the resume: ${SAYS}`, told: true });
            expect(told.filter(t => t.kind === 'error').map(t => t.message)).toContain(`The run in ${runDir} cannot be resumed. What the runtime says of the resume: ${SAYS}`);
            await settle();
            expect(resumes()).toEqual([]);
            expect(argsCalls).toEqual([]);
        });

        it(`${door}, not at all without a line: refused, and no reason made up`, async () => {
            plain.trace = 'steps';
            makeDriver(always({ resume: 'none' }));
            const { runDir, result } = await aStepResume(request);
            expect(result).toEqual({ error: `The run in ${runDir} cannot be resumed.`, told: true });
        });
    }
});

describe('the answer at the press is the one done, and the person is told what is true now', () => {
    /** A product whose first `n` answers are `first`, and every later one `then`. */
    const changing = (n: number, first: unknown, then: unknown) => {
        let asks = 0;
        const answer = () => (++asks <= n ? first : then);
        return { step: answer, fromStart: answer };
    };

    for (const [what, first, then, resuming, was] of [
        ['offered where it stopped, resumed by the tool', AT_PICKED, BY_TOOL, '', 'from where it ended'],
        ['offered by the tool, resumed at an earlier step', BY_TOOL, AT_EARLIER, ' at step 1', 'with no step named'],
        ['offered at step 1, resumed at the step picked', AT_EARLIER, AT_PICKED, ' at step 3', 'at step 1'],
        ['offered from its start, resumed by the tool', FROM_START, BY_TOOL, '', 'from its start']
    ] as const) {
        it(`Resume of a stopped run, ${what}: the "Resuming" line says the resume done, and a line says it is not the one offered`, async () => {
            plain.trace = 'steps';
            makeDriver(changing(1, first, then));
            const runDir = await aStop();
            await theResume();
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}${resuming}`]);
            const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)}${resuming}`);
            expect(lines.slice(at + 1, at + 3)).toEqual([
                SAYS,
                `[wf-lang] When the run ended, Resume was offered ${was}; its runtime now resumes it as said above.`
            ]);
        });
    }

    it('Resume of a stopped run offered, none at the press: nothing runs, and the person is told it can no longer be resumed, and why', async () => {
        plain.trace = 'steps';
        makeDriver(changing(1, BY_TOOL, NONE));
        const runDir = await aStop();
        await vi.waitFor(() => expect(told.filter(t => t.kind === 'error').map(t => t.message))
            .toEqual([`The run in ${runDir} can no longer be resumed. What the runtime says of the resume: ${SAYS}`]));
        await settle();
        expect(resumes()).toEqual([]);
    });

    it('the chat’s resume, offered by the tool, none at the press: the chat is told it was not resumed, and why', async () => {
        plain.trace = 'steps';
        // At the failed run's end, before the person is asked, then at the press.
        makeDriver(changing(2, BY_TOOL, NONE));
        const { runDir, said } = await aChatResumeOfAFailure();
        expect(said).toBe(`The run was not resumed: The run in ${runDir} can no longer be resumed. What the runtime says of the resume: ${SAYS}`);
        await settle();
        expect(resumes()).toEqual([]);
    });

    it('offered, then an answer the platform does not take at the press: its own rule, at the trace’s step, and it says so', async () => {
        plain.trace = 'steps';
        makeDriver(changing(1, BY_TOOL, { resume: 'later' }));
        const runDir = await aStop();
        await theResume();
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
        expect(lines).toContain('[wf-lang] When the run ended, Resume was offered with no step named; its runtime now resumes it as said above.');
        expect(argsCalls).toEqual([[runDir, 3, 'at-step']]);
    });
});

describe('an answer the platform does not take where the run ended: its own rule, as without the field', () => {
    for (const [what, answer] of [
        ['nothing', () => undefined],
        ['a throw', () => { throw new Error('the product could not tell'); }],
        ['a promise', () => Promise.resolve(BY_TOOL)],
        ['a way it does not know', () => ({ resume: 'later', line: SAYS })],
        ['at a step past the one picked', () => ({ resume: 'at-step', step: 4, line: SAYS })]
    ] as const) {
        it(`${what}: the stopped run is offered Resume from where it stopped, its lines as before`, async () => {
            plain.trace = 'steps';
            makeDriver({ step: answer, fromStart: answer });
            const runDir = await aStop();
            expect(notice()!.message).toBe('The run of top was stopped. It can be resumed from where it stopped.');
            expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed from where it stopped.`);
            expect(lines).not.toContain(SAYS);
            await theResume();
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
            expect(lines.some(line => /could not tell/.test(line))).toBe(false);
        });

        it(`${what}: the failed run’s chat tool reply and question are those of a resume where it failed`, async () => {
            plain.trace = 'steps';
            makeDriver({ step: answer, fromStart: answer });
            const { said } = await aChatResumeOfAFailure();
            expect(told.find(t => t.message.startsWith("The chat's fix"))!.message)
                .toBe("The chat's fix is in. Resume the run of top from where it failed (a)? What ran before is replayed, not run again.");
            expect(said).toBe('The run is resuming from where it failed. Its result will show on the diagram; if it fails again, the user is offered a new fix.');
            // Its end awaited, so that it is not taken for the next row's.
            expect(stepOf(await theResume())).toBe('3');
        });
    }
});

describe('a product without the field: as before, byte for byte', () => {
    it('`cliResumeArgs` is given the two arguments it always was', async () => {
        plain.trace = 'steps';
        makeDriver();
        const runDir = await aStop();
        await theResume();
        expect(argsCalls).toEqual([[runDir, 3]]);
        expect(notice()!.message).toBe('The run of top was stopped. It can be resumed from where it stopped.');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
    });

    it('the stepper’s resume: at the step asked, two arguments', async () => {
        plain.trace = 'steps';
        makeDriver();
        const { runDir } = await aStepResume({ atStep: 2 });
        await theResume();
        expect(argsCalls).toEqual([[runDir, 2]]);
    });

    it('the chat tool’s replies and the fix’s task', async () => {
        plain.trace = 'steps';
        makeDriver(withTasks);
        const { prompt } = await aFixTask();
        expect(prompt).toContain('whether to resume the run from where it failed, with what ran before replayed rather than run again. Do not ask them yourself first.');
        expect(prompt).not.toContain('What the runtime says');
    });

    it('a failed run whose trace gives no step: the chat tool’s reply still says the fix’s resume resumes it where it failed, as before', async () => {
        makeDriver();
        const { runDir, said } = await aChatRun('failed');
        expect(said).toBe(`The run of top failed: Run failed in a: ValueError: no Its records are in ${runDir}. `
            + 'The user is offered to have it looked at; after a fix, resume_failed_run resumes it from where it failed.');
    });

    it('a failed run whose trace gives no step: the fix’s task still offers the resume where it failed, as before', async () => {
        makeDriver(withTasks);
        const { prompt } = await aFixTask();
        expect(prompt).toContain('whether to resume the run from where it failed, with what ran before replayed rather than run again.');
    });
});

describe('the fix’s task, read alone', () => {
    const base = { sourceFile: '/w/top.py', failure: { message: 'no' }, exitCode: 1, stderrTail: '', runDir: '/w/r1', canResume: true };
    it('says each resume, and the product’s line where it gave one', () => {
        expect(fixTask({ ...base, resume: { way: 'where-it-failed' } }).prompt).toContain('whether to resume the run from where it failed, with what ran before replayed rather than run again.');
        expect(fixTask({ ...base, resume: { way: 'at-step', step: 2 } }).prompt).toContain('whether to resume the run at step 2 of its queue trace, with what ran up to that step replayed rather than run again.');
        expect(fixTask({ ...base, resume: { way: 'from-start' } }).prompt).toContain('whether to resume the run from its start. Do not ask');
        expect(fixTask({ ...base, resume: { way: 'by-tool', line: 'L' } }).prompt).toContain('whether to resume the run as its runtime resumes it. Do not ask them yourself first.\nWhat the runtime says of the resume: L');
        expect(fixTask({ ...base, canResume: false, resume: { way: 'by-tool', line: 'L' } }).prompt).not.toContain('resume');
    });
});

// The review of 1df31c6 (pull request 358): its rows, as written.

// ---- review findings on 1df31c6: each row fails where the finding holds ----
const fin = async () => { await settle(); await settle(); if (resumes().length) await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.')).catch(() => undefined); };
describe('F1: the chat’s reply says the answer done at the press, not the one asked before', () => {
    for (const [name, first, second, done] of [
        ['at-picked then from-start', AT_PICKED, FROM_START, 'from its start'],
        ['at-picked then at-earlier', AT_PICKED, AT_EARLIER, 'at step 1'],
        ['from-start then at-picked', FROM_START, AT_PICKED, 'from where it failed'],
        ['own (throw) then by-tool', 'THROW', BY_TOOL, '']
    ] as const) {
        it(name, async () => {
            plain.trace = 'steps';
            let n = 0; // 1: the run's end; 2: the chat's question; 3: the press
            const ans = () => { const a = n++ < 2 ? first : second; if (a === 'THROW') throw new Error('x'); return a; };
            makeDriver({ step: ans, fromStart: ans });
            const { said } = await aChatResumeOfAFailure(); await fin();
            expect(said).toBe(`The run is resuming${done ? ` ${done}` : ''}. Its result will show on the diagram; if it fails again, the user is offered a new fix.`);
        });
    }
});
describe('F2: a product without the field, its trace gaining steps between the stop and the press, is as on main', () => {
    it('no "When the run ended" line', async () => {
        plain.trace = 'steps';
        makeDriver();
        const show = (vscode.window as any).showInformationMessage;
        (vscode.window as any).showInformationMessage = async (message: string, ...items: string[]) => {
            if (message.startsWith('The run of top was stopped') && started[0]?.runDir) {
                fs.writeFileSync(path.join(started[0].runDir, 'run.wf-queues.json'), JSON.stringify({ version: 1, steps: [1, 2, 3, 4, 5].map(step => ({ step, actorInstanceName: 'a', journalSeq: step })) }));
            }
            return show(message, ...items);
        };
        await aStop(); await fin();
        expect(resumingLines()).toEqual(['[wf-lang] Resuming r1 at step 5']);
        expect(lines.filter(l => l.startsWith('[wf-lang] When the run ended'))).toEqual([]);
    });
});
describe('F6 (on main too): two presses at once start one resume', () => {
    it('the notice’s Resume and the run command at once', async () => {
        plain.trace = 'steps';
        makeDriver();
        const show = (vscode.window as any).showInformationMessage;
        let press: Promise<unknown> | undefined;
        (vscode.window as any).showInformationMessage = async (message: string, ...items: string[]) => {
            if (message.startsWith('The run of top was stopped') && started[0]?.runDir) {
                const file = started[0].args[started[0].args.indexOf('run') + 1];
                press = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: started[0].runDir, resumeAtLastStep: true });
            }
            return show(message, ...items);
        };
        await aStop(); await fin(); await press; await settle();
        expect(resumes()).toHaveLength(1);
    });
});

describe('after the review: where a resume was offered, a product’s answer on one side, a second press', () => {
    it('the chat’s resume, answered otherwise at the press: the output names the chat’s question as where it was offered', async () => {
        plain.trace = 'steps';
        let n = 0; // 1: the run's end; 2: the chat's question; 3: the press
        const answer = () => (n++ < 2 ? AT_PICKED : FROM_START);
        makeDriver({ step: answer, fromStart: answer });
        const { said } = await aChatResumeOfAFailure();
        const args = await theResume();
        expect(stepOf(args)).toBe('0');
        expect(said).toBe('The run is resuming from its start. Its result will show on the diagram; if it fails again, the user is offered a new fix.');
        expect(lines.filter(line => /^\[wf-lang\] (When the run ended|The chat's question)/.test(line)))
            .toEqual(["[wf-lang] The chat's question offered the resume from where it failed; its runtime now resumes it as said above."]);
    });

    it('the platform’s own rule when the run ended, a product’s answer at the press: the change is said', async () => {
        plain.trace = 'steps';
        let n = 0;
        const answer = () => {
            if (n++ === 0) {
                throw new Error('not now');
            }
            return BY_TOOL;
        };
        makeDriver({ step: answer, fromStart: answer });
        const runDir = await aStop();
        expect(notice()?.message).toBe('The run of top was stopped. It can be resumed from where it stopped.');
        await theResume();
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)}`]);
        expect(lines.filter(line => line.startsWith('[wf-lang] When the run ended')))
            .toEqual(['[wf-lang] When the run ended, Resume was offered from where it ended; its runtime now resumes it as said above.']);
    });

    it('a product’s answer when the run ended, the platform’s own rule at the press: the change is said', async () => {
        plain.trace = 'steps';
        let n = 0;
        const answer = () => {
            if (n++ === 0) {
                return FROM_START;
            }
            throw new Error('not now');
        };
        makeDriver({ step: answer, fromStart: answer });
        const runDir = await aStop();
        expect(notice()?.message).toBe('The run of top was stopped. It can be resumed from its start.');
        await theResume();
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
        expect(lines.filter(line => line.startsWith('[wf-lang] When the run ended')))
            .toEqual(['[wf-lang] When the run ended, Resume was offered from its start; its runtime now resumes it as said above.']);
    });

    for (const [what, answer] of [['by the tool', BY_TOOL], ['from its start', FROM_START], ['at an earlier step', AT_EARLIER]] as const) {
        it(`Resume of a stopped run and the chat’s resume, answered ${what}: no line of a step asked, which neither names`, async () => {
            plain.trace = 'steps';
            makeDriver(always(answer));
            await aStop();
            await theResume();
            expect(lines.filter(line => line.startsWith('[wf-lang] Step '))).toEqual([]);
        });
    }

    it('a second press while the first resume is starting is told a run is starting, and starts nothing', async () => {
        plain.trace = 'steps';
        makeDriver();
        const titles: string[] = [];
        const progress = (vscode.window as any).withProgress;
        (vscode.window as any).withProgress = (options: { title?: string }, task: (...a: unknown[]) => unknown) => {
            if (options?.title) {
                titles.push(options.title);
            }
            return progress(options, task);
        };
        const show = (vscode.window as any).showInformationMessage;
        let second: Promise<unknown> | undefined;
        (vscode.window as any).showInformationMessage = async (message: string, ...items: string[]) => {
            if (message.startsWith('The run of top was stopped') && started[0]?.runDir) {
                const file = started[0].args[started[0].args.indexOf('run') + 1];
                second = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: started[0].runDir, resumeAtLastStep: true });
            }
            return show(message, ...items);
        };
        await aStop();
        await theResume();
        await second;
        (vscode.window as any).withProgress = progress;
        // The run command, pressed first, claims the run; the notice's Resume after it is refused, and told so.
        expect(titles.filter(title => title === 'A workflow run is starting: wait for it, and stop it first if needed.')).toHaveLength(1);
        // A later press, once that resume has ended, starts as any.
        const file = started[0].args[started[0].args.indexOf('run') + 1];
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: started[0].runDir, resumeAtLastStep: true });
        expect(resumes()).toHaveLength(2);
    });
});
