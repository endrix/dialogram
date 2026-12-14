/**
 * The platform loaded on first use, for a product that bundles it (library
 * mode).
 *
 * A product that bundles the platform pays for it when the bundle loads: about
 * 50 MB of the extension host and most of a second. A product that activates
 * on the files of a common language activates in most windows, and paid that
 * in every one of them, with no diagram ever opened. Here the product's entry
 * stays light. At activation it registers a stand-in for each command of its
 * manifest and for each of its custom editors, and it loads the platform (a
 * second bundle of the product) the first time one of them is used.
 *
 * VS Code takes one registration per command id and per editor view type. So
 * the stand-ins stay registered, and a registration of their ids is handed to
 * them (`adoptCommand`, `adoptEditor`). Nothing is unregistered and registered
 * again, so a command run while the platform loads is never "not found", and
 * an editor restored at startup waits for the platform rather than fail.
 *
 * A stand-in runs its handler once the product has activated on the
 * platform, as VS Code runs a command once its extension has activated: a
 * handler registered during the load waits for the end of the load. One
 * registered before any load (a walkthrough's) runs at once. The product must
 * not wait, while it activates on the platform, for a command of its manifest:
 * that command would wait for the end of the load.
 *
 * A command of the manifest that nothing registered by the end of the load
 * loses its stand-in, so that the id is free again, as it was before.
 *
 * A failed load is shown as one message. The commands that waited on it end
 * without a result and do not fail: VS Code shows a failed command of the
 * palette, a button or a key in its own way, which would say the same a second
 * time. A command run after the failure shows the message again, since it does
 * nothing either. An editor that waited does fail, with the reason: VS Code
 * shows it where the diagram would be. The load is not tried again: the part
 * of the product that did start keeps its registrations, and a second start
 * would register them twice.
 *
 * The vscode surface is passed in, so the bookkeeping is tested without it.
 */
import type * as vscode from 'vscode';

/** What can be disposed. */
export interface Disposable {
    dispose(): unknown;
}

/** The options of an editor's registration, as VS Code takes them. */
export interface EditorRegistrationOptions {
    readonly webviewOptions?: vscode.WebviewPanelOptions;
    readonly supportsMultipleEditorsPerDocument?: boolean;
}

/** The vscode surface the stand-ins are registered with. */
export interface LazyPlatformHost {
    /** VS Code's own `commands.registerCommand`, not the routed one. */
    registerCommand(id: string, handler: (...args: any[]) => unknown): Disposable;
    /** VS Code's own `window.registerCustomEditorProvider`, not the routed one. */
    registerCustomEditorProvider(
        viewType: string,
        provider: vscode.CustomEditorProvider,
        options: EditorRegistrationOptions
    ): Disposable;
    /** Shows a failure to load: when it fails, and at each command run after it. */
    showError(message: string): void;
    /** A line for the extension host log. */
    log(message: string): void;
    /** An error for the extension host log. */
    logError(message: string): void;
    /** Milliseconds, for the time a load took. */
    now(): number;
}

export interface LazyPlatformOptions {
    /** The product's name, in what is logged and shown. */
    displayName: string;
    /**
     * Loads the platform and activates the product on it. Called once, on
     * first use; settles when the product has activated.
     */
    load(): unknown;
    /** The command ids that get a stand-in. */
    commands: readonly string[];
    /** The editor view types that get a stand-in. */
    customEditors: readonly string[];
    /** The options the stand-in editors are registered with: those of the editors they stand in for. */
    editorOptions: EditorRegistrationOptions;
    /** The message shown when the load fails, from its reason. */
    failureMessage?(reason: string): string;
}

/** Where the platform is: not asked for yet, loading, loaded, or failed to load. */
export type LazyPlatformState = 'waiting' | 'loading' | 'loaded' | 'failed';

export interface LazyPlatform extends Disposable {
    readonly state: LazyPlatformState;
    /**
     * Loads the platform, once, for `reason` (logged). Settles when the
     * product has activated on it, and fails with the reason when the load
     * does; a second call returns the same promise.
     */
    load(reason: string): Promise<void>;
    /**
     * A registration of a command with a stand-in, taken by the stand-in.
     * Undefined for a command without one, which VS Code registers itself.
     */
    adoptCommand(id: string, handler: (...args: any[]) => unknown, thisArg?: unknown): Disposable | undefined;
    /**
     * A registration of an editor with a stand-in, taken by the stand-in.
     * Undefined for a view type without one.
     */
    adoptEditor(viewType: string, provider: unknown, options?: EditorRegistrationOptions): Disposable | undefined;
}

