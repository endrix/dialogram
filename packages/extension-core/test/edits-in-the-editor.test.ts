/**
 * Undo of the edits a diagram makes in the editor (edits-in-the-editor.ts,
 * the command, its stack and the host's listeners together), for a made
 * product whose text is one number a line and whose edits add a line and save.
 *
 * An edit stays undoable when its save changes the text (a final newline, a
 * format), and VS Code's own undo of it is saved and moves it in the
 * diagram's history. Somebody else's edit still makes undo refuse. So does an
 * edit its producer writes on disk, alone or with other files, after the
 * saves its undo and redo make change the text; a save somebody else makes
 * of it makes undo refuse, and say so. All of it in a host of one product and
 * of three: each has a provider that hears VS Code, and there is one record
 * of the file.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { Command } from '@eclipse-glsp/server';
import { CompoundCommandThatMayChangeNothing, WorkflowCommandStack } from '@dialogram/diagram-server/server/command-stack';
import { ReversibleWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { ReversibleMultiWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-multi-workspace-edit-command';
import { FakeTextEditor } from './fake-text-editor';

vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {},
    GlspVscodeConnector: class {}
}));

const { WorkflowEditorProvider } = await import('../src/extension/diagram/diagram-editor-provider');

const finalNewline = (text: string): string => (text.endsWith('\n') ? text : `${text}\n`);
const REFUSED = "Cannot undo 'Add' because the document changed outside the diagram.";
/** The same, said by an edit of several files. */
const REFUSED_FILES = "Cannot undo 'Add' because a document changed outside the diagram.";

let dir: string;
let editor: FakeTextEditor;
let products = 1;
/** The host's providers, and the one that shows the file. */
let providers: any[];
let provider: any;

/** The file open in VS Code with the text `start`, and in one diagram, of the last product. */
function open(start: string, onSave: (text: string) => string = text => text): void {
    editor?.dispose();
    editor = new FakeTextEditor(path.join(dir, 'net.src'), start);
    editor.onSave = onSave;
    const connector = { dispatchAction: () => undefined };
    providers = Array.from({ length: products }, () => new WorkflowEditorProvider({ subscriptions: [] } as any, connector as any, {} as any));
    provider = providers[products - 1];
    provider.trackEditor(editor.uri, 'left');
}

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'editor-edits-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
    editor.dispose();
    (editor as unknown) = undefined;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
});

/** A diagram's history, as a session of it has one. */
function history(): WorkflowCommandStack {
    const stack = new WorkflowCommandStack();
    (stack as any).logger = { error: (...args: unknown[]) => { throw new Error(args.map(String).join(' ')); } };
    return stack;
}

/** The product's edit: `line` after the last line of the text, and a save. It asks something first, when `first` says what happens meanwhile. */
function add(line: string, first?: () => unknown): ReversibleWorkspaceEditCommand {
    return new ReversibleWorkspaceEditCommand({
        label: 'Add',
        uri: editor.uri,
        computeEdits: async () => {
            await first?.();
            const lines = editor.document.getText().split('\n');
            const last = lines.length - 1;
            const end = lines[last].length;
            return [new vscode.TextEdit(new vscode.Range(last, end, last, end), lines[last] === '' ? `${line}\n` : `\n${line}`)];
        },
        afterApply: async phase => {
            if (phase === 'execute') {
                await editor.document.save();
            }
        }
    });
}

