// The CliRunDriver owns the per-entity agent-tool override state that used to
// live in extension-core's glsp-activation: the `setAgentToolConfig` /
// `getAgentToolConfig` commands mutate it, a memento-backed accessor persists
// it, and the `run` command consumes it when building the CLI args. These tests
// exercise all three through the toolkit vscode-mock's command registry and a
// faked run spawn.
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { openWorkspaceFolders, resetRegisteredCommands, resetWorkspace } from './vscode-mock';

// Fake the CLI spawn so the run command completes deterministically without a
// real child process, capturing the invocation so we can assert the args that
// the agent-tool overrides produced.
const spawnCalls: Array<{ cmd: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv }> = [];
vi.mock('../src/process-control.js', () => ({
    spawnWorkflowProcess: (invocation: { cmd: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv }) => {
        spawnCalls.push(invocation);
        const child: any = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        // Resolve the run on the next tick with a clean exit.
        setTimeout(() => child.emit('close', 0, null), 0);
        return child;
    },
    requestWorkflowStop: () => true
}));

// The read-only SSE stream is best-effort and irrelevant here; stub it out.
vi.mock('../src/run-event-stream-client.js', () => ({
    RunEventStreamClient: class {
        constructor(_opts: unknown) {}
        start(): void {}
        stop(): void {}
    }
}));

import { CliRunDriver, type CliRunDriverConfig, type AgentToolEntitySettings } from '../src/cli-run-driver';

const SET_CMD = 'test.setAgentToolConfig';
const GET_CMD = 'test.getAgentToolConfig';
const RUN_CMD = 'test.runWorkflow';
const STOP_CMD = 'test.stopWorkflow';

function makeOverrideState() {
    let stored: Record<string, AgentToolEntitySettings> | undefined;
    return {
        get: (): Record<string, AgentToolEntitySettings> | undefined => stored,
        update: (value: Record<string, AgentToolEntitySettings>): Thenable<void> => {
            stored = value;
            return Promise.resolve();
        },
        peek: (): Record<string, AgentToolEntitySettings> | undefined => stored
    };
}

function makeConfig(overrideState: CliRunDriverConfig['overrideState']): CliRunDriverConfig {
    return {
        settingsNamespace: 'wfLang',
        customEditorViewType: 'workflow.networkDiagram',
        cliCommandSettingKey: 'wfpyCommand',
        cliCommandDefault: 'fake-wfpy',
        cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir',
        liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools',
        agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy',
        agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry',
        agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: RUN_CMD,
        stopWorkflowCommandId: STOP_CMD,
        agentToolConfigCommands: { set: SET_CMD, get: GET_CMD },
        overrideState
    };
}

function makeHost() {
    const appended: string[] = [];
    return {
        overlay: { emitEvents: () => {} },
        requestRefresh: () => {},
        output: {
            show: () => {},
            append: (v: string) => void appended.push(v),
            appendLine: (v: string) => void appended.push(v)
        } as unknown as vscode.OutputChannel,
        appended
    };
}