/**
 * A registered handler. `early` when it was registered before any load: it
 * needs no platform, and runs at once.
 */
type Handler = { fn: (...args: any[]) => unknown; thisArg: unknown; early: boolean };

/** Whether two registrations of an editor ask VS Code for the same. */
function sameEditorOptions(a: EditorRegistrationOptions | undefined, b: EditorRegistrationOptions | undefined): boolean {
    return (a?.supportsMultipleEditorsPerDocument ?? false) === (b?.supportsMultipleEditorsPerDocument ?? false)
        && (a?.webviewOptions?.retainContextWhenHidden ?? false) === (b?.webviewOptions?.retainContextWhenHidden ?? false)
        && (a?.webviewOptions?.enableFindWidget ?? false) === (b?.webviewOptions?.enableFindWidget ?? false);
}

/** The stand-ins for the commands and editors given, registered now. */
export function createLazyPlatform(host: LazyPlatformHost, options: LazyPlatformOptions): LazyPlatform {
    let state: LazyPlatformState = 'waiting';
    let loading: Promise<void> | undefined;
    /** What the failed load shows, once it has failed. */
    let failure = '';

    const load = (reason: string): Promise<void> => {
        if (loading) {
            return loading;
        }
        state = 'loading';
        const started = host.now();
        host.log(`[dialogram] ${options.displayName}: loading the diagram platform (${reason})`);
        loading = (async () => {
            await options.load();
        })().then(
            () => {
                state = 'loaded';
                host.log(`[dialogram] ${options.displayName}: the diagram platform loaded in ${Math.round(host.now() - started)} ms`);
                dropUnregisteredCommands();
            },
            (error: unknown) => {
                state = 'failed';
                const reasonOf = error instanceof Error ? error.message : String(error);
                host.logError(`[dialogram] ${options.displayName}: the diagram platform did not load: ${error instanceof Error && error.stack ? error.stack : reasonOf}`);
                failure = options.failureMessage?.(reasonOf)
                    ?? `${options.displayName}: the diagrams did not start (${reasonOf}). The extension host log has the details. Reload the window to try again.`;
                host.showError(failure);
                throw error;
            }
        );
        return loading;
    };

    /** Whether a handler runs now: one registered before any load, or once the load has ended well. */
    const runsNow = (handler: Handler | undefined): handler is Handler =>
        handler !== undefined && (handler.early || state === 'loaded');

    const commands = new Map<string, CommandStandIn>();
    const editors = new Map<string, EditorStandIn>();
    const registrations: Disposable[] = [];

    /** The stand-ins of commands nothing registered by the end of the load: their ids are free again. */
    const dropUnregisteredCommands = (): void => {
        const dropped = [...commands.values()].filter(standIn => standIn.handler === undefined);
        for (const standIn of dropped) {
            commands.delete(standIn.id);
            // Once: a second dispose would unregister whoever registers the id next.
            const registration = standIn.registration;
            if (registration) {
                registrations.splice(registrations.indexOf(registration), 1);
                registration.dispose();
            }
        }
        if (dropped.length > 0) {
            host.log(`[dialogram] ${options.displayName}: nothing registered ${dropped.map(standIn => standIn.id).join(', ')} as the diagram platform loaded; their stand-ins are gone`);
        }
    };

    class CommandStandIn {
        handler: Handler | undefined;
        registration: Disposable | undefined;

        constructor(readonly id: string) {}

        readonly run = (...args: unknown[]): unknown => {
            const handler = this.handler;
            if (runsNow(handler)) {
                return handler.fn.apply(handler.thisArg, args);
            }
            const failedBefore = state === 'failed';
            return load(`command ${this.id}`).then(
                () => {
                    const after = this.handler;
                    if (!after) {
                        throw new Error(`${options.displayName}: the command ${this.id} is not there, though the diagram platform loaded.`);
                    }
                    return after.fn.apply(after.thisArg, args);
                },
                () => {
                    // Shown already when it failed just now, for every command that waited.
                    if (failedBefore) {
                        host.showError(failure);
                    }
                    host.log(`[dialogram] ${options.displayName}: ${this.id} did not run: the diagram platform did not load`);
                    return undefined;
                }
            );
        };

        adopt(fn: (...args: any[]) => unknown, thisArg: unknown): Disposable {
            if (this.handler) {
                // VS Code's own answer to a second registration of an id.
                throw new Error(`command '${this.id}' already exists`);
            }
            const handler: Handler = { fn, thisArg, early: state === 'waiting' };
            this.handler = handler;
            return {
                dispose: () => {
                    if (this.handler === handler) {
                        this.handler = undefined;
                    }
                }
            };
        }
    }

    class EditorStandIn implements vscode.CustomEditorProvider {
        provider: vscode.CustomEditorProvider | undefined;
        private early = false;
        private readonly listeners = new Set<(event: any) => unknown>();
        private relay: Disposable | undefined;

        constructor(readonly viewType: string) {}

        /**
         * The edits and changes of the documents, as the provider reports
         * them: VS Code subscribes once, at registration, to the stand-in.
         */
        readonly onDidChangeCustomDocument = ((listener: (event: any) => unknown, thisArgs?: unknown, disposables?: Disposable[]): Disposable => {
            const bound = (event: unknown) => listener.call(thisArgs, event);
            this.listeners.add(bound);
            const subscription = { dispose: () => void this.listeners.delete(bound) };
            disposables?.push(subscription);
            return subscription;
        }) as vscode.Event<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>;

        adopt(provider: unknown, given: EditorRegistrationOptions | undefined): Disposable {
            if (this.provider) {
                throw new Error(`a custom editor provider for '${this.viewType}' is already registered`);
            }
            const candidate = provider as Partial<vscode.CustomEditorProvider & vscode.CustomTextEditorProvider> | undefined;
            if (!candidate || typeof candidate.openCustomDocument !== 'function' || typeof candidate.resolveCustomEditor !== 'function') {
                // A text editor provider would be another kind of registration
                // with VS Code; the stand-in was registered as this one.
                throw new Error(`${options.displayName}: the editor ${this.viewType} has a provider of custom documents as its stand-in, and was given another kind.`);
            }
            if (!sameEditorOptions(given, options.editorOptions)) {
                host.log(`[dialogram] ${options.displayName}: the editor ${this.viewType} is registered with ${JSON.stringify(given ?? {})}; VS Code keeps those of its stand-in, ${JSON.stringify(options.editorOptions)}`);
            }
            const adopted = candidate as vscode.CustomEditorProvider;
            this.provider = adopted;
            this.early = state === 'waiting';
            this.relay = adopted.onDidChangeCustomDocument?.(event => {
                for (const listener of [...this.listeners]) {
                    listener(event);
                }
            });
            return {
                dispose: () => {
                    if (this.provider === adopted) {
                        this.provider = undefined;
                        this.relay?.dispose();
                        this.relay = undefined;
                    }
                }
            };
        }

        /** The provider, once the product has activated on the platform, loaded for it if need be. */
        private async loaded(): Promise<vscode.CustomEditorProvider> {
            if (!(this.provider && (this.early || state === 'loaded'))) {
                await load(`editor ${this.viewType}`);
            }
            return this.present();
        }

        /** The provider, for a document it opened. */
        private present(): vscode.CustomEditorProvider {
            if (!this.provider) {
                throw new Error(`${options.displayName}: the editor ${this.viewType} is not there, though the diagram platform loaded.`);
            }
            return this.provider;
        }

        async openCustomDocument(uri: vscode.Uri, openContext: vscode.CustomDocumentOpenContext, token: vscode.CancellationToken): Promise<vscode.CustomDocument> {
            return (await this.loaded()).openCustomDocument(uri, openContext, token);
        }

        async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel, token: vscode.CancellationToken): Promise<void> {
            return (await this.loaded()).resolveCustomEditor(document, panel, token);
        }

        // The documents these are asked about were opened by the provider.
        saveCustomDocument(document: vscode.CustomDocument, token: vscode.CancellationToken): Thenable<void> {
            return this.present().saveCustomDocument(document, token);
        }

        saveCustomDocumentAs(document: vscode.CustomDocument, destination: vscode.Uri, token: vscode.CancellationToken): Thenable<void> {
            return this.present().saveCustomDocumentAs(document, destination, token);
        }

        revertCustomDocument(document: vscode.CustomDocument, token: vscode.CancellationToken): Thenable<void> {
            return this.present().revertCustomDocument(document, token);
        }

        backupCustomDocument(document: vscode.CustomDocument, context: vscode.CustomDocumentBackupContext, token: vscode.CancellationToken): Thenable<vscode.CustomDocumentBackup> {
            return this.present().backupCustomDocument(document, context, token);
        }
    }

    for (const id of new Set(options.commands)) {
        const standIn = new CommandStandIn(id);
        try {
            standIn.registration = host.registerCommand(id, standIn.run);
            registrations.push(standIn.registration);
            commands.set(id, standIn);
        } catch (error) {
            // Registered before the stand-ins were: it needs none.
            host.log(`[dialogram] ${options.displayName}: no stand-in for the command ${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    for (const viewType of new Set(options.customEditors)) {
        const standIn = new EditorStandIn(viewType);
        try {
            registrations.push(host.registerCustomEditorProvider(viewType, standIn, options.editorOptions));
            editors.set(viewType, standIn);
        } catch (error) {
            host.log(`[dialogram] ${options.displayName}: no stand-in for the editor ${viewType}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    return {
        get state() {
            return state;
        },
        load,
        adoptCommand: (id, handler, thisArg) => commands.get(id)?.adopt(handler, thisArg),
        adoptEditor: (viewType, provider, given) => editors.get(viewType)?.adopt(provider, given),
        dispose: () => {
            for (const registration of registrations.splice(0)) {
                registration.dispose();
            }
            commands.clear();
            editors.clear();
        }
    };
}

/** The two registrations of VS Code's API that the stand-ins take over. */
export interface RoutableApi {
    commands: { registerCommand: (id: string, handler: (...args: any[]) => unknown, thisArg?: unknown) => Disposable };
    window: { registerCustomEditorProvider: (viewType: string, provider: any, options?: EditorRegistrationOptions) => Disposable };
}

/**
 * Routes this extension's registrations of a stand-in's id to the stand-in.
 *
 * The platform, the toolkit and the product register their commands and their
 * editor with VS Code's API, in many places. The API object is this
 * extension's own (VS Code makes one per extension), so its two registration
 * functions are replaced here, for this extension alone: an id with a
 * stand-in goes to it (`adopt`), any other to VS Code. Undefined when the API
 * object does not take the replacement (a VS Code that freezes it): the
 * caller then loads the platform at once.
 *
 * The originals are returned to VS Code's own registration, for the stand-ins.
 */
export function routeRegistrations(
    api: RoutableApi,
    adopt: {
        command(id: string, handler: (...args: any[]) => unknown, thisArg?: unknown): Disposable | undefined;
        editor(viewType: string, provider: unknown, options?: EditorRegistrationOptions): Disposable | undefined;
    }
): { originals: RoutableApi; restore: Disposable } | undefined {
    const { commands, window } = api;
    const registerCommand = commands.registerCommand;
    const registerCustomEditorProvider = window.registerCustomEditorProvider;
    const originals: RoutableApi = {
        commands: { registerCommand: (id, handler, thisArg) => registerCommand.call(commands, id, handler, thisArg) },
        window: { registerCustomEditorProvider: (viewType, provider, options) => registerCustomEditorProvider.call(window, viewType, provider, options) }
    };
    const routedCommand: RoutableApi['commands']['registerCommand'] = (id, handler, thisArg) =>
        adopt.command(id, handler, thisArg) ?? originals.commands.registerCommand(id, handler, thisArg);
    const routedEditor: RoutableApi['window']['registerCustomEditorProvider'] = (viewType, provider, options) =>
        adopt.editor(viewType, provider, options) ?? originals.window.registerCustomEditorProvider(viewType, provider, options);
    const restore = (): void => {
        try {
            if (commands.registerCommand === routedCommand) {
                commands.registerCommand = registerCommand;
            }
            if (window.registerCustomEditorProvider === routedEditor) {
                window.registerCustomEditorProvider = registerCustomEditorProvider;
            }
        } catch {
            // Nothing was replaced.
        }
    };
    try {
        commands.registerCommand = routedCommand;
        window.registerCustomEditorProvider = routedEditor;
    } catch {
        // A frozen API object: checked below.
    }
    if (commands.registerCommand !== routedCommand || window.registerCustomEditorProvider !== routedEditor) {
        restore();
        return undefined;
    }
    return { originals, restore: { dispose: restore } };
}
