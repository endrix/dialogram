/**
 * A run whose queue trace gives no step (no trace, a trace with no step, a
 * trace that cannot be read) is resumed from its start where the product
 * answers so (`cliResumeHow`, `{ resume: 'from-start' }`), asked with the
 * run's folder and why the trace gives no step (`{ noStep }`) only at the
 * doors that resume a run where it stopped or failed: Resume of a stopped
 * run and the chat's resume of a failed run. The resume then takes the path
 * of every other, step 0 given to `cliResumeArgs`, the driver's own
 * "Resuming" line saying "from its start", the product's line written once
 * below it.
 *
 * Anything the platform does not take (no field, nothing, a throw anywhere in
 * the call or in the reading, a promise, a malformed answer) is its own rule:
 * the run is not offered Resume, as before, and nothing fails. A run whose
 * trace gives a step is asked with that step, and the stepper's resume and
 * "Rerun from Here", which name a step or a node of the trace, ask nothing of
 * a run whose trace gives none.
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
            child.pid = 5400 + started.length;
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

const RUN_CMD = 'test.fromStart.runWorkflow';
const STOP_CMD = 'test.fromStart.stop';
const RESUME_ARGS = (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)];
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
        settingsNamespace: 'fromStartTest', customEditorViewType: 'fromStart.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.fromStart.set', get: 'test.fromStart.get' },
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'from-start-'));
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

const NO_STEP: Array<typeof plain.trace> = ['none', 'no-step', 'unreadable'];
/** What the product is told of each: why the trace gives no step. */
const REASON: Record<string, string> = { none: 'no-trace', 'no-step': 'no-step', unreadable: 'unreadable' };

describe('a stopped run whose trace gives no step, where the product says it resumes from its start', () => {
    for (const trace of NO_STEP) {
        it(`(${trace === 'none' ? 'no trace' : trace === 'no-step' ? 'a trace with no step' : 'a trace that is not JSON'}) is offered Resume from its start, which gives the product step 0, says the run is resumed from its start (no step named), and writes the product’s line once below`, async () => {
            plain.trace = trace;
            makeDriver({ fromStart: () => YES });
            const runDir = await aStop();
            expect(notice()).toEqual({
                kind: 'information',
                message: 'The run of top was stopped. It can be resumed from its start.',
                items: ['Resume', 'Show Output']
            });
            expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed from its start.`);
            const args = await theResume();
            expect(args.slice(args.indexOf('--resume-from'))).toEqual(['--resume-from', runDir, '--at-step', '0']);
            // Asked when the run ended, for the notice, and again at the resume, told why there is no step.
            expect(askedFromStart).toEqual([runDir, runDir]);
            expect(fromStartReasons).toEqual([REASON[trace], REASON[trace]]);
            const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} from its start`);
            expect(at).toBeGreaterThanOrEqual(0);
            expect(lines[at + 1]).toBe(LINE);
            // Once below the stopped run's end line, and once below the "Resuming" line.
            expect(lines.filter(line => line === LINE)).toHaveLength(2);
            expect(lines[lines.indexOf(`[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed from its start.`) + 1]).toBe(LINE);
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} from its start`]);
        });
    }

    it('a yes without a line: step 0, nothing more said', async () => {
        makeDriver({ fromStart: () => ({ resume: 'from-start' }) });
        const runDir = await aStop();
        const args = await theResume();
        expect(stepOf(args)).toBe('0');
        const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} from its start`);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(lines.slice(at + 1).every(line => line === '' || line.startsWith('[wf-lang]'))).toBe(true);
    });

    it('the product’s line is made one line, as the step’s line is', async () => {
        makeDriver({ fromStart: () => ({ resume: 'from-start', line: 'one\ntwo\u0000' + 'x'.repeat(600) }) });
        const runDir = await aStop();
        await theResume();
        const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} from its start`);
        expect(lines[at + 1]).toBe(('one two ' + 'x'.repeat(600)).slice(0, 500) + '…');
    });

    it('a run with no step is never asked about with a step', async () => {
        makeDriver({ fromStart: () => YES, step: () => ({ resume: 'at-step', step: 0, line: 'from the step seam' }) });
        await aStop();
        await theResume();
        expect(askedStep).toEqual([]);
        expect(lines).not.toContain('from the step seam');
    });
});

describe('the chat’s resume of a failed run whose trace gives no step', () => {
    for (const trace of NO_STEP) {
        it(`(${trace}) resumes it at step 0 where the product says so, asking the person to resume it from its start`, async () => {
            plain.trace = trace;
            makeDriver({ fromStart: () => YES });
            const { runDir, said } = await aChatResumeOfAFailure();
            expect(told.find(t => t.message.startsWith("The chat's fix"))).toEqual({
                kind: 'information',
                message: "The chat's fix is in. Resume the run of top from its start? It failed in a with no step it can be resumed at.",
                items: ['Resume', 'Not now']
            });
            expect(said).toBe('The run is resuming from its start. Its result will show on the diagram; if it fails again, the user is offered a new fix.');
            const args = await theResume();
            expect(stepOf(args)).toBe('0');
            // Asked at the failed run's end (for the fix's task), before the person is asked, and at the resume.
            expect(askedFromStart).toEqual([runDir, runDir, runDir]);
            expect(fromStartReasons).toEqual([REASON[trace], REASON[trace], REASON[trace]]);
            const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} from its start`);
            expect(lines[at + 1]).toBe(LINE);
        });
    }

    it('without the field: the person is not asked, the chat is told why, and nothing runs', async () => {
        makeDriver();
        const { runDir, said } = await aChatResumeOfAFailure();
        expect(said).toBe(`The failed run cannot be resumed: The run in ${runDir} has no queue trace to resume from. `
            + 'Ask the user to run the workflow again once the fix is in.');
        expect(told.filter(t => t.message.startsWith("The chat's fix"))).toEqual([]);
        await settle();
        expect(resumes()).toEqual([]);
    });
});