function makeContext() {
    return { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscode.ExtensionContext;
}

describe('CliRunDriver agent-tool overrides', () => {
    beforeEach(() => {
        spawnCalls.length = 0;
        resetRegisteredCommands();
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers both config commands alongside run/stop/resume and the chat\'s run', () => {
        const overrideState = makeOverrideState();
        const driver = new CliRunDriver(makeConfig(overrideState), makeHost() as any);
        const context = makeContext();
        driver.registerCommands(context);
        // run + stop + resume-failed + run-from-chat + set + get
        expect(context.subscriptions.length).toBe(6);
    });

    it('set mutates + persists via the accessor, get reads current', async () => {
        const overrideState = makeOverrideState();
        const driver = new CliRunDriver(makeConfig(overrideState), makeHost() as any);
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(SET_CMD, { entityName: 'stage-a', enabled: true, auth: 'allow-all' });
        expect(overrideState.peek()).toEqual({ 'stage-a': { enabled: true, auth: 'allow-all' } });

        const got = await vscode.commands.executeCommand(GET_CMD, 'stage-a');
        expect(got).toEqual({ enabled: true, auth: 'allow-all' });

        // Disabling removes the entry and re-persists.
        await vscode.commands.executeCommand(SET_CMD, { entityName: 'stage-a', enabled: false, auth: 'allow-all' });
        expect(overrideState.peek()).toEqual({});

        const gone = await vscode.commands.executeCommand(GET_CMD, 'stage-a');
        expect(gone).toEqual({ enabled: false, auth: 'deny-all' });
    });

    it('restores persisted overrides at registration time', async () => {
        const overrideState = makeOverrideState();
        await overrideState.update({ preset: { enabled: true, auth: 'policy' } });
        const driver = new CliRunDriver(makeConfig(overrideState), makeHost() as any);
        driver.registerCommands(makeContext());

        const got = await vscode.commands.executeCommand(GET_CMD, 'preset');
        expect(got).toEqual({ enabled: true, auth: 'policy' });
    });

    it('run spawn consumes the overrides map (args reflect an enabled override)', async () => {
        const overrideState = makeOverrideState();
        const driver = new CliRunDriver(makeConfig(overrideState), makeHost() as any);
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(SET_CMD, { entityName: 'stage-a', enabled: true, auth: 'allow-all' });

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-'));
        const file = path.join(dir, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });

        expect(spawnCalls.length).toBe(1);
        const args = spawnCalls[0].args;
        expect(args).toContain('--agent-tools');
        const authIdx = args.indexOf('--agent-tool-auth');
        expect(authIdx).toBeGreaterThanOrEqual(0);
        expect(args[authIdx + 1]).toBe('allow-all');
    });

    it('run spawn omits agent-tool flags when no override is enabled', async () => {
        const overrideState = makeOverrideState();
        const driver = new CliRunDriver(makeConfig(overrideState), makeHost() as any);
        driver.registerCommands(makeContext());

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-'));
        const file = path.join(dir, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });

        expect(spawnCalls.length).toBe(1);
        expect(spawnCalls[0].args).not.toContain('--agent-tools');
        expect(spawnCalls[0].args).not.toContain('--agent-tool-auth');
    });
});

