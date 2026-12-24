/**
 * The window closes on a run stopped by stages (`CliRunDriver.dispose`), in
 * an extension host that is shutting down: the run's output channel is
 * closed (its writes throw `Channel has been closed`), the diagram's webview
 * is gone (its events throw), and what the driver releases may throw too.
 * The run is sent its first signal all the same, before anything else, and
 * the host does not wait for it. A press of Stop in a live host keeps its
 * signal when what it would say cannot be said. A product that says nothing
 * is sent nothing at the close, as before.
 *
 * The stop is the real one (`process-control.ts`); only the spawn is a fake,
 * and `process.kill` records the signals instead of sending them.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

const started = vi.hoisted(() => [] as Array<{ args: string[]; child: any }>);

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: (invocation: { args: string[] }) => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 6200 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            started.push({ args: invocation.args, child });
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, type CliRunDriverConfig } from '../src/cli-run-driver';
import type { WorkflowStopStages } from '../src/process-control';

const RUN_CMD = 'test.close.runWorkflow';
const STOP_CMD = 'test.close.stop';
const TWICE: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'] };
const closed = (): never => {
    throw new Error('Channel has been closed');
};

/** What the host has lost: its output, its webviews, its notifications, its progress. */
let gone: { output: boolean; webview: boolean; notifications: boolean; progress: boolean };
let signals: Array<[number, string | number | undefined]>;
/** The order of what the driver did: each signal, each line, each event. */
let order: string[];
let skew: number;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}): CliRunDriver {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'closeTest', customEditorViewType: 'close.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.close.set', get: 'test.close.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        ...more
    };
    const write = (line: string): void => {
        order.push(`line ${line}`);
        if (gone.output) {
            closed();
        }
    };
    const driver = new CliRunDriver(config, {
        overlay: {
            publish: () => {},
            emitEvents: (_uri: string, events: unknown[]) => {
                order.push(`event ${JSON.stringify(events)}`);
                if (gone.webview) {
                    throw new Error('Webview is disposed');
                }
            }
        },
        requestRefresh: () => {},
        output: { show: () => {}, append: write, appendLine: write }
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

/** Starts a run of a new file, and waits for its process. */
async function startRun(): Promise<{ running: Thenable<unknown>; child: any }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-close-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    const before = started.length;
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(before + 1));
    return { running, child: started[before].child };
}

/**
 * The run ends where the test can read it. In a host that has shut down
 * nothing is left to hear its end; here the host comes back for it.
 */
async function endRun(run: { running: Thenable<unknown>; child: any }, code: number | null, signal: string | null): Promise<void> {
    gone = { output: false, webview: false, notifications: false, progress: false };
    run.child.emit('close', code, signal);
    await run.running;
}

/** The host shuts down: everything it shows is gone. */
function hostGone(): void {
    gone = { output: true, webview: true, notifications: true, progress: true };
}

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    gone = { output: false, webview: false, notifications: false, progress: false };
    signals = [];
    order = [];
    skew = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        signals.push([pid, signal]);
        order.push(`signal ${pid} ${String(signal)}`);
        return true;
    }) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = (message: string) => {
            order.push(`told ${message}`);
            if (gone.notifications) {
                throw new Error('Canceled');
            }
            return Promise.resolve(undefined);
        };
    }
    originals.withProgress = (vscode.window as any).withProgress;
    (vscode.window as any).withProgress = async (_options: unknown, task: (progress: { report(value: unknown): void }) => Promise<unknown>) =>
        task({
            report: (value: unknown) => {
                order.push(`progress ${JSON.stringify(value)}`);
                if (gone.progress) {
                    throw new Error('Canceled');
                }
            }
        });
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

describe('the window closed on a run stopped by stages', () => {
    it('sends the first signal before anything else, with the output, the webview and the notifications gone, and throws nothing', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        order.length = 0;
        hostGone();

        expect(() => driver.dispose()).not.toThrow();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        expect(order[0]).toBe(`signal -${run.child.pid} SIGINT`);
        expect(run.child.kill).not.toHaveBeenCalled();
        await endRun(run, null, 'SIGINT');
    });

    it('sends it though every release after it throws, and still releases the rest', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        order.length = 0;
        hostGone();
        // Two runs the diagram follows, whose stops throw (their webview is gone).
        const released: string[] = [];
        const followed = (driver as any).followedRuns as Map<string, unknown>;
        for (const key of ['file:///a', 'file:///b']) {
            followed.set(key, { forwarder: { stop: () => {
                released.push(key);
                order.push(`released ${key}`);
                throw new Error('Webview is disposed');
            } } });
        }
        (driver as any).stopLiveOverlayWatchTimer = () => closed();

        expect(() => driver.dispose()).not.toThrow();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        expect(released).toEqual(['file:///a', 'file:///b']);
        // The signal first: what is released after it waits on nothing of the run's.
        expect(order.filter(entry => /^(signal|released)/.test(entry))).toEqual([
            `signal -${run.child.pid} SIGINT`, 'released file:///a', 'released file:///b'
        ]);
        await endRun(run, null, 'SIGINT');
    });

    it('does not wait for the run: dispose returns at once, with the run still going', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        hostGone();
        let settled = false;
        void Promise.resolve(run.running).then(() => (settled = true));

        const result = driver.dispose() as unknown;

        expect(result).toBeUndefined();
        expect(settled).toBe(false);
        await endRun(run, null, 'SIGINT');
    });

    it('sends the signal with its kill bound given, and does not throw where the timer cannot be set', async () => {
        const driver = makeDriver({ runStop: { signals: ['SIGINT'], killAfterMs: 60_000 } });
        const run = await startRun();
        hostGone();
        vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((() => closed()) as any);

        expect(() => driver.dispose()).not.toThrow();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        vi.mocked(globalThis.setTimeout).mockRestore();
        await endRun(run, null, 'SIGINT');
    });

    it('sends nothing to a run a press has already stopped', async () => {
        const driver = makeDriver({ runStop: TWICE });
        const run = await startRun();
        skew += 1000;
        await vscode.commands.executeCommand(STOP_CMD);
        hostGone();

        driver.dispose();

        expect(signals).toEqual([[-run.child.pid, 'SIGINT']]);
        await endRun(run, null, 'SIGINT');
    });

    it('sends nothing for a product that says nothing, as before', async () => {
        const driver = makeDriver();
        const run = await startRun();
        hostGone();

        expect(() => driver.dispose()).not.toThrow();

        expect(signals).toEqual([]);
        expect(run.child.kill).not.toHaveBeenCalled();
        await endRun(run, 0, null);
    });
});

describe('a press of Stop in a live host whose output, progress or notifications throw', () => {
    for (const lost of ['output', 'progress', 'notifications', 'webview'] as const) {
        it(`keeps its signal, and counts it, with the ${lost} throwing`, async () => {
            makeDriver({ runStop: TWICE });
            const run = await startRun();
            order.length = 0;
            gone[lost] = true;

            skew += 1000;
            await Promise.resolve(vscode.commands.executeCommand(STOP_CMD)).catch(() => undefined);
            skew += 1000;
            await Promise.resolve(vscode.commands.executeCommand(STOP_CMD)).catch(() => undefined);

            expect(signals).toEqual([[-run.child.pid, 'SIGINT'], [-run.child.pid, 'SIGINT']]);
            expect(order[0]).toBe(`signal -${run.child.pid} SIGINT`);
            await endRun(run, null, 'SIGINT');
        });
    }
});