/** Every answer the platform does not take, for a run whose trace gives no step: its own rule, no Resume. */
const NOT_YES: Array<[string, () => unknown]> = [
    ['nothing', () => undefined],
    ['null', () => null],
    ['true alone', () => true],
    ['a way it does not know', () => ({ resume: 'later', line: LINE })],
    ['a way that is not text', () => ({ resume: 1 })],
    ['at a step, for a run with no step', () => ({ resume: 'at-step', step: 0, line: LINE })],
    ['the replaced seam’s yes', () => ({ fromStart: true, line: LINE })],
    ['a line that is not text', () => ({ resume: 'from-start', line: 42 })],
    ['a list', () => ['from-start', LINE]],
    ['a promise of a yes', () => Promise.resolve(YES)],
    ['a thenable yes', () => ({ ...YES, then: (_ok: unknown, _no: unknown) => undefined })],
    ['a throw', () => { throw new Error('the product could not tell'); }],
    ['a resume getter that throws', () => ({ get resume(): string { throw new Error('no read'); }, line: LINE })],
    ['a line getter that throws', () => ({ resume: 'from-start', get line(): string { throw new Error('no read'); } })],
    ['a then getter that throws', () => ({ ...YES, get then(): unknown { throw new Error('no read'); } })],
    ['a proxy whose every read throws', () => new Proxy({}, { get() { throw new Error('no read'); } })]
];

