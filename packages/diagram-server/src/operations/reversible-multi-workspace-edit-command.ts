import * as vscode from 'vscode';
import type { CommandThatMayChangeNothing, CommandThatMayRefuse } from '../server/command-stack';
import type { ApplyPhase } from './reversible-workspace-edit-command';
import type { CommandThatWritesOutOfBand, OutOfBandWrite } from '../server/out-of-band-writes';
import { outOfBandText, readsAsLeft, whileSaving } from './edits-in-the-editor';
import { fileTheCopyLags, forTheEditor, messageOf, sameOnDisk, writeOnDisk } from './file-on-disk';

/** Put back the files `written`, last written first, each as it `was`: as far as each can be written. */
async function putBackOnDisk(written: Array<{ uri: vscode.Uri; was: string }>): Promise<void> {
    for (const { uri, was } of [...written].reverse()) {
        try {
            await writeOnDisk(uri, was);
        } catch {
            // As it can be: the warning that follows says the whole was not done.
        }
    }
}

/**
 * The edits a command applies, by file; nothing (or an empty list) when there
 * is nothing to write: refused, cancelled, nothing to do. A command given
 * nothing changed nothing and leaves no entry on the undo stack: return
 * nothing only when nothing has been written.
 */
export type ComputeMultiTextEdits = () => Promise<Array<{ uri: vscode.Uri; edits: vscode.TextEdit[] }> | undefined>;

export interface ReversibleMultiWorkspaceEditCommandOptions {
    label: string;
    computeEdits: ComputeMultiTextEdits;
    /** Optional hook invoked after a successful execute/undo/redo. */
    afterApply?: (phase: ApplyPhase) => void | Promise<void>;
    /**
     * Snapshots for an op that wrote the files ITSELF, consulted after the
     * (then no-op) edit is applied.
     *
     * An op that rewrites source out of band leaves nothing for `applyEdit` to
     * do and nothing for it to observe: the before text is gone by the time
     * this command runs, and the after text has to be read from disk rather
     * than from a document VS Code reconciles asynchronously. The single-URI
     * command solves this with `_sourceBeforeText`/`_sourceAfterText`; this is
     * the same idea for several files at once, typed rather than stashed on
     * the instance.
     *
     * Returning `undefined` (or an empty list) leaves the computed snapshots in
     * place, so an ordinary edit is unaffected.
     */
    outOfBandSnapshots?: () => Array<{ uri: vscode.Uri; beforeText: string; afterText: string }> | undefined;
}

function fullDocumentRange(doc: vscode.TextDocument): vscode.Range {
    if (doc.lineCount <= 0) {
        return new vscode.Range(0, 0, 0, 0);
    }
    const lastLine = doc.lineCount - 1;
    const lastText = doc.lineAt(lastLine).text;
    return new vscode.Range(0, 0, lastLine, lastText.length);
}

function sortEditsDescending(edits: vscode.TextEdit[]): vscode.TextEdit[] {
    return [...edits].sort((a, b) => {
        if (a.range.start.line !== b.range.start.line) {
            return b.range.start.line - a.range.start.line;
        }
        return b.range.start.character - a.range.start.character;
    });
}

type Snapshot = {
    uri: vscode.Uri;
    beforeText: string;
    afterText: string;
};

export class ReversibleMultiWorkspaceEditCommand implements CommandThatMayChangeNothing, CommandThatMayRefuse, CommandThatWritesOutOfBand {
    private snapshots: Snapshot[] | undefined;
    private unchanged = false;
    private refusedLast = false;
    /** Why the last execute, kept, has nothing to undo: said when its undo or redo is asked. */
    private cannot: string | undefined;
    /** The files the last execute had its producer write, as it left them. */
    private writtenOutOfBand: OutOfBandWrite[] = [];
    /** The files the last undo or redo put back in the editor, and saved. */
    private savedInTheEditor: string[] = [];

    constructor(private readonly options: ReversibleMultiWorkspaceEditCommandOptions) {}

