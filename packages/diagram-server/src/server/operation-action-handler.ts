import type { Action, MaybePromise, Operation } from '@eclipse-glsp/protocol';
import { ApplyLabelEditOperation, ChangeBoundsOperation, ChangeRoutingPointsOperation, CreateEdgeOperation, LayoutOperation, MessageAction } from '@eclipse-glsp/protocol';
import { inject, injectable } from 'inversify';
import { OperationActionHandler } from '@eclipse-glsp/server';
import { Operations, type OperationHandler } from '@eclipse-glsp/server';
import { EDIT_CHANGED_SINCE, EditOutcomeAction, EditScopeOperation, ToggleNodeOpenOperation, TogglePortBusOperation, WorkflowDiagramMetadata } from '@dialogram/shared';
import { WORKFLOW_LAYOUT_BOUNDARY_FLOW_OPERATION_KIND } from '../operations/layout-boundary-flow-handler';
import { WORKFLOW_LAYOUT_SERPENTINE_MESH_OPERATION_KIND } from '../operations/layout-serpentine-mesh-handler';
import { WORKFLOW_LAYOUT_FREE_PORTS_OPERATION_KIND, WORKFLOW_LAYOUT_UNTANGLED_OPERATION_KIND } from '../operations/layout-tuned-handler';
import { WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND } from '../operations/reroute-edges-avoid-overlaps-handler';
import { WORKFLOW_RESET_EDGE_ROUTES_OPERATION_KIND } from '../operations/reset-edge-routes-handler';
import { showsWhatItWrote } from './command-stack';
import { beginEdit, begunElsewhere, begunInAnotherView } from './source-revisions';
import { changesFileWhileStale } from './stale-graph';

/** What a stale graph still takes: the operations that change only the view, never the file. */
let viewOnlyOperations: ReadonlySet<string> | undefined;
export function staleGraphViewOperations(): ReadonlySet<string> {
    viewOnlyOperations ??= new Set<string>([
        ChangeBoundsOperation.KIND,
        ChangeRoutingPointsOperation.KIND,
        LayoutOperation.KIND,
        ToggleNodeOpenOperation.KIND,
        TogglePortBusOperation.KIND,
        WORKFLOW_LAYOUT_BOUNDARY_FLOW_OPERATION_KIND,
        WORKFLOW_LAYOUT_SERPENTINE_MESH_OPERATION_KIND,
        WORKFLOW_LAYOUT_UNTANGLED_OPERATION_KIND,
        WORKFLOW_LAYOUT_FREE_PORTS_OPERATION_KIND,
        WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND,
        WORKFLOW_RESET_EDGE_ROUTES_OPERATION_KIND
    ]);
    return viewOnlyOperations;
}

/** Said when an edit is refused because the graph on screen is the last one the file built. */
export const STALE_GRAPH_EDIT_REFUSED = 'The diagram is the last one the file built. Fix the error in the file to edit it again.';

/** Said when an edit is not made because what it was made on is not found in the drawing that came meanwhile, or does not offer it there. */
export const DRAWN_BEFORE_EDIT_REFUSED = 'The file has changed since this diagram was drawn. Wait for the new drawing, then try again.';

/** Said when an edit is not made because the editor shows another workflow than the one the edit was begun in. */
export const ANOTHER_VIEW_EDIT_REFUSED = 'This edit was not made: the editor shows another diagram now.';

/**
 * `operation` is not made, for what the diagram shows: `said` to the person,
 * and told to the field of a title it came from, which keeps what was typed.
 */
function notMade(operation: Action, said: string): Action[] {
    const { outcomeId } = operation as { outcomeId?: unknown };
    return [
        MessageAction.create(said, { severity: 'WARNING' }),
        ...(ApplyLabelEditOperation.is(operation) && typeof outcomeId === 'string'
            ? [EditOutcomeAction.create(outcomeId, { ok: false, code: EDIT_CHANGED_SINCE, message: said, warnings: [] })]
            : [])
    ];
}

@injectable()
export class WorkflowOperationActionHandler extends OperationActionHandler {
    constructor(@inject(Operations) actionKinds: string[]) {
        super(actionKinds);
    }

    override execute(action: Operation): MaybePromise<Action[]> {
        if (action.kind === CreateEdgeOperation.KIND) {
            const op = action as CreateEdgeOperation;
            console.log('[WorkflowOperationActionHandler] createEdge received', {
                elementTypeId: op.elementTypeId,
                sourceElementId: op.sourceElementId,
                targetElementId: op.targetElementId
            });
        } else {
            console.log('[WorkflowOperationActionHandler] operation received', { kind: action.kind });
        }

        // What it names is of the view it was begun in, and the one shown may
        // have something else of that id (source-revisions.ts).
        if (begunInAnotherView(this.modelState, action)) {
            return notMade(action, ANOTHER_VIEW_EDIT_REFUSED);
        }

        // A stale graph (stale-graph.ts) is read-only for every edit,
        // whichever way it comes (a tool, a key, a paste, the chat): the
        // palette and the menu hide the edits, and this refuses the rest.
        const rootArgs = (this.modelState?.root as { args?: Record<string, unknown> } | undefined)?.args;
        if (rootArgs?.[WorkflowDiagramMetadata.STALE_SINCE] !== undefined && changesFileWhileStale(action, staleGraphViewOperations())) {
            return notMade(action, STALE_GRAPH_EDIT_REFUSED);
        }

        return this.make(action);
    }

    /** The edit, on the version of the source it was begun on (source-revisions.ts). */
    private async make(action: Operation): Promise<Action[]> {
        const edit = beginEdit(this.modelState, action);
        try {
            if (edit.lost && changesFileWhileStale(action, staleGraphViewOperations())) {
                return notMade(action, DRAWN_BEFORE_EDIT_REFUSED);
            }
            return await super.execute(edit.operation);
        } finally {
            edit.end();
        }
    }

    /**
     * As GLSP's, but the model is not sent again after an edit the view
     * shows already and that was written: what was written is drawn next. And
     * an edit that was begun on another drawing than the one shown, of which
     * nothing can be made there, says so. An edit of a group is offered by its
     * frame, so one that the frame does not offer was begun on another too,
     * whether or not its producer says versions.
     */
    protected override async executeHandler(operation: Operation, handler: OperationHandler): Promise<Action[]> {
        const command = await handler.execute(operation);
        if (!command) {
            return (EditScopeOperation.is(operation) || begunElsewhere(this.modelState)) && changesFileWhileStale(operation, staleGraphViewOperations())
                ? notMade(operation, DRAWN_BEFORE_EDIT_REFUSED)
                : [];
        }
        await this.executeCommand(command);
        return showsWhatItWrote(command) ? [] : this.submitModel();
    }
}
