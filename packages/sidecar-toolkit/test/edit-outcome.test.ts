/**
 * What the producer answered to an edit, said to the person once: a refusal
 * as before, the warnings of an edit written in one notification, and both
 * left to a panel that hears the outcome of its edit instead. An edit whose
 * producer gives no warnings is sent and said exactly as before.
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { GModelIndex } from '@eclipse-glsp/server';
import { EditOutcomeAction, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata, editWarningsText, type EditOutcome } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { convertToGModelRoot } from '@dialogram/diagram-server/server/gmodel-convert';
import { groupsBefore } from '@dialogram/diagram-server/server/recorded-place';
import { sendSidecarEdit } from '../src/server/operations/sidecar-edit.js';
import { EditOutcomeReceipts } from '@dialogram/diagram-server/server/edit-outcome-receipts';
import { SidecarInvoker } from '../src/server/operations/sidecar-invoker.js';
import {
    UpdateDefinitionAnnotationOperation,
    UpdateDefinitionAnnotationOperationHandler
} from '../src/server/operations/update-definition-annotation-handler.js';

const PAYLOAD = { op: 'p.mergeDefinitionAnnotationArgs', args: { entityType: 'A' } };
const WARNING = { code: 'unchecked_agent', message: 'model is written as MODEL, which is not read without running the file' };

let said: string[] = [];
const windowAny = vscode.window as any;
const originalWarn = windowAny.showWarningMessage;
beforeEach(() => {
    said = [];
    windowAny.showWarningMessage = async (message: string) => { said.push(message); };
});
afterEach(() => {
    windowAny.showWarningMessage = originalWarn;
});

/** An invoker whose sidecar answers `result`; the requests it was given. */
function invokerAnswering(result: Record<string, unknown>): { invoker: SidecarInvoker; asked: unknown[][] } {
    const invoker = new SidecarInvoker({} as any);
    const asked: unknown[][] = [];
    (invoker as any).invokeSidecar = async (...args: unknown[]) => { asked.push(args); return result; };
    return { invoker, asked };
}

describe('the warnings of an edit written', () => {
    it('are said once, in one notification, in the producer’s words', async () => {
        const { invoker } = invokerAnswering({ ok: true, response: {}, warnings: [WARNING, { message: 'and another.' }] });
        expect(await sendSidecarEdit(invoker, 'file:///ws/a.py', PAYLOAD, 'not changed')).toBe(true);
        expect(said).toEqual(['Written, with 2 warnings: model is written as MODEL, which is not read without running the file. and another.']);
        expect(editWarningsText([WARNING])).toBe('Written, with a warning: model is written as MODEL, which is not read without running the file.');
    });

    it('are said for an edit asked for by any handler, through the invoker', async () => {
        const { invoker } = invokerAnswering({ ok: true, response: {}, warnings: [WARNING] });
        await invoker.sendSidecarOpDetailed('file:///ws/a.py', PAYLOAD);
        expect(said).toHaveLength(1);
    });

    it('are left to the caller that says it says them', async () => {
        const { invoker } = invokerAnswering({ ok: true, response: {}, warnings: [WARNING] });
        await invoker.sendSidecarOpDetailed('file:///ws/a.py', PAYLOAD, { warningsSaidByCaller: true });
        expect(said).toEqual([]);
    });

    it('are none for a producer that gives none: nothing more is said than before', async () => {
        const { invoker } = invokerAnswering({ ok: true, response: { status: 'ok' } });
        expect(await sendSidecarEdit(invoker, 'file:///ws/a.py', PAYLOAD, 'not changed')).toBe(true);
        expect(said).toEqual([]);
    });
});

describe('the new ids of groups in an answer', () => {
    /** The view shown, with one group its producer edits. */
    const viewOf = () => {
        const source = { version: '1', graph: { id: 'top', nodes: [], edges: [], subgraphs: [
            { id: 'root', kind: 'workflow' }, { id: 'block:1', kind: 'group', label: 'if x', parent: 'root', nodes: [], accepts: true }
        ] } } as unknown as PyGraphDocument;
        const root = convertToGModelRoot(new GraphGModelSource().transform(source), new GModelIndex());
        const state = new Map<unknown, unknown>([[WORKFLOW_NETWORK_MODEL_KEY, { documentUri: 'file:///ws/a.py', workflowName: 'top' }]]);
        return { root, get: (key: unknown) => state.get(key), set: (key: unknown, value: unknown) => void state.set(key, value) } as any;
    };
    const asked = async (answer: Record<string, unknown>) => {
        const { invoker } = invokerAnswering(answer);
        const modelState = viewOf();
        await sendSidecarEdit(Object.assign(invoker, { modelState }), 'file:///ws/a.py', PAYLOAD, 'not changed', () => undefined);
        return groupsBefore(modelState, '/ws/a.py', 'top').noted?.ids;
    };

    it('are known to the diagram for any edit, until it is drawn again', async () => {
        expect(await asked({ ok: true, response: { status: 'ok', diagnostic: { renamedScopes: { 'block:1': 'block:2' } } } }))
            .toEqual(new Map([['scope:block:1', 'scope:block:2']]));
    });

    it('are none for an answer that gives none, or in another shape, or refuses', async () => {
        for (const diagnostic of [undefined, {}, { renamedScopes: ['block:2'] }, { renamedScopes: { 'block:1': 2, 'block:2': '', 'block:3': 'block:3' } }]) {
            expect(await asked({ ok: true, response: { status: 'ok', diagnostic } })).toBeUndefined();
        }
        expect(await asked({ ok: false, failure: 'rejected', response: { diagnostic: { renamedScopes: { 'block:1': 'block:2' } } } })).toBeUndefined();
    });
});

