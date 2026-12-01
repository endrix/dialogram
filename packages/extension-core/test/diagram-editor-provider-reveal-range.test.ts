// Where `ctx.revealRange` (the profile's `onWebviewMessage` hook) shows a source.
//
// Left to itself it shows the file where it is open, else in the active group:
// the diagram's, so the text covers the diagram. A product's "Go to source"
// wants the diagram kept in sight, and opened the file itself beside it.
// `{ beside: true }` says so; without it nothing changes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { DiagramProfile, RevealRangeOptions } from '../src/api';

vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {
        constructor(protected readonly glspVscodeConnector: any) {}
        get onDidChangeCustomDocument(): unknown {
            return this.glspVscodeConnector?.onDidChangeCustomDocument;
        }
    },
    GlspVscodeConnector: class {}
}));

const { WorkflowEditorProvider, selectionOf } = await import('../src/extension/diagram/diagram-editor-provider');

const DIAGRAM = vscode.Uri.file('/w/chip.dsl');
const SOURCE = vscode.Uri.file('/w/cells.dsl');

/** The diagram in group one, active; `textIn` names the groups the source is open in. */
function layout(textIn: number[]) {
    const diagramTab = { input: new vscode.TabInputCustom(DIAGRAM, 'fixture.diagram') };
    const textTab = { input: new vscode.TabInputText(SOURCE) };
    const groups = [1, 2].map(viewColumn => ({
        viewColumn,
        tabs: [...(viewColumn === 1 ? [diagramTab] : []), ...(textIn.includes(viewColumn) ? [textTab] : [])]
    }));
    (vscode.window as any).tabGroups = { all: groups, activeTabGroup: groups[0] };
}

/** Reveal through the hook's own `ctx`, as a product does; what `showTextDocument` was asked. */
async function reveal(
    options?: RevealRangeOptions,
    range: { startLine: number; startColumn?: number; endLine?: number; endColumn?: number } = { startLine: 4, startColumn: 2 }
): Promise<{ uri: string; options: vscode.TextDocumentShowOptions }> {
    const showTextDocument = vi.fn(async () => undefined);
    (vscode.window as any).showTextDocument = showTextDocument;
    const onWebviewMessage = vi.fn(async (_uri: string, _message: unknown, ctx: any) => {
        await ctx.revealRange(SOURCE.toString(), range, options);
        return true;
    });
    const profile = { key: 'fixture', settingsNamespace: 'fixture', onWebviewMessage } as unknown as DiagramProfile;
    const context = { subscriptions: [] as Array<{ dispose(): void }> } as unknown as vscode.ExtensionContext;
    const provider = new WorkflowEditorProvider(context, { dispatchAction: () => undefined } as any, profile, vscode.Uri.file('/ext'));
    let onMessage: ((message: unknown) => unknown) | undefined;
    const webview = {
        cspSource: 'vscode-webview://webview',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: (cb: (message: unknown) => unknown) => { onMessage = cb; return { dispose() {} }; },
        postMessage: async () => true,
        options: {},
        html: ''
    };
    const panel = { webview, onDidDispose: () => ({ dispose() {} }) } as unknown as vscode.WebviewPanel;
    provider.setUpWebview({ uri: DIAGRAM } as vscode.CustomDocument, panel, {} as vscode.CancellationToken, 'client-1');

    await onMessage!({ type: 'fixture.goToSource' });

    expect(showTextDocument).toHaveBeenCalledTimes(1);
    const [uri, shown] = showTextDocument.mock.calls[0] as unknown as [vscode.Uri, vscode.TextDocumentShowOptions];
    expect((shown.selection as vscode.Range).start).toMatchObject({ line: range.startLine, character: range.startColumn ?? 0 });
    return { uri: uri.toString(), options: shown };
}

