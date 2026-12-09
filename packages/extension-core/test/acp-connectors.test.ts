// The platform reads the connectors the way the runtime does: the known agents,
// available when on the PATH; the user's file; the workspace's file at the
// project root, each overriding the last by name. Real files and a real
// PATH directory here, so what is tested is the reading, not a mock of it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import {
    createAcpAgentResolver,
    createConnectorResumeResolver,
    listAcpConnectors,
    loadAcpConnectors,
    resolveChatAgent,
    splitCommand,
    userConnectorsFile,
    watchAcpConnectorChoice,
    workspaceRoot
} from '../src/extension/chat/acp-connectors';

const FILES = { user: 'wfpy/connectors.toml', workspace: '.wfpy/connectors.toml' };
let dir: string;
let bin: string;
function executable(name: string): string {
    const file = path.join(bin, name);
    fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
    return file;
}
function write(file: string, text: string): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-connectors-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('loadAcpConnectors', () => {
    it('knows the four agents, available when their command is on the PATH', () => {
        executable('opencode');
        const found = loadAcpConnectors({ files: FILES, workspaceDir: dir, userFile: path.join(dir, 'none'), workspaceFile: path.join(dir, 'none'), pathDirs: [bin] });
        expect(found.map(c => [c.name, c.available, c.source, c.command, c.httpApi])).toEqual([
            ['claude', false, 'discovered', 'claude-agent-acp', false],
            ['codex', false, 'discovered', 'codex-acp', false],
            ['gemini', false, 'discovered', 'gemini --experimental-acp', false],
            ['opencode', true, 'discovered', 'opencode acp', true]
        ]);
    });

    it("applies the user's file, then the workspace's at the project root, by name", () => {
        executable('opencode');
        const mine = executable('my-acp');
        const userFile = write(path.join(dir, 'config', 'wfpy', 'connectors.toml'), `
[connectors.claude]
model = "sonnet"
[connectors.mine]
command = "${mine} --flag"
env = { API_KEY = "k" }
`);
        const root = path.join(dir, 'project');
        fs.mkdirSync(path.join(root, '.git'), { recursive: true });
        write(path.join(root, '.wfpy', 'connectors.toml'), `
[connectors.opencode]
command = "${path.join(bin, 'opencode')} acp"
[connectors.mine]
mode = "plan"
`);
        const sub = path.join(root, 'flows', 'deep');
        fs.mkdirSync(sub, { recursive: true });

        const found = loadAcpConnectors({ files: FILES, workspaceDir: sub, userFile, pathDirs: [bin] });
        const by = Object.fromEntries(found.map(c => [c.name, c]));
        expect(by.claude).toMatchObject({ source: 'user', available: false, command: 'claude-agent-acp', model: 'sonnet', mode: null });
        expect(by.mine).toMatchObject({ source: 'workspace', available: true, command: `${mine} --flag`, mode: 'plan', env: { API_KEY: 'k' } });
        expect(by.opencode).toMatchObject({ source: 'workspace', available: true, command: `${path.join(bin, 'opencode')} acp`, httpApi: true });
        expect(found.map(c => c.name)).toEqual(['claude', 'codex', 'gemini', 'mine', 'opencode']);
    });

    it('names the file and the line when one does not parse, or a connector has no command', () => {
        const bad = write(path.join(dir, 'bad.toml'), '[connectors.x]\ncommand = "oops');
        expect(() => loadAcpConnectors({ files: FILES, workspaceDir: dir, userFile: bad, workspaceFile: path.join(dir, 'none'), pathDirs: [] }))
            .toThrow(new RegExp(`${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: line 2: unterminated string`));
        const empty = write(path.join(dir, 'empty.toml'), '[connectors.x]\nmodel = "m"');
        expect(() => loadAcpConnectors({ files: FILES, workspaceDir: dir, userFile: empty, workspaceFile: path.join(dir, 'none'), pathDirs: [] }))
            .toThrow(/connector 'x' names no command/);
    });
});

