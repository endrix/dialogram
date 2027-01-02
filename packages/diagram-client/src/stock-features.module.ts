/**
 * Stock workflow feature-UI module.
 *
 * The workflow feature half of the former `workflowDiagramModule`: the property
 * panel, the integrated chat panel, the navigation UI, the diagram mouse
 * listeners, the client-side action handlers for server-driven context-menu
 * actions, and the drag-time ELK live-drag router. None of this is neutral — a
 * custom-view consumer (mlir) brings its own feature set — so it ships as a
 * separate optional module, exported as `workflowFeaturesModule`, composed AFTER
 * the neutral base and (optionally) the stock views by `createDiagramContainer`.
 */
import { ContainerModule } from 'inversify';
import { ChangeBoundsTool, TYPES, bindAsService, configureActionHandler } from '@eclipse-glsp/client';
import { MoveAction } from '@eclipse-glsp/sprotty';
import { PropertyPanel } from './property-panel';
import { ChatPanel } from './chat-panel-integrated';
import { clientBehavior } from './profile';
import { WorkflowNavigationUi } from './navigation-ui';
import { WorkflowNetworkNavigationMouseListener } from './network-navigation-mouse-listener';
import { ViewerMouseListener } from './viewer-mouse-listener';
import { EdgeOpenMouseListener } from './edge-open-mouse-listener';
import { PortBusToggleMouseListener } from './port-bus-toggle';
import { bindNodeOpenToggle } from './node-open-toggle.module';
import { GroupTitleEditMouseListener } from './group-title-edit';
import { WhitespaceRootPropertiesMouseListener } from './whitespace-root-properties-mouse-listener';
import { WorkflowElkLiveDragRouter } from './elk-live-drag-router';
import { WorkflowChangeBoundsTool } from './change-bounds-drag-threshold';
import { LibavoidEdgeRouter } from './libavoid-edge-router';
import {
    RunStatusCommandAction,
    RunStatusCommandActionHandler,
    StatusSourceContextMenuItemProvider
} from './status-source-menu';
import { HierarchyOutlinePanel } from './hierarchy-outline';
import { NodeListOutlinePanel } from './node-list-outline';
import { TablesPanel } from './tables-panel';
import { FocusAfterLoadService, RevealNodeActionHandler } from './focus-after-load';
import { ReadOnlyViewMarker } from './read-only-view';
import { PlaceDefinitionActionHandler, ViewStateReporter } from './place-definition-handler';
import { NodeActionActionHandler } from './node-actions';
import { EditOutcomeAction, NodeActionAction, PlaceDefinitionAction, RevealNodeAction } from '@dialogram/shared';
import { EditOutcomeActionHandler } from './edit-outcome-action-handler';
import { preloadLibavoid } from './libavoid-loader';
import { LoadingIndicatorModelListener, installLoadingIndicator } from './loading-indicator';
import {
    WorkflowPromptLabelEditAction,
    WorkflowPromptLabelEditActionHandler,
    WorkflowPromptRenameEntityAction,
    WorkflowPromptRenameEntityActionHandler,
    WorkflowRerunFromHereAction,
    WorkflowRerunFromHereActionHandler,
    WorkflowOpenInOwnEditorAction,
    WorkflowOpenInOwnEditorActionHandler,
    WorkflowGoToErrorAction,
    WorkflowGoToErrorActionHandler,
    WorkflowOpenViewAction,
    WorkflowOpenViewActionHandler,
    WorkflowEditParametersAction,
    WorkflowEditParametersActionHandler,
    WorkflowEditAnnotationsAction,
    WorkflowEditAnnotationsActionHandler
} from './editing-action-handlers';

/**
 * Stock workflow feature UI: property panel, chat, navigation, mouse listeners,
 * action handlers, and the live-drag router.
 */
