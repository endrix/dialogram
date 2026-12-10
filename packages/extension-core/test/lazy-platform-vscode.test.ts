// The light entry on VS Code's API: the stand-ins of the manifest, the
// registrations of the loaded platform handed to them, and the marked sources
// kept from activation (src/extension/lazy/lazy-platform-vscode.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';

const vscodeApi = vi.hoisted(() => {
    const state = {
        commands: new Map<string, (...args: any[]) => unknown>(),
        editors: new Map<string, { provider: any; options: unknown }>(),
        contexts: [] as Array<{ key: string; value: unknown }>,
        errors: [] as string[]
    };
    const registerCommand = (id: string, handler: (...args: any[]) => unknown) => {
        if (state.commands.has(id)) {
            throw new Error(`command '${id}' already exists`);
        }
        state.commands.set(id, handler);
        return { dispose: () => state.commands.delete(id) };
    };
    const registerCustomEditorProvider = (viewType: string, provider: any, options: unknown) => {
        if (state.editors.has(viewType)) {
            throw new Error(`Provider for viewType:${viewType} already registered`);
        }
        state.editors.set(viewType, { provider, options });
        return { dispose: () => state.editors.delete(viewType) };
    };
    const api = {
        commands: {
            registerCommand,
            executeCommand: async (id: string, key: string, value: unknown) => {
                if (id === 'setContext') {
                    state.contexts.push({ key, value });
                }
            }
        },
        window: {
            registerCustomEditorProvider,
            showErrorMessage: async (message: string) => void state.errors.push(message)
        },
        workspace: {
            textDocuments: [] as unknown[],
            onDidOpenTextDocument: () => ({ dispose: () => undefined }),
            onDidChangeTextDocument: () => ({ dispose: () => undefined }),
            onDidCloseTextDocument: () => ({ dispose: () => undefined })
        }
    };
    return { api, state, registerCommand, registerCustomEditorProvider };
});

vi.mock('vscode', () => vscodeApi.api);

import * as vscode from 'vscode';
import { activateLazyPlatform } from '../src/extension/lazy/lazy-platform-vscode';
import { registerMarkedSources } from '../src/extension/diagram/marked-sources-vscode';

const MANIFEST = {
    contributes: {
        commands: [{ command: 'p.open' }, { command: 'p.welcome' }, { title: 'no id' }],
        customEditors: [{ viewType: 'p.diagram' }, { viewType: 'p.preview' }]
    },
    // The diagram editors: the other editor of the product is its own.
    dialogram: { diagramEditors: ['p.diagram'] }
};

function context(packageJSON: unknown = MANIFEST) {
    const subscriptions: Array<{ dispose(): unknown }> = [];
    return {
        subscriptions,
        extension: { packageJSON },
        deactivate: () => {
            for (const subscription of subscriptions.splice(0)) {
                subscription.dispose();
            }
        }
    };
}

const live: Array<ReturnType<typeof context>> = [];
function activated(packageJSON?: unknown) {
    const made = context(packageJSON);
    live.push(made);
    return made;
}

afterEach(() => {
    for (const made of live.splice(0)) {
        made.deactivate();
    }
    vscodeApi.api.commands.registerCommand = vscodeApi.registerCommand;
    vscodeApi.api.window.registerCustomEditorProvider = vscodeApi.registerCustomEditorProvider;
    vscodeApi.state.commands.clear();
    vscodeApi.state.editors.clear();
    vscodeApi.state.contexts.length = 0;
    vscodeApi.state.errors.length = 0;
});

