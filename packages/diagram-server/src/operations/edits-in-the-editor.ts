/**
 * The texts a file had in the editor since a diagram first edited it there,
 * each as a digest, with the diagram's edit that made it. They tell undo what
 * a save changed of an edit (a final newline, a format), and the host whether
 * VS Code's own undo took back a diagram's edit or a reader's typing.
 *
 * The host tells the changes and the saves (diagram-editor-provider.ts); where
 * nobody does, an edit is undone from the text it left alone. An edit its
 * producer writes on disk is in here once the document reads what it wrote
 * ({@link outOfBandText}), and so is its undo or redo put back in the
 * editor: a save the edit itself makes of either tells undo what it changed,
 * as for an edit made here. What any other save changes is somebody's edit,
 * unless a save of the same text was seen to change it so before: undo refuses
 * after it, and says so. VS Code's own undo of them is left to the reader, as
 * before.
 */
import * as vscode from 'vscode';
import type { CommandInTheEditor } from '../server/command-stack';
import { digestOf, sameText, textOnDiskNow } from './file-on-disk';

/** A `WeakRef`, which the library the platform compiles with does not name: the history keeps an edit, not this record. */
interface Weak<T extends object> {
    deref(): T | undefined;
}
const weak = <T extends object>(to: T): Weak<T> => new (globalThis as unknown as { WeakRef: new (to: T) => Weak<T> }).WeakRef(to);

interface State {
    digest: string;
    /** The document's version it came with. */
    version: number;
    /** The diagram's edit that made it. */
    by?: Weak<CommandInTheEditor>;
    /** The edit whose producer wrote it on disk, or whose undo or redo put it back here ({@link outOfBandText}). */
    outOfBand?: Weak<object>;
    /** It came while a text editor of the file was the active one: a reader's, and not a save's. */
    typed?: boolean;
    /** How many saves of it are under way. */
    saving?: number;
}

interface Trail {
    version: number;
    states: State[];
    /** Where in them the document is: an undo goes back, a redo forward. */
    at: number;
    /** What a save made of a text an edit left. */
    savedAs: Map<string, string>;
    /** The texts edits wrote out of band that the document does not read yet, each with its edit. */
    written: Map<string, Weak<object>>;
}

/**
 * By file, not by document: VS Code closes a document no text editor shows
 * after three minutes, and opens it again with its undo stack and version, or
 * from version 1 when the file changed meanwhile.
 */
const trails = new Map<string, Trail>();

/** Each key a reader types is one. */
const MOST_STATES = 5000;

function startAfresh(trail: Trail, doc: vscode.TextDocument): void {
    trail.version = doc.version;
    trail.states = [{ digest: digestOf(doc.getText()), version: doc.version }];
    trail.at = 0;
}

/** The trail of the file `doc` is a copy of, from the text it has now when it has none or lost track. */
function trailOf(doc: vscode.TextDocument): Trail {
    const trail = trails.get(String(doc.uri)) ?? { version: -1, states: [], at: 0, savedAs: new Map(), written: new Map() };
    trails.set(String(doc.uri), trail);
    if (trail.version !== doc.version) {
        startAfresh(trail, doc);
    }
    return trail;
}

/** Apply `edit`, the diagram's edit `by`, to `doc`. */
export async function applyInTheEditor(doc: vscode.TextDocument, edit: vscode.WorkspaceEdit, by: CommandInTheEditor): Promise<boolean> {
    const trail = trailOf(doc);
    const { version } = doc;
    const applied = await vscode.workspace.applyEdit(edit);
    // VS Code refuses an edit made for another version: the first change since is this one.
    const made = applied && trail.states.find(state => state.version > version);
    if (made) {
        made.by = weak(by);
    }
    return applied;
}

/**
 * `text` is what the edit `by` wrote out of band to the file `doc` is a copy
 * of, or puts back in `doc` for its undo or redo: the edit's, once the
 * document reads it. A save `by` makes of it then tells undo what the save
 * changed ({@link whileSaving}); a save made by anybody else does not.
 */
export function outOfBandText(doc: vscode.TextDocument, text: string, by: object): void {
    const trail = trailOf(doc);
    const digest = digestOf(text);
    const state = trail.states[trail.at];
    if (state.digest === digest) {
        state.outOfBand = weak(by);
    } else {
        trail.written.set(digest, weak(by));
    }
}

