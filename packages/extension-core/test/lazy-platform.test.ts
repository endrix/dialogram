// The platform loaded on first use: stand-ins for the commands and editors of
// a product, which load the platform when used and then hand over to what it
// registered (src/extension/lazy/lazy-platform.ts).
import { describe, expect, it } from 'vitest';
import {
    createLazyPlatform,
    routeRegistrations,
    type LazyPlatformHost,
    type LazyPlatformOptions,
    type RoutableApi
} from '../src/extension/lazy/lazy-platform';

const EDITOR_OPTIONS = { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false };

/** A host that records what is registered with it, and the platform it builds. */
function harness(load: (platform: ReturnType<typeof createLazyPlatform>) => unknown, more: Partial<LazyPlatformOptions> = {}) {
    const commands = new Map<string, (...args: any[]) => unknown>();
    const editors = new Map<string, any>();
    const errors: string[] = [];
    const lines: string[] = [];
    let loads = 0;
    const host: LazyPlatformHost = {
        registerCommand: (id, handler) => {
            if (commands.has(id)) {
                throw new Error(`command '${id}' already exists`);
            }
            commands.set(id, handler);
            return { dispose: () => commands.delete(id) };
        },
        registerCustomEditorProvider: (viewType, provider, options) => {
            editors.set(viewType, { provider, options });
            return { dispose: () => editors.delete(viewType) };
        },
        showError: message => void errors.push(message),
        log: line => void lines.push(line),
        logError: line => void lines.push(line),
        now: () => 0
    };
    const platform = createLazyPlatform(host, {
        displayName: 'Product',
        load: () => {
            loads += 1;
            return load(platform);
        },
        commands: ['p.open', 'p.layout', 'p.welcome'],
        customEditors: ['p.diagram'],
        editorOptions: EDITOR_OPTIONS,
        ...more
    });
    return { platform, commands, editors, errors, lines, loads: () => loads };
}

/** A promise and its resolve, to hold a load open. */
function gate(): { promise: Promise<void>; open: () => void } {
    let open: () => void = () => undefined;
    const promise = new Promise<void>(resolve => {
        open = resolve;
    });
    return { promise, open };
}

