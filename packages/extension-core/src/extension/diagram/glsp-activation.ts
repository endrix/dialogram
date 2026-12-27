/**
 * Workflow GLSP Extension Activation
 * 
 * Handles the GLSP integration activation for the Workflow VS Code extension.
 * This module sets up the GLSP server, connector, and editor provider.
 */

import 'reflect-metadata';

import {
    GlspVscodeConnector,
    configureDefaultCommands
} from '@eclipse-glsp/vscode-integration';
import {
    Action,
    ActionMessage,
    NavigateToExternalTargetAction,
    RequestModelAction,
    TriggerLayoutAction,
    FitToScreenAction,
    UndoAction,
    RedoAction
} from '@eclipse-glsp/protocol';
import * as vscode from 'vscode';
import * as path from 'node:path';
import type { ContainerModule } from 'inversify';
import { registerWorkflowEditorProvider } from './diagram-editor-provider';
import { centerKeepingZoom } from './viewport-commands';
import type { DiagramViewRecord, WorkflowEditorProvider } from './diagram-editor-provider';
import { requestOfView } from './reloaded-view';
import { ExecutionOverlayRegistry } from './execution-overlay';
import { forwardExecutionOverlayStates, forwardOverlayBatch, type ExecutionOverlayWebviewSink } from './execution-overlay-bridge';
import { releasingAtRunStart, runRefreshOptions } from './run-start-release';
import { placeDefinition } from './place-definition';
import { registerStatusSource } from './status-source';
import { OutlineHost } from './outline-host';
import { openabilityOf, registerMarkedSources } from './marked-sources-vscode';
import {
    activeSourceInWindow,
    readRequestedNetworkName,
    refreshCommand,
    refreshDiagramModels,
    resolveDiagramOpenTarget,
    sizeOfFile,
    type DiagramOpenTargetArg,
    type RefreshHost,
    type RefreshRequest
} from './open-diagram-target';
import { matchesSourceExtension, sourceFileNoun } from './source-extensions';
import { normalizeSourceUriKey } from '@dialogram/diagram-server/server/uri-keys';
import { routeDiagramChat, type DocumentChatHost } from './diagram-chat-routing';
import { executeViewerCommand, executeViewerOpen, executeViewerReveal } from './viewer-actions';
import { registerLauncher } from './launcher';
import { decideDiagramOpen } from './diagram-open-decision';
import { readMcpServerUrl } from './mcp-server-url';
import { composeStorageRuntimeOptions } from './profile-storage-options';
import { elkServerOptionsOf, formerElkServerKeysInUse, isSetIn } from './profile-elk-server-options';
import { openReference } from './open-reference-host';
import { type DiagramChatConfirm, type DiagramChatConfirmAnswer, type DiagramChatTask, type DiagramProfile, type DiagramRunAnswer, type DiagramRunEnd, type DiagramRunHost, type DiagramRunQuestion } from '../../api';
import {
    inPlace, isSerializedRange, openColumnFor, openWithArguments, parseSerializedRangeArg, parseShowOptionsArg, plainOpenOptions,
    registerDiagramViewType, serializedRangeToVscodeRange
} from './open-in-place';
import { producerNamedDefinition } from './producer-definition';
import { ViewOptionsHost, viewOptionsOfProfile } from './view-options-host';

// Define the diagram type constant locally to avoid import
const WORKFLOW_DIAGRAM_TYPE = 'cal-network-diagram';

const OPEN_DIAGRAM_ARG = 'cal:openDiagram';
const NETWORK_NAME_ARG = 'cal:networkName';
const GRAPH_SOURCE_URI_ARG = 'cal:graphSourceUri';
const ROOT_WORKFLOW_ARG = 'cal:rootWorkflow';
const INSTANCE_PATH_ARG = 'cal:instancePath';
const NAV_TRAIL_ARG = 'wf:navTrail';
const RUN_ID_ARG = 'wf:runId';
const NAVIGATE_PREFER_DEFINITION_ARG = 'wf:navigatePreferDefinition';
const NAVIGATE_SOURCE_URI_ARG = 'wf:navigateSourceUri';
const NAVIGATE_SOURCE_RANGE_ARG = 'wf:navigateSourceRange';
const NAVIGATE_SYMBOL_ARG = 'wf:navigateSymbol';
// A property-panel link (diagram-client `open-target.ts`): resolve, then open.
const OPEN_REFERENCE_ARG = 'wf:openReference';
const REFERENCE_BASE_ARG = 'wf:referenceBase';

// Viewer actions (sent from the webview via NavigateToExternalTargetAction).
const VIEWER_ACTION_ARG = 'wf:viewerAction';
const VIEWER_VIEW_TYPE_ARG = 'wf:viewerViewType';
const VIEWER_COMMAND_ARG = 'wf:viewerCommand';
const VIEWER_COMMAND_ARGS_ARG = 'wf:viewerCommandArgs';
const VIEWER_LEFT_URI_ARG = 'wf:viewerLeftUri';
const VIEWER_RIGHT_URI_ARG = 'wf:viewerRightUri';
const VIEWER_TITLE_ARG = 'wf:viewerTitle';
const VIEWER_MESSAGE_ARG = 'wf:viewerMessage';


// Client-side action kind (handled by @eclipse-glsp/client gridModule).
// Do NOT import from '@eclipse-glsp/client' here because the package loads CSS.
const SHOW_GRID_ACTION_KIND = 'showGrid';
const NAVIGATION_RACE_WINDOW_MS = 2500;

// When opening a new diagram editor (cross-file drill-down), we stash the target
// network name and inject it into the first RequestModelAction for that file.
// These maps are transient per-activation state, threaded via GlspActivationState
// (see the `pending*BySourceUri` / `recentNavigationBySourceUri` fields below).

function parseExternalTargetUri(value: string): vscode.Uri | undefined {
    const trimmed = value.trim();
    if (trimmed === '') {
        return undefined;
    }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
        try {
            return vscode.Uri.parse(trimmed);
        } catch {
            return undefined;
        }
    }
    if (path.isAbsolute(trimmed)) {
        return vscode.Uri.file(trimmed);
    }
    try {
        return vscode.Uri.parse(trimmed);
    } catch {
        return undefined;
    }
}


type NavigationTrailEntry = {
    sourceUri?: string;
    workflowName?: string;
    workflowInstanceName?: string;
    /** A crumb that is a view of the unit: kept, so a trail rewritten here still says it. */
    view?: string;
    viewLabel?: string;
    viewOf?: 'instance';
    /** An instance answered by a past run: kept, so the views in it are still drawn from it. */
    recordedRun?: string;
};


function parseNavigationTrail(raw: unknown): NavigationTrailEntry[] {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return [];
    }
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        const out: NavigationTrailEntry[] = [];
        for (const entry of parsed) {
            if (!entry || typeof entry !== 'object') {
                continue;
            }
            const sourceUri = typeof (entry as NavigationTrailEntry).sourceUri === 'string'
                ? (entry as NavigationTrailEntry).sourceUri
                : undefined;
            const workflowName = typeof (entry as NavigationTrailEntry).workflowName === 'string'
                ? (entry as NavigationTrailEntry).workflowName
                : undefined;
            const workflowInstanceName = typeof (entry as NavigationTrailEntry & { workflowInstanceName?: string }).workflowInstanceName === 'string'
                ? (entry as NavigationTrailEntry & { workflowInstanceName?: string }).workflowInstanceName
                : undefined;
            const view = typeof (entry as NavigationTrailEntry).view === 'string' ? (entry as NavigationTrailEntry).view : undefined;
            const viewLabel = typeof (entry as NavigationTrailEntry).viewLabel === 'string' ? (entry as NavigationTrailEntry).viewLabel : undefined;
            const recordedRun = typeof (entry as NavigationTrailEntry).recordedRun === 'string' ? (entry as NavigationTrailEntry).recordedRun : undefined;
            if (sourceUri || workflowName) {
                out.push({
                    sourceUri,
                    workflowName,
                    ...(workflowInstanceName ? { workflowInstanceName } : {}),
                    ...(recordedRun ? { recordedRun } : {}),
                    ...(view
                        ? {
                            view,
                            ...(viewLabel ? { viewLabel } : {}),
                            ...((entry as NavigationTrailEntry).viewOf === 'instance' ? { viewOf: 'instance' as const } : {})
                        }
                        : {})
                });
            }
        }
        return out;
    } catch {
        return [];
    }
}

function rewriteNavigationTrailTargetSourceUri(
    raw: string | undefined,
    targetWorkflowName: string | undefined,
    targetSourceUri: string
): string | undefined {
    if (typeof raw !== 'string' || raw.trim() === '' || !targetWorkflowName || targetWorkflowName.trim() === '') {
        return raw;
    }

    const entries = parseNavigationTrail(raw);
    if (entries.length === 0) {
        return raw;
    }

    const rewritten = entries.map(entry => ({ ...entry }));
    const last = rewritten[rewritten.length - 1];
    if (last && typeof last.workflowName === 'string' && last.workflowName.trim() === targetWorkflowName.trim()) {
        last.sourceUri = normalizeSourceUriKey(targetSourceUri);
        return JSON.stringify(rewritten);
    }

    return raw;
}


function putPending<T>(map: Map<string, T>, rawUri: string, value: T): void {
    const key = normalizeSourceUriKey(rawUri);
    map.set(key, value);
    if (key !== rawUri) {
        map.set(rawUri, value);
    }
}

function getPending<T>(map: Map<string, T>, rawUri: string): T | undefined {
    const key = normalizeSourceUriKey(rawUri);
    return map.get(key) ?? map.get(rawUri);
}

function clearPending<T>(map: Map<string, T>, rawUri: string): void {
    const key = normalizeSourceUriKey(rawUri);
    map.delete(key);
    map.delete(rawUri);
}

export function rememberRecentNavigation(
    state: GlspActivationState,
    sourceUri: string,
    patch: { networkName?: string; navTrail?: string; runId?: string }
): void {
    const key = normalizeSourceUriKey(sourceUri);
    const existing = getPending(state.recentNavigationBySourceUri, sourceUri);
    const next = {
        networkName: patch.networkName ?? existing?.networkName,
        navTrail: patch.navTrail ?? existing?.navTrail,
        runId: patch.runId ?? existing?.runId,
        expiresAt: Date.now() + NAVIGATION_RACE_WINDOW_MS
    };
    putPending(state.recentNavigationBySourceUri, key, next);
}