describe('any answer but the stated yes: no Resume, as before, and nothing fails', () => {
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    beforeEach(() => {
        unhandled = [];
        process.on('unhandledRejection', onUnhandled);
    });
    afterEach(() => {
        process.off('unhandledRejection', onUnhandled);
    });

    for (const [what, answer] of NOT_YES) {
        it(`${what}: the stopped run’s notice offers Show Output only, and the history’s line says nothing more`, async () => {
            makeDriver({ fromStart: answer });
            const runDir = await aStop();
            expect(askedFromStart).toEqual([runDir]);
            expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
            expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}.`);
            await settle();
            expect(resumes()).toEqual([]);
            expect(told.filter(t => t.kind === 'error')).toEqual([]);
            expect(lines.some(line => /could not tell|no read/.test(line))).toBe(false);
            expect(unhandled).toEqual([]);
        });
    }

    it('a promise that rejects: its rejection is handled', async () => {
        makeDriver({ fromStart: () => Promise.reject(new Error('the product failed later')) });
        await aStop();
        await settle();
        expect(notice()!.items).toEqual(['Show Output']);
        expect(unhandled).toEqual([]);
    });

    for (const [what, answer] of NOT_YES) {
        it(`${what}: the chat’s resume of a failed run is refused before the person is asked`, async () => {
            makeDriver({ fromStart: answer });
            const { runDir, said } = await aChatResumeOfAFailure();
            expect(said).toBe(`The failed run cannot be resumed: The run in ${runDir} has no queue trace to resume from. `
                + 'Ask the user to run the workflow again once the fix is in.');
            expect(told.filter(t => t.message.startsWith("The chat's fix"))).toEqual([]);
            await settle();
            expect(resumes()).toEqual([]);
            expect(unhandled).toEqual([]);
        });
    }
});

describe('a product without the field is as before', () => {
    it('a stopped run with no step: no Resume', async () => {
        makeDriver();
        const runDir = await aStop();
        expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}.`);
        await settle();
        expect(resumes()).toEqual([]);
    });

    it('one that answers only for a run with steps offers no Resume for a run with no step', async () => {
        makeDriver({ step: () => ({ resume: 'at-step', step: 0, line: LINE }) });
        await aStop();
        expect(notice()!.items).toEqual(['Show Output']);
        expect(askedStep).toEqual([]);
        await settle();
        expect(resumes()).toEqual([]);
    });
});

describe('a run whose trace gives a step, or that only a step or a node names', () => {
    it('a stopped run with steps: the product is not asked; Resume at the trace’s last step, its line naming the step', async () => {
        plain.trace = 'steps';
        makeDriver({ fromStart: () => YES });
        const runDir = await aStop();
        expect(notice()!.message).toBe('The run of top was stopped. It can be resumed from where it stopped.');
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}; it can be resumed from where it stopped.`);
        const args = await theResume();
        expect(stepOf(args)).toBe('3');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
        expect(askedFromStart).toEqual([]);
        expect(lines).not.toContain(LINE);
    });

    it('a failed run with steps, resumed by the chat: not asked; the question and the reply are those of a resume where it failed, as before', async () => {
        plain.trace = 'steps';
        makeDriver({ fromStart: () => YES });
        const { said } = await aChatResumeOfAFailure();
        expect(told.find(t => t.message.startsWith("The chat's fix"))!.message)
            .toBe("The chat's fix is in. Resume the run of top from where it failed (a)? What ran before is replayed, not run again.");
        expect(said).toBe('The run is resuming from where it failed. Its result will show on the diagram; if it fails again, the user is offered a new fix.');
        const args = await theResume();
        expect(stepOf(args)).toBe('3');
        expect(askedFromStart).toEqual([]);
    });

    it('the stepper’s step 0 of a run with steps is a resume at a step: its line names step 0, and the product is not asked', async () => {
        plain.trace = 'steps';
        plain.ends = 'failed';
        makeDriver({ fromStart: () => YES });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(told.map(t => t.kind)).toContain('error'));
        const runDir = started[0].runDir!;
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 0 });
        const args = await theResume();
        expect(stepOf(args)).toBe('0');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 0`]);
        expect(askedFromStart).toEqual([]);
        expect(lines).not.toContain(LINE);
    });

    it('a trace of a runtime that cannot resume at a step: not asked, no Resume', async () => {
        plain.trace = 'steps-without-journal';
        makeDriver({ fromStart: () => YES });
        await aStop();
        expect(notice()!.items).toEqual(['Show Output']);
        expect(askedFromStart).toEqual([]);
    });

    it('a failed run whose trace a runtime made that cannot resume at a step, resumed by the chat: the product is not asked, nor the person, and the chat is told why', async () => {
        plain.trace = 'steps-without-journal';
        makeDriver({ fromStart: () => YES });
        const { runDir, said } = await aChatResumeOfAFailure();
        expect(said).toBe(`The failed run cannot be resumed: The run in ${runDir} was made by a runtime that cannot resume at a step. `
            + 'Ask the user to run the workflow again once the fix is in.');
        expect(told.filter(t => t.message.startsWith("The chat's fix"))).toEqual([]);
        await settle();
        expect(askedFromStart).toEqual([]);
        expect(resumes()).toEqual([]);
    });

    for (const [door, request] of [
        ['the stepper’s resume at a step', { atStep: 0 }],
        ['"Rerun from Here"', { resumeAtActor: 'a' }]
    ] as const) {
        it(`${door}, on a run with no step (neither offers itself there): not asked, refused as before`, async () => {
            plain.ends = 'failed';
            makeDriver({ fromStart: () => YES });
            const file = topFile();
            await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
            const runDir = started[0].runDir!;
            // Asked once at the failed run's end, for the fix's task.
            expect(askedFromStart).toEqual([runDir]);
            const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, ...request });
            expect(result).toEqual({ error: `The run in ${runDir} has no queue trace to resume from.`, told: true });
            expect(askedFromStart).toEqual([runDir]);
            expect(resumes()).toEqual([]);
        });
    }
});

