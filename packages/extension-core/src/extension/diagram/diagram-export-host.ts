/**
 * The host's side of a diagram export (diagram-client svg-export-command.ts):
 * the question the webview asks (`dialogram.ui.quickPick`, and the input box
 * of the same bridge), the file it hands over to be saved
 * (`dialogram.svg.extracted`, `dialogram.png.extracted`, and the rows of a
 * table, `dialogram.table.extracted`, tables-panel.ts) and a failure
 * (`dialogram.svg.failed`).
 *
 * The platform's editor provider answers its webviews with it. A product's
 * own panel that draws diagrams with the platform's client (the panes of a
 * diff, say) answers its webview with it too, and its readers get the same
 * question, dialog and messages as in a diagram editor.
 */
import * as path from 'node:path';
import * as vscode from 'vscode';
import { exportBaseName } from './export-file-name';
import { openColumnFor } from './open-in-place';

/** Where an export answer goes, and what it is about. */
export interface DiagramExportHost {
    /**
     * The file the diagram is drawn from: an export is offered beside it, and
     * under its name when the diagram gives none (export-file-name.ts).
     */
    documentUri: string;
    /**
     * The folder the file is offered in, where not the document's own: a
     * product whose document lives in scratch space offers the workspace.
     */
    folder?: string;
    /** Post a reply to the webview that asked. */
    post(reply: unknown): unknown;
}

/**
 * Answer `message` when it is part of an export. Says whether it was: a
 * message this does not know is left to the caller.
 */
export async function answerDiagramExport(message: unknown, host: DiagramExportHost): Promise<boolean> {
    const type = (message as { type?: unknown } | null | undefined)?.type;
    const payload = (message as { payload?: any } | null | undefined)?.payload ?? {};
    switch (type) {
        case 'dialogram.ui.quickPick': {
            const items = (payload.items as Array<any> | undefined) ?? [];
            const picked = await vscode.window.showQuickPick(
                items.map(it => ({
                    label: String(it.label ?? it.id ?? ''),
                    description: it.description ? String(it.description) : undefined,
                    detail: it.detail ? String(it.detail) : undefined,
                    id: String(it.id ?? it.label ?? '')
                })),
                {
                    placeHolder: payload.placeHolder as string | undefined,
                    title: typeof payload.title === 'string' ? payload.title : undefined
                }
            );
            await host.post({ type: 'dialogram.ui.response', payload: { requestId: payload.requestId, result: picked?.id } });
            return true;
        }
        case 'dialogram.ui.inputBox': {
            const result = await vscode.window.showInputBox({
                prompt: payload.prompt as string | undefined,
                value: payload.value as string | undefined,
                placeHolder: payload.placeHolder as string | undefined
            });
            await host.post({ type: 'dialogram.ui.response', payload: { requestId: payload.requestId, result } });
            return true;
        }
        case 'dialogram.svg.extracted':
            await saveExtractedSvg(host, payload);
            return true;
        case 'dialogram.png.extracted':
            await saveExtractedPng(host, payload);
            return true;
        case 'dialogram.table.extracted':
            await saveExtractedTable(host, payload);
            return true;
        case 'dialogram.svg.failed': {
            const reason = payload.reason as string | undefined;
            const format = payload.format === 'PNG' ? 'PNG' : 'SVG';
            void vscode.window.showWarningMessage(`Could not export the diagram as ${format}${reason ? `: ${reason}` : '.'}`);
            return true;
        }
        default:
            return false;
    }
}

/**
 * Save the SVG the webview extracted (diagram-client/src/svg-export.ts):
 * VS Code's own dialog, so it lands where the user's files land and on
 * whatever filesystem the workspace is on, defaulting beside the file the
 * diagram came from.
 */
async function saveExtractedSvg(host: DiagramExportHost, payload: { svg?: unknown; name?: unknown; elementCount?: unknown }): Promise<void> {
    if (typeof payload.svg !== 'string' || payload.svg.length === 0) {
        return;
    }
    const count = typeof payload.elementCount === 'number' ? ` (${payload.elementCount} elements)` : '';
    await saveExport(host, {
        bytes: Buffer.from(payload.svg, 'utf8'),
        name: payload.name,
        format: 'SVG',
        extension: 'svg',
        detail: count
    });
}

/**
 * Save a diagram surface's image (diagram-client svg-export-command.ts):
 * base64 PNG bytes, checked to be a PNG, through the same dialog as the SVG.
 */
async function saveExtractedPng(host: DiagramExportHost, payload: { data?: unknown; name?: unknown }): Promise<void> {
    if (typeof payload.data !== 'string' || payload.data.length === 0) {
        return;
    }
    const bytes = Buffer.from(payload.data, 'base64');
    if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) {
        void vscode.window.showWarningMessage('Could not export the diagram as PNG: the image is not a PNG.');
        return;
    }
    await saveExport(host, { bytes, name: payload.name, format: 'PNG', extension: 'png', detail: '' });
}

/** Save a table's rows, as the reader has them in order and filtered: CSV, through the same dialog. */
async function saveExtractedTable(host: DiagramExportHost, payload: { csv?: unknown; name?: unknown; rows?: unknown }): Promise<void> {
    if (typeof payload.csv !== 'string' || payload.csv.length === 0) {
        return;
    }
    await saveExport(host, {
        bytes: Buffer.from(payload.csv, 'utf8'),
        name: payload.name,
        format: 'CSV',
        extension: 'csv',
        detail: typeof payload.rows === 'number' ? ` (${payload.rows} ${payload.rows === 1 ? 'row' : 'rows'})` : ''
    });
}

/** Ask where, write, and offer to open or reveal what was written. */
async function saveExport(
    host: DiagramExportHost,
    file: { bytes: Uint8Array; name: unknown; format: 'SVG' | 'PNG' | 'CSV'; extension: string; detail: string }
): Promise<void> {
    const base = exportBaseName(file.name, host.documentUri);
    const source = vscode.Uri.parse(host.documentUri);
    const folder = host.folder ?? (source.scheme === 'file' ? path.dirname(source.fsPath) : undefined);
    const fileName = `${base}.${file.extension}`;

    const target = await vscode.window.showSaveDialog({
        title: file.format === 'CSV' ? 'Export table as CSV' : `Export diagram as ${file.format}`,
        defaultUri: folder ? vscode.Uri.file(path.join(folder, fileName)) : vscode.Uri.file(fileName),
        filters: { [file.format === 'CSV' ? 'CSV file' : `${file.format} image`]: [file.extension] },
        saveLabel: 'Export'
    });
    if (!target) {
        return;
    }
    try {
        await vscode.workspace.fs.writeFile(target, file.bytes);
    } catch (error) {
        void vscode.window.showErrorMessage(
            `Could not write ${target.fsPath}: ${error instanceof Error ? error.message : String(error)}`
        );
        return;
    }
    const open = 'Open';
    const reveal = 'Reveal in Explorer';
    const choice = await vscode.window.showInformationMessage(`Exported ${path.basename(target.fsPath)}${file.detail}.`, open, reveal);
    if (choice === open) {
        const column = openColumnFor(target, { default: true });
        await vscode.commands.executeCommand('vscode.open', ...(column === undefined ? [target] : [target, { viewColumn: column }]));
    } else if (choice === reveal) {
        await vscode.commands.executeCommand('revealInExplorer', target);
    }
}