/** Forget the run the recent memory of `sourceUri` adds to its requests; its view is kept. */
export function forgetRecentRun(state: GlspActivationState, sourceUri: string): void {
    const existing = getPending(state.recentNavigationBySourceUri, sourceUri);
    if (existing?.runId !== undefined) {
        putPending(state.recentNavigationBySourceUri, normalizeSourceUriKey(sourceUri), { ...existing, runId: undefined });
    }
}

export function getRecentNavigation(
    state: GlspActivationState,
    sourceUri: string
): { networkName?: string; navTrail?: string; runId?: string } | undefined {
    const hit = getPending(state.recentNavigationBySourceUri, sourceUri);
    if (!hit) {
        return undefined;
    }
    if (hit.expiresAt <= Date.now()) {
        clearPending(state.recentNavigationBySourceUri, sourceUri);
        return undefined;
    }
    return {
        networkName: hit.networkName,
        navTrail: hit.navTrail,
        runId: hit.runId
    };
}

function parseNavigateSymbolArg(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed !== '' ? trimmed : undefined;
}





/**
 * State scoped to a single {@link activateGlspIntegration} call, threaded through
 * the helper functions that previously read/wrote module-level singletons.
 */
export interface GlspActivationState {
    /** See {@link GlspIntegrationHandle.setRunQuestionHandler}. */
    runQuestionHandler?: RunQuestionHandler;
    /** See {@link GlspIntegrationHandle.setChatTaskHandler}. */
    chatTaskHandler?: ChatTaskHandler;
    /** See {@link GlspIntegrationHandle.setChatConfirmHandler}. */
    chatConfirmHandler?: ChatConfirmHandler;
    /** See {@link GlspIntegrationHandle.setDiagramChatHost}. */
    diagramChatHost?: DocumentChatHost;
    /** What the run driver tells as each of its runs ends: {@link GlspIntegrationHandle.onDidEndRun}. */
    runEnds: vscode.EventEmitter<DiagramRunEnd>;
    context: vscode.ExtensionContext;
    profile: DiagramProfile;
    // Transient cross-file drill-down handoff, scoped to this activation (per profile instance).
    pendingNetworkBySourceUri: Map<string, string>;
    pendingNavTrailBySourceUri: Map<string, unknown>;
    pendingRunIdBySourceUri: Map<string, string>;
    pendingGraphSourceUriBySourceUri: Map<string, string>;
    pendingRootWorkflowBySourceUri: Map<string, string>;
    pendingInstancePathBySourceUri: Map<string, unknown>;
    recentNavigationBySourceUri: Map<string, { networkName?: string; navTrail?: string; runId?: string; expiresAt: number }>;
}

function queueTraceVisibleStateKey(profile: DiagramProfile): string {
    return `${profile.commands.setQueueTraceVisible}.state`;
}

/**
 * Handle returned by {@link activateGlspIntegration}, exposing the connector
 * and editor provider created during activation alongside a disposable for
 * teardown.
 */
export interface GlspIntegrationHandle extends vscode.Disposable {
    connector: GlspVscodeConnector;
    editorProvider: WorkflowEditorProvider;
    /** Per-activation neutral execution-overlay seam (states + opaque events). */
    executionOverlay: ExecutionOverlayRegistry;
    /** The outline's rows on demand: what the profile handle reveals a row through. */
    outline: OutlineHost;
    /**
     * The in-host GLSP-MCP loopback server URL announced on the `initialize` handshake,
     * or `undefined` when MCP is disabled or no endpoint was announced. Read from the typed
     * initialize result (no stdout parsing). The chat runtime hands it to the agent clients.
     */
    mcpServerUrl?: string;
    /**
     * Who answers a running agent's question for a diagram. The run driver is
     * wired here, before the chat runtime exists; the profile runtime installs
     * the chat as the answerer once it is up. Unset, or `undefined` back, and
     * the driver falls back to a VS Code prompt.
     */
    setRunQuestionHandler(handler: RunQuestionHandler | undefined): void;
    /** Where the run driver's chat tasks go ("Fix with AI" on a failed run). */
    setChatTaskHandler(handler: ChatTaskHandler | undefined): void;
    /** Where the run driver's confirmations go (resuming a run the chat fixed). */
    setChatConfirmHandler(handler: ChatConfirmHandler | undefined): void;
    /**
     * The chat, for a diagram's session to put a card or a message to the
     * person (the chat's untangle), by the file each panel speaks for. Unset,
     * a session is told no chat can ask.
     */
    setDiagramChatHost(host: DocumentChatHost | undefined): void;
    /** The reader's view options, per file: what the profile handle reads and sets. */
    viewOptions: ViewOptionsHost;
    /** Each end of a run the profile's run driver started: what the profile handle tells. */
    onDidEndRun: vscode.Event<DiagramRunEnd>;
}

export type RunQuestionHandler = (question: DiagramRunQuestion, sourceUri: string) => Promise<DiagramRunAnswer | undefined>;
export type ChatTaskHandler = (task: DiagramChatTask, sourceUri: string) => Promise<boolean>;

export type ChatConfirmHandler = (confirm: DiagramChatConfirm, sourceUri: string) => Promise<DiagramChatConfirmAnswer | undefined>;

/** The commands GLSP registers under a profile's `key` for its diagrams (`configureDefaultCommands`). */
const GLSP_OWN_COMMANDS = ['fit', 'center', 'layout', 'selectAll', 'exportAsSVG'];

/** The members of `commands` that nothing registers: accepted and ignored, so never refused. */
const IGNORED_COMMAND_MEMBERS = new Set(['createAgentToolPolicyFile', 'chatAddViewerEditor', 'chatAddViewerTask']);

/**
 * Refuses a profile one of whose command ids is a command GLSP registers under
 * the profile's `key`. VS Code would refuse the second registration of the id
 * half way through the activation, with a message that does not say why.
 */
function refuseGlspOwnCommandIds(profile: DiagramProfile): void {
    const glspIds = new Set(GLSP_OWN_COMMANDS.map(name => `${profile.key}.${name}`));
    for (const [member, id] of Object.entries(profile.commands ?? {})) {
        if (typeof id === 'string' && glspIds.has(id) && !IGNORED_COMMAND_MEMBERS.has(member)) {
            throw new Error(
                `${profile.displayName}: commands.${member} is '${id}', which is GLSP's own command for this `
                + `profile's diagrams; give commands.${member} another id.`
            );
        }
    }
}

/**
 * Activate the GLSP integration for Workflow diagrams.
 *
 * This sets up:
 * - NodeGlspVscodeServer for handling GLSP protocol
 * - GlspVscodeConnector for communication management
 * - WorkflowEditorProvider for custom editor support
 * - Default GLSP commands
 *
 * @param context - Extension context
 * @returns Handle exposing the connector, editor provider, and a disposable for cleanup
 */
