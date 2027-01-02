// The provider answers a webview's request for a node's picture
// (`dialogram.picture.read`) to that webview alone, from what the server
// published for its model (node-picture-host.ts), and never hands the
// request to the product's own hook.
import { afterEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { NODE_PICTURE_BYTES_MESSAGE, NODE_PICTURE_READ_MESSAGE, NODE_SOUND_PLAYING_MESSAGE, NODE_SOUND_STOP_MESSAGE } from '@dialogram/shared';
import type { DiagramProfile } from '../src/api';
import { NodePictureHost } from '../src/extension/diagram/node-picture-host';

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

const DOCUMENT_URI = 'file:///workspace/pipeline.src';
const CLIENT_ID = 'client-0';

/** Webview double that captures the registered onDidReceiveMessage handler and
 *  every postMessage payload. */
function makeWebviewPanel() {
    const captured: { onMessage?: (m: unknown) => unknown; posted: unknown[] } = { posted: [] };
    const webview = {
        cspSource: 'vscode-webview://webview',
        asWebviewUri: (uri: vscode.Uri) => vscode.Uri.parse(`https://webview${uri.fsPath}`),
        onDidReceiveMessage: (cb: (m: unknown) => unknown) => {
            captured.onMessage = cb;
            return { dispose() {} };
        },
        postMessage: async (m: unknown) => {
            captured.posted.push(m);
            return true;
        },
        set options(_value: any) {},
        get options() {
            return {};
        },
        set html(_value: string) {},
        get html() {
            return '';
        }
    };
    const panel = {
        webview,
        onDidDispose: (_cb: () => void) => ({ dispose() {} })
    } as unknown as vscode.WebviewPanel;
    return { panel, captured };
}

function makeProvider(profile: DiagramProfile) {
    const connector = { onDidChangeCustomDocument: undefined, dispatchAction: () => {} } as any;
    const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscode.ExtensionContext;
    const provider = new WorkflowEditorProvider(context, connector, profile, vscode.Uri.file('/fake-ext'));
    const { panel, captured } = makeWebviewPanel();
    const document = { uri: vscode.Uri.parse(DOCUMENT_URI) } as vscode.CustomDocument;
    provider.setUpWebview(document, panel, {} as vscode.CancellationToken, CLIENT_ID);
    return { provider, captured };
}

function baseProfile(overrides: Partial<DiagramProfile> = {}): DiagramProfile {
    return {
        key: 'test',
        settingsNamespace: 'test',
        commands: undefined,
        operationKinds: undefined,
        clientBehavior: undefined,
        ...overrides
    } as unknown as DiagramProfile;
}

const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 0, 0, 0, 0, 0]);

async function picture(): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'provider-picture-')));
    dirs.push(dir);
    const file = path.join(dir, 'out.png');
    await fs.writeFile(file, PNG);
    return file;
}

function withHost(provider: any, folder: string): void {
    provider.pictures = new NodePictureHost({
        trusted: () => false,
        workspaceFolders: () => [folder],
        realpath: file => fs.realpath(file),
        open: file => fs.open(file, 'r')
    });
}

describe('a node picture asked for by a webview', () => {
    it('is answered to that webview with the bytes of a picture the server published for it, and not given to the product', async () => {
        const onWebviewMessage = vi.fn(async () => true);
        const { provider, captured } = makeProvider(baseProfile({ onWebviewMessage }));
        const file = await picture();
        withHost(provider, path.dirname(file));
        provider.publishPictures(CLIENT_ID, [file]);
        await captured.onMessage!({ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId: 'r1', path: file } });
        expect(onWebviewMessage).not.toHaveBeenCalled();
        expect(captured.posted).toHaveLength(1);
        const answer = captured.posted[0] as any;
        expect(answer.type).toBe(NODE_PICTURE_BYTES_MESSAGE);
        expect(answer.payload).toMatchObject({ requestId: 'r1', ok: true, mimeType: 'image/png' });
    });

    it('is refused, to that webview, for a file the server did not publish for it', async () => {
        const { provider, captured } = makeProvider(baseProfile());
        const file = await picture();
        withHost(provider, path.dirname(file));
        provider.publishPictures('another-client', [file]);
        await captured.onMessage!({ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId: 'r2', path: file } });
        expect(captured.posted).toEqual([{ type: NODE_PICTURE_BYTES_MESSAGE, payload: { requestId: 'r2', ok: false, refusal: 'not-published' } }]);
    });

    it('with no request id, is not answered', async () => {
        const { captured } = makeProvider(baseProfile());
        await captured.onMessage!({ type: NODE_PICTURE_READ_MESSAGE, payload: { path: '/x.png' } });
        expect(captured.posted).toEqual([]);
    });
});

describe('a node\'s sound', () => {
    it('is handed over as a picture is, by its bytes', async () => {
        const { provider, captured } = makeProvider(baseProfile());
        const file = path.join(path.dirname(await picture()), 'out.wav');
        await fs.writeFile(file, Buffer.from('RIFF\0\0\0\0WAVEfmt '));
        withHost(provider, path.dirname(file));
        provider.publishPictures(CLIENT_ID, [file]);
        await captured.onMessage!({ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId: 's1', path: file } });
        expect((captured.posted[0] as any).payload).toMatchObject({ requestId: 's1', ok: true, mimeType: 'audio/wav' });
    });

    it('that plays stops the window\'s other diagrams, not its own', async () => {
        const { provider, captured } = makeProvider(baseProfile());
        const other = makeWebviewPanel();
        provider.setUpWebview({ uri: vscode.Uri.parse('file:///workspace/other.src') } as vscode.CustomDocument, other.panel, {} as vscode.CancellationToken, 'client-1');
        await captured.onMessage!({ type: NODE_SOUND_PLAYING_MESSAGE });
        expect(captured.posted).toEqual([]);
        expect(other.captured.posted).toEqual([{ type: NODE_SOUND_STOP_MESSAGE }]);
    });
});
