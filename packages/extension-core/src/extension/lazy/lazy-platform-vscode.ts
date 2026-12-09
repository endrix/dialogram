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
     * another extension runs before any diagram is open.
     */
    commands?: readonly string[];
    /** The message shown when the load fails, from its reason. */
    failureMessage?(reason: string): string;
}

/**
 * The light entry of a product that bundles the platform: called first in its
 * `activate`, before it registers anything of its own.
 *
 * It registers a stand-in for every command of the manifest and for every
 * custom editor of it, and keeps the marked sources. The first stand-in used
 * loads the platform (`activation.load`); from then on every registration of
 * a stand-in's id, by the platform, the toolkit or the product, is the
 * stand-in's handler. A command the product registers at once, before any
 * load (the steps of a walkthrough), runs at once.
 *
 * Where VS Code's API does not let the registrations be routed, the platform
 * loads as soon as `activate` returns, with no stand-ins, as before the light
 * entry.
 */
export function activateLazyPlatform(context: vscode.ExtensionContext, activation: LazyPlatformActivation): LazyPlatform {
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
            customEditors: routing ? contributes.customEditors : [],
            editorOptions: DIAGRAM_EDITOR_OPTIONS,
            failureMessage: activation.failureMessage
        }
    );
    context.subscriptions.push(platform);
    if (routing) {
        context.subscriptions.push(routing.restore);
    } else {
        // After `activate` has returned, as the stand-ins would; the failure is shown by the load.
        const loaded = platform;
        setTimeout(() => void loaded.load('the registrations of this VS Code cannot be routed').catch(() => undefined), 0);
    }
    return platform;
}

/** The commands and custom editors of the extension's manifest. */
function manifestContributions(context: vscode.ExtensionContext): { commands: string[]; customEditors: string[] } {
    const contributes = (context.extension?.packageJSON as { contributes?: Record<string, unknown> } | undefined)?.contributes;
    const listed = (key: string, field: string): string[] => {
        const entries = contributes?.[key];
        return Array.isArray(entries)
            ? entries.map(entry => (entry as Record<string, unknown> | undefined)?.[field]).filter((value): value is string => typeof value === 'string' && value !== '')
            : [];
    };
    return { commands: listed('commands', 'command'), customEditors: listed('customEditors', 'viewType') };
}
