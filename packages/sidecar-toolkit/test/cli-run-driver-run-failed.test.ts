/**
 * A failed run is told once: the driver's one notification, in the product's
 * words where it has any (`runFailed`) and in the platform's otherwise, and
 * the run command's answer says that the person was told (`told`), so that
 * who called it shows no second message.
 *
 * Only the spawn is a fake, as in `cli-run-driver-before-run.test.ts`.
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

import { CliRunDriver, RUN_FAILED_ANSWER_MS, type CliRunDriverConfig, type FailedRun, type RunFailureSaid } from '../src/cli-run-driver';

const RUN_CMD = 'test.runFailed.runWorkflow';
const STOP_CMD = 'test.runFailed.stop';

let lines: string[];
let told: Array<{ kind: string; message: string; items: string[] }>;
let answers: Record<string, string>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}, host: Record<string, unknown> = {}) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'runFailedTest', customEditorViewType: 'runFailed.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.runFailed.set', get: 'test.runFailed.get' },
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
        },
        ...host
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-failed-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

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

/** The run command on a file whose run fails, and its answer. */
async function failedRun(file = topFile()): Promise<unknown> {
    exits.push({ code: 1, error: true });
    return vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
}
const HEADLINE = 'Run failed in x: ValueError: no model';

describe('one failure, one message', () => {
    it('is one notification, and the run command answers that the person was told', async () => {
        makeDriver();
        expect(await failedRun()).toEqual({ error: HEADLINE, told: true });
        await vi.waitFor(() => expect(told).toHaveLength(1));
        expect(told).toEqual([{ kind: 'error', message: HEADLINE, items: ['Show Output'] }]);
    });

    it('is not told where nothing was shown: an input left empty by Escape is for the caller to say', async () => {
        makeDriver({ planRun: async () => ({ workflowName: 'top', inputs: [{ name: 'Text' }] }) } as any);
        (vscode.window as any).showInputBox = async () => undefined;
        const answer = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' })
            .then(value => value, String);
        delete (vscode.window as any).showInputBox;
        expect(answer).toEqual({ error: "Run cancelled: no value was given for the input 'Text'." });
        expect(told).toEqual([]);
    });
});

describe("a product's words for a failed run", () => {
    it('are in the place of the headline, with its buttons before the platform\'s, and it is asked once', async () => {
        const asked: FailedRun[] = [];
        const pressed: string[] = [];
        makeDriver({
            runFailed: async run => {
                asked.push(run);
                return {
                    message: "The model 'one' is not on this computer.",
                    actions: [{ label: 'Download', run: () => void pressed.push('Download') }, { label: 'Open the Settings', run: () => void pressed.push('Open') }]
                };
            }
        }, { startChatTask: async () => true });
        answers = { "The model 'one'": 'Download' };
        const file = topFile();
        // The platform's headline stays the run's answer: a chat that waits for the run reads it.
        expect(await failedRun(file)).toEqual({ error: HEADLINE, told: true });
        await vi.waitFor(() => expect(pressed).toEqual(['Download']));
        expect(told).toEqual([{
            kind: 'error', message: "The model 'one' is not on this computer.",
            items: ['Download', 'Open the Settings', 'Fix with AI', 'Show Output']
        }]);
        expect(asked).toEqual([{ file, workflowName: 'top', runDir: started[0].runDir, headline: HEADLINE, exitCode: 1 }]);
    });

    it('leave the platform\'s buttons theirs', async () => {
        const pressed = vi.fn();
        makeDriver({ runFailed: async () => ({ message: 'It failed.', actions: [{ label: 'Show Output', run: pressed }] }) });
        answers = { 'It failed.': 'Show Output' };
        await failedRun();
        await vi.waitFor(() => expect(told).toHaveLength(1));
        expect(told[0].items).toEqual(['Show Output']);
        expect(pressed).not.toHaveBeenCalled();
    });

    it.each<[string, () => Promise<RunFailureSaid | undefined>]>([
        ['nothing', async () => undefined],
        ['an empty message', async () => ({ message: '  ' })],
        ['what is no message', async () => ({ text: 'no' }) as unknown as RunFailureSaid],
        ['a throw', async () => { throw new Error('its check broke'); }]
    ])('are the platform\'s headline where the product gives %s', async (what, runFailed) => {
        makeDriver({ runFailed });
        await failedRun();
        await vi.waitFor(() => expect(told).toHaveLength(1));
        expect(told[0]).toEqual({ kind: 'error', message: HEADLINE, items: ['Show Output'] });
        expect(lines.some(line => line.includes('its check broke'))).toBe(what === 'a throw');
    });

    it('come too late after the wait: the headline is said, and the late answer is not a second message', async () => {
        let answer: ((said: RunFailureSaid) => void) | undefined;
        makeDriver({ runFailed: () => new Promise(resolve => { answer = resolve; }) });
        await failedRun();
        await vi.waitFor(() => expect(answer).toBeDefined());
        expect(told).toEqual([]);
        answer!({ message: 'The first, in time.' });
        await vi.waitFor(() => expect(told).toHaveLength(1));
        // The second run's wait ends at once.
        const realTimeout = globalThis.setTimeout;
        const timeouts = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
            if (ms === RUN_FAILED_ANSWER_MS) {
                queueMicrotask(run);
                return 0;
            }
            return realTimeout(run, ms);
        }) as typeof setTimeout);
        try {
            await failedRun();
            await vi.waitFor(() => expect(told).toHaveLength(2));
        } finally {
            timeouts.mockRestore();
        }
        expect(told[1].message).toBe(HEADLINE);
        answer!({ message: 'Too late.' });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(told).toHaveLength(2);
    });

    it('are not asked for a run that ended clean', async () => {
        const runFailed = vi.fn(async () => undefined);
        makeDriver({ runFailed });
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' });
        expect(runFailed).not.toHaveBeenCalled();
    });

    it('that throw at a button are said in the output', async () => {
        makeDriver({ runFailed: async () => ({ message: 'It failed.', actions: [{ label: 'Try', run: () => { throw new Error('no way'); } }] }) });
        answers = { 'It failed.': 'Try' };
        await failedRun();
        await vi.waitFor(() => expect(lines.some(line => line.includes('"Try" failed: no way'))).toBe(true));
    });
});