describe('CliRunDriver: where a run starts', () => {
    const temps: string[] = [];
    beforeEach(() => {
        spawnCalls.length = 0;
        resetRegisteredCommands();
    });
    afterEach(() => {
        resetWorkspace();
        for (const dir of temps.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('starts in the file’s workspace folder, not at a `.git` above it, and in the file’s own folder outside every folder', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-home-')));
        temps.push(home);
        fs.mkdirSync(path.join(home, '.git'));
        const folder = path.join(home, 'project');
        fs.mkdirSync(path.join(folder, 'flows'), { recursive: true });
        const file = path.join(folder, 'flows', 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');
        fs.mkdirSync(path.join(home, 'loose'));
        const loose = path.join(home, 'loose', 'pipeline.py');
        fs.writeFileSync(loose, '# fixture\n', 'utf8');
        openWorkspaceFolders(folder);
        const driver = new CliRunDriver(makeConfig(makeOverrideState()), makeHost() as any);
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${loose}` });

        expect(spawnCalls.map(call => call.cwd)).toEqual([folder, path.join(home, 'loose')]);
    });

    it('is given the variables the product’s folder-list settings name, and says so', async () => {
        const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-vars-')));
        temps.push(folder);
        const file = path.join(folder, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');
        openWorkspaceFolders(folder);
        let roots: string[] = ['skills', path.resolve('/opt/skills'), '${nope}/skills'];
        Object.assign(vscode.workspace, {
            getConfiguration: () => ({ get: <T>(key: string, fallback?: T) => (key === 'roots' ? roots as T : fallback) })
        });
        const host = makeHost();
        const driver = new CliRunDriver(
            { ...makeConfig(makeOverrideState()), cliEnvironment: [{ variable: 'X_ROOTS', folderListSettingKey: 'roots' }] },
            host as any
        );
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        const value = [path.join(folder, 'skills'), path.resolve('/opt/skills')].join(path.delimiter);
        expect(spawnCalls[0].env?.X_ROOTS).toBe(value);
        expect(spawnCalls[0].env?.PATH).toBe(process.env.PATH);
        expect(host.appended).toContain(`[wf-lang] X_ROOTS=${value}`);
        // An entry it cannot read is left out of the variable, and the run says so.
        expect(host.appended).toContainEqual(expect.stringMatching(/^\[wf-lang\] wfLang\.roots: '\$\{nope\}\/skills' is left out/));

        // Nothing listed: the run inherits the extension's environment as it is.
        roots = [];
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        expect(spawnCalls[1].env).toBeUndefined();
    });

    it('is given the variables the product’s variables setting names, and says so', async () => {
        const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-setting-')));
        temps.push(folder);
        const file = path.join(folder, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');
        openWorkspaceFolders(folder);
        const variables = { X_TOOL: '${workspaceFolder}/bin/tool', X_BAD: '${nope}', X_API_KEY: 'sk-123' };
        Object.assign(vscode.workspace, {
            getConfiguration: () => ({ get: <T>(key: string, fallback?: T) => (key === 'variables' ? variables as T : fallback) })
        });
        const host = makeHost();
        const driver = new CliRunDriver({ ...makeConfig(makeOverrideState()), cliVariablesSettingKey: 'variables' }, host as any);
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });
        expect(spawnCalls[0].env?.X_TOOL).toBe(`${folder}/bin/tool`);
        expect(spawnCalls[0].env?.PATH).toBe(process.env.PATH);
        expect(spawnCalls[0].env).not.toHaveProperty('X_BAD');
        expect(host.appended).toContain(`[wf-lang] X_TOOL=${folder}/bin/tool`);
        expect(host.appended).toContain('[wf-lang] wfLang.variables: X_BAD is left out: it names a variable or a folder that is not known here');
        // A key is given to the run, and its value kept out of the output.
        expect(spawnCalls[0].env?.X_API_KEY).toBe('sk-123');
        expect(host.appended).toContain('[wf-lang] X_API_KEY=(hidden)');
        expect(host.appended.join('\n')).not.toContain('sk-123');
    });
});

describe('CliRunDriver: where a run writes', () => {
    const temps: string[] = [];
    beforeEach(() => {
        spawnCalls.length = 0;
        resetRegisteredCommands();
    });
    afterEach(() => {
        resetWorkspace();
        for (const dir of temps.splice(0)) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('takes the run folder the workspace folder of the file sets, where the live overlay is read too', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-out-')));
        temps.push(root);
        const [first, second] = ['first', 'second'].map(name => {
            fs.mkdirSync(path.join(root, name));
            const file = path.join(root, name, 'pipeline.py');
            fs.writeFileSync(file, '# fixture\n', 'utf8');
            return file;
        });
        openWorkspaceFolders(path.dirname(first), path.dirname(second));
        // Two folders open: the workspace sets one folder for runs, the second overrides it.
        Object.assign(vscode.workspace, {
            getConfiguration: (_section: string, scope?: vscode.Uri) => ({
                get: <T>(key: string, fallback?: T) => (key !== 'runOutputDir'
                    ? fallback
                    : (scope?.fsPath.startsWith(path.dirname(second)) ? 'runs-of-second' : 'runs') as T)
            })
        });
        const driver = new CliRunDriver(makeConfig(makeOverrideState()), makeHost() as any);
        driver.registerCommands(makeContext());

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${first}` });
        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${second}` });

        const outDirs = spawnCalls.map(call => call.args[call.args.indexOf('--out-dir') + 1]);
        expect(outDirs).toEqual([path.join(root, 'first', 'runs'), path.join(root, 'second', 'runs-of-second')]);
        fs.mkdirSync(outDirs[1]);
        fs.writeFileSync(path.join(outDirs[1], 'run.wf-viewer.live.json'), JSON.stringify({ runId: 'r1', running: true }));
        expect(await (driver as any).computeLiveOverlaySignature(vscode.Uri.file(second))).toMatch(/^r1\|1\|/);
    });
});

// The driver now owns the `run.wf-viewer.live.json` file knowledge (name, schema,
// and out-dir resolution) that extension-core's editor provider used to read
// directly. `watchLiveOverlay` registers interest in a source URI and an
// always-on poll publishes the overlay signature through `onLiveOverlaySignature`;
// the provider consumes it to drive live-execution glow refreshes.
describe('CliRunDriver live-overlay signature', () => {
    it('publishes the overlay signature: undefined when absent, a string once written, changing on rewrite, undefined on removal', async () => {
        const driver = new CliRunDriver(makeConfig(makeOverrideState()), makeHost() as any);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-overlay-'));
        const file = path.join(dir, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');
        const outDir = path.join(dir, 'wf-out');
        fs.mkdirSync(outDir, { recursive: true });
        const overlayPath = path.join(outDir, 'run.wf-viewer.live.json');

        const events: Array<{ uri: string; signature: string | undefined }> = [];
        const sub = driver.onLiveOverlaySignature((uri, signature) => events.push({ uri, signature }));
        const watch = driver.watchLiveOverlay(vscode.Uri.file(file));

        // Directly drive the poll so the assertions stay deterministic (the same
        // work the 500ms always-on interval performs).
        const poll = (): Promise<void> => (driver as any).pollWatchedLiveOverlays();

        await poll();
        expect(events.at(-1)?.signature).toBeUndefined();

        fs.writeFileSync(
            overlayPath,
            JSON.stringify({ runId: 'r1', running: true, active: [{ entityInstanceName: 'stage-a', entityInstancePath: ['top', 'stage-a'], fireCount: 1 }] }),
            'utf8'
        );
        await poll();
        const firstSignature = events.at(-1)?.signature;
        expect(typeof firstSignature).toBe('string');
        expect(firstSignature).toContain('stage-a');

        fs.writeFileSync(
            overlayPath,
            JSON.stringify({ runId: 'r1', running: true, active: [{ entityInstanceName: 'stage-a', entityInstancePath: ['top', 'stage-a'], fireCount: 2 }] }),
            'utf8'
        );
        await poll();
        expect(typeof events.at(-1)?.signature).toBe('string');
        expect(events.at(-1)?.signature).not.toBe(firstSignature);

        fs.rmSync(overlayPath);
        await poll();
        expect(events.at(-1)?.signature).toBeUndefined();

        watch.dispose();
        sub.dispose();
    });

    it('stops polling a source once its watch subscription is disposed', async () => {
        const driver = new CliRunDriver(makeConfig(makeOverrideState()), makeHost() as any);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-overlay-'));
        const file = path.join(dir, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');

        const events: Array<string | undefined> = [];
        driver.onLiveOverlaySignature((_uri, signature) => events.push(signature));
        const watch = driver.watchLiveOverlay(vscode.Uri.file(file));
        watch.dispose();

        await (driver as any).pollWatchedLiveOverlays();
        expect(events.length).toBe(0);
    });

    it('never polls a non-file source URI', async () => {
        const driver = new CliRunDriver(makeConfig(makeOverrideState()), makeHost() as any);
        const events: Array<string | undefined> = [];
        driver.onLiveOverlaySignature((_uri, signature) => events.push(signature));

        driver.watchLiveOverlay(vscode.Uri.parse('untitled:Untitled-1'));

        await (driver as any).pollWatchedLiveOverlays();
        expect(events.length).toBe(0);
    });
});


describe('CliRunDriver resuming a run at a step', () => {
    beforeEach(() => {
        resetRegisteredCommands();
        spawnCalls.length = 0;
    });

    const resumeArgs = (runDir: string, step: number) => ['--resume-from', runDir, '--at-step', String(step)];

    function fixture(steps: Array<Record<string, unknown>>): { file: string; runDir: string } {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-run-driver-resume-'));
        const file = path.join(dir, 'pipeline.py');
        fs.writeFileSync(file, '# fixture\n', 'utf8');
        const runDir = path.join(dir, 'wf-out', 'first');
        fs.mkdirSync(runDir, { recursive: true });
        fs.writeFileSync(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({ version: 1, steps }), 'utf8');
        return { file, runDir };
    }

    const STEPS = [
        { step: 1, actorInstanceName: 'c', journalSeq: 1 },
        { step: 2, actorInstanceName: 'p', journalSeq: 2 },
        { step: 3, actorInstanceName: 'c', journalSeq: 3 },
        { step: 4, actorInstanceName: 'p', journalSeq: 4 }
    ];

    function driverWith(cliResumeArgs?: CliRunDriverConfig['cliResumeArgs']) {
        const driver = new CliRunDriver({ ...makeConfig(makeOverrideState()), cliResumeArgs }, makeHost() as any);
        driver.registerCommands(makeContext());
        return driver;
    }

    it('passes the product\'s resume arguments for the step shown', async () => {
        driverWith(resumeArgs);
        const { file, runDir } = fixture(STEPS);

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, resumeFrom: runDir, atStep: 3 });

        expect(spawnCalls.length).toBe(1);
        const args = spawnCalls[0].args;
        expect(args.slice(args.indexOf('--resume-from'))).toEqual(
            expect.arrayContaining(['--resume-from', runDir, '--at-step', '3'])
        );
    });

    it('resumes before a node\'s last firing, so it fires again', async () => {
        driverWith(resumeArgs);
        const { file, runDir } = fixture(STEPS);

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}`, resumeFrom: runDir, resumeAtActor: 'c' });

        const args = spawnCalls[0].args;
        expect(args[args.indexOf('--at-step') + 1]).toBe('2');
    });

    it('starts nothing for a node that never fired', async () => {
        driverWith(resumeArgs);
        const { file, runDir } = fixture(STEPS);

        const result: any = await vscode.commands.executeCommand(RUN_CMD, {
            sourceUri: `file://${file}`, resumeFrom: runDir, resumeAtActor: 'nobody'
        });

        expect(spawnCalls.length).toBe(0);
        expect(result.error).toMatch(/nobody did not fire/);
    });

    it('starts nothing for a step the run does not have', async () => {
        driverWith(resumeArgs);
        const { file, runDir } = fixture(STEPS);

        const result: any = await vscode.commands.executeCommand(RUN_CMD, {
            sourceUri: `file://${file}`, resumeFrom: runDir, atStep: 9
        });

        expect(spawnCalls.length).toBe(0);
        expect(result.error).toMatch(/no step 9; its steps are 1 to 4/);
    });

    it('starts nothing for a trace whose steps carry no journal position', async () => {
        driverWith(resumeArgs);
        const { file, runDir } = fixture(STEPS.map(({ journalSeq: _drop, ...step }) => step));

        const result: any = await vscode.commands.executeCommand(RUN_CMD, {
            sourceUri: `file://${file}`, resumeFrom: runDir, atStep: 1
        });

        expect(spawnCalls.length).toBe(0);
        expect(result.error).toMatch(/cannot resume at a step/);
    });

    it('starts nothing when the product gives no resume arguments', async () => {
        driverWith(undefined);
        const { file, runDir } = fixture(STEPS);

        const result: any = await vscode.commands.executeCommand(RUN_CMD, {
            sourceUri: `file://${file}`, resumeFrom: runDir, atStep: 1
        });

        expect(spawnCalls.length).toBe(0);
        expect(result.error).toMatch(/cannot resume a run at a step/);
    });

    it('runs as before without a resume', async () => {
        driverWith(resumeArgs);
        const { file } = fixture(STEPS);

        await vscode.commands.executeCommand(RUN_CMD, { sourceUri: `file://${file}` });

        expect(spawnCalls[0].args).not.toContain('--resume-from');
    });
});