export async function activateGlspIntegration(
    context: vscode.ExtensionContext,
    profile: DiagramProfile,
    assetsUri?: vscode.Uri
): Promise<GlspIntegrationHandle> {
    // Before anything is created or registered.
    refuseGlspOwnCommandIds(profile);
    console.log('[Workflow GLSP] Starting GLSP activation...');

    const state: GlspActivationState = {
        context,
        profile,
        runEnds: new vscode.EventEmitter<DiagramRunEnd>(),
        pendingNetworkBySourceUri: new Map(),
        pendingNavTrailBySourceUri: new Map(),
        pendingRunIdBySourceUri: new Map(),
        pendingGraphSourceUriBySourceUri: new Map(),
        pendingRootWorkflowBySourceUri: new Map(),
        pendingInstancePathBySourceUri: new Map(),
        recentNavigationBySourceUri: new Map()
    };

    // The files the product's buttons show on (`sourceMarker`).
    registerMarkedSources(context, profile);

    console.log('[Workflow GLSP] Creating GLSP server...');

    // Lazy import to avoid loading modules at extension activation time
    const { createWorkflowGlspVscodeServer, disposeElkServers, disposeGraphDiagnostics, flushLayoutPersistence, useLibavoidFrom } = await import('@dialogram/diagram-server');
    // The server's edge router, from where the product's assets are (the asset
    // contract: `dist/libavoid`), before the folder of the platform's bundle.
    const assets = assetsUri ?? context.extensionUri;
    if (assets?.scheme === 'file') {
        useLibavoidFrom(vscode.Uri.joinPath(assets, 'dist', 'libavoid').fsPath);
    }
    // What this activation starts in the process is its own: its ELK servers,
    // its layout saves, its Problems collection. Another product activated on
    // the same platform module keeps its own when this one ends.
    const owner = { activation: profile.key };
    const diagnosticCollection = `${profile.key}-graph`;
    // A layout change made just before the window closes is still on its debounce timer.
    context.subscriptions.push({ dispose: () => void flushLayoutPersistence(owner) });

    // GLSP-MCP opt-in gate. When on, load the MCP DI modules (bridging the profile's
    // read-only chat tools into diagram-scope MCP tools) AND send the wire-level
    // `mcpServer` config that boots the in-host loopback listener on `initialize`.
    const mcpEnabled = profile.mcp?.enabled === true;

    // The palette-suppression flag lives on the profile ROOT but is read on the
    // server off the storage runtime options, so it is folded onto that channel
    // here. See `profile-storage-options.ts` for the one case that is not a
    // straight pass-through.
    const storageOptions = composeStorageRuntimeOptions(profile);
    let loadProgressTarget: Pick<WorkflowEditorProvider, 'postLoading'> | undefined;
    let pictureTarget: Pick<WorkflowEditorProvider, 'publishPictures'> | undefined;
    let outOfBandWriteTarget: Pick<WorkflowEditorProvider, 'reloadAfterOutOfBandWrites'> | undefined;
    // Which editor shows a session: its chat is that editor's panel.
    let chatEditors: Pick<WorkflowEditorProvider, 'getChatUriForClientId'> | undefined;

    // The reader's view options, per file (view-options-host.ts). Made
    // before the server, whose model source it wraps; the editors it tells
    // are the provider's, made further down.
    // The profile's groups and listener, and its store: the file's layout
    // record, or memory where the profile keeps none (`viewOptionsOfProfile`).
    const { LayoutPersistenceService } = await import('@dialogram/diagram-server');
    let viewOptionsEditors: Pick<WorkflowEditorProvider, 'clientsShowing' | 'postToClient' | 'refreshFromHost'> | undefined;
    const viewOptions = new ViewOptionsHost({
        ...viewOptionsOfProfile(profile, LayoutPersistenceService),
        keyOf: normalizeSourceUriKey,
        pathOf: uri => (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(uri) ? vscode.Uri.parse(uri).fsPath : uri),
        // Each editor showing the file, by its client, with the file's URI
        // as it names it: a file's second editor hears what the reader
        // turned in the first, and the first hears what the host made of it.
        post: (sourceUri, message) => {
            for (const editor of viewOptionsEditors?.clientsShowing(sourceUri) ?? []) {
                viewOptionsEditors?.postToClient(editor.clientId, message(editor.sourceUri));
            }
        },
        refresh: sourceUri => {
            viewOptionsEditors?.refreshFromHost(sourceUri);
        },
        log: message => console.warn(message)
    });
    const modelSource = profile.modelSource;

    // Large graphs on the product's Java ELK server, as its settings choose.
    const layoutSettings = vscode.workspace.getConfiguration(profile.settingsNamespace);
    const elkServer = elkServerOptionsOf(profile, context.extensionPath, layoutSettings);
    for (const { former, key } of formerElkServerKeysInUse(profile, name => isSetIn(layoutSettings, name))) {
        console.warn(`[dialogram] ${profile.settingsNamespace}.${former} is read while ${profile.settingsNamespace}.${key} is not set; it is deprecated, use ${profile.settingsNamespace}.${key}`);
    }
    if (elkServer) {
        context.subscriptions.push({ dispose: () => disposeElkServers(owner) });
    }

    // Create the GLSP server (runs in the extension process). Every product
    // detail — model source, extra DI modules, edit operation modules and the
    // neutral storage options — arrives through the profile; core stays neutral.
    const workflowServer = createWorkflowGlspVscodeServer({
        clientId: profile.glspClientId,
        clientName: profile.glspClientName,
        storageOptions,
        additionalServerModules: (profile.serverModules ?? []) as ContainerModule[],
        edits: profile.edits,
        modelSourceFactory: modelSource ? () => viewOptions.wrapModelSource(modelSource()) : undefined,
        // Build-time library seam: when the profile supplies its own GLSP DiagramModule
        // (constructed in the caller's realm), it replaces the stock module on the server.
        diagramModuleFactory: profile.serverDiagramModule,
        // MCP DI modules + the profile's read-only chat tools bridged into diagram-scope
        // MCP tools (library-mode closures; absent on the cross-extension API path).
        mcp: mcpEnabled ? { enabled: true, tools: profile.chat?.tools } : undefined,
        // Wire-level opt-in: a distinct server name per profile so two installed consumers
        // never collide on the built-in MCP host registry.
        mcpServer: mcpEnabled ? { name: `glsp-${profile.key}` } : undefined,
        elkServer,
        // What a load is doing, shown in the diagram that is waiting for it.
        // The provider is made further down; by the first load it is there.
        loadProgress: (clientId, update) => loadProgressTarget?.postLoading(clientId, update),
        // Which picture files each diagram's model shows: the only files the
        // provider hands that diagram's webview the bytes of.
        nodePictures: (clientId, paths) => pictureTarget?.publishPictures(clientId, paths),
        // The chat of each diagram, once the profile runtime has one: the
        // panel of the editor showing the session (diagram-chat-routing.ts).
        chatHost: routeDiagramChat(
            () => state.diagramChatHost,
            clientId => chatEditors?.getChatUriForClientId(clientId)
        ),
        // What an edit's producer wrote itself, which nothing else in VS Code
        // saw: the diagrams it affects are reloaded without waiting for the
        // file watcher, which may never report it.
        outOfBandWrites: writes => outOfBandWriteTarget?.reloadAfterOutOfBandWrites(writes),
        // The product's words for the platform's steps, where it has its own.
        loadPhaseWords: profile.loadPhaseWords,
        // The Problems panel names the product a diagnostic came from: its
        // display name, which also heads its output channels.
        diagnosticSource: profile.displayName,
        diagnosticCollection,
        owner
    });

    // Start the server
    await workflowServer.start();

    // When MCP is on, read the announced loopback URL from the typed initialize result
    // (no stdout parsing). Skipped when off so activation never awaits an absent MCP field.
    const mcpServerUrl = await readMcpServerUrl(workflowServer, mcpEnabled);

    // Cross-file navigation provider, supplied by the profile (undefined = no
    // cross-file resolution; navigation falls through to the referenced target).
    const navigationProvider = profile.navigation;

    // Create the GLSP VS Code connector
    const glspVscodeConnector = new GlspVscodeConnector({
        server: workflowServer,
        logging: process.env.GLSP_DEBUG === 'true',
        onBeforeReceiveMessageFromClient: (message, callback) => {
            // Cross-file drill-down: open referenced file with the DIAGRAM editor
            // (not the text editor).
            if (ActionMessage.is(message) && NavigateToExternalTargetAction.is(message.action)) {
                const { uri, args } = message.action.target;

                // A link clicked in the property panel: a reference for the
                // host to resolve, not a URI to open as it is (open-reference.ts).
                if (args?.[OPEN_REFERENCE_ARG] === true) {
                    const base = typeof args?.[REFERENCE_BASE_ARG] === 'string' ? String(args[REFERENCE_BASE_ARG]) : undefined;
                    void openReference(uri, base).catch(error =>
                        void vscode.window.showErrorMessage(`Could not open ${uri}: ${error instanceof Error ? error.message : String(error)}`));
                    callback(message, false);
                    return;
                }

                if (args?.[NAVIGATE_PREFER_DEFINITION_ARG] === true) {
                    const fallbackTargetUri = parseExternalTargetUri(uri);
                    if (!fallbackTargetUri) {
                        void vscode.window.showErrorMessage(`Could not open target: ${uri}`);
                        callback(message, false);
                        return;
                    }
                    const sourceUriRaw = typeof args?.[NAVIGATE_SOURCE_URI_ARG] === 'string'
                        ? String(args[NAVIGATE_SOURCE_URI_ARG]).trim()
                        : '';
                    const sourceSelection = parseSerializedRangeArg(args?.[NAVIGATE_SOURCE_RANGE_ARG]);
                    const symbolHint = parseNavigateSymbolArg(args?.[NAVIGATE_SYMBOL_ARG]);
                    const showOptionsFromArgs = parseShowOptionsArg(args as Record<string, unknown> | undefined);

                    void (async () => {
                        let finalUri = fallbackTargetUri;
                        let finalSelection = isSerializedRange(showOptionsFromArgs?.selection)
                            ? showOptionsFromArgs?.selection
                            : undefined;

                        // The producer resolved the name itself: its answer is
                        // the definition, and the language tooling (configured,
                        // maybe, for another interpreter or other import roots)
                        // is not asked for a second opinion. Unless the file is
                        // gone, when asking is all that is left.
                        const producerNamedIt = await producerNamedDefinition(
                            args as Record<string, unknown> | undefined, fallbackTargetUri, uri => vscode.workspace.fs.stat(uri));
                        if (sourceUriRaw !== '' && !producerNamedIt) {
                            try {
                                const sourceUri = parseExternalTargetUri(sourceUriRaw);
                                if (!sourceUri) {
                                    throw new Error('invalid source uri');
                                }
                                const definitionTarget = await navigationProvider?.resolveTarget({
                                    kind: 'definition',
                                    sourceUri: sourceUri.toString(),
                                    ...(sourceSelection ? { sourceSelection } : {}),
                                    ...(symbolHint ? { symbolHint } : {})
                                });
                                if (definitionTarget) {
                                    finalUri = vscode.Uri.parse(definitionTarget.uri);
                                    finalSelection = definitionTarget.range
                                        ? {
                                            start: { line: definitionTarget.range.startLine, character: definitionTarget.range.startColumn },
                                            end: { line: definitionTarget.range.endLine, character: definitionTarget.range.endColumn }
                                        }
                                        : undefined;
                                }
                            } catch {
                                // Ignore source URI parse failures and fall back to referenced target.
                            }
                        }

                        const showOptions: vscode.TextDocumentShowOptions = {
                            ...(showOptionsFromArgs?.viewColumn !== undefined ? { viewColumn: showOptionsFromArgs.viewColumn } : {}),
                            ...(finalSelection ? { selection: serializedRangeToVscodeRange(finalSelection) } : {}),
                            preview: typeof showOptionsFromArgs?.preview === 'boolean' ? showOptionsFromArgs.preview : true,
                            preserveFocus: typeof showOptionsFromArgs?.preserveFocus === 'boolean' ? showOptionsFromArgs.preserveFocus : false
                        };

                        void vscode.window.showTextDocument(finalUri, inPlace(finalUri, 'text', showOptions));
                    })();

                    callback(message, false);
                    return;
                }

                // Viewer requests (open/openWith/diff/error)
                const viewerAction = args?.[VIEWER_ACTION_ARG];
                if (typeof viewerAction === 'string') {
                    if (viewerAction === 'error') {
                        const msg = args?.[VIEWER_MESSAGE_ARG];
                        void vscode.window.showErrorMessage(typeof msg === 'string' ? msg : 'Viewer action failed');
                        callback(message, false);
                        return;
                    }

                    if (viewerAction === 'diff') {
                        const left = args?.[VIEWER_LEFT_URI_ARG];
                        const right = args?.[VIEWER_RIGHT_URI_ARG];
                        const title = args?.[VIEWER_TITLE_ARG];
                        if (typeof left === 'string' && typeof right === 'string') {
                            const leftUri = parseExternalTargetUri(left);
                            const rightUri = parseExternalTargetUri(right);
                            if (!leftUri || !rightUri) {
                                void vscode.window.showErrorMessage('Viewer diff: invalid file URIs');
                                callback(message, false);
                                return;
                            }
                            void vscode.commands.executeCommand(
                                'vscode.diff',
                                leftUri,
                                rightUri,
                                typeof title === 'string' ? title : 'Diff'
                            );
                        } else {
                            void vscode.window.showErrorMessage('Viewer diff: missing file URIs');
                        }
                        callback(message, false);
                        return;
                    }

                    // open / openWith
                    const targetUri = parseExternalTargetUri(uri);
                    if (!targetUri) {
                        void vscode.window.showErrorMessage(`Could not open target: ${uri}`);
                        callback(message, false);
                        return;
                    }

                    if (viewerAction === 'command') {
                        const command = args?.[VIEWER_COMMAND_ARG];
                        const commandArgsRaw = args?.[VIEWER_COMMAND_ARGS_ARG];
                        if (typeof command !== 'string' || command.trim() === '') {
                            void vscode.window.showErrorMessage('Viewer command: missing command id');
                            callback(message, false);
                            return;
                        }
                        let commandArgs: unknown[] = [];
                        if (typeof commandArgsRaw === 'string') {
                            try {
                                const parsed = JSON.parse(commandArgsRaw);
                                if (Array.isArray(parsed)) {
                                    commandArgs = parsed;
                                }
                            } catch {
                                commandArgs = [];
                            }
                        }
                        void executeViewerCommand(command, targetUri, commandArgs).catch(error => {
                            const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
                            void vscode.window.showErrorMessage(message);
                        });
                        callback(message, false);
                        return;
                    }

                    if (viewerAction === 'reveal') {
                        void executeViewerReveal(targetUri).catch(error => {
                            const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
                            void vscode.window.showErrorMessage(message);
                        });
                        callback(message, false);
                        return;
                    }

                    if (viewerAction === 'openWith') {
                        void executeViewerOpen(targetUri, args?.[VIEWER_VIEW_TYPE_ARG]).catch(error => {
                            const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
                            void vscode.window.showErrorMessage(message);
                        });
                        callback(message, false);
                        return;
                    }

                    // Default open
                    const openIn = openColumnFor(targetUri, { default: true, exceptViewType: profile.customEditorViewType });
                    void vscode.commands.executeCommand('vscode.open', ...(openIn === undefined ? [targetUri] : [targetUri, { viewColumn: openIn }]));
                    callback(message, false);
                    return;
                }

                if (args?.[OPEN_DIAGRAM_ARG] === true) {
                    const initialTargetUri = parseExternalTargetUri(uri);
                    if (!initialTargetUri) {
                        void vscode.window.showErrorMessage(`Could not open diagram target: ${uri}`);
                        callback(message, false);
                        return;
                    }
                    const networkName = typeof args?.[NETWORK_NAME_ARG] === 'string'
                        ? String(args[NETWORK_NAME_ARG]).trim()
                        : undefined;
                    const graphSourceUri = typeof args?.[GRAPH_SOURCE_URI_ARG] === 'string'
                        ? String(args[GRAPH_SOURCE_URI_ARG]).trim() || undefined
                        : undefined;
                    const rootWorkflow = typeof args?.[ROOT_WORKFLOW_ARG] === 'string'
                        ? String(args[ROOT_WORKFLOW_ARG]).trim() || undefined
                        : undefined;
                    const rawInstancePath = args?.[INSTANCE_PATH_ARG];
                    const instancePath = Array.isArray(rawInstancePath)
                        ? rawInstancePath
                        : typeof rawInstancePath === 'string' && String(rawInstancePath).trim() !== ''
                            ? rawInstancePath
                            : undefined;
                    const hasInstancePath = Array.isArray(instancePath)
                        ? instancePath.length > 0
                        : typeof instancePath === 'string' && instancePath.trim() !== '';
                    const navTrailRaw = typeof args?.[NAV_TRAIL_ARG] === 'string'
                        ? String(args[NAV_TRAIL_ARG])
                        : undefined;
                    const requestedRunId = typeof args?.[RUN_ID_ARG] === 'string'
                        ? String(args[RUN_ID_ARG]).trim() || undefined
                        : undefined;
                    const incomingTrail = parseNavigationTrail(navTrailRaw);
                    const preferredSourceUri = typeof incomingTrail[0]?.sourceUri === 'string'
                        ? incomingTrail[0].sourceUri
                        : undefined;

                    void (async () => {
                        let targetUri = initialTargetUri;
                        if (networkName && networkName !== '') {
                            const definitionUri = await navigationProvider?.resolveTarget({
                                kind: 'workflow-definition-uri',
                                networkName,
                                fallbackUri: initialTargetUri.toString(),
                                ...(preferredSourceUri ? { preferredSourceUri } : {})
                            });
                            if (definitionUri) {
                                targetUri = vscode.Uri.parse(definitionUri.uri);
                            }
                        }

                        const canOpenSource = openabilityOf(profile);
                        const canOpen = canOpenSource
                            ? await canOpenSource(targetUri, { requestedName: networkName })
                            : undefined;
                        const graphFallbackAvailable = !!graphSourceUri
                            && !!rootWorkflow
                            && hasInstancePath;
                        const openDecision = decideDiagramOpen(canOpen, graphFallbackAvailable);
                        const useGraphFallback = openDecision === 'graph-fallback';

                        if (openDecision === 'text-fallback') {
                            await vscode.window.showTextDocument(targetUri, inPlace(targetUri, 'text', {
                                preview: true,
                                preserveFocus: false
                            }));
                            return;
                        }

                        const sourceRaw = targetUri.toString();
                        const navTrail = rewriteNavigationTrailTargetSourceUri(navTrailRaw, networkName, sourceRaw);

                        if (networkName && networkName !== '') {
                            putPending(state.pendingNetworkBySourceUri, sourceRaw, networkName);
                        }
                        if (typeof navTrail === 'string') {
                            putPending(state.pendingNavTrailBySourceUri, sourceRaw, navTrail);
                        }
                        if (requestedRunId) {
                            putPending(state.pendingRunIdBySourceUri, sourceRaw, requestedRunId);
                        }
                        if (useGraphFallback && graphSourceUri && rootWorkflow && instancePath !== undefined) {
                            putPending(state.pendingGraphSourceUriBySourceUri, sourceRaw, graphSourceUri);
                            putPending(state.pendingRootWorkflowBySourceUri, sourceRaw, rootWorkflow);
                            putPending(state.pendingInstancePathBySourceUri, sourceRaw, instancePath);
                        }
                        if ((networkName && networkName !== '') || typeof navTrail === 'string' || requestedRunId) {
                            rememberRecentNavigation(state, sourceRaw, {
                                ...(networkName && networkName !== '' ? { networkName } : {}),
                                ...(typeof navTrail === 'string' ? { navTrail } : {}),
                                ...(requestedRunId ? { runId: requestedRunId } : {})
                            });
                        }

                        // Whether the request below is what shows the view: an
                        // editor that exists takes it; one made just now by
                        // `openWith` is not listening yet, and asks for itself.
                        const targetWasOpen = editorProvider?.getClientIdForDocumentUri(targetUri) !== undefined;

                        // A diagram of that file already open in another group is the one shown.
                        await vscode.commands.executeCommand('vscode.openWith', ...openWithArguments(targetUri, profile.customEditorViewType));

                        // Ensure cross-file drill-down is applied even when the target diagram
                        // editor already exists and does not emit a fresh initial request.
                        const applyRequestToTargetClient = async (): Promise<void> => {
                            const provider = editorProvider;
                            if (!provider) {
                                return;
                            }
                            const sourceUri = targetUri.toString();
                            const queueTraceVisible = context.globalState.get<boolean>(queueTraceVisibleStateKey(profile), true);

                            // Retry briefly while editor/client is initializing.
                            const delays = [0, 80, 180, 350, 700];
                            for (const delayMs of delays) {
                                if (delayMs > 0) {
                                    await new Promise(resolve => setTimeout(resolve, delayMs));
                                }

                                const clientId = provider.getClientIdForDocumentUri(targetUri);
                                if (!clientId) {
                                    continue;
                                }

                                const request = RequestModelAction.create({
                                    requestId: `open-diagram-${Date.now()}`,
                                    options: {
                                        sourceUri,
                                        diagramType: WORKFLOW_DIAGRAM_TYPE,
                                        queueTraceVisible,
                                        ...(networkName && networkName !== '' ? { networkName } : {}),
                                        ...(typeof navTrail === 'string' ? { [NAV_TRAIL_ARG]: navTrail } : {}),
                                        ...(requestedRunId ? { [RUN_ID_ARG]: requestedRunId } : {}),
                                        ...(useGraphFallback && graphSourceUri && rootWorkflow && instancePath !== undefined
                                            ? {
                                                [GRAPH_SOURCE_URI_ARG]: graphSourceUri,
                                                [ROOT_WORKFLOW_ARG]: rootWorkflow,
                                                [INSTANCE_PATH_ARG]: instancePath
                                            }
                                            : {})
                                    }
                                });
                                glspVscodeConnector.dispatchAction(request, clientId);
                                // On record as what that editor shows now: the
                                // host asked for it, and the diagram did not.
                                // Only for an editor that was there to take
                                // it. A new one's own first request is what
                                // shows its view, and records it; recorded
                                // here, a view that request then missed would
                                // be what the next save moved the editor to.
                                if (targetWasOpen) {
                                    provider.recordHostView(targetUri, {
                                        sourceUri,
                                        ...(networkName && networkName !== '' ? { networkName } : {}),
                                        ...(typeof navTrail === 'string' ? { navTrail } : {}),
                                        ...(requestedRunId ? { runId: requestedRunId } : {})
                                    }, clientId);
                                }
                                rememberRecentNavigation(state, sourceRaw, {
                                    ...(networkName && networkName !== '' ? { networkName } : {}),
                                    ...(typeof navTrail === 'string' ? { navTrail } : {}),
                                    ...(requestedRunId ? { runId: requestedRunId } : {})
                                });
                                // We explicitly applied the target selection for this source;
                                // clear pending handoff to avoid stale overrides on later requests.
                                clearPending(state.pendingNetworkBySourceUri, sourceRaw);
                                clearPending(state.pendingNavTrailBySourceUri, sourceRaw);
                                clearPending(state.pendingRunIdBySourceUri, sourceRaw);
                                clearPending(state.pendingGraphSourceUriBySourceUri, sourceRaw);
                                clearPending(state.pendingRootWorkflowBySourceUri, sourceRaw);
                                clearPending(state.pendingInstancePathBySourceUri, sourceRaw);
                                break;
                            }
                        };
                        await applyRequestToTargetClient();
                    })();

                    // Skip default connector processing (which would showTextDocument).
                    callback(message, false);
                    return;
                }

                // Any other open is a file at a line, in the text editor: a
                // double-click on a node with no diagram behind it, or on one
                // that stands for a file. Shown here, not by GLSP's handler,
                // which shows it in the diagram's group beside the editor the
                // file already has.
                const plainTarget = parseExternalTargetUri(uri);
                if (plainTarget) {
                    void (async () => {
                        await vscode.window.showTextDocument(plainTarget, plainOpenOptions(plainTarget, args as Record<string, unknown> | undefined));
                    })().catch(error => {
                        const reason = error instanceof Error ? error.message : String(error ?? 'unknown error');
                        void vscode.window.showErrorMessage(`Could not open ${plainTarget.fsPath || uri}: ${reason}`);
                    });
                    callback(message, false);
                    return;
                }
            }

            // Inject pending network selection into the first model request.
            if (ActionMessage.is(message) && RequestModelAction.is(message.action)) {
                // A webview loaded again asks for its editor's default view: the
                // editor's record of the view it showed is asked for in its place.
                const reloadedClientId = typeof (message as any).clientId === 'string' ? (message as any).clientId as string : undefined;
                const reloadedView = reloadedClientId !== undefined ? editorProvider?.takeReloadedView(reloadedClientId) : undefined;
                if (reloadedView) {
                    // The message is the one the webview sent, read from its post: changed in place.
                    (message.action as { options?: unknown }).options = requestOfView(message.action.options, reloadedView);
                }
                const queueTraceVisible = context.globalState.get<boolean>(queueTraceVisibleStateKey(profile), true);
                const sourceUri = (message.action.options as any)?.sourceUri;
                const requestedNetworkName = (message.action.options as any)?.networkName;
                const requestedNavTrail = (message.action.options as any)?.[NAV_TRAIL_ARG];
                const requestedRunId = (message.action.options as any)?.[RUN_ID_ARG];
                const requestedGraphSourceUri = (message.action.options as any)?.[GRAPH_SOURCE_URI_ARG];
                const requestedRootWorkflow = (message.action.options as any)?.[ROOT_WORKFLOW_ARG];
                const requestedInstancePath = (message.action.options as any)?.[INSTANCE_PATH_ARG];
                const hasExplicitNetworkName = typeof requestedNetworkName === 'string' && requestedNetworkName.trim() !== '';
                const hasExplicitNavTrail = typeof requestedNavTrail === 'string' && requestedNavTrail.trim() !== '';
                const hasExplicitRunId = typeof requestedRunId === 'string' && requestedRunId.trim() !== '';
                const hasExplicitGraphSourceUri = typeof requestedGraphSourceUri === 'string' && requestedGraphSourceUri.trim() !== '';
                const hasExplicitRootWorkflow = typeof requestedRootWorkflow === 'string' && requestedRootWorkflow.trim() !== '';
                const hasExplicitInstancePath = requestedInstancePath !== undefined;

                if (typeof sourceUri === 'string' && (hasExplicitNetworkName || hasExplicitNavTrail || hasExplicitRunId)) {
                    rememberRecentNavigation(state, sourceUri, {
                        ...(hasExplicitNetworkName ? { networkName: String(requestedNetworkName).trim() } : {}),
                        ...(hasExplicitNavTrail ? { navTrail: String(requestedNavTrail) } : {}),
                        ...(hasExplicitRunId ? { runId: String(requestedRunId).trim() } : {})
                    });
                }

                let pendingNetwork: string | undefined;
                let pendingTrail: unknown;
                let pendingRunId: string | undefined;
                let pendingGraphSourceUri: string | undefined;
                let pendingRootWorkflow: string | undefined;
                let pendingInstancePath: unknown;
                const recent = typeof sourceUri === 'string' ? getRecentNavigation(state, sourceUri) : undefined;
                let applyPendingNetwork = false;
                let applyPendingTrail = false;
                let applyPendingRunId = false;
                let applyPendingGraphSourceUri = false;
                let applyPendingRootWorkflow = false;
                let applyPendingInstancePath = false;
                let applyRecentNetwork = false;
                let applyRecentTrail = false;
                let applyRecentRunId = false;
                if (typeof sourceUri === 'string') {
                    pendingNetwork = getPending(state.pendingNetworkBySourceUri, sourceUri);
                    pendingTrail = getPending(state.pendingNavTrailBySourceUri, sourceUri);
                    pendingRunId = getPending(state.pendingRunIdBySourceUri, sourceUri);
                    pendingGraphSourceUri = getPending(state.pendingGraphSourceUriBySourceUri, sourceUri);
                    pendingRootWorkflow = getPending(state.pendingRootWorkflowBySourceUri, sourceUri);
                    pendingInstancePath = getPending(state.pendingInstancePathBySourceUri, sourceUri);

                    const explicitName = typeof requestedNetworkName === 'string' ? requestedNetworkName.trim() : '';
                    const pendingName = typeof pendingNetwork === 'string' ? pendingNetwork.trim() : '';
                    const explicitMatchesPending = explicitName !== '' && pendingName !== '' && explicitName === pendingName;

                    applyPendingNetwork = !hasExplicitNetworkName && pendingName !== '';
                    applyPendingTrail = !hasExplicitNavTrail && pendingTrail !== undefined && (!hasExplicitNetworkName || explicitMatchesPending);
                    applyPendingRunId = !hasExplicitRunId && typeof pendingRunId === 'string' && pendingRunId.trim() !== '';
                    applyPendingGraphSourceUri = !hasExplicitGraphSourceUri && typeof pendingGraphSourceUri === 'string' && pendingGraphSourceUri.trim() !== '';
                    applyPendingRootWorkflow = !hasExplicitRootWorkflow && typeof pendingRootWorkflow === 'string' && pendingRootWorkflow.trim() !== '';
                    applyPendingInstancePath = !hasExplicitInstancePath && pendingInstancePath !== undefined;

                    // Clear once we have applied what we can for this source; otherwise keep pending
                    // so the next request can still consume it.
                    if (
                        applyPendingNetwork
                        || applyPendingTrail
                        || applyPendingRunId
                        || applyPendingGraphSourceUri
                        || applyPendingRootWorkflow
                        || applyPendingInstancePath
                    ) {
                        clearPending(state.pendingNetworkBySourceUri, sourceUri);
                        clearPending(state.pendingNavTrailBySourceUri, sourceUri);
                        clearPending(state.pendingRunIdBySourceUri, sourceUri);
                        clearPending(state.pendingGraphSourceUriBySourceUri, sourceUri);
                        clearPending(state.pendingRootWorkflowBySourceUri, sourceUri);
                        clearPending(state.pendingInstancePathBySourceUri, sourceUri);
                    }

                    const recentName = recent?.networkName?.trim();
                    const recentTrail = recent?.navTrail;
                    const explicitNameForRecent = hasExplicitNetworkName ? String(requestedNetworkName).trim() : '';
                    const explicitMatchesRecent = explicitNameForRecent !== '' && !!recentName && explicitNameForRecent === recentName;

                    applyRecentNetwork = !applyPendingNetwork && !hasExplicitNetworkName && !!recentName;
                    applyRecentTrail = !applyPendingTrail
                        && !hasExplicitNavTrail
                        && typeof recentTrail === 'string'
                        && (!hasExplicitNetworkName || explicitMatchesRecent);
                    applyRecentRunId = !applyPendingRunId
                        && !hasExplicitRunId
                        && typeof recent?.runId === 'string'
                        && recent.runId.trim() !== '';
                }

                const patched = {
                    ...message,
                    action: {
                        ...message.action,
                        options: {
                            ...(message.action.options as any),
                            ...(applyPendingNetwork && typeof pendingNetwork === 'string' ? { networkName: pendingNetwork, diagramType: WORKFLOW_DIAGRAM_TYPE } : {}),
                            ...(applyPendingTrail && typeof pendingTrail === 'string' ? { [NAV_TRAIL_ARG]: pendingTrail } : {}),
                            ...(applyPendingRunId && typeof pendingRunId === 'string' ? { [RUN_ID_ARG]: pendingRunId } : {}),
                            ...(applyPendingGraphSourceUri && typeof pendingGraphSourceUri === 'string' ? { [GRAPH_SOURCE_URI_ARG]: pendingGraphSourceUri } : {}),
                            ...(applyPendingRootWorkflow && typeof pendingRootWorkflow === 'string' ? { [ROOT_WORKFLOW_ARG]: pendingRootWorkflow } : {}),
                            ...(applyPendingInstancePath ? { [INSTANCE_PATH_ARG]: pendingInstancePath } : {}),
                            ...(applyRecentNetwork && typeof recent?.networkName === 'string' ? { networkName: recent.networkName, diagramType: WORKFLOW_DIAGRAM_TYPE } : {}),
                            ...(applyRecentTrail && typeof recent?.navTrail === 'string' ? { [NAV_TRAIL_ARG]: recent.navTrail } : {}),
                            ...(applyRecentRunId && typeof recent?.runId === 'string' ? { [RUN_ID_ARG]: recent.runId } : {}),
                            queueTraceVisible
                        }
                    }
                };
                if (typeof sourceUri === 'string') {
                    const finalOptions = (patched.action.options as any) ?? {};
                    // Kept for the editor the request came from, not the file it
                    // asks for: navigating in place, an editor shows workflows of
                    // other files, and refreshes them as views of its own root.
                    // And for that editor alone: a file's other editor can be on
                    // another view of it.
                    const requestingClientId = typeof (message as any).clientId === 'string'
                        ? (message as any).clientId as string
                        : undefined;
                    const recordView = (view: DiagramViewRecord): void => {
                        if (requestingClientId === undefined || !editorProvider?.setRefreshContextForClient(requestingClientId, view)) {
                            editorProvider?.setRefreshContext(sourceUri, view);
                        }
                    };
                    recordView({
                        shownSourceUri: sourceUri,
                        ...(typeof finalOptions.networkName === 'string' && finalOptions.networkName.trim() !== ''
                            ? { networkName: finalOptions.networkName.trim() }
                            : {}),
                        ...(typeof finalOptions[NAV_TRAIL_ARG] === 'string' && finalOptions[NAV_TRAIL_ARG].trim() !== ''
                            ? { navTrail: finalOptions[NAV_TRAIL_ARG] }
                            : {}),
                        ...(typeof finalOptions[RUN_ID_ARG] === 'string' && finalOptions[RUN_ID_ARG].trim() !== ''
                            ? { runId: finalOptions[RUN_ID_ARG] }
                            : {}),
                        queueTraceVisible
                    });
                }
                callback(patched as any, true);
                return;
            }

            callback(message, true);
        },
        onBeforePropagateMessageToServer: (originalMessage, processedMessage) => {
            // NavigateToExternalTargetAction is always handled in the extension host
            // (by the connector's built-in handler or our onBeforeReceiveMessageFromClient).
            // It should never be forwarded to the GLSP server, which has no handler for it.
            if (ActionMessage.is(originalMessage) && NavigateToExternalTargetAction.is(originalMessage.action)) {
                return undefined;
            }
            return processedMessage;
        }
    });

    // Register the custom editor provider
    const { disposable: editorProviderDisposable, provider: editorProvider } = registerWorkflowEditorProvider(
        context,
        glspVscodeConnector,
        profile,
        assetsUri
    );
    loadProgressTarget = editorProvider;
    pictureTarget = editorProvider;
    outOfBandWriteTarget = editorProvider;
    chatEditors = editorProvider;
    viewOptionsEditors = editorProvider;
    editorProvider.viewOptionsHost = viewOptions;

    // Configure default GLSP commands (undo, redo, copy, paste, etc.)
    configureDefaultCommands({
        extensionContext: context,
        connector: glspVscodeConnector,
        diagramPrefix: profile.key
    });

    // Neutral execution-overlay seam (v2). Run drivers publish node states and
    // opaque stream events here; this host bridge forwards each emitted event
    // batch to the owning webview, resolving the target client from the source
    // URI exactly as the in-core run machinery did (canonicalized URI → clientId).
    // Key the replay buffer through the SAME canonicalization the editor provider
    // uses for its client/URI resolution (Task-4 review M2): the run driver emits
    // with one URI form and the provider replays with another; canonicalizing both
    // through `normalizeSourceUriKey` makes them hit the same buffer.
    const executionOverlay = new ExecutionOverlayRegistry(normalizeSourceUriKey);
    // One send path shared by live emission and replay drain so both use the
    // identical envelope, kind and ungated transport.
    //
    // Client-only kind → forward via the UNGATED sendMessageToClient path.
    // dispatchAction() only reaches the webview for kinds the client advertised
    // in `clientActions`, so it silently drops this batch — see the bridge note.
    // sendMessageToClient is protected on GlspVscodeConnector (same reason the
    // showGrid toggle below casts) — the bridge only needs that one method.
    // Live batches go to every editor of the file; a replay to the one editor
    // that has just (re)registered, since the others have had them already.
    const sendOverlayBatch = (uri: string, events: unknown[], origin: 'live' | 'replay', onlyClientId?: string): void => {
        const clientIds = onlyClientId !== undefined ? [onlyClientId] : editorProvider.getClientIdsForDocumentUri(uri);
        // eslint-disable-next-line no-console
        console.log(`[wf-lang overlay] host: bridge ${origin} uri=${uri} events=${events.length} clientId=${clientIds.join(',') || 'undefined'}`);
        forwardOverlayBatch(glspVscodeConnector as unknown as ExecutionOverlayWebviewSink, clientIds, uri, events, origin);
    };
    // A run that starts: each editor of its file follows it, the run the
    // reader chose there released (run-start-release.ts), before the batch
    // goes out and before the run's first refresh.
    const executionOverlaySubscription = executionOverlay.onDidEmitEvents(releasingAtRunStart({
        releaseChosenRun: file => editorProvider.releaseChosenRun(file),
        forgetRecentRun: file => forgetRecentRun(state, file)
    }, (uri, events) => sendOverlayBatch(uri, events, 'live')));
    // The node states (a status source's, or a driver's) go to the diagram as
    // the whole set on every change, over the same ungated path as the events.
    // Unlike the events they are kept, so a diagram that registers later gets
    // the set it should be showing.
    const sendOverlayStates = (uri: string, onlyClientId?: string): void => {
        const clientIds = onlyClientId !== undefined ? [onlyClientId] : editorProvider.getClientIdsForDocumentUri(uri);
        for (const clientId of clientIds) {
            forwardExecutionOverlayStates(
                glspVscodeConnector as unknown as ExecutionOverlayWebviewSink,
                clientId,
                uri,
                executionOverlay.get(uri)
            );
        }
    };
    const executionStatesSubscription = executionOverlay.onDidChange(uri => sendOverlayStates(uri));
    // Replay-on-(re)registration: when a webview registers for a source URI, drain
    // its bounded replay window through the SAME bridge BEFORE any subsequent live
    // batch. The drain is synchronous within the provider's registration event, so
    // on the single-threaded host loop the replayed window is enqueued ahead of any
    // live batch emitted afterwards (postMessage preserves order). A fresh source
    // has an empty window → nothing is sent. The states it should show go first.
    const executionOverlayReplaySubscription = editorProvider.onDidRegisterEditor(({ uri, clientId }) => {
        if (executionOverlay.get(uri).length > 0) {
            sendOverlayStates(uri, clientId);
        }
        const replay = executionOverlay.replayEvents(uri);
        if (replay.length === 0) {
            return;
        }
        sendOverlayBatch(uri, replay, 'replay', clientId);
    });

    // Register additional Workflow-specific commands
    registerCalDiagramCommands(state, glspVscodeConnector, editorProvider, executionOverlay);

    // The outline's rows on demand (outline-host.ts): the profile's pages,
    // its row actions, and the product's "show this row".
    const outline = new OutlineHost({
        outline: profile.outline,
        pathOf: uri => (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(uri) ? vscode.Uri.parse(uri).fsPath : uri),
        // By client, each editor showing the file once: two editors of it
        // each show the row, and an editor of another file is not told.
        editorsOf: uri => editorProvider.clientIdsShowing(uri),
        post: (clientId, message) => {
            editorProvider.postToClient(clientId, message);
        },
        log: message => console.warn(message)
    });
    editorProvider.outlineHost = outline;

    // The product's Problems collection goes when it ends: last among what
    // the activation registered, after the editors that load into it.
    context.subscriptions.push({ dispose: () => disposeGraphDiagnostics(diagnosticCollection) });

    // Composite disposable for cleanup, kept internal to the handle below.
    const disposable = vscode.Disposable.from(
        editorProviderDisposable,
        state.runEnds,
        glspVscodeConnector,
        executionOverlaySubscription,
        executionStatesSubscription,
        executionOverlayReplaySubscription
    );

    return {
        connector: glspVscodeConnector,
        editorProvider,
        executionOverlay,
        mcpServerUrl,
        outline,
        setRunQuestionHandler: (handler) => {
            state.runQuestionHandler = handler;
        },
        setChatTaskHandler: (handler) => {
            state.chatTaskHandler = handler;
        },
        setChatConfirmHandler: (handler) => {
            state.chatConfirmHandler = handler;
        },
        setDiagramChatHost: (host) => {
            state.diagramChatHost = host;
        },
        viewOptions,
        onDidEndRun: state.runEnds.event,
        dispose: () => disposable.dispose()
    };
}

