/**
 * One file open in VS Code, as far as its undo, its saves and what it tells an
 * extension go (read in VS Code 1.149).
 *
 * - An edit applied, a run of typing and each thing a save changes are a step
 *   of the file's one undo stack.
 * - A save first prepares the text (`onSave`), then writes it, then is told,
 *   with the document as it is by then and its dirty mark taken off. Each
 *   takes time, as long as `hold` says. A save asked for while one prepares
 *   is none: that one writes what is there. While one writes, it waits. A
 *   document with no unsaved change is not saved, but by File > Save.
 * - Every listener is handed the one event.
 */
import * as vscode from 'vscode';
import { readFileSync, writeFileSync } from 'node:fs';

type Change = { document: unknown; contentChanges: unknown[]; reason: number | undefined };
type Step = { before: string; after: string; typed?: boolean };

const aTurn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export class FakeTextEditor {
    readonly uri: vscode.Uri;
    readonly warnings: string[] = [];
    /** What a setting makes of the text when it is saved. */
    onSave: (text: string) => string = text => text;
    /** VS Code refuses the next edit applied. */
    refuseNext = false;
    /** What else happens between the change an edit makes and the answer to who applied it. */
    beforeAnswer?: () => void;
    /** How many saves were asked for. */
    savesAsked = 0;
    document = this.opened();

    private text: string;
    private version = 1;
    private savedVersion = 1;
    private toldDirty = false;
    private steps: Step[] = [];
    private at = 0;
    private saving: Promise<unknown> = Promise.resolve();
    private preparing = false;
    private readonly held: { prepare?: Promise<void>; write?: Promise<void> } = {};
    private readonly changed = new Set<(event: Change) => void>();
    private readonly saved = new Set<(document: unknown) => void>();
    private readonly restore: Array<() => void> = [];

    constructor(readonly file: string, start: string) {
        writeFileSync(file, start);
        this.text = start;
        this.uri = vscode.Uri.file(file);
        const put = (on: any, key: string, value: unknown): void => {
            const was = on[key];
            on[key] = value;
            this.restore.push(() => { on[key] = was; });
        };
        put(vscode.workspace, 'openTextDocument', async () => this.document);
        put(vscode.workspace, 'applyEdit', async (edit: any) => {
            await undefined;
            if (this.refuseNext) {
                this.refuseNext = false;
                return false;
            }
            const text = applied(this.text, edit.edits);
            if (text !== this.text) {
                this.step(text);
            }
            this.beforeAnswer?.();
            return true;
        });
        put(vscode.workspace, 'onDidChangeTextDocument', (listener: (event: Change) => void) => hear(this.changed, listener));
        put(vscode.workspace, 'onDidSaveTextDocument', (listener: (document: unknown) => void) => hear(this.saved, listener));
        put(vscode.WorkspaceEdit.prototype, 'set', function (this: any, _uri: unknown, edits: vscode.TextEdit[]) { this.edits = edits; });
        put(vscode.window, 'showWarningMessage', async (message: string) => { this.warnings.push(message); });
        put(vscode.window, 'activeTextEditor', undefined);
    }

    dispose(): void {
        this.restore.reverse().forEach(undo => undo());
    }

    get onDisk(): string {
        return readFileSync(this.file, 'utf8');
    }

    /** A reader types in a text editor of the file, and goes back to the diagram: the text becomes `to`. */
    type(to: string): void {
        const window = vscode.window as { activeTextEditor: unknown };
        window.activeTextEditor = { document: this.document };
        this.step(to, true);
        window.activeTextEditor = undefined;
    }

    /** Edit > Undo, and Edit > Redo: whether there was something to undo. */
    menuUndo(): boolean {
        const step = this.steps[this.at - 1];
        if (step) {
            this.at--;
            this.change(step.before, 1);
        }
        return !!step;
    }

    menuRedo(): boolean {
        const step = this.steps[this.at];
        if (step) {
            this.at++;
            this.change(step.after, 2);
        }
        return !!step;
    }

    /** The last two steps as one, as edits applied with no undo stop between them are. */
    joinSteps(): void {
        const last = this.steps.pop()!;
        this.steps[--this.at - 1].after = last.after;
    }

    /** Saves stop before they prepare the text, or before they write it, until the function returned is called. */
    hold(what: 'prepare' | 'write'): () => void {
        let release!: () => void;
        this.held[what] = new Promise(resolve => { release = resolve; });
        return () => {
            this.held[what] = undefined;
            release();
        };
    }

    /** File > Save: the document is saved even with no unsaved change, as VS Code's Save command forces it. */
    async saveAnyway(): Promise<boolean> {
        return this.save(true);
    }

    /** Every save asked for is over. */
    async idle(): Promise<void> {
        for (let saves: unknown; saves !== this.saving;) {
            saves = this.saving;
            await this.saving;
            await aTurn();
        }
    }

    /** The file watcher reported the file written by another program: the document is read again. */
    readAgain(): void {
        this.step(this.onDisk);
        this.savedVersion = this.version;
        this.toldDirty = false;
    }

    /**
     * The document closed, as VS Code closes one no text editor shows after
     * three minutes, and opened again: with its undo stack and its version,
     * or, where another program wrote `changed` meanwhile, without.
     */
    closeAndOpen(changed?: string): void {
        const { text } = this;
        this.document.getText = () => text;
        this.document = this.opened();
        if (changed !== undefined) {
            writeFileSync(this.file, changed);
            this.text = changed;
            this.version = this.savedVersion = 1;
            this.steps = [];
            this.at = 0;
        }
    }

    private opened() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const editor = this;
        return {
            get uri() { return editor.uri; },
            get version() { return editor.version; },
            get isDirty() { return editor.toldDirty; },
            get lineCount() { return editor.text.split('\n').length; },
            getText: () => editor.text,
            lineAt: (line: number) => ({ text: editor.text.split('\n')[line] ?? '' }),
            save: () => editor.save()
        };
    }

    private async save(force = false): Promise<boolean> {
        this.savesAsked++;
        if (this.preparing) {
            return false;
        }
        const save = this.saving.then(async () => {
            if (this.version === this.savedVersion && !force) {
                return true;
            }
            this.steps.forEach(step => { step.typed = false; });
            this.preparing = true;
            await aTurn();
            await this.held.prepare;
            const text = this.onSave(this.text);
            if (text !== this.text) {
                this.step(text);
            }
            this.preparing = false;
            const version = this.version;
            await aTurn();
            await this.held.write;
            writeFileSync(this.file, text);
            this.savedVersion = version;
            this.toldDirty = false;
            this.saved.forEach(listener => listener(this.document));
            return true;
        });
        this.saving = save;
        return save;
    }

    private step(after: string, typed = false): void {
        const last = this.steps[this.at - 1];
        this.steps.length = this.at;
        if (typed && last?.typed) {
            last.after = after;
        } else {
            this.steps.push({ before: this.text, after, typed });
            this.at++;
        }
        this.change(after);
    }

    private change(text: string, reason?: number): void {
        this.text = text;
        this.version++;
        this.toldDirty = true;
        const event = Object.freeze({ document: this.document, contentChanges: [{ text }], reason });
        this.changed.forEach(listener => listener(event));
    }
}

function hear<T>(listeners: Set<T>, listener: T): { dispose(): void } {
    listeners.add(listener);
    return { dispose: () => void listeners.delete(listener) };
}

/** `text` with `edits`, last first as a command sorts them, made in it. */
function applied(text: string, edits: vscode.TextEdit[]): string {
    const offset = (at: vscode.Position): number =>
        text.split('\n').slice(0, at.line).reduce((sum, line) => sum + line.length + 1, 0) + at.character;
    return edits.reduce((made, { range, newText }) => made.slice(0, offset(range.start)) + newText + made.slice(offset(range.end)), text);
}