describe('what the chat’s run tool is told at a run’s end, and the fix’s task', () => {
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

    it('a stopped run resumed from its start: the reply says so, with no promise of a replay', async () => {
        makeDriver({ fromStart: () => YES });
        const { runDir, said } = await aChatRun('stopped');
        expect(said).toBe(`The run of top was stopped. Its records are in ${runDir}; the user can resume it from its start. What the runtime says of the resume: ${LINE}`);
    });

    it('a stopped run resumed at a step: the reply is as before, byte for byte', async () => {
        plain.trace = 'steps';
        makeDriver({ fromStart: () => YES });
        const { runDir, said } = await aChatRun('stopped');
        expect(said).toBe(`The run of top was stopped. Its records are in ${runDir}; the user can resume it from where it stopped.`);
    });

    it('a failed run resumed from its start: the reply says the fix’s resume resumes it from its start', async () => {
        makeDriver({ fromStart: () => YES });
        const { runDir, said } = await aChatRun('failed');
        expect(said).toBe(`The run of top failed: Run failed in a: ValueError: no Its records are in ${runDir}. `
            + `The user is offered to have it looked at; after a fix, resume_failed_run resumes it from its start. What the runtime says of the resume: ${LINE}`);
    });

    it('a failed run resumed at a step, and one that cannot be resumed: the reply is as before, byte for byte', async () => {
        plain.trace = 'steps';
        makeDriver({ fromStart: () => YES });
        const { runDir, said } = await aChatRun('failed');
        expect(said).toBe(`The run of top failed: Run failed in a: ValueError: no Its records are in ${runDir}. `
            + 'The user is offered to have it looked at; after a fix, resume_failed_run resumes it from where it failed.');
    });

    for (const [what, trace, words] of [
        ['from its start', 'none', 'from its start, since it failed with no step it can be resumed at.'],
        ['at a step', 'steps', 'from where it failed, with what ran before replayed rather than run again.']
    ] as const) {
        it(`the task a failed run’s "Fix with AI" gives the chat says the resume is ${what}`, async () => {
            plain.trace = trace;
            plain.ends = 'failed';
            const tasks: Array<{ prompt: string }> = [];
            makeDriver({ fromStart: () => YES, host: { startChatTask: async (task: { prompt: string }) => (tasks.push(task), true) } });
            answers['Run failed'] = 'Fix with AI';
            const file = topFile();
            await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
            await vi.waitFor(() => expect(tasks).toHaveLength(1));
            expect(tasks[0].prompt).toContain(`whether to resume the run ${words} Do not ask them yourself first.`);
        });
    }

    it('the fix’s task says which resume the tool offers', () => {
        const base = { sourceFile: '/w/top.py', failure: { message: 'no' }, exitCode: 1, stderrTail: '', runDir: '/w/r1', canResume: true };
        expect(fixTask(base).prompt).toContain('whether to resume the run from where it failed, with what ran before replayed rather than run again. Do not ask them yourself first.');
        const fromStart = fixTask({ ...base, resume: { way: 'from-start', noStep: true } }).prompt;
        expect(fromStart).toContain('whether to resume the run from its start, since it failed with no step it can be resumed at. Do not ask them yourself first.');
        expect(fromStart).not.toContain('replayed');
    });
});

