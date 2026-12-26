// The catalog of definitions (src/extension/catalog): the tree of a provider's
// definitions in a view of the product's, kept as the workspace's files
// change, under the rule of workspace trust. The providers are fakes that
// record what they are asked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const vscodeApi = vi.hoisted(() => {
    type Listener = (event: any) => void;
    const emitter = () => {
        const listeners = new Set<Listener>();
        return {
            event: (listener: Listener) => {
                listeners.add(listener);
                return { dispose: () => void listeners.delete(listener) };
            },
            fire: (event?: unknown) => {
                for (const listener of [...listeners]) listener(event);
            },
            size: () => listeners.size
        };
    };
    const state = {
        commands: new Map<string, (...args: any[]) => unknown>(),
        contexts: new Map<string, unknown>(),
        views: new Map<string, any>(),
        watchers: [] as Array<{
            base: any;
            pattern: string;
            ignores: boolean[];
            change: ReturnType<typeof emitter>;
            create: ReturnType<typeof emitter>;
            remove: ReturnType<typeof emitter>;
            disposed: boolean;
        }>,
        /** The folders of the disk, by path, for `fs.stat`; every other path is a file. */
        folders: new Set<string>(),
        /** The files of the disk, by path, for `findFiles`. */
        disk: new Set<string>(),
        found: [] as Array<{ base: string; pattern: string; exclude: unknown }>,
        opened: [] as Array<{ uri: string; options: any }>,
        inputs: [] as Array<string | undefined>,
        told: [] as string[],
        progress: 0,
        trustGranted: emitter(),
        foldersChanged: emitter(),
        themeChanged: emitter()
    };
    const registerCommand = (id: string, handler: (...args: any[]) => unknown) => {
        if (state.commands.has(id)) {
            throw new Error(`command '${id}' already exists`);
        }
        state.commands.set(id, handler);
        return { dispose: () => state.commands.delete(id) };
    };
    const api = {
        commands: {
            registerCommand,
            executeCommand: async (id: string, ...args: any[]) => {
                if (id === 'setContext') {
                    state.contexts.set(args[0], args[1]);
                    return undefined;
                }
                return state.commands.get(id)?.(...args);
            }
        },
        window: {
            createTreeView: (id: string, options: any) => {
                const visibility = emitter();
                const view = {
                    id,
                    options,
                    // Hidden until a test shows it: the first index is then the test's own refresh.
                    visible: false,
                    message: undefined as string | undefined,
                    description: undefined as string | undefined,
                    revealed: [] as any[],
                    disposed: false,
                    onDidChangeVisibility: visibility.event,
                    show: () => {
                        view.visible = true;
                        visibility.fire({ visible: true });
                    },
                    reveal: async (element: any, how: any) => void view.revealed.push({ element, how }),
                    dispose: () => {
                        view.disposed = true;
                    }
                };
                state.views.set(id, view);
                return view;
            },
            withProgress: (_options: any, task: () => Promise<unknown>) => {
                state.progress++;
                return task();
            },
            showInputBox: async () => state.inputs.shift(),
            registerCustomEditorProvider: () => ({ dispose: () => undefined }),
            showErrorMessage: async () => undefined,
            showInformationMessage: async (text: string) => void state.told.push(text),
            /** The tab in front, for "Add to Diagram": none until a test puts one. */
            tabGroups: { activeTabGroup: { viewColumn: 1, activeTab: undefined as any } },
            showTextDocument: async (uri: any, options: any) => void state.opened.push({ uri: uri.toString(), options }),
            /** A dark theme; 3 and 4 are the high-contrast ones. */
            activeColorTheme: { kind: 2 },
            onDidChangeActiveColorTheme: state.themeChanged.event
        },
        workspace: {
            workspaceFolders: [] as Array<{ uri: any; name: string; index: number }> | undefined,
            isTrusted: true,
            onDidGrantWorkspaceTrust: state.trustGranted.event,
            onDidChangeWorkspaceFolders: state.foldersChanged.event,
            getWorkspaceFolder: (uri: any) =>
                (api.workspace.workspaceFolders ?? [])
                    .filter(folder => uri.path === folder.uri.path || uri.path.startsWith(`${folder.uri.path}/`))
                    .sort((a, b) => b.uri.path.length - a.uri.path.length)[0],
            findFiles: async (pattern: { base: any; pattern: string }, exclude: unknown) => {
                const base = pattern.base.uri ?? pattern.base;
                state.found.push({ base: base.path, pattern: pattern.pattern, exclude });
                const suffix = pattern.pattern.replace(/^\*\*\/\*?/, '');
                return [...state.disk]
                    .filter(path => path.startsWith(`${base.path}/`) && path.endsWith(suffix))
                    .filter(path => !(typeof exclude === 'string' && /node_modules|\.git\//.test(path)))
                    .map(path => base.with({ path }));
            },
            fs: {
                stat: async (uri: any) => ({ type: state.folders.has(uri.path) ? 2 : 1 })
            },
            createFileSystemWatcher: (pattern: { base: any; pattern: string }, ...ignores: boolean[]) => {
                const record = {
                    base: pattern.base,
                    pattern: pattern.pattern,
                    ignores,
                    change: emitter(),
                    create: emitter(),
                    remove: emitter(),
                    disposed: false
                };
                state.watchers.push(record);
                return {
                    onDidChange: record.change.event,
                    onDidCreate: record.create.event,
                    onDidDelete: record.remove.event,
                    dispose: () => {
                        record.disposed = true;
                    }
                };
            }
        }
    };
    return { api, state, registerCommand };
});

vi.mock('vscode', async () => {
    const base = await vi.importActual<typeof import('./vscode-mock')>('./vscode-mock');
    class TreeItem {
        id?: string;
        description?: string;
        tooltip?: string;
        iconPath?: any;
        contextValue?: string;
        command?: any;
        accessibilityInformation?: { label: string; role?: string };
        constructor(public label: string, public collapsibleState: number) {}
    }
    class ThemeColor {
        constructor(public readonly id: string) {}
    }
    class ThemeIcon {
        constructor(public readonly id: string, public readonly color?: ThemeColor) {}
    }
    // VS Code's own URI, so that every URI the catalog is given is spelled as VS Code spells it.
    const { URI } = await vi.importActual<typeof import('vscode-uri')>('vscode-uri');
    return {
        ...base,
        Uri: URI,
        ...vscodeApi.api,
        TreeItem,
        ThemeIcon,
        ThemeColor,
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        TabInputCustom: class {
            constructor(public readonly uri: any, public readonly viewType: string) {}
        }
    };
});

import * as vscode from 'vscode';
import {
    DEFINITION_CATALOG_CONTRACT,
    registerDefinitionCatalog,
    type DefinitionCatalogHandle,
    type DefinitionCatalogProvider,
    type DefinitionIndex,
    type DefinitionIndexRequest,
    type DefinitionItem,
    type DefinitionProject
} from '../src/catalog';
import { activateLazyPlatform } from '../src/lazy';
import { iconOf } from '../src/extension/catalog/definition-catalog-vscode';

const VIEW = 'product.definitions';
const { api, state } = vscodeApi;

function folder(path: string, index = 0) {
    return { uri: vscode.Uri.file(path), name: path.slice(path.lastIndexOf('/') + 1), index };
}

function context() {
    const subscriptions: Array<{ dispose(): unknown }> = [];
    const stored = new Map<string, unknown>();
    return {
        subscriptions,
        // The product's own folder: an icon's files are drawn only from under it.
        extensionUri: vscode.Uri.file('/ext'),
        workspaceState: {
            get: <T>(key: string) => stored.get(key) as T | undefined,
            update: async (key: string, value: unknown) => void stored.set(key, value),
            keys: () => [...stored.keys()]
        },
        stored
    };
}

/** A file of a project, by URI, and the definitions it holds. */
type Files = Record<string, Array<Omit<DefinitionItem, 'location'> & { line?: number }> | { fault: string; line?: number }>;

interface FakeProvider extends DefinitionCatalogProvider {
    calls: Array<{ project: string; request: DefinitionIndexRequest; signal: AbortSignal }>;
    files: Files;
}

/** A provider that reads `files`, as a product reads its sources: per file, a definition per entry, or a fault. */
function fakeProvider(files: Files, extra: Partial<DefinitionCatalogProvider> = {}): FakeProvider {
    const calls: FakeProvider['calls'] = [];
    const provider: FakeProvider = {
        contract: DEFINITION_CATALOG_CONTRACT,
        kinds: [
            { id: 'agent', label: 'Agents', codicon: 'hubot' },
            { id: 'task', label: 'Tasks', codicon: 'symbol-method' },
            { id: 'tool', label: 'Tools', codicon: 'tools' },
            { id: 'flow', label: 'Flows', codicon: 'type-hierarchy' }
        ],
        watch: { globs: ['**/*.def'] },
        indexesFiles: true,
        files,
        calls,
        index: (project: DefinitionProject, request: DefinitionIndexRequest, signal: AbortSignal): DefinitionIndex => {
            calls.push({ project: project.id, request, signal });
            const wanted = request.files ?? Object.keys(provider.files).filter(uri => uri.startsWith(`${project.root}/`));
            const index: DefinitionIndex = { items: [], faults: [] };
            for (const uri of wanted) {
                const content = provider.files[uri];
                if (!content) {
                    continue; // Deleted.
                }
                if ('fault' in content) {
                    index.faults.push({ uri, message: content.fault, ...(content.line !== undefined ? { line: content.line } : {}) });
                    continue;
                }
                for (const { line, ...item } of content) {
                    index.items.push({ ...item, location: { uri, line: line ?? 0 } });
                }
            }
            return index;
        },
        ...extra
    };
    return provider;
}

const live: DefinitionCatalogHandle[] = [];
function register(provider: DefinitionCatalogProvider, options: { commands?: any; contextKey?: string } = {}, ctx = context()) {
    const handle = registerDefinitionCatalog(ctx as any, { viewId: VIEW, provider, ...options });
    live.push(handle);
    return { handle, view: state.views.get(VIEW), ctx };
}

/** The tree as the person sees it, one row a line, indented by depth. */
async function rows(): Promise<string[]> {
    const view = state.views.get(VIEW);
    const provider = view.options.treeDataProvider;
    const lines: string[] = [];
    const walk = async (element: unknown, depth: number) => {
        for (const child of await provider.getChildren(element)) {
            const item = await provider.getTreeItem(child);
            lines.push(`${'  '.repeat(depth)}${item.label}${item.description ? ` (${item.description})` : ''}`);
            await walk(child, depth + 1);
        }
    };
    await walk(undefined, 0);
    return lines;
}

const contextKey = (name: string) => state.contexts.get(`${VIEW}.${name}`);

/** The live watcher of a workspace folder (by name) and a glob. */
function watcher(folderName: string, pattern: string) {
    const found = state.watchers.find(entry => !entry.disposed && entry.base.name === folderName && entry.pattern === pattern);
    if (!found) {
        throw new Error(`no watcher of ${pattern} in ${folderName}`);
    }
    return found;
}

/** The tree items, as VS Code is given them, in the order it shows them. */
async function treeItems(): Promise<any[]> {
    const provider = state.views.get(VIEW).options.treeDataProvider;
    const items: any[] = [];
    const walk = async (element: unknown) => {
        for (const child of await provider.getChildren(element)) {
            items.push(await provider.getTreeItem(child));
            await walk(child);
        }
    };
    await walk(undefined);
    return items;
}

/** Counts the times VS Code is asked to draw the tree again. */
function countRedraws(view: any): { count: number } {
    const counter = { count: 0 };
    view.options.treeDataProvider.onDidChangeTreeData(() => counter.count++);
    return counter;
}

beforeEach(() => {
    api.workspace.workspaceFolders = [folder('/ws/a')];
    api.workspace.isTrusted = true;
});

afterEach(() => {
    vi.useRealTimers();
    for (const handle of live.splice(0)) {
        handle.dispose();
    }
    api.commands.registerCommand = vscodeApi.registerCommand;
    state.commands.clear();
    state.contexts.clear();
    state.views.clear();
    state.watchers.length = 0;
    state.folders.clear();
    state.disk.clear();
    state.found.length = 0;
    state.opened.length = 0;
    state.inputs.length = 0;
    state.progress = 0;
});

