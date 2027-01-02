/**
 * A node dragged into a group that takes nodes, out of it, or from one to
 * another: what the group holds is written in the source, so the producer
 * moves it (`moveNode`).
 *
 * The node is not moved in the model here. What the producer wrote is drawn
 * when its document comes back, with the place the node was dropped at, saved
 * before the producer writes; until then the view keeps the node where it was
 * dropped. One the producer refuses goes back to where it was: the model, as
 * it is, is sent again.
 */
import { ChangeContainerOperation } from '@eclipse-glsp/protocol';
import { Command, ModelState, OperationHandler, type Action, type GModelElement } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import { goesBetweenGroups, nodeAddressOf, takesNodes, WorkflowDiagramMetadata } from '@dialogram/shared';
import { routeKeysOfEdgesAt } from '@dialogram/diagram-server/routing/persisted-edge-routes';
import { groupPlaceKeyOf, placeInGroup } from '@dialogram/diagram-server/server/frame-places';
import { nodeLayoutKeyOf } from '@dialogram/diagram-server/server/layout-snapshot';
import { placeKeyIn } from '@dialogram/diagram-server/server/nodes-of-one-name';
import { recordPlace } from '@dialogram/diagram-server/server/recorded-place';
import { LayoutPersistenceService } from '@dialogram/diagram-server/services/layout-persistence-service';
import { producerWriteCommand } from './producer-write';
import { SidecarInvoker } from './sidecar-invoker';

@injectable()
export class MoveNodeOperationHandler extends OperationHandler {
    readonly operationType = ChangeContainerOperation.KIND;

    @inject(ModelState)
    protected override modelState!: ModelState;

    @inject(LayoutPersistenceService)
    @optional()
    protected readonly layoutPersistence?: LayoutPersistenceService;

    @inject(SidecarInvoker)
    protected readonly sidecar!: SidecarInvoker;

    createCommand(operation: Action): Command | undefined {
        const sourceUri = this.modelState.sourceUri;
        if (!ChangeContainerOperation.is(operation) || !sourceUri) {
            return undefined;
        }
        const root = this.modelState.root;
        const node = this.modelState.index.find(operation.elementId);
        const onDiagram = operation.targetContainerId === root.id;
        const group = onDiagram ? undefined : this.modelState.index.find(operation.targetContainerId);
        const args = node?.args ?? {};
        const name = args[WorkflowDiagramMetadata.ENTITY_NAME];
        const scope = group?.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID];
        // Said again here of the model the server has: the client judged the
        // drop by the one it shows. One that may not be made asks for
        // nothing, and the node goes back.
        const moves = node !== undefined && goesBetweenGroups(node)
            && (onDiagram || (takesNodes(group) && typeof scope === 'string'))
            && node.parent !== (group ?? root);
        const address = nodeAddressOf(root, node);
        const own = nodeLayoutKeyOf(node);
        const into = typeof scope === 'string' ? groupPlaceKeyOf(scope) : '';
        const key = own && placeKeyIn(root, into, String(name), own);
        const place = operation.location && group ? placeInGroup(group, operation.location) : operation.location;
        const outdated = moves ? routeKeysOfEdgesAt(root, node as GModelElement) : undefined;
        return producerWriteCommand({
            label: 'Move Node' + this.sidecar.undoLabelSuffix(),
            sidecar: this.sidecar,
            failed: `'${String(name)}' was not moved.`,
            shownAlready: true,
            request: () => moves
                ? {
                    fileUri: sourceUri,
                    payload: {
                        op: this.sidecar.sidecarOp('moveNode'),
                        args: {
                            workflow: root.args?.['wf:workflowName'],
                            name,
                            ...address,
                            ...(group ? { scope } : {})
                        }
                    }
                }
                : undefined,
            place: async () => key === undefined ? undefined : recordPlace(this.modelState, this.layoutPersistence, key, place, outdated, own, into)
        });
    }
}