describe('a resume offered from its start that the product no longer agrees to', () => {
    for (const [what, second] of [
        ['no', () => undefined],
        ['a throw', () => { throw new Error('gone'); }]
    ] as const) {
        it(`yes at the stop, ${what} at Resume: the person is told it can no longer be resumed, and nothing runs`, async () => {
            let n = 0;
            makeDriver({ fromStart: () => (++n === 1 ? YES : second()) });
            const runDir = await aStop();
            await vi.waitFor(() => expect(told.filter(t => t.kind === 'error').map(t => t.message))
                .toEqual([`The run in ${runDir} can no longer be resumed.`]));
            await settle();
            expect(resumes()).toEqual([]);
        });

        it(`yes when the chat asks, ${what} at the resume: the chat is told so, and nothing runs`, async () => {
            let n = 0;
            // Asked at the failed run's end, before the person is asked, and at the resume.
            makeDriver({ fromStart: () => (++n <= 2 ? YES : second()) });
            const { runDir, said } = await aChatResumeOfAFailure();
            expect(said).toBe(`The run was not resumed: The run in ${runDir} can no longer be resumed.`);
            expect(told.filter(t => t.kind === 'error').map(t => t.message)).toContain(`The run in ${runDir} can no longer be resumed.`);
            await settle();
            expect(resumes()).toEqual([]);
        });
    }

    it('the stepper’s and the palette’s resume of such a run say its trace’s reason, as before: they were offered nothing', async () => {
        plain.ends = 'failed';
        makeDriver({ fromStart: () => undefined });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0].runDir!;
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, resumeAtLastStep: true });
        expect(result).toEqual({ error: `The run in ${runDir} has no queue trace to resume from.`, told: true });
    });
});