describe('the stand-ins', () => {
    it('are registered for every command and editor given, with the options of the editors', () => {
        const { commands, editors, platform } = harness(() => undefined);
        expect([...commands.keys()]).toEqual(['p.open', 'p.layout', 'p.welcome']);
        expect(editors.get('p.diagram')?.options).toEqual(EDITOR_OPTIONS);
        // VS Code reads these off the provider when it is registered: an
        // editable custom editor, not a text editor.
        const standIn = editors.get('p.diagram')?.provider;
        expect(typeof standIn.onDidChangeCustomDocument).toBe('function');
        expect(standIn.resolveCustomTextEditor).toBeUndefined();
        expect(platform.state).toBe('waiting');
    });

    it('run a command registered at once, before any load, without loading', async () => {
        const { commands, platform, loads } = harness(() => undefined);
        platform.adoptCommand('p.welcome', (step: string) => `welcome ${step}`);
        expect(await commands.get('p.welcome')!('install')).toBe('welcome install');
        expect(loads()).toBe(0);
        expect(platform.state).toBe('waiting');
    });

    it('load the platform once for a command it registers, then run it with its arguments and this', async () => {
        const self = { name: 'handler' };
        const { commands, platform, loads, lines } = harness(p => {
            p.adoptCommand('p.open', function (this: typeof self, file: string) {
                return `${this.name} opened ${file}`;
            }, self);
            p.adoptCommand('p.layout', () => 'laid out');
        });
        const [opened, laid] = await Promise.all([commands.get('p.open')!('a.src'), commands.get('p.layout')!()]);
        expect(opened).toBe('handler opened a.src');
        expect(laid).toBe('laid out');
        expect(loads()).toBe(1);
        expect(platform.state).toBe('loaded');
        expect(lines[0]).toContain('loading the diagram platform (command p.open)');
        // Loaded, a command runs at once: no promise of the stand-in's own.
        expect(commands.get('p.layout')!()).toBe('laid out');
    });

    it('run a command registered while the platform loads once the product has activated on it, as VS Code would', async () => {
        const rest = gate();
        const ran: string[] = [];
        const { commands, platform } = harness(async p => {
            p.adoptCommand('p.open', () => ran.push('opened'));
            await rest.promise;
            ran.push('activated');
        });
        const opened = commands.get('p.open')!();
        await Promise.resolve();
        expect(platform.state).toBe('loading');
        // Registered, but the product has not finished activating: it waits.
        expect(commands.get('p.open')!()).toBeInstanceOf(Promise);
        rest.open();
        await opened;
        expect(ran).toEqual(['activated', 'opened', 'opened']);
    });

    it('run a command registered before any load at once, while the platform loads', async () => {
        const rest = gate();
        const { commands, platform } = harness(() => rest.promise);
        platform.adoptCommand('p.welcome', () => 'welcome');
        const opening = commands.get('p.open')!() as Promise<unknown>;
        expect(platform.state).toBe('loading');
        expect(commands.get('p.welcome')!()).toBe('welcome');
        rest.open();
        await expect(opening).rejects.toThrow('the command p.open is not there');
    });

    it('fail a command the platform did not register, once it has loaded, and free its id', async () => {
        const { commands, platform, lines } = harness(p => {
            p.adoptCommand('p.open', () => 'opened');
        });
        await expect(commands.get('p.layout')!()).rejects.toThrow('the command p.layout is not there, though the diagram platform loaded');
        // Its stand-in is gone: VS Code takes a registration of the id again.
        expect(commands.has('p.layout')).toBe(false);
        expect(commands.has('p.welcome')).toBe(false);
        expect(commands.has('p.open')).toBe(true);
        expect(platform.adoptCommand('p.layout', () => undefined)).toBeUndefined();
        expect(lines).toContain('[dialogram] Product: nothing registered p.layout, p.welcome as the diagram platform loaded; their stand-ins are gone');
        // Unregistered once: the dispose of the platform leaves a new registration of the id alone.
        commands.set('p.layout', () => 'another');
        platform.dispose();
        expect(commands.get('p.layout')!()).toBe('another');
    });

    it('show a failed load as one message, with no failed command for VS Code to show again, and do not load again', async () => {
        const { commands, platform, errors, lines, loads } = harness(() => {
            throw new Error('the bundle is broken');
        });
        // VS Code shows a command that fails from the palette in a dialog of its own.
        await expect(Promise.all([commands.get('p.open')!(), commands.get('p.layout')!()])).resolves.toEqual([undefined, undefined]);
        const message = 'Product: the diagrams did not start (the bundle is broken). The extension host log has the details. Reload the window to try again.';
        expect(errors).toEqual([message]);
        expect(lines.some(line => line.includes('did not load') && line.includes('the bundle is broken'))).toBe(true);
        expect(lines).toContain('[dialogram] Product: p.open did not run: the diagram platform did not load');
        expect(platform.state).toBe('failed');
        // Run again, a command does nothing either: it says why, and loads nothing.
        await expect(commands.get('p.open')!()).resolves.toBeUndefined();
        expect(errors).toEqual([message, message]);
        expect(loads()).toBe(1);
        // The product's own code hears the reason.
        await expect(platform.load('asked by the product')).rejects.toThrow('the bundle is broken');
        expect(errors).toHaveLength(2);
    });

    it('fail a command whose own handler fails, once the platform has loaded', async () => {
        const { commands, errors } = harness(p => {
            p.adoptCommand('p.open', () => {
                throw new Error('no such file');
            });
        });
        await expect(commands.get('p.open')!()).rejects.toThrow('no such file');
        expect(errors).toEqual([]);
    });

    it('show the product\'s own words for a failed load', async () => {
        const { commands, errors } = harness(() => Promise.reject(new Error('no module')), {
            failureMessage: reason => `The diagrams of Product did not start: ${reason}.`
        });
        await commands.get('p.open')!();
        expect(errors).toEqual(['The diagrams of Product did not start: no module.']);
    });

    it('refuse a second registration of one command, as VS Code does', () => {
        const { platform } = harness(() => undefined);
        platform.adoptCommand('p.open', () => 1);
        expect(() => platform.adoptCommand('p.open', () => 2)).toThrow("command 'p.open' already exists");
    });

    it('let a disposed registration go, and take a new one', async () => {
        const { platform, commands } = harness(() => undefined);
        const first = platform.adoptCommand('p.open', () => 'first')!;
        first.dispose();
        platform.adoptCommand('p.open', () => 'second');
        expect(await commands.get('p.open')!()).toBe('second');
    });

    it('take no registration of an id without a stand-in', () => {
        const { platform } = harness(() => undefined);
        expect(platform.adoptCommand('p.other', () => undefined)).toBeUndefined();
        expect(platform.adoptEditor('p.other', {})).toBeUndefined();
    });

    it('skip a command registered before them, which needs none', () => {
        const registered = new Set(['p.welcome']);
        const lines: string[] = [];
        const host: LazyPlatformHost = {
            registerCommand: id => {
                if (registered.has(id)) {
                    throw new Error(`command '${id}' already exists`);
                }
                registered.add(id);
                return { dispose: () => registered.delete(id) };
            },
            registerCustomEditorProvider: () => ({ dispose: () => undefined }),
            showError: () => undefined,
            log: line => void lines.push(line),
            logError: line => void lines.push(line),
            now: () => 0
        };
        const platform = createLazyPlatform(host, {
            displayName: 'Product',
            load: () => undefined,
            commands: ['p.open', 'p.welcome'],
            customEditors: [],
            editorOptions: EDITOR_OPTIONS
        });
        expect(lines).toEqual(["[dialogram] Product: no stand-in for the command p.welcome: command 'p.welcome' already exists"]);
        expect(platform.adoptCommand('p.welcome', () => undefined)).toBeUndefined();
        expect(platform.adoptCommand('p.open', () => undefined)).toBeDefined();
    });

    it('are unregistered when the platform is disposed', () => {
        const { platform, commands, editors } = harness(() => undefined);
        platform.dispose();
        expect(commands.size).toBe(0);
        expect(editors.size).toBe(0);
    });
});

