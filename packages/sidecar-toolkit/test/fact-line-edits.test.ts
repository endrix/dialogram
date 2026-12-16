/**
 * A button of a fact's line pressed (fact-line-edits.ts).
 *
 * The producer is asked to make the line's edit (`viewEdit`, with `edit` as
 * it wrote it and the args that name the view), and what it writes is undone
 * as one edit of the diagram's document. Only an edit the element's lines
 * offer is sent. An edit the producer answers `needs_confirmation` is made
 * only once the person agrees in a modal, asked again with the details it
 * was answered with; declined, nothing is written and nothing is left on the
 * undo stack. A refusal is said in the producer's words.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorkflowCommandStack } from '@dialogram/diagram-server/server/command-stack';
import { FactLineEditOperation, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { FactLineEditOperationHandler, offersFactLineEdit } from '../src/server/operations/fact-line-edits';

type Sent = { op: string; args: Record<string, unknown> };
type Answer = { ok: boolean; message?: string; code?: string; response?: unknown };

const SOURCE = 'class Pick: ...\n';
const UP = { kind: 'priority', state: 's1', action: 'row', direction: 'up' };

function sourceFile(): string {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'fact-line-edits-')), 'pick.py');
    writeFileSync(file, SOURCE);
    return pathToFileURL(file).href;
}

/** A view of `Pick` whose state `s1` lists its lines, `row` with up. */
function modelState(sourceUri: string) {
    const s1 = {
        id: 's1',
        type: WorkflowDiagramTypes.NODE_STATE,
        args: {
            [WorkflowDiagramMetadata.FACTS]: [{
                label: 'Tries, in order',
                value: '1. done\n2. row',
                lines: [{ text: '1. done' }, { text: '2. row', edits: [{ icon: 'arrow-up', title: 'Try row earlier', edit: UP }] }]
            }]
        }
    };
    const elements = new Map<string, any>([['s1', s1]]);
    return {
        root: {
            id: 'root',
            args: {
                sourceUri,
                [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true,
                [WorkflowDiagramMetadata.VIEW_REQUEST]: { networkName: 'Pick', view: 'actor' }
            },
            children: [s1]
        },
        index: { get: (id: string) => elements.get(id), find: (id: string) => elements.get(id) }
    };
}

/** A producer that answers each ask with the next of `answers`, and writes the file when it says ok. */
function producer(file: string, sent: Sent[], answers: Answer[]): any {
    return {
        sidecarOp: (op: string) => `calpy.${op}`,
        undoLabelSuffix: () => '',
        sendSidecarOpDetailed: async (_uri: string, payload: Sent) => {
            sent.push(payload);
            const answer = answers.shift() ?? { ok: true };
            if (answer.ok) {
                writeFileSync(file, readFileSync(file, 'utf8') + '# reordered\n');
            }
            return answer;
        }
    };
}

const confirmFirst = (states: string[]): Answer => ({
    ok: false,
    code: 'needs_confirmation',
    message: `This changes the order in ${states.map(state => `'${state}'`).join(' and ')} too.`,
    response: { status: 'error', diagnostic: { code: 'needs_confirmation', details: { confirm: 'Change it too', states } } }
});

function commandStack(): WorkflowCommandStack {
    const stack = new WorkflowCommandStack();
    (stack as any).logger = { error: (...args: unknown[]) => { throw new Error(args.map(String).join(' ')); } };
    return stack;
}

/** Run `body` with the warnings answered by `choices` in turn, and what was said and asked kept. */
async function withWindow<T>(choices: Array<string | undefined>, body: (said: any[]) => Promise<T>): Promise<T> {
    const window = vscode.window as any;
    const saved = window.showWarningMessage;
    const said: any[] = [];
    window.showWarningMessage = async (message: string, ...rest: unknown[]) => {
        said.push([message, ...rest]);
        return choices.shift();
    };
    try {
        return await body(said);
    } finally {
        window.showWarningMessage = saved;
    }
}

/** Run `body` with the editor's document of `file` what is on disk, and an edit applied to it written there. */
async function onDisk<T>(file: string, body: () => Promise<T>): Promise<T> {
    const workspace = vscode.workspace as any;
    const proto = (vscode.WorkspaceEdit as any).prototype;
    const saved = { open: workspace.openTextDocument, apply: workspace.applyEdit, set: proto.set };
    const pending: string[] = [];
    proto.set = function (_uri: unknown, edits: Array<{ newText: string }>) { pending.push(...edits.map(edit => edit.newText)); };
    workspace.openTextDocument = async () => ({
        getText: () => readFileSync(file, 'utf8'), isDirty: false, lineCount: 1, lineAt: () => ({ text: '' }), save: async () => true
    });
    workspace.applyEdit = async () => {
        const text = pending.pop();
        if (text) {
            writeFileSync(file, text);
        }
        return true;
    };
    try {
        return await body();
    } finally {
        proto.set = saved.set;
        workspace.openTextDocument = saved.open;
        workspace.applyEdit = saved.apply;
    }
}

async function press(answers: Answer[], choices: Array<string | undefined> = [], edit: Record<string, unknown> = UP) {
    const sourceUri = sourceFile();
    const file = vscode.Uri.parse(sourceUri).fsPath;
    const sent: Sent[] = [];
    const handler = new FactLineEditOperationHandler() as any;
    handler.modelState = modelState(sourceUri);
    handler.sidecar = producer(file, sent, answers);
    const command = handler.createCommand(FactLineEditOperation.create({ elementId: 's1', edit, label: 'Try row earlier' }));
    const stack = commandStack();
    let said: any[] = [];
    if (command) {
        await onDisk(file, () => withWindow(choices, async told => {
            said = told;
            await stack.execute(command);
        }));
    }
    const again = () => handler.createCommand(FactLineEditOperation.create({ elementId: 's1', edit, label: 'Try row earlier' }));
    // The model read back from what the producer wrote: a new one, with the same lines here.
    const reload = () => { handler.modelState = modelState(sourceUri); };
    return { command, sent, said, stack, file, again, reload, text: () => readFileSync(file, 'utf8'), undo: () => onDisk(file, () => stack.undo()) };
}

describe('a button of a fact’s line', () => {
    it('has the producer make its edit, beside the args that name the view, undone as one step under its title', async () => {
        const pressed = await press([{ ok: true }]);

        expect(pressed.sent).toEqual([{
            op: 'calpy.viewEdit',
            args: { edit: UP, network: 'Pick', view: 'actor', document: pressed.file }
        }]);
        expect(pressed.text()).toBe(SOURCE + '# reordered\n');
        expect(pressed.command.options.label).toBe('Try row earlier');
        await pressed.undo();
        expect(pressed.text()).toBe(SOURCE);
    });

    it('is not sent when the element’s lines offer no such edit', async () => {
        const pressed = await press([{ ok: true }], [], { ...UP, direction: 'down' });

        expect(pressed.command).toBeUndefined();
        expect(pressed.sent).toEqual([]);
        expect(offersFactLineEdit(undefined, UP)).toBe(false);
    });

    it('asks first where the producer says the edit reaches further, and sends back what was agreed to', async () => {
        const pressed = await press([confirmFirst(['s0']), { ok: true }], ['Change it too']);

        expect(pressed.said).toEqual([["This changes the order in 's0' too.", { modal: true }, 'Change it too']]);
        expect(pressed.sent.map(each => each.args['confirmed'])).toEqual([undefined, { confirm: 'Change it too', states: ['s0'] }]);
        expect(pressed.text()).toBe(SOURCE + '# reordered\n');
        expect(pressed.stack.canUndo()).toBe(true);
    });

    it('asks again when the producer answers that it now reaches other states', async () => {
        const pressed = await press([confirmFirst(['s0']), confirmFirst(['s0', 's2']), { ok: true }], ['Change it too', 'Change it too']);

        expect(pressed.said.map(each => each[0])).toEqual(["This changes the order in 's0' too.", "This changes the order in 's0' and 's2' too."]);
        expect(pressed.sent.map(each => each.args['confirmed'])).toEqual([
            undefined,
            { confirm: 'Change it too', states: ['s0'] },
            { confirm: 'Change it too', states: ['s0', 's2'] }
        ]);
        expect(pressed.text()).toBe(SOURCE + '# reordered\n');
    });

    it('writes nothing, and leaves nothing to undo, when the person does not agree', async () => {
        const pressed = await press([confirmFirst(['s0'])], [undefined]);

        expect(pressed.sent).toHaveLength(1);
        expect(pressed.text()).toBe(SOURCE);
        expect(pressed.stack.canUndo()).toBe(false);
    });

    it('is pressed once on a model: a second press before it is read back (a double click) is not sent', async () => {
        const pressed = await press([{ ok: true }]);

        expect(pressed.again()).toBeUndefined();
        pressed.reload();
        expect(pressed.again()).toBeDefined();
    });

    it('can be pressed again on the same model after a press that wrote nothing', async () => {
        expect((await press([{ ok: false, code: 'priority_kept_by_other_states', message: 'kept' }])).again()).toBeDefined();
        expect((await press([confirmFirst(['s0'])], [undefined])).again()).toBeDefined();
    });

    it('says a refusal in the producer’s words, and leaves nothing to undo', async () => {
        const pressed = await press([{ ok: false, code: 'priority_kept_by_other_states', message: "row stays below done in 's1'" }]);

        expect(pressed.said).toEqual([["row stays below done in 's1'"]]);
        expect(pressed.text()).toBe(SOURCE);
        expect(pressed.stack.canUndo()).toBe(false);
    });
});