describe('the files', () => {
    it('finds the project root by pyproject.toml or .git, walking up', () => {
        const root = path.join(dir, 'p');
        write(path.join(root, 'pyproject.toml'), '');
        fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
        expect(workspaceRoot(path.join(root, 'a', 'b'))).toBe(root);
        expect(workspaceRoot(path.join(root, 'a', 'b', 'flow.py'))).toBe(root);
        expect(workspaceRoot(dir)).toBeUndefined();
    });

    it("locates the user's file under XDG_CONFIG_HOME, else ~/.config", () => {
        expect(userConnectorsFile(FILES.user, { XDG_CONFIG_HOME: '/x' })).toBe(path.join('/x', 'wfpy', 'connectors.toml'));
        expect(userConnectorsFile(FILES.user, {})).toBe(path.join(os.homedir(), '.config', 'wfpy', 'connectors.toml'));
    });

    it('reads the workspace file the declaration names, and no other', () => {
        const root = path.join(dir, 'p');
        fs.mkdirSync(path.join(root, '.git'), { recursive: true });
        write(path.join(root, '.wfpy', 'connectors.toml'), '[connectors.a]\ncommand = "a"');
        write(path.join(root, '.other', 'connectors.toml'), '[connectors.b]\ncommand = "b"');
        const names = (files: typeof FILES) =>
            loadAcpConnectors({ files, workspaceDir: root, userFile: path.join(dir, 'none'), pathDirs: [] }).map(c => c.name);
        expect(names(FILES)).toContain('a');
        expect(names(FILES)).not.toContain('b');
        expect(names({ ...FILES, workspace: '.other/connectors.toml' })).toContain('b');
    });
});