describe('a product call on the way from the press to the process that throws', () => {
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    beforeEach(() => {
        unhandled = [];
        process.on('unhandledRejection', onUnhandled);
    });
    afterEach(() => {
        process.off('unhandledRejection', onUnhandled);
    });

    /** `cliResumeArgs` that throws once `fail.now` is set, with a message of two lines and a terminal's colour. */
    const fail = { now: false };
    const throwingResumeArgs = (dir: string, step: number) => {
        if (fail.now) {
            throw new Error('\n  the \u001b[31mresume\u001b[0m arguments\u202E failed  \nsecond line');
        }
        return RESUME_ARGS(dir, step);
    };
    const WHY = 'the resume arguments  failed';
    beforeEach(() => {
        fail.now = false;
    });

    for (const trace of ['steps', 'none'] as const) {
        it(`at Resume of a stopped run (${trace === 'steps' ? 'at a step' : 'from its start'}): nothing runs, the person is told why in one line, nothing rejects`, async () => {
            plain.trace = trace;
            makeDriver({ fromStart: () => YES, config: { cliResumeArgs: throwingResumeArgs } });
            fail.now = true;
            const runDir = await aStop();
            await vi.waitFor(() => expect(told.filter(t => t.kind === 'error').map(t => t.message))
                .toEqual([`The run in ${runDir} could not be resumed: ${WHY}`]));
            await settle();
            expect(resumes()).toEqual([]);
            expect(unhandled).toEqual([]);
        });

        it(`at the chat’s resume of a failed run (${trace === 'steps' ? 'at a step' : 'from its start'}): the chat is told it was not resumed, and why`, async () => {
            plain.trace = trace;
            makeDriver({ fromStart: () => YES, config: { cliResumeArgs: throwingResumeArgs } });
            fail.now = true;
            const { runDir, said } = await aChatResumeOfAFailure();
            expect(said).toBe(`The run was not resumed: The run in ${runDir} could not be resumed: ${WHY}`);
            expect(told.filter(t => t.kind === 'error').map(t => t.message)).toContain(`The run in ${runDir} could not be resumed: ${WHY}`);
            await settle();
            expect(resumes()).toEqual([]);
            expect(unhandled).toEqual([]);
        });
    }

    it('at the run command (the stepper, "Rerun from Here", the palette): the command answers the error, and does not reject', async () => {
        plain.trace = 'steps';
        plain.ends = 'failed';
        makeDriver({ config: { cliResumeArgs: throwingResumeArgs } });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0].runDir!;
        fail.now = true;
        for (const request of [{ atStep: 2 }, { resumeAtActor: 'a' }, { resumeAtLastStep: true }]) {
            told.length = 0;
            const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, ...request });
            expect(result).toEqual({ error: `The run in ${runDir} could not be resumed: ${WHY}`, told: true });
            expect(told.filter(t => t.kind === 'error').map(t => t.message)).toEqual([`The run in ${runDir} could not be resumed: ${WHY}`]);
        }
        expect(resumes()).toEqual([]);
        expect(unhandled).toEqual([]);
    });

    it('a product’s `cliRunArgs` that throws: a run is not started, and a resume is not resumed, each told why', async () => {
        plain.trace = 'steps';
        plain.ends = 'failed';
        const runArgs = (run: { file: string; outDir: string }) => {
            if (fail.now) {
                throw new Error('no arguments');
            }
            return ['run', run.file, '--out-dir', run.outDir];
        };
        makeDriver({ config: { cliRunArgs: runArgs } });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0].runDir!;
        fail.now = true;
        expect(await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' }))
            .toEqual({ error: 'The run of top could not be started: no arguments', told: true });
        expect(await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 }))
            .toEqual({ error: `The run in ${runDir} could not be resumed: no arguments`, told: true });
        expect(started).toHaveLength(1);
        expect(unhandled).toEqual([]);
    });

    for (const [what, thrown, why] of [
        ['an error with no message', new Error(''), 'no reason was given'],
        ['an error of spaces and line breaks', new Error(' \n\t\n'), 'no reason was given'],
        ['a text', 'plain text\nmore', 'plain text'],
        ['an object whose text cannot be read', { toString(): string { throw new Error('no text'); } }, 'no reason was given'],
        ['a line of 600 characters', new Error('y'.repeat(600)), 'y'.repeat(500) + '…']
    ] as const) {
        it(`a throw of ${what}: told as "${why.length > 40 ? why.slice(0, 20) + '…' : why}"`, async () => {
            makeDriver({ config: { cliRunArgs: () => { throw thrown; } } });
            const file = topFile();
            expect(await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` }))
                .toEqual({ error: `The run could not be started: ${why}`, told: true });
            expect(told.filter(t => t.kind === 'error').map(t => t.message)).toEqual([`The run could not be started: ${why}`]);
            expect(started).toEqual([]);
            expect(unhandled).toEqual([]);
        });
    }

    it('the chat’s run tool is told the same', async () => {
        makeDriver({ config: { cliRunArgs: () => { throw new Error('no arguments'); } } });
        const file = topFile();
        const said = await vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 1 });
        expect(said).toBe('The run did not start: The run of top could not be started: no arguments');
        expect(unhandled).toEqual([]);
    });

    it('a throw after the run’s process started is not told as a run that could not start: it rejects, as before', async () => {
        makeDriver({
            fromStart: () => YES,
            host: {
                output: {
                    show: () => {},
                    append: (text: string) => {
                        if (text.includes('Run stopped by user request.')) {
                            throw new Error('the output is gone');
                        }
                        lines.push(...text.split('\n').filter(Boolean));
                    },
                    appendLine: (line: string) => void lines.push(line)
                }
            }
        });
        const file = topFile();
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(started.length).toBe(1));
        skew += 1000;
        await vscode.commands.executeCommand(STOP_CMD);
        started[0].child.emit('close', null, 'SIGINT');
        await expect(running).rejects.toThrow('the output is gone');
        expect(told.filter(t => /could not be (started|resumed)/.test(t.message))).toEqual([]);
    });

    it('a product’s `runOutputBase` that throws was already taken as none: the run starts, in the file’s own folder', async () => {
        plain.ends = 'failed';
        vscode.workspace.getConfiguration = (() => ({ get: (key: string, fallback: unknown) => (key === 'runOutputDir' ? 'runs' : fallback) })) as any;
        makeDriver({ config: { runOutputBase: () => { throw new Error('no folder'); } } });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        expect(started).toHaveLength(1);
        expect(path.dirname(started[0].runDir!)).toBe(path.join(path.dirname(file), 'runs'));
        expect(unhandled).toEqual([]);
    });
});