/** An edit its producer writes on disk: the file becomes `text`. With `readAtOnce`, the document reads it before the edit is over. */
function produce(text: string, afterApply?: () => Promise<void>, readAtOnce = false): ReversibleWorkspaceEditCommand {
    const command: any = new ReversibleWorkspaceEditCommand({
        label: 'Add',
        uri: editor.uri,
        computeEdits: async () => {
            writeFileSync(editor.file, text);
            if (readAtOnce) {
                editor.readAgain();
            }
            command._sourceAfterText = text;
            return [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')];
        },
        afterApply
    });
    return command;
}

/** The same, told as an edit of several files, as a product's producer writes one. */
function produceFiles(text: string, readAtOnce = false): ReversibleMultiWorkspaceEditCommand {
    let snapshots: Array<{ uri: vscode.Uri; beforeText: string; afterText: string }> = [];
    return new ReversibleMultiWorkspaceEditCommand({
        label: 'Add',
        outOfBandSnapshots: () => snapshots,
        computeEdits: async () => {
            const beforeText = editor.onDisk;
            writeFileSync(editor.file, text);
            if (readAtOnce) {
                editor.readAgain();
            }
            snapshots = [{ uri: editor.uri, beforeText, afterText: text }];
            return [{ uri: editor.uri, edits: [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')] }];
        }
    });
}

/** The product's edit as an edit of several files, made in the editor: `line` after the last line. */
function addFiles(line: string): ReversibleMultiWorkspaceEditCommand {
    return new ReversibleMultiWorkspaceEditCommand({
        label: 'Add',
        computeEdits: async () => {
            const lines = editor.document.getText().split('\n');
            const last = lines.length - 1;
            const end = lines[last].length;
            return [{ uri: editor.uri, edits: [new vscode.TextEdit(new vscode.Range(last, end, last, end), lines[last] === '' ? `${line}\n` : `\n${line}`)] }];
        }
    });
}

/** Somebody else's edit of the file, applied with the diagram active (another command, an extension): the text becomes `to`. */
async function othersEdit(to: string): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    const lines = editor.document.getText().split('\n');
    edit.set(editor.uri, [new vscode.TextEdit(new vscode.Range(0, 0, lines.length - 1, lines[lines.length - 1].length), to)]);
    await vscode.workspace.applyEdit(edit);
}

const texts = (): [string, string] => [editor.document.getText(), editor.onDisk];
const undoes = (stack: WorkflowCommandStack): [boolean, boolean] => [stack.canUndo(), stack.canRedo()];

/** A sequence of random numbers, the same each time for a seed (mulberry32). */
function random(seed: number): (below: number) => number {
    let state = seed;
    return below => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
    };
}

describe.each([1, 3])('in a host of %i', count => {
    beforeEach(() => {
        products = count;
    });

    describe('an edit whose save changes the text', () => {
        it('is undone and redone, and so is the one before it: a final newline', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            await stack.execute(add('2'));
            expect(editor.onDisk).toBe('a\n1\n2\n');
            await stack.undo();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            await stack.redo();
            await stack.redo();
            expect(texts()).toEqual(['a\n1\n2\n', 'a\n1\n2\n']);
            await stack.undo();
            await stack.undo();
            expect(editor.warnings).toEqual([]);
            expect(undoes(stack)).toEqual([false, true]);
        });

        it('is undone and redone when the save formats it', async () => {
            open('a\n', text => text.replace(/^(\d+)$/gm, '    $1'));
            const stack = history();
            await stack.execute(add('1'));
            expect(editor.onDisk).toBe('a\n    1\n');
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
            await stack.redo();
            expect(editor.onDisk).toBe('a\n    1\n');
            expect(editor.warnings).toEqual([]);
        });

        it('is not undone over an edit somebody made after the save', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            editor.type('a\n1\nmine\n');
            await stack.undo();
            expect(texts()).toEqual(['a\n1\nmine\n', 'a\n1\n']);
            expect(editor.warnings).toEqual([REFUSED]);
            expect(stack.canUndo()).toBe(true);
        });

        it('is undone as the edit left it too, once Edit > Undo took off what the save added', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            editor.menuUndo();
            expect(editor.document.getText()).toBe('a\n1');
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            expect(editor.warnings).toEqual([]);
        });

        it('is not undone over a letter typed while the save was being prepared', async () => {
            open('a', finalNewline);
            const stack = history();
            const release = editor.hold('prepare');
            const executed = stack.execute(add('1'));
            await vi.waitFor(() => expect(editor.document.getText()).toBe('a\n1'));
            editor.type('a\n1x');
            release();
            await executed;
            expect(texts()).toEqual(['a\n1x\n', 'a\n1x\n']);
            await stack.undo();
            expect(texts()).toEqual(['a\n1x\n', 'a\n1x\n']);
            expect(editor.warnings).toEqual([REFUSED]);
        });

        it('does not take in an edit typed while the save was being written', async () => {
            open('a', finalNewline);
            const stack = history();
            const release = editor.hold('write');
            const executed = stack.execute(add('1'));
            await vi.waitFor(() => expect(editor.document.getText()).toBe('a\n1\n'));
            editor.type('a\n1\nmine\n');
            release();
            await executed;
            // What was saved is the edit's, and the document is not that.
            expect(texts()).toEqual(['a\n1\nmine\n', 'a\n1\n']);
            editor.type('a\n1\nmine too\n');
            await stack.undo();
            expect(editor.warnings).toEqual([REFUSED]);
            expect(editor.document.getText()).toBe('a\n1\nmine too\n');
            editor.menuUndo();
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
        });

        it.each([['prepared', 'a\n1', 'a\n1\n2'], ['written', 'a\n1\n', 'a\n1\n2\n'], ['over', 'a\n1\n', 'a\n1\n2\n']])(
            'is undone in its own tab after the other tab\'s, made when its save was being %s', async (when, one, both) => {
                open('a', finalNewline);
                provider.trackEditor(editor.uri, 'right');
                const [left, right] = [history(), history()];
                const release = when === 'over' ? () => undefined : editor.hold(when === 'prepared' ? 'prepare' : 'write');
                const first = left.execute(add('1'));
                await (when === 'over' ? first : vi.waitFor(() => expect(editor.document.getText()).toBe(one)));
                const second = right.execute(add('2'));
                await vi.waitFor(() => expect(editor.document.getText()).toBe(both));
                await new Promise(resolve => setTimeout(resolve, 5));
                release();
                await Promise.all([first, second]);

                expect(editor.onDisk).toBe('a\n1\n2\n');
                await left.undo();
                expect(editor.warnings).toEqual([REFUSED]);
                await right.undo();
                expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
                await left.undo();
                expect(texts()).toEqual(['a\n', 'a\n']);
                expect(editor.warnings).toHaveLength(1);
            });

        it('is undone in its own tab after the other tab\'s, whose save is the first of both', async () => {
            open('a', finalNewline);
            const [left, right] = [history(), history()];
            const unsaved = add('1');
            (unsaved as any).options.afterApply = undefined;
            await left.execute(unsaved);
            await right.execute(add('2'));
            expect(editor.onDisk).toBe('a\n1\n2\n');
            await right.undo();
            await left.undo();
            expect(editor.onDisk).toBe('a\n');
            expect(editor.warnings).toEqual([]);
        });
    });

    describe('an edit whose text takes a while to compute', () => {
        const theirs: Array<[string, () => unknown]> = [
            ['was typed', () => editor.type('a\nmine\n')],
            ['another tab made', () => history().execute(add('mine'))],
            ['was typed in the document, closed and opened again', () => { editor.closeAndOpen(); editor.type('a\nmine\n'); }]
        ];
        it.each(theirs)('is undone to what %s meanwhile', async (_what, meanwhile) => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1', meanwhile));
            expect(editor.onDisk).toBe('a\nmine\n1\n');
            await stack.undo();
            expect(texts()).toEqual(['a\nmine\n', 'a\nmine\n']);
            expect(editor.warnings).toEqual([]);
        });
    });

    describe('an edit of a document VS Code closed since, and opened again', () => {
        it('is undone, and VS Code\'s undo of it heard', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            editor.closeAndOpen();
            await stack.execute(add('2'));
            editor.closeAndOpen();
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(undoes(stack)).toEqual([true, true]);
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
            expect(editor.warnings).toEqual([]);
        });

        it('is not, when another program wrote the file meanwhile, until the file is as it was', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            editor.closeAndOpen('theirs\n');
            await stack.undo();
            expect(editor.warnings).toEqual([REFUSED]);
            editor.type('theirs\nx');
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['theirs\n', 'theirs\n']);
            editor.closeAndOpen('a\n1\n');
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
        });

        it('is not what a reader typed and undid there, when another program had put the file back', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            editor.closeAndOpen('a\n');
            editor.type('a\n1\n');
            editor.menuUndo();
            editor.menuRedo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\n', 'a\n']);
        });
    });

    describe('VS Code\'s own undo of a diagram\'s edit', () => {
        it('is saved, and the edit is then the one to redo; its redo, the one to undo', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            await stack.execute(add('2'));
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, true]);
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n');
            expect(undoes(stack)).toEqual([false, true]);
            editor.menuRedo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(undoes(stack)).toEqual([true, true]);
            await stack.undo();
            await stack.redo();
            await stack.redo();
            expect(editor.onDisk).toBe('a\n1\n2\n');
            expect(editor.warnings).toEqual([]);
        });

        it('after the diagram\'s undo brings the edit back, saved and undoable', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            await stack.undo();
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(undoes(stack)).toEqual([true, false]);
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
            expect(editor.warnings).toEqual([]);
        });

        it('undoes first what the save changed, which is neither saved nor the edit; then the edit', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, false]);
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n', 'a\n']);
            expect(undoes(stack)).toEqual([false, true]);
            await stack.redo();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(editor.warnings).toEqual([]);
        });

        it('moves the edit in the tab that made it', async () => {
            open('a\n');
            provider.trackEditor(editor.uri, 'right');
            const [left, right] = [history(), history()];
            await left.execute(add('1'));
            await right.execute(add('2'));
            editor.menuUndo();
            await editor.idle();
            expect([undoes(left), undoes(right)]).toEqual([[true, false], [false, true]]);
            await left.undo();
            expect(editor.onDisk).toBe('a\n');
            expect(editor.warnings).toEqual([]);
        });

        it.each(['prepare', 'write'] as const)('while its save has yet to %s leaves it the one to redo', async what => {
            open('a\n');
            const stack = history();
            const release = editor.hold(what);
            const executed = stack.execute(add('1'));
            await vi.waitFor(() => expect(editor.document.getText()).toBe('a\n1\n'));
            editor.menuUndo();
            release();
            await executed;
            await editor.idle();
            expect(editor.onDisk).toBe('a\n');
            expect(undoes(stack)).toEqual([false, true]);
            await stack.redo();
            expect(editor.onDisk).toBe('a\n1\n');
        });

        it('moves a compound once all its edits are undone', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(new CompoundCommandThatMayChangeNothing([add('1'), add('2')]));
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(undoes(stack)).toEqual([true, false]);
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n');
            expect(undoes(stack)).toEqual([false, true]);
        });

        it('is saved once, whichever products show the file, and moves the edit where it was made', async () => {
            open('a\n');
            providers.forEach((each, i) => each.trackEditor(editor.uri, `of ${i}`));
            const stack = history();
            await stack.execute(add('1'));
            provider.untrackEditor('left');
            const asked = editor.savesAsked;
            editor.menuUndo();
            await editor.idle();
            expect(editor.savesAsked).toBe(asked + 1);
            expect(editor.onDisk).toBe('a\n');
            expect(undoes(stack)).toEqual([false, true]);
        });

        it('is left to the reader when no diagram shows the file', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            provider.untrackEditor('left');
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, false]);
        });

        it('is saved for a file a diagram shows in place', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            provider.untrackEditor('left');
            provider.trackEditor(vscode.Uri.file(path.join(dir, 'top.src')), 'top');
            provider.setRefreshContextForClient('top', { shownSourceUri: editor.uri.toString() });
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\n');
            expect(undoes(stack)).toEqual([false, true]);
        });
    });

    describe('VS Code\'s undo of text a reader typed', () => {
        it('is not saved, nor taken for the diagram\'s edit below it', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            editor.type('a\n1\nx');
            editor.type('a\n1\nxy');
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, false]);
            editor.menuRedo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\nxy', 'a\n1\n']);
        });

        it('is not saved even where it goes between the very texts of the diagram\'s edit', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            // The reader deletes by hand the line the diagram added.
            editor.type('a\n');
            editor.menuUndo();
            await editor.idle();
            editor.menuRedo();
            await editor.idle();
            expect(texts()).toEqual(['a\n', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, false]);
        });

        it('is not saved when one undo takes back the diagram\'s edit with it', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            editor.type('a\n1\nx\n');
            await stack.execute(add('2'));
            editor.joinSteps();
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\nx\n2\n']);
            expect(undoes(stack)).toEqual([true, false]);
        });

        it('is not saved when VS Code told it before it answered that the diagram\'s edit is made', async () => {
            open('a\n');
            editor.beforeAnswer = () => editor.type('a\n1\nx\n');
            const unsaved = add('1');
            (unsaved as any).options.afterApply = undefined;
            await history().execute(unsaved);
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n1\n', 'a\n']);
        });

        it('is not saved when it was typed before the diagram edited the file', async () => {
            open('a\n');
            editor.type('a\nb\n');
            await editor.document.save();
            const stack = history();
            await stack.execute(add('1'));
            editor.menuUndo();
            await editor.idle();
            expect(editor.onDisk).toBe('a\nb\n');
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n', 'a\nb\n']);
        });
    });

    describe('an edit its producer wrote on disk', () => {
        it('is undone and saved by the diagram, and VS Code\'s own undo left to the reader', async () => {
            open('a\n', finalNewline);
            const stack = history();
            await stack.execute(produce('a\n1'));
            editor.readAgain();
            editor.menuUndo();
            await editor.idle();
            expect(texts()).toEqual(['a\n', 'a\n1']);
            expect(undoes(stack)).toEqual([true, false]);
            editor.menuRedo();
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            // The redo is saved with a final newline, which undo knows of.
            await stack.redo();
            expect(editor.onDisk).toBe('a\n1\n');
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            expect(editor.warnings).toEqual([]);
        });

        it.each([['alone', produce], ['with others', produceFiles]] as const)(
            'is undone, and redone and undone again, after the saves of its undo and redo add a final newline: %s', async (_how, made) => {
                open('a', finalNewline);
                const stack = history();
                await stack.execute(made('a\n1'));
                editor.readAgain();
                await stack.undo();
                expect(texts()).toEqual(['a\n', 'a\n']);
                await stack.redo();
                expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
                await stack.undo();
                expect(texts()).toEqual(['a\n', 'a\n']);
                expect(editor.warnings).toEqual([]);
            });

        const format = (text: string): string => text.replace(/^(\d+)$/gm, '    $1');
        it.each([
            ['adds a final newline', 'alone', 'a', finalNewline, 'a\n1', 'a\n1\n'],
            ['adds a final newline', 'with others', 'a', finalNewline, 'a\n1', 'a\n1\n'],
            ['formats it', 'alone', 'a\n', format, 'a\n1\n', 'a\n    1\n'],
            ['formats it', 'with others', 'a\n', format, 'a\n1\n', 'a\n    1\n']
        ] as const)('is not undone after a save somebody else makes, which %s, and says so: %s', async (_what, how, start, onSave, wrote, saved) => {
            open(start, onSave);
            const stack = history();
            await stack.execute(how === 'alone' ? produce(wrote) : produceFiles(wrote));
            editor.readAgain();
            await editor.saveAnyway();
            expect(editor.onDisk).toBe(saved);
            await stack.undo();
            expect(texts()).toEqual([saved, saved]);
            expect(editor.warnings).toEqual([how === 'alone' ? REFUSED : REFUSED_FILES]);
        });

        it('is not undone over an edit somebody made after its redo\'s save, and says so', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(produce('a\n1'));
            editor.readAgain();
            await stack.undo();
            await stack.redo();
            editor.type('a\n1\nmine\n');
            await stack.undo();
            expect(texts()).toEqual(['a\n1\nmine\n', 'a\n1\n']);
            expect(editor.warnings).toEqual([REFUSED]);
        });

        it('is not undone after a save made in a text editor of the file, whose changes are the reader\'s, and says so', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(produce('a\n1'));
            editor.readAgain();
            const window = vscode.window as { activeTextEditor: unknown };
            window.activeTextEditor = { document: editor.document };
            await editor.saveAnyway();
            window.activeTextEditor = undefined;
            await stack.undo();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            expect(editor.warnings).toEqual([REFUSED]);
        });

        // What a save made of a text is kept by file, whoever saved: a save that makes the same of the same text again is the edit's.
        it('is undone after a save from a text editor that changed its text as a save of that very text was seen to before', async () => {
            open('a', finalNewline);
            const stack = history();
            await stack.execute(add('1'));
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            await stack.execute(produce('a\n1'));
            editor.readAgain();
            const window = vscode.window as { activeTextEditor: unknown };
            window.activeTextEditor = { document: editor.document };
            await editor.saveAnyway();
            window.activeTextEditor = undefined;
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            expect(editor.warnings).toEqual([]);
        });

        it('is not undone with the diagram\'s edit below it, when its product stamps the file and saves', async () => {
            open('a\n');
            const [below, stack] = [history(), history()];
            await below.execute(add('1'));
            await stack.execute(produce('a\n1\n2\n', async () => {
                editor.readAgain();
                const stamp = new vscode.WorkspaceEdit();
                stamp.set(editor.uri, [new vscode.TextEdit(new vscode.Range(3, 0, 3, 0), 'stamp\n')]);
                await vscode.workspace.applyEdit(stamp);
                await editor.document.save();
            }));
            await below.undo();
            expect(texts()).toEqual(['a\n1\n2\nstamp\n', 'a\n1\n2\nstamp\n']);
            expect(editor.warnings).toEqual([REFUSED]);
        });

        it('is undone with what its product stamps on it and saves, when the document read the file before the edit was over', async () => {
            open('a\n');
            const stack = history();
            let stamped = false;
            await stack.execute(produce('a\n1\n', async () => {
                if (stamped) {
                    return;
                }
                stamped = true;
                const stamp = new vscode.WorkspaceEdit();
                stamp.set(editor.uri, [new vscode.TextEdit(new vscode.Range(2, 0, 2, 0), 'stamp\n')]);
                await vscode.workspace.applyEdit(stamp);
                await editor.document.save();
            }, true));
            expect(editor.onDisk).toBe('a\n1\nstamp\n');
            await stack.undo();
            expect(texts()).toEqual(['a\n', 'a\n']);
            expect(editor.warnings).toEqual([]);
        });
    });

    describe('an edit its producer wrote on disk, then somebody else\'s and a save', () => {
        it.each([['alone', produce, REFUSED], ['with others', produceFiles, REFUSED_FILES]] as const)(
            'is not undone over an edit applied after it, and says so: %s', async (_how, made, refusal) => {
                open('a\n');
                const stack = history();
                await stack.execute(made('a\n1\n'));
                editor.readAgain();
                await othersEdit('a\n1\nrenamed\n');
                await editor.document.save();
                await stack.undo();
                expect(texts()).toEqual(['a\n1\nrenamed\n', 'a\n1\nrenamed\n']);
                expect(editor.warnings).toEqual([refusal]);
            });

        it('is not undone over what another program wrote, saved from a text editor with no change, and says so', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(produce('a\n1\n'));
            editor.readAgain();
            writeFileSync(editor.file, 'a\n1\nagent\n');
            editor.readAgain();
            const window = vscode.window as { activeTextEditor: unknown };
            window.activeTextEditor = { document: editor.document };
            await editor.saveAnyway();
            window.activeTextEditor = undefined;
            await stack.undo();
            expect(texts()).toEqual(['a\n1\nagent\n', 'a\n1\nagent\n']);
            expect(editor.warnings).toEqual([REFUSED]);
        });

        it.each([['written on disk', "Cannot redo 'Add' because the document changed outside the diagram."],
            ['made in the editor, of several files', "Cannot redo 'Add' because a document changed outside the diagram."]] as const)(
            'is not redone over an edit applied after its undo and a save, and says so: %s', async (how, refusal) => {
                open('a\n');
                const stack = history();
                if (how === 'written on disk') {
                    await stack.execute(produce('a\n1\n'));
                    editor.readAgain();
                } else {
                    await stack.execute(addFiles('1'));
                    await editor.document.save();
                }
                await stack.undo();
                expect(texts()).toEqual(['a\n', 'a\n']);
                await othersEdit('a\nrenamed\n');
                await editor.document.save();
                await stack.redo();
                expect(texts()).toEqual(['a\nrenamed\n', 'a\nrenamed\n']);
                expect(editor.warnings).toEqual([refusal]);
            });
    });

    // VS Code refuses an edit made for a version of the document its editor
    // has left, as when it read again what the producer wrote before the edit
    // applied after the write reached it.
    describe('an edit its producer wrote, whose edit applied after VS Code refuses', () => {
        it.each([
            ['alone', 'read the file first', true], ['alone', 'not read it yet', false],
            ['with others', 'read the file first', true], ['with others', 'not read it yet', false]
        ] as const)('is undone and redone from the file: %s, the editor having %s', async (how, _when, readAtOnce) => {
            open('a\n');
            const stack = history();
            editor.refuseNext = true;
            await stack.execute(how === 'alone' ? produce('a\n1\n', undefined, readAtOnce) : produceFiles('a\n1\n', readAtOnce));
            expect(editor.onDisk).toBe('a\n1\n');
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
            editor.readAgain();
            await stack.redo();
            expect(editor.onDisk).toBe('a\n1\n');
            expect(editor.warnings).toEqual([]);
        });

        it.each([['alone', REFUSED], ['with others', REFUSED_FILES]] as const)(
            'is not undone over what another program wrote since, and says so: %s', async (how, refusal) => {
                open('a\n');
                const stack = history();
                editor.refuseNext = true;
                await stack.execute(how === 'alone' ? produce('a\n1\n', undefined, true) : produceFiles('a\n1\n', true));
                writeFileSync(editor.file, 'a\n1\nagent\n');
                editor.readAgain();
                await stack.undo();
                expect(texts()).toEqual(['a\n1\nagent\n', 'a\n1\nagent\n']);
                expect(editor.warnings).toEqual([refusal]);
            });
    });

    describe('an undo VS Code refuses, of an edit its producer wrote', () => {
        it.each([['alone', produce], ['with others', produceFiles]] as const)('is said, and stays the edit to undo: %s', async (_how, made) => {
            open('a\n');
            const stack = history();
            await stack.execute(made('a\n1\n'));
            editor.readAgain();
            editor.refuseNext = true;
            await stack.undo();
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            expect(editor.warnings).toEqual(["Cannot undo 'Add': VS Code refused the edit."]);
            expect(undoes(stack)).toEqual([true, false]);
        });
    });

    describe('an edit VS Code refuses', () => {
        it('is said, and leaves no entry: the one below it is undone', async () => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            editor.refuseNext = true;
            await stack.execute(add('2'));
            expect(editor.warnings).toEqual(["Cannot do 'Add': VS Code refused the edit."]);
            await stack.undo();
            expect(editor.onDisk).toBe('a\n');
            expect(editor.warnings).toHaveLength(1);
        });

        it.each([
            ['refused', "Cannot undo 'Add': VS Code refused the edit when it was made."],
            ['named with no edit', "Cannot undo 'Add': what it changed is not known."]
        ] as const)('of several files, kept, says so when undo is asked, and stays the edit to undo: %s', async (how, said) => {
            open('a\n');
            const stack = history();
            await stack.execute(add('1'));
            const several = addFiles('2');
            if (how === 'refused') {
                editor.refuseNext = true;
            } else {
                (several as any).options.computeEdits = async () => [{ uri: editor.uri, edits: [] }];
            }
            await stack.execute(several);
            await stack.undo();
            expect(editor.warnings).toEqual([said]);
            expect(texts()).toEqual(['a\n1\n', 'a\n1\n']);
            expect(undoes(stack)).toEqual([true, false]);
        });
    });

    // Each writes some hundreds of files: under a second in memory, several on a busy disk.
    describe('random sequences', { timeout: 60_000 }, () => {
        const SEEDS = [11, 23, 37, 59, 71, 97, 113, 131];

        it.each([['a save that changes nothing', 'a\n', (text: string) => text], ['a save that adds a final newline', 'a', finalNewline]])(
            'of edits, undos and redos: the file after k undos is the k-th text saved before it, with %s', async (_what, start, onSave) => {
                for (const seed of SEEDS) {
                    open(start, onSave);
                    const next = random(seed);
                    const stack = history();
                    const saved = [onSave(start)];
                    let at = 0;
                    for (let i = 0; i < 60; i++) {
                        const what = next(5);
                        if (what < 2) {
                            await stack.execute(add(String(i)));
                            saved.splice(++at, saved.length, editor.onDisk);
                        } else if (what < 4 && at > 0) {
                            await stack.undo();
                            at--;
                        } else if (what === 4 && at < saved.length - 1) {
                            await stack.redo();
                            at++;
                        }
                        if (i > 0 || at > 0) {
                            expect(at === 0 ? onSave(editor.onDisk) : editor.onDisk, `seed ${seed}, step ${i}`).toBe(saved[at]);
                        }
                    }
                    expect(editor.warnings, `seed ${seed}`).toEqual([]);
                }
            });

        it('in two tabs: only the last edit\'s tab undoes, whatever the save adds', async () => {
            for (const seed of SEEDS) {
                open('a', finalNewline);
                provider.trackEditor(editor.uri, 'right');
                const next = random(seed);
                const tabs = [0, 1].map(() => ({ stack: history(), done: [] as Array<[string, string]>, undone: [] as Array<[string, string]> }));
                let refusals = 0;
                for (let i = 0; i < 80; i++) {
                    const { stack, done, undone } = tabs[next(2)];
                    const before = finalNewline(editor.onDisk);
                    const what = next(5);
                    let wanted = before;
                    if (what < 2) {
                        await stack.execute(add(String(i)));
                        wanted = `${before}${i}\n`;
                        done.push([before, wanted]);
                        undone.length = 0;
                    } else {
                        const [from, to, sides] = what < 4 ? [done, undone, [1, 0]] : [undone, done, [0, 1]];
                        const entry = from[from.length - 1];
                        if (entry && entry[sides[0]] === before) {
                            wanted = entry[sides[1]];
                            to.push(from.pop()!);
                        } else if (entry) {
                            refusals++;
                        }
                        await (what < 4 ? stack.undo() : stack.redo());
                    }
                    expect(finalNewline(editor.onDisk), `seed ${seed}, step ${i}`).toBe(wanted);
                    expect(editor.warnings.length, `seed ${seed}, step ${i}`).toBe(refusals);
                }
            }
        });

        it('with Edit > Undo and Edit > Redo among them: the file is what is drawn, and the history follows', async () => {
            for (const seed of SEEDS) {
                open('a\n');
                const next = random(seed);
                const stack = history();
                /** VS Code's steps, each the edit it did (or undid). */
                let steps: number[] = [];
                let at = 0;
                let done: number[] = [];
                let undone: number[] = [];
                /** Each edit's text before and after. */
                const edits = new Map<number, [string, string]>();
                const step = (edit: number): void => { steps = [...steps.slice(0, at), edit]; at++; };
                /** An undo or redo in VS Code of the step that did or undid `edit`. */
                const follow = (edit: number): void => {
                    if (done[done.length - 1] === edit) {
                        undone.push(done.pop()!);
                    } else if (undone[undone.length - 1] === edit) {
                        done.push(undone.pop()!);
                    }
                };
                for (let i = 0; i < 80; i++) {
                    const what = next(6);
                    const warned = editor.warnings.length;
                    const before = editor.onDisk;
                    if (what < 2) {
                        await stack.execute(add(String(i)));
                        step(i);
                        edits.set(i, [before, `${before}${i}\n`]);
                        done.push(i);
                        undone = [];
                    } else if (what < 4) {
                        const [from, to] = what === 2 ? [done, undone] : [undone, done];
                        await (what === 2 ? stack.undo() : stack.redo());
                        // Refused only over an edit the history let go of, which VS Code brought back.
                        const asLeft = from.length > 0 && before === edits.get(from[from.length - 1])![what === 2 ? 1 : 0];
                        expect(editor.warnings.length - warned, `seed ${seed}, step ${i}`).toBe(from.length > 0 && !asLeft ? 1 : 0);
                        if (asLeft) {
                            step(from[from.length - 1]);
                            to.push(from.pop()!);
                        }
                    } else if (what === 4 ? editor.menuUndo() : editor.menuRedo()) {
                        await editor.idle();
                        follow(steps[what === 4 ? --at : at++]);
                    }
                    expect(texts(), `seed ${seed}, step ${i}`).toEqual([editor.onDisk, editor.document.getText()]);
                    expect([(stack as any).top + 1, (stack as any).commands.length], `seed ${seed}, step ${i}`).toEqual([done.length, done.length + undone.length]);
                }
            }
        });
    });
});
