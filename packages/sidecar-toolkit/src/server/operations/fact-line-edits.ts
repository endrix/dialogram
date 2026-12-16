/**
 * A button of a fact's line pressed (shared fact-lines.ts): the producer
 * makes the line's edit, `viewEdit` with `edit` as it wrote it, beside the
 * args that name the view, as a transition drawn there is
 * (transition-edits.ts). The view is read again from what it wrote.
 *
 * Only an edit the element offers is sent: the operation names the element
 * and the edit, and one that none of its facts' lines carries (a panel
 * drawn from a model since replaced) is dropped. So is a second press on
 * the model a press was made on (a double click): its lines are still those
 * the first press was checked against, until the model is read back from
 * what the producer wrote, and the edit would be made twice. A press that
 * wrote nothing (refused, or declined) leaves the model open to the next.
 *
 * The producer may answer that the edit changes more than its line says
 * (`needs_confirmation`, its message saying what, `details.confirm` the
 * words of the button that agrees). The person is asked, in a modal, and
 * the edit is asked again with `confirmed`, those `details` sent back (so
 * the producer can tell what was agreed to from what the edit would now
 * change, and ask again), once they agree; nothing is written otherwise.
 * Any other refusal is said, in the producer's words.
 *
 * What the producer wrote is undone as one edit of the diagram's document,
 * under the button's title.
 */
import { isDeepStrictEqual } from 'node:util';
import { Action, Command, GModelElement, MaybePromise, ModelState, OperationHandler } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import * as vscode from 'vscode';
import { FactLineEditOperation, WorkflowDiagramMetadata, factLinesOf } from '@dialogram/shared';
import { ReversibleWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { readAuthoritativeSourceText } from './authoritative-source-text';
import { SidecarInvoker } from './sidecar-invoker';
import { viewEditTarget, type ViewEditTarget } from './transition-edits';

/** The code a producer answers an edit with that it makes only once the person agrees. */
export const NEEDS_CONFIRMATION = 'needs_confirmation';

/** How often one press asks the person before it gives up. */
const MAX_CONFIRMATIONS = 3;

/** The models a press is being made, or was made, on: a model read back after it is a new one. */
const pressedModels = new WeakSet<object>();

/** Whether one of the lines of `element`'s facts offers `edit`. */
export function offersFactLineEdit(element: GModelElement | undefined, edit: Record<string, unknown>): boolean {
    const facts = (element as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.FACTS];
    if (!Array.isArray(facts)) {
        return false;
    }
    return facts.some(fact => (factLinesOf((fact as { lines?: unknown } | null)?.lines) ?? [])
        .some(line => (line.edits ?? []).some(offered => isDeepStrictEqual(offered.edit, edit))));
}

@injectable()
export class FactLineEditOperationHandler extends OperationHandler {
    readonly operationType = FactLineEditOperation.KIND;
    override readonly label = 'Edit';

    @inject(ModelState)
    protected override modelState!: ModelState;

    @inject(SidecarInvoker)
    protected readonly sidecar!: SidecarInvoker;

    createCommand(operation: Action): MaybePromise<Command | undefined> {
        if (!FactLineEditOperation.is(operation)) {
            return undefined;
        }
        const root = this.modelState.root;
        const target = viewEditTarget(root);
        const element = this.modelState.index.find(operation.elementId) ?? (root?.id === operation.elementId ? root : undefined);
        if (!target || !root || !offersFactLineEdit(element, operation.edit) || pressedModels.has(root)) {
            return undefined;
        }
        pressedModels.add(root);
        const command: ReversibleWorkspaceEditCommand = new ReversibleWorkspaceEditCommand({
            label: operation.label + this.sidecar.undoLabelSuffix(),
            uri: target.document,
            computeEdits: async () => {
                let written = false;
                try {
                    const before = await readAuthoritativeSourceText(target.document);
                    if (!(await this.write(target, operation.edit))) {
                        return undefined;
                    }
                    written = true;
                    // What the producer wrote, read from the disk it wrote to: the
                    // document catches up later, and the undo compares with it.
                    (command as any)._sourceBeforeText = before;
                    (command as any)._sourceAfterText = await readAuthoritativeSourceText(target.document);
                    return [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')];
                } finally {
                    if (!written) {
                        pressedModels.delete(root);
                    }
                }
            }
        });
        return command;
    }

    /** Have the producer make `edit`, asking the person first where it says the edit reaches further; whether it did. */
    protected async write(target: ViewEditTarget, edit: Record<string, unknown>): Promise<boolean> {
        // The args that name the view win over the producer's own of the same name.
        const send = (confirmed?: unknown) => this.sidecar.sendSidecarOpDetailed(target.fileUri, {
            op: this.sidecar.sidecarOp('viewEdit'),
            args: { edit, ...(confirmed !== undefined ? { confirmed } : {}), ...target.args }
        });
        let result = await send();
        // Asked again only a few times: a producer that never stops asking is refused.
        for (let asked = 0; !result.ok && result.code === NEEDS_CONFIRMATION && asked < MAX_CONFIRMATIONS; asked++) {
            const details = result.response?.diagnostic?.details as Record<string, unknown> | undefined;
            const confirm = details?.['confirm'];
            const agree = typeof confirm === 'string' && confirm.trim() !== '' ? confirm : 'Continue';
            const choice = await vscode.window.showWarningMessage(
                result.message ?? 'This edit changes more than the line it was made on.',
                { modal: true },
                agree
            );
            if (choice !== agree) {
                return false;
            }
            result = await send(details ?? true);
        }
        if (!result.ok) {
            void vscode.window.showWarningMessage(result.message ?? 'The edit was not made.');
        }
        return result.ok;
    }
}