    async execute(): Promise<void> {
        this.unchanged = false;
        this.cannot = undefined;
        this.savedInTheEditor = [];
        const plan = await this.options.computeEdits();
        // The files the producer changed, read back where it wrote them: on
        // disk whatever becomes of the edits below, files named with none
        // and edits VS Code refuses included. What the host is told to
        // reload from (see out-of-band-writes.ts).
        this.writtenOutOfBand = (this.options.outOfBandSnapshots?.() ?? [])
            .filter(s => s.beforeText !== s.afterText)
            .map(s => ({ uri: s.uri.toString(), text: s.afterText }));
        if (!plan || plan.length === 0) {
            this.snapshots = undefined;
            this.unchanged = true;
            return;
        }
        if (plan.every(p => !p.edits || p.edits.length === 0)) {
            // Files named with no edit for them: what an op that wrote them
            // itself returns, as well as one that wrote nothing. Which is not
            // known, so it is not counted as nothing.
            this.snapshots = undefined;
            this.cannot = 'what it changed is not known';
            return;
        }

        // De-dupe URIs and merge edits.
        const byUri = new Map<string, { uri: vscode.Uri; edits: vscode.TextEdit[] }>();
        for (const p of plan) {
            if (!p.edits || p.edits.length === 0) continue;
            const key = p.uri.toString();
            const existing = byUri.get(key);
            if (existing) {
                existing.edits.push(...p.edits);
            } else {
                byUri.set(key, { uri: p.uri, edits: [...p.edits] });
            }
        }

        const entries = [...byUri.values()];
        if (entries.length === 0) {
            this.snapshots = undefined;
            return;
        }

        // Capture before snapshots.
        const beforeSnapshots: Array<{ uri: vscode.Uri; beforeText: string }> = [];
        for (const e of entries) {
            const doc = await vscode.workspace.openTextDocument(e.uri);
            beforeSnapshots.push({ uri: e.uri, beforeText: doc.getText() });
        }

        const workspaceEdit = new vscode.WorkspaceEdit();
        for (const e of entries) {
            const sorted = sortEditsDescending(e.edits);
            workspaceEdit.set(e.uri, sorted);
        }

        const applied = await vscode.workspace.applyEdit(workspaceEdit);
        const override = this.options.outOfBandSnapshots?.() ?? [];
        // What its producer wrote is made whatever VS Code does with the
        // edits applied after it, which it refuses where the editor read a
        // file again first: it is undone from the files, the copies catching up.
        if (!applied && override.length === 0) {
            this.snapshots = undefined;
            this.cannot = 'VS Code refused the edit when it was made';
            return;
        }

        const snapshots: Snapshot[] = [];
        for (const s of beforeSnapshots) {
            const afterDoc = await vscode.workspace.openTextDocument(s.uri);
            snapshots.push({ uri: s.uri, beforeText: s.beforeText, afterText: afterDoc.getText() });
        }

        this.snapshots = override.length > 0 ? override : snapshots;
        // The files as they were written, read where they were written: the
        // same text before and after in each is an op that wrote nothing,
        // when they are every file it edited. A file edited here that they
        // do not name may have changed, so the command is kept.
        const named = new Set(override.map(s => s.uri.toString()));
        this.unchanged = override.length > 0
            && override.every(s => s.beforeText === s.afterText)
            && entries.every(e => named.has(e.uri.toString()));
        await this.options.afterApply?.('execute');
    }

    /**
     * The files the last execute had its producer write, as they were read
     * back, or the last undo or redo wrote on disk; none for edits applied
     * in the editor.
     */
    outOfBandWrites(): readonly OutOfBandWrite[] {
        return this.writtenOutOfBand;
    }

    /** The files the last undo or redo put back in the editor, and saved. */
    writtenInTheEditor(): readonly string[] {
        return this.savedInTheEditor;
    }

    async undo(): Promise<void> {
        await this.putBack('undo');
    }

    async redo(): Promise<void> {
        await this.putBack('redo');
    }