describe('the stand-in editor', () => {
    /** A provider of custom documents, as the platform's editor provider is. */
    function provider() {
        const listeners = new Set<(event: unknown) => void>();
        const calls: string[] = [];
        return {
            calls,
            fire: (event: unknown) => listeners.forEach(listener => listener(event)),
            listeners,
            onDidChangeCustomDocument: (listener: (event: unknown) => void) => {
                listeners.add(listener);
                return { dispose: () => listeners.delete(listener) };
            },
            openCustomDocument: (uri: string) => {
                calls.push(`open ${uri}`);
                return { uri, dispose: () => undefined };
            },
            resolveCustomEditor: async (document: { uri: string }, panel: string) => {
                calls.push(`resolve ${document.uri} in ${panel}`);
            },
            saveCustomDocument: async (document: { uri: string }) => void calls.push(`save ${document.uri}`),
            saveCustomDocumentAs: async (document: { uri: string }, to: string) => void calls.push(`save ${document.uri} as ${to}`),
            revertCustomDocument: async (document: { uri: string }) => void calls.push(`revert ${document.uri}`),
            backupCustomDocument: async (document: { uri: string }) => {
                calls.push(`backup ${document.uri}`);
                return { id: 'b', delete: () => undefined };
            }
        };
    }

    it('opens an editor restored before the platform loaded: loads it, then hands over to its provider', async () => {
        const real = provider();
        const { editors, platform, loads } = harness(p => {
            p.adoptEditor('p.diagram', real, EDITOR_OPTIONS);
        });
        const standIn = editors.get('p.diagram').provider;
        const document = await standIn.openCustomDocument('file:///a.src', {}, {});
        await standIn.resolveCustomEditor(document, 'panel 1', {});
        expect(real.calls).toEqual(['open file:///a.src', 'resolve file:///a.src in panel 1']);
        expect(loads()).toBe(1);
        expect(platform.state).toBe('loaded');

        await standIn.saveCustomDocument(document, {});
        await standIn.saveCustomDocumentAs(document, 'file:///b.src', {});
        await standIn.revertCustomDocument(document, {});
        await standIn.backupCustomDocument(document, {}, {});
        expect(real.calls.slice(2)).toEqual(['save file:///a.src', 'save file:///a.src as file:///b.src', 'revert file:///a.src', 'backup file:///a.src']);
    });

    it('relays the changes of the documents to VS Code, which subscribed to the stand-in before the provider was there', async () => {
        const real = provider();
        const { editors, platform } = harness(() => undefined);
        const heard: unknown[] = [];
        editors.get('p.diagram').provider.onDidChangeCustomDocument((event: unknown) => heard.push(event));
        const adoption = platform.adoptEditor('p.diagram', real, EDITOR_OPTIONS)!;
        real.fire('edit 1');
        expect(heard).toEqual(['edit 1']);
        adoption.dispose();
        expect(real.listeners.size).toBe(0);
    });

    it('fails to open when the platform fails to load, with its reason', async () => {
        const { editors, errors } = harness(() => {
            throw new Error('no platform');
        });
        await expect(editors.get('p.diagram').provider.openCustomDocument('file:///a.src', {}, {})).rejects.toThrow('no platform');
        expect(errors).toHaveLength(1);
    });

    it('refuses a provider of another kind, and a second provider', () => {
        const { platform } = harness(() => undefined);
        expect(() => platform.adoptEditor('p.diagram', { resolveCustomTextEditor: () => undefined }, EDITOR_OPTIONS))
            .toThrow('was given another kind');
        platform.adoptEditor('p.diagram', provider(), EDITOR_OPTIONS);
        expect(() => platform.adoptEditor('p.diagram', provider(), EDITOR_OPTIONS))
            .toThrow("a custom editor provider for 'p.diagram' is already registered");
    });

    it('logs a provider registered with other options, which VS Code does not take', () => {
        const { platform, lines } = harness(() => undefined);
        platform.adoptEditor('p.diagram', provider(), { supportsMultipleEditorsPerDocument: true });
        expect(lines.some(line => line.includes('VS Code keeps those of its stand-in'))).toBe(true);
    });

    it('takes the same options written in another order without a word', () => {
        const { platform, lines } = harness(() => undefined);
        platform.adoptEditor('p.diagram', provider(), { supportsMultipleEditorsPerDocument: false, webviewOptions: { retainContextWhenHidden: true } });
        expect(lines).toEqual([]);
    });

    it('waits for the product to have activated before it hands over a document', async () => {
        const rest = gate();
        const real = provider();
        const order: string[] = [];
        const { editors } = harness(async p => {
            p.adoptEditor('p.diagram', real, EDITOR_OPTIONS);
            await rest.promise;
            order.push('activated');
        });
        const opening = editors.get('p.diagram').provider.openCustomDocument('file:///a.src', {}, {});
        await Promise.resolve();
        expect(real.calls).toEqual([]);
        rest.open();
        await opening;
        expect([...order, ...real.calls]).toEqual(['activated', 'open file:///a.src']);
    });
});

