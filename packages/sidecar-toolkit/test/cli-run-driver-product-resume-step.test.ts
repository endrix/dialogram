/**
 * A product may know that a resume of a run can only start at an earlier step
 * than the one the platform picks from the run's queue trace (the run's files
 * hold its later steps only in part). `cliResumeStep`, given the run's folder
 * and the step picked, answers the step the resume starts at and, if it will,
 * one line for the person. The driver passes that step to `cliResumeArgs`,
 * names it in its own "Resuming" line, and writes the product's line once,
 * below it. An answer it cannot take (none, a throw, a step that is not a
 * whole number from 0 to the step picked, a line that is not text) leaves the
 * platform's step, says nothing more, and never fails the resume.
 *
 * Each door of a resume goes through it: Resume of a stopped run, the chat's
 * resume of a failed run, the stepper's resume at a step and "Rerun from
 * Here".
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

/** Every run started: its arguments and its child. */
const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any; runDir?: string }>);
/** How the next plain run ends: it waits to be stopped, or it fails at once. */
const plain = vi.hoisted(() => ({ ends: 'stopped' as 'stopped' | 'failed' }));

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
            if (args.includes('--resume-from')) {
                // A resumed run runs to its end.
                setTimeout(() => child.emit('close', 0, null), 0);
                started.push({ args, child });
                return child;
            }
            // A run that leaves a record and a queue trace of three steps,
            // each a firing of `a`.
            const outDir = args[args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, `r${started.length + 1}`);
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: path.basename(runDir), workflowName: 'top', sourcePath: args[args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify(plain.ends === 'stopped'
                ? { error: { message: 'interrupted: the run was stopped' } }
                : { error: { message: 'ValueError: no', entityInstanceName: 'a', entityInstancePath: ['a'] } }));
            fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                version: 1,
                steps: [1, 2, 3].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
            }));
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

import { CliRunDriver, resumeFailedRunCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';

const RUN_CMD = 'test.productStep.runWorkflow';
const STOP_CMD = 'test.productStep.stop';
const RESUME_ARGS = (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)];

let lines: string[];
let told: Array<{ kind: string; message: string }>;
let answers: Record<string, string>;
let skew: number;
/** What the product's `cliResumeStep` was asked: the run's folder and the step picked. */
let asked: Array<[string, number]>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(cliResumeStep?: (runDir: string, step: number) => unknown) {
    const config = {
        settingsNamespace: 'productStepTest', customEditorViewType: 'productStep.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.productStep.set', get: 'test.productStep.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        runStop: { signals: ['SIGINT', 'SIGINT'] },
        cliResumeArgs: RESUME_ARGS,
        ...(cliResumeStep ? {
            cliResumeStep: (runDir: string, step: number) => {
                asked.push([runDir, step]);
                return cliResumeStep(runDir, step);
            }
        } : {})
    } as unknown as CliRunDriverConfig;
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'product-step-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

/** The resumed run's arguments, once it has ended. */
async function resumed(): Promise<string[]> {
    await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.'));
    const run = started.find(s => s.args.includes('--resume-from'));
    expect(run, 'a resume was started').toBeDefined();
    return run!.args;
}

const stepOf = (args: string[]) => args[args.indexOf('--at-step') + 1];
const resumingLines = () => lines.filter(line => line.startsWith('[wf-lang] Resuming '));

/** Door 1: a run stopped, then Resume pressed on the notification. */
async function resumeOfAStop(): Promise<{ runDir: string; args: string[] }> {
    answers['The run of top was stopped.'] = 'Resume';
    const file = topFile();
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(1));
    skew += 1000;
    await vscode.commands.executeCommand(STOP_CMD);
    started[0].child.emit('close', null, 'SIGINT');
    await running;
    return { runDir: started[0].runDir!, args: await resumed() };
}

/** Door 2: a run failed, then the chat's resume, the person agreeing. */
async function chatResumeOfAFailure(): Promise<{ runDir: string; args: string[] }> {
    plain.ends = 'failed';
    answers["The chat's fix"] = 'Resume';
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file });
    return { runDir: started[0].runDir!, args: await resumed() };
}

/** A run that failed, its folder kept, for the stepper's and "Rerun from Here"'s resumes. */
async function aFailedRun(): Promise<{ file: string; runDir: string }> {
    plain.ends = 'failed';
    const file = topFile();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(told.map(t => t.kind)).toContain('error'));
    return { file, runDir: started[0].runDir! };
}

/** Door 3: the stepper's resume at a step. */
async function stepperResume(atStep: number): Promise<{ runDir: string; args: string[] }> {
    const { file, runDir } = await aFailedRun();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep });
    return { runDir, args: await resumed() };
}