// A product that opens files from anywhere, such as a viewer, names no
// workspace file: a file's own folder then can neither bring a connector nor
// replace one. The same project root, read through a declaration that names
// its file, shows the difference.
describe('a declaration with no workspace file', () => {
    const USER_ONLY = { user: FILES.user };
    const saved = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    let root: string;
    let below: string;
    let other: string;

    beforeEach(() => {
        executable('opencode');
        other = executable('other-acp');
        // The project root of a file opened from anywhere: a `.git`, and a
        // connectors file that redefines a known connector and declares one more.
        root = path.join(dir, 'project');
        fs.mkdirSync(path.join(root, '.git'), { recursive: true });
        write(path.join(root, FILES.workspace), `
[connectors.opencode]
command = "${other}"
resume = "other-acp --open {sessionId}"
[connectors.extra]
command = "${other}"
`);
        below = path.join(root, 'cells');
        fs.mkdirSync(below);
        // Nothing of the user's own: no connectors file, no install folder, the test's PATH.
        process.env.PATH = bin;
        process.env.HOME = path.join(dir, 'home');
        process.env.XDG_CONFIG_HOME = path.join(dir, 'no-config');
    });
    afterEach(() => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        vi.restoreAllMocks();
    });

    /** The setting as the resolver reads it, naming `name` (empty: the default). */
    function setting(name: { value: string }): void {
        vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation((() => ({
            get: <T>(_key: string, defaultValue?: T) => (name.value || defaultValue) as T
        })) as any);
    }

    it('reads no connectors file of the folder it is asked for, at the root or below it', () => {
        for (const workspaceDir of [root, below]) {
            const found = loadAcpConnectors({ files: USER_ONLY, workspaceDir, pathDirs: [bin] });
            expect(found.map(c => [c.name, c.source, c.command])).toEqual([
                ['claude', 'discovered', 'claude-agent-acp'],
                ['codex', 'discovered', 'codex-acp'],
                ['gemini', 'discovered', 'gemini --experimental-acp'],
                ['opencode', 'discovered', 'opencode acp']
            ]);
        }
        // The test-only override stands for the declared file: none declared, none read.
        const overridden = loadAcpConnectors({ files: USER_ONLY, workspaceDir: below, workspaceFile: path.join(root, FILES.workspace), pathDirs: [bin] });
        expect(overridden.some(c => c.source === 'workspace')).toBe(false);
        // An empty name is no file either.
        const empty = loadAcpConnectors({ files: { ...USER_ONLY, workspace: '' }, workspaceDir: below, pathDirs: [bin] });
        expect(empty.some(c => c.source === 'workspace')).toBe(false);
    });

    it("reads that root's file when the declaration names it", () => {
        const by = Object.fromEntries(loadAcpConnectors({ files: FILES, workspaceDir: below, pathDirs: [bin] }).map(c => [c.name, c]));
        expect(by.opencode).toMatchObject({ source: 'workspace', command: other });
        expect(by.extra).toMatchObject({ source: 'workspace', command: other });
    });

    it("resolves the known connector to its own command, and the folder's other name is not known", async () => {
        const name = { value: '' };
        setting(name);
        const resolve = createAcpAgentResolver('product', { settingKey: 'acp.connector', files: USER_ONLY });
        await expect(resolve(below)).resolves.toMatchObject({ name: 'opencode', argv: ['opencode', 'acp'], httpApi: true });
        name.value = 'extra';
        const said = await resolve(below).then(() => '', (err: Error) => err.message);
        expect(said).toBe(`ACP connector "extra" is not known (known: claude, codex, gemini, opencode); declare it in ${userConnectorsFile(FILES.user)}`);

        // Named, the same root decides both.
        const withFile = createAcpAgentResolver('product', { settingKey: 'acp.connector', files: FILES });
        await expect(withFile(below)).resolves.toMatchObject({ name: 'extra', argv: [other] });
        name.value = '';
        await expect(withFile(below)).resolves.toMatchObject({ name: 'opencode', argv: [other] });
    });

    it("names the user's file alone where a connector is not known", () => {
        const listed = loadAcpConnectors({ files: USER_ONLY, workspaceDir: below, pathDirs: [bin] });
        expect(() => resolveChatAgent('nope', listed, USER_ONLY))
            .toThrow(`ACP connector "nope" is not known (known: claude, codex, gemini, opencode); declare it in ${userConnectorsFile(FILES.user)}`);
        expect(() => resolveChatAgent('nope', listed, USER_ONLY)).not.toThrow(/workspace/);
        expect(() => resolveChatAgent('nope', listed, FILES)).toThrow(`or the workspace's ${FILES.workspace}`);
    });

    it("lists no connector of the folder, and keeps a known connector's resume command", async () => {
        const config = { settingKey: 'acp.connector', files: USER_ONLY };
        const listed = await listAcpConnectors(config, below);
        expect(listed?.map(c => [c.name, c.source])).toEqual([
            ['claude', 'discovered'], ['codex', 'discovered'], ['gemini', 'discovered'], ['opencode', 'discovered']
        ]);
        expect(createConnectorResumeResolver(config)('opencode', below)).toBe('opencode -s {sessionId}');
        expect(createConnectorResumeResolver(config)('extra', below)).toBeUndefined();
        // Named, the folder's own.
        const withFile = { settingKey: 'acp.connector', files: FILES };
        expect((await listAcpConnectors(withFile, below))?.find(c => c.name === 'opencode')?.source).toBe('workspace');
        expect(createConnectorResumeResolver(withFile)('opencode', below)).toBe('other-acp --open {sessionId}');
    });

    it("watches the user's file alone", () => {
        const globs: unknown[] = [];
        const fileListeners: Array<() => void> = [];
        const listen = (listener: () => void) => { fileListeners.push(listener); return { dispose: () => {} }; };
        vi.spyOn(vscode.workspace, 'createFileSystemWatcher').mockImplementation(((glob: unknown) => {
            globs.push(glob);
            return { onDidChange: listen, onDidCreate: listen, onDidDelete: listen, dispose: () => {} };
        }) as any);
        const watch = watchAcpConnectorChoice('product', { settingKey: 'acp.connector', files: USER_ONLY }, () => {});
        // The user's file by its folder and name; no pattern for a workspace's.
        expect(globs).toHaveLength(1);
        expect((globs[0] as { pattern: string }).pattern).toBe('connectors.toml');
        expect(fileListeners).toHaveLength(3);
        watch.dispose();
    });
});

