/**
 * An edit the producer offers on the frame of a group (`edits` on its scope),
 * chosen in the frame's context menu: sent back to it as `editScope`, with the
 * text it asks for first, where it asks for one. What it does is the
 * producer's to know; what it wrote is drawn when its document comes back.
 *
 * It may make a group: one without a place would have the whole diagram laid
 * out again. So a place is saved for one before the producer is asked, and
 * is the group's its answer names (`diagnostic.scope`); it goes with the undo,
 * and is dropped where the edit made none.
 */
import { Command, ModelState, OperationHandler, type Action, type GModelElement } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import * as vscode from 'vscode';
import { EditScopeOperation, groupEditsOf, WorkflowDiagramMetadata } from '@dialogram/shared';
import { NEW_GROUP_PLACE_KEY } from '@dialogram/diagram-server/server/frame-places';
import { placeForPart } from '@dialogram/diagram-server/server/group-geometry';
import { recordPlace } from '@dialogram/diagram-server/server/recorded-place';
import { LayoutPersistenceService } from '@dialogram/diagram-server/services/layout-persistence-service';
import { producerWriteCommand } from './producer-write';
import { SidecarInvoker } from './sidecar-invoker';

@injectable()
export class EditScopeOperationHandler extends OperationHandler {
    readonly operationType = EditScopeOperation.KIND;

    @inject(ModelState)
    protected override modelState!: ModelState;

    @inject(LayoutPersistenceService)
    @optional()
    protected readonly layoutPersistence?: LayoutPersistenceService;

    @inject(SidecarInvoker)
    protected readonly sidecar!: SidecarInvoker;

    createCommand(operation: Action): Command | undefined {
        const sourceUri = this.modelState.sourceUri;
        const view = this.modelState.root?.args;
        if (!EditScopeOperation.is(operation) || !sourceUri || view?.[WorkflowDiagramMetadata.READ_ONLY_VIEW] === true) {
            return undefined;
        }
        const frame = this.modelState.index.find(operation.elementId);
        const scope = frame?.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID];
        // (The diagram may have been drawn again since the menu was opened, without it.)
        const edit = groupEditsOf(frame).find(({ id }) => id === operation.edit);
        if (!edit || typeof scope !== 'string') {
            return undefined;
        }
        return producerWriteCommand({
            label: 'Edit Group' + this.sidecar.undoLabelSuffix(),
            sidecar: this.sidecar,
            failed: `'${edit.label}' was not done.`,
            request: async () => {
                const title = edit.ask === undefined ? undefined : (await vscode.window.showInputBox({ prompt: edit.ask }))?.trim();
                if (edit.ask !== undefined && !title) {
                    return undefined;
                }
                return {
                    fileUri: sourceUri,
                    payload: {
                        op: this.sidecar.sidecarOp('editScope'),
                        args: {
                            workflow: view?.['wf:workflowName'],
                            scope,
                            edit: edit.id,
                            ...(title !== undefined ? { title } : {})
                        }
                    }
                };
            },
            place: () => recordPlace(this.modelState, this.layoutPersistence, NEW_GROUP_PLACE_KEY, placeForPart(frame as GModelElement))
        });
    }
}