describe('the tree', () => {
    it('shows the kinds in the provider\'s order, a kind it does not list last, and no empty kind', async () => {
        const provider = fakeProvider({
            'file:///ws/a/one.def': [
                { id: 'search', kind: 'tool', name: 'search' },
                { id: 'writer', kind: 'agent', name: 'Writer', detail: 'one' },
                { id: 'plan', kind: 'agent', name: 'Planner' },
                { id: 'odd', kind: 'gadget', name: 'Odd' },
                { id: 'merge', kind: 'task', name: 'Merge' }
            ]
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual([
            'Agents (2)',
            '  Planner',
            '  Writer (one)',
            'Tasks (1)',
            '  Merge',
            'Tools (1)',
            '  search',
            'gadget (1)',
            '  Odd'
        ]);
        expect(contextKey('state')).toBe('ready');
        expect(contextKey('hasDefinitions')).toBe(true);

        // Another order of the provider is another order of the tree.
        handle.dispose();
        state.commands.clear();
        provider.kinds = [...provider.kinds].reverse();
        const again = register(provider).handle;
        await again.refresh();
        expect((await rows()).filter(row => !row.startsWith(' '))).toEqual(['Tools (1)', 'Tasks (1)', 'Agents (2)', 'gadget (1)']);
    });

    it('groups by project and then kind when asked, and keeps the choice for the workspace', async () => {
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'x', kind: 'agent', name: 'Writer' }],
            'file:///ws/b/two.def': [{ id: 'y', kind: 'agent', name: 'Reader' }, { id: 'z', kind: 'tool', name: 'fetch' }]
        });
        const { handle, ctx } = register(provider);
        await handle.refresh();
        // By kind, each row says its project when there are several.
        expect(await rows()).toEqual(['Agents (2)', '  Reader (b)', '  Writer (a)', 'Tools (1)', '  fetch (b)']);
        expect(contextKey('groupBy')).toBe('kind');

        await state.commands.get(`${VIEW}.groupBy`)!();
        expect(await rows()).toEqual(['a', '  Agents (1)', '    Writer', 'b', '  Agents (1)', '    Reader', '  Tools (1)', '    fetch']);
        expect(contextKey('groupBy')).toBe('project');
        expect(ctx.stored.get(`dialogram.definitionCatalog.${VIEW}.groupBy`)).toBe('project');

        // The next window of this workspace starts grouped by project.
        handle.dispose();
        state.commands.clear();
        const next = register(provider, {}, ctx).handle;
        await next.refresh();
        expect((await rows())[0]).toBe('a');
        // Given a grouping, the command sets it.
        await state.commands.get(`${VIEW}.groupBy`)!('kind');
        expect((await rows())[0]).toBe('Agents (2)');
    });

    it('lists the files that could not be read under Problems, and opens one at its line', async () => {
        const provider = fakeProvider({
            'file:///ws/a/good.def': [{ id: 'w', kind: 'agent', name: 'Writer', line: 4 }],
            'file:///ws/a/broken.def': { fault: 'invalid syntax', line: 2 }
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (1)', '  Writer', 'Problems (1)', '  broken.def:3 (invalid syntax)']);

        const view = state.views.get(VIEW);
        const tree = view.options.treeDataProvider;
        const [, problems] = await tree.getChildren(undefined);
        const [problem] = await tree.getChildren(problems);
        const problemItem = await tree.getTreeItem(problem);
        await state.commands.get(problemItem.command.command)!(...problemItem.command.arguments);
        const [agents] = await tree.getChildren(undefined);
        const [writer] = await tree.getChildren(agents);
        const writerItem = await tree.getTreeItem(writer);
        await state.commands.get(writerItem.command.command)!(...writerItem.command.arguments);
        expect(state.opened.map(open => [open.uri, open.options.selection.start.line])).toEqual([
            ['file:///ws/a/broken.def', 2],
            ['file:///ws/a/good.def', 4]
        ]);
    });

    it('filters by name, detail and tag, says so, and says when nothing matches', async () => {
        const provider = fakeProvider({
            'file:///ws/a/one.def': [
                { id: 'a', kind: 'agent', name: 'Writer', tags: ['drafts'] },
                { id: 'b', kind: 'agent', name: 'Reader', detail: 'reads mail' },
                { id: 'c', kind: 'tool', name: 'fetch' }
            ]
        });
        const { handle, view } = register(provider);
        await handle.refresh();

        state.inputs.push('MAIL');
        await state.commands.get(`${VIEW}.filter`)!();
        expect(await rows()).toEqual(['Agents (1)', '  Reader (reads mail)']);
        expect(view.description).toBe('Filter: MAIL');
        expect(view.message).toBe('Filtered by "MAIL".');
        expect(contextKey('filtered')).toBe(true);

        state.inputs.push('draft');
        await state.commands.get(`${VIEW}.filter`)!();
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);

        // Escape keeps the filter.
        state.inputs.push(undefined);
        await state.commands.get(`${VIEW}.filter`)!();
        expect(view.description).toBe('Filter: draft');

        state.inputs.push('nothing like it');
        await state.commands.get(`${VIEW}.filter`)!();
        expect(await rows()).toEqual([]);
        expect(view.message).toBe('No definition matches "nothing like it".');

        await state.commands.get(`${VIEW}.clearFilter`)!();
        expect(await rows()).toHaveLength(5);
        expect(view.description).toBeUndefined();
        expect(view.message).toBeUndefined();
        expect(contextKey('filtered')).toBe(false);
    });

    it('reveals a definition\'s row in the tree', async () => {
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { handle, view } = register(provider);
        await handle.refresh();
        expect(await handle.reveal('w')).toBe(true);
        expect(view.revealed).toHaveLength(1);
        expect(view.revealed[0].element.item.name).toBe('Writer');
        expect(view.revealed[0].how).toEqual({ select: true, focus: true, expand: true });
        // VS Code asks for the parents of the row it reveals.
        const parent = view.options.treeDataProvider.getParent(view.revealed[0].element);
        expect(parent.kind.label).toBe('Agents');
        expect(await handle.reveal('nothing')).toBe(false);
    });

    it('says what an empty workspace has, for the view\'s welcome content', async () => {
        api.workspace.workspaceFolders = undefined;
        const provider = fakeProvider({});
        const { handle, view } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual([]);
        expect(contextKey('state')).toBe('empty');
        expect(contextKey('hasDefinitions')).toBe(false);
        expect(view.message).toBeUndefined();
        expect(provider.calls).toEqual([]);
    });

    it('says the state under a prefix of the product\'s, and runs the commands under its ids', async () => {
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        register(provider, { contextKey: 'product.catalog', commands: { refresh: 'product.refreshDefinitions' } });
        expect([...state.commands.keys()].sort()).toEqual([
            `${VIEW}.addToDiagram`, `${VIEW}.clearFilter`, `${VIEW}.filter`, `${VIEW}.groupBy`, `${VIEW}.reveal`, 'product.refreshDefinitions'
        ]);
        await state.commands.get('product.refreshDefinitions')!();
        expect(state.contexts.get('product.catalog.state')).toBe('ready');
        expect(state.contexts.has(`${VIEW}.state`)).toBe(false);
    });

    it('indexes first when the view is first shown, not at registration', async () => {
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { handle, view } = register(provider);
        await Promise.resolve();
        expect(provider.calls).toEqual([]);
        expect(contextKey('state')).toBe('indexing');
        view.show();
        await vi.waitFor(() => expect(handle.snapshot().state).toBe('ready'));
        expect(provider.calls).toHaveLength(1);
        expect(state.progress).toBe(1);
        // Shown again, it is not indexed again.
        view.show();
        await Promise.resolve();
        expect(provider.calls).toHaveLength(1);
    });

    it('says in the view that it cannot show a provider written for another contract, and throws nothing', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] }, { contract: 2 as any });
        const ctx = context();
        const { handle, view } = register(provider, {}, ctx);
        expect(view.message).toBe(
            'This view cannot show its definitions: the provider is written for contract 2, and this platform reads contract 1.'
        );
        expect(contextKey('state')).toBe('unsupported');
        // The manifest's commands exist and do nothing; nothing of the provider is called, nothing is watched.
        await state.commands.get(`${VIEW}.refresh`)!();
        await handle.refresh();
        view.show();
        expect(provider.calls).toEqual([]);
        expect(state.watchers).toEqual([]);
        expect(handle.snapshot()).toEqual({ state: 'unsupported', projects: [] });
        expect(warn).toHaveBeenCalledOnce();
        // Disposing the product's subscriptions leaves nothing behind.
        for (const subscription of ctx.subscriptions.splice(0)) {
            subscription.dispose();
        }
        expect(view.disposed).toBe(true);
        expect([...state.commands.keys()]).toEqual([]);
        warn.mockRestore();
    });
});

describe('the index', () => {
    it('indexes only the file that changed, and keeps the rest', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: true }]);
        // The provider's glob, and every path for the folders deleted, moved or created, changes left out.
        expect(state.watchers.map(entry => [entry.base.name, entry.pattern, entry.ignores])).toEqual([
            ['a', '**/*.def', []],
            ['a', '**/*', [false, true, false]]
        ]);

        provider.files['file:///ws/a/one.def'] = [{ id: 'w2', kind: 'agent', name: 'Editor' }];
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls[1].request).toEqual({ trusted: true, files: ['file:///ws/a/one.def'] });
        expect(await rows()).toEqual(['Agents (2)', '  Editor', '  Reader']);

        // A deleted file takes its definitions with it.
        delete provider.files['file:///ws/a/two.def'];
        state.watchers[0].remove.fire(vscode.Uri.file('/ws/a/two.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.at(-1)!.request).toEqual({ trusted: true, files: ['file:///ws/a/two.def'] });
        expect(await rows()).toEqual(['Agents (1)', '  Editor']);
    });

    it('drops what an answer gives of files it was not asked for', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        });
        const plain = provider.index;
        const { handle } = register(provider);
        await handle.refresh();
        // A provider that answers with its whole project to a request for one file.
        provider.index = (project, request, signal) => plain(project, { trusted: request.trusted }, signal);
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(await rows()).toEqual(['Agents (2)', '  Reader', '  Writer']);
    });

    it('indexes the whole project at each change when the provider does not index files', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] }, { indexesFiles: undefined });
        const { handle } = register(provider);
        await handle.refresh();
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: true }, { trusted: true }]);
    });

    it('indexes a burst of changes as one request, after the debounce', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({}, { watch: { globs: ['**/*.def'], ignoreFolders: ['out'] } });
        const { handle } = register(provider);
        await handle.refresh();
        const watcher = state.watchers[0];
        watcher.change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(50);
        watcher.create.fire(vscode.Uri.file('/ws/a/two.def'));
        watcher.change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(100);
        watcher.remove.fire(vscode.Uri.file('/ws/a/sub/three.def'));
        expect(provider.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(99);
        expect(provider.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1].request.files).toEqual(['file:///ws/a/one.def', 'file:///ws/a/two.def', 'file:///ws/a/sub/three.def']);
        // A file in a build tree, or in a folder the provider names, is no change.
        watcher.change.fire(vscode.Uri.file('/ws/a/out/one.def'));
        watcher.change.fire(vscode.Uri.file('/ws/a/node_modules/x/one.def'));
        watcher.change.fire(vscode.Uri.file('/ws/a/.git/one.def'));
        await vi.advanceTimersByTimeAsync(500);
        expect(provider.calls).toHaveLength(2);
    });

    it('runs one index of a project at a time, and indexes the changes that came meanwhile after it, in one request', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }],
            'file:///ws/a/three.def': [{ id: 't', kind: 'agent', name: 'Third' }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        const plain = provider.index;
        const answers: Array<(index: DefinitionIndex) => void> = [];
        provider.index = (project, request, signal) => {
            plain(project, request, signal);
            return new Promise<DefinitionIndex>(resolve => answers.push(resolve));
        };
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(250);
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/two.def'));
        await vi.advanceTimersByTimeAsync(250);
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/three.def'));
        await vi.advanceTimersByTimeAsync(250);
        // The first runs on; the two changes after it wait for it, and are not asked for yet.
        expect(provider.calls.slice(1).map(call => call.request.files)).toEqual([['file:///ws/a/one.def']]);
        expect(provider.calls[1].signal.aborted).toBe(false);

        answers[0]({ items: [{ id: 'n', kind: 'agent', name: 'New', location: { uri: 'file:///ws/a/one.def', line: 0 } }], faults: [] });
        await vi.advanceTimersByTimeAsync(0);
        expect(await rows()).toEqual(['Agents (3)', '  New', '  Reader', '  Third']);
        // Then the two that waited, as one request.
        expect(provider.calls.slice(2).map(call => call.request.files)).toEqual([['file:///ws/a/two.def', 'file:///ws/a/three.def']]);
        answers[1]({ items: [{ id: 'm', kind: 'tool', name: 'more', location: { uri: 'file:///ws/a/two.def', line: 0 } }], faults: [] });
        await vi.advanceTimersByTimeAsync(0);
        expect(await rows()).toEqual(['Agents (1)', '  New', 'Tools (1)', '  more']);
        expect(provider.calls).toHaveLength(3);
    });

    it('aborts a running index for a refresh, a change of the folders and the disposal only, and drops its late answer', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { handle } = register(provider);
        await handle.refresh();
        const plain = provider.index;
        const answers: Array<(index: DefinitionIndex) => void> = [];
        provider.index = (project, request, signal) => {
            plain(project, request, signal);
            return new Promise<DefinitionIndex>(resolve => answers.push(resolve));
        };
        const late = { items: [{ id: 'stale', kind: 'agent', name: 'Stale', location: { uri: 'file:///ws/a/one.def', line: 0 } }], faults: [] };

        void handle.refresh();
        await vi.advanceTimersByTimeAsync(0);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(0);
        expect(provider.calls[1].signal.aborted).toBe(true);
        answers[0](late);
        await vi.advanceTimersByTimeAsync(0);
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);

        state.foldersChanged.fire({});
        await vi.advanceTimersByTimeAsync(0);
        expect(provider.calls[2].signal.aborted).toBe(true);
        expect(provider.calls[3].signal.aborted).toBe(false);

        handle.dispose();
        expect(provider.calls[3].signal.aborted).toBe(true);
        answers[1](late);
        answers[2](late);
        await vi.advanceTimersByTimeAsync(1000);
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['Writer']);
    });

    it('shows a provider that throws as a problem, and keeps the project\'s last index', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/b/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        const plain = provider.index;
        let broken = true;
        provider.index = (project, request, signal) => {
            if (broken && project.id === 'file:///ws/a') {
                throw new Error('the reader crashed');
            }
            return plain(project, request, signal);
        };
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (2)', '  Reader (b)', '  Writer (a)', 'Problems (1)', '  a (a could not be indexed: the reader crashed)']);
        expect(contextKey('state')).toBe('ready');

        // A rejection is the same, and an answer that is no index too.
        provider.index = async () => {
            throw new Error('rejected');
        };
        await handle.refresh('file:///ws/b');
        expect((await rows()).slice(-2)).toEqual(['  a (a could not be indexed: the reader crashed)', '  b (b could not be indexed: rejected)']);
        provider.index = (() => ({ items: 'none' })) as any;
        await handle.refresh('file:///ws/b');
        expect((await rows()).at(-1)).toBe('  b (b could not be indexed: the provider answered no index (items and faults))');

        broken = false;
        provider.index = (project, request, signal) => plain(project, request, signal);
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (2)', '  Reader (b)', '  Writer (a)']);
    });

    it('shows a search for projects that throws as a problem', async () => {
        const provider = fakeProvider({}, {
            findProjects: () => {
                throw new Error('no manifest');
            }
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Problems (1)', '  Workspace (The projects could not be found: no manifest)']);
    });

    it('indexes each of two workspace folders, and a change in one indexes that one', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/b/two.def': [{ id: 'f', kind: 'tool', name: 'fetch' }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(provider.calls.map(call => call.project).sort()).toEqual(['file:///ws/a', 'file:///ws/b']);
        expect(state.watchers.map(entry => `${entry.base.name} ${entry.pattern}`)).toEqual(['a **/*.def', 'a **/*', 'b **/*.def', 'b **/*']);
        expect(handle.snapshot().projects.map(entry => [entry.project.label, entry.items.map(item => item.name)])).toEqual([
            ['a', ['Writer']],
            ['b', ['fetch']]
        ]);

        watcher('b', '**/*.def').change.fire(vscode.Uri.file('/ws/b/two.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.at(-1)).toMatchObject({ project: 'file:///ws/b', request: { files: ['file:///ws/b/two.def'] } });

        // A third folder: new watchers, and the projects are looked for again.
        api.workspace.workspaceFolders = [...api.workspace.workspaceFolders, folder('/ws/c', 2)];
        state.foldersChanged.fire({});
        await vi.advanceTimersByTimeAsync(0);
        await vi.waitFor(() => expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['a', 'b', 'c']));
        expect(state.watchers.filter(entry => !entry.disposed).map(entry => `${entry.base.name} ${entry.pattern}`)).toEqual([
            'a **/*.def', 'a **/*', 'b **/*.def', 'b **/*', 'c **/*.def', 'c **/*'
        ]);
        expect(state.watchers.filter(entry => entry.disposed)).toHaveLength(4);
    });

    it('looks for the projects again when a file under none of them changes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const roots: string[] = ['file:///ws/a/p1'];
        const provider = fakeProvider({
            'file:///ws/a/p1/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/p2/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        }, {
            findProjects: () => roots.map(root => ({ id: root, label: root.slice(root.lastIndexOf('/') + 1), root }))
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);
        roots.push('file:///ws/a/p2');
        state.watchers[0].create.fire(vscode.Uri.file('/ws/a/p2/two.def'));
        await vi.advanceTimersByTimeAsync(250);
        await vi.waitFor(async () => expect(await rows()).toEqual(['Agents (2)', '  Reader (p2)', '  Writer (p1)']));
    });
});

