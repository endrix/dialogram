/**
 * The end of a run the driver started, told to the platform (`runEnded`, which
 * products hear as `DiagramProfileHandle.onDidEndRun`): clean, failed or
 * stopped, as soon as the process has ended and before the person is told.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

/** How the next run's process ends: its exit code, or `stop` to run until stopped. */
const next = vi.hoisted(() => ({ exit: 0 as number | 'stop' }));

vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { cmd: string; args: string[]; cwd: string }) => {
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        // The run, as the runtime would leave it: a log line and a record.
        const outDir = invocation.args[invocation.args.indexOf('--out-dir') + 1];
        const runDir = path.join(outDir, 'r1');
        fs.mkdirSync(runDir, { recursive: true });
        const source = invocation.args[invocation.args.indexOf('run') + 1];
        const now = new Date().toISOString();
        fs.writeFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
            runId: invocation.args.includes('--run-id') ? invocation.args[invocation.args.indexOf('--run-id') + 1] : 'r1', workflowName: 'top', sourcePath: source, startedAt: now, finishedAt: now, outDir: runDir
        }) + '\n');
        const exit = next.exit;
        fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify(
            exit === 1 ? { error: { message: 'ValueError: deep down', entityInstanceName: 'x', entityInstancePath: ['x'] } } : {}
        ));
        if (exit !== 'stop') {
            setTimeout(() => child.emit('close', exit, null), 0);
        }
        return child;
    },
    requestWorkflowStop: (run: any) => {
        run.stopRequested = true;
        setTimeout(() => run.child.emit('close', null, 'SIGTERM'), 0);
        return true;
    }
}));
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, type CliRunDriverConfig, type RunEndNotice } from '../src/cli-run-driver';
import { RunStreamForwarder } from '../src/run-stream-forwarder';

const RUN_CMD = 'test.ended.runWorkflow';
const STOP_CMD = 'test.ended.stop';

/** What happened, in order: each end told to the platform, each message to the person. */
let events: string[];
let ends: RunEndNotice[];
const originals: Record<string, any> = {};

function makeDriver(withHook = true) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'endedTest', customEditorViewType: 'ended.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.ended.set', get: 'test.ended.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false
    };
    const host: any = {
        overlay: { emitEvents: () => {} },
        requestRefresh: () => {},
        output: { show: vi.fn(), append: () => {}, appendLine: () => {} },
        ...(withHook
            ? {
                runEnded: (end: RunEndNotice) => {
                    ends.push(end);
                    events.push(`ended ${end.outcome}`);
                }
            }
            : {})
    };
    const driver = new CliRunDriver(config, host);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

function topFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-ended-'));
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    return file;
}

beforeEach(() => {
    resetRegisteredCommands();
    events = [];
    ends = [];
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string) => {
            events.push(`told ${message}`);
            return undefined;
        };
    }
});
afterEach(() => {
    for (const [kind, original] of Object.entries(originals)) {
        (vscode.window as any)[kind] = original;
    }
});

describe('the end of a run, told to the platform', () => {
    it('is clean, with the file, the graph and the run folder, before the person is told', async () => {
        next.exit = 0;
        makeDriver();
        const file = topFile();
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });

        expect(result).toBe(true);
        expect(ends).toEqual([{
            sourceUri: vscode.Uri.file(file).toString(),
            scope: 'top',
            outcome: 'clean',
            runDir: expect.stringMatching(/r1$/)
        }]);
        expect(events).toEqual(['ended clean', 'told Workflow run finished.']);
    });

    it('is failed, with what went wrong, before the person is told', async () => {
        next.exit = 1;
        makeDriver();
        const file = topFile();
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(ends).toHaveLength(1);
        expect(ends[0]).toMatchObject({ outcome: 'failed', scope: 'top', headline: 'Run failed in x: ValueError: deep down' });
        expect(ends[0].runDir).toMatch(/r1$/);
        expect(events[0]).toBe('ended failed');
        expect(events.slice(1).some(event => event.startsWith('told Run failed'))).toBe(true);
    });

    it('is stopped when the person stops it', async () => {
        next.exit = 'stop';
        makeDriver();
        const file = topFile();
        const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        await new Promise(resolve => setTimeout(resolve, 20));
        await vscode.commands.executeCommand(STOP_CMD);
        await running;

        expect(ends).toEqual([{ sourceUri: vscode.Uri.file(file).toString(), outcome: 'stopped' }]);
        expect(events.indexOf('ended stopped')).toBeLessThan(events.indexOf('told Workflow run canceled.'));
    });

    it('is told to the platform and the person when a wait of the chat throws', async () => {
        next.exit = 0;
        const driver = makeDriver();
        (driver as any).runEndListeners.add(() => {
            throw new Error('a wait that fails');
        });
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' });

        expect(result).toBe(true);
        expect(events).toEqual(['ended clean', 'told Workflow run finished.']);
    });

    it('is not told to a platform without the hook, and the run ends as before', async () => {
        next.exit = 0;
        makeDriver(false);
        const result = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' });

        expect(result).toBe(true);
        expect(ends).toEqual([]);
        expect(events).toEqual(['told Workflow run finished.']);
    });
});

describe("how the run's process ended, told to its stream", () => {
    // The diagram reads by it a firing whose end never came, where the run's own
    // last event says no status (`RunStreamForwarder.stop`).
    for (const [exit, said] of [[0, 'succeeded'], [1, 'failed'], ['stop', 'stopped']] as const) {
        it(`is ${said} for a run that ${exit === 'stop' ? 'the person stops' : `exits ${exit}`}`, async () => {
            const told = vi.spyOn(RunStreamForwarder.prototype, 'tellProcessEnd');
            next.exit = exit;
            makeDriver();
            const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${topFile()}`, workflowName: 'top' });
            if (exit === 'stop') {
                await new Promise(resolve => setTimeout(resolve, 20));
                await vscode.commands.executeCommand(STOP_CMD);
            }
            await running;
            expect(told.mock.calls.map(call => call[0])).toEqual([said]);
            told.mockRestore();
        });
    }
});
