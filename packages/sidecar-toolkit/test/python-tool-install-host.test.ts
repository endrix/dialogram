/**
 * `PythonToolInstaller` in VS Code: its checks, one more after a running one
 * when asked during it, and an install that runs pip in a terminal and points
 * the product's settings at what pip put outside the `PATH`.
 */
import { EventEmitter as NodeEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { openWorkspaceFolders, resetWorkspace } from './vscode-mock';

/** What the mocked processes answer, by what they were asked. */
const proc = vi.hoisted(() => ({
    /** `<command> --help`: whether it runs, per call. */
    helps: [] as boolean[],
    helpCalls: 0,
    /** The arguments of each check. */
    helpArgs: [] as string[][],
    /** What the interpreter says its tool's version is. */
    version: undefined as string | undefined,
    /** The scripts folders the interpreter prints. */
    scriptsDirs: [] as string[],
    /** pip's exit code. */
    pipExit: 0,
    pipArgs: [] as string[][],
    /** Each `--help` waits for this before it answers, when set. */
    gate: undefined as Promise<void> | undefined,
    /** pip does not end by itself: only when it is stopped. */
    pipHangs: false
}));

vi.mock('node:child_process', () => ({
    execFile: (command: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
        if (args.at(-1) === '--help') {
            proc.helpArgs.push(args);
            const ok = proc.helps[proc.helpCalls++] ?? false;
            void (proc.gate ?? Promise.resolve()).then(() => callback(ok ? null : Object.assign(new Error('not found'), { code: 'ENOENT' }), ok ? 'usage' : ''));
            return;
        }
        if (args[0] === '-c' && args[1].includes('sysconfig')) {
            callback(null, proc.scriptsDirs.join('\n') + '\n');
            return;
        }
        if (args[0] === '-c' && args[1].includes('sys.version_info')) {
            callback(null, '3.12\n');
            return;
        }
        if (args[0] === '-c' && args[1].includes('importlib.metadata') && proc.version) {
            callback(null, proc.version + '\n');
            return;
        }
        callback(Object.assign(new Error(`unexpected ${command}`), { code: 'ENOENT' }), '');
    },
    spawn: (_python: string, args: string[]) => {
        proc.pipArgs.push(args);
        const child: any = new NodeEmitter();
        child.stdout = new NodeEmitter();
        child.stderr = new NodeEmitter();
        child.kill = () => {
            setTimeout(() => child.emit('close', null), 0);
            return true;
        };
        if (!proc.pipHangs) {
            setTimeout(() => child.emit('close', proc.pipExit), 0);
        }
        return child;
    }
}));

import { PythonToolInstaller, type PythonToolInstallConfig } from '../src/python-tool-install-host';

/** The settings of the `tool` namespace, as the mock's workspace holds them. */
let settings: Record<string, { value?: string; byHand?: boolean }>;
let writes: Array<{ key: string; value: string; target: unknown }>;
let messages: string[];
let answer: string | undefined;
/** The install terminal, once VS Code opened it. */
let pty: vscode.Pseudoterminal | undefined;
const saved: Record<string, any> = {};

function memento(): vscode.Memento {
    const values = new Map<string, unknown>();
    return {
        keys: () => [...values.keys()],
        get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
        update: async (key: string, value: unknown) => { values.set(key, value); }
    } as unknown as vscode.Memento;
}

function installer(change: Partial<PythonToolInstallConfig> = {}): PythonToolInstaller {
    const config: PythonToolInstallConfig = {
        toolName: 'tool',
        productName: 'tool-ide',
        requirement: 'tool[extra]==1.2.3',
        distribution: 'tool',
        expectedVersion: '1.2.3',
        settingsNamespace: 'tool',
        commands: [{ settingKey: 'cliCommand', script: 'tool' }, { settingKey: 'sidecarCommand', script: 'tool-sidecar' }],
        chosenPython: { state: memento(), key: 'tool.python' },
        minimumPython: { major: 3, minor: 10 },
        ...change
    };
    return new PythonToolInstaller(config);
}

beforeEach(() => {
    proc.helps = [];
    proc.helpCalls = 0;
    proc.helpArgs = [];
    proc.version = undefined;
    proc.pipHangs = false;
    pty = undefined;
    proc.scriptsDirs = [];
    proc.pipExit = 0;
    proc.pipArgs = [];
    proc.gate = undefined;
    settings = {};
    writes = [];
    messages = [];
    answer = undefined;
    (vscode.workspace as any).getConfiguration = (section: string) => ({
        get: (key: string, fallback?: unknown) => (section === 'tool' ? settings[key]?.value : undefined) ?? fallback,
        inspect: (key: string) => (settings[key]?.byHand ? { key, workspaceValue: settings[key].value } : { key }),
        update: async (key: string, value: string, target: unknown) => {
            writes.push({ key, value, target });
            settings[key] = { value, byHand: true };
        }
    });
    for (const kind of ['showInformationMessage', 'showWarningMessage', 'showErrorMessage'] as const) {
        saved[kind] = (vscode.window as any)[kind];
        (vscode.window as any)[kind] = async (message: string) => {
            messages.push(message);
            return answer;
        };
    }
    saved.createTerminal = (vscode.window as any).createTerminal;
    // The pseudoterminal opens as VS Code opens it once shown.
    (vscode.window as any).createTerminal = (options: { pty: vscode.Pseudoterminal }) => ({
        show: () => setTimeout(() => {
            pty = options.pty;
            options.pty.open(undefined);
        }, 0)
    });
});

afterEach(() => {
    for (const [kind, original] of Object.entries(saved)) {
        (vscode.window as any)[kind] = original;
    }
    resetWorkspace();
});

describe('a check of the tool', () => {
    it('runs its first command and tells what it found', async () => {
        proc.helps = [true];
        const tool = installer();
        const told: unknown[] = [];
        tool.onDidCheck(found => told.push(found));
        const found = await tool.check();
        expect(found).toEqual({ command: 'tool', version: undefined });
        expect(told).toEqual([found]);
        expect(tool.installed).toBe(true);
    });

    it('asked while one runs, runs once more after it, and once only', async () => {
        let open!: () => void;
        proc.gate = new Promise(resolve => { open = resolve; });
        proc.helps = [false, true];
        const tool = installer();
        const first = tool.check();
        const second = tool.check();
        const third = tool.check();
        expect(second).toBe(third);
        open();
        expect(await first).toBeUndefined();
        expect(await second).toEqual({ command: 'tool', version: undefined });
        expect(proc.helpCalls).toBe(2);
        expect(tool.installed).toBe(true);
    });

    it('runs the tool as a module of the interpreter a setting names, as a run starts it', async () => {
        settings.cliCommand = { value: '/p/.venv/bin/python3', byHand: true };
        proc.helps = [true];
        proc.version = '1.2.3';
        const tool = installer({ commands: [{ settingKey: 'cliCommand', script: 'tool', pythonModule: 'tool' }] });
        expect(await tool.check()).toEqual({ command: '/p/.venv/bin/python3', version: '1.2.3' });
        expect(proc.helpArgs).toEqual([['-m', 'tool', '--help']]);
    });
});

describe('an install', () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-install-'));
        for (const script of ['tool', 'tool-sidecar']) {
            fs.writeFileSync(path.join(dir, script), '#!/nowhere/python\n');
        }
        openWorkspaceFolders(path.join(dir, 'ws'));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('runs pip for the requirement, and names the installed commands in the workspace settings', async () => {
        proc.scriptsDirs = [path.join(dir, 'nothing-here'), dir];
        proc.helps = [true];
        const outcome = await installer().install();

        expect(proc.pipArgs).toEqual([['-m', 'pip', 'install', '--upgrade', 'tool[extra]==1.2.3']]);
        expect(writes).toEqual([
            { key: 'cliCommand', value: path.join(dir, 'tool'), target: vscode.ConfigurationTarget.Workspace },
            { key: 'sidecarCommand', value: path.join(dir, 'tool-sidecar'), target: vscode.ConfigurationTarget.Workspace }
        ]);
        expect(outcome).toEqual({ kind: 'installed', found: { command: path.join(dir, 'tool'), version: undefined } });
        expect(messages.at(-1)).toBe(`tool is installed. tool.cliCommand and tool.sidecarCommand now name ${dir}, which is not on the PATH VS Code started with (workspace settings).`);
    });

    it('asks before replacing a command the person set, and leaves it when they decline', async () => {
        settings.cliCommand = { value: '/opt/other/tool', byHand: true };
        proc.scriptsDirs = [dir];
        proc.helps = [true];
        answer = undefined;
        await installer().install();

        expect(messages[0]).toBe(`tool is installed in ${dir}, and tool.cliCommand names another. Start the installed one?`);
        expect(writes).toEqual([]);
    });

    it('does not ask about a setting that names the installed tool already, nor write it again', async () => {
        settings.cliCommand = { value: path.join(dir, 'tool'), byHand: true };
        proc.scriptsDirs = [dir];
        proc.helps = [true];
        await installer().install();

        expect(writes).toEqual([{ key: 'sidecarCommand', value: path.join(dir, 'tool-sidecar'), target: vscode.ConfigurationTarget.Workspace }]);
        expect(messages.some(message => message.includes('Start the installed one?'))).toBe(false);
    });

    it('names the folder pip wrote, not an older copy in a folder looked at first', async () => {
        const fresh = path.join(dir, 'user-bin');
        fs.mkdirSync(fresh);
        for (const script of ['tool', 'tool-sidecar']) {
            fs.writeFileSync(path.join(fresh, script), '#!/nowhere/python\n');
        }
        const old = new Date(Date.now() - 86_400_000);
        for (const script of ['tool', 'tool-sidecar']) {
            fs.utimesSync(path.join(dir, script), old, old);
        }
        proc.scriptsDirs = [dir, fresh];
        proc.helps = [true];
        await installer().install();

        expect(writes.map(write => write.value)).toEqual([path.join(fresh, 'tool'), path.join(fresh, 'tool-sidecar')]);
    });

    it('leaves the setting of a command pip did not install, and says so', async () => {
        fs.rmSync(path.join(dir, 'tool-sidecar'));
        proc.scriptsDirs = [dir];
        proc.helps = [true];
        await installer().install();

        expect(writes).toEqual([{ key: 'cliCommand', value: path.join(dir, 'tool'), target: vscode.ConfigurationTarget.Workspace }]);
        expect(messages.at(-1)).toContain('No tool-sidecar was installed there, so tool.sidecarCommand is left as it is.');
    });

    it('stopped with Ctrl+C, is cancelled rather than failed', async () => {
        proc.pipHangs = true;
        proc.scriptsDirs = [dir];
        const outcome = installer().install();
        await vi.waitFor(() => expect(pty).toBeDefined());
        pty!.handleInput!('\x03');

        expect(await outcome).toEqual({ kind: 'cancelled' });
        expect(messages.filter(message => message.startsWith('pip could not install'))).toEqual([]);
    });

    it('says why when pip fails, and changes nothing', async () => {
        proc.pipExit = 1;
        proc.scriptsDirs = [dir];
        const outcome = await installer().install();

        expect(outcome).toEqual({ kind: 'failed' });
        expect(messages[0]).toMatch(/^pip could not install tool\[extra\]==1\.2\.3 into python3; the terminal says why\./);
        expect(writes).toEqual([]);
    });
});