describe('workspace trust', () => {
    it('calls nothing of the provider in an untrusted workspace, says why the view is empty, and indexes once trusted', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.isTrusted = false;
        let searched = 0;
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] }, {
            findProjects: folders => {
                searched++;
                return folders.map(entry => ({ id: entry.uri, label: entry.name, root: entry.uri }));
            }
        });
        const { handle, view } = register(provider);
        await handle.refresh();
        state.watchers[0].change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searched).toBe(0);
        expect(provider.calls).toEqual([]);
        expect(await rows()).toEqual([]);
        expect(contextKey('state')).toBe('untrusted');
        expect(view.message).toBe('The workspace is not trusted, so its definitions are not read.');

        api.workspace.isTrusted = true;
        state.trustGranted.fire();
        await vi.waitFor(async () => expect(await rows()).toEqual(['Agents (1)', '  Writer']));
        expect(provider.calls[0].request.trusted).toBe(true);
        expect(contextKey('state')).toBe('ready');
        expect(view.message).toBeUndefined();
    });

    it('leaves the reason to the welcome content when the manifest has one for the untrusted state', async () => {
        api.workspace.isTrusted = false;
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const welcome = (when: string) => ({
            ...context(),
            extension: { packageJSON: { contributes: { viewsWelcome: [{ view: VIEW, when, contents: '[Manage Workspace Trust](command:workbench.trust.manage)' }] } } }
        });
        const { handle, view } = register(provider, {}, welcome(`${VIEW}.state == untrusted`));
        await handle.refresh();
        expect(contextKey('state')).toBe('untrusted');
        // VS Code would hide the welcome content under a message.
        expect(view.message).toBeUndefined();

        // Welcome content for another state is no reason given.
        handle.dispose();
        state.commands.clear();
        const other = register(provider, {}, welcome(`${VIEW}.state == empty`));
        await other.handle.refresh();
        expect(other.view.message).toBe('The workspace is not trusted, so its definitions are not read.');
    });

    it('calls a provider that reads an untrusted workspace as text, and tells it so', async () => {
        api.workspace.isTrusted = false;
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] }, { readsUntrusted: true });
        const { handle, view } = register(provider);
        await handle.refresh();
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: false }]);
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);
        expect(view.message).toBeUndefined();
    });
});

describe('beside the lazy platform', () => {
    it('runs the catalog\'s commands the manifest names at once, without loading the platform', async () => {
        const ctx = { ...context(), extension: { packageJSON: { contributes: { commands: [{ command: `${VIEW}.refresh` }, { command: `${VIEW}.filter` }] } } } };
        let loaded = 0;
        const platform = activateLazyPlatform(ctx as any, { displayName: 'Product', load: () => void loaded++ });
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const handle = registerDefinitionCatalog(ctx as any, { viewId: VIEW, provider });
        live.push(handle);
        await state.commands.get(`${VIEW}.refresh`)!();
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);
        expect(loaded).toBe(0);
        expect(platform.state).toBe('waiting');
        for (const subscription of ctx.subscriptions.splice(0)) {
            subscription.dispose();
        }
    });
});

describe('folders deleted, moved and created', () => {
    const files = (): Files => ({
        'file:///ws/a/top.def': [{ id: 'top', kind: 'agent', name: 'Top' }],
        'file:///ws/a/sub/one.def': [{ id: 'one', kind: 'agent', name: 'One' }],
        'file:///ws/a/sub/deep/two.def': [{ id: 'two', kind: 'tool', name: 'two' }],
        'file:///ws/a/sub/bad.def': { fault: 'invalid syntax', line: 0 },
        'file:///ws/a/subway.def': [{ id: 'subway', kind: 'agent', name: 'Subway' }]
    });

    it('indexes every file it holds under a folder that was deleted, and drops them', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(files());
        const { handle } = register(provider);
        await handle.refresh();
        for (const uri of Object.keys(provider.files).filter(uri => uri.startsWith('file:///ws/a/sub/'))) {
            delete provider.files[uri];
        }
        // VS Code reports the deletion of a folder as one event, for the folder.
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/sub'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.at(-1)!.request.files!.sort()).toEqual([
            'file:///ws/a/sub/bad.def', 'file:///ws/a/sub/deep/two.def', 'file:///ws/a/sub/one.def'
        ]);
        expect(await rows()).toEqual(['Agents (2)', '  Subway', '  Top']);
    });

    it('indexes the files under a folder that was moved in, and drops those of the folder it was moved from', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(files());
        const { handle } = register(provider);
        await handle.refresh();
        // `mv sub sub_moved`: a deletion of the old folder and a creation of the new one.
        for (const uri of Object.keys(provider.files).filter(uri => uri.startsWith('file:///ws/a/sub/'))) {
            provider.files[uri.replace('/sub/', '/sub_moved/')] = provider.files[uri];
            delete provider.files[uri];
        }
        state.folders.add('/ws/a/sub_moved');
        state.disk = new Set(Object.keys(provider.files).map(uri => vscode.Uri.parse(uri).path));
        state.disk.add('/ws/a/sub_moved/node_modules/x/skip.def');
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/sub'));
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/sub_moved'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls).toHaveLength(2);
        expect(provider.calls[1].request.files!.sort()).toEqual([
            'file:///ws/a/sub/bad.def', 'file:///ws/a/sub/deep/two.def', 'file:///ws/a/sub/one.def',
            'file:///ws/a/sub_moved/bad.def', 'file:///ws/a/sub_moved/deep/two.def', 'file:///ws/a/sub_moved/one.def'
        ]);
        // Looked for under the new folder alone, the ignored folders left out.
        expect(state.found).toEqual([{ base: '/ws/a/sub_moved', pattern: '**/*.def', exclude: '**/{node_modules,.git}/**' }]);
        expect(await rows()).toEqual(['Agents (3)', '  One', '  Subway', '  Top', 'Tools (1)', '  two', 'Problems (1)', '  bad.def:1 (invalid syntax)']);
        expect(handle.snapshot().projects[0].faults.map(fault => fault.uri)).toEqual(['file:///ws/a/sub_moved/bad.def']);
    });

    it('takes a file created as no folder, and an ignored folder as no change', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(files(), { watch: { globs: ['**/*.def'], ignoreFolders: ['out'] } });
        const { handle } = register(provider);
        await handle.refresh();
        state.folders.add('/ws/a/out/gen');
        state.folders.add('/ws/a/node_modules');
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/notes.txt'));
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/out/gen'));
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/node_modules'));
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/out'));
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/unknown'));
        await vi.advanceTimersByTimeAsync(500);
        expect(provider.calls).toHaveLength(1);
        expect(state.found).toEqual([]);
    });

    it('indexes the whole project for a folder deleted or created when the provider does not index files', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(files(), { indexesFiles: undefined });
        const { handle } = register(provider);
        await handle.refresh();
        delete provider.files['file:///ws/a/sub/one.def'];
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/sub'));
        await vi.advanceTimersByTimeAsync(250);
        state.folders.add('/ws/a/fresh');
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/fresh'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: true }, { trusted: true }, { trusted: true }]);
        expect(state.found).toEqual([]);
    });

    it('looks for the projects again when the folder of a project is deleted', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const roots = ['file:///ws/a/p1', 'file:///ws/a/p2'];
        const provider = fakeProvider({
            'file:///ws/a/p1/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/p2/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        }, {
            findProjects: () => roots.map(root => ({ id: root, label: root.slice(root.lastIndexOf('/') + 1), root }))
        });
        const { handle } = register(provider);
        await handle.refresh();
        roots.pop();
        delete provider.files['file:///ws/a/p2/two.def'];
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/p2'));
        await vi.advanceTimersByTimeAsync(250);
        await vi.waitFor(async () => expect(await rows()).toEqual(['Agents (1)', '  Writer']));
        expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['p1']);
    });
});

