/**
 * A run whose folder holds no record, its line in the run log saying so
 * (`recordWritten: false`: a runtime that gave up writing the record at a
 * stop at once). The output says the run left no record, where it otherwise
 * says where its records are; the product is asked how it is resumed as for
 * any run (with the step its trace gives, or the reason it gives none), and
 * Resume is offered where the product says so. A line without the field, and
 * a product without `cliResumeHow`, read as before.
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
/** How the next plain run ends, whether its folder holds its record, what its log line says of it, and its trace. */
const plain = vi.hoisted(() => ({
    ends: 'stopped' as 'stopped' | 'failed',
    record: false,
    recordWritten: false as boolean | undefined,
    /** A second line of the run after the first, with `recordWritten: true`. */
    laterLine: false,
    trace: 'none' as 'none' | 'steps'
}));

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 5700 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            const args = invocation.args;
            if (args.includes('--resume-from')) {
                setTimeout(() => child.emit('close', 0, null), 0);
                started.push({ args, child });
                return child;
            }
            const outDir = args[args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, `r${started.length + 1}`);
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            const error = plain.ends === 'stopped'
                ? { message: 'Interrupted', stoppedAtOnce: true }
                : { message: 'ValueError: no', entityInstanceName: 'a', entityInstancePath: ['a'] };
            fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : path.basename(runDir), workflowName: 'top', sourcePath: args[args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir, error,
                ...(plain.recordWritten !== undefined ? { recordWritten: plain.recordWritten } : {})
            }) + '\n');
            if (plain.laterLine) {
                fs.appendFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                    runId: args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : path.basename(runDir), workflowName: 'top',
                    sourcePath: args[args.indexOf('run') + 1], startedAt: now, finishedAt: now, outDir: runDir, error, recordWritten: true
                }) + '\n');
            }
            if (plain.record) {
                fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({ error }));
            }
            if (plain.trace === 'steps') {
                fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                    version: 1, steps: [{ step: 1, actorInstanceName: 'a', journalSeq: 1 }]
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

import { CliRunDriver, runFromChatCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';

const RUN_CMD = 'test.noRecord.runWorkflow';
const STOP_CMD = 'test.noRecord.stop';
const argsCalls: unknown[][] = [];
function RESUME_ARGS(dir: string, step: number, ...rest: unknown[]): string[] {
    argsCalls.push([dir, step, ...rest]);
    return ['--resume-from', dir, '--at-step', String(step)];
}
const SAYS = 'The run log says it stopped at once after step 1: it is resumed there.';

let lines: string[];
let told: Array<{ kind: string; message: string; items: string[] }>;
let answers: Record<string, string>;
let asked: unknown[];
let skew: number;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(answer?: unknown) {
    const config = {
        settingsNamespace: 'noRecordTest', customEditorViewType: 'noRecord.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.noRecord.set', get: 'test.noRecord.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        runStop: { signals: ['SIGINT', 'SIGINT'] },
        cliResumeArgs: RESUME_ARGS,
        ...(answer !== undefined ? { cliResumeHow: (_runDir: string, question: unknown) => (asked.push(question), answer) } : {})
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-record-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

const resumes = () => started.filter(run => run.args.includes('--resume-from'));
const notice = () => told.find(t => t.message.startsWith('The run of top was stopped'));

/** A run stopped by a press, Resume pressed where the notice offers it; the stopped run's folder. */
async function aStop(): Promise<string> {
    answers['The run of top was stopped.'] = 'Resume';
    const file = topFile();
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(1));
    skew += 1000;
    await vscode.commands.executeCommand(STOP_CMD);
    await vscode.commands.executeCommand(STOP_CMD);
    started[0].child.emit('close', null, 'SIGINT');
    await running;
    await vi.waitFor(() => expect(notice()).toBeDefined());
    return started[0].runDir!;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 30));

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    plain.ends = 'stopped';
    plain.record = false;
    plain.recordWritten = false;
    plain.laterLine = false;
    plain.trace = 'none';
    lines = [];
    told = [];
    answers = {};
    asked = [];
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

describe('a stopped run that left no record, its line in the run log saying so', () => {
    it('is said so in the output, the product is asked with no trace, and Resume does what it answers', async () => {
        // With no trace the platform names no step: the product's tool resumes it, as the run log's line says.
        makeDriver({ resume: 'by-tool', line: SAYS });
        const runDir = await aStop();
        expect(asked).toEqual([{ noStep: 'no-trace' }]);
        const end = `[wf-lang] The stopped run left no record in ${runDir}, only its line in the run log; it can be resumed.`;
        expect(lines).toContain(end);
        expect(lines[lines.indexOf(end) + 1]).toBe(SAYS);
        expect(lines.some(line => line.includes('wrote its records'))).toBe(false);
        expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped. It can be resumed.', items: ['Resume', 'Show Output'] });
        await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.'));
        expect(resumes()).toHaveLength(1);
        expect(argsCalls).toEqual([[runDir, 0, 'by-tool']]);
    });

    it('with a trace of its steps: the product is asked with its step', async () => {
        plain.trace = 'steps';
        makeDriver({ resume: 'at-step', step: 1, line: SAYS });
        const runDir = await aStop();
        expect(asked).toEqual([{ step: 1 }]);
        expect(lines).toContain(`[wf-lang] The stopped run left no record in ${runDir}, only its line in the run log; it can be resumed from where it stopped.`);
        await vi.waitFor(() => expect(told.map(t => t.message)).toContain('Workflow run finished.'));
        expect(resumes()[0].args.slice(-4)).toEqual(['--resume-from', runDir, '--at-step', '1']);
    });

    it('that the product says cannot be resumed: no Resume, and the line says only that it left no record', async () => {
        makeDriver({ resume: 'none', line: SAYS });
        const runDir = await aStop();
        expect(lines).toContain(`[wf-lang] The stopped run left no record in ${runDir}, only its line in the run log.`);
        expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
        await settle();
        expect(resumes()).toEqual([]);
    });

    it('a failed run that left no record says so too', async () => {
        plain.ends = 'failed';
        makeDriver({ resume: 'none', line: SAYS });
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await vi.waitFor(() => expect(told.map(t => t.kind)).toContain('error'));
        expect(lines).toContain(`[wf-lang] The failed run left no record in ${started[0].runDir}, only its line in the run log.`);
    });
});

/** The chat's `run_workflow` on `top`, stopped (two presses) or failed; what the model was told. */
async function aChatRun(ends: 'stopped' | 'failed'): Promise<{ runDir: string; said: string }> {
    plain.ends = ends;
    const file = topFile();
    const saying = vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 30 }) as Promise<string>;
    await vi.waitFor(() => expect(started.length).toBe(1));
    if (ends === 'stopped') {
        skew += 1000;
        await vscode.commands.executeCommand(STOP_CMD);
        await vscode.commands.executeCommand(STOP_CMD);
        started[0].child.emit('close', null, 'SIGINT');
    }
    return { runDir: started[0].runDir!, said: await saying };
}