describe('choosing the Python with the Python extension', () => {
    let selected: string;
    let state: vscode.Memento;

    beforeEach(() => {
        selected = '/usr/bin/python3';
        state = memento();
        saved.getExtension = vscode.extensions.getExtension;
        (vscode.extensions as any).getExtension = (id: string) => id === 'ms-python.python'
            ? { isActive: true, exports: { environments: { getActiveEnvironmentPath: () => ({ path: selected }) } } }
            : undefined;
        saved.executeCommand = vscode.commands.executeCommand;
        (vscode.commands as any).executeCommand = async (command: string) => {
            if (command === 'python.setInterpreter' && picked) {
                selected = picked;
            }
        };
    });

    afterEach(() => {
        (vscode.extensions as any).getExtension = saved.getExtension;
        (vscode.commands as any).executeCommand = saved.executeCommand;
        delete saved.getExtension;
        delete saved.executeCommand;
    });

    let picked: string | undefined;

    it('keeps the Python picked before when the picker is closed with nothing picked', async () => {
        picked = undefined;
        await state.update('tool.python', '/opt/picked/python');
        const outcome = await installer({ chosenPython: { state, key: 'tool.python' } }).selectInterpreter();

        expect(outcome).toEqual({ kind: 'cancelled' });
        expect(state.get('tool.python')).toBe('/opt/picked/python');
        expect(messages).toEqual([]);
    });

    it('after a pick, forgets the Python picked before and offers the install into the new one', async () => {
        picked = '/p/.venv/bin/python';
        await state.update('tool.python', '/opt/picked/python');
        answer = undefined;
        const outcome = await installer({ chosenPython: { state, key: 'tool.python' } }).selectInterpreter();

        expect(state.get('tool.python')).toBeUndefined();
        expect(messages).toEqual(['tool will be installed into /p/.venv/bin/python (Python 3.12).']);
        expect(outcome).toEqual({ kind: 'cancelled' });
    });
});
