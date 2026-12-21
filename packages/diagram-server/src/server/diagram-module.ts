/**
 * Workflow GLSP Diagram Module
 *
 * Diagram-level DI configuration for Workflow network diagrams.
 * Extends GModelDiagramModule to provide Workflow-specific diagram configuration.
 */

import 'reflect-metadata';

import {
    ActionDispatcher,
    ActionHandlerConstructor,
    BindingTarget,
    CommandStack,
    ContextMenuItemProvider,
    DiagramConfiguration,
    GModelDiagramModule,
    InstanceMultiBinding,
    ModelSubmissionHandler,
    OperationHandlerConstructor,
    RequestContextActionsHandler,
    RequestEditValidationHandler,
    RequestMarkersHandler,
    RequestNavigationTargetsActionHandler,
    RequestPopupModelActionHandler,
    RequestTypeHintsActionHandler,
    ResolveNavigationTargetsActionHandler,
    SaveModelActionHandler,
    SourceModelStorage,
    ToolPaletteItemProvider
} from '@eclipse-glsp/server';
import { injectable } from 'inversify';
import { WORKFLOW_DIAGRAM_TYPE, type EditStrategy } from '@dialogram/shared';
import { WorkflowSourceModelStorage } from './source-model-storage';
import { LoadCancellingActionDispatcher } from './load-cancelling-dispatcher';
import { ReadOnlySourceModelStorage } from './read-only-source-model-storage';
import { WorkflowDiagramConfiguration } from './diagram-configuration';
import {
    WorkflowModelSubmissionHandler,
    WorkflowRequestModelActionHandler,
    WorkflowComputedBoundsActionHandler,
    WorkflowLayoutOperationHandler
} from './diagram-action-handlers';
import { WorkflowOperationActionHandler } from './operation-action-handler';
import { WorkflowUndoRedoActionHandler } from './undo-redo-action-handler';
import { WorkflowCommandStack, WorkflowCompoundOperationHandler } from './command-stack';
import { WorkflowToolPaletteItemProvider } from './tool-palette-provider';
import { WorkflowContextMenuItemProvider } from './context-menu-item-provider';
import { WorkflowLabelEditValidator } from './label-edit-validator';
import { EditOutcomeReceiptActionHandler } from './edit-outcome-receipts';
import { WorkflowRequestCheckEdgeActionHandler } from './request-check-edge-action-handler';
import { WorkflowRequestClipboardDataActionHandler } from './request-clipboard-data-action-handler';
import { WorkflowChangeBoundsOperationHandler } from '../operations/change-bounds-handler';
import { WorkflowResetEdgeRoutesOperationHandler } from '../operations/reset-edge-routes-handler';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../operations/reroute-edges-avoid-overlaps-handler';
import { WorkflowTogglePortBusOperationHandler } from '../operations/toggle-port-bus-handler';
import { WorkflowToggleNodeOpenOperationHandler } from '../operations/toggle-node-open-handler';
import { ApplyPortOrdersOperationHandler } from '../untangle/apply-port-orders-handler';
import { WorkflowLayoutBoundaryFlowOperationHandler } from '../operations/layout-boundary-flow-handler';
import { WorkflowLayoutSerpentineMeshOperationHandler } from '../operations/layout-serpentine-mesh-handler';
import { WorkflowLayoutFreePortsOperationHandler, WorkflowLayoutUntangledOperationHandler } from '../operations/layout-tuned-handler';
import { WorkflowChangeRoutingPointsOperationHandler } from '../operations/change-routing-points-handler';
import { isDiagramOperationModule } from './operation-modules';

/**
 * Workflow Diagram Module
 * 
 * Extends GModelDiagramModule to configure Workflow-specific bindings for:
 * - Diagram configuration
 * - Operation handlers
 * - Tool palette
 * - Edge creation checking
 */
@injectable()
export class WorkflowDiagramModule extends GModelDiagramModule {

    /**
     * @param options `edits: 'read-only'` applies two guards for the session: (1) it skips
     * operation-handler configuration entirely (no write operations are ever registered -- see
     * {@link configureOperationHandlers}), and (2) it binds {@link ReadOnlySourceModelStorage}
     * instead of {@link WorkflowSourceModelStorage}, whose `saveSourceModel` is a no-op so
     * `SaveModelAction` never writes the document back to disk (see {@link bindSourceModelStorage}).
     * Omitted/undefined keeps today's default (editable) behavior, byte-identical to before this
     * option existed.
     */
    constructor(
        private readonly options?: {
            edits?: EditStrategy;
        }
    ) {
        super();
    }