describe('routing the registrations of VS Code\'s API', () => {
    function api() {
        const registered: string[] = [];
        const value: RoutableApi = {
            commands: {
                registerCommand: (id: string) => {
                    registered.push(`command ${id}`);
                    return { dispose: () => undefined };
                }
            },
            window: {
                registerCustomEditorProvider: (viewType: string) => {
                    registered.push(`editor ${viewType}`);
                    return { dispose: () => undefined };
                }
            }
        };
        return { value, registered };
    }

    it('hands an id with a stand-in to it, and any other to VS Code; the originals register past it', () => {
        const { value, registered } = api();
        const adopted: string[] = [];
        const routing = routeRegistrations(value, {
            command: id => (id === 'p.open' ? (adopted.push(id), { dispose: () => undefined }) : undefined),
            editor: viewType => (viewType === 'p.diagram' ? (adopted.push(viewType), { dispose: () => undefined }) : undefined)
        })!;
        value.commands.registerCommand('p.open', () => undefined);
        value.commands.registerCommand('p.internal', () => undefined);
        value.window.registerCustomEditorProvider('p.diagram', {});
        value.window.registerCustomEditorProvider('p.other', {});
        routing.originals.commands.registerCommand('p.open', () => undefined);
        expect(adopted).toEqual(['p.open', 'p.diagram']);
        expect(registered).toEqual(['command p.internal', 'editor p.other', 'command p.open']);

        routing.restore.dispose();
        value.commands.registerCommand('p.open', () => undefined);
        expect(adopted).toEqual(['p.open', 'p.diagram']);
    });

    it('declines an API object that does not take the replacement', () => {
        const { value } = api();
        Object.freeze(value.commands);
        const before = value.window.registerCustomEditorProvider;
        expect(routeRegistrations(value, { command: () => undefined, editor: () => undefined })).toBeUndefined();
        // Nothing is left half replaced.
        expect(value.window.registerCustomEditorProvider).toBe(before);
    });
});
