/**
 * The platform loaded on first use (lazy-platform.ts), on VS Code's own API.
 *
 * This module and what it imports hold nothing of GLSP, the diagram server or
 * the chat: a product's light bundle imports it through
 * `@dialogram/extension-core/lazy`, and `test/lazy-entry-light.test.ts` keeps
 * it so.
 */
import * as vscode from 'vscode';
import type { DiagramProfile } from '../../api';
import { DIAGRAM_EDITOR_OPTIONS } from '../diagram/diagram-editor-options';
import { registerMarkedSources } from '../diagram/marked-sources-vscode';
import { createLazyPlatform, routeRegistrations, type LazyPlatform, type RoutableApi } from './lazy-platform';

export interface LazyPlatformActivation {
    /** The product's name, in what is logged and shown. */
    displayName: string;
    /**
     * Loads the platform and activates the product on it: typically a
     * `require` of the product's second bundle, then `activateProfileRuntime`
     * there. Called once, on first use, and never before the product's
     * `activate` has returned. The `context` it activates with is the one
     * given here.
     */
    load(): unknown;
    /**
     * Keeps `<key>.diagramSources` from activation on, for the `when` clause
     * of the product's Open Diagram button: the profile's key, marker and
     * source extensions (`DiagramProfile.sourceMarker`). The platform, once
     * loaded, leaves the key to this.
     */
    markedSources?: Pick<DiagramProfile, 'key' | 'sourceMarker' | 'sourceExtensions'>;
    /**
     * More commands that load the platform when run, besides those of the
     * manifest (`contributes.commands`, which all have a stand-in): a command
     * another extension runs before any diagram is open. Every one of them is
     * the product's own: another extension cannot register it while its
     * stand-in holds the id, which is until the platform has loaded.
     */
    commands?: readonly string[];
    /**
     * The editors that load the platform when opened: by default the diagram
     * editors the manifest names (`"dialogram": { "diagramEditors": [...] }`),
     * which the platform registers with its own options. Another editor of
     * the product needs no stand-in, and gets none.
     */
    customEditors?: readonly string[];
    /** The message shown when the load fails, from its reason. */
    failureMessage?(reason: string): string;
}

export interface LazyPlatformHandle extends LazyPlatform {
    /**
     * What the product's `activate` returns. It settles at once, unless VS
     * Code's registrations cannot be routed: the platform then loads as soon
     * as `activate` has registered the rest, and this settles once it has
     * loaded or failed to (the failure is shown), so that VS Code runs no
     * command of the product before its registration.
     */
    readonly activated: Promise<void>;
}

/**
 * The light entry of a product that bundles the platform: called first in its
 * `activate`, before it registers anything of its own, and `activated`
 * returned from it.
 *
 * It registers a stand-in for every command of the manifest and for every
 * diagram editor it names, and keeps the marked sources. The first stand-in
 * used loads the platform (`activation.load`). From then on, every
 * registration of a stand-in's id, by the platform, the toolkit or the
 * product, is the stand-in's handler, which runs once the load has ended. A
 * command the product registers at once, before any load (the steps of a
 * walkthrough), runs at once.
 *
 * Where VS Code's API does not let the registrations be routed, there are no
 * stand-ins, and the platform loads within `activate`, as before the light
 * entry.
 */
export function activateLazyPlatform(context: vscode.ExtensionContext, activation: LazyPlatformActivation): LazyPlatformHandle {
    if (activation.markedSources) {
        registerMarkedSources(context, activation.markedSources);
    }
    const contributes = manifestContributions(context);
    let platform: LazyPlatform | undefined;
    // This extension's own API object (VS Code makes one per extension).
    const api = vscode as unknown as RoutableApi;
    const routing = routeRegistrations(api, {
        command: (id, handler, thisArg) => platform?.adoptCommand(id, handler, thisArg),
        editor: (viewType, provider, options) => platform?.adoptEditor(viewType, provider, options)
    });
    const registrations = routing?.originals ?? api;
    platform = createLazyPlatform(
        {
            registerCommand: (id, handler) => registrations.commands.registerCommand(id, handler),
            registerCustomEditorProvider: (viewType, provider, options) =>
                registrations.window.registerCustomEditorProvider(viewType, provider, options),
            showError: message => void vscode.window.showErrorMessage(message),
            log: message => console.log(message),
            logError: message => console.error(message),
            now: () => Date.now()
        },
        {
            displayName: activation.displayName,
            load: () => activation.load(),
            // Without the routing, no stand-in: the platform registers its own.
            commands: routing ? [...contributes.commands, ...(activation.commands ?? [])] : [],
            customEditors: routing ? (activation.customEditors ?? contributes.diagramEditors) : [],
            editorOptions: DIAGRAM_EDITOR_OPTIONS,
            failureMessage: activation.failureMessage
        }
    );
    context.subscriptions.push(platform);
    let activated: Promise<void> = Promise.resolve();
    if (routing) {
        context.subscriptions.push(routing.restore);
    } else {
        // Once the rest of `activate` has run (its walkthrough registered);
        // the failure is shown by the load.
        const loaded = platform;
        activated = new Promise<void>(resolve => setTimeout(resolve, 0))
            .then(() => loaded.load('the registrations of this VS Code cannot be routed'))
            .catch(() => undefined);
    }
    return Object.assign(platform, { activated });
}

/** The commands of the manifest, and the diagram editors it names. */
function manifestContributions(context: vscode.ExtensionContext): { commands: string[]; diagramEditors: string[] } {
    const manifest = context.extension?.packageJSON as { contributes?: { commands?: unknown }; dialogram?: { diagramEditors?: unknown } } | undefined;
    const commands = manifest?.contributes?.commands;
    const editors = manifest?.dialogram?.diagramEditors;
    const named = (value: unknown): value is string => typeof value === 'string' && value !== '';
    return {
        commands: Array.isArray(commands) ? commands.map(entry => (entry as { command?: unknown } | undefined)?.command).filter(named) : [],
        diagramEditors: Array.isArray(editors) ? editors.filter(named) : []
    };
}
