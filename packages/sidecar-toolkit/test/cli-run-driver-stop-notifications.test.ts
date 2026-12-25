/**
 * A stop by stages tells the person how the stop stands on the run's own
 * progress notification, which ends with the run, and on the diagram's Stop.
 * It opens no notification of its own: VS Code closes none it has shown, so
 * one would stay, on screen or in the notification centre, after the run
 * has ended, a closed or reloaded window's run included.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

const started = vi.hoisted(() => [] as Array<{ child: any }>);

vi.mock('../src/process-control.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/process-control.js')>();
    return {
        ...actual,
        spawnWorkflowProcess: () => {
            const child: any = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.pid = 8200 + started.length;
            child.killed = false;
            child.kill = vi.fn(() => true);
            started.push({ child });
            return child;
        }
    };
});
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, type CliRunDriverConfig } from '../src/cli-run-driver';

const RUN_CMD = 'test.notes.runWorkflow';
const STOP_CMD = 'test.notes.stop';

/** Every notification shown: a message (which VS Code never closes) or a progress (open until its task ends). */
let shown: Array<{ kind: 'message' | 'progress'; text: string; open: boolean; reports: string[] }>;
let skew: number;
const originals: Record<string, any> = {};
const tempDirs: string[] = [];

function makeDriver(more: Partial<CliRunDriverConfig> = {}): CliRunDriver {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'notesTest', customEditorViewType: 'notes.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: 'test.notes.set', get: 'test.notes.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        runStop: { signals: ['SIGINT', 'SIGINT'] },
        ...more
    };
    const driver = new CliRunDriver(config, {
        overlay: { publish: () => {}, emitEvents: () => {} },
        requestRefresh: () => {},
        output: { show: () => {}, append: () => {}, appendLine: () => {} }
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

async function startRun(): Promise<{ running: Thenable<unknown>; child: any }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-notes-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    const before = started.length;
    const running = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    await vi.waitFor(() => expect(started.length).toBe(before + 1));
    return { running, child: started[before].child };
}

async function press(): Promise<void> {
    skew += 1000;
    await vscode.commands.executeCommand(STOP_CMD);
}

/** What the status bar said for a moment, in order. */
let statusSaid: string[];

/** A notification about the stop: one that says the run is stopping, or is being killed. */
const ofTheStop = (text: string): boolean => /stopping|being killed|Stop again/i.test(text);

beforeEach(() => {
    resetRegisteredCommands();
    started.length = 0;
    shown = [];
    statusSaid = [];
    skew = 0;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill);
    for (const kind of ['showInformationMessage', 'showErrorMessage', 'showWarningMessage'] as const) {
        originals[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = (text: string) => {
            shown.push({ kind: 'message', text, open: true, reports: [] });
            return Promise.resolve(undefined);
        };
    }
    originals.setStatusBarMessage = (vscode.window as any).setStatusBarMessage;
    (vscode.window as any).setStatusBarMessage = (text: string) => {
        statusSaid.push(text);
        return { dispose: () => {} };
    };
    originals.withProgress = (vscode.window as any).withProgress;
    (vscode.window as any).withProgress = async (options: { title?: string }, task: (progress: { report(value: { message?: string }): void }) => Promise<unknown>) => {
        const note = { kind: 'progress' as const, text: options.title ?? '', open: true, reports: [] as string[] };
        shown.push(note);
        try {
            return await task({ report: value => void note.reports.push(value.message ?? '') });
        } finally {
            note.open = false;
        }
    };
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

describe('the notifications of a stop by stages', () => {
    it('are none of its own: the run\'s progress says each stage and what the next press does, and ends with the run', async () => {
        makeDriver();
        const run = await startRun();
        await press();
        await press();
        await press();

        const progress = shown.find(note => note.kind === 'progress')!;
        expect(progress.reports.filter(ofTheStop)).toEqual([
            'stopping (Stop again: Stop at once)',
            'stopping (Stop again: Kill the run)',
            'being killed'
        ]);
        expect(shown.filter(note => note.kind === 'message' && ofTheStop(note.text))).toEqual([]);

        run.child.emit('close', null, 'SIGKILL');
        await run.running;
        // Nothing of the stop is left open once the run has ended.
        expect(shown.filter(note => note.open && (ofTheStop(note.text) || note.reports.some(ofTheStop)))).toEqual([]);
    });

    it('are none at the window\'s close: the run is sent its signal and nothing is shown', async () => {
        const driver = makeDriver();
        const run = await startRun();
        const before = shown.length;

        driver.dispose();

        expect(shown.slice(before)).toEqual([]);
        expect(shown.filter(note => note.kind === 'message' && ofTheStop(note.text))).toEqual([]);
        run.child.emit('close', null, 'SIGINT');
        await run.running;
    });

    it('leave no notification for a press that found the run ended', async () => {
        makeDriver();
        const run = await startRun();
        (process.kill as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
            throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        });
        run.child.kill.mockImplementation(() => false);
        await press();

        expect(shown.filter(note => note.kind === 'message')).toEqual([]);
        expect(statusSaid).toEqual(['The run could not be signalled: it may have ended already.']);
        run.child.emit('close', 0, null);
        await run.running;
    });
});

describe('what a press of Stop, or a start, says about a run that is over, absent, or soon over', () => {
    it('says on the status bar that there is no run to stop', async () => {
        makeDriver();

        await press();

        expect(shown).toEqual([]);
        expect(statusSaid).toEqual(['No workflow run is currently active.']);
    });

    it('says the stop of a product with no stages on the run\'s progress, which ends with the run', async () => {
        makeDriver({ runStop: undefined });
        const run = await startRun();

        await press();
        const progress = shown.find(note => note.kind === 'progress')!;
        expect(progress.reports.at(-1)).toBe('stopping (SIGTERM sent)');
        expect(shown.filter(note => note.kind === 'message' && /Stop requested/.test(note.text))).toEqual([]);

        run.child.emit('close', null, 'SIGTERM');
        await run.running;
        expect(progress.open).toBe(false);
    });

    it('says on the status bar that a run is already active, since that run will end', async () => {
        makeDriver();
        const run = await startRun();

        const refused = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: 'file:///elsewhere/other.py', workflowName: 'other' });

        expect(refused).toEqual({ error: 'A workflow run is already active (top). Stop it before starting another run.' });
        expect(shown.filter(note => note.kind === 'message')).toEqual([]);
        expect(statusSaid).toEqual(['A workflow run is already active (top). Stop it before starting another run.']);
        run.child.emit('close', 0, null);
        await run.running;
    });

    it('says on the status bar that a run waits for its inputs, since that wait will end', async () => {
        makeDriver({ planRun: async () => ({ workflowName: 'top', inputs: [{ name: 'text' }] }) });
        originals.showInputBox = (vscode.window as any).showInputBox;
        let answer!: (value: string | undefined) => void;
        (vscode.window as any).showInputBox = () => new Promise<string | undefined>(resolve => { answer = resolve; });
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-notes-'));
        tempDirs.push(dir);
        const file = path.join(dir, 'top.py');
        fs.writeFileSync(file, '# top\n');
        const waiting = vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        await vi.waitFor(() => expect(answer).toBeDefined());

        const refused = await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });

        expect(refused).toEqual({ error: 'A run is waiting for its inputs: answer or cancel it first.' });
        expect(shown.filter(note => note.kind === 'message')).toEqual([]);
        expect(statusSaid).toEqual(['A run is waiting for its inputs: answer or cancel it first.']);
        answer(undefined);
        await waiting;
    });
});

describe('one stop, one notice', () => {
    const stoppedNotices = () => shown.filter(note => note.kind === 'message' && /was stopped/.test(note.text));

    it('for a press, then the extensions restarted and started again: the new driver tells nothing of it', async () => {
        const first = makeDriver();
        const run = await startRun();
        await press();
        run.child.emit('close', null, 'SIGINT');
        await run.running;
        first.dispose();
        resetRegisteredCommands();
        makeDriver();
        await press();

        expect(stoppedNotices()).toHaveLength(1);
    });

    it('for a stop by the window\'s close, and for a press followed by the close, whenever the run ends after', async () => {
        const driver = makeDriver();
        const closed = await startRun();
        driver.dispose();
        closed.child.emit('close', null, 'SIGINT');
        await closed.running;
        expect(stoppedNotices()).toHaveLength(1);

        resetRegisteredCommands();
        const again = makeDriver();
        const pressed = await startRun();
        await press();
        again.dispose();
        pressed.child.emit('close', null, 'SIGINT');
        await pressed.running;
        expect(stoppedNotices()).toHaveLength(2);
    });
});
