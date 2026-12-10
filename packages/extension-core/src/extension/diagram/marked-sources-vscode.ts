/**
 * The marked sources (marked-sources.ts) on VS Code's own documents and
 * context keys.
 */
import * as vscode from 'vscode';
import type { DiagramOpenabilityCheck } from '@dialogram/shared';
import type { DiagramProfile } from '../../api';
import { markedSourcesContextKey, markerOpenabilityCheck, trackMarkedSources } from './marked-sources';

/**
 * The keys kept for each extension, by its context. Shared by every copy of
 * this module in the extension host: a product that loads the platform on
 * first use keeps its key from its light entry (`../lazy`), and the copy in
 * the platform it loads then leaves the key to that one.
 */
const KEPT_KEYS = Symbol.for('dialogram.markedSources.kept');

/** The keys an extension keeps, each with the source extensions it was kept for. */
function keptKeysOf(context: vscode.ExtensionContext): Map<string, readonly string[] | undefined> {
    const shared = globalThis as { [KEPT_KEYS]?: WeakMap<object, Map<string, readonly string[] | undefined>> };
    const registry = (shared[KEPT_KEYS] ??= new WeakMap<object, Map<string, readonly string[] | undefined>>());
    let keys = registry.get(context);
    if (!keys) {
        keys = new Map<string, readonly string[] | undefined>();
        registry.set(context, keys);
    }
    return keys;
}

/**
 * Keep `<key>.diagramSources` for a profile with a source marker; nothing
 * without one, nor when the extension keeps that key already.
 */
export function registerMarkedSources(
    context: vscode.ExtensionContext,
    profile: Pick<DiagramProfile, 'key' | 'sourceMarker' | 'sourceExtensions'>
): void {
    const marker = profile.sourceMarker;
    if (!marker) {
        return;
    }
    const contextKey = markedSourcesContextKey(profile.key);
    const kept = keptKeysOf(context);
    if (kept.has(contextKey)) {
        const keptFor = (kept.get(contextKey) ?? []).join(' ');
        const asked = (profile.sourceExtensions ?? []).join(' ');
        if (keptFor !== asked) {
            console.warn(`[dialogram] ${contextKey} is kept already, for the source extensions '${keptFor}', not '${asked}'`);
        }
        return;
    }
    const tracking = trackMarkedSources({
        contextKey,
        marker,
        sourceExtensions: profile.sourceExtensions,
        setContext: (key, paths) => vscode.commands.executeCommand('setContext', key, paths),
        documents: () => vscode.workspace.textDocuments,
        onDidOpen: listener => vscode.workspace.onDidOpenTextDocument(listener),
        onDidChange: listener => vscode.workspace.onDidChangeTextDocument(event => listener(event.document)),
        onDidClose: listener => vscode.workspace.onDidCloseTextDocument(listener)
    });
    kept.set(contextKey, profile.sourceExtensions);
    context.subscriptions.push({
        dispose: () => {
            kept.delete(contextKey);
            tracking.dispose();
        }
    });
}

/**
 * Whether a source opens as a diagram: the profile's own check, or else the
 * one its source marker gives, or undefined (always openable).
 */
export function openabilityOf(profile: DiagramProfile): DiagramOpenabilityCheck | undefined {
    if (profile.canOpenSource) {
        return profile.canOpenSource;
    }
    const marker = profile.sourceMarker;
    if (!marker) {
        return undefined;
    }
    return markerOpenabilityCheck(marker, profile.sourceExtensions, async uriString => {
        const uri = vscode.Uri.parse(uriString);
        if (uri.scheme !== 'file') {
            return undefined;
        }
        const open = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
        if (open) {
            return { path: uri.fsPath, text: open.getText() };
        }
        const bytes = await vscode.workspace.fs.readFile(uri);
        return { path: uri.fsPath, text: Buffer.from(bytes).toString('utf8') };
    });
}