describe('the chat tool, for a run that left no record', () => {
    it('stopped: the model is told it left no record, and where its folder is', async () => {
        makeDriver({ resume: 'by-tool', line: SAYS });
        const { runDir, said } = await aChatRun('stopped');
        expect(said).toBe(`The run of top was stopped. It left no record, only its line in the run log; its folder is ${runDir}; `
            + `the user can resume it. What the runtime says of the resume: ${SAYS}`);
    });

    it('failed: the headline is the error its run log line holds, not the exit code; the notice says it too', async () => {
        makeDriver({ resume: 'none', line: SAYS });
        const { runDir, said } = await aChatRun('failed');
        expect(said).toContain(`The run of top failed: Run failed in a: ValueError: no It left no record, only its line in the run log; its folder is ${runDir}.`);
        expect(said).not.toMatch(/Its records are in|exit code/);
        expect(told.find(t => t.kind === 'error')?.message).toContain('ValueError: no');
    });
});

describe('read as before', () => {
    it('two lines of the run, the last saying its record was written: the line of where its records are', async () => {
        plain.laterLine = true;
        makeDriver({ resume: 'none', line: SAYS });
        const runDir = await aStop();
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}.`);
        expect(lines.some(line => line.includes('left no record'))).toBe(false);
    });


    it('a line without the field, its folder without a record: the line of where its records are', async () => {
        plain.recordWritten = undefined;
        makeDriver({ resume: 'none', line: SAYS });
        const runDir = await aStop();
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}.`);
        expect(lines.some(line => line.includes('left no record'))).toBe(false);
    });

    it('a line that says false of a folder that holds a record: the record is read, and the line is as before', async () => {
        plain.record = true;
        makeDriver({ resume: 'none', line: SAYS });
        const runDir = await aStop();
        expect(lines).toContain(`[wf-lang] The stopped run wrote its records in ${runDir}.`);
    });

    it('a product without cliResumeHow: the run is not offered a resume without a trace, as before, and the output says it left no record', async () => {
        makeDriver();
        const runDir = await aStop();
        expect(lines).toContain(`[wf-lang] The stopped run left no record in ${runDir}, only its line in the run log.`);
        expect(notice()).toEqual({ kind: 'information', message: 'The run of top was stopped.', items: ['Show Output'] });
    });
});