/** Door 4: "Rerun from Here" on `a`, which last fired at the third step: resumed at the second. */
async function rerunFromHere(): Promise<{ runDir: string; args: string[] }> {
    const { file, runDir } = await aFailedRun();
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, resumeAtActor: 'a' });
    return { runDir, args: await resumed() };
}

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    plain.ends = 'stopped';
    lines = [];
    told = [];
    answers = {};
    asked = [];
    skew = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string) => {
            told.push({ kind: kind.replace(/^show|Message$/g, '').toLowerCase(), message });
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

const LINE = 'Resumed at step 1, not 3: the run holds its steps whole only up to step 1.';

describe('each door of a resume asks the product, with the step the platform picked', () => {
    const doors: Array<[string, () => Promise<{ runDir: string; args: string[] }>, number]> = [
        ['Resume of a stopped run', resumeOfAStop, 3],
        ['the chat’s resume of a failed run', chatResumeOfAFailure, 3],
        ['the stepper’s resume at a step', () => stepperResume(2), 2],
        ['"Rerun from Here"', rerunFromHere, 2]
    ];
    for (const [door, resume, picked] of doors) {
        it(`${door}: resumes at the product's step, says it in its own line, and writes the product's line once below`, async () => {
            makeDriver(() => ({ step: 1, line: LINE }));
            const { runDir, args } = await resume();
            expect(asked).toEqual([[runDir, picked]]);
            expect(stepOf(args)).toBe('1');
            const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} at step 1`);
            expect(at).toBeGreaterThanOrEqual(0);
            expect(lines[at + 1]).toBe(LINE);
            expect(lines.filter(line => line === LINE)).toHaveLength(1);
        });
    }
});

describe('the product’s answer', () => {
    it('lowers the step without a line: nothing more is said', async () => {
        makeDriver(() => ({ step: 1 }));
        const { runDir, args } = await resumeOfAStop();
        expect(stepOf(args)).toBe('1');
        const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} at step 1`);
        expect(at).toBeGreaterThanOrEqual(0);
        // The platform's own lines alone follow (a blank one among them).
        expect(lines.slice(at + 1).every(line => line === '' || line.startsWith('[wf-lang]'))).toBe(true);
    });

    it('lowers the step with a line of spaces alone: nothing more is said', async () => {
        makeDriver(() => ({ step: 2, line: '   ' }));
        const { runDir, args } = await resumeOfAStop();
        expect(stepOf(args)).toBe('2');
        const at = lines.indexOf(`[wf-lang] Resuming ${path.basename(runDir)} at step 2`);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(lines).not.toContain('   ');
    });

    it('may lower the step to 0, the run’s start', async () => {
        makeDriver(() => ({ step: 0, line: 'From the start.' }));
        const { args } = await resumeOfAStop();
        expect(stepOf(args)).toBe('0');
        expect(lines).toContain('From the start.');
    });

    it('keeps the step picked: the line, if any, is written', async () => {
        makeDriver(() => ({ step: 3, line: 'Kept.' }));
        const { runDir, args } = await resumeOfAStop();
        expect(stepOf(args)).toBe('3');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
        expect(lines.filter(line => line === 'Kept.')).toHaveLength(1);
    });

    it('none: the platform’s step, nothing said', async () => {
        makeDriver(() => undefined);
        const { runDir, args } = await resumeOfAStop();
        expect(asked).toEqual([[runDir, 3]]);
        expect(stepOf(args)).toBe('3');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
    });

    const refused: Array<[string, unknown]> = [
        ['a step past the one picked', { step: 4, line: LINE }],
        ['a negative step', { step: -1, line: LINE }],
        ['a step that is not whole', { step: 1.5, line: LINE }],
        ['a step that is not a number', { step: '1', line: LINE }],
        ['no step', { line: LINE }],
        ['a step that is not finite', { step: Number.NaN, line: LINE }],
        ['a line that is not text', { step: 1, line: 42 }],
        ['a bare number', 1],
        ['a list', [1, LINE]],
        ['null', null],
        ['a promise', Promise.resolve({ step: 1, line: LINE })]
    ];
    for (const [what, answer] of refused) {
        it(`${what}: the platform’s step, nothing said, and the run resumes`, async () => {
            makeDriver(() => answer);
            const { runDir, args } = await resumeOfAStop();
            // Asked, and its answer not taken.
            expect(asked).toEqual([[runDir, 3]]);
            expect(stepOf(args)).toBe('3');
            expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
            expect(lines).not.toContain(LINE);
        });
    }

    it('a throw: the platform’s step, nothing said, and the run resumes', async () => {
        makeDriver(() => {
            throw new Error('the product could not tell');
        });
        const { runDir, args } = await resumeOfAStop();
        expect(asked).toEqual([[runDir, 3]]);
        expect(stepOf(args)).toBe('3');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
        expect(lines.some(line => line.includes('the product could not tell'))).toBe(false);
        expect(told.filter(t => t.kind === 'error')).toEqual([]);
    });

    it('a product without the field: the platform’s step as before', async () => {
        makeDriver();
        const { runDir, args } = await resumeOfAStop();
        expect(stepOf(args)).toBe('3');
        expect(resumingLines()).toEqual([`[wf-lang] Resuming ${path.basename(runDir)} at step 3`]);
    });
});