export const workflowFeaturesModule = new ContainerModule((bind, unbind, isBound, rebind) => {
    const context = { bind, unbind, isBound, rebind };

    // Workflow navigation UI (breadcrumbs + workflow/root picker).
    bind(WorkflowNavigationUi).toSelf().inSingletonScope();

    // Register property panel as both selection listener and model-root listener.
    // IGModelRootListener fires on every SetModelAction, so a node section can
    // update itself in place while a run streams, even when the selection
    // hasn't changed (`NodeSectionContribution.modelChanged`).
    bind(PropertyPanel).toSelf().inSingletonScope();
    bind(TYPES.ISelectionListener).toService(PropertyPanel);
    bind(TYPES.IGModelRootListener).toService(PropertyPanel);
    // The outcome of an edit a card asked for (`AnnotationEditor.readsEditOutcome`).
    configureActionHandler(context, EditOutcomeAction.KIND, EditOutcomeActionHandler);
    // No annotation editors, node sections or wizard templates of its own: a
    // product binds those in its own bundle's feature module.

    // The hierarchy outline, fed by the root model's `wf:hierarchy`. Shown only
    // when the product navigates nested workflows in place and the model
    // carries a hierarchy.
    bind(HierarchyOutlinePanel).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(HierarchyOutlinePanel);
    // The node list beside it, fed by `wf:nodeList`: one family's nodes across
    // the hierarchy (a workflow's viewers), when the product names one.
    bind(NodeListOutlinePanel).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(NodeListOutlinePanel);
    // The tables along the bottom, where the product binds some (diagram-tables.ts).
    bind(TablesPanel).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(TablesPanel);

    // Selects a node once the view it is in has loaded ("Go to Error").
    bind(FocusAfterLoadService).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(FocusAfterLoadService);

    // Hides the palette's tools while the view shown is read-only.
    bind(ReadOnlyViewMarker).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(ReadOnlyViewMarker);
    // "Add to Diagram" from a catalog: the host is told the view at each model, and names the node to create.
    bind(ViewStateReporter).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(ViewStateReporter);

    // The loading indicator: raised here for a product that starts the
    // diagram with a starter of its own (the stock starter has raised it
    // already, and a second call does nothing), and taken down when the model
    // it was waiting for arrives.
    installLoadingIndicator();
    bind(LoadingIndicatorModelListener).toSelf().inSingletonScope();
    bind(TYPES.IGModelRootListener).toService(LoadingIndicatorModelListener);

    // Register integrated chat panel (slides up from bottom of diagram).
    // Bound as an IDiagramStartup so GLSP eagerly instantiates it on diagram
    // startup — a plain singleton binding is never resolved, so the panel and
    // its floating toggle button would never be created.
    //
    // Only when the host has a chat backend to answer it. That eager startup is
    // what made the difference visible: with no backend the panel opened, sent
    // its first message to a host with no handler for it, logged an
    // unknown-method error, and gave up five seconds later — leaving a chat
    // button that could never answer.
    //
    // This module is the stock product's feature set, and a consumer composing
    // it without configuring chat is a normal thing to be: the header above
    // says as much. So the absence of a backend has to read as "no panel"
    // rather than as a panel that fails. The flag is derived by the platform
    // from the profile, so the two halves cannot disagree.
    if (clientBehavior().chatBackend !== false) {
        bind(ChatPanel).toSelf().inSingletonScope();
        bind(TYPES.IDiagramStartup).toService(ChatPanel);
        // Track the live diagram selection and mirror it into the chat runtime.
        bind(TYPES.ISelectionListener).toService(ChatPanel);
    }

    // Double-click navigation into nested networks.
    bindAsService(context, TYPES.MouseListener, WorkflowNetworkNavigationMouseListener);

    // Double-click on a node: what a product's openers open for it, else its
    // definition (every product relies on the latter).
    bindAsService(context, TYPES.MouseListener, ViewerMouseListener);

    // Double-click on diagram whitespace to show root/workflow properties.
    bindAsService(context, TYPES.MouseListener, WhitespaceRootPropertiesMouseListener);

    // Hover-edge open button to open the last-token file from an edge.
    bindAsService(context, TYPES.MouseListener, EdgeOpenMouseListener);

    // The toggle in front of a bus port's name opens or closes its bundle,
    // and the one in a node's header opens it in place. The view is laid out
    // again for either, scrolled so the toggled node stays where it was on
    // screen (node-open-toggle.module.ts).
    bindNodeOpenToggle(context);
    bindAsService(context, TYPES.MouseListener, PortBusToggleMouseListener);

    // The title of a group's frame, edited where its producer says it can be.
    bindAsService(context, TYPES.MouseListener, GroupTitleEditMouseListener);

    // Client-side handlers for server-driven context menu actions.
    configureActionHandler(context, WorkflowPromptLabelEditAction.KIND, WorkflowPromptLabelEditActionHandler);
    configureActionHandler(context, WorkflowPromptRenameEntityAction.KIND, WorkflowPromptRenameEntityActionHandler);
    configureActionHandler(context, WorkflowRerunFromHereAction.KIND, WorkflowRerunFromHereActionHandler);
    configureActionHandler(context, WorkflowOpenInOwnEditorAction.KIND, WorkflowOpenInOwnEditorActionHandler);
    configureActionHandler(context, WorkflowGoToErrorAction.KIND, WorkflowGoToErrorActionHandler);
    configureActionHandler(context, WorkflowOpenViewAction.KIND, WorkflowOpenViewActionHandler);
    // What a producer offers on a node or the canvas, to the product's command.
    configureActionHandler(context, NodeActionAction.KIND, NodeActionActionHandler);
    configureActionHandler(context, RevealNodeAction.KIND, RevealNodeActionHandler);
    configureActionHandler(context, PlaceDefinitionAction.KIND, PlaceDefinitionActionHandler);
    configureActionHandler(context, WorkflowEditParametersAction.KIND, WorkflowEditParametersActionHandler);
    configureActionHandler(context, WorkflowEditAnnotationsAction.KIND, WorkflowEditAnnotationsActionHandler);

    // The profile's status source on the canvas's context menu ("Show <label>",
    // "Clear <label>"), merged with the server's items; nothing without one.
    bindAsService(context, TYPES.IContextMenuItemProvider, StatusSourceContextMenuItemProvider);
    configureActionHandler(context, RunStatusCommandAction.KIND, RunStatusCommandActionHandler);

    // Ignore the pixel or two of pointer travel a double-click carries, so
    // navigating into a nested network no longer nudges the node and triggers a
    // reroute. `changeBoundsToolModule` (a DEFAULT_MODULE, loaded before this
    // one) binds `bind(ChangeBoundsTool).toSelf()` + `IDefaultTool` as a
    // `toService` alias, so rebinding the class alone redirects the alias too.
    rebind(ChangeBoundsTool).to(WorkflowChangeBoundsTool).inSingletonScope();

    // Drag-time rerouting: client streams MoveAction updates; server recomputes routes (ELK fixed).
    // The moved node's edges are hidden through the drag and drawn again once
    // a route for the node's new place is in the model (`isEdgeHiddenForDrag`).
    configureActionHandler(context, MoveAction.KIND, WorkflowElkLiveDragRouter);

    // The live tier: edges routed in the webview during a drag, with the same
    // router and the same anchors the server uses on commit, so the committed
    // route replaces the live one without a visible jump.
    //
    // Loading is kicked off here and never awaited: `IEdgeRouter.route()` is
    // synchronous, so the router simply routes straight lines until the WASM is
    // ready rather than blocking the first frames.
    bindAsService(context, TYPES.IEdgeRouter, LibavoidEdgeRouter);
    void preloadLibavoid();
});
