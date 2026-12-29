// The editor provider says when an editor's page listens (`onDidPageListen`), so
// that the host sends it the history of the run its file has: at its first
// load, at each load after, and for a diagram reopened during the run. Not when
// the editor is set up: its page loads for seconds, and what is posted to it
// meanwhile may be lost. The event carries the document's URI string (the
// representation run drivers emit with) and the client. The provider is run
// with the GLSP base stub the sibling provider tests use.
import { describe, it, expect, vi } from 'vitest';
import * as vscode from 'vscode';
import type { DiagramProfile } from '../src/api';

vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {
        constructor(protected readonly glspVscodeConnector: any) {}
        // A getter, as in the real base: a provider may override it.
        get onDidChangeCustomDocument(): unknown {
            return this.glspVscodeConnector?.onDidChangeCustomDocument;
        }
    },
    GlspVscodeConnector: class {}
}));

const { WorkflowEditorProvider } = await import('../src/extension/diagram/diagram-editor-provider');
type WorkflowEditorProvider = InstanceType<typeof WorkflowEditorProvider>;

const STOCK_PROFILE = { key: 'test', settingsNamespace: 'test' } as unknown as DiagramProfile;
const DOCUMENT_URI = 'file:///workspace/pipeline.py';

function makeWebviewPanel() {
    const webview = {
        cspSource: 'vscode-webview://webview',
        asWebviewUri: (uri: vscode.Uri) => vscode.Uri.parse(`https://webview${uri.fsPath}`),
        onDidReceiveMessage: (_cb: (...a: any[]) => any) => ({ dispose() {} }),
        postMessage: async (_m: unknown) => true,
        set options(_value: any) { /* captured elsewhere; unused here */ },
        get options() { return {}; },
        set html(_value: string) { /* unused here */ },
        get html() { return ''; }
    };
    const disposeCbs: Array<() => void> = [];
    const panel = {
        webview,
        onDidDispose: (cb: () => void) => { disposeCbs.push(cb); return { dispose() {} }; }
    } as unknown as vscode.WebviewPanel;
    return { panel, fireDispose: () => disposeCbs.forEach(cb => cb()) };
}

function makeProvider() {
    const connector = { onDidChangeCustomDocument: undefined, dispatchAction: () => {} } as any;
    const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscode.ExtensionContext;
    return new WorkflowEditorProvider(context, connector, STOCK_PROFILE, vscode.Uri.file('/fake-ext'));
}

describe('WorkflowEditorProvider.onDidPageListen', () => {
    const document = { uri: vscode.Uri.parse(DOCUMENT_URI) } as vscode.CustomDocument;
    const open = (provider: WorkflowEditorProvider, clientId: string) => {
        const made = makeWebviewPanel();
        provider.setUpWebview(document, made.panel, {} as vscode.CancellationToken, clientId);
        return made;
    };

    it('says nothing while the page loads, and then its document and client, at each load', () => {
        const provider = makeProvider();
        const seen: Array<{ uri: string; clientId: string }> = [];
        provider.onDidPageListen(page => seen.push(page));
        open(provider, 'client-0');
        expect(seen).toEqual([]);
        expect(provider.getListeningClientIds(DOCUMENT_URI)).toEqual([]);

        provider.pageListens('client-0', DOCUMENT_URI);
        provider.pageListens('client-0', DOCUMENT_URI);
        expect(seen).toEqual([{ uri: DOCUMENT_URI, clientId: 'client-0' }, { uri: DOCUMENT_URI, clientId: 'client-0' }]);
        expect(provider.getListeningClientIds(DOCUMENT_URI)).toEqual(['client-0']);
    });

    it('says it again for a diagram closed and reopened, and nothing of the one that is gone', () => {
        const provider = makeProvider();
        const seen: string[] = [];
        provider.onDidPageListen(page => seen.push(page.clientId));
        const first = open(provider, 'client-0');
        provider.pageListens('client-0', DOCUMENT_URI);
        first.fireDispose();
        provider.pageListens('client-0', DOCUMENT_URI);
        open(provider, 'client-1');
        expect(provider.getListeningClientIds(DOCUMENT_URI)).toEqual([]);
        provider.pageListens('client-1', DOCUMENT_URI);
        expect(seen).toEqual(['client-0', 'client-1']);
        expect(provider.getListeningClientIds(DOCUMENT_URI)).toEqual(['client-1']);
    });
});
