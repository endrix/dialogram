/**
 * The marked sources (marked-sources.ts) on VS Code's own documents and
 * context keys.
 */
import * as vscode from 'vscode';
import type { DiagramOpenabilityCheck } from '@dialogram/shared';
import type { DiagramProfile } from '../../api';
import { markedSourcesContextKey, markerOpenabilityCheck, trackMarkedSources } from './marked-sources';

/** Keep `<key>.diagramSources` for a profile with a source marker; nothing without one. */
export function registerMarkedSources(context: vscode.ExtensionContext, profile: DiagramProfile): void {
    const marker = profile.sourceMarker;
    if (!marker) {
        return;
    }
    context.subscriptions.push(
        trackMarkedSources({
            contextKey: markedSourcesContextKey(profile.key),
            marker,
            sourceExtensions: profile.sourceExtensions,
            setContext: (key, paths) => vscode.commands.executeCommand('setContext', key, paths),
            documents: () => vscode.workspace.textDocuments,
            onDidOpen: listener => vscode.workspace.onDidOpenTextDocument(listener),
            onDidChange: listener => vscode.workspace.onDidChangeTextDocument(event => listener(event.document)),
            onDidClose: listener => vscode.workspace.onDidCloseTextDocument(listener)
        })
    );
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
