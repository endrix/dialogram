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
 *
 * So the view may still have the node in the group it was in when it is moved
 * again. Where it is by then is where the last edit put it: moved inside that,
 * it only has another place, which is a change of place like any other, and
 * asks for nothing. Moved on from there, it is another edit.
 */
import { ChangeBoundsOperation, ChangeContainerOperation, type Point } from '@eclipse-glsp/protocol';
import { Command, GNode, ModelState, OperationHandler, OperationHandlerRegistry, type Action, type GModelElement, type MaybePromise } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import { goesBetweenGroups, nodeAddressOf, takesNodes, WorkflowDiagramMetadata } from '@dialogram/shared';
import { absolutePosition, routeKeysOfEdgesAt } from '@dialogram/diagram-server/routing/persisted-edge-routes';
import { groupIdIn, groupPlaceKeyOf, placeInGroup } from '@dialogram/diagram-server/server/frame-places';
import { awaitedGroupOf, nodeLayoutKeyOf } from '@dialogram/diagram-server/server/layout-snapshot';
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

    /** Has what moves a node in what it is in. */
    @inject(OperationHandlerRegistry)
    @optional()
    protected readonly handlers?: OperationHandlerRegistry;

    createCommand(operation: Action): MaybePromise<Command | undefined> {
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
        const mayGo = node !== undefined && goesBetweenGroups(node)
            && (onDiagram || (takesNodes(group) && typeof scope === 'string'));
        const own = nodeLayoutKeyOf(node);
        const into = typeof scope === 'string' ? groupPlaceKeyOf(scope) : '';
        const awaited = awaitedGroupOf(this.modelState, node);
        const isThere = awaited === undefined ? node?.parent === (group ?? root) : awaited === into;
        const moves = mayGo && !isThere;
        // (It was drawn with the line it had before the edit that has put it where it is.)
        const address = { ...nodeAddressOf(root, node), ...(awaited === undefined ? {} : { nodeScope: groupIdIn(awaited), nodeSource: undefined }) };
        const key = own && placeKeyIn(root, into, String(name), own);
        const place = operation.location && group ? placeInGroup(group, operation.location) : operation.location;
        const again = mayGo && isThere && place && node instanceof GNode ? this.movedTo(node, place) : undefined;
        if (again) {
            return again;
        }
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

    /** `node` moved to `place` (absolute) in what it is in. */
    private movedTo(node: GNode, place: Point): MaybePromise<Command | undefined> {
        const [from, at] = [absolutePosition(node), node.position];
        const change = ChangeBoundsOperation.create([{
            elementId: node.id, newSize: { ...node.size }, newPosition: { x: at.x + place.x - from.x, y: at.y + place.y - from.y }
        }]);
        return this.handlers?.getOperationHandler(change)?.execute(change);
    }
}