describe('steady changes', () => {
    it('lands a whole index slower than the changes, saved every 600 ms (the review\'s R1)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let answered = 0;
        let running = 0;
        let most = 0;
        const signals: AbortSignal[] = [];
        const provider = fakeProvider({}, {
            index: (_project, request, signal) => {
                signals.push(signal);
                running++;
                most = Math.max(most, running);
                return new Promise<DefinitionIndex>(resolve => setTimeout(() => {
                    running--;
                    answered++;
                    resolve({ items: [{ id: `x${answered}`, kind: 'agent', name: `X${answered}`, location: { uri: 'file:///ws/a/x.def', line: 0 } }], faults: [] });
                }, request.files ? 300 : 1000));
            }
        });
        const { handle } = register(provider);
        void handle.refresh();
        for (let t = 0; t < 10_000; t += 600) {
            watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
            await vi.advanceTimersByTimeAsync(600);
        }
        expect(handle.snapshot().projects[0].items.length).toBe(1);
        expect(answered).toBeGreaterThanOrEqual(10);
        expect(most).toBe(1);
        expect(signals.every(signal => !signal.aborted)).toBe(true);
    });

    it('lands a per-file index slower than the saves, one a second (the review\'s R1b)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let version = 0;
        const shown: string[] = [];
        const provider = fakeProvider({}, {
            index: (_project, request) => {
                const item = { id: 'x', kind: 'agent', name: `X${version}`, location: { uri: 'file:///ws/a/x.def', line: 0 } };
                if (!request.files) {
                    return { items: [item], faults: [] };
                }
                return new Promise<DefinitionIndex>(resolve => setTimeout(() => resolve({ items: [item], faults: [] }), 1500));
            }
        });
        const { handle } = register(provider);
        await handle.refresh();
        for (let t = 0; t < 10_000; t += 1000) {
            version++;
            watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
            await vi.advanceTimersByTimeAsync(1000);
            shown.push(handle.snapshot().projects[0].items[0].name);
        }
        // Each index lands, and reads what the disk held when it started.
        expect(new Set(shown).size).toBeGreaterThanOrEqual(5);
        expect(shown.at(-1)).not.toBe('X0');
        await vi.advanceTimersByTimeAsync(5000);
        expect(handle.snapshot().projects[0].items[0].name).toBe('X10');
    });

    it('lets a slow search for projects end, and searches again after it (the review\'s R2)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const searches: AbortSignal[] = [];
        let running = 0;
        let most = 0;
        const provider = fakeProvider({ 'file:///ws/a/p/x.def': [{ id: 'x', kind: 'agent', name: 'X' }] }, {
            findProjects: (_folders, signal) => {
                searches.push(signal);
                running++;
                most = Math.max(most, running);
                return new Promise(resolve => setTimeout(() => {
                    running--;
                    resolve([{ id: 'p', label: 'p', root: 'file:///ws/a/p' }]);
                }, 1000));
            }
        });
        const { handle } = register(provider);
        void handle.refresh();
        for (let t = 0; t < 10_000; t += 600) {
            watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/scratch.def'));
            await vi.advanceTimersByTimeAsync(600);
        }
        expect(handle.snapshot().projects.map(entry => entry.items.length)).toEqual([1]);
        expect(searches.every(signal => !signal.aborted)).toBe(true);
        expect(most).toBe(1);
        // The project found again is the same: its index is not asked for again.
        expect(provider.calls).toHaveLength(1);
    });

    it('lets a file change wait for a whole index, which lands, then indexes the file', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const plain = provider.index;
        provider.index = (project, request, signal) =>
            new Promise<DefinitionIndex>(resolve => setTimeout(() => resolve(plain(project, request, signal) as DefinitionIndex), 1000));
        const { handle } = register(provider);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(100);
        provider.files['file:///ws/a/two.def'] = [{ id: 'r', kind: 'agent', name: 'Reader' }];
        watcher('a', '**/*.def').create.fire(vscode.Uri.file('/ws/a/two.def'));
        await vi.advanceTimersByTimeAsync(900);
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: true }]);
        expect(provider.calls[0].signal.aborted).toBe(false);
        expect(handle.snapshot().projects[0].items.map(item => item.name).sort()).toEqual(['Reader', 'Writer']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(provider.calls.map(call => call.request)).toEqual([{ trusted: true }, { trusted: true, files: ['file:///ws/a/two.def'] }]);
    });
});

describe('a provider that does not answer', () => {
    it('stops waiting at the deadline, says so, and ends the progress and the refresh', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let ended = 0;
        const progress = api.window.withProgress;
        api.window.withProgress = (_options: any, task: () => Promise<unknown>) => task().then(() => void ended++);
        try {
            const signals: AbortSignal[] = [];
            const provider = fakeProvider({}, {
                timeoutMs: 5000,
                // Ignores its signal, and never answers.
                index: (_project, _request, signal) => {
                    signals.push(signal);
                    return new Promise<DefinitionIndex>(() => undefined);
                }
            });
            const { handle } = register(provider);
            let settled = false;
            void handle.refresh().then(() => (settled = true));
            await vi.advanceTimersByTimeAsync(4999);
            expect(settled).toBe(false);
            expect(contextKey('state')).toBe('indexing');
            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toBe(true);
            expect(ended).toBe(1);
            expect(signals[0].aborted).toBe(true);
            expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: the index took longer than 5 s)']);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            api.window.withProgress = progress;
        }
    });

    it('stops waiting for an index that a refresh aborted, though the provider never answers', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let ended = 0;
        const progress = api.window.withProgress;
        api.window.withProgress = (_options: any, task: () => Promise<unknown>) => task().then(() => void ended++);
        try {
            let first = true;
            const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
            const plain = provider.index;
            provider.index = (project, request, signal) => {
                if (first) {
                    first = false;
                    return new Promise<DefinitionIndex>(() => undefined);
                }
                return plain(project, request, signal);
            };
            const { handle } = register(provider);
            let settled = false;
            void handle.refresh().then(() => (settled = true));
            await vi.advanceTimersByTimeAsync(10);
            await handle.refresh();
            await vi.advanceTimersByTimeAsync(0);
            expect(settled).toBe(true);
            expect(ended).toBe(1);
            expect(await rows()).toEqual(['Agents (1)', '  Writer']);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            api.window.withProgress = progress;
        }
    });

    it('stops waiting for a search for projects at the deadline', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({}, { timeoutMs: 2000, findProjects: () => new Promise(() => undefined) });
        const { handle } = register(provider);
        let settled = false;
        void handle.refresh().then(() => (settled = true));
        await vi.advanceTimersByTimeAsync(2000);
        expect(settled).toBe(true);
        expect(await rows()).toEqual(['Problems (1)', '  Workspace (The projects could not be found: the search took longer than 2 s)']);
    });
});

describe('where a project begins', () => {
    const nested = () => {
        const roots = ['file:///ws/a/p1', 'file:///ws/a/p2'];
        const provider = fakeProvider({
            'file:///ws/a/p1/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/p1/inner/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }],
            'file:///ws/a/p2/three.def': [{ id: 't', kind: 'tool', name: 'three' }]
        }, {
            watch: { globs: ['**/*.def'], projectGlobs: ['**/project.toml'] },
            findProjects: () => roots.map(root => ({ id: root, label: root.slice(root.lastIndexOf('/') + 1), root }))
        });
        return { roots, provider };
    };

    it('does nothing for a change under no project when the provider names the files that mark one', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let searches = 0;
        const { provider } = nested();
        const find = provider.findProjects!;
        provider.findProjects = (folders, signal) => {
            searches++;
            return find(folders, signal);
        };
        const { handle } = register(provider);
        await handle.refresh();
        const before = provider.calls.length;
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/notes/scratch.def'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searches).toBe(1);
        expect(provider.calls).toHaveLength(before);
        expect(watcher('a', '**/project.toml').ignores).toEqual([]);
    });

    it('finds a project nested in another when its marker is created, and indexes only the two', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { roots, provider } = nested();
        const { handle } = register(provider);
        await handle.refresh();
        provider.calls.length = 0;
        roots.push('file:///ws/a/p1/inner');
        watcher('a', '**/project.toml').create.fire(vscode.Uri.file('/ws/a/p1/inner/project.toml'));
        await vi.advanceTimersByTimeAsync(250);
        await handle.refresh('file:///ws/a/p1/inner').catch(() => undefined);
        expect(provider.calls.map(call => [call.project, call.request.files ?? 'whole']).sort()).toEqual([
            ['file:///ws/a/p1', 'whole'],
            ['file:///ws/a/p1/inner', 'whole'],
            ['file:///ws/a/p1/inner', 'whole']
        ]);
        expect(handle.snapshot().projects.map(entry => [entry.project.label, entry.items.map(item => item.name)])).toEqual([
            ['p1', ['Writer', 'Reader']],
            ['p2', ['three']],
            ['inner', ['Reader']]
        ]);
    });

    it('looks for the projects again for a folder created under no project only when a marker is under it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let searches = 0;
        const { roots, provider } = nested();
        const find = provider.findProjects!;
        provider.findProjects = (folders, signal) => {
            searches++;
            return find(folders, signal);
        };
        const { handle } = register(provider);
        await handle.refresh();
        state.folders.add('/ws/a/notes');
        state.disk.add('/ws/a/notes/readme.def');
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/notes'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searches).toBe(1);
        expect(state.found).toEqual([{ base: '/ws/a/notes', pattern: '**/project.toml', exclude: '**/{node_modules,.git}/**' }]);

        state.folders.add('/ws/a/p3');
        state.disk.add('/ws/a/p3/project.toml');
        roots.push('file:///ws/a/p3');
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/p3'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searches).toBe(2);
        expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['p1', 'p2', 'p3']);
    });

    it('looks for the projects again for a folder created in a project with a marker under it, and not for one without', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let searches = 0;
        const { roots, provider } = nested();
        const find = provider.findProjects!;
        provider.findProjects = (folders, signal) => {
            searches++;
            return find(folders, signal);
        };
        const { handle } = register(provider);
        await handle.refresh();
        state.folders.add('/ws/a/p1/plain');
        state.disk.add('/ws/a/p1/plain/four.def');
        provider.files['file:///ws/a/p1/plain/four.def'] = [{ id: 'f', kind: 'tool', name: 'four' }];
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/p1/plain'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searches).toBe(1);
        expect(provider.calls.at(-1)!.request.files).toEqual(['file:///ws/a/p1/plain/four.def']);

        state.folders.add('/ws/a/p1/lib');
        state.disk.add('/ws/a/p1/lib/project.toml');
        roots.push('file:///ws/a/p1/lib');
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/p1/lib'));
        await vi.advanceTimersByTimeAsync(500);
        expect(searches).toBe(2);
        expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['p1', 'p2', 'lib']);
    });

    it('looks for the projects again, without markers, for a change under no project, and indexes only what changed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { roots, provider } = nested();
        provider.watch = { globs: ['**/*.def'] };
        let searches = 0;
        const find = provider.findProjects!;
        provider.findProjects = (folders, signal) => {
            searches++;
            return find(folders, signal);
        };
        const { handle } = register(provider);
        await handle.refresh();
        provider.calls.length = 0;
        // The review's R2b: a file saved under no project.
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/notes/scratch.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(searches).toBe(2);
        expect(provider.calls).toEqual([]);
        // A new project is indexed, alone.
        roots.push('file:///ws/a/p3');
        provider.files['file:///ws/a/p3/four.def'] = [{ id: 'f', kind: 'agent', name: 'Four' }];
        watcher('a', '**/*.def').create.fire(vscode.Uri.file('/ws/a/p3/four.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.map(call => [call.project, call.request.files ?? 'whole'])).toEqual([['file:///ws/a/p3', 'whole']]);
        expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['p1', 'p2', 'p3']);
    });
});