    /**
     * Undo (or redo) the edit in every file: each, as the edit left (found)
     * it, given the text it found (left). A file is the editor's copy, given
     * the text and saved; or, where that copy lags the file on disk (a write
     * made out of band that no file watcher reported, see file-on-disk.ts),
     * the file on disk, written there and told to the host as a write out of
     * band. One file as neither refuses the whole, with a word to the user.
     */
    private async putBack(phase: 'undo' | 'redo'): Promise<void> {
        this.refusedLast = false;
        this.writtenOutOfBand = [];
        this.savedInTheEditor = [];
        if (!this.snapshots || this.snapshots.length === 0) {
            if (this.cannot) {
                this.refusedLast = true;
                void vscode.window.showWarningMessage(`Cannot ${phase} '${this.options.label}': ${this.cannot}.`);
            }
            return;
        }

        const files: Array<{ uri: vscode.Uri; doc: vscode.TextDocument; to: string; onDisk: string | undefined }> = [];
        for (const s of this.snapshots) {
            const [from, to] = phase === 'undo' ? [s.afterText, s.beforeText] : [s.beforeText, s.afterText];
            const doc = await vscode.workspace.openTextDocument(s.uri);
            const onDisk = await fileTheCopyLags(s.uri, doc);
            if (onDisk !== undefined ? !sameOnDisk(onDisk, from) : !readsAsLeft(doc, from)) {
                this.refusedLast = true;
                void vscode.window.showWarningMessage(
                    `Cannot ${phase} '${this.options.label}' because a document changed outside the diagram.`
                );
                return;
            }
            files.push({ uri: s.uri, doc, to, onDisk });
        }

        // On disk first: a write that fails, or the editor's edit refused
        // after, puts back the files written before it, and nothing is done.
        const written: Array<{ uri: vscode.Uri; was: string }> = [];
        for (const file of files) {
            if (file.onDisk === undefined) {
                continue;
            }
            try {
                await writeOnDisk(file.uri, file.to);
                written.push({ uri: file.uri, was: file.onDisk });
            } catch (error) {
                await putBackOnDisk(written);
                this.refusedLast = true;
                void vscode.window.showWarningMessage(
                    `Cannot ${phase} '${this.options.label}': ${file.uri.fsPath} could not be written (${messageOf(error)}).`
                );
                return;
            }
        }

        // The copies in one edit VS Code may refuse whole; then saved, the
        // diagram being read from disk, and its save reloading it.
        const inTheEditor = files.filter(file => file.onDisk === undefined);
        if (inTheEditor.length > 0) {
            const workspaceEdit = new vscode.WorkspaceEdit();
            for (const file of inTheEditor) {
                workspaceEdit.set(file.uri, [new vscode.TextEdit(fullDocumentRange(file.doc), forTheEditor(file.to))]);
                outOfBandText(file.doc, file.to, this);
            }
            if (!await vscode.workspace.applyEdit(workspaceEdit)) {
                await putBackOnDisk(written);
                this.refusedLast = true;
                void vscode.window.showWarningMessage(`Cannot ${phase} '${this.options.label}': VS Code refused the edit.`);
                return;
            }
            for (const file of inTheEditor) {
                if (file.doc.isDirty) {
                    await whileSaving(file.doc, () => file.doc.save(), this);
                }
            }
        }

        this.writtenOutOfBand = files.filter(file => file.onDisk !== undefined).map(file => ({ uri: file.uri.toString(), text: file.to }));
        this.savedInTheEditor = inTheEditor.map(file => file.uri.toString());
        await this.options.afterApply?.(phase);
    }

    /** Also one kept with nothing to undo: its undo says why, and it stays the edit to undo. */
    canUndo(): boolean {
        return (!!this.snapshots && this.snapshots.length > 0) || this.cannot !== undefined;
    }

    /**
     * Whether the last execute changed nothing: no file to edit, or the
     * snapshots its handler took after writing (`outOfBandSnapshots`) have
     * the text before in every file. Files named with no edit, and an edit
     * VS Code refused to apply with no snapshots, are not counted: what was
     * written out of band is not known.
     */
    changedNothing(): boolean {
        return this.unchanged;
    }

    /** Whether the last undo or redo did nothing: a document had changed outside the diagram, the edit or a write was refused, or it had nothing to undo (it said so each time). */
    refused(): boolean {
        return this.refusedLast;
    }
}
