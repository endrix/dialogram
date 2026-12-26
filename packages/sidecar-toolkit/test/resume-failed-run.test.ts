/**
 * The agent that fixed a failed run proposes resuming it: its chat tool runs
 * the driver's command, which asks the person, then resumes the run from its
 * last completed step -- where it failed -- with what ran before replayed.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resetRegisteredCommands } from './vscode-mock';

/**
 * Each spawn: a plain run fails (leaving a record and a three-step trace), a
 * resumed one succeeds. Decided by the arguments, not by a count: a count is
 * shared by every test in the file, so a resumed run that started late counted
 * as the next test's first run, which then did not fail.
 */
const spawns: string[][] = [];
vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { args: string[] }) => {
        spawns.push(invocation.args);
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        const fails = !invocation.args.includes('--resume-from');
        if (fails) {
            const outDir = invocation.args[invocation.args.indexOf('--out-dir') + 1];
            const runDir = path.join(outDir, 'r1');
            fs.mkdirSync(runDir, { recursive: true });
            const now = new Date().toISOString();
            fs.writeFileSync(path.join(outDir, 'run-log.jsonl'), JSON.stringify({
                runId: invocation.args.includes('--run-id') ? invocation.args[invocation.args.indexOf('--run-id') + 1] : 'r1', workflowName: 'top', sourcePath: invocation.args[invocation.args.indexOf('run') + 1],
                startedAt: now, finishedAt: now, outDir: runDir
            }) + '\n');
            fs.writeFileSync(path.join(runDir, 'run.wf-run.json'), JSON.stringify({
                error: { message: 'ValueError: no', entityInstancePath: ['m', 'x'] }
            }));
            fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({
                version: 1,
                steps: [1, 2, 3].map(step => ({ step, actorInstanceName: 'a', journalSeq: step }))
            }));
        }
        setTimeout(() => child.emit('close', fails ? 1 : 0, null), 0);
        return child;
    },
    requestWorkflowStop: () => true
}));
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class { constructor(_o: unknown) {} start(): void {} stop(): void {} }
}));

import { CliRunDriver, resumeFailedRunCommandId, type CliRunDriverConfig } from '../src/cli-run-driver';
import { resumeFailedRunTool } from '../src/sidecar-diagram-profile';

const RUN_CMD = 'test.resume.runWorkflow';

function makeDriver(canResume = true, confirmInChat?: (confirm: any, sourceUri: string) => Promise<{ choice?: string } | undefined>) {
    const config: CliRunDriverConfig = {
        settingsNamespace: 'wfLang', customEditorViewType: 'workflow.networkDiagram',
        cliCommandSettingKey: 'wfpyCommand', cliCommandDefault: 'fake-wfpy', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD, stopWorkflowCommandId: 'test.resume.stop',
        agentToolConfigCommands: { set: 'test.resume.set', get: 'test.resume.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        ...(canResume ? { cliResumeArgs: (dir: string, step: number) => ['--resume-from', dir, '--at-step', String(step)] } : {}),
        elicitSocket: false
    };
    const driver = new CliRunDriver(config, {
        overlay: { emitEvents: () => {} },
        requestRefresh: () => {},
        output: { show: () => {}, append: () => {}, appendLine: () => {} },
        confirmInChat
    } as any);
    driver.registerCommands({ subscriptions: [] } as any);
    return driver;
}

let answer: string | undefined;
let asked: string[];
const originals: any = {};

beforeEach(() => {
    resetRegisteredCommands();
    spawns.length = 0;
    asked = [];
    originals.info = (vscode.window as any).showInformationMessage;
    originals.error = (vscode.window as any).showErrorMessage;
    (vscode.window as any).showInformationMessage = async (message: string) => {
        asked.push(message);
        return message.startsWith("The chat's fix") ? answer : undefined;
    };
    (vscode.window as any).showErrorMessage = async () => undefined;
});
afterEach(() => {
    (vscode.window as any).showInformationMessage = originals.info;
    (vscode.window as any).showErrorMessage = originals.error;
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const tempDirs: string[] = [];

async function failRun(): Promise<string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-failed-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.py');
    fs.writeFileSync(file, '# top\n');
    await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, workflowName: 'top' });
    return file;
}