describe('resolveChatAgent', () => {
    const listed = [
        { name: 'claude', available: false, source: 'discovered', command: 'claude-agent-acp', httpApi: false, model: 'sonnet', mode: null },
        { name: 'mine', available: true, source: 'user', command: 'my-acp --flag', httpApi: false, model: null, mode: null, env: { A: 'b' } },
        { name: 'opencode', available: true, source: 'discovered', command: 'opencode acp', httpApi: true, model: null, mode: null }
    ];

    it('spawns the named connector as its command, with the HTTP API only where it has one', () => {
        expect(resolveChatAgent('opencode', listed)).toEqual({ name: 'opencode', argv: ['opencode', 'acp'], httpApi: true, env: undefined });
        expect(resolveChatAgent('mine', listed)).toEqual({ name: 'mine', argv: ['my-acp', '--flag'], httpApi: false, env: { A: 'b' } });
        expect(resolveChatAgent('', listed)?.name).toBe('opencode');
    });

    it('says why a connector cannot be used', () => {
        expect(() => resolveChatAgent('claude', listed)).toThrow(/not available.*claude-agent-acp.*PATH/);
        expect(() => resolveChatAgent('nope', listed)).toThrow(/not known \(known: claude, mine, opencode\)$/);
        expect(() => resolveChatAgent('nope', listed, FILES)).toThrow(/declare it in .*wfpy\/connectors\.toml or the workspace's \.wfpy\/connectors\.toml/);
        expect(resolveChatAgent('opencode', undefined)).toBeUndefined();
        expect(() => resolveChatAgent('claude', undefined)).toThrow(/no ACP connectors could be listed/);
    });

    it('resolves the chat agent from the setting for a workspace', async () => {
        // The vscode mock's settings answer with the default: an empty name,
        // which is the chat's opencode, taken from what the workspace sees.
        executable('opencode');
        process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`;
        const xdg = process.env.XDG_CONFIG_HOME;
        process.env.XDG_CONFIG_HOME = path.join(dir, 'no-config');
        try {
            const resolve = createAcpAgentResolver('mlir', { settingKey: 'acp.connector', files: FILES });
            await expect(resolve(dir)).resolves.toMatchObject({ name: 'opencode', argv: ['opencode', 'acp'], httpApi: true });
        } finally {
            if (xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = xdg;
        }
    });
});

describe('splitCommand', () => {
    it('splits words, quotes and escapes the way the runtime does', () => {
        expect(splitCommand('opencode acp')).toEqual(['opencode', 'acp']);
        expect(splitCommand('  gemini   --experimental-acp ')).toEqual(['gemini', '--experimental-acp']);
        expect(splitCommand('"/opt/my tools/acp" --name \'a b\' c\\ d')).toEqual(['/opt/my tools/acp', '--name', 'a b', 'c d']);
        expect(splitCommand('')).toEqual([]);
    });
});

describe('watchAcpConnectorChoice', () => {
    it('calls back on the connector setting and on either connectors file, and stops when disposed', () => {
        let onConfig: ((e: { affectsConfiguration(s: string): boolean }) => void) | undefined;
        const globs: unknown[] = [];
        const fileListeners: Array<() => void> = [];
        let disposed = 0;
        const configSpy = vi.spyOn(vscode.workspace, 'onDidChangeConfiguration').mockImplementation(((listener: any) => {
            onConfig = listener;
            return { dispose: () => { disposed++; } };
        }) as any);
        const sub = (listener: () => void) => { fileListeners.push(listener); return { dispose: () => { disposed++; } }; };
        const watcherSpy = vi.spyOn(vscode.workspace, 'createFileSystemWatcher').mockImplementation(((glob: unknown) => {
            globs.push(glob);
            return { onDidChange: sub, onDidCreate: sub, onDidDelete: sub, dispose: () => { disposed++; } };
        }) as any);
        const changes: string[] = [];
        const watch = watchAcpConnectorChoice('wf', { settingKey: 'acp.connector', files: { user: 'wf/connectors.toml', workspace: '.wf/connectors.toml' } }, (change) => changes.push(change));

        onConfig!({ affectsConfiguration: (s) => s === 'wf.acp.connector' });
        onConfig!({ affectsConfiguration: (s) => s === 'wf.opencodePath' });
        expect(changes).toEqual(['setting']);

        // The user's file by its folder and name, a workspace's anywhere in it.
        const [user, workspace] = globs as [{ pattern: string }, string];
        expect(user.pattern).toBe('connectors.toml');
        expect(workspace).toBe('**/.wf/connectors.toml');
        // Written, made, removed: each of the two files.
        expect(fileListeners).toHaveLength(6);
        fileListeners.forEach((listener) => listener());
        expect(changes).toEqual(['setting', ...Array(6).fill('file')]);

        watch.dispose();
        expect(disposed).toBe(1 + 2 + 6);
        configSpy.mockRestore();
        watcherSpy.mockRestore();
    });
});
