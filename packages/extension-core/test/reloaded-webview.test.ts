// A webview loaded again in its panel ("Developer: Reload Webviews", a
// webview process that restarts) starts its client again and says `ready`
// again. GLSP's endpoint (2.9.0) answers only the first with the diagram's
// identifier, and the diagram stayed on "Opening the diagram"; the editor's
// endpoint (`reloadableWebviewEndpoint`) answers each. This runs GLSP's real
// connector, endpoint and in-process server with the platform's editor
// provider, and a webview played through the messenger.
import { afterAll, describe, expect, it } from 'vitest';
import Module from 'node:module';
import * as vscodeMock from 'vscode';
import type { DiagramModelSource } from '@dialogram/shared';
import type { DiagramProfile } from '../src/api';

const vscodeForGlsp = {
    ...vscodeMock,
    languages: { createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }) }
};
const moduleLoader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
const load = moduleLoader._load;
moduleLoader._load = function (request: string, ...rest: unknown[]) {
    return request === 'vscode' ? vscodeForGlsp : load.call(this, request, ...rest);
};
afterAll(() => {
    moduleLoader._load = load;
});

const { GlspVscodeConnector } = await import('@eclipse-glsp/vscode-integration');
const { createWorkflowGlspVscodeServer } = await import('@dialogram/diagram-server');
const { WorkflowEditorProvider } = await import('../src/extension/diagram/diagram-editor-provider');
const { askForReloadedView, requestOfView } = await import('../src/extension/diagram/reloaded-view');

const FILE = vscodeMock.Uri.file('/w/top.dsl');

/** The host's messenger as GLSP's endpoint uses it, every handler of a method kept, and what it sent to the webview. */
function fakeMessenger() {
    const requests = new Map<string, (params: unknown) => unknown>();
    const notifications = new Map<string, Array<(params: unknown) => void>>();
    const sent: Array<{ method: string; params: unknown; handlers: number }> = [];
    const messenger = {
        registerWebviewPanel: () => ({ webviewId: 'panel-1' }),
        onRequest: (type: { method: string }, handler: (params: unknown) => unknown) => {
            requests.set(type.method, handler);
            return { dispose() {} };
        },
        onNotification: (type: { method: string }, handler: (params: unknown) => void) => {
            notifications.set(type.method, [...(notifications.get(type.method) ?? []), handler]);
            return { dispose() {} };
        },
        // With how many request handlers the host had registered when it sent it.
        sendNotification: (type: { method: string }, _to: unknown, params: unknown) => void sent.push({ method: type.method, params, handlers: requests.size }),
        sendRequest: async () => undefined
    };
    const notify = (method: string, params?: unknown) => (notifications.get(method) ?? []).forEach(handler => handler(params));
    return { messenger, requests, notify, sent };
}

function fakePanel() {
    const webview = {
        cspSource: 'vscode-webview://webview',
        asWebviewUri: (uri: vscodeMock.Uri) => vscodeMock.Uri.parse(`https://webview${uri.fsPath}`),
        onDidReceiveMessage: () => ({ dispose() {} }),
        postMessage: async () => true,
        options: {},
        html: ''
    };
    return {
        webview,
        active: true,
        visible: true,
        onDidDispose: () => ({ dispose() {} }),
        onDidChangeViewState: () => ({ dispose() {} })
    };
}

const settle = async (until: () => boolean) => {
    for (let i = 0; i < 100 && !until(); i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
    }
};