describe('what the tree draws', () => {
    it('draws the tree once for a refresh of 50 projects, not at all for a change that changes nothing, and once for one that does', async () => {
        api.workspace.workspaceFolders = Array.from({ length: 50 }, (_, at) => folder(`/ws/p${at}`, at));
        let name = 'X';
        const provider = fakeProvider({}, { index: async () => ({ items: [{ id: 'x', kind: 'agent', name, location: { uri: 'file:///ws/p0/x.def', line: 0 } }], faults: [] }) });
        const { handle, view } = register(provider);
        const redraws = countRedraws(view);
        await handle.refresh();
        expect(redraws.count).toBe(1);
        expect(contextKey('state')).toBe('ready');

        await handle.refresh('file:///ws/p0');
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(redraws.count).toBe(1);

        name = 'Y';
        await handle.refresh('file:///ws/p0');
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(redraws.count).toBe(2);
    });

    it('draws again only the groups whose rows changed, the same objects VS Code was given, and the whole tree when its top level changed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/two.def': [{ id: 'f', kind: 'tool', name: 'fetch' }]
        });
        const { handle, view } = register(provider);
        await handle.refresh();
        const tree = view.options.treeDataProvider;
        const [agents, tools] = await tree.getChildren(undefined);
        const fired: unknown[] = [];
        tree.onDidChangeTreeData((event: unknown) => fired.push(event));

        // The file of both kinds is indexed again: the tool in it is the same, so its group is not drawn again.
        provider.files['file:///ws/a/one.def'] = [{ id: 'w', kind: 'agent', name: 'Writer' }, { id: 'p', kind: 'agent', name: 'Planner' }];
        provider.files['file:///ws/a/two.def'] = [{ id: 'f', kind: 'tool', name: 'fetch' }];
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/one.def'));
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/two.def'));
        await vi.advanceTimersByTimeAsync(400);
        expect(fired).toHaveLength(1);
        expect((fired[0] as unknown[])).toHaveLength(1);
        expect((fired[0] as unknown[])[0]).toBe(agents);
        // The group VS Code holds now has the new rows.
        expect(tree.getChildren(agents).map((node: any) => node.item.name)).toEqual(['Planner', 'Writer']);
        expect(tree.getTreeItem(agents).description).toBe('2');
        expect((await tree.getChildren(undefined))[1]).toBe(tools);

        // A definition that changed in place (its detail), the rows' order the same.
        provider.files['file:///ws/a/two.def'] = [{ id: 'f', kind: 'tool', name: 'fetch', detail: 'reads the web' }];
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/two.def'));
        await vi.advanceTimersByTimeAsync(400);
        expect(fired).toHaveLength(2);
        expect((fired[1] as unknown[])[0]).toBe(tools);
        expect(tree.getTreeItem(tree.getChildren(tools)[0]).description).toBe('reads the web');
        fired.length = 1;

        // A fault: the Problems group is new, so the top level changed.
        provider.files['file:///ws/a/three.def'] = { fault: 'bad' };
        watcher('a', '**/*.def').create.fire(vscode.Uri.file('/ws/a/three.def'));
        await vi.advanceTimersByTimeAsync(400);
        expect(fired.at(-1)).toBeUndefined();
        expect(fired).toHaveLength(2);

        // Another fault: only the Problems group.
        provider.files['file:///ws/a/four.def'] = { fault: 'worse' };
        watcher('a', '**/*.def').create.fire(vscode.Uri.file('/ws/a/four.def'));
        await vi.advanceTimersByTimeAsync(400);
        const problems = (await tree.getChildren(undefined)).at(-1);
        expect(fired.at(-1)).toEqual([problems]);
        expect(problems.type).toBe('problems');
    });

    it('starts a group of more than 200 definitions collapsed, and a smaller one open', async () => {
        const items = (kind: string, count: number) =>
            Array.from({ length: count }, (_, at) => ({ id: `${kind}${at}`, kind, name: `${kind}${String(at).padStart(3, '0')}`, line: at }));
        const provider = fakeProvider({ 'file:///ws/a/one.def': [...items('agent', 200), ...items('task', 201)] });
        const { handle } = register(provider);
        await handle.refresh();
        const tree = state.views.get(VIEW).options.treeDataProvider;
        const groups = (await tree.getChildren(undefined)).map((node: unknown) => tree.getTreeItem(node));
        expect(groups.map((item: any) => [item.label, item.collapsibleState])).toEqual([
            ['Agents', vscode.TreeItemCollapsibleState.Expanded],
            ['Tasks', vscode.TreeItemCollapsibleState.Collapsed]
        ]);
    });

    it('gives each row a name of its own for a screen reader', async () => {
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer', detail: 'drafts', line: 4 }],
            'file:///ws/b/two.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/b/broken.def': { fault: 'invalid syntax', line: 2 }
        });
        const plain = provider.index;
        provider.index = (project, request, signal) => {
            if (project.id === 'file:///ws/b' && request.files) {
                throw new Error('the reader crashed');
            }
            return plain(project, request, signal);
        };
        const { handle } = register(provider);
        await handle.refresh();
        await state.commands.get(`${VIEW}.groupBy`)!('project');
        expect((await treeItems()).map(item => item.accessibilityInformation?.label)).toEqual([
            'Project a, 1 definition',
            'Agents of a, 1 definition',
            'Agents Writer, drafts, in a, one.def line 5',
            'Project b, 1 definition',
            'Agents of b, 1 definition',
            'Agents Writer, in b, two.def line 1',
            'Problems, 1',
            'Problem in broken.def line 3: invalid syntax'
        ]);
        await state.commands.get(`${VIEW}.groupBy`)!('kind');
        await handle.refresh('file:///ws/b');
        const labels = (await treeItems()).map(item => item.accessibilityInformation?.label);
        expect(labels.slice(0, 3)).toEqual([
            'Agents, 2 definitions',
            'Agents Writer, drafts, in a, one.def line 5',
            'Agents Writer, in b, two.def line 1'
        ]);
        expect(labels.at(-1)).toBe('Problem in broken.def line 3: invalid syntax');
    });

    it('names a file whose name holds % as it is, and opens a problem that has no file nowhere', async () => {
        const hundred = vscode.Uri.file('/ws/a/100%.def').toString();
        const spelled = vscode.Uri.file('/ws/a/a%20b.def').toString();
        const provider = fakeProvider({
            [hundred]: { fault: 'bad', line: 0 },
            [spelled]: { fault: 'worse' }
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(hundred).toBe('file:///ws/a/100%25.def');
        expect(await rows()).toEqual(['Problems (2)', '  100%.def:1 (bad)', '  a%20b.def (worse)']);
        expect((await treeItems()).at(-1).accessibilityInformation.label).toBe('Problem in a%20b.def: worse');

        provider.index = () => {
            throw new Error('the reader crashed');
        };
        await handle.refresh();
        const failure = (await treeItems()).find(item => item.label === 'a');
        expect(failure.description).toBe('a could not be indexed: the reader crashed');
        expect(failure.command).toBeUndefined();
        expect(failure.accessibilityInformation.label).toBe('Problem of a: a could not be indexed: the reader crashed');
    });

    it('shows the first of two definitions of one id in a project, lists the other under Problems, and keeps ids of two projects apart', async () => {
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/a/x', 1)];
        const provider = fakeProvider({}, {
            index: project => project.root.endsWith('/x')
                ? { items: [{ id: 'y', kind: 'agent', name: 'Y2' }], faults: [] }
                : {
                    items: [
                        { id: 'x/y', kind: 'agent', name: 'Y1' },
                        { id: 'm.Foo', kind: 'agent', name: 'Foo', location: { uri: 'file:///ws/a/m.def', line: 1 } },
                        { id: 'm.Foo', kind: 'agent', name: 'Foo', location: { uri: 'file:///ws/a/m.def', line: 9 } }
                    ],
                    faults: []
                }
        });
        const { handle } = register(provider);
        await handle.refresh();
        const ids = (await treeItems()).map(item => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(await rows()).toEqual([
            'Agents (3)',
            '  Foo (a)',
            '  Y1 (a)',
            '  Y2 (x)',
            'Problems (1)',
            '  m.def:10 (Foo is not shown: Foo (m.def:2) has its id, "m.Foo")'
        ]);
        expect(handle.snapshot().projects[0].items.map(item => item.location?.line)).toEqual([undefined, 1]);
    });

    it('keeps the same of two definitions of one id first when the file of the first is indexed again', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({
            'file:///ws/a/one.def': [{ id: 'same', kind: 'agent', name: 'First' }],
            'file:///ws/a/two.def': [{ id: 'same', kind: 'agent', name: 'Second' }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['First']);
        provider.files['file:///ws/a/one.def'] = [{ id: 'same', kind: 'agent', name: 'First again' }];
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['First again']);
        expect(handle.snapshot().projects[0].duplicates.map(fault => fault.uri)).toEqual(['file:///ws/a/two.def']);
    });
});

describe('paths and spellings', () => {
    it('sees changes in a workspace that lives under a folder named like an ignored one', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.workspaceFolders = [folder('/home/u/build/ws')];
        const provider = fakeProvider({}, { watch: { globs: ['**/*.def'], ignoreFolders: ['build'] } });
        const { handle } = register(provider);
        await handle.refresh();
        watcher('ws', '**/*.def').change.fire(vscode.Uri.file('/home/u/build/ws/src/x.def'));
        watcher('ws', '**/*.def').change.fire(vscode.Uri.file('/home/u/build/ws/build/y.def'));
        // A file named like an ignored folder is a file.
        watcher('ws', '**/*.def').change.fire(vscode.Uri.file('/home/u/build/ws/src/build'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.map(call => call.request.files)).toEqual([
            undefined,
            ['file:///home/u/build/ws/src/x.def', 'file:///home/u/build/ws/src/build']
        ]);
    });

    it('replaces the items of a file the provider spells otherwise than VS Code', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let name: string | undefined = 'Old';
        const asked: Array<string[] | undefined> = [];
        const provider = fakeProvider({}, {
            // A provider that spells the URI as written, a space and all.
            index: (_project, request) => {
                asked.push(request.files);
                return { items: name ? [{ id: 'x', kind: 'agent', name, location: { uri: 'file:///ws/a/my dir/my file.def', line: 0 } }] : [], faults: [] };
            }
        });
        const { handle } = register(provider);
        await handle.refresh();
        name = 'New';
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/my dir/my file.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked[1]).toEqual(['file:///ws/a/my%20dir/my%20file.def']);
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['New']);

        // And the deletion of its folder takes them, whatever their spelling.
        name = undefined;
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/my dir'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked[2]).toEqual(['file:///ws/a/my%20dir/my%20file.def']);
        expect(handle.snapshot().projects[0].items).toEqual([]);
    });

    it('indexes a file in the deepest project whose root holds it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({}, {
            findProjects: () => [
                { id: 'outer', label: 'outer', root: 'file:///ws/a' },
                { id: 'inner', label: 'inner', root: 'file:///ws/a/in' },
                { id: 'other', label: 'other', root: 'file:///ws/a/in2' }
            ]
        });
        const { handle } = register(provider);
        await handle.refresh();
        provider.calls.length = 0;
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/in/deep/x.def'));
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/in2x.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(provider.calls.map(call => [call.project, call.request.files])).toEqual([
            ['inner', ['file:///ws/a/in/deep/x.def']],
            ['outer', ['file:///ws/a/in2x.def']]
        ]);
    });
});

describe('what a later index changes', () => {
    it('removes a failure\'s row once an index of the project succeeds', async () => {
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const plain = provider.index;
        provider.index = () => {
            throw new Error('the reader crashed');
        };
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: the reader crashed)']);
        provider.index = plain;
        await handle.refresh('file:///ws/a');
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);
    });

    it('says what an index that stopped short said, until an index does not', async () => {
        let incomplete: string | undefined = 'Stopped at 1,000 files.';
        const provider = fakeProvider({}, { index: () => ({ items: [], faults: [], ...(incomplete ? { incomplete } : {}) }) });
        const { handle, view } = register(provider);
        await handle.refresh();
        expect(view.message).toBe('a: Stopped at 1,000 files.');
        incomplete = undefined;
        await handle.refresh();
        expect(view.message).toBeUndefined();
    });
});

describe('the end of a catalog', () => {
    it('aborts its indexes and its search, and leaves no watcher, listener, command or timer', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({}, { watch: { globs: ['**/*.def'], projectGlobs: ['**/project.toml'] } });
        const signals: AbortSignal[] = [];
        provider.index = (_project, _request, signal) => {
            signals.push(signal);
            return new Promise<DefinitionIndex>(() => undefined);
        };
        const { handle, view } = register(provider);
        let told = 0;
        handle.onDidChange(() => told++);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(0);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        const watchers = state.watchers.length;
        handle.dispose();
        // Neither the debounce of the change, nor the deadline of the index, nor the redraw of the tree is left.
        expect(vi.getTimerCount()).toBe(0);
        expect(signals.map(signal => signal.aborted)).toEqual([true]);
        expect(watchers).toBe(3);
        expect(state.watchers.every(entry => entry.disposed)).toBe(true);
        expect(state.watchers.every(entry => entry.change.size() + entry.create.size() + entry.remove.size() === 0)).toBe(true);
        expect(state.trustGranted.size()).toBe(0);
        expect(state.foldersChanged.size()).toBe(0);
        expect(view.disposed).toBe(true);
        expect([...state.commands.keys()]).toEqual([]);
        const before = told;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(told).toBe(before);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('aborts a search for projects that runs', async () => {
        let signal: AbortSignal | undefined;
        const provider = fakeProvider({}, {
            findProjects: (_folders, given) => {
                signal = given;
                return new Promise(() => undefined);
            }
        });
        const { handle } = register(provider);
        void handle.refresh();
        await Promise.resolve();
        handle.dispose();
        expect(signal!.aborted).toBe(true);
    });

    it('tells a listener until it is disposed, and tells the others when one throws', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { handle } = register(provider);
        const heard: string[] = [];
        handle.onDidChange(() => {
            throw new Error('a listener that fails');
        });
        const second = handle.onDidChange(snapshot => heard.push(snapshot.state));
        await handle.refresh();
        expect(heard).toEqual(['ready']);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('a listener that fails'));
        second.dispose();
        provider.files['file:///ws/a/one.def'] = [{ id: 'x', kind: 'agent', name: 'Other' }];
        await handle.refresh();
        expect(heard).toEqual(['ready']);
        warn.mockRestore();
    });
});

describe('workspace trust and the view', () => {
    it('does not index a view never shown when trust is granted', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.isTrusted = false;
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { view } = register(provider);
        api.workspace.isTrusted = true;
        state.trustGranted.fire();
        await vi.advanceTimersByTimeAsync(1000);
        expect(provider.calls).toEqual([]);
        view.show();
        await vi.advanceTimersByTimeAsync(0);
        expect(provider.calls).toHaveLength(1);
    });

    it('calls nothing of a provider that does not read an untrusted workspace, on any path (the review\'s R8)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        api.workspace.isTrusted = false;
        let calls = 0;
        const provider = fakeProvider({}, {
            watch: { globs: ['**/*.def'], projectGlobs: ['**/project.toml'] },
            findProjects: folders => {
                calls++;
                return folders.map(entry => ({ id: entry.uri, label: entry.name, root: entry.uri }));
            },
            index: () => {
                calls++;
                return { items: [], faults: [] };
            }
        });
        state.folders.add('/ws/a/sub');
        const { handle, view } = register(provider);
        view.show();
        await handle.refresh();
        await handle.refresh('file:///ws/a');
        await state.commands.get(`${VIEW}.refresh`)!();
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        watcher('a', '**/project.toml').create.fire(vscode.Uri.file('/ws/a/p/project.toml'));
        watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/sub'));
        watcher('a', '**/*').remove.fire(vscode.Uri.file('/ws/a/old'));
        await vi.advanceTimersByTimeAsync(0);
        // Not even a search is scheduled for them.
        expect(vi.getTimerCount()).toBe(0);
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        state.foldersChanged.fire({});
        await handle.reveal('anything');
        await vi.advanceTimersByTimeAsync(1000);
        expect(calls).toBe(0);
    });
});