/**
 * Register Workflow-specific diagram commands.
 */
function registerCalDiagramCommands(
    state: GlspActivationState,
    connector: GlspVscodeConnector,
    editorProvider: WorkflowEditorProvider,
    executionOverlay: ExecutionOverlayRegistry
): void {
    const { context, profile } = state;
    const gridStateKey = `${profile.commands.toggleGrid}.gridVisible`;

    const getActiveWorkflowDiagramUri = (): vscode.Uri | undefined => {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const input: any = tab?.input;
        // vscode.TabInputCustom has shape { viewType: string, uri: vscode.Uri }
        if (input && typeof input === 'object' && input.viewType === profile.customEditorViewType && input.uri) {
            return input.uri as vscode.Uri;
        }
        return undefined;
    };

    const getQueueTraceVisible = (): boolean => context.globalState.get<boolean>(queueTraceVisibleStateKey(profile), true);

    const getActiveDiagramClientId = (): string | undefined => {
        const provider = editorProvider;
        const uri = getActiveWorkflowDiagramUri();
        if (!provider || !uri) {
            return undefined;
        }
        return provider.getClientIdForDocumentUri(uri);
    };

    const dispatchToActiveDiagram = (action: Action): void => {
        const clientId = getActiveDiagramClientId();
        if (clientId) {
            connector.dispatchAction(action, clientId);
            return;
        }
        connector.dispatchAction(action);
    };

    // The noun every "which file did you mean?" message in this function uses.
    // Built from the profile's declaration so the core never writes an extension
    // of its own into text a user reads; plain "source file" when none is declared.
    const sourceNoun = sourceFileNoun(profile.sourceExtensions);
    // A type predicate, so the callers that go on to use the URI still narrow it.
    const isProfileSource = (uri: vscode.Uri | undefined): uri is vscode.Uri =>
        !!uri && matchesSourceExtension(uri.fsPath, profile.sourceExtensions);

    const getActiveWorkflowUri = (): vscode.Uri | undefined =>
        activeSourceInWindow(profile.customEditorViewType, isProfileSource);

    /** A file's size, for a source VS Code will not open as text (see `fileSize`). */
    const sourceFileSize = async (uri: vscode.Uri): Promise<number | undefined> => {
        try {
            return sizeOfFile(await vscode.workspace.fs.stat(uri));
        } catch {
            return undefined;
        }
    };

    /**
     * Show a source as text, for one that has no diagram to show. Said when
     * it cannot be: a file over 50 MB opens as a diagram and is refused as a
     * text document, and the refusal was an error nobody caught.
     */
    const showSourceAsText = async (uri: vscode.Uri, options: vscode.TextDocumentShowOptions): Promise<void> => {
        try {
            await vscode.window.showTextDocument(uri, options);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            void vscode.window.showWarningMessage(
                `${path.basename(uri.fsPath)} has no diagram to show, and could not be opened as text: ${reason}`
            );
        }
    };

    const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const workspaceEditHasChanges = (edit: vscode.WorkspaceEdit): boolean => {
        for (const [_uri, edits] of edit.entries()) {
            if (edits.length > 0) {
                return true;
            }
        }
        return false;
    };

    const resolveRenameEdit = async (
        document: vscode.TextDocument,
        oldName: string,
        newName: string
    ): Promise<vscode.WorkspaceEdit | undefined> => {
        const text = document.getText();
        const matches = [...text.matchAll(new RegExp(`\\b${escapeRegex(oldName)}\\b`, 'g'))];

        for (const match of matches) {
            const offset = match.index;
            if (typeof offset !== 'number') {
                continue;
            }
            const position = document.positionAt(offset);
            try {
                const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
                    'vscode.executeDocumentRenameProvider',
                    document.uri,
                    position,
                    newName
                );
                if (edit && workspaceEditHasChanges(edit)) {
                    return edit;
                }
            } catch {
                // Try next occurrence if this position is not renameable.
            }
        }

        return undefined;
    };

    // Which editors, and what each is asked for: `refreshFromHost`, by way
    // of `refreshDiagramModels` (open-diagram-target.ts).
    const refreshHost: RefreshHost = {
        activeUri: getActiveWorkflowDiagramUri,
        editors: () => editorProvider,
        queueTraceVisible: getQueueTraceVisible,
        recentNavigation: state.recentNavigationBySourceUri
    };
    const refreshActiveDiagramModel = async (opts?: RefreshRequest): Promise<void> => refreshDiagramModels(opts, refreshHost);

    // The setAgentToolConfig / getAgentToolConfig commands are registered by the
    // CliRunDriver (see below), which now owns the per-entity override state.

    // Command: Open diagram for current file
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.openDiagram, async (arg?: DiagramOpenTargetArg) => {
            const sourceUri = await resolveDiagramOpenTarget(arg, {
                getActiveWorkflowUri,
                openTextDocument: vscode.workspace.openTextDocument,
                fileSize: sourceFileSize,
                workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
                sourceExtensions: profile.sourceExtensions
            });
            if (!sourceUri) {
                vscode.window.showWarningMessage(`Please open a ${sourceNoun} first, or pass its path/URI to the command.`);
                return;
            }
            const requestedNetwork = readRequestedNetworkName(arg);
            const canOpenSource = openabilityOf(profile);
            const canOpen = canOpenSource
                ? await canOpenSource(sourceUri, { requestedName: requestedNetwork })
                : undefined;
            if (decideDiagramOpen(canOpen, false) === 'text-fallback') {
                await showSourceAsText(sourceUri, inPlace(sourceUri, 'text', {
                    preview: true,
                    preserveFocus: false
                }));
                return;
            }
            // Whether a diagram for this file is already on screen, asked
            // BEFORE opening, because opening is what makes it true.
            const alreadyOpen = editorProvider?.getClientIdForDocumentUri(sourceUri) !== undefined;
            // Stash the requested graph the same way a drill-down does, so the
            // initial model request picks it up. `vscode.openWith` carries no
            // arbitrary data, so this side channel is the only way a name known
            // before the editor exists can reach the model source.
            if (requestedNetwork) {
                putPending(state.pendingNetworkBySourceUri, sourceUri.toString(), requestedNetwork);
            }
            // Open the source file with the workflow diagram editor
            await vscode.commands.executeCommand(
                'vscode.openWith',
                sourceUri,
                profile.customEditorViewType
            );
            if (requestedNetwork && alreadyOpen) {
                // The stash above is read by the INITIAL model request, and an
                // editor that already exists does not make one — `openWith`
                // focuses it instead. So asking for a different graph inside a
                // file you were already looking at did nothing at all: the name
                // was recorded, the tab came forward, and the diagram kept
                // showing what it showed before.
                //
                // That is the ordinary way to move between the graphs in one
                // file, and the case where nothing happening is hardest to
                // read, because the command plainly did SOMETHING — the editor
                // took focus.
                //
                // A refresh carries the name into a fresh model request, which
                // is the mechanism a drill-down already relies on.
                await refreshActiveDiagramModel({
                    sourceUri: sourceUri.toString(),
                    workflowName: requestedNetwork,
                    open: true
                });
            }
        })
    );

    // Command: Open diagram in split view
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.openDiagramSplit, async (arg?: DiagramOpenTargetArg) => {
            const sourceUri = await resolveDiagramOpenTarget(arg, {
                getActiveWorkflowUri,
                openTextDocument: vscode.workspace.openTextDocument,
                fileSize: sourceFileSize,
                workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
                sourceExtensions: profile.sourceExtensions
            });
            if (!sourceUri) {
                vscode.window.showWarningMessage(`Please open a ${sourceNoun} first, or pass its path/URI to the command.`);
                return;
            }
            const requestedNetwork = readRequestedNetworkName(arg);
            const canOpenSource = openabilityOf(profile);
            const canOpen = canOpenSource
                ? await canOpenSource(sourceUri, { requestedName: requestedNetwork })
                : undefined;
            if (decideDiagramOpen(canOpen, false) === 'text-fallback') {
                await showSourceAsText(sourceUri, {
                    preview: true,
                    preserveFocus: false,
                    viewColumn: vscode.ViewColumn.Beside
                });
                return;
            }
            // Open the source file with the network diagram editor in a split view
            const alreadyOpenBeside = editorProvider?.getClientIdForDocumentUri(sourceUri) !== undefined;
            if (requestedNetwork) {
                putPending(state.pendingNetworkBySourceUri, sourceUri.toString(), requestedNetwork);
            }
            await vscode.commands.executeCommand(
                'vscode.openWith',
                sourceUri,
                profile.customEditorViewType,
                vscode.ViewColumn.Beside
            );
            if (requestedNetwork && alreadyOpenBeside) {
                // Same reasoning as the non-split command above: the stash is
                // read by the initial model request, and an editor that already
                // exists does not make one.
                await refreshActiveDiagramModel({
                    sourceUri: sourceUri.toString(),
                    workflowName: requestedNetwork,
                    open: true
                });
            }
        })
    );

    // Command: Layout diagram
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.layoutDiagram, async () => {
            // Clear existing edge routes before auto-layout so ELK can compute fresh routing.
            // This avoids persisting stale bendpoints that can create odd dog-legs after layout.
            dispatchToActiveDiagram({ kind: 'dialogram.resetEdgeRoutes' } as any);

            // Trigger a (server-side) layout run for the active diagram.
            dispatchToActiveDiagram(TriggerLayoutAction.create());
        })
    );

    // Command: Refresh active diagram model
    context.subscriptions.push(
        // `open: true` enters the view named and records it (`readRefreshCommandArgs`).
        vscode.commands.registerCommand(profile.commands.refreshDiagramModel, refreshCommand(refreshHost))
    );

    // Command: Rename entity/symbol by name (chat-friendly command surface)
    context.subscriptions.push(
        vscode.commands.registerCommand(
            profile.commands.renameEntityByName,
            async (args?: { oldName?: string; newName?: string; sourceUri?: string }) => {
                const sourceUri = args?.sourceUri ? vscode.Uri.parse(args.sourceUri) : getActiveWorkflowUri();
                if (!isProfileSource(sourceUri)) {
                    const message = `No active ${sourceNoun} found. Focus a diagram or an editor on one and try again.`;
                    void vscode.window.showWarningMessage(message);
                    return { ok: false, message };
                }

                // A rename is an edit of the text, and a file VS Code keeps
                // from extensions (over 50 MB) has no text to edit here. The
                // file in front can be one now, so it is answered, not thrown.
                let document: vscode.TextDocument;
                try {
                    document = await vscode.workspace.openTextDocument(sourceUri);
                } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    const message = `Nothing was renamed: ${path.basename(sourceUri.fsPath)} could not be opened as text (${reason}).`;
                    void vscode.window.showWarningMessage(message);
                    return { ok: false, message };
                }

                const providedOldName = typeof args?.oldName === 'string' ? args.oldName.trim() : '';
                const oldName = providedOldName || (await vscode.window.showInputBox({
                    title: 'Rename Entity',
                    prompt: 'Current entity/symbol name',
                    ignoreFocusOut: true
                }))?.trim() || '';
                if (!oldName) {
                    return { ok: false, message: 'Rename canceled: missing current name.' };
                }

                const providedNewName = typeof args?.newName === 'string' ? args.newName.trim() : '';
                const newName = providedNewName || (await vscode.window.showInputBox({
                    title: 'Rename Entity',
                    prompt: `New name for ${oldName}`,
                    ignoreFocusOut: true,
                    validateInput: (value) => {
                        const v = value.trim();
                        if (!v) {
                            return 'Name is required.';
                        }
                        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(v)) {
                            return 'Name must be a valid identifier.';
                        }
                        return undefined;
                    }
                }))?.trim() || '';
                if (!newName) {
                    return { ok: false, message: 'Rename canceled: missing new name.' };
                }

                if (oldName === newName) {
                    return { ok: false, message: 'Rename skipped: names are identical.' };
                }

                const edit = await resolveRenameEdit(document, oldName, newName);
                if (!edit) {
                    const message = `Could not find a renameable symbol named '${oldName}' in ${path.basename(sourceUri.fsPath)}.`;
                    void vscode.window.showWarningMessage(message);
                    return { ok: false, message };
                }

                const applied = await vscode.workspace.applyEdit(edit);
                if (!applied) {
                    const message = 'Rename failed while applying workspace edits.';
                    void vscode.window.showErrorMessage(message);
                    return { ok: false, message };
                }

                await refreshActiveDiagramModel({ sourceUri: sourceUri.toString() });
                const message = `Renamed '${oldName}' to '${newName}'.`;
                return { ok: true, message };
            }
        )
    );

    // Command: Undo / Redo (server-side command stack)
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.undo, async () => {
            connector.dispatchAction(UndoAction.create());
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.redo, async () => {
            connector.dispatchAction(RedoAction.create());
        })
    );

    // Command: Fit diagram to viewport
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.fitToScreen, async () => {
            dispatchToActiveDiagram(FitToScreenAction.create([], {
                animate: true
            }));
        })
    );

    // Command: Center diagram, at the zoom the reader chose (viewport-commands.ts).
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.center, async () => {
            dispatchToActiveDiagram(centerKeepingZoom());
        })
    );

    // Command: Export diagram as SVG. The webview extracts the rendered diagram
    // with its computed styles inlined (diagram-client/src/svg-export.ts) and the
    // editor provider saves it, as the mlir-viewer does; the stock GLSP exporter
    // left the styles behind in the stylesheet.
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.exportSvg, async () => {
            const uri = getActiveWorkflowDiagramUri();
            if (!uri || !editorProvider) {
                vscode.window.showWarningMessage('No active diagram found. Focus an open diagram tab and try again.');
                return;
            }
            // To the one editor the command is about: two editors on the file
            // would each extract, and ask twice where to save.
            const clientId = editorProvider.getClientIdForDocumentUri(uri);
            if (!clientId || !editorProvider.postToClient(clientId, { type: 'dialogram.svg.extract' })) {
                vscode.window.showWarningMessage('No active diagram found. Focus an open diagram tab and try again.');
            }
        })
    );

    // Command: the launcher, which starts an external program on a viewer's
    // arguments, for outputs with no editor in VS Code.
    registerDiagramViewType(profile.customEditorViewType);
    if (profile.commands.launch) {
        context.subscriptions.push(registerLauncher(profile.commands.launch, profile, context.globalState));
    }

    // Command: Toggle grid background (client-side CSS class) for manual layout polish.
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.toggleGrid, async () => {
            const current = context.globalState.get<boolean>(gridStateKey, false);
            const next = !current;
            await context.globalState.update(gridStateKey, next);

            const action = { kind: SHOW_GRID_ACTION_KIND, show: next } as any;

            // Prefer dispatching to the diagram client associated with the active Workflow diagram tab.
            // This avoids relying on the webview being the active panel at dispatch time.
            const provider = editorProvider;
            const uri = getActiveWorkflowDiagramUri();
            const clientId = uri ? provider?.getClientIdForDocumentUri(uri) : undefined;

            if (process.env.GLSP_DEBUG === 'true') {
                // eslint-disable-next-line no-console
                console.log('[cal][grid] toggle', { next, uri: uri?.toString(), clientId });
            }

            if (!clientId) {
                vscode.window.showWarningMessage('No active Workflow diagram found. Focus an open diagram tab and try again.');
                // Fallback: dispatch to active client (requires webview focus).
                connector.dispatchAction(action);
                return;
            }

            // Send directly to the client to avoid clientActions gating (showGrid is client-only).
            const message: ActionMessage = { clientId, action };
            (connector as any).sendMessageToClient(clientId, message);
        })
    );

    // Command: toggle queue overlay visibility and refresh active diagram model.
    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.setQueueTraceVisible, async (args?: { visible?: boolean; sourceUri?: string; workflowName?: string }) => {
            const current = getQueueTraceVisible();
            const next = typeof args?.visible === 'boolean' ? args.visible : !current;
            await context.globalState.update(queueTraceVisibleStateKey(profile), next);
            // Overlay-only change (edge visibility): rebuild off the cached graph without a CLI
            // re-acquire or bounds round-trip.
            await refreshActiveDiagramModel({ sourceUri: args?.sourceUri, workflowName: args?.workflowName, agentContextOnly: true });
            return true;
        })
    );

    // Run driver: the CLI run/stop commands, the 400ms live-overlay polling, the
    // read-only SSE agent stream, and the per-entity agent-tool override state
    // are a profile-supplied capability (the toolkit's CliRunDriver for
    // external-tool-backed profiles). Core owns only the neutral host seams the driver
    // needs: the diagram refresh dispatch, the execution-overlay sink, the run
    // output channel, and the live-overlay signature hookup. Absent runDriver
    // (read-only profiles) => no run commands and no driver-fed glow.
    if (profile.runDriver) {
        const runOutput = vscode.window.createOutputChannel(`${profile.chat?.fullName ?? profile.displayName} Run`);
        context.subscriptions.push(runOutput);

        // The driver never holds the connector. It calls this with a source URI +
        // refresh kind + the run's networkName; core builds the EXACT
        // RequestModelAction the in-core run machinery did — request-id prefixes
        // `refresh-during-run-*` / `refresh-agent-ctx-*` preserved (diagram-server's
        // WorkflowRequestModelActionHandler matches on them).
        const requestRunRefresh = (sourceUriStr: string, kind: 'full' | 'agentContextOnly', networkName?: string): void => {
            const uri = vscode.Uri.parse(sourceUriStr);
            const clientIds = editorProvider.getClientIdsForDocumentUri(uri);
            if (clientIds.length === 0) {
                runOutput.appendLine(`[wf-lang live] SKIP ${kind === 'agentContextOnly' ? 'agent-ctx' : 'full'} refresh: provider=true clientId=undefined`);
                return;
            }
            // Every editor of the file shows the run, once the run is known.
            for (const clientId of clientIds) {
                // The run is the root's; the view may be a nested workflow under it,
                // in another file: the refresh asks for the view the editor shows,
                // and for the run the reader chose there while the editor keeps it.
                const refreshAction = RequestModelAction.create({
                    requestId: (kind === 'agentContextOnly' ? 'refresh-agent-ctx-' : 'refresh-during-run-') + Date.now(),
                    options: runRefreshOptions(editorProvider.getRefreshContextForClient(clientId), uri.toString(), kind, networkName, getQueueTraceVisible())
                });
                runOutput.appendLine(`[wf-lang live] dispatching ${kind === 'agentContextOnly' ? 'agent-ctx-only refresh' : 'full refresh'}`);
                connector.dispatchAction(refreshAction, clientId);
            }
        };

        // Live-execution glow: the driver publishes each watched diagram's overlay
        // signature; the provider refreshes on change. Always-on (independent of a
        // driver-managed run) so externally-started runs still glow. The driver
        // registers its source through the host so core does not hold the driver.
        const host: DiagramRunHost = {
            overlay: executionOverlay,
            askUser: async (question, sourceUri) => state.runQuestionHandler?.(question, sourceUri),
            // Only a profile with a chat can take a task; without one a failed
            // run is reported and nothing is offered.
            ...(profile.chat
                ? {
                    startChatTask: async (task: DiagramChatTask, sourceUri: string) => (await state.chatTaskHandler?.(task, sourceUri)) ?? false,
                    confirmInChat: async (confirm: DiagramChatConfirm, sourceUri: string) => state.chatConfirmHandler?.(confirm, sourceUri)
                }
                : {}),
            requestRefresh: requestRunRefresh,
            output: runOutput,
            // A listener that throws does not stop the driver's run from ending.
            runEnded: (end) => {
                try {
                    state.runEnds.fire(end);
                } catch (error) {
                    runOutput.appendLine(`[run end] a listener failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            },
            useLiveOverlaySignatureSource: (source) => {
                editorProvider.setLiveOverlaySignatureSource(source);
                context.subscriptions.push({ dispose: () => editorProvider.setLiveOverlaySignatureSource(undefined) });
            }
        };

        context.subscriptions.push(profile.runDriver(context, host));
    }

    // Status source: node states from a report the product's tool makes, shown
    // on demand. Its answer goes into the same overlay a run driver publishes
    // to (`DiagramRunHost.overlay`), and is drawn the same way; no driver is
    // needed, so a profile without one gets it too.
    if (profile.statusSource) {
        const statusSource = profile.statusSource;
        const statusOutput = vscode.window.createOutputChannel(`${profile.chat?.fullName ?? profile.displayName} ${statusSource.label}`);
        context.subscriptions.push(statusOutput);
        // An editor-title menu passes the editor's resource; the diagram's own
        // context menu, the command palette and a keybinding pass nothing, and
        // mean the diagram in front of the person.
        const statusTargetUri = (arg: unknown): vscode.Uri | undefined => {
            if (arg instanceof vscode.Uri) {
                return arg;
            }
            const text = typeof arg === 'string'
                ? arg
                : typeof (arg as { sourceUri?: unknown } | null)?.sourceUri === 'string'
                    ? (arg as { sourceUri: string }).sourceUri
                    : undefined;
            if (text && text.trim() !== '') {
                return /^\w[\w+.-]*:/.test(text) && !/^[a-zA-Z]:[\\/]/.test(text) ? vscode.Uri.parse(text) : vscode.Uri.file(text);
            }
            return getActiveWorkflowDiagramUri();
        };
        context.subscriptions.push(registerStatusSource(statusSource, {
            targetOf: (arg) => {
                const uri = statusTargetUri(arg);
                return uri ? { sourceUri: uri.toString(), file: uri.fsPath } : undefined;
            },
            overlay: executionOverlay,
            output: statusOutput,
            registerCommand: (id, handler) => vscode.commands.registerCommand(id, handler),
            withProgress: (title, task) => Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, task)),
            showError: (message) => void vscode.window.showErrorMessage(message),
            showWarning: (message) => void vscode.window.showWarningMessage(message),
            // Hides itself after the timeout; nothing to dispose.
            setStatusMessage: (message) => {
                vscode.window.setStatusBarMessage(message, 5000);
            }
        }));
    }

    // A catalog's "Add to Diagram" (`placeDefinition`): what the diagram in front
    // shows, then its node created there by the diagram, as the palette creates it.
    const placeCommand = profile.commands.placeDefinition;
    if (placeCommand) {
        context.subscriptions.push(vscode.commands.registerCommand(placeCommand, (request: unknown) => placeDefinition(request, {
            editorsOf: documentUri => editorProvider.placementEditors(documentUri),
            dispatch: (action, clientId) => connector.dispatchAction(action, clientId)
        })));
    }

    context.subscriptions.push(
        vscode.commands.registerCommand(profile.commands.layoutDiagramIfNeeded, async (sourceUriStr?: string) => {
            const sourceUri = sourceUriStr ? vscode.Uri.parse(sourceUriStr) : getActiveWorkflowDiagramUri();
            if (!sourceUri) {
                return false;
            }
            const provider = editorProvider;
            const clientId = provider?.getClientIdForDocumentUri(sourceUri);
            if (!provider || !clientId) {
                return false;
            }
            connector.dispatchAction(TriggerLayoutAction.create(), clientId);
            return true;
        })
    );
}