describe('activateLazyPlatform', () => {
    it('registers a stand-in for each command of the manifest and each diagram editor it names, and those asked for besides', async () => {
        const ctx = activated();
        const platform = activateLazyPlatform(ctx as any, { displayName: 'Product', load: () => undefined, commands: ['p.internal'] });
        expect([...vscodeApi.state.commands.keys()]).toEqual(['p.open', 'p.welcome', 'p.internal']);
        expect([...vscodeApi.state.editors.keys()]).toEqual(['p.diagram']);
        expect(vscodeApi.state.editors.get('p.diagram')?.options).toEqual({
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false
        });
        // Nothing to wait for: VS Code may count the product as activated.
        await platform.activated;
        expect(platform.state).toBe('waiting');

        const other = activated();
        vscodeApi.state.commands.clear();
        activateLazyPlatform(other as any, { displayName: 'Other', load: () => undefined, customEditors: ['p.preview'] });
        expect([...vscodeApi.state.editors.keys()]).toEqual(['p.diagram', 'p.preview']);
    });

    it('hands the registrations of the platform it loads to the stand-ins, and the others to VS Code', async () => {
        const ctx = activated();
        const editor = {
            openCustomDocument: (uri: string) => ({ uri, dispose: () => undefined }),
            resolveCustomEditor: async () => undefined
        };
        const platform = activateLazyPlatform(ctx as any, {
            displayName: 'Product',
            // As the platform registers: with VS Code's API, in its own bundle.
            load: () => {
                ctx.subscriptions.push(
                    vscode.commands.registerCommand('p.open', (file: string) => `opened ${file}`),
                    vscode.commands.registerCommand('p.refresh', () => 'refreshed'),
                    vscode.window.registerCustomEditorProvider('p.diagram', editor as any, {
                        webviewOptions: { retainContextWhenHidden: true },
                        supportsMultipleEditorsPerDocument: false
                    })
                );
            }
        });
        // The walkthrough's command, registered at once by the product.
        ctx.subscriptions.push(vscode.commands.registerCommand('p.welcome', () => 'welcome'));
        expect(await vscodeApi.state.commands.get('p.welcome')!()).toBe('welcome');
        expect(platform.state).toBe('waiting');

        expect(await vscodeApi.state.commands.get('p.open')!('a.src')).toBe('opened a.src');
        expect(platform.state).toBe('loaded');
        // Not in the manifest: VS Code's own.
        expect(vscodeApi.state.commands.get('p.refresh')!()).toBe('refreshed');
        const document = await vscodeApi.state.editors.get('p.diagram')!.provider.openCustomDocument('file:///a.src', {}, {});
        expect(document.uri).toBe('file:///a.src');
    });

    it('gives VS Code its registration functions back when the product is deactivated', () => {
        const ctx = activated();
        activateLazyPlatform(ctx as any, { displayName: 'Product', load: () => undefined });
        expect(vscodeApi.api.commands.registerCommand).not.toBe(vscodeApi.registerCommand);
        ctx.deactivate();
        expect(vscodeApi.api.commands.registerCommand).toBe(vscodeApi.registerCommand);
        expect(vscodeApi.api.window.registerCustomEditorProvider).toBe(vscodeApi.registerCustomEditorProvider);
        expect(vscodeApi.state.commands.size).toBe(0);
    });

    it('loads the platform once activate has returned, with no stand-ins, where the API cannot be routed', async () => {
        // A VS Code whose API object does not take the replacement.
        Object.defineProperty(vscodeApi.api.commands, 'registerCommand', { value: vscodeApi.registerCommand, writable: false, configurable: true });
        try {
            const ctx = activated();
            let loaded = false;
            const platform = activateLazyPlatform(ctx as any, {
                displayName: 'Product',
                load: () => {
                    loaded = true;
                }
            });
            expect(loaded).toBe(false);
            expect(vscodeApi.state.commands.size).toBe(0);
            expect(vscodeApi.state.editors.size).toBe(0);
            expect(vscodeApi.api.window.registerCustomEditorProvider).toBe(vscodeApi.registerCustomEditorProvider);
            // What `activate` returns: VS Code runs no command before the platform has registered it.
            await platform.activated;
            expect(platform.state).toBe('loaded');
            expect(loaded).toBe(true);
        } finally {
            Object.defineProperty(vscodeApi.api.commands, 'registerCommand', { value: vscodeApi.registerCommand, writable: true, configurable: true });
        }
    });

    it('shows a load that fails, once', async () => {
        const ctx = activated();
        activateLazyPlatform(ctx as any, {
            displayName: 'Product',
            load: () => {
                throw new Error('broken bundle');
            }
        });
        await expect(vscodeApi.state.commands.get('p.open')!()).rejects.toThrow('broken bundle');
        expect(vscodeApi.state.errors).toEqual([
            'Product: the diagrams did not start (broken bundle). The extension host log has the details. Reload the window to try again.'
        ]);
    });

    it('keeps the marked sources from activation, and the platform it loads keeps them no second time', async () => {
        const ctx = activated();
        const markedSources = { key: 'p', sourceMarker: (text: string) => text.includes('@mine'), sourceExtensions: ['.src'] };
        activateLazyPlatform(ctx as any, { displayName: 'Product', load: () => undefined, markedSources });
        expect(vscodeApi.state.contexts).toEqual([{ key: 'p.diagramSources', value: [] }]);
        const kept = ctx.subscriptions.length;

        // The platform's own copy, with the profile of the same product.
        registerMarkedSources(ctx as any, markedSources);
        expect(ctx.subscriptions.length).toBe(kept);
        expect(vscodeApi.state.contexts).toHaveLength(1);

        // Kept for other source extensions: said, not kept twice.
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        registerMarkedSources(ctx as any, { ...markedSources, sourceExtensions: ['.src', '.srci'] });
        expect(warn).toHaveBeenCalledWith("[dialogram] p.diagramSources is kept already, for the source extensions '.src', not '.src .srci'");
        warn.mockRestore();
        expect(ctx.subscriptions.length).toBe(kept);

        // Another product (another context) keeps its own.
        const other = activated();
        registerMarkedSources(other as any, markedSources);
        expect(other.subscriptions.length).toBe(1);
    });
});