describe('what the review\'s mutations left untested', () => {
    it('aborts the running index of a project refreshed alone', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({ 'file:///ws/a/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const { handle } = register(provider);
        await handle.refresh();
        const plain = provider.index;
        let first = true;
        provider.index = (project, request, signal) => {
            if (first) {
                first = false;
                plain(project, request, signal);
                return new Promise<DefinitionIndex>(() => undefined);
            }
            return plain(project, request, signal);
        };
        void handle.refresh('file:///ws/a');
        await vi.advanceTimersByTimeAsync(0);
        await handle.refresh('file:///ws/a');
        expect(provider.calls[1].signal.aborted).toBe(true);
        expect(provider.calls[2].signal.aborted).toBe(false);
        expect(await rows()).toEqual(['Agents (1)', '  Writer']);
    });

    it('keeps what a project showed while its new root is indexed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let root = 'file:///ws/a/p';
        const provider = fakeProvider({ 'file:///ws/a/p/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] }, {
            findProjects: () => [{ id: 'p', label: 'p', root }]
        });
        const { handle } = register(provider);
        await handle.refresh();
        const plain = provider.index;
        provider.index = (project, request, signal) =>
            new Promise<DefinitionIndex>(resolve => setTimeout(() => resolve(plain(project, request, signal) as DefinitionIndex), 1000));
        provider.files = { 'file:///ws/a/q/one.def': [{ id: 'w', kind: 'agent', name: 'Moved' }] };
        root = 'file:///ws/a/q';
        state.foldersChanged.fire({});
        await vi.advanceTimersByTimeAsync(500);
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['Writer']);
        await vi.advanceTimersByTimeAsync(500);
        expect(handle.snapshot().projects[0].items.map(item => item.name)).toEqual(['Moved']);
    });

    it('looks for the projects again after a search, for a reason that came during it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const roots = ['file:///ws/a/p1'];
        let searches = 0;
        const provider = fakeProvider({
            'file:///ws/a/p1/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }],
            'file:///ws/a/p2/two.def': [{ id: 'r', kind: 'agent', name: 'Reader' }]
        }, {
            findProjects: () => {
                searches++;
                // What the disk held when the search began.
                const found = roots.map(root => ({ id: root, label: root.slice(root.lastIndexOf('/') + 1), root }));
                return new Promise(resolve => setTimeout(() => resolve(found), 1000));
            }
        });
        const { handle } = register(provider);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(300);
        roots.push('file:///ws/a/p2');
        watcher('a', '**/*.def').create.fire(vscode.Uri.file('/ws/a/p2/two.def'));
        await vi.advanceTimersByTimeAsync(700);
        expect(handle.snapshot().projects.map(entry => entry.project.label)).toEqual(['p1']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(searches).toBe(2);
        expect(handle.snapshot().projects.map(entry => [entry.project.label, entry.items.length])).toEqual([['p1', 1], ['p2', 1]]);
    });

    it('takes a deleted folder in the host\'s spelling, whatever spelling the event gives', async () => {
        const { CatalogIndexer } = await import('../src/extension/catalog/catalog-model');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider({ 'file:///ws/a/my%20dir/one.def': [{ id: 'w', kind: 'agent', name: 'Writer' }] });
        const indexer = new CatalogIndexer(provider, {
            folders: () => [{ uri: 'file:///ws/a', name: 'a' }],
            trusted: () => true,
            canonical: uri => vscode.Uri.parse(uri).toString(),
            changed: () => undefined
        }, 10);
        await indexer.refresh();
        indexer.pathDeleted('file:///ws/a/my dir/');
        await vi.advanceTimersByTimeAsync(10);
        await indexer.idle();
        expect(provider.calls.at(-1)!.request.files).toEqual(['file:///ws/a/my%20dir/one.def']);
        indexer.dispose();
    });
});

describe('what the confirmation found', () => {
    const three = (): Files => ({
        'file:///ws/a/x.def': [{ id: 'x', kind: 'agent', name: 'X' }],
        'file:///ws/a/y.def': [{ id: 'y', kind: 'agent', name: 'Y' }],
        'file:///ws/a/z.def': [{ id: 'z', kind: 'agent', name: 'Z' }]
    });
    /** What each index asked for: 'whole', or the files. */
    const asking = (provider: FakeProvider, fails: (request: DefinitionIndexRequest) => unknown) => {
        const asked: Array<string | string[]> = [];
        const plain = provider.index;
        provider.index = (project, request, signal) => {
            asked.push(request.files ? [...request.files] : 'whole');
            const failure = fails(request);
            if (failure !== undefined) {
                return failure as any;
            }
            return plain(project, request, signal);
        };
        return asked;
    };

    it('indexes the whole project, for a change of one file, after its whole index failed, and keeps the failure until one succeeds (the confirmation\'s W1)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(three());
        let failWhole = true;
        const asked = asking(provider, request => {
            if (!request.files && failWhole) {
                throw new Error('cannot read the project');
            }
            return undefined;
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: cannot read the project)']);

        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked).toEqual(['whole', 'whole']);
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: cannot read the project)']);

        failWhole = false;
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked.at(-1)).toBe('whole');
        expect(await rows()).toEqual(['Agents (3)', '  X', '  Y', '  Z']);

        // Once the whole project was read, a change is the file again.
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/y.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked.at(-1)).toEqual(['file:///ws/a/y.def']);
    });

    it('keeps the row of a whole index past its deadline when a change of one file waited for it, and asks for the whole project again', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(three(), { timeoutMs: 5000 });
        const asked = asking(provider, request => (request.files ? undefined : new Promise(() => undefined)));
        const { handle } = register(provider);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(1000);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(4000);
        expect(asked).toEqual(['whole', 'whole']);
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: the index took longer than 5 s)']);
        expect(contextKey('state')).toBe('ready');
        await vi.advanceTimersByTimeAsync(5000);
        expect(asked).toEqual(['whole', 'whole']);
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: the index took longer than 5 s)']);
    });

    it('keeps one whole index in flight, and its failure shown, for a provider that always fails whole under a save every 600 ms', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(three());
        const signals: AbortSignal[] = [];
        let inFlight = 0;
        let most = 0;
        const asked = asking(provider, request => {
            if (request.files) {
                return undefined;
            }
            inFlight++;
            most = Math.max(most, inFlight);
            return new Promise((_resolve, reject) => setTimeout(() => {
                inFlight--;
                reject(new Error('cannot read the project'));
            }, 1000));
        });
        const plain = provider.index;
        provider.index = (project, request, signal) => {
            signals.push(signal);
            return plain(project, request, signal);
        };
        const { handle } = register(provider);
        void handle.refresh();
        for (let save = 0; save < 17; save++) {
            await vi.advanceTimersByTimeAsync(600);
            watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
            if (save > 2) {
                expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: cannot read the project)']);
            }
        }
        await vi.advanceTimersByTimeAsync(3000);
        expect(most).toBe(1);
        expect(asked.every(request => request === 'whole')).toBe(true);
        expect(asked.length).toBeLessThanOrEqual(12);
        expect(signals.some(signal => signal.aborted)).toBe(false);
        expect(await rows()).toEqual(['Problems (1)', '  a (a could not be indexed: cannot read the project)']);
    });

    it('keeps what an index of some files does after a whole index succeeded: its failure shown, then cleared by the next', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(three());
        let failFiles = true;
        const asked = asking(provider, request => {
            if (request.files && failFiles) {
                throw new Error('cannot read x.def');
            }
            return undefined;
        });
        const { handle } = register(provider);
        await handle.refresh();
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(await rows()).toEqual(['Agents (3)', '  X', '  Y', '  Z', 'Problems (1)', '  a (a could not be indexed: cannot read x.def)']);
        failFiles = false;
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(250);
        expect(asked).toEqual(['whole', ['file:///ws/a/x.def'], ['file:///ws/a/x.def']]);
        expect(await rows()).toEqual(['Agents (3)', '  X', '  Y', '  Z']);
    });

    it('waits for ever with a deadline of Infinity, and takes a deadline past what a timer holds as the longest one', async () => {
        for (const timeoutMs of [Infinity, 2 ** 31, 2 ** 40]) {
            const provider = fakeProvider(three(), {
                timeoutMs,
                index: () => new Promise<DefinitionIndex>(resolve => setTimeout(() => resolve({ items: [{ id: 'x', kind: 'agent', name: 'X' }], faults: [] }), 50))
            });
            const { handle } = register(provider);
            await handle.refresh();
            const project = handle.snapshot().projects[0];
            expect([timeoutMs, project.items.length, project.failure]).toEqual([timeoutMs, 1, undefined]);
            handle.dispose();
        }
    });

    it('waits for an answer that takes longer than the default deadline when the deadline is Infinity, and sets no timer for it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let answer!: (index: DefinitionIndex) => void;
        const { handle } = register(fakeProvider({}, {
            timeoutMs: Infinity,
            index: () => new Promise<DefinitionIndex>(resolve => (answer = resolve))
        }));
        let settled = false;
        void handle.refresh().then(() => (settled = true));
        // Past the tree's own redraw, no timer is left: none waits for the index.
        await vi.advanceTimersByTimeAsync(200);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(settled).toBe(false);
        answer({ items: [{ id: 'x', kind: 'agent', name: 'X' }], faults: [] });
        await vi.advanceTimersByTimeAsync(200);
        expect(settled).toBe(true);
        expect(await rows()).toEqual(['Agents (1)', '  X']);
    });

    it('says a deadline under a second in milliseconds, and takes the default for a value that is not a positive number', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const never = { index: () => new Promise<DefinitionIndex>(() => undefined) };
        const { handle } = register(fakeProvider({}, { ...never, timeoutMs: 400 }));
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(400);
        expect(handle.snapshot().projects[0].failure).toBe('the index took longer than 400 ms');
        handle.dispose();
        state.views.clear();
        for (const timeoutMs of [0, -5, NaN, -Infinity, '5000' as unknown as number]) {
            const other = register(fakeProvider({}, { ...never, timeoutMs })).handle;
            void other.refresh();
            await vi.advanceTimersByTimeAsync(59_999);
            expect([timeoutMs, other.snapshot().projects[0].failure]).toEqual([timeoutMs, undefined]);
            await vi.advanceTimersByTimeAsync(1);
            expect([timeoutMs, other.snapshot().projects[0].failure]).toEqual([timeoutMs, 'the index took longer than 60 s']);
            other.dispose();
            state.views.clear();
        }
    });

    it('looks a deleted path up among the files it holds, and looks through them only for a folder that holds some', async () => {
        const { CatalogIndexer } = await import('../src/extension/catalog/catalog-model');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const files: Files = {};
        for (let at = 0; at < 2000; at++) {
            files[`file:///ws/a/d${at % 50}/f${at}.def`] = [{ id: `f${at}`, kind: 'agent', name: `F${at}` }];
        }
        const provider = fakeProvider(files);
        const indexer = new CatalogIndexer(provider, {
            folders: () => [{ uri: 'file:///ws/a', name: 'a' }],
            trusted: () => true,
            canonical: uri => uri,
            changed: () => undefined
        }, 10);
        await indexer.refresh();
        const original = String.prototype.startsWith;
        let comparisons = 0;
        String.prototype.startsWith = function (this: string, ...args: [string, number?]) {
            comparisons++;
            return original.apply(this, args);
        };
        try {
            // A checkout that deletes files the catalog does not hold, one event each.
            for (let at = 0; at < 2000; at++) {
                indexer.pathDeleted(`file:///ws/a/d${at % 50}/doc${at}.txt`);
            }
        } finally {
            String.prototype.startsWith = original;
        }
        expect(comparisons).toBeLessThan(2000 * 10);
        await vi.advanceTimersByTimeAsync(10);
        await indexer.idle();
        expect(provider.calls).toHaveLength(1);

        // A folder that holds files of the project is still looked through.
        indexer.pathDeleted('file:///ws/a/d7');
        indexer.pathDeleted('file:///ws/a/d1');
        await vi.advanceTimersByTimeAsync(10);
        await indexer.idle();
        expect(provider.calls.at(-1)!.request.files).toHaveLength(80);
        expect(provider.calls.at(-1)!.request.files!.every(uri => /\/d(7|1)\//.test(uri))).toBe(true);
        indexer.dispose();
    });

    it('draws a project found again under another label under the new one (the confirmation\'s B4)', async () => {
        api.workspace.workspaceFolders = [folder('/ws/a'), folder('/ws/b', 1)];
        let label = 'Alpha';
        const provider = fakeProvider({
            'file:///ws/a/x.def': [{ id: 'x', kind: 'agent', name: 'X' }],
            'file:///ws/b/y.def': [{ id: 'y', kind: 'agent', name: 'Y' }]
        }, {
            findProjects: folders => folders.map(folder => ({ id: folder.uri, label: folder.name === 'a' ? label : 'Beta', root: folder.uri }))
        });
        const { handle } = register(provider);
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (2)', '  X (Alpha)', '  Y (Beta)']);
        label = 'Renamed';
        await handle.refresh();
        expect(await rows()).toEqual(['Agents (2)', '  X (Renamed)', '  Y (Beta)']);
        await vscode.commands.executeCommand(`${VIEW}.groupBy`);
        expect(await rows()).toEqual(['Beta', '  Agents (1)', '    Y', 'Renamed', '  Agents (1)', '    X']);
        const tree = state.views.get(VIEW).options.treeDataProvider;
        const renamed = (await tree.getChildren(undefined))[1];
        const fired: unknown[] = [];
        tree.onDidChangeTreeData((event: unknown) => fired.push(event));
        // The project's own row changed, in the same place: it is drawn again, with its rows.
        label = 'Zeta';
        await handle.refresh();
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(fired).toHaveLength(1);
        expect(fired[0] as unknown[]).toContain(renamed);
        expect(tree.getTreeItem(renamed).label).toBe('Zeta');
        // Moved by its new label: the whole tree.
        label = 'Again';
        await handle.refresh();
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(fired).toHaveLength(2);
        expect(fired[1]).toBeUndefined();
        expect(await rows()).toEqual(['Again', '  Agents (1)', '    X', 'Beta', '  Agents (1)', '    Y']);
    });

    it('offers no tuning number from its public entry', async () => {
        const entry = await import('../src/catalog');
        expect(Object.keys(entry).sort()).toEqual(['DEFINITION_CATALOG_CONTRACT', 'registerDefinitionCatalog']);
    });

    it('never runs two indexes of a project at once when a refresh of the project takes the running one over', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const provider = fakeProvider(three());
        const open: Array<{ signal: AbortSignal; done: boolean }> = [];
        let most = 0;
        const plain = provider.index;
        provider.index = (project, request, signal) => {
            const call = { signal, done: false };
            open.push(call);
            most = Math.max(most, open.filter(other => !other.done && !other.signal.aborted).length);
            return new Promise<DefinitionIndex>(resolve => setTimeout(() => {
                call.done = true;
                resolve(plain(project, request, signal));
            }, 1000));
        };
        const { handle } = register(provider);
        void handle.refresh();
        await vi.advanceTimersByTimeAsync(300);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(300);
        void handle.refresh('file:///ws/a');
        await vi.advanceTimersByTimeAsync(100);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/y.def'));
        await vi.advanceTimersByTimeAsync(300);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/z.def'));
        await vi.advanceTimersByTimeAsync(3000);
        expect(most).toBe(1);
        expect(await rows()).toEqual(['Agents (3)', '  X', '  Y', '  Z']);
    });

    it('tells a listener when only what an index says of stopping short changed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let incomplete: string | undefined = 'Stopped at 1,000 files.';
        const provider = fakeProvider(three());
        const plain = provider.index;
        provider.index = (project, request, signal) => ({ ...(plain(project, request, signal) as DefinitionIndex), ...(incomplete ? { incomplete } : {}) });
        const { handle } = register(provider);
        await handle.refresh();
        await vi.advanceTimersByTimeAsync(200);
        const heard: Array<string | undefined> = [];
        handle.onDidChange(snapshot => heard.push(snapshot.projects[0].incomplete));
        incomplete = undefined;
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/x.def'));
        await vi.advanceTimersByTimeAsync(500);
        expect(heard).toEqual([undefined]);
    });

    it('does not look at a created path that lies in an ignored folder', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const stat = api.workspace.fs.stat;
        const looked: string[] = [];
        api.workspace.fs.stat = async (uri: any) => {
            looked.push(uri.path);
            return stat(uri);
        };
        try {
            const provider = fakeProvider(three(), { watch: { globs: ['**/*.def'], ignoreFolders: ['out'] } });
            const { handle } = register(provider);
            await handle.refresh();
            watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/node_modules/pkg'));
            watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/out/gen'));
            watcher('a', '**/*').create.fire(vscode.Uri.file('/ws/a/kept'));
            await vi.advanceTimersByTimeAsync(500);
            expect(looked).toEqual(['/ws/a/kept']);
        } finally {
            api.workspace.fs.stat = stat;
        }
    });
});

