// Two diagram editors on one file.
//
// "View: Split Editor Right" on a diagram makes a second editor of the same
// file, with a panel and a client of its own. The provider kept one entry per
// FILE, written by each editor that opened and deleted by any that closed:
// closing one of two editors took the other's entry with it, and the editor
// left open stopped hearing saves and changes on disk. These pin the fix: an entry per editor, the file's state
// going only with its last editor, and every reader of the old map doing the
// right thing with two.
import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { LOADING_MESSAGE_TYPE, RELOAD_REQUEST_ID_PREFIX, VIEW_STATE_MESSAGE, reloadOfRequestId } from '@dialogram/shared';
import type { DiagramProfile } from '../src/api';

vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {
        constructor(protected readonly glspVscodeConnector: any) {}
        get onDidChangeCustomDocument(): unknown {
            return this.glspVscodeConnector?.onDidChangeCustomDocument;
        }
    },
    GlspVscodeConnector: class {}
}));

const { WorkflowEditorProvider } = await import('../src/extension/diagram/diagram-editor-provider');

const FILE = vscode.Uri.file('/w/top.dsl');
const OTHER = vscode.Uri.file('/w/other.dsl');

interface FakeEditor {
    panel: vscode.WebviewPanel;
    posted: unknown[];
    /** A message of the editor's webview, as the host receives it. */
    receive(message: unknown): Promise<void>;
    close(): void;
    focus(): void;
}