    /**
     * The diagram type this module handles
     */
    get diagramType(): string {
        return WORKFLOW_DIAGRAM_TYPE;
    }

    /**
     * Bind the source model storage. Read-only sessions bind {@link ReadOnlySourceModelStorage}
     * so `saveSourceModel` is a no-op -- see the constructor doc comment.
     */
    protected bindSourceModelStorage(): BindingTarget<SourceModelStorage> {
        return this.options?.edits === 'read-only' ? ReadOnlySourceModelStorage : WorkflowSourceModelStorage;
    }

    /**
     * The command stack: GLSP's, keeping no command that changed nothing, so
     * an edit refused does not stand between Undo and the edits before it
     * (see {@link WorkflowCommandStack}).
     */
    protected override bindCommandStack(): BindingTarget<CommandStack> {
        return WorkflowCommandStack;
    }

    /**
     * Bind the Workflow diagram configuration
     */
    protected bindDiagramConfiguration(): BindingTarget<DiagramConfiguration> {
        return WorkflowDiagramConfiguration;
    }

    /**
     * Configure operation handlers for Workflow diagram operations.
     * We do NOT call super.configureOperationHandlers() because it registers
     * default handlers (GModelDeleteOperationHandler, etc.) that conflict with
     * our custom handlers. We register all needed handlers ourselves.
     */
    protected override configureOperationHandlers(
        binding: InstanceMultiBinding<OperationHandlerConstructor>
    ): void {
        // DO NOT call super - it registers default delete/reconnect handlers
        // that would conflict with ours and cause "Key is already registered" warnings
        // super.configureOperationHandlers(binding);

        // A read-only session used to return here, registering nothing at all.
        //
        // That read "read-only" as "no operations", when what it has to mean is
        // "no operations that change the SOURCE". The handlers below the
        // read-only guard are the ones that do; the handlers above it only ever
        // touch presentation — where a node sits, how an edge is routed — and
        // that lives in the separate layout file, never in the document the
        // diagram was generated from.
        //
        // Registering none of them made a read-only diagram one that cannot be
        // laid out. The layout entries in the context menu are offered
        // unconditionally, so they all appeared and all did nothing when
        // clicked: no handler was bound for the operation they dispatch, and a
        // GLSP operation nobody handles fails silently. Dragging a node did not
        // persist either, so the arrangement someone made by hand to compensate
        // was gone on the next open.
        //
        // A generated diagram is exactly the kind that most needs laying out,
        // because nobody placed its nodes by hand in the first place.
        //
        // Writing back to the source stays impossible regardless of what is
        // registered here: `ReadOnlySourceModelStorage.saveSourceModel` is a
        // no-op for these sessions, so this widens what a reader can rearrange
        // without widening what they can alter.

        // Essential handlers from DiagramModule that we must include:
        binding.add(WorkflowCompoundOperationHandler);
        // Use our custom layout handler instead of default (which only works in MANUAL mode)
        binding.add(WorkflowLayoutOperationHandler);

        // Persist node moves (ChangeBoundsOperation)
        binding.add(WorkflowChangeBoundsOperationHandler);

        // Manual bendpoints / edge routing edits
        binding.add(WorkflowChangeRoutingPointsOperationHandler);

        // Routing utilities
        binding.add(WorkflowLayoutBoundaryFlowOperationHandler);
        binding.add(WorkflowLayoutSerpentineMeshOperationHandler);
        binding.add(WorkflowLayoutUntangledOperationHandler);
        binding.add(WorkflowLayoutFreePortsOperationHandler);
        binding.add(WorkflowResetEdgeRoutesOperationHandler);
        binding.add(WorkflowRerouteEdgesAvoidOverlapsOperationHandler);
        // Opening a bundle is presentation too: it is saved in the layout file.
        binding.add(WorkflowTogglePortBusOperationHandler);
        // So is opening a node that holds a graph of its own.
        binding.add(WorkflowToggleNodeOpenOperationHandler);
        // And an untangle applied: its layout, with the port orders it draws.
        // Only a product's writer puts an order into the source, and a
        // read-only product binds none (source-port-order-writer.ts).
        binding.add(ApplyPortOrdersOperationHandler);

        // Everything above is presentation or discovery, and safe for a session
        // that may not edit. Everything below writes to the source, so this is
        // where a read-only session stops.
        if (this.options?.edits === 'read-only') {
            return;
        }

        // Consumer-supplied operation modules (e.g. the toolkit's source-editing handlers, which
        // live outside core). Each module registers its handlers after the neutral in-core set
        // above; order is irrelevant (every handler responds to a distinct operation kind). Modules
        // arrive as opaque handles on `EditStrategy.operationModules` -- narrow each to the concrete
        // contract before invoking it.
        const edits = this.options?.edits;
        if (edits) {
            for (const module of edits.operationModules) {
                if (isDiagramOperationModule(module)) {
                    module.configure(binding);
                }
            }
        }
    }