describe('an edit whose outcome the one who asked hears', () => {
    it('reports a refusal with its code and reason, and says nothing itself', async () => {
        const { invoker, asked } = invokerAnswering({ ok: false, failure: 'rejected', code: 'invalid_agent', message: "option 'steps' must be at least 1, not 0" });
        const heard: EditOutcome[] = [];
        expect(await sendSidecarEdit(invoker, 'file:///ws/a.py', PAYLOAD, 'not changed', outcome => heard.push(outcome))).toBe(false);
        expect(heard).toEqual([{ ok: false, code: 'invalid_agent', message: "option 'steps' must be at least 1, not 0", warnings: [] }]);
        expect(said).toEqual([]);
        expect(asked[0]).toEqual(['file:///ws/a.py', PAYLOAD]);
    });

    it('reports the warnings of an edit written, and the caller’s words for a refusal without a reason', async () => {
        const heard: EditOutcome[] = [];
        await sendSidecarEdit(invokerAnswering({ ok: true, response: {}, warnings: [WARNING] }).invoker, 'file:///ws/a.py', PAYLOAD, 'not changed', o => heard.push(o));
        await sendSidecarEdit(invokerAnswering({ ok: false }).invoker, 'file:///ws/a.py', PAYLOAD, 'not changed', o => heard.push(o));
        expect(heard).toEqual([{ ok: true, warnings: [WARNING] }, { ok: false, message: 'not changed', warnings: [] }]);
        expect(said).toEqual([]);
    });

    it('reports a sidecar that gave no answer as unanswered, not as a refusal', async () => {
        const heard: EditOutcome[] = [];
        const { invoker } = invokerAnswering({ ok: false, failure: 'timeout', timedOut: true, message: 'sidecar timed out after 30000 ms (while handling p.x)' });
        await sendSidecarEdit(invoker, 'file:///ws/a.py', PAYLOAD, 'not changed', o => heard.push(o));
        expect(heard).toEqual([{ ok: false, message: 'sidecar timed out after 30000 ms (while handling p.x)', unanswered: true, warnings: [] }]);
    });

    it('still says a refusal when nobody hears the outcome, as before', async () => {
        const sender = { sendSidecarOpDetailed: vi.fn(async () => ({ ok: false, message: 'Node not found: x' })) };
        expect(await sendSidecarEdit(sender as any, 'file:///ws/a.py', PAYLOAD, 'not changed')).toBe(false);
        expect(said).toEqual(['Node not found: x']);
        // Asked exactly as before: no third argument.
        expect(sender.sendSidecarOpDetailed.mock.calls[0]).toEqual(['file:///ws/a.py', PAYLOAD]);
    });
});