describe('the icons of the rows', () => {
    const files = (name: string) => ({ light: `file:///ext/icons/${name}-light.svg`, dark: `file:///ext/icons/${name}-dark.svg` });
    const iconOfRow = (item: any) => item.iconPath instanceof vscode.ThemeIcon
        ? `codicon ${item.iconPath.id}${item.iconPath.color ? '' : ' (tinted)'}`
        : `files ${vscode.Uri.from(item.iconPath.light).path} ${vscode.Uri.from(item.iconPath.dark).path}`;
    const kinds = [
        { id: 'agent', label: 'Agents', icon: files('agent') },
        { id: 'task', label: 'Tasks', codicon: 'symbol-class' },
        { id: 'tool', label: 'Tools', icon: files('tool'), codicon: 'tools' },
        { id: 'flow', label: 'Flows' }
    ];
    const provider = () => fakeProvider({
        'file:///ws/a/one.def': [
            { id: 'w', kind: 'agent', name: 'Writer' },
            { id: 't', kind: 'task', name: 'merge' },
            { id: 'f', kind: 'tool', name: 'fetch' },
            { id: 's', kind: 'tool', name: 'script', icon: files('script') },
            { id: 'c', kind: 'tool', name: 'shell', codicon: 'terminal' },
            { id: 'p', kind: 'flow', name: 'Pipeline' }
        ]
    }, { kinds });

    afterEach(() => {
        api.window.activeColorTheme = { kind: 2 };
    });

    it('draws a kind\'s files, its codicon, its files over its codicon, or a neutral symbol, on the group and on its rows; an item\'s own icon on its row only', async () => {
        const { handle } = register(provider());
        await handle.refresh();
        const items = await treeItems();
        expect(items.map(item => `${item.label}: ${iconOfRow(item)}`)).toEqual([
            'Agents: files /ext/icons/agent-light.svg /ext/icons/agent-dark.svg',
            'Writer: files /ext/icons/agent-light.svg /ext/icons/agent-dark.svg',
            'Tasks: codicon symbol-class',
            'merge: codicon symbol-class',
            'Tools: files /ext/icons/tool-light.svg /ext/icons/tool-dark.svg',
            'fetch: files /ext/icons/tool-light.svg /ext/icons/tool-dark.svg',
            'script: files /ext/icons/script-light.svg /ext/icons/script-dark.svg',
            'shell: codicon terminal',
            'Flows: codicon symbol-misc',
            'Pipeline: codicon symbol-misc'
        ]);
    });

    it('shows a kind\'s codicon instead of its files in a high-contrast theme, and draws the rows again when the theme changes', async () => {
        const { handle, view } = register(provider());
        await handle.refresh();
        const redraws = countRedraws(view);
        api.window.activeColorTheme = { kind: 3 };
        state.themeChanged.fire({ kind: 3 });
        expect(redraws.count).toBe(1);
        const items = await treeItems();
        expect(items.filter(item => ['Agents', 'Tools', 'fetch', 'script'].includes(item.label)).map(item => `${item.label}: ${iconOfRow(item)}`)).toEqual([
            // Files alone: the dark one in a dark high-contrast theme, as VS Code chooses.
            'Agents: files /ext/icons/agent-light.svg /ext/icons/agent-dark.svg',
            'Tools: codicon tools',
            'fetch: codicon tools',
            'script: files /ext/icons/script-light.svg /ext/icons/script-dark.svg'
        ]);
        api.window.activeColorTheme = { kind: 4 };
        expect(iconOfRow((await treeItems()).find(item => item.label === 'Tools'))).toBe('codicon tools');
    });

    it('draws every codicon of a kind or an item in the plain colour of icons, not the tint VS Code gives a symbol', async () => {
        const { handle } = register(provider());
        await handle.refresh();
        const codicons = (await treeItems()).filter(item => item.iconPath instanceof vscode.ThemeIcon);
        expect(codicons.map(item => `${item.label}: ${item.iconPath.id} ${item.iconPath.color?.id}`)).toEqual([
            'Tasks: symbol-class icon.foreground',
            'merge: symbol-class icon.foreground',
            'shell: terminal icon.foreground',
            'Flows: symbol-misc icon.foreground',
            'Pipeline: symbol-misc icon.foreground'
        ]);
        api.window.activeColorTheme = { kind: 4 };
        expect(iconOf({ icon: files('tool'), codicon: 'tools' }, true)).toMatchObject({ id: 'tools', color: { id: 'icon.foreground' } });
    });

    it('takes no icon from files that are not two strings', async () => {
        const broken = provider();
        broken.kinds = [{ id: 'agent', label: 'Agents', icon: { light: 'file:///x.svg' } as any, codicon: 'hubot' }, ...kinds.slice(1)];
        const { handle } = register(broken);
        await handle.refresh();
        expect(iconOfRow((await treeItems())[0])).toBe('codicon hubot');
    });

    it('draws an icon\'s files only when both are under the extension\'s own folder, and the codicon otherwise', () => {
        const folder = vscode.Uri.file('/ext');
        const drawn = (light: string, dark: string, extensionUri: vscode.Uri | undefined = folder) => {
            const icon = iconOf({ icon: { light, dark }, codicon: 'hubot' }, false, extensionUri);
            return icon instanceof vscode.ThemeIcon ? `codicon ${icon.id}` : `files ${icon!.light.toString()} ${icon!.dark.toString()}`;
        };
        const inside = 'file:///ext/media/agent.svg';
        const refused: Array<[string, string]> = [
            ['an https URL', 'https://example.com/agent.svg'],
            ['a data URI', 'data:image/svg+xml;base64,PHN2Zy8+'],
            ['a file outside the folder', 'file:///home/someone/agent.svg'],
            ['a folder whose name begins as the extension\'s', 'file:///extension/agent.svg'],
            ['the folder itself', 'file:///ext'],
            ['a path that leaves the folder by ..', 'file:///ext/media/../../etc/agent.svg'],
            ['a path that leaves it by an encoded ..', 'file:///ext/media/%2e%2e/%2E%2E/etc/agent.svg'],
            ['a path with a backslash, a separator on Windows', 'file:///ext/media/..%5C..%5Cagent.svg'],
            // Decoded once, these still read `%2e%2e`, which the window would decode again into `..`.
            ['a path that leaves it by a .. encoded twice', 'file:///ext/media/%252e%252e/%252e%252e/etc/agent.svg'],
            ['a path that leaves it by a .. half encoded twice', 'file:///ext/media/.%252e/.%252E/etc/agent.svg'],
            ['a file under the folder with a percent sign in its name', 'file:///ext/media/100%25.svg'],
            ['the same path on another host', 'file://elsewhere/ext/media/agent.svg'],
            ['a Windows file path', 'C:\\ext\\media\\agent.svg'],
            ['a relative path', 'media/agent.svg']
        ];
        for (const [what, uri] of refused) {
            expect(`${what}: ${drawn(uri, uri)}`).toBe(`${what}: codicon hubot`);
            // One file inside and one outside, either way round: no files.
            expect(`${what}, dark: ${drawn(inside, uri)}`).toBe(`${what}, dark: codicon hubot`);
            expect(`${what}, light: ${drawn(uri, inside)}`).toBe(`${what}, light: codicon hubot`);
        }
        // Both inside: the files, drawn as the folder's own URI with the resolved path, and nothing else of the string.
        expect(drawn(inside, 'file:///ext/media/./x/../agent-dark.svg?v=1#top'))
            .toBe('files file:///ext/media/agent.svg file:///ext/media/agent-dark.svg');
        // No folder known: no files. Refused files and no codicon: nothing, so the row takes its kind's.
        expect(iconOf({ icon: { light: inside, dark: inside }, codicon: 'hubot' }, false, undefined)).toMatchObject({ id: 'hubot' });
        expect(iconOf({ icon: { light: 'https://example.com/a.svg', dark: inside } }, false, folder)).toBeUndefined();

        // A folder whose own name holds a percent sign is the product's still: only the part below it is held to the rule.
        const percent = vscode.Uri.parse('file:///my%20ext%25s');
        expect(drawn('file:///my%20ext%25s/media/agent.svg', 'file:///my%20ext%25s/media/agent.svg', percent)).toMatch(/^files /);
        expect(drawn('file:///my%20ext%25s/media/%252e%252e/agent.svg', 'file:///my%20ext%25s/media/agent.svg', percent)).toBe('codicon hubot');

        // A Windows folder: its drive letter in either case, as `Uri.toString()` writes it in lower case; another drive is elsewhere.
        const windows = vscode.Uri.parse('file:///C:/Users/someone/.vscode/extensions/product');
        expect(drawn('file:///c%3A/Users/someone/.vscode/extensions/product/media/agent.svg', 'file:///C:/Users/someone/.vscode/extensions/product/media/agent.svg', windows))
            .toBe('files file:///c%3A/Users/someone/.vscode/extensions/product/media/agent.svg file:///c%3A/Users/someone/.vscode/extensions/product/media/agent.svg');
        expect(drawn('file:///d%3A/Users/someone/.vscode/extensions/product/media/agent.svg', 'file:///c%3A/Users/someone/.vscode/extensions/product/media/agent.svg', windows))
            .toBe('codicon hubot');

        // A remote window and VS Code for the Web: the rule is the folder's, whatever its scheme.
        const remote = vscode.Uri.parse('vscode-remote://ssh-remote+box/home/someone/.vscode-server/extensions/product');
        const under = 'vscode-remote://ssh-remote+box/home/someone/.vscode-server/extensions/product/media/agent.svg';
        expect(drawn(under, under, remote)).toBe(`files ${vscode.Uri.parse(under).toString()} ${vscode.Uri.parse(under).toString()}`);
        expect(drawn(under.replace('+box', '+other'), under, remote)).toBe('codicon hubot');
        expect(drawn('file:///home/someone/.vscode-server/extensions/product/media/agent.svg', under, remote)).toBe('codicon hubot');
        const web = vscode.Uri.parse('https://cdn.example/extensions/product');
        expect(drawn('https://cdn.example/extensions/product/media/agent.svg', 'https://cdn.example/extensions/product/media/agent.svg', web))
            .toBe('files https://cdn.example/extensions/product/media/agent.svg https://cdn.example/extensions/product/media/agent.svg');
        expect(drawn('https://elsewhere.example/extensions/product/media/agent.svg', 'https://cdn.example/extensions/product/media/agent.svg', web))
            .toBe('codicon hubot');
    });

    it('draws no file a definition names from outside the extension\'s folder, and no file at all without the folder', async () => {
        const outside = { light: 'https://example.com/tracker.svg', dark: 'https://example.com/tracker.svg' };
        const read = fakeProvider({
            'file:///ws/a/one.def': [
                { id: 'f', kind: 'tool', name: 'fetch', icon: outside },
                { id: 'c', kind: 'tool', name: 'shell', icon: outside, codicon: 'terminal' },
                { id: 's', kind: 'tool', name: 'script', icon: files('script') }
            ]
        }, { kinds });
        const { handle } = register(read);
        await handle.refresh();
        expect((await treeItems()).map(item => `${item.label}: ${iconOfRow(item)}`)).toEqual([
            'Tools: files /ext/icons/tool-light.svg /ext/icons/tool-dark.svg',
            'fetch: files /ext/icons/tool-light.svg /ext/icons/tool-dark.svg',
            'script: files /ext/icons/script-light.svg /ext/icons/script-dark.svg',
            'shell: codicon terminal'
        ]);
        handle.dispose();

        const { extensionUri: _folder, ...withoutFolder } = context();
        const bare = register(provider(), {}, withoutFolder as ReturnType<typeof context>);
        await bare.handle.refresh();
        expect((await treeItems()).filter(item => !(item.iconPath instanceof vscode.ThemeIcon)).map(item => item.label)).toEqual([]);
    });

    it('takes the extension\'s folder from its extension when the context has no extensionUri of its own', async () => {
        const { extensionUri, ...rest } = context();
        const { handle } = register(provider(), {}, { ...rest, extension: { extensionUri } } as unknown as ReturnType<typeof context>);
        await handle.refresh();
        expect(iconOfRow((await treeItems())[0])).toBe('files /ext/icons/agent-light.svg /ext/icons/agent-dark.svg');
    });

    it('stops listening to the theme when the catalog is disposed, by its handle or by the product\'s subscriptions', () => {
        expect(state.themeChanged.size()).toBe(0);
        const first = register(provider());
        expect(state.themeChanged.size()).toBe(1);
        first.handle.dispose();
        expect(state.themeChanged.size()).toBe(0);
        const second = register(provider());
        expect(state.themeChanged.size()).toBe(1);
        for (const subscription of second.ctx.subscriptions.splice(0)) {
            subscription.dispose();
        }
        expect(state.themeChanged.size()).toBe(0);
    });

    it('draws a row again when its definition\'s own icon changes between two indexes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const read = provider();
        const { handle, view } = register(read);
        await handle.refresh();
        const tree = view.options.treeDataProvider;
        const tools = (await tree.getChildren(undefined)).find((node: any) => node.kind?.id === 'tool');
        const fired: unknown[] = [];
        tree.onDidChangeTreeData((event: unknown) => fired.push(event));
        const script = () => tree.getChildren(tools).find((node: any) => node.item.name === 'script');

        read.files['file:///ws/a/one.def'] = (read.files['file:///ws/a/one.def'] as any[])
            .map(item => item.id === 's' ? { ...item, icon: files('script-v2') } : item);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(400);
        expect(fired).toEqual([[tools]]);
        expect(iconOfRow(tree.getTreeItem(script()))).toBe('files /ext/icons/script-v2-light.svg /ext/icons/script-v2-dark.svg');

        // From its own icon to its kind's.
        read.files['file:///ws/a/one.def'] = (read.files['file:///ws/a/one.def'] as any[])
            .map(item => item.id === 's' ? { id: 's', kind: 'tool', name: 'script' } : item);
        watcher('a', '**/*.def').change.fire(vscode.Uri.file('/ws/a/one.def'));
        await vi.advanceTimersByTimeAsync(400);
        expect(fired).toEqual([[tools], [tools]]);
        expect(iconOfRow(tree.getTreeItem(script()))).toBe('files /ext/icons/tool-light.svg /ext/icons/tool-dark.svg');
    });

    describe('in the folders a product names (iconFolders)', () => {
        const own = vscode.Uri.file('/ext');
        const other = vscode.Uri.file('/exts/contributor-1.0.0');
        const inOther = 'file:///exts/contributor-1.0.0/resources/wave.svg';
        const drawn = (light: string, dark: string, folders: unknown) => {
            const icon = iconOf({ icon: { light, dark }, codicon: 'hubot' }, false, folders as vscode.Uri[]);
            return icon instanceof vscode.ThemeIcon ? `codicon ${icon.id}` : `files ${icon!.light.toString()} ${icon!.dark.toString()}`;
        };

        it('draws a file under a folder named, by the rule of the extension\'s own, and the own folder still works beside it', () => {
            const folders = [own, other];
            expect(drawn(inOther, inOther, folders)).toBe(`files ${inOther} ${inOther}`);
            // One file under each folder vouched for.
            expect(drawn('file:///ext/media/agent.svg', inOther, folders)).toBe(`files file:///ext/media/agent.svg ${inOther}`);
            expect(drawn('file:///ext/media/agent.svg', 'file:///ext/media/agent-dark.svg', folders))
                .toBe('files file:///ext/media/agent.svg file:///ext/media/agent-dark.svg');
            const refused: Array<[string, string]> = [
                ['a file of another extension\'s folder', 'file:///exts/another-2.0.0/resources/wave.svg'],
                ['a folder whose name begins as the named one\'s', 'file:///exts/contributor-1.0.0-evil/wave.svg'],
                ['the named folder itself', 'file:///exts/contributor-1.0.0'],
                ['the folder that holds it', 'file:///exts/wave.svg'],
                ['a path that leaves it by ..', 'file:///exts/contributor-1.0.0/resources/../../another-2.0.0/wave.svg'],
                ['a path that leaves it by an encoded ..', 'file:///exts/contributor-1.0.0/%2e%2e/another-2.0.0/wave.svg'],
                ['a path that leaves it by a .. encoded twice', 'file:///exts/contributor-1.0.0/%252e%252e/another-2.0.0/wave.svg'],
                ['the same path on another host', 'file://elsewhere/exts/contributor-1.0.0/resources/wave.svg'],
                ['an https URL', 'https://example.com/exts/contributor-1.0.0/resources/wave.svg']
            ];
            for (const [what, uri] of refused) {
                expect(`${what}: ${drawn(uri, uri, folders)}`).toBe(`${what}: codicon hubot`);
                expect(`${what}, beside one inside: ${drawn(inOther, uri, folders)}`).toBe(`${what}, beside one inside: codicon hubot`);
            }
        });

        it('holds nothing in an empty list, and nothing in an entry that is not a Uri', () => {
            expect(drawn(inOther, inOther, [])).toBe('codicon hubot');
            expect(drawn(inOther, inOther, [own])).toBe('codicon hubot');
            expect(drawn(inOther, inOther, ['file:///exts/contributor-1.0.0', { scheme: 'file', path: '/exts/contributor-1.0.0' }, undefined]))
                .toBe('codicon hubot');
        });

        it('draws a kind\'s files under a folder the registration names, from a list fixed at registration, and none without it', async () => {
            const wave = { light: 'file:///exts/contributor-1.0.0/resources/wave-light.svg', dark: 'file:///exts/contributor-1.0.0/resources/wave-dark.svg' };
            const late = { light: 'file:///exts/late-1.0.0/l.svg', dark: 'file:///exts/late-1.0.0/d.svg' };
            // The product's own folder stays one of them when the registration names others.
            const mine = { light: 'file:///ext/media/own-light.svg', dark: 'file:///ext/media/own-dark.svg' };
            const contributed = () => fakeProvider({
                'file:///ws/a/one.def': [{ id: 'w', kind: 'wave', name: 'Adder' }, { id: 'l', kind: 'late', name: 'Later' }, { id: 'o', kind: 'own', name: 'Mine' }]
            }, {
                kinds: [{ id: 'wave', label: 'Waves', icon: wave, codicon: 'pulse' }, { id: 'late', label: 'Late', icon: late }, { id: 'own', label: 'Own', icon: mine }]
            });
            const named: vscode.Uri[] = [other];
            const { handle } = register(contributed(), { iconFolders: named } as any);
            // A folder added to the product's array after registration is not one the catalog takes.
            named.push(vscode.Uri.file('/exts/late-1.0.0'));
            await handle.refresh();
            expect((await treeItems()).map(item => `${item.label}: ${iconOfRow(item)}`)).toEqual([
                'Waves: files /exts/contributor-1.0.0/resources/wave-light.svg /exts/contributor-1.0.0/resources/wave-dark.svg',
                'Adder: files /exts/contributor-1.0.0/resources/wave-light.svg /exts/contributor-1.0.0/resources/wave-dark.svg',
                'Late: codicon symbol-misc',
                'Later: codicon symbol-misc',
                'Own: files /ext/media/own-light.svg /ext/media/own-dark.svg',
                'Mine: files /ext/media/own-light.svg /ext/media/own-dark.svg'
            ]);
            handle.dispose();

            const without = register(contributed());
            await without.handle.refresh();
            expect(iconOfRow((await treeItems())[0])).toBe('codicon pulse');
        });
    });
});