    /**
     * Configure action handlers for Workflow diagram.
     * 
     * We do NOT call super.configureActionHandlers() because it registers
     * the default ComputedBoundsActionHandler which throws "Invalid Route!"
     * when an edge route has fewer than 2 points. This can happen during
     * live updates when the diagram is being refreshed while the user is typing.
     * 
     * Instead, we manually register all handlers from the parent classes,
     * replacing ComputedBoundsActionHandler with our custom WorkflowComputedBoundsActionHandler.
     */
    protected override configureActionHandlers(
        binding: InstanceMultiBinding<ActionHandlerConstructor>
    ): void {
        // DO NOT call super - it registers ComputedBoundsActionHandler which throws on invalid routes
        // super.configureActionHandlers(binding);
        
        // Handlers from DiagramModule (except ComputedBoundsActionHandler)
        // Use our custom handler that suppresses notifications for polling refreshes
        binding.add(WorkflowRequestModelActionHandler);
        binding.add(RequestContextActionsHandler);
        binding.add(RequestTypeHintsActionHandler);
        binding.add(WorkflowOperationActionHandler);
        binding.add(WorkflowRequestCheckEdgeActionHandler);
        binding.add(RequestMarkersHandler);
        binding.add(RequestPopupModelActionHandler);
        binding.add(RequestEditValidationHandler);
        binding.add(RequestNavigationTargetsActionHandler);
        binding.add(ResolveNavigationTargetsActionHandler);
        binding.add(SaveModelActionHandler);
        // Graceful undo/redo: the host document stack owns durable undo, so a glspUndo that
        // arrives after a source reload reset the in-memory stack must not error the client.
        binding.add(WorkflowUndoRedoActionHandler);
        
        // Our custom handler instead of ComputedBoundsActionHandler
        binding.add(WorkflowComputedBoundsActionHandler);

        // Clipboard handler: provide Workflow-specific clipboard payload
        binding.add(WorkflowRequestClipboardDataActionHandler);

        // A panel's answer to the outcome of an edit it asked for (edit-outcome-receipts.ts).
        binding.add(EditOutcomeReceiptActionHandler);
    }

    /**
     * Bind the tool palette item provider for Workflow diagram
     */
    protected override bindToolPaletteItemProvider(): BindingTarget<ToolPaletteItemProvider> | undefined {
        return WorkflowToolPaletteItemProvider;
    }

    protected override bindLabelEditValidator() {
        return WorkflowLabelEditValidator;
    }

    /**
     * Bind the context menu item provider (server-driven context actions).
     */
    protected override bindContextMenuItemProvider(): BindingTarget<ContextMenuItemProvider> | undefined {
        return WorkflowContextMenuItemProvider;
    }

    /**
     * Bind the custom model submission handler with debug logging
     */
    protected override bindModelSubmissionHandler(): BindingTarget<ModelSubmissionHandler> {
        return WorkflowModelSubmissionHandler;
    }

    /**
     * GLSP's dispatcher, which also abandons a load whose reader has gone:
     * the editor closed, or a newer request for the model arrived (see
     * `load-cancellation.ts`).
     */
    protected override bindActionDispatcher(): BindingTarget<ActionDispatcher> {
        return LoadCancellingActionDispatcher;
    }
}