describe('an annotation Save that carries an outcome id', () => {
    /** How the panel answers the outcome: a card showed it, none did, the session is gone, or no answer comes. */
    type Panel = 'shown' | 'not-shown' | 'gone' | 'silent';

    /** Receipts whose wait is short, for the test. */
    class ShortReceipts extends EditOutcomeReceipts {
        override await(outcomeId: string, say: () => void): void {
            super.await(outcomeId, say, 30);
        }
    }

    /** The handler's command run against a producer that answers `result`; what was dispatched and said. */
    async function save(outcomeId: string | undefined, result: Record<string, unknown>, writes: boolean, panel: Panel = 'shown', given: EditOutcomeReceipts | null = new ShortReceipts()) {
        const handler = new UpdateDefinitionAnnotationOperationHandler();
        const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogram-outcome-'));
        const file = path.join(tempRoot, 'flow.py');
        const sourceUri = `file://${file}`;
        let text = '@agent(prompt="x")\nclass A:\n    pass\n';
        await fs.writeFile(file, text);
        const dispatched: unknown[] = [];
        const workspaceAny = vscode.workspace as any;
        const originalOpen = workspaceAny.openTextDocument;
        const originalApply = workspaceAny.applyEdit;
        workspaceAny.openTextDocument = async () => ({ uri: { fsPath: file, toString: () => sourceUri }, getText: () => text });
        workspaceAny.applyEdit = async () => true;
        const sent: unknown[][] = [];
        // None: a session whose server binds no receipts.
        const receipts = given ?? undefined;
        try {
            (handler as any).modelState = { sourceUri, index: { find: () => ({ args: { [WorkflowDiagramMetadata.ENTITY_TYPE]: 'A' } }) } };
            (handler as any).receipts = receipts;
            (handler as any).actionDispatcher = {
                dispatch: async (action: any) => {
                    dispatched.push(action);
                    if (panel === 'gone') {
                        throw new Error('the client session is disposed');
                    }
                    // The webview's answer, a message later.
                    if (panel !== 'silent') {
                        setTimeout(() => receipts!.settle(action.outcomeId, panel === 'shown'), 1);
                    }
                }
            };
            (handler as any).sidecar = {
                sidecarOp: (name: string) => `p.${name}`,
                undoLabelSuffix: () => '',
                hasFeature: async () => true,
                sendSidecarOpDetailed: async (...args: unknown[]) => {
                    sent.push(args);
                    if (writes) {
                        text = '@agent(prompt="y")\nclass A:\n    pass\n';
                        await fs.writeFile(file, text);
                    }
                    return result;
                }
            };
            const command = handler.createCommand({
                kind: UpdateDefinitionAnnotationOperation.KIND, elementId: 'a', action: 'upsert', annotationName: 'agent',
                annotationText: '@agent(prompt="y")', argUpdates: { prompt: '"y"' }, ...(outcomeId ? { outcomeId } : {})
            } as any);
            await (command as any).execute();
            // Past the wait: whatever is to be said has been.
            await new Promise(resolve => setTimeout(resolve, 80));
            return { dispatched, sent, pending: receipts?.pending ?? [] };
        } finally {
            workspaceAny.openTextDocument = originalOpen;
            workspaceAny.applyEdit = originalApply;
            await fs.rm(tempRoot, { recursive: true, force: true });
        }
    }

    const REFUSED = { ok: false, failure: 'rejected', code: 'invalid_agent', message: 'refused here' };
    const WARNED = { ok: true, response: {}, warnings: [WARNING] };

    it('answers the id with the refusal, and says nothing when a card showed it', async () => {
        const { dispatched, pending } = await save('card-1', REFUSED, false, 'shown');
        expect(dispatched).toEqual([EditOutcomeAction.create('card-1', { ok: false, code: 'invalid_agent', message: 'refused here', warnings: [] })]);
        expect(said).toEqual([]);
        expect(pending).toEqual([]);
    });

    it('answers the id with the warnings of the edit written, and says nothing when a card showed them', async () => {
        const { dispatched, sent } = await save('card-2', WARNED, true, 'shown');
        expect(dispatched).toEqual([EditOutcomeAction.create('card-2', { ok: true, warnings: [WARNING] })]);
        expect(sent[0]![2]).toEqual({ warningsSaidByCaller: true });
        expect(said).toEqual([]);
    });

    it.each(['not-shown', 'gone', 'silent'] as const)('says a refusal no card showed (%s) once, as it did without an id', async panel => {
        await save('card-3', REFUSED, false, panel);
        expect(said).toEqual(['refused here']);
    });

    it.each(['not-shown', 'gone', 'silent'] as const)('says the warnings no card showed (%s) once, as the invoker says them', async panel => {
        await save('card-4', WARNED, true, panel);
        expect(said).toEqual([editWarningsText([WARNING])]);
    });

    it('says nothing of an edit written without warnings that no card showed', async () => {
        await save('card-8', { ok: true, response: {} }, true, 'not-shown');
        expect(said).toEqual([]);
    });

    it('says a refusal at once when the outcome cannot be sent, not at the end of the wait', async () => {
        // The default wait (five seconds) is far past the 80 ms `save` waits.
        await save('card-9', REFUSED, false, 'gone', new EditOutcomeReceipts());
        expect(said).toEqual(['refused here']);
    });

    it('says nothing more of an answer that comes after the outcome was said', async () => {
        const receipts = new ShortReceipts();
        await save('card-5', REFUSED, false, 'silent', receipts);
        receipts.settle('card-5', false);
        receipts.settle('card-5', true);
        expect(said).toEqual(['refused here']);
    });

    it('says the outcome in a notification, as without an id, where the session cannot hear the answer', async () => {
        const { dispatched, sent } = await save('card-6', REFUSED, false, 'shown', null);
        expect(dispatched).toEqual([]);
        expect(sent[0]).toHaveLength(2);
        expect(said).toEqual(['refused here']);
    });

    it('without an id, asks and says exactly what it did before', async () => {
        const refused = await save(undefined, REFUSED, false);
        expect(refused.dispatched).toEqual([]);
        expect(refused.sent[0]).toHaveLength(2);
        expect(said).toEqual(['refused here']);
    });
});
