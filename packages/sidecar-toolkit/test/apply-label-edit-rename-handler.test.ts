// RED→GREEN for the MCP rename-coverage gap.
//
// The GLSP-MCP built-in `modify-nodes` tool renames a node by dispatching the protocol
// `ApplyLabelEditOperation` server-side (labelId + new text). Before this handler, NO server
// operation handler was registered for `ApplyLabelEditOperation.KIND` (the diagram module does
// not call `super.configureOperationHandlers`, and the toolkit registered only the CUSTOM
// `RenameEntityOperation.KIND`) — so an MCP-driven rename was a SILENT no-op success: the model
// was never touched and the `.py` source never changed.
//
// This suite pins that the new handler closes the gap by routing a label edit to the SAME
// reversible rename path (`RenameEntityOperationHandler`), resolving the edited label back to its
// owning entity node.
import 'reflect-metadata';
import { devNull } from 'node:os';
import { describe, expect, it } from 'vitest';
import { ApplyLabelEditOperation, type Command } from '@eclipse-glsp/server';
import { EditOutcomeAction, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';

import { ApplyLabelEditRenameHandler } from '../src/server/operations/apply-label-edit-rename-handler';
import { RenameEntityOperation } from '../src/server/operations/rename-entity-handler';
import { onDisk, saying } from './edits-on-disk';

/** A node element carrying the entity name in `args`, plus one typed label child. */
function modelWith(nodeId: string, entityName: string, labelId: string, labelType?: string) {
    const node: any = { id: nodeId, args: { [WorkflowDiagramMetadata.ENTITY_NAME]: entityName } };
    const label: any = { id: labelId, type: labelType, args: {}, parent: node };
    node.parent = undefined;
    const index = {
        find: (id: string) => (id === labelId ? label : id === nodeId ? node : undefined)
    };
    return { index };
}

/** The delegating handler, wired to record what it would rename. */
function handlerFor(model: ReturnType<typeof modelWith>) {
    const handler = new ApplyLabelEditRenameHandler();
    (handler as any).modelState = model;
    const seen: RenameEntityOperation.Operation[] = [];
    (handler as any).renameHandler = {
        createCommand: (op: RenameEntityOperation.Operation) => {
            seen.push(op);
            return { label: 'rename-command' } as unknown as Command;
        }
    };
    return { handler, seen };
}

describe('ApplyLabelEditRenameHandler (MCP label-edit → reversible rename)', () => {
    it('exposes the protocol operation kind as a static literal (DI-less read)', () => {
        // The GLSP DefaultGlobalActionProvider reads `.operationType` off a `new ctor()` built
        // WITHOUT DI, so it must not touch injected fields.
        expect(new ApplyLabelEditRenameHandler().operationType).toBe(ApplyLabelEditOperation.KIND);
        expect(ApplyLabelEditOperation.KIND).toBe('applyLabelEdit');
    });

    it('routes a label edit to RenameEntityOperationHandler with the resolved entity id + new name', () => {
        const handler = new ApplyLabelEditRenameHandler();
        (handler as any).modelState = modelWith('node:Splitter', 'Splitter', 'node:Splitter_label_name');

        const sentinel = { label: 'rename-command' } as unknown as Command;
        let delegated: RenameEntityOperation.Operation | undefined;
        (handler as any).renameHandler = {
            createCommand: (op: RenameEntityOperation.Operation) => {
                delegated = op;
                return sentinel;
            }
        };

        const command = handler.createCommand(
            ApplyLabelEditOperation.create({ labelId: 'node:Splitter_label_name', text: '  Merger  ' })
        );

        expect(command).toBe(sentinel);
        expect(delegated).toEqual({
            kind: RenameEntityOperation.KIND,
            elementId: 'node:Splitter',
            newName: 'Merger'
        });
    });

    it('ignores unrelated operations and empty/whitespace labels', () => {
        const handler = new ApplyLabelEditRenameHandler();
        (handler as any).modelState = modelWith('node:A', 'A', 'node:A_label_name');
        (handler as any).renameHandler = { createCommand: () => ({} as Command) };

        expect(handler.createCommand({ kind: 'someOther' } as any)).toBeUndefined();
        expect(
            handler.createCommand(ApplyLabelEditOperation.create({ labelId: 'node:A_label_name', text: '   ' }))
        ).toBeUndefined();
    });

    it('returns undefined when the label resolves to no entity node', () => {
        const handler = new ApplyLabelEditRenameHandler();
        const orphan: any = { id: 'stray_label', args: {}, parent: undefined };
        (handler as any).modelState = { index: { find: (id: string) => (id === 'stray_label' ? orphan : undefined) } };
        (handler as any).renameHandler = { createCommand: () => ({} as Command) };

        expect(
            handler.createCommand(ApplyLabelEditOperation.create({ labelId: 'stray_label', text: 'X' }))
        ).toBeUndefined();
    });
});

/**
 * Editing a TYPE must never rename.
 *
 * This handler turns every label edit into a rename of the nearest ancestor carrying an entity
 * name. For a boundary port's type label that ancestor is the boundary node, whose entity name is
 * the PORT's name — so changing a port's type sent `renameNode { old: <port name>, new: <the type
 * typed> }` and renamed the port to its own type. The property panel offers exactly that edit
 * ("Change Port Type"), and the canvas label is editable too, so both routes corrupted the source.
 *
 * The guard is an allow-list, which is the polarity that matters: the next label type added is
 * refused by default rather than silently inheriting "editing this renames the node".
 */
describe('ApplyLabelEditRenameHandler — only a NAME may rename', () => {
    it('refuses a boundary port type label', () => {
        const { handler, seen } = handlerFor(
            modelWith('bnd:Com', 'Com', 'bnd:Com_label_type', WorkflowDiagramTypes.LABEL_BOUNDARY_TYPE)
        );

        const command = handler.createCommand(
            ApplyLabelEditOperation.create({ labelId: 'bnd:Com_label_type', text: 'RobAlloc' })
        );

        expect(command).toBeUndefined();
        // The bug was not "wrong command" but "renamed the port to the type".
        expect(seen).toEqual([]);
    });

    it('refuses an entity node type subtitle', () => {
        const { handler, seen } = handlerFor(
            modelWith('node:rob', 'rob', 'node:rob_subtitle', WorkflowDiagramTypes.LABEL_TYPE)
        );

        expect(
            handler.createCommand(ApplyLabelEditOperation.create({ labelId: 'node:rob_subtitle', text: 'Rob' }))
        ).toBeUndefined();
        expect(seen).toEqual([]);
    });

    it('still renames from a name label, on a node and on a boundary port', () => {
        const entity = handlerFor(
            modelWith('node:rob', 'rob', 'node:rob_label_name', WorkflowDiagramTypes.LABEL_NAME)
        );
        entity.handler.createCommand(
            ApplyLabelEditOperation.create({ labelId: 'node:rob_label_name', text: 'reorder' })
        );
        expect(entity.seen).toEqual([
            { kind: RenameEntityOperation.KIND, elementId: 'node:rob', newName: 'reorder' }
        ]);

        const boundary = handlerFor(
            modelWith('bnd:Com', 'Com', 'bnd:Com_label_name', WorkflowDiagramTypes.LABEL_BOUNDARY_NAME)
        );
        boundary.handler.createCommand(
            ApplyLabelEditOperation.create({ labelId: 'bnd:Com_label_name', text: 'Commit' })
        );
        expect(boundary.seen).toEqual([
            { kind: RenameEntityOperation.KIND, elementId: 'bnd:Com', newName: 'Commit' }
        ]);
    });

    /** A label type nobody has classified yet is refused, not assumed to be a name. */
    it('refuses a label type it has never heard of', () => {
        const { handler, seen } = handlerFor(modelWith('node:x', 'x', 'node:x_label_new', 'label:something:new'));

        expect(
            handler.createCommand(ApplyLabelEditOperation.create({ labelId: 'node:x_label_new', text: 'Y' }))
        ).toBeUndefined();
        expect(seen).toEqual([]);
    });
});

/**
 * The title of a group's frame: the producer's text, sent to it as an edit of
 * the frame it names, and never a rename of what the frame is in.
 */
describe('ApplyLabelEditRenameHandler — the title of a frame', () => {
    const handlerOn = (args: Record<string, unknown>, answer: unknown = { ok: true }) => {
        const outer: any = { id: 'outer', type: WorkflowDiagramTypes.NODE_GROUP, args: { [WorkflowDiagramMetadata.ENTITY_NAME]: 'outer' } };
        const frame: any = {
            id: 'scope:block:1', type: WorkflowDiagramTypes.NODE_GROUP, parent: outer,
            args: { [WorkflowDiagramMetadata.GROUP_SCOPE_ID]: 'block:1', [WorkflowDiagramMetadata.GROUP_LABEL]: 'if fast', ...args }
        };
        const handler = new ApplyLabelEditRenameHandler();
        const asked: unknown[] = [];
        const renamed: unknown[] = [];
        const told: unknown[] = [];
        Object.assign(handler as any, {
            actionDispatcher: { dispatch: async (action: unknown) => { told.push(action); } },
            modelState: {
                sourceUri: 'file:///work/two.py',
                root: { args: { 'wf:workflowName': 'two' } },
                index: { find: (id: string) => (id === frame.id ? frame : undefined) }
            },
            renameHandler: { createCommand: (op: unknown) => { renamed.push(op); return undefined; } },
            sidecar: {
                sidecarOp: (op: string) => `product.${op}`,
                undoLabelSuffix: () => '',
                sendSidecarOpDetailed: async (uri: string, payload: unknown) => { asked.push({ uri, payload }); return answer; }
            }
        });
        const edit = (text: string, more: object = {}) => handler.createCommand({ ...ApplyLabelEditOperation.create({ labelId: frame.id, text }), ...more });
        return { asked, renamed, told, edit };
    };
    const EDIT = { [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'fast' };

    it('is sent to the producer as `updateScope`, by the frame’s own id', async () => {
        const { asked, renamed, edit } = handlerOn(EDIT);
        await onDisk(devNull, async () => edit(' fast and limit > 3 ')!.execute());
        expect(asked).toEqual([{
            uri: 'file:///work/two.py',
            payload: { op: 'product.updateScope', args: { workflow: 'two', scope: 'block:1', title: 'fast and limit > 3' } }
        }]);
        expect(renamed).toEqual([]);
    });

    it('says the producer’s refusal, as a rename does', async () => {
        const refused = handlerOn(EDIT, { ok: false, failure: 'rejected', message: 'The name "fas" is not known here.' });
        await saying(async said => {
            await refused.edit('fas')!.execute();
            expect(said).toEqual(['The name "fas" is not known here.']);
        });
        const silent = handlerOn(EDIT, { ok: false });
        await saying(async said => {
            await silent.edit('fas')!.execute();
            expect(said).toEqual(["The title 'if fast' was not changed."]);
        });
    });

    it('tells a field that asked what became of its edit, and says it all the same', async () => {
        const refused = handlerOn(EDIT, { ok: false, failure: 'rejected', code: 'no_such_name', message: 'The name "fas" is not known here.' });
        await saying(async said => {
            await refused.edit('fas')!.execute();
            expect(refused.told).toEqual([]);
            await refused.edit('fas', { outcomeId: 'title-1' })!.execute();
            expect(said).toEqual(Array(2).fill('The name "fas" is not known here.'));
        });
        expect(refused.told).toEqual([EditOutcomeAction.create('title-1', {
            ok: false, code: 'no_such_name', message: 'The name "fas" is not known here.', warnings: []
        })]);
        const written = handlerOn(EDIT);
        await onDisk(devNull, async () => written.edit('slow', { outcomeId: 'title-2' })!.execute());
        expect(written.told).toEqual([EditOutcomeAction.create('title-2', { ok: true, warnings: [] })]);
    });

    it('asks nothing for the text it has, for none, or where the frame has no title to edit', () => {
        for (const text of ['fast', ' fast ', '  ']) {
            expect(handlerOn(EDIT).edit(text)).toBeUndefined();
        }
        const plain = handlerOn({});
        expect(plain.edit('slow')).toBeUndefined();
        expect(plain.asked).toEqual([]);
    });
});