describe('revealRange from a diagram', () => {
    afterEach(() => { delete (vscode.window as any).tabGroups; });

    it('without options: in the active group, the diagram\'s, with the focus, as before', async () => {
        layout([]);
        const { uri, options } = await reveal();

        expect(uri).toBe(SOURCE.toString());
        expect(options.viewColumn).toBeUndefined();
        expect(options.preserveFocus).toBe(false);
    });

    it('without options: in the other group where the file is open there, as before', async () => {
        layout([2]);
        expect((await reveal()).options.viewColumn).toBe(2);
    });

    it('beside: in the group beside where the file is not open', async () => {
        layout([]);
        expect((await reveal({ beside: true })).options.viewColumn).toBe(vscode.ViewColumn.Beside);
    });

    it('beside: in the other group where the file is open there', async () => {
        layout([2]);
        expect((await reveal({ beside: true })).options.viewColumn).toBe(2);
    });

    it('beside: not over the diagram where the diagram\'s group holds the file in a tab behind', async () => {
        layout([1]);
        expect((await reveal({ beside: true })).options.viewColumn).toBe(vscode.ViewColumn.Beside);
    });

    it('a range with no end is a place at its start, as before', async () => {
        layout([]);
        const selection = (await reveal()).options.selection as vscode.Range;

        expect(selection.end).toMatchObject({ line: 4, character: 2 });
    });

    it('a range with an end selects to it, the whole of an operation', async () => {
        layout([]);
        const selection = (await reveal({ beside: true }, { startLine: 4, startColumn: 2, endLine: 9, endColumn: 13 })).options.selection as vscode.Range;

        expect(selection.start).toMatchObject({ line: 4, character: 2 });
        expect(selection.end).toMatchObject({ line: 9, character: 13 });
    });

    it('an end line with no column ends where that line starts', async () => {
        layout([]);
        const selection = (await reveal(undefined, { startLine: 4, endLine: 6 })).options.selection as vscode.Range;

        expect(selection.start).toMatchObject({ line: 4, character: 0 });
        expect(selection.end).toMatchObject({ line: 6, character: 0 });
    });

    it('preserveFocus: leaves the focus on the diagram', async () => {
        layout([]);
        const { options } = await reveal({ beside: true, preserveFocus: true });

        expect(options.preserveFocus).toBe(true);
        expect(options.viewColumn).toBe(vscode.ViewColumn.Beside);
    });
});

// The range comes from a webview: each value is checked, and an end that
// cannot be one leaves a place at the start rather than a wrong selection.
describe('selectionOf', () => {
    const ends = (range: Parameters<typeof selectionOf>[0]) => {
        const r = selectionOf(range);
        return [r.start.line, r.start.character, r.end.line, r.end.character];
    };

    it('on one line with no end column, is a place at the start, not the text before it', () => {
        expect(ends({ startLine: 4, startColumn: 10, endLine: 4 })).toEqual([4, 10, 4, 10]);
    });

    it('with an end line below and no end column, ends where that line starts', () => {
        expect(ends({ startLine: 4, startColumn: 10, endLine: 6 })).toEqual([4, 10, 6, 0]);
    });

    it('with an end before the start, is a place at the start', () => {
        expect(ends({ startLine: 4, startColumn: 2, endLine: 3, endColumn: 9 })).toEqual([4, 2, 4, 2]);
        expect(ends({ startLine: 4, startColumn: 10, endLine: 4, endColumn: 3 })).toEqual([4, 10, 4, 10]);
    });

    it('takes no negative, fractional or missing number as a line or a column', () => {
        expect(ends({ startLine: 4, startColumn: 2, endLine: -1, endColumn: 5 })).toEqual([4, 2, 4, 2]);
        expect(ends({ startLine: 4, startColumn: 2, endLine: Number.NaN })).toEqual([4, 2, 4, 2]);
        expect(ends({ startLine: 4, startColumn: -3, endLine: 5, endColumn: 1.5 })).toEqual([4, 0, 5, 0]);
        expect(ends({ startLine: Number.NaN })).toEqual([0, 0, 0, 0]);
    });
});
