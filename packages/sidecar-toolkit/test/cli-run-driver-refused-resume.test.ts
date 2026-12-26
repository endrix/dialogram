/**
 * A run the person starts takes the view, and a resume the runtime refuses is
 * told as one.
 *
 * The run a person chose in the run history stayed on the diagram when they
 * started another (Run, Resume on a notice, the stepper's resume): the host
 * and the diagram released the choice when the run's own event stream said
 * it had started, and a run whose stream was never read (one that ends
 * before it is found, a resume the runtime refuses) said nothing. The driver
 * now says the start of every run's process it starts (`run.process.started`),
 * and the platform releases the choice there.
 *
 * A resume the runtime refuses ends its process with an error and makes no
 * run. It was told as a failed run (`Run failed: exit code 1`) with an offer
 * to fix it. The driver started that process as a resume and finds no run:
 * it says that the run could not be resumed, with the runtime's last line of
 * its error output, and offers only the output. A first run that fails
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
    firstRunFails: 'with-a-run' as 'with-a-run' | 'without-a-run',
    started: [] as string[][]
}));

vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { args: string[] }) => {
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        const args = invocation.args;
        runtime.started.push(args);
        if (args.includes('--resume-from')) {
            // Refused: its error output, no run folder, no line in the run log.
            setTimeout(() => {
                child.stderr.emit('data', Buffer.from(runtime.refusal));
                child.emit('close', 1, null);
            }, 0);
            return child;
        }
        const outDir = args[args.indexOf('--out-dir') + 1];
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
        setTimeout(() => {
            child.stderr.emit('data', Buffer.from('Error: the input file does not exist\n'));
            child.emit('close', 1, null);
        }, 0);
        return child;
    },
    requestWorkflowStop: () => true
}));
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, type CliRunDriverConfig } from '../src/cli-run-driver';
import { PRODUCT_LINE_MAX } from '../src/resume-at-step';

const RUN_CMD = 'test.refusedResume.runWorkflow';

let told: Array<{ message: string; items: string[] }>;
let emitted: Array<{ uri: string; events: unknown[] }>;
let ended: Array<{ outcome: string; headline?: string; runDir?: string }>;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(): void {
    const config = {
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
        overlay: { emitEvents: (uri: string, events: unknown[]) => void emitted.push({ uri, events }) },
        requestRefresh: () => {},
        output: { show: () => {}, append: () => {}, appendLine: () => {} },
        startChatTask: async () => true,
        runEnded: (end: { outcome: string; headline?: string; runDir?: string }) => void ended.push(end)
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
    runtime.started.length = 0;
    runtime.refusal = 'Error: the workflow\'s graph is not the run\'s\n';
    runtime.firstRunFails = 'with-a-run';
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

describe('the start of a run\'s process', () => {
    it('is said for a run, before anything of its end', async () => {
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top', inputs: {} });
        const types = emitted.flatMap(batch => batch.events.map(event => (event as { type?: string }).type));
        expect(types[0]).toBe('run.process.started');
        expect(emitted[0].uri).toBe(vscode.Uri.file(file).toString());
        expect(types.filter(type => type === 'run.process.started')).toHaveLength(1);
    });

    it('is said for a resume, the runtime\'s refusal included', async () => {
        await aRefusedResume();
        const types = emitted.flatMap(batch => batch.events.map(event => (event as { type?: string }).type));
        expect(types.filter(type => type === 'run.process.started')).toHaveLength(2);
    });
});

describe('a resume the runtime refuses', () => {
    it('is told as a resume that could not be made, with the runtime\'s last line, and offers only the output', async () => {
        const { runDir, result } = await aRefusedResume();
        const message = `The run in ${runDir} could not be resumed: Error: the workflow's graph is not the run's`;
        expect(told).toEqual([{ message, items: ['Show Output'] }]);
        expect(result).toEqual({ error: message });
        // The platform's end of the run: failed, with that text, and no run folder.
        expect(ended.at(-1)).toMatchObject({ outcome: 'failed', headline: message });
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