/**
 * The resume starts its run without awaiting it (a run can outlast a tool
 * call), so a test that expects the resumed run waits for the run's own last
 * word, "Workflow run finished.", said after the diagram refresh and after the
 * failed run is forgotten. A fixed pause let the run end in the next test; the
 * child's `close` is not the end either, the driver still has work after it.
 * Under the default 5 s test timeout, so a slow machine fails here, by name.
 */
async function resumedRun(): Promise<void> {
    await vi.waitFor(() => expect(asked).toContain('Workflow run finished.'), { timeout: 4000 });
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('resuming a failed run when the agent proposes it', () => {
    it('asks the person, then resumes from the last completed step', async () => {
        makeDriver();
        const file = await failRun();
        answer = 'Resume';

        const result = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        await resumedRun();

        expect(asked.some(q => q.includes('Resume the run of top from where it failed (x (in m))'))).toBe(true);
        expect(result).toContain('resuming from where it failed');
        const resumed = spawns[1];
        expect(resumed.slice(resumed.indexOf('--resume-from'))).toEqual(
            expect.arrayContaining(['--resume-from', '--at-step', '3'])
        );
    });

    it('does not resume when the person says not now', async () => {
        makeDriver();
        const file = await failRun();
        answer = 'Not now';

        const result = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });

        expect(result).toContain('chose not to resume');
        expect(spawns).toHaveLength(1);
    });

    it('finds the failed run from a nested workflow’s file too', async () => {
        makeDriver();
        await failRun();
        answer = 'Resume';

        await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file: '/w/layers/nested.py' });
        await resumedRun();

        expect(spawns).toHaveLength(2);
    });

    it('has nothing to resume once the workflow has run clean', async () => {
        makeDriver();
        const file = await failRun();
        answer = 'Resume';
        await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file });
        await resumedRun(); // the resumed run succeeds

        const again = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        expect(again).toContain('no failed run to resume');
    });

    it('says so when the runtime cannot resume', async () => {
        makeDriver(false);
        const file = await failRun();
        const result = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        expect(result).toContain('cannot resume');
    });
});

describe('asked in the chat', () => {
    it('asks in the chat on the run\u2019s diagram, not with a notification', async () => {
        const confirms: Array<{ confirm: any; sourceUri: string }> = [];
        makeDriver(true, async (confirm, sourceUri) => {
            confirms.push({ confirm, sourceUri });
            return { choice: 'Resume' };
        });
        const file = await failRun();

        const result = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        await resumedRun();

        expect(confirms).toHaveLength(1);
        expect(confirms[0].sourceUri).toContain('top.py');
        expect(confirms[0].confirm.choices).toEqual(['Resume', 'Not now']);
        expect(confirms[0].confirm.text).toContain('from where it failed (x (in m))');
        expect(asked.some(q => q.startsWith("The chat's fix"))).toBe(false);
        expect(result).toContain('resuming');
        expect(spawns).toHaveLength(2);
    });

    it('takes a decline in the chat as not now', async () => {
        makeDriver(true, async () => ({}));
        const file = await failRun();
        const result = await vscode.commands.executeCommand<string>(resumeFailedRunCommandId(RUN_CMD), { file });
        expect(result).toContain('chose not to resume');
        expect(spawns).toHaveLength(1);
    });

    it('falls back to a notification when no chat can ask', async () => {
        makeDriver(true, async () => undefined);
        const file = await failRun();
        answer = 'Resume';
        await vscode.commands.executeCommand(resumeFailedRunCommandId(RUN_CMD), { file });
        await resumedRun();
        expect(asked.some(q => q.startsWith("The chat's fix"))).toBe(true);
        expect(spawns).toHaveLength(2);
    });
});

describe('the chat tool', () => {
    it('runs the driver’s command with the session’s file and returns its answer', async () => {
        const tool = resumeFailedRunTool(RUN_CMD);
        const calls: unknown[] = [];
        vscode.commands.registerCommand(resumeFailedRunCommandId(RUN_CMD), async (args: unknown) => {
            calls.push(args);
            return 'The run is resuming from where it failed.';
        });

        expect(tool.name).toBe('resume_failed_run');
        expect(await tool.handler('/w/top.py', {})).toBe('The run is resuming from where it failed.');
        expect(calls).toEqual([{ file: '/w/top.py' }]);
    });
});