/** Run `save`: what it changes of the text `doc` has now is nobody's edit. With `by`, only where that edit made the text. */
export async function whileSaving(doc: vscode.TextDocument, save: () => unknown, by?: object): Promise<void> {
    const trail = trails.get(String(doc.uri));
    const state = trail?.states[trail.at];
    if (!trail || !state || (by && state.by?.deref() !== by && state.outOfBand?.deref() !== by)) {
        await save();
        return;
    }
    state.saving = (state.saving ?? 0) + 1;
    try {
        await save();
    } finally {
        state.saving--;
    }
}

/** A diagram's edit that VS Code took back or made again; without `edit`, one no history has any more. */
export interface EditorUndo {
    edit?: CommandInTheEditor;
    /** Somebody saves it already. */
    saved?: boolean;
}

/** Every provider of a host hears VS Code and tells the same event: it is one change. */
const told = new WeakMap<vscode.TextDocumentChangeEvent, EditorUndo | undefined>();

/** A document changed: the diagram's edit that VS Code's own undo or redo took back or made again, if that is what it did. */
export function documentChanged(event: vscode.TextDocumentChangeEvent): EditorUndo | undefined {
    if (!told.has(event)) {
        told.set(event, take(event));
    }
    return told.get(event);
}

function take({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): EditorUndo | undefined {
    const trail = trails.get(String(document.uri));
    if (!trail || contentChanges.length === 0) {
        return undefined;
    }
    if (document.version <= trail.version) {
        startAfresh(trail, document);
        return undefined;
    }
    trail.version = document.version;
    const digest = digestOf(document.getText());
    if (reason === undefined) {
        const typed = vscode.window.activeTextEditor?.document === document;
        const outOfBand = trail.written.get(digest);
        trail.written.delete(digest);
        trail.states.splice(trail.at + 1, trail.states.length, { digest, version: document.version, typed, outOfBand });
        if (trail.states.length > MOST_STATES) {
            trail.states.shift();
        }
        trail.at = trail.states.length - 1;
        return undefined;
    }
    // VS Code says that it is an undo, not of what: it goes back to the nearest
    // state that read so. An edit a diagram applies is a step of its own there.
    // One that goes back further took a reader's typing with it, and is the reader's.
    const step = reason === vscode.TextDocumentChangeReason.Undo ? -1 : 1;
    const from = trail.at;
    let to = from + step;
    while (trail.states[to] && trail.states[to].digest !== digest) {
        to += step;
    }
    if (!trail.states[to]) {
        startAfresh(trail, document);
        return undefined;
    }
    trail.at = to;
    const made = to === from + step ? trail.states[Math.max(from, to)].by : undefined;
    return made && { edit: made.deref() };
}

/**
 * `doc` was saved. The file says what was written, and not the document: VS
 * Code tells a save once the write is over, and what was typed or edited in
 * another tab meanwhile is in the document by then. A file that holds none of
 * the texts the document had tells nothing, and undo refuses.
 */
export function documentSaved(doc: vscode.TextDocument): void {
    const trail = trails.get(String(doc.uri));
    if (!trail?.states.some(state => state.saving)) {
        return;
    }
    const onDisk = textOnDiskNow(doc.uri);
    const saved = onDisk === undefined ? -1 : trail.states.map(state => state.digest).lastIndexOf(digestOf(onDisk));
    let left = saved;
    while (left > 0 && !trail.states[left].by && !trail.states[left].typed && !trail.states[left].saving) {
        left--;
    }
    // The save may be of an edit below: VS Code saves once for all that is edited while it prepares one.
    if (left !== saved && trail.states.slice(0, left + 1).some(state => state.saving)) {
        trail.savedAs.set(trail.states[left].digest, trail.states[saved].digest);
    }
}

/** Whether `doc` reads `text`, or what the save of that made of it. */
export function readsAsLeft(doc: vscode.TextDocument, text: string): boolean {
    return sameText(doc.getText(), text) || trails.get(String(doc.uri))?.savedAs.get(digestOf(text)) === digestOf(doc.getText());
}