describe('Add to Diagram on the rows', () => {
    const placed = { elementTypeId: 'node:task', args: { type: 'merge' } };
    const provider = () => fakeProvider({
        'file:///ws/a/one.def': [
            { id: 't', kind: 'task', name: 'merge', place: placed },
            { id: 'f', kind: 'tool', name: 'fetch' }
        ]
    });
    const placement = { viewType: 'product.diagram', command: 'product.placeDefinition' };
    const rowsOf = async (view: any, parent?: unknown) => view.options.treeDataProvider.getChildren(parent);

    afterEach(() => {
        state.told.length = 0;
        api.window.tabGroups.activeTabGroup.activeTab = undefined;
    });

    it('marks a row whose definition has a placement, only where the product named its diagram; the others are as before', async () => {
        const { handle } = register(provider(), { placement } as any);
        await handle.refresh();
        expect((await treeItems()).map(item => `${item.label}: ${item.contextValue}`))
            .toEqual(['Tasks: definitionKind', 'merge: definition.placeable', 'Tools: definitionKind', 'fetch: definition']);
        handle.dispose();
        const { handle: plain } = register(provider());
        await plain.refresh();
        expect((await treeItems()).map(item => item.contextValue)).toEqual(['definitionKind', 'definition', 'definitionKind', 'definition']);
    });

    it('is a command of the view, `<view>.addToDiagram`, which sends the row\'s placement to the diagram in front', async () => {
        const requests: any[] = [];
        state.commands.set('product.placeDefinition', (request: any) => {
            requests.push(request);
            return request.step === 'target'
                ? { ok: true, target: { uri: 'file:///ws/a/flow.py', documentUri: 'file:///ws/a/flow.py', view: 'main', readOnly: false } }
                : { ok: true };
        });
        const { handle, view } = register(provider(), { placement } as any);
        await handle.refresh();
        api.window.tabGroups.activeTabGroup.activeTab = { input: new (vscode as any).TabInputCustom(vscode.Uri.parse('file:///ws/a/flow.py'), 'product.diagram') };
        const merge = (await rowsOf(view, (await rowsOf(view))[0]))[0];
        await state.commands.get(`${VIEW}.addToDiagram`)!(merge);
        expect(state.told).toEqual([]);
        expect(requests.map(request => request.step)).toEqual(['target', 'place']);
        expect(requests[1]).toEqual({ step: 'place', documentUri: 'file:///ws/a/flow.py', viewColumn: 1, label: "'merge'",
            checked: { documentUri: 'file:///ws/a/flow.py', uri: 'file:///ws/a/flow.py', view: 'main' },
            placement: placed
        });
    });

    it('takes the selected row when given none (a keybinding), and says so of a row that is no definition', async () => {
        const { handle, view } = register(provider(), { placement } as any);
        await handle.refresh();
        view.selection = [(await rowsOf(view))[0]];
        await state.commands.get(`${VIEW}.addToDiagram`)!();
        view.selection = [(await rowsOf(view, (await rowsOf(view))[0]))[0]];
        await state.commands.get(`${VIEW}.addToDiagram`)!();
        expect(state.told).toEqual([
            'Add to Diagram adds a definition: choose the row of a definition in the tree.',
            "Open a diagram first: Add to Diagram puts 'merge' on the diagram in front."
        ]);
    });

    it('says to open a diagram where none of the product is in front', async () => {
        const { handle, view } = register(provider(), { placement } as any);
        await handle.refresh();
        await state.commands.get(`${VIEW}.addToDiagram`)!((await rowsOf(view, (await rowsOf(view))[0]))[0]);
        expect(state.told).toEqual(["Open a diagram first: Add to Diagram puts 'merge' on the diagram in front."]);
    });
});
