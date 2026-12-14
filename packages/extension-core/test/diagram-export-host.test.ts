/**
 * The host's side of a diagram export, as a product's own panel answers it
 * (diagram-export-host.ts): the question, the file saved beside the source,
 * the failure, and nothing for a message of another kind. The editor
 * provider answers through the same function (surface-selection-and-export).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { answerDiagramExport } from '../src/extension/diagram/diagram-export-host';

const DOC = 'file:///ws/fir.mlir';

/** The mock's members each case replaces, put back after it. */
const STUBBED = ['showQuickPick', 'showSaveDialog', 'showInformationMessage', 'showWarningMessage'] as const;

describe('a diagram export answered for a panel', () => {
    let saved: { window: Record<string, unknown>; fs: unknown };
    beforeEach(() => {
        const window = vscode.window as any;
        saved = { window: Object.fromEntries(STUBBED.map(name => [name, window[name]])), fs: (vscode.workspace as any).fs };
        for (const name of STUBBED) {
            window[name] = vi.fn(async () => undefined);
        }
    });
    afterEach(() => {
        Object.assign(vscode.window as any, saved.window);
        (vscode.workspace as any).fs = saved.fs;
    });

    it('asks the question and posts the answer back', async () => {
        const showQuickPick = vi.fn(async (items: any[]) => items[1]);
        (vscode.window as any).showQuickPick = showQuickPick;
        const posted: unknown[] = [];
        const handled = await answerDiagramExport(
            {
                type: 'dialogram.ui.quickPick',
                payload: { requestId: 'r1', title: 'Export as SVG', items: [{ id: 'full', label: 'Full' }, { id: 'displayed', label: 'As displayed' }] }
            },
            { documentUri: DOC, post: reply => posted.push(reply) }
        );
        expect(handled).toBe(true);
        expect(showQuickPick.mock.calls[0][1]).toEqual({ placeHolder: undefined, title: 'Export as SVG' });
        expect(posted).toEqual([{ type: 'dialogram.ui.response', payload: { requestId: 'r1', result: 'displayed' } }]);
    });

    it('saves the SVG beside the source, under the name given or the source file\'s', async () => {
        const showSaveDialog = vi.fn(async (options: any) => options.defaultUri);
        const writeFile = vi.fn(async () => undefined);
        (vscode.window as any).showSaveDialog = showSaveDialog;
        (vscode.window as any).showInformationMessage = vi.fn(async () => undefined);
        (vscode.workspace as any).fs = { writeFile };
        const host = { documentUri: DOC, post: () => undefined };

        await answerDiagramExport({ type: 'dialogram.svg.extracted', payload: { svg: '<svg/>', name: 'fir_before', elementCount: 3 } }, host);
        await answerDiagramExport({ type: 'dialogram.svg.extracted', payload: { svg: '<svg/>', elementCount: 3 } }, host);

        expect(showSaveDialog.mock.calls.map(call => call[0].defaultUri.fsPath)).toEqual(['/ws/fir_before.svg', '/ws/fir.svg']);
        const [target, bytes] = writeFile.mock.calls[0] as unknown as [vscode.Uri, Uint8Array];
        expect(target.fsPath).toBe('/ws/fir_before.svg');
        expect(Buffer.from(bytes).toString('utf8')).toBe('<svg/>');
    });

    it('saves the rows of a table as CSV, in a dialog that says so', async () => {
        const showSaveDialog = vi.fn(async (options: any) => options.defaultUri);
        const showInformationMessage = vi.fn(async (_message: string, ..._buttons: string[]) => undefined);
        const writeFile = vi.fn(async () => undefined);
        (vscode.window as any).showSaveDialog = showSaveDialog;
        (vscode.window as any).showInformationMessage = showInformationMessage;
        (vscode.workspace as any).fs = { writeFile };
        const host = { documentUri: DOC, post: () => undefined };
        const csv = 'Row,Works\r\nlif0,85.3\r\n';

        expect(await answerDiagramExport({ type: 'dialogram.table.extracted', payload: { csv, name: 'fir-rows', rows: 1 } }, host)).toBe(true);
        expect(showSaveDialog.mock.calls[0][0]).toMatchObject({ title: 'Export table as CSV', filters: { 'CSV file': ['csv'] } });
        const [target, bytes] = writeFile.mock.calls[0] as unknown as [vscode.Uri, Uint8Array];
        expect(target.fsPath).toBe('/ws/fir-rows.csv');
        expect(Buffer.from(bytes).toString('utf8')).toBe(csv);
        expect(showInformationMessage.mock.calls[0][0]).toContain('(1 row)');

        await answerDiagramExport({ type: 'dialogram.table.extracted', payload: { csv: '' } }, host);
        expect(showSaveDialog).toHaveBeenCalledTimes(1);
    });

    it('offers the file in the folder the panel names, where it names one', async () => {
        const showSaveDialog = vi.fn(async () => undefined);
        (vscode.window as any).showSaveDialog = showSaveDialog;
        await answerDiagramExport(
            { type: 'dialogram.svg.extracted', payload: { svg: '<svg/>', name: 'fir_after' } },
            { documentUri: 'file:///tmp/scratch/after.mlir', folder: '/ws', post: () => undefined }
        );
        expect((showSaveDialog.mock.calls[0] as any[])[0].defaultUri.fsPath).toBe('/ws/fir_after.svg');
    });

    it('says why an export failed', async () => {
        const showWarningMessage = vi.fn();
        (vscode.window as any).showWarningMessage = showWarningMessage;
        const handled = await answerDiagramExport(
            { type: 'dialogram.svg.failed', payload: { reason: 'The diagram is not rendered.' } },
            { documentUri: DOC, post: () => undefined }
        );
        expect(handled).toBe(true);
        expect(showWarningMessage).toHaveBeenCalledWith('Could not export the diagram as SVG: The diagram is not rendered.');
    });

    it('takes a message with no payload for one with an empty one', async () => {
        const post = vi.fn();
        expect(await answerDiagramExport({ type: 'dialogram.svg.extracted', payload: null }, { documentUri: DOC, post })).toBe(true);
        expect(await answerDiagramExport({ type: 'dialogram.ui.quickPick', payload: null }, { documentUri: DOC, post })).toBe(true);
        expect(post).toHaveBeenCalledWith({ type: 'dialogram.ui.response', payload: { requestId: undefined, result: undefined } });
    });

    it('leaves a message of another kind to the caller', async () => {
        const post = vi.fn();
        expect(await answerDiagramExport({ kind: 'diffWebviewReady' }, { documentUri: DOC, post })).toBe(false);
        expect(await answerDiagramExport(undefined, { documentUri: DOC, post })).toBe(false);
        expect(post).not.toHaveBeenCalled();
    });
});
