import { Operation } from '@eclipse-glsp/protocol';
import { OperationHandler, ModelState, type Command, type MaybePromise } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import * as vscode from 'vscode';
import { readAuthoritativeSourceText } from './authoritative-source-text';
import { takesNodes, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata } from '@dialogram/shared';
import type { DiagramClipboardItem, WorkflowDiagramModel } from '@dialogram/shared';
import { ReversibleWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { buildClipboardPayload, type DiagramClipboardPayload } from '@dialogram/diagram-server/clipboard/clipboard';
import { SidecarInvoker } from './sidecar-invoker';
import { recreateItems } from './recreate-items';

const WORKFLOW_DUPLICATE_OPERATION_KIND = 'dialogram.duplicate' as const;

interface DuplicateOperation extends Operation {
    kind: typeof WORKFLOW_DUPLICATE_OPERATION_KIND;
    elementIds: string[];
}

@injectable()
export class DuplicateOperationHandler extends OperationHandler {
    static readonly KIND = WORKFLOW_DUPLICATE_OPERATION_KIND;

    @inject(ModelState)
    protected override modelState!: ModelState;

    @inject(SidecarInvoker)
    protected readonly sidecar!: SidecarInvoker;

    override operationType = WORKFLOW_DUPLICATE_OPERATION_KIND;

    override createCommand(operation: DuplicateOperation): MaybePromise<Command | undefined> {
        const diagramModel = this.modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as WorkflowDiagramModel | undefined;
        const sourceUri = this.modelState.sourceUri ?? diagramModel?.documentUri;
        if (!diagramModel || !sourceUri) {
            return undefined;
        }

        const vscodeUri = vscode.Uri.parse(sourceUri);

        const command = new ReversibleWorkspaceEditCommand({
            label: 'Duplicate',
            uri: vscodeUri,
            computeEdits: async () => {
                const beforeText = (await vscode.workspace.openTextDocument(vscodeUri)).getText();
                // Each with the group it is in, where the copy is made too.
                const scopes = new Map<DiagramClipboardItem, string | undefined>((operation.elementIds ?? []).flatMap(id =>
                    buildClipboardPayload(this.modelState, sourceUri, [id]).items.map(item => [item, this.groupOf(id)] as const)));
                const payload: DiagramClipboardPayload = { version: 1, sourceUri, items: [...scopes.keys()] };
                if (payload.items.length === 0) return undefined;
                const workflowName = this.modelState.root.args?.['wf:workflowName'] as string | undefined;
                const takenResp = await this.sendSidecarList(sourceUri, {
                    op: this.sidecar.sidecarOp('listInstanceNames'),
                    args: { workflow: workflowName }
                });
                const taken = new Set((takenResp?.diagnostic?.names as string[] | undefined) ?? []);
                const fileBeforeWrite = await recreateItems(this.sidecar, sourceUri, workflowName, payload, taken, item => scopes.get(item));
                if (fileBeforeWrite === undefined) {
                    return undefined;
                }
                (command as any)._fileBeforeWrite = fileBeforeWrite;
                const afterText = await readAuthoritativeSourceText(vscodeUri);
                (command as any)._sourceBeforeText = beforeText;
                (command as any)._sourceAfterText = afterText;
                return [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')];
            },
        });
        return command;
    }

    /** The group that takes nodes in which the element is, by its producer's id. */
    private groupOf(id: string): string | undefined {
        const group = (this.modelState.index.find(id) as { parent?: { args?: Record<string, unknown> } } | undefined)?.parent;
        const scope = takesNodes(group) ? group?.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] : undefined;
        return typeof scope === 'string' ? scope : undefined;
    }

    private async sendSidecarList(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<any | undefined> {
        return this.sidecar.sendSidecarList(sourceUri, payload);
    }
}