describe('a diagram whose webview is loaded again in its panel', () => {
    it('is told which diagram it shows at each load, under the same client id', async () => {
        const source: DiagramModelSource = { getGraph: async () => undefined };
        const profile = { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'] } as unknown as DiagramProfile;
        const server = createWorkflowGlspVscodeServer({ clientId: 'fixture', clientName: 'fixture', modelSourceFactory: () => source, loadProgress: () => undefined });
        void server.start();
        const { messenger, requests, notify, sent } = fakeMessenger();
        const connector = new GlspVscodeConnector({ server, messenger: messenger as any });
        const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscodeMock.ExtensionContext;
        const provider = new WorkflowEditorProvider(context as any, connector, profile, vscodeMock.Uri.file('/fake-ext') as any);
        const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
        console.log = console.info = console.debug = console.warn = () => undefined;
        try {
            await provider.resolveCustomEditor({ uri: FILE } as any, fakePanel() as any, {} as any);
            await settle(() => requests.has('initializeClientSession'));
            const initializes = () => sent.filter(message => message.method === 'initialize').map(message => message.params);
            const identifier = { diagramType: provider.diagramType, uri: FILE.toString(), clientId: `${provider.diagramType}_0` };
            // The host sends a page the run's history when it listens: at each load, not before.
            const listens: unknown[] = [];
            provider.onDidPageListen(page => listens.push(page));
            expect(provider.getListeningClientIds(FILE)).toEqual([]);

            notify('ready');
            await settle(() => initializes().length === 1);
            expect(initializes()).toEqual([identifier]);
            const page = { uri: FILE.toString(), clientId: identifier.clientId };
            expect(listens).toEqual([page]);
            expect(provider.getListeningClientIds(FILE)).toEqual([identifier.clientId]);

            // The webview is loaded again: its client says `ready` again, and is answered.
            notify('ready');
            await settle(() => initializes().length === 2);
            expect(initializes()).toEqual([identifier, identifier]);
            notify('ready');
            await settle(() => initializes().length === 3);
            expect(initializes()).toEqual([identifier, identifier, identifier]);
            expect(listens).toEqual([page, page, page]);
        } finally {
            Object.assign(console, log);
            server.dispose();
        }
    }, 30_000);

    it('gives each editor a client id of its own, numbered as GLSP numbers them', async () => {
        const profile = { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'] } as unknown as DiagramProfile;
        const server = createWorkflowGlspVscodeServer({ clientId: 'fixture', clientName: 'fixture', modelSourceFactory: () => ({ getGraph: async () => undefined }), loadProgress: () => undefined });
        void server.start();
        const { messenger, notify, sent } = fakeMessenger();
        const connector = new GlspVscodeConnector({ server, messenger: messenger as any });
        const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscodeMock.ExtensionContext;
        const provider = new WorkflowEditorProvider(context as any, connector, profile, vscodeMock.Uri.file('/fake-ext') as any);
        const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
        console.log = console.info = console.debug = console.warn = () => undefined;
        try {
            await provider.resolveCustomEditor({ uri: FILE } as any, fakePanel() as any, {} as any);
            await provider.resolveCustomEditor({ uri: FILE } as any, fakePanel() as any, {} as any);
            notify('ready');
            await settle(() => sent.filter(message => message.method === 'initialize').length >= 2);
            const ids = sent.filter(message => message.method === 'initialize').map(message => (message.params as { clientId: string }).clientId);
            expect(new Set(ids)).toEqual(new Set([`${provider.diagramType}_0`, `${provider.diagramType}_1`]));
        } finally {
            Object.assign(console, log);
            server.dispose();
        }
    }, 30_000);

    it('is told once the endpoint is hooked up when it says ready again before that, and at each ready after', async () => {
        const profile = { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'] } as unknown as DiagramProfile;
        const server = createWorkflowGlspVscodeServer({ clientId: 'fixture', clientName: 'fixture', modelSourceFactory: () => ({ getGraph: async () => undefined }), loadProgress: () => undefined });
        void server.start();
        const { messenger, requests, notify, sent } = fakeMessenger();
        const connector = new GlspVscodeConnector({ server, messenger: messenger as any });
        const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscodeMock.ExtensionContext;
        const provider = new WorkflowEditorProvider(context as any, connector, profile, vscodeMock.Uri.file('/fake-ext') as any);
        const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
        console.log = console.info = console.debug = console.warn = () => undefined;
        try {
            await provider.resolveCustomEditor({ uri: FILE } as any, fakePanel() as any, {} as any);
            // The first load, then the webview loaded again, both while the server still starts.
            expect(requests.has('start')).toBe(false);
            notify('ready');
            notify('ready');
            const initializes = () => sent.filter(message => message.method === 'initialize');
            await settle(() => initializes().length >= 1);
            await new Promise(resolve => setTimeout(resolve, 50));
            // One, sent once the requests the webview's client sends at once are answered.
            expect(initializes()).toHaveLength(1);
            expect(requests.has('start')).toBe(true);
            expect(initializes()[0].handlers).toBe(requests.size);
            // Loaded again after the hook-up: answered at once.
            notify('ready');
            await settle(() => initializes().length === 2);
            expect(initializes()).toHaveLength(2);
        } finally {
            Object.assign(console, log);
            server.dispose();
        }
    }, 30_000);

    it('names a file on a Windows drive as GLSP does, its drive\'s colon not escaped', async () => {
        const profile = { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'] } as unknown as DiagramProfile;
        const server = createWorkflowGlspVscodeServer({ clientId: 'fixture', clientName: 'fixture', modelSourceFactory: () => ({ getGraph: async () => undefined }), loadProgress: () => undefined });
        void server.start();
        const { messenger, notify, sent } = fakeMessenger();
        const connector = new GlspVscodeConnector({ server, messenger: messenger as any });
        const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscodeMock.ExtensionContext;
        const provider = new WorkflowEditorProvider(context as any, connector, profile, vscodeMock.Uri.file('/fake-ext') as any);
        const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
        console.log = console.info = console.debug = console.warn = () => undefined;
        try {
            await provider.resolveCustomEditor({ uri: vscodeMock.Uri.parse('file:///c%3A/w/top.dsl') } as any, fakePanel() as any, {} as any);
            notify('ready');
            await settle(() => sent.some(message => message.method === 'initialize'));
            expect((sent.find(message => message.method === 'initialize')!.params as { uri: string }).uri).toBe('file:///c:/w/top.dsl');
        } finally {
            Object.assign(console, log);
            server.dispose();
        }
    }, 30_000);

    it('asks, at its first model request after it is loaded again, for the view its editor showed, crumbs and all, once', async () => {
        const profile = { key: 'fixture', settingsNamespace: 'fixture', sourceExtensions: ['.dsl'] } as unknown as DiagramProfile;
        const server = createWorkflowGlspVscodeServer({ clientId: 'fixture', clientName: 'fixture', modelSourceFactory: () => ({ getGraph: async () => undefined }), loadProgress: () => undefined });
        void server.start();
        const { messenger, requests, notify } = fakeMessenger();
        const connector = new GlspVscodeConnector({ server, messenger: messenger as any });
        const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscodeMock.ExtensionContext;
        const provider = new WorkflowEditorProvider(context as any, connector, profile, vscodeMock.Uri.file('/fake-ext') as any);
        const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
        console.log = console.info = console.debug = console.warn = () => undefined;
        try {
            await provider.resolveCustomEditor({ uri: FILE } as any, fakePanel() as any, {} as any);
            await settle(() => requests.has('initializeClientSession'));
            const clientId = `${provider.diagramType}_0`;
            notify('ready');
            // Two levels down, in place: the record of what the editor shows.
            const trail = JSON.stringify([
                { sourceUri: FILE.toString(), workflowName: 'top' },
                { sourceUri: FILE.toString(), workflowName: 'inner', workflowInstanceName: 'i' },
                { sourceUri: FILE.toString(), workflowName: 'deep_part', workflowInstanceName: 'deep' }
            ]);
            provider.setRefreshContextForClient(clientId, { shownSourceUri: FILE.toString(), networkName: 'deep_part', navTrail: trail });
            // Not loaded again: no request is changed.
            expect(provider.takeReloadedView(clientId)).toBeUndefined();

            notify('ready');
            const view = provider.takeReloadedView(clientId);
            expect(view).toMatchObject({ shownSourceUri: FILE.toString(), networkName: 'deep_part', navTrail: trail });
            // The client's default request, as a reloaded webview sends it, asks for that view.
            expect(requestOfView({ sourceUri: FILE.toString(), diagramType: provider.diagramType, isReconnecting: false }, view!)).toEqual({
                sourceUri: FILE.toString(), diagramType: provider.diagramType, isReconnecting: false, networkName: 'deep_part', 'wf:navTrail': trail
            });
            // Once: a later request of the same client is its own.
            expect(provider.takeReloadedView(clientId)).toBeUndefined();

            // Through the connector's hook: the reloaded client's request, as it posts it, is changed in place, once.
            notify('ready');
            const request = { clientId, action: { kind: 'requestModel', options: { sourceUri: FILE.toString(), diagramType: provider.diagramType } } };
            askForReloadedView(request, provider);
            expect(request.action.options).toEqual({ sourceUri: FILE.toString(), diagramType: provider.diagramType, networkName: 'deep_part', 'wf:navTrail': trail });
            const later = { clientId, action: { kind: 'requestModel', options: { sourceUri: FILE.toString() } } };
            askForReloadedView(later, provider);
            expect(later.action.options).toEqual({ sourceUri: FILE.toString() });
            // Another editor's request is not changed.
            const other = { clientId: 'another', action: { kind: 'requestModel', options: { sourceUri: FILE.toString() } } };
            askForReloadedView(other, provider);
            expect(other.action.options).toEqual({ sourceUri: FILE.toString() });
        } finally {
            Object.assign(console, log);
            server.dispose();
        }
    }, 30_000);

    it('asks for the file a view in place shows and its run, and keeps every other option', () => {
        expect(requestOfView({ sourceUri: 'file:///w/top.dsl', diagramType: 't', queueTraceVisible: true }, {
            shownSourceUri: 'file:///w/parts.dsl', networkName: 'part', runId: 'run-7', queueTraceVisible: false
        })).toEqual({ sourceUri: 'file:///w/parts.dsl', diagramType: 't', queueTraceVisible: true, networkName: 'part', 'wf:runId': 'run-7' });
        expect(requestOfView({ sourceUri: 'file:///w/top.dsl' }, {})).toEqual({ sourceUri: 'file:///w/top.dsl' });
    });
});
