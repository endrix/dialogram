/**
 * Arguments for one run (`RUN_EXTRA_ARGS` of the run command): a product's
 * own code gives a run, at a person's act, arguments its other runs do not
 * get. They go at the end of the command line, after the driver's own and
 * the product's (`cliRunArgs`, `cliResumeArgs`), for a fresh run and a resume
 * alike, and the output's line of the command shows them. The next run, and
 * every rerun or resume the platform starts by itself, goes without them.
 * Nothing that arrives as JSON (a webview's message, the chat's tool) can
 * carry them, and a value that is not a list of strings is said and ignored.
 *
 * Only the spawn is a fake: each run writes the records a CLI writes and
 * ends with the code a test gives.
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

const RUN_CMD = 'test.oneRun.runWorkflow';
const STOP_CMD = 'test.oneRun.stop';
const ONE = ['--one-run-flag', 'its value'];
const RESUME_ARGS = (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)];

let lines: string[];
let told: Array<{ kind: string; message: string; items: string[] }>;
let answers: Record<string, string>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'oneRunTest', customEditorViewType: 'oneRun.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.oneRun.set', get: 'test.oneRun.get' },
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-run-'));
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

describe('arguments for one run', () => {
    it('are a key every copy of the toolkit names alike, exported', () => {
        expect(RUN_EXTRA_ARGS).toBe(Symbol.for('dialogram.runWorkflow.extraArgs'));
        expect(EXPORTED_KEY).toBe(RUN_EXTRA_ARGS);
    });

    it('go last on a fresh run, after the driver\'s own flags, and the line of the command shows them', async () => {
        makeDriver();
        const file = topFile();
        const args = await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });

        expect(args.slice(-2)).toEqual(ONE);
        expect(args.indexOf('--agent-tools')).toBeLessThan(args.indexOf('--one-run-flag'));
        expect(args.slice(0, 8)).toEqual(['run', file, '--out-dir', expect.any(String), '--keep-intermediates', '--run-id', expect.any(String), '--workflow']);
        expect(lines).toContain('[wf-lang] For this run only: "--one-run-flag" "its value"');
        expect(commandLines().at(-1)).toMatch(/"--agent-tools" "--one-run-flag" "its value"$/);
    });

    it('go last after the elicit socket\'s flag, the last of the driver\'s own', async () => {
        if (process.platform === 'win32') {
            return; // no socket there
        }
        const driver = makeDriver({ elicitSocket: true });
        const file = topFile();
        try {
            const args = await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });
            const socket = args.indexOf('--elicit-socket');
            expect(socket).toBeGreaterThan(0);
            expect(args.slice(socket + 2)).toEqual(ONE);
            expect(commandLines().at(-1)).toMatch(/"--elicit-socket" "[^"]+" "--one-run-flag" "its value"$/);
        } finally {
            driver.dispose();
        }
    });

    it('go last after the product\'s own run arguments (`cliRunArgs`), which replace the runtime\'s flags', async () => {
        makeDriver({ cliRunArgs: request => ['exec', request.file, '--to', request.outDir] });
        const file = topFile();
        const args = await run({ sourceUri: `file://${file}`, [RUN_EXTRA_ARGS]: ONE });

        expect(args).toEqual(['exec', file, '--to', expect.any(String), ...ONE]);
    });

    it('go last on a resume, after the product\'s resume arguments, and the resume after it goes without them', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS });
        const file = topFile();
        const first = await run({ sourceUri: `file://${file}`, workflowName: 'top' });
        const runDir = started[0].runDir!;

        const resumed = await run({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 0, [RUN_EXTRA_ARGS]: ONE });
        expect(first).not.toEqual(expect.arrayContaining(['--one-run-flag']));
        expect(resumed.slice(-7)).toEqual(['--resume-from', runDir, '--at-step', '0', '--agent-tools', ...ONE]);

        const again = await run({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 0 });
        expect(again).not.toContain('--one-run-flag');
    });

    it('are not given to the next run', async () => {
        makeDriver();
        const file = topFile();
        await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });
        const next = await run({ sourceUri: `file://${file}`, workflowName: 'top' });

        expect(next).not.toContain('--one-run-flag');
        expect(commandLines()).toHaveLength(2);
        expect(commandLines()[1]).not.toContain('--one-run-flag');
    });

    it('are kept as given, an empty string too: it may be a flag\'s value', async () => {
        makeDriver();
        const args = await run({ sourceUri: `file://${topFile()}`, [RUN_EXTRA_ARGS]: ['--note', ''] });
        expect(args.slice(-2)).toEqual(['--note', '']);
    });
});

describe('arguments for one run that are not a list of strings', () => {
    for (const [what, value, said] of [
        ['a string', '--one-run-flag', 'a string'],
        ['a list with a number', ['--n', 3], 'a list with number in it'],
        ['a list with null', ['--n', null], 'a list with null in it'],
        ['null', null, 'null'],
        ['an object', { flag: true }, 'a object']
    ] as const) {
        it(`are ignored, said in a line, and the run starts without them: ${what}`, async () => {
            makeDriver();
            const args = await run({ sourceUri: `file://${topFile()}`, [RUN_EXTRA_ARGS]: value as unknown as string[] });

            expect(args.at(-1)).toBe('--agent-tools');
            expect(lines).toContain(`[wf-lang] The arguments given for this run only are ignored: they are not a list of strings (${said}). The run starts without them.`);
            expect(lines.some(line => line.startsWith('[wf-lang] For this run only'))).toBe(false);
        });
    }
});

describe('what cannot carry arguments for one run', () => {
    it('a message: what reaches the run command as JSON has no such key, and a field named extraArgs is ignored with a line', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS });
        const file = topFile();
        // What a webview's command bridge hands the command: the message's
        // arguments, parsed from JSON. The symbol's key does not survive it.
        const sent = JSON.parse(JSON.stringify({
            sourceUri: `file://${file}`, workflowName: 'top', extraArgs: ['--one-run-flag'], [RUN_EXTRA_ARGS]: ONE
        }));
        expect(Object.getOwnPropertySymbols(sent)).toEqual([]);

        const args = await run(sent);

        expect(args).not.toContain('--one-run-flag');
        expect(lines).toContain('[wf-lang] A field named extraArgs was given to the run and is ignored: arguments for one run are taken only under the run command\'s own key (RUN_EXTRA_ARGS), which no message can carry.');
    });

    it('the stepper\'s resume and a node\'s Rerun from Here: what the webview sends, with no such key', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS });
        const file = topFile();
        await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });
        const runDir = started[0].runDir!;
        // As `stepperResumeRequest` builds it, through the bridge.
        const stepper = await run(JSON.parse(JSON.stringify({ sourceUri: `file://${file}`, workflowName: 'top', resumeFrom: runDir, atStep: 1 })));
        expect(stepper).toEqual(expect.arrayContaining(['--resume-from', runDir, '--at-step', '1']));
        expect(stepper).not.toContain('--one-run-flag');
    });

    it('the chat\'s run_workflow: its schema has no such input, its call passes four named fields, and its run is built afresh', async () => {
        makeDriver();
        const file = topFile();
        const tool = runWorkflowTool(RUN_CMD);
        const schema = tool.inputSchema as { properties: Record<string, unknown> };
        expect(Object.keys(schema.properties).sort()).toEqual(['inputs', 'waitSeconds', 'workflow']);

        // A model's call with arguments the schema does not have: none goes on.
        const calls: unknown[] = [];
        const original = vscode.commands.executeCommand;
        (vscode.commands as any).executeCommand = async (id: string, ...rest: unknown[]) => {
            if (id === runFromChatCommandId(RUN_CMD)) {
                calls.push(rest[0]);
            }
            return original.call(vscode.commands, id, ...rest);
        };
        try {
            await tool.handler(file, { workflow: 'top', extraArgs: ['--one-run-flag'], cliArgs: ['--x'], waitSeconds: 5 } as any, {} as any);
        } finally {
            (vscode.commands as any).executeCommand = original;
        }
        expect(calls).toEqual([{ file, workflowName: 'top', inputs: undefined, waitSeconds: 5 }]);
        expect(started.at(-1)!.args).not.toContain('--one-run-flag');

        // And the command it calls builds the run's arguments itself: a key given to it is not handed on.
        await vscode.commands.executeCommand(runFromChatCommandId(RUN_CMD), { file, workflowName: 'top', waitSeconds: 5, [RUN_EXTRA_ARGS]: ONE });
        expect(started.at(-1)!.args).not.toContain('--one-run-flag');
    });
});

describe('the platform\'s own reruns of a run given arguments for one run', () => {
    it('the chat\'s fix resumes a failed run without them', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS });
        answers["The chat's fix is in."] = 'Resume';
        const file = topFile();
        exits.push({ code: 1, error: true });
        await run({ sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });
        expect(started[0].args.slice(-2)).toEqual(ONE);

        const said = await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), file);
        expect(said).toMatch(/^The run is resuming from where it failed/);
        await vi.waitFor(() => expect(started).toHaveLength(2));
        expect(started[1].args).toEqual(expect.arrayContaining(['--resume-from', started[0].runDir, '--at-step', '2']));
        expect(started[1].args).not.toContain('--one-run-flag');
    });

    it('Resume of a run stopped by stages resumes it without them', async () => {
        makeDriver({ cliResumeArgs: RESUME_ARGS, runStop: { signals: ['SIGINT', 'SIGINT'] } });
        answers['The run of top was stopped.'] = 'Resume';
        vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
        const file = topFile();
        // A run that goes on until stopped, its record saying an error.
        exits.push({ code: null, error: true, held: true });
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', [RUN_EXTRA_ARGS]: ONE });
        await vi.waitFor(() => expect(started).toHaveLength(1));
        await vscode.commands.executeCommand(STOP_CMD);
        started[0].child.emit('close', null, 'SIGINT');
        await running;

        await vi.waitFor(() => expect(started).toHaveLength(2));
        expect(started[0].args.slice(-2)).toEqual(ONE);
        expect(started[1].args).toEqual(expect.arrayContaining(['--resume-from', started[0].runDir, '--at-step', '2']));
        expect(started[1].args).not.toContain('--one-run-flag');
        vi.restoreAllMocks();
    });
});