function makeProvider(profile: Partial<DiagramProfile> = {}) {
    const dispatched: Array<{ action: any; clientId: string }> = [];
    const sent: Array<{ clientId: string; message: any }> = [];
    const connector = {
        onDidChangeCustomDocument: undefined,
        dispatchAction: (action: any, clientId: string) => dispatched.push({ action, clientId }),
        sendMessageToClient: (clientId: string, message: unknown) => sent.push({ clientId, message })
    } as any;
    const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscode.ExtensionContext;
    const provider: any = new WorkflowEditorProvider(
        context,
        connector,
        { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'], ...profile } as unknown as DiagramProfile,
        vscode.Uri.file('/fake-ext')
    );

    /** Open an editor on `uri` as VS Code does: a panel, resolved with a client of its own. */
    const open = (uri: vscode.Uri, clientId: string): FakeEditor => {
        const posted: unknown[] = [];
        const received: Array<(message: unknown) => unknown> = [];
        const disposeCbs: Array<() => void> = [];
        const viewStateCbs: Array<(e: { webviewPanel: vscode.WebviewPanel }) => void> = [];
        const webview = {
            cspSource: 'vscode-webview://webview',
            asWebviewUri: (u: vscode.Uri) => vscode.Uri.parse(`https://webview${u.fsPath}`),
            onDidReceiveMessage: (cb: (message: unknown) => unknown) => { received.push(cb); return { dispose() {} }; },
            postMessage: async (message: unknown) => { posted.push(message); return true; },
            options: {},
            html: ''
        };
        const panel: any = {
            webview,
            active: false,
            onDidDispose: (cb: () => void) => { disposeCbs.push(cb); return { dispose() {} }; },
            onDidChangeViewState: (cb: (e: { webviewPanel: vscode.WebviewPanel }) => void) => { viewStateCbs.push(cb); return { dispose() {} }; }
        };
        provider.setUpWebview({ uri } as vscode.CustomDocument, panel, {} as vscode.CancellationToken, clientId);
        return {
            panel,
            posted,
            receive: async (message: unknown) => {
                for (const cb of received) {
                    await cb(message);
                }
            },
            close: () => disposeCbs.forEach(cb => cb()),
            focus: () => {
                panel.active = true;
                viewStateCbs.forEach(cb => cb({ webviewPanel: panel }));
            }
        };
    };
    const save = (uri: vscode.Uri): void => provider.handleDocumentSave({ uri } as vscode.TextDocument);
    const refreshedClients = (): string[] => dispatched.filter(d => d.action?.kind === 'requestModel').map(d => d.clientId);
    return { provider, dispatched, sent, open, save, refreshedClients };
}

describe('two editors on one file', () => {
    it('the one left open still reloads on save after the other closes', () => {
        const { open, save, refreshedClients } = makeProvider();
        const first = open(FILE, 'client-0');
        open(FILE, 'client-1');

        first.close();
        save(FILE);

        expect(refreshedClients()).toEqual(['client-1']);
    });

    it('the newer of the two keeps its entry when the older closes after it opened', () => {
        // "Reopen Editor With…" and the like: the new panel is made, then the old one disposed.
        const { provider, open } = makeProvider();
        const old = open(FILE, 'client-0');
        open(FILE, 'client-1');
        old.close();

        expect(provider.getClientIdForDocumentUri(FILE)).toBe('client-1');
        expect(provider.getClientIdsForDocumentUri(FILE)).toEqual(['client-1']);
    });

    it('both reload on save while both are open, and nothing does once the last has closed', () => {
        const { provider, open, save, refreshedClients, dispatched } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');

        save(FILE);
        expect(refreshedClients().sort()).toEqual(['client-0', 'client-1']);

        dispatched.length = 0;
        first.close();
        second.close();
        save(FILE);
        expect(refreshedClients()).toEqual([]);
        expect(provider.getClientIdForDocumentUri(FILE)).toBeUndefined();
        expect(provider.getDocumentUriForClientId('client-1')).toBeUndefined();
    });

    it('both reload on a change made on disk, each to the view it shows', () => {
        vi.useFakeTimers();
        try {
            const { provider, open, dispatched } = makeProvider();
            open(FILE, 'client-0');
            open(FILE, 'client-1');
            provider.setRefreshContextForClient('client-0', { shownSourceUri: FILE.toString(), networkName: 'alpha' });
            provider.setRefreshContextForClient('client-1', { shownSourceUri: FILE.toString(), networkName: 'beta' });

            provider.handleExternalFileChange(FILE);
            vi.advanceTimersByTime(300);

            const byClient = Object.fromEntries(dispatched.map(d => [d.clientId, d.action.options.networkName]));
            expect(byClient).toEqual({ 'client-0': 'alpha', 'client-1': 'beta' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('both preview an edit made in the text editor', () => {
        vi.useFakeTimers();
        try {
            const { provider, open, refreshedClients } = makeProvider();
            open(FILE, 'client-0');
            open(FILE, 'client-1');

            provider.handleDocumentChange({
                document: { uri: FILE, getText: () => 'node a' },
                contentChanges: [{}]
            } as unknown as vscode.TextDocumentChangeEvent);
            vi.advanceTimersByTime(600);

            expect(refreshedClients().sort()).toEqual(['client-0', 'client-1']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('"the" diagram of the file is the active editor, or else the one used last', () => {
        const { provider, open } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        expect(provider.getClientIdForDocumentUri(FILE)).toBe('client-1');

        first.focus();
        expect(provider.getClientIdForDocumentUri(FILE)).toBe('client-0');

        (first.panel as any).active = false;
        expect(provider.getClientIdForDocumentUri(FILE), 'the one used last, when neither is active').toBe('client-0');
        second.focus();
        expect(provider.getClientIdForDocumentUri(FILE)).toBe('client-1');
    });

    it('a host refresh asks both; an open asks the current one', () => {
        const { provider, open, dispatched } = makeProvider();
        open(FILE, 'client-0');
        open(FILE, 'client-1');

        expect(provider.refreshFromHost(FILE)).toBe(2);
        dispatched.length = 0;
        expect(provider.refreshFromHost(FILE, { workflowName: 'beta', open: true })).toBe(1);
        expect(dispatched.map(d => d.clientId)).toEqual(['client-1']);
        // And the open is on record as what THAT editor shows, not the other.
        expect(provider.getRefreshContextForClient('client-1')?.networkName).toBe('beta');
        expect(provider.getRefreshContextForClient('client-0')).toBeUndefined();
    });

    it('a reload asks both with one value under its own prefix, new for each reload, and a refresh without it is as it was', () => {
        const { provider, open, dispatched } = makeProvider();
        open(FILE, 'client-0');
        open(FILE, 'client-1');
        dispatched.length = 0;
        const sent = (): Array<{ clientId: string; requestId: string; options: unknown }> =>
            dispatched.splice(0).map(d => ({ clientId: d.clientId, requestId: d.action.requestId, options: d.action.options }));
        const now = vi.spyOn(Date, 'now').mockReturnValue(1763460000000);
        try {
            expect(provider.refreshFromHost(FILE, { queueTraceVisible: true })).toBe(2);
            const refresh = sent();
            // The request a refresh has always sent, to the letter.
            const options = { sourceUri: FILE.toString(), diagramType: provider.diagramType, queueTraceVisible: true };
            expect(refresh).toStrictEqual([
                { clientId: 'client-0', requestId: 'refresh-queue-visibility-1763460000000', options },
                { clientId: 'client-1', requestId: 'refresh-queue-visibility-1763460000000', options }
            ]);

            expect(provider.refreshFromHost(FILE, { queueTraceVisible: true, reload: true })).toBe(2);
            expect(provider.refreshFromHost(FILE, { queueTraceVisible: true, reload: true })).toBe(2);
            const reloads = sent();
            expect(reloads.map(d => d.clientId)).toEqual(['client-0', 'client-1', 'client-0', 'client-1']);
            expect(reloads.every(d => d.requestId.startsWith(RELOAD_REQUEST_ID_PREFIX))).toBe(true);
            const values = reloads.map(d => reloadOfRequestId(d.requestId));
            expect(values[0]).toEqual(expect.any(String));
            expect(values[1]).toBe(values[0]);
            expect(values[2]).toEqual(expect.any(String));
            expect(values[3]).toBe(values[2]);
            expect(values[2]).not.toBe(values[0]);
            // The value is in the id alone: the options are the refresh's own.
            for (const d of reloads) {
                expect(d.options).toStrictEqual(options);
            }
        } finally {
            now.mockRestore();
        }
    });

    it('a load\'s words go to the editor whose load it is', () => {
        const { provider, open } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');

        provider.postLoading('client-0', { state: 'progress', message: 'Reading top.dsl' });

        expect(first.posted).toEqual([{ type: LOADING_MESSAGE_TYPE, payload: { state: 'progress', message: 'Reading top.dsl' } }]);
        expect(second.posted).toEqual([]);
    });

    it('what a product posts or dispatches to the file reaches both editors', () => {
        const { provider, open, sent } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        open(OTHER, 'client-2');

        provider.postToWebview(FILE.toString(), { type: 'product.cursor', line: 3 });
        provider.dispatchToWebview(FILE.toString(), { kind: 'product.mark' });

        expect(first.posted).toEqual([{ type: 'product.cursor', line: 3 }]);
        expect(second.posted).toEqual([{ type: 'product.cursor', line: 3 }]);
        expect(sent.map(s => s.clientId).sort()).toEqual(['client-0', 'client-1']);
    });

    it('a post to one editor reaches that one only, and says when it has gone', () => {
        const { provider, open } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');

        expect(provider.postToClient('client-1', { type: 'dialogram.svg.extract' })).toBe(true);
        expect(first.posted).toEqual([]);
        expect(second.posted).toEqual([{ type: 'dialogram.svg.extract' }]);
        second.close();
        expect(provider.postToClient('client-1', { type: 'dialogram.svg.extract' })).toBe(false);
    });

    it('reloading from disk after an edit made by the chat reloads both', () => {
        const { provider, open, refreshedClients } = makeProvider();
        open(FILE, 'client-0');
        open(FILE, 'client-1');

        expect(provider.refreshModelFromDisk(FILE)).toBe(true);
        expect(refreshedClients().sort()).toEqual(['client-0', 'client-1']);
    });

    it('the run\'s overlay is watched once per file, and stops with the last editor', () => {
        const { provider, open } = makeProvider();
        let watches = 0;
        let active = 0;
        provider.setLiveOverlaySignatureSource({
            watch: () => { watches += 1; active += 1; return { dispose: () => { active -= 1; } }; },
            onSignature: () => ({ dispose() {} })
        });
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        expect(watches).toBe(1);

        first.close();
        expect(active).toBe(1);
        second.close();
        expect(active).toBe(0);
    });

    it('an overlay change redraws both editors', () => {
        const { provider, open, refreshedClients } = makeProvider();
        open(FILE, 'client-0');
        open(FILE, 'client-1');

        provider.onLiveOverlaySignatureUpdate(FILE.toString(), 'r1|1');

        expect(refreshedClients().sort()).toEqual(['client-0', 'client-1']);
    });

    it('names the editor whose page listens, for the replay of a run that only it has not seen', () => {
        const { provider, open } = makeProvider();
        const seen: Array<{ uri: string; clientId: string }> = [];
        provider.onDidPageListen((e: { uri: string; clientId: string }) => seen.push(e));
        open(FILE, 'client-0');
        open(FILE, 'client-1');
        provider.pageListens('client-1', FILE.toString());

        expect(seen).toEqual([{ uri: FILE.toString(), clientId: 'client-1' }]);
        expect(provider.getListeningClientIds(FILE)).toEqual(['client-1']);
    });
});

describe('the profile told of a file\'s editors (onEditorOpened, onEditorClosed)', () => {
    it('is told once when the first opens, and once when the last closes', () => {
        const opened = vi.fn();
        const closed = vi.fn();
        const { open } = makeProvider({ onEditorOpened: opened, onEditorClosed: closed });

        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        expect(opened.mock.calls).toEqual([[FILE.toString()]]);

        first.close();
        expect(closed).not.toHaveBeenCalled();
        second.close();
        expect(closed.mock.calls).toEqual([[FILE.toString()]]);

        // A file opened again is a first editor again.
        open(FILE, 'client-2');
        expect(opened).toHaveBeenCalledTimes(2);
    });

    it('is told of each file on its own', () => {
        const closed = vi.fn();
        const { open } = makeProvider({ onEditorClosed: closed });
        open(FILE, 'client-0');
        const other = open(OTHER, 'client-1');

        other.close();

        expect(closed.mock.calls).toEqual([[OTHER.toString()]]);
    });

    it('never keeps an editor from opening or closing when the hook fails', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { provider, open, save, refreshedClients } = makeProvider({
                onEditorOpened: () => { throw new Error('opened failed'); },
                onEditorClosed: async () => { throw new Error('closed failed'); }
            });
            const editor = open(FILE, 'client-0');
            save(FILE);
            expect(refreshedClients()).toEqual(['client-0']);

            editor.close();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(provider.getClientIdForDocumentUri(FILE)).toBeUndefined();
            expect(warn.mock.calls.map(c => String(c[0])).filter(m => m.includes('onEditor'))).toHaveLength(2);
        } finally {
            warn.mockRestore();
        }
    });
});

describe('how many editors the profile has open (what the chat gives its agent back by)', () => {
    it('is told as each opens and closes, whatever its file, down to none', () => {
        const { provider, open } = makeProvider();
        const counts: number[] = [];
        provider.onDidChangeOpenEditors((open: number) => counts.push(open));
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        const other = open(OTHER, 'client-2');

        first.close();
        other.close();
        expect(provider.openEditorCount).toBe(1);
        second.close();

        expect(counts).toEqual([1, 2, 3, 2, 1, 0]);
        expect(provider.openEditorCount).toBe(0);
    });
});

describe('what a product says its diagram is doing (DiagramProfileHandle.loading)', () => {
    it('reaches every editor of the file, as one trimmed line, and its end too', () => {
        const { provider, open } = makeProvider();
        const first = open(FILE, 'client-0');
        const second = open(FILE, 'client-1');
        const other = open(OTHER, 'client-2');

        provider.postLoadingToDocument(FILE.toString(), { state: 'progress', message: ' Placing cells\n', detail: 'stage 2 of 3' });
        provider.postLoadingToDocument(FILE.toString(), { state: 'done' });

        const expected = [
            { type: LOADING_MESSAGE_TYPE, payload: { state: 'progress', message: 'Placing cells', detail: 'stage 2 of 3' } },
            { type: LOADING_MESSAGE_TYPE, payload: { state: 'done' } }
        ];
        expect(first.posted).toEqual(expected);
        expect(second.posted).toEqual(expected);
        expect(other.posted).toEqual([]);
    });

    it('shows nothing for words with no message', () => {
        const { provider, open } = makeProvider();
        const editor = open(FILE, 'client-0');

        provider.postLoadingToDocument(FILE.toString(), { state: 'progress', message: '  ' });

        expect(editor.posted).toEqual([]);
    });
});

describe('what each editor\'s diagram says it shows (VIEW_STATE_MESSAGE), as "Add to Diagram" reads it', () => {
    it('is the URI of a nested view\'s own file, else the source the diagram named, per editor', async () => {
        const { provider, open } = makeProvider();
        const left = open(FILE, 'client-0');
        const right = open(FILE, 'client-1');
        await left.receive({ type: VIEW_STATE_MESSAGE, payload: { sourceUri: FILE.toString(), workflowFile: '/w/inner dir/inner.dsl', view: 'inner', readOnly: false } });
        await right.receive({ type: VIEW_STATE_MESSAGE, payload: { sourceUri: FILE.toString(), view: 'top', readOnly: false } });
        const states = Object.fromEntries(provider.placementEditors(FILE.toString()).map((editor: any) => [editor.clientId, editor.viewState]));
        expect(states).toEqual({
            'client-0': { sourceUri: 'file:///w/inner%20dir/inner.dsl', view: 'inner', readOnly: false },
            'client-1': { sourceUri: FILE.toString(), view: 'top', readOnly: false }
        });
        // Anything but `true` is a view that takes a node; a payload that is no object changes nothing.
        await right.receive({ type: VIEW_STATE_MESSAGE, payload: { readOnly: 'yes' } });
        await right.receive({ type: VIEW_STATE_MESSAGE, payload: 'x' });
        expect(provider.placementEditors(FILE.toString()).find((editor: any) => editor.clientId === 'client-1').viewState).toEqual({ readOnly: false });
    });
});
