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
    /** The scripts folders the interpreter prints. */
    scriptsDirs: [] as string[],
    /** pip's exit code. */
    pipExit: 0,
    pipArgs: [] as string[][],
    /** Each `--help` waits for this before it answers, when set. */
    gate: undefined as Promise<void> | undefined
}));

vi.mock('node:child_process', () => ({
    execFile: (command: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string) => void) => {
        if (args[0] === '--help') {
            const ok = proc.helps[proc.helpCalls++] ?? false;
            void (proc.gate ?? Promise.resolve()).then(() => callback(ok ? null : Object.assign(new Error('not found'), { code: 'ENOENT' }), ok ? 'usage' : ''));
            return;
        }
        if (args[0] === '-c' && args[1].includes('sysconfig')) {
            callback(null, proc.scriptsDirs.join('\n') + '\n');
            return;
        }
        callback(Object.assign(new Error(`unexpected ${command}`), { code: 'ENOENT' }), '');
    },
    spawn: (_python: string, args: string[]) => {
        proc.pipArgs.push(args);
        const child: any = new NodeEmitter();
        child.stdout = new NodeEmitter();
        child.stderr = new NodeEmitter();
        child.kill = () => true;
        setTimeout(() => child.emit('close', proc.pipExit), 0);
        return child;
    }
}));

import { PythonToolInstaller, type PythonToolInstallConfig } from '../src/python-tool-install-host';

/** The settings of the `tool` namespace, as the mock's workspace holds them. */
let settings: Record<string, { value?: string; byHand?: boolean }>;
let writes: Array<{ key: string; value: string; target: unknown }>;
let messages: string[];
let answer: string | undefined;
const saved: Record<string, any> = {};

function memento(): vscode.Memento {
    const values = new Map<string, unknown>();
    return {
        keys: () => [...values.keys()],
        get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
        update: async (key: string, value: unknown) => { values.set(key, value); }
    } as unknown as vscode.Memento;
}

function installer(): PythonToolInstaller {
    const config: PythonToolInstallConfig = {
        toolName: 'tool',
        productName: 'tool-ide',
        requirement: 'tool[extra]==1.2.3',
        distribution: 'tool',
        expectedVersion: '1.2.3',
        settingsNamespace: 'tool',
        commands: [{ settingKey: 'cliCommand', script: 'tool' }, { settingKey: 'sidecarCommand', script: 'tool-sidecar' }],
        chosenPython: { state: memento(), key: 'tool.python' },
        minimumPython: { major: 3, minor: 10 }
    };
    return new PythonToolInstaller(config);
}

beforeEach(() => {
    proc.helps = [];
    proc.helpCalls = 0;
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
    (vscode.window as any).createTerminal = ({ pty }: { pty: vscode.Pseudoterminal }) => ({
        show: () => setTimeout(() => pty.open(undefined), 0)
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

        expect(messages[0]).toBe(`tool is installed in ${dir}, and tool.cliCommand or tool.sidecarCommand names another. Start the installed one?`);
        expect(writes).toEqual([]);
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
