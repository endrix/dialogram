/**
 * Workflow Source Model Storage
 *
 * Loads source models via the injected DiagramModelSource seam and transforms them to GModel.
 */

import 'reflect-metadata';

import {
    ActionDispatcher,
    ClientId,
    GModelRoot,
    GModelElement,
    GNode,
    GEdge,
    ModelState,
    SourceModelStorage
} from '@eclipse-glsp/server';
import { RequestModelAction, SaveModelAction } from '@eclipse-glsp/protocol';
import { inject, injectable, optional } from 'inversify';
import { URI } from 'vscode-uri';
import { instanceLayoutFor, type LayoutTarget, viewKey } from './layout-target';
import { drawnRevisionsOf, editsGroups, instanceNodeInView, instanceNodesOf, isInactive, normalizeLoadProgress, recordedFiringOutcomesOf, type RecordedFiringOutcome, parseNodeActions, indexRunStops, parseRunStops, isAnotherMachinesPath, picturesShown, reloadOfRequestId, RUN_STOPS_FILE, trailInstancePath, type GraphSourceAnalysis, type InstanceViewElement, type LoadProgress, type RunStopsIndex } from '@dialogram/shared';
import { fileIdentity, sameIdentity, type FileIdentity } from './same-file';
import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import {
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes,
    type WorkflowDiagramModel,
    WORKFLOW_NETWORK_MODEL_KEY,
    WORKFLOW_LAYOUT_PERSISTENCE_KEY,
    type GraphDocument,
    type DiagramModelSource,
    type GraphDiagnostic,
    type GraphNodeIdentity,
    type WorkflowRelationshipInfo,
    type WorkflowCallerReference,
    type HierarchyGraph,
    NODE_LIST_ARG
} from '@dialogram/shared';
import { GraphGModelSource } from '../model/graph-gmodel-source';
import { buildNodeList, type OverlayTokenOf } from './node-list';
import { edgeTokensOf } from './edge-tokens';
import { edgesOfInstance, fromRunRoot, instancePathOf, outputEdgesAtStep, recordsOfInstance, runRootPrefix, saysInstances } from './overlay-scope';
import { recordedRunOfTrail, recordedUnitAt, recordedUnitsOf, type RecordedRunOfView } from './recorded-run';
import { FileMemo } from '../services/file-memo';
import { portBusStateOf } from '../model/port-bundles';
import { applyKeptPortOrders, keptPortOrderChanges, withPortOrderChanges } from '../model/definition-port-order';
import { allowsStateEdits, placeHeldStates, withUnwrittenStates } from '../model/unwritten-states';
import { tunedLayoutOptions } from '../operations/layout-tuned-handler';
import { LayoutPersistenceService, type PictureRoomSize } from '../services/layout-persistence-service';
import { AgentStructuralEditSignal } from './agent-structural-edit-signal';
import { STORAGE_RUNTIME_OPTIONS, type StorageRuntimeOptions } from './storage-runtime-options';
import { LoadProgressReporter, counted, isBackgroundLoad } from './load-progress';
import { convertToGModelRoot } from './gmodel-convert';
import { applyPersistedEdgeRoutes } from '../routing/persisted-edge-routes';
import { hasGroups, placesDrawn, withGroupPlaces, withGroupsRenamed, type GroupPlaces } from './frame-places';
import { edgesThroughFrames, frameSizes, makeRoomForFrames } from './frames-beside';
import { drawnAgain, layoutDrawn } from './drawn-layout';
import { groupIdsDrawn, renameGroupsIn } from './group-ids';
import { endAwaitedPlaces, groupsBefore, recordGroupPlaces } from './recorded-place';
import { edgesAcross, edgesOutOfTheirBlock, relativeToParent, restoreGroupGeometry, routesOfPlaced } from './group-geometry';
import { clearAround, coversASibling, savedForOtherFrames, settleStructureFrames, unrouteEdgesOf, unstairFrameRoutes } from './structure-frame-geometry';
import { withBoundaryBusPositions } from './boundary-bus-positions';
import { withOpenNodePositions } from '../model/open-nodes';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf, writesSoFar, type LayoutPersistenceMeta } from './layout-snapshot';
import { PERF_ENABLED, perfNow, GraphLoadPerf, nextBuildCount } from './graph-load-perf';
import { DEFAULT_DIAGNOSTIC_COLLECTION, DEFAULT_DIAGNOSTIC_SOURCE, DIAGNOSTIC_COLLECTION, DIAGNOSTIC_SOURCE, getGraphDiagnosticsCollection } from './graph-diagnostics';
import { LoadAbandoned, LoadCancellation } from './load-cancellation';
import {
    NAV_TRAIL_ARG,
    RUN_ID_ARG,
    RUNTIME_PROFILE_ARG,
    GRAPH_SOURCE_URI_ARG,
    VIEW_ARG,
    parseViewArg,
    parseViewsMeta,
    withTrailView,
    ROOT_WORKFLOW_ARG,
    INSTANCE_PATH_ARG,
    parseNavigationTrailArg as sharedParseNavigationTrailArg,
    parseStringListArg,
    viewRequestOf,
    withAnsweredView,
    deriveTrailFallback as sharedDeriveTrailFallback
} from './graph-load-request-options';
import { DIAGRAM_MODEL_SOURCE } from './model-source-token';
import { applyNodePictures, NODE_PICTURE_SINK, pictureFactsOfAll, picturesArrived, type NodePictureSink } from './node-picture-facts';
import { picturePathsOf, type PictureOptions } from '../model/node-pictures';
import { asksForKeptView, buildFailed, firstBuildError, staleDocument } from './stale-graph';
import { DEFAULT_RUN_OUTPUT_DIR_SETTING_KEY, runOutputFolders } from './run-output-folder';

/** A document that built, and when it was drawn (`keptGraphFor`). */
type SourceModelStorageBuilt = { doc: any; sourceUri: string; filePath: string; opts: Record<string, unknown>; drawnAt: number };

/**
 * Exclude glob for the run-output *workspace* fallback scans (viewer run-log + live overlay). These
 * fallbacks only fire when the primary per-out-dir scan finds nothing (e.g. a CLI `--out-dir` run
 * wrote outside the resolved run-output dirs), and they run on the synchronous first-load critical
 * path. A bare `**` include with only `node_modules` pruned lets VS Code's file-search enumerate
 * build/output/VCS trees — hundreds of thousands of files in an LLVM-scale repo — which is exactly
 * the kind of synchronous workspace crawl the load path must never do. Prune the usual heavy roots
 * (build artifacts, VCS metadata) and all hidden dirs so the crawl is bounded regardless of
 * workspace size. Run-output dirs (`wf-out` and friends) are not hidden and are not named
 * `build`/`node_modules`, so a legitimate `--out-dir` target is still reachable.
 */
const RUN_OUTPUT_FALLBACK_EXCLUDE_GLOB =
    '{**/node_modules/**,**/build/**,**/dist/**,**/.git/**,**/.*/**}';

/** Result cap for the run-output workspace fallback scans (kept from the pre-hardening code). */
const RUN_OUTPUT_FALLBACK_MAX_RESULTS = 50;

/**
 * Whether a saved layout can be used as it stands, or the diagram has to be
 * laid out afresh.
 *
 * A saved layout suppresses the initial layout run, so this decides for the
 * whole graph and not just for the nodes the file happens to mention.
 *
 * It used to be enough for the layout to place ANY node. The reasoning behind
 * that threshold was sound as far as it went: a file matching nothing came from
 * a different runtime and had to be ignored. What it missed is the case in
 * between, a layout saved while the graph had fewer nodes in it. Such a file
 * matched some nodes, counted as a layout, and suppressed the run — so every
 * node it had never heard of kept the position it was born with, which is the
 * origin. They end up stacked on one another in a corner, joined by edges too
 * short to see, and because only the last one drawn is visible the diagram
 * reads as having lost its content rather than never having been placed.
 *
 * A graph gains nodes whenever what the producer emits changes: a filter
 * switched off, a view showing more detail, an edited source file. None of that
 * is rare, and all of it produced a broken picture with nothing to explain it.
 *
 * The cost of requiring full coverage is that gaining one node re-lays-out the
 * diagram, so a hand-arrangement is lost. That is a genuine loss and still the
 * better side of the trade: an arrangement the reader chose is worth less than
 * a diagram they can read, the result is persisted immediately so it happens
 * once, and this failure is at least visible where the other was silent.
 *
 * A graph whose producer says it grows (`graph.meta.incremental`) is the
 * exception, and the reason is the same one turned round: it gains nodes at
 * every step by design, and laying it out again each time would move what
 * the reader has just read. Its saved layout is used as long as it places
 * some node (`placedNodeCount`); the nodes it does not place are put beside
 * their neighbours once the client has measured them
 * (incremental-placement.ts), so none is left at the origin.
 *
 * So is a diagram whose producer edits its groups (`editsGroups`), for its
 * source is edited beside it: a block taken out of the text and put back, a
 * line that does not parse until the next key, a node made in a loop drawn
 * twice. Each has nodes without a place, and none is a reason to move the
 * rest, which a person has arranged.
 */
export function savedLayoutIsUsable(
    hasSavedPositions: boolean,
    unpositionedNodeCount: number,
    coincidentNodeCount = 0,
    placedNodeCount?: number
): boolean {
    if (placedNodeCount !== undefined) {
        return hasSavedPositions && placedNodeCount > 0 && coincidentNodeCount === 0;
    }
    return hasSavedPositions && unpositionedNodeCount === 0 && coincidentNodeCount === 0;
}

/**
 * What a product's analysis says of a large file's text, kept by product (its
 * operation prefix) so every editor of the file shares one reading.
 */
const RELATIONSHIP_MEMOS = new Map<string, FileMemo<WorkflowRelationshipInfo>>();
const DEFINITION_RANGE_MEMOS = new Map<string, FileMemo<unknown>>();

function memoFor<T>(memos: Map<string, FileMemo<T>>, product: string | undefined): FileMemo<T> {
    const key = product ?? '';
    let memo = memos.get(key);
    if (!memo) {
        memo = new FileMemo<T>();
        memos.set(key, memo);
    }
    return memo;
}

/** Whether a document's producer says its graph grows a step at a time (`graph.meta.incremental`). */
export function graphGrows(doc: { graph?: { meta?: Record<string, unknown> } } | undefined): boolean {
    return doc?.graph?.meta?.['incremental'] === true;
}

/**
 * How many nodes share a position with another node.
 *
 * Covering every node turned out not to be enough. A layout captured before its
 * nodes were ever placed names all of them and puts several at the same point —
 * the origin, usually, since that is where a node starts. It passes a coverage
 * check, suppresses the layout run, and is restored faithfully on every open,
 * so the diagram opens stacked forever and only a layout by hand fixes it.
 *
 * Two nodes at the same coordinates is the reliable signature. No layout engine
 * ever produces it, and nobody drags one node exactly on top of another, so it
 * means the positions were recorded rather than computed.
 */
export function countCoincidentNodes(positions: Iterable<{ x: number; y: number }>): number {
    const seen = new Set<string>();
    let coincident = 0;
    for (const { x, y } of positions) {
        const key = `${x},${y}`;
        if (seen.has(key)) {
            coincident++;
        }
        seen.add(key);
    }
    return coincident;
}

/**
 * Source model storage for Workflow diagrams.
 * Acquires the graph via the injected DiagramModelSource seam and transforms it to GModel.
 */
/** The run an overlay came from, and the token it leaves on an edge (edge-tokens.ts), for the node list. */
type AppliedOverlay = { runId: string; outDir: string; tokenOf: OverlayTokenOf };

/** A run a node list's rows are drawn from: the arguments its nodes' root carries, and its edges' tokens. */
type ListRun = { args: Record<string, unknown>; tokenOf: OverlayTokenOf };

/** The run's arguments a view's root carries, which a node opener reads. */
function runArgs(runId: string, outDir: string): Record<string, unknown> {
    return { 'wf:viewerOverlayRunId': runId, 'wf:viewerOverlayOutDir': outDir };
}

/** Take off an edge what a run put on it: the token it carried, its queue size at a step. */
function clearEdgeOverlay(edge: GEdge): void {
    const args = edge.args as Record<string, unknown> | undefined;
    if (args) {
        delete args[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN];
        delete args[WorkflowDiagramMetadata.QUEUE_SIZE];
    }
}

/** Call `fn` on every edge under `element`. */
function walkGEdges(element: { children?: unknown[] }, fn: (edge: GEdge) => void): void {
    for (const child of element.children ?? []) {
        if (child instanceof GEdge) {
            fn(child);
        }
        walkGEdges(child as { children?: unknown[] }, fn);
    }
}

/** "177 nodes, 565 edges": how big a graph is, for the line under what is being done with it. */
function countOfGraph(doc: GraphDocument): { nodes: number; edges: number } {
    // A document's graph is the producer's own shape; these two lists are what every one has.
    const graph = doc.graph as { nodes?: unknown; edges?: unknown } | undefined;
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes.length : 0;
    const edges = Array.isArray(graph?.edges) ? graph.edges.length : 0;
    return { nodes, edges };
}

function sizeOfGraph(doc: GraphDocument): string {
    const { nodes, edges } = countOfGraph(doc);
    return nodes === 0 && edges === 0 ? '' : `${counted(nodes, 'node')}, ${counted(edges, 'edge')}`;
}

@injectable()
export class WorkflowSourceModelStorage implements SourceModelStorage {

    private readonly workflowNodeIdentityCache = new Map<string, Promise<Set<string> | undefined>>();

    /** Problems-panel collection for graph diagnostics; created lazily inside a VS Code host. */
    private graphDiagnostics?: import('vscode').DiagnosticCollection;
    /** Files we published diagnostics to on the previous load, cleared before the next set. */
    private lastDiagnosedFiles: string[] = [];
    /**
     * The document the current model was built from, with what it was built
     * for: a change that is the reader's alone (opening a bundle) rebuilds
     * from it rather than asking the producer for the graph again.
     */
    private lastDocument?: { doc: any; sourceUri: string; filePath: string; opts: Record<string, unknown> };
    /**
     * The last document that built, and when it was drawn: what a failed
     * build of the same view keeps on screen, marked stale (stale-graph.ts).
     */
    private lastBuilt?: SourceModelStorageBuilt;

    /**
     * Short-TTL cache for {@link getWorkflowCallerReferences}. That lookup walks every source
     * file under the workspace to find which workflows call the open one — expensive, and the
     * diagram reloads on a polling timer, so it was re-run several times a second for an answer
     * that virtually never changes between ticks. Cache it briefly: the polling refreshes reuse
     * one scan, and an edit to an *unrelated* file is reflected after at most TTL ms. Keyed by
     * `${resolvedFilePath}::${workflowName}`. Only feeds the `wf:parentWorkflows` breadcrumb —
     * never node/edge geometry — so staleness is cosmetic.
     */
    private readonly callerReferencesCache = new Map<string, { at: number; value: WorkflowCallerReference[] }>();
    private static readonly CALLER_REFERENCES_TTL_MS = 10_000;

    /**
     * In-flight de-duplication for {@link getWorkflowCallerReferences}. The caller-reference walk is
     * the one O(workspace) traversal on the load path (bounded per-walk by the source-analysis
     * directory ceiling, but still the heaviest overlay-adjacent I/O). It is scheduled off the
     * critical path as deferred discovery; when a diagram opens and the user immediately triggers a
     * refresh (e.g. toggling queue-trace visibility) BEFORE the first walk resolves, both loads see a
     * cold result cache and would each launch a full parallel walk. Keyed by the same
     * `${resolvedFilePath}::${workflowName}` as {@link callerReferencesCache}, this shares a single
     * in-flight walk across those overlapping builds; the entry is cleared as soon as the walk
     * settles so the TTL result cache takes over for subsequent loads.
     */
    private readonly callerReferencesInFlight = new Map<string, Promise<WorkflowCallerReference[]>>();

    /**
     * Parsed-entry cache for the append-only `run-log.jsonl` files under each run-output dir. A
     * single diagram load reads that log three times — the viewer overlay, the agent-context, and
     * the run-history scans each open it independently — and in a workspace with months of runs the
     * file grows to many MB, so re-reading and re-parsing it dominated the overlay phase (~700ms
     * cold). {@link readRunLogEntries} funnels all three readers through this cache, keyed by the
     * absolute log path and invalidated on any change to the file's size or mtime, so a cold load
     * reads+parses the log once and an unchanged repeat load skips the read entirely. The cached
     * entries are read-only to consumers (they only inspect fields), so the shared array is safe to
     * hand out without copying. Behavior is identical to the previous inline reads: the same valid
     * JSON-object entries in the same file order (invalid/blank lines are dropped, exactly as each
     * caller already did).
     */
    private readonly runLogEntryCache = new Map<string, { mtimeMs: number; size: number; entries: ReadonlyArray<Record<string, unknown>> }>();

    /**
     * What each run-output JSON file last parsed to, by path, keyed on the file's size and mtime
     * (see {@link readJsonFileMemo}). A run writes `run.wf-viewer.live.json` at every firing and the
     * diagram re-reads it every 400ms, so now and then it reads the file halfway written, which does
     * not parse. That used to count as no file: the loader fell through to the previous run, the
     * ring went off and the previous run's queue sizes came on, and the next read put things back.
     * A file that does not parse is now read as it last did.
     */
    private readonly jsonFileMemo = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

    /**
     * The live overlay last read from each run-output dir, as the file held it. When a run ends
     * its live file goes (or says it is not running) before the run's record is in `run-log.jsonl`,
     * and in between the loader found only the previous run. While the log has no record of the
     * run, its last live overlay stands, as finished.
     */
    private readonly lastLiveOverlay = new Map<string, unknown>();

    /**
     * Short-TTL memo for the run-output *workspace* fallback scans (see
     * {@link findRunOutputFallbackFiles}). The fallback only fires when the primary per-out-dir scan
     * misses, but when it does it must not re-crawl the workspace once per consumer or once per
     * polling reload: the diagram reloads on a timer, so an un-memoized crawl re-ran several times a
     * second. Keyed by the search glob; a single crawl is reused for TTL ms. Mirrors the
     * {@link callerReferencesCache} pattern — the only staleness is that a run-output dir created
     * mid-window is discovered after at most TTL ms, which is well within the reload cadence.
     */
    private readonly runOutputFallbackCache = new Map<string, { at: number; paths: string[] }>();
    private static readonly RUN_OUTPUT_FALLBACK_TTL_MS = 30_000;

    @inject(ModelState)
    protected modelState!: ModelState;

    @inject(LayoutPersistenceService)
    protected layoutPersistence!: LayoutPersistenceService;

    /**
     * GLSP action dispatcher, used to deliver deferred caller-reference discovery through a single
     * background model refresh (see {@link scheduleDeferredCallerDiscovery}). `@optional()` because
     * unit tests construct this class directly (bypassing DI); when absent the deferral degrades to
     * a no-op refresh (the caller cache is still warmed for the next polling load).
     */
    @inject(ActionDispatcher)
    @optional()
    protected actionDispatcher?: ActionDispatcher;

    /**
     * Neutral runtime options (settings namespace + operation-prefix) supplied as plain data by
     * the consuming extension via `server-module.ts`. `@optional()` because tests may
     * construct this class directly (bypassing DI); reads degrade to empty strings when absent.
     */
    @inject(STORAGE_RUNTIME_OPTIONS)
    @optional()
    protected storageOptions?: StorageRuntimeOptions;

    /** Where the host hears which picture files this client's model shows (node-picture-facts.ts). */
    @inject(NODE_PICTURE_SINK)
    @optional()
    protected pictureSink?: NodePictureSink;

    @inject(ClientId)
    @optional()
    protected clientId?: string;

    /** Whether this session has told the host of pictures: it is told again when there are none any more. */
    private toldPictures = false;
    /** The files named by nodes that were drawn in the square room of a picture not known yet, in this session. */
    private readonly squareRooms = new Set<string>();
    /** By file shown, the graph's node ids whose inputs a picture has reached in this session. */
    private readonly grownRooms = new Map<string, Set<string>>();
    /**
     * By file shown, the model's ids of the nodes whose room grows at the
     * next drawing, with their size before: that drawing makes room for
     * them, as for a node that opens (`toggleLayout`).
     */
    private readonly roomsGrowing = new Map<string, Map<string, { width: number; height: number }>>();

    /** The product's name, for the Problems panel; absent, the platform's `workflow`. */
    @inject(DIAGNOSTIC_SOURCE)
    @optional()
    protected diagnosticSource?: string;

    /** The product's Problems collection; absent, the platform's `workflow-graph`. */
    @inject(DIAGNOSTIC_COLLECTION)
    @optional()
    protected diagnosticCollection?: string;

    /**
     * The session's loads that can lose their reader (see `load-cancellation.ts`).
     * `@optional()` for the tests that build the storage by hand: without it
     * `getGraph` is handed no signal, as before.
     */
    @inject(LoadCancellation)
    @optional()
    protected loadCancellation?: LoadCancellation;

    /**
     * `DiagramModelSource` used to acquire graph documents and language-specific source analysis.
     * Injected the same way as `layoutPersistence` in the real DI container (see
     * `server-module.ts`), which always supplies it in production. `@optional()` because
     * tests that construct this class directly (bypassing DI) may not set one; when absent, every
     * consumer degrades gracefully (an inline "no model source configured" failure document for
     * acquisition, empty/undefined for the optional node-identity and analysis capabilities).
     * Storage depends ONLY on the neutral `DiagramModelSource` interface.
     */
    @inject(DIAGRAM_MODEL_SOURCE)
    @optional()
    protected injectedModelSource?: DiagramModelSource;

    /**
     * Per-session agent auto-layout signal. `@optional()` because it is bound only in the
     * MCP-enabled container (absent in the palette/webview flow and in unit tests). Every source
     * (re)load bumps its reload generation so a marked agent structural edit only becomes
     * consumable AFTER the reload that actually carries it — never on the premature post-operation
     * submit that runs on the not-yet-reloaded model. See {@link AgentStructuralEditSignal}.
     */
    @inject(AgentStructuralEditSignal)
    @optional()
    protected agentEditSignal?: AgentStructuralEditSignal;

    /**
     * Where this session says what its reader is waiting for (see
     * `load-progress.ts`). `@optional()`: tests build this class by hand.
     */
    @inject(LoadProgressReporter)
    @optional()
    protected loadProgress?: LoadProgressReporter;

    private ensureModelSource(): DiagramModelSource | undefined {
        return this.injectedModelSource;
    }

    /**
     * Inline failure document used when no `DiagramModelSource` is bound (never in production,
     * where the factory is always supplied). Mirrors the model source's graph-export failure shape
     * so the diagram degrades to a single labelled error node rather than crashing.
     */
    private buildNoModelSourceDocument(filePath: string): GraphDocument {
        const message = 'No model source configured for this diagram.';
        const fallbackGraphName = path.basename(filePath, path.extname(filePath)) || 'workflow';
        return {
            version: '1',
            partial: true,
            failed: true,
            errors: [{ message, file: filePath }],
            graph: {
                id: `wf:${fallbackGraphName}`,
                nodes: [
                    {
                        id: '__graph_export_error__',
                        kind: 'task',
                        label: 'Graph export failed',
                        type: 'LoadError',
                        scope: '',
                        ports: [],
                        meta: { isErrored: true, errorMessage: message }
                    }
                ],
                edges: [],
                subgraphs: [],
                // Nothing was drawn, so nothing can be edited: no palette tools,
                // no ports to add in the panel, no editing in the menu. The
                // view comes back as it was once its file exports again.
                meta: { readOnly: true }
            }
        };
    }

    /**
     * Load the source model from a workflow document.
     * Only `.py` files are supported.
     */
    async loadSourceModel(action: RequestModelAction): Promise<void> {
        const sourceUri = this.getSourceUri(action);
        if (!sourceUri) {
            throw new Error('No sourceUri provided in RequestModelAction');
        }

        await this.loadSourceModelDocument(action, sourceUri);
    }

    private async loadSourceModelDocument(action: RequestModelAction, sourceUri: string): Promise<void> {
        // A refresh by the host names no view: the trail's last crumb does.
        const opts = withTrailView(sourceUri, action.options ?? {});
        const workflowFilePath = URI.parse(sourceUri).fsPath;
        const perf = new GraphLoadPerf(path.basename(workflowFilePath));
        // Acquisition (graph-acquisition strategy, model-source attempt + breadcrumb retry, CLI spawn,
        // plan-cache, static fallback) lives in the `DiagramModelSource` seam. This method
        // only runs the `finishLoadFromDoc` continuation (GModel conversion, layout persistence,
        // overlays, ModelState wiring).
        const modelSource = this.ensureModelSource();
        if (!modelSource) {
            console.warn('[WorkflowSourceModelStorage] No model source configured; rendering failure document.');
        }
        // What this load is doing, for the reader waiting on it; not for a
        // load nobody is waiting on (see `isBackgroundLoad`).
        const reporter = this.loadProgress;
        const background = isBackgroundLoad(action.requestId, action.options);
        const watched = reporter?.telling === true && !background;
        const say = (progress: LoadProgress): void => {
            if (watched) {
                reporter?.say(progress);
            }
        };
        // Whether anybody still wants this graph: aborted when the editor
        // closes, or when the reader asks for another before it has come
        // (once the diagram shows a graph: a first load is let finish, see
        // `load-cancellation.ts`). Asked before anything is said, since a
        // request replaced while it waited in the queue does not load at all.
        const signal = this.loadCancellation?.begin(action, !background, !background && this.modelState?.root !== undefined);
        const abandoned = (): LoadAbandoned | undefined =>
            signal?.aborted ? new LoadAbandoned(LoadCancellation.why(signal)) : undefined;
        try {
            const before = abandoned();
            if (before) {
                throw before;
            }
            // A refresh asked with `reload`: this request's own value, or one
            // owed by a reload this request replaced (`load-cancellation.ts`).
            const own = reloadOfRequestId(action.requestId);
            const reload = this.loadCancellation ? this.loadCancellation.reloadFor(action, own, !background) : own;
            if (watched) {
                reporter?.sayPhase(
                    'reading',
                    { message: `Reading ${path.basename(workflowFilePath)}` },
                    { file: workflowFilePath }
                );
            }
            // What is inside "reading" is the product's to say, for as long
            // as it is reading: a product that goes on talking after it has
            // answered (the output of a build it gave up on) is reporting on
            // nothing this diagram is waiting for. Nor after its load was
            // abandoned: the words would be laid over the newer load's.
            let reading = true;
            let doc: GraphDocument | undefined;
            const writes = writesSoFar(this.modelState);
            try {
                doc = modelSource
                    ? await modelSource.getGraph(sourceUri, {
                          requestOptions: opts,
                          ...(watched
                              ? {
                                    progress: (said: LoadProgress) => {
                                        const progress = reading && !signal?.aborted ? normalizeLoadProgress(said) : undefined;
                                        if (progress) {
                                            say(progress);
                                        }
                                    }
                                }
                              : {}),
                          ...(signal ? { signal } : {}),
                          ...(reload !== undefined ? { reload } : {})
                      })
                    : this.buildNoModelSourceDocument(workflowFilePath);
            } catch (error) {
                // A producer that stops when told to may well throw: that is
                // the abandonment, not a failure to show the reader.
                throw abandoned() ?? error;
            } finally {
                reading = false;
                // The signal is for the product's own work, which is over:
                // a request that arrives from here on replaces nothing of
                // this load, and what is drawn of its answer is drawn.
                if (signal) {
                    // A reload answered is no longer owed; one abandoned is
                    // owed still, to the request that replaced it.
                    if (reload !== undefined) {
                        this.loadCancellation?.settle(reload, !signal.aborted);
                    }
                    this.loadCancellation?.end(signal);
                }
            }
            // Whatever came back of an abandoned load is drawn for nobody, and
            // would be drawn over the newer load's graph.
            const gone = abandoned();
            if (gone) {
                throw gone;
            }
            perf.mark('acquire');
            if (!doc) {
                // Nothing to draw anew, and not the end of the wait yet. The
                // handler goes on to submit what there was, and that submit
                // ends it, at the model it sends; where there was nothing
                // (the first load of a session) the submit fails, and the
                // handler ends it there.
                return;
            }
            // The model source pre-normalizes its diagnostics onto `doc.diagnostics` (walking its own
            // pre-transform payload). Storage publishes them verbatim -- no product-shaped walking here.
            void this.publishGraphDiagnostics(doc.diagnostics ?? [], workflowFilePath);
            // The model source may resolve different request options than the caller passed (the
            // breadcrumb-trail retry); `finishLoadFromDoc` needs those resolved options for layout/id.
            const resolvedOptions = (doc as { resolvedOptions?: Record<string, unknown> }).resolvedOptions ?? opts;
            // A failed build of the view on screen keeps the graph it last
            // built, marked stale with the error (stale-graph.ts). Its
            // diagnostics are published above all the same.
            const failed = buildFailed(doc);
            const kept = failed ? this.keptGraphFor(workflowFilePath, resolvedOptions) : undefined;
            if (kept) {
                const stale = staleDocument(kept.doc, kept.drawnAt, firstBuildError(doc, workflowFilePath));
                // The view is the kept one (asksForKeptView), and whatever
                // else the request chose (a run, a trail) is taken, so a
                // later rebuild asks for it.
                const keptOptions = { ...kept.opts, ...resolvedOptions };
                this.lastDocument = { doc: stale, sourceUri: kept.sourceUri, filePath: kept.filePath, opts: keptOptions };
                if (watched) {
                    reporter?.sayPhase(
                        'drawing',
                        { message: 'Drawing the diagram', detail: sizeOfGraph(stale) },
                        { file: kept.filePath, ...countOfGraph(stale) }
                    );
                }
                await this.finishLoadFromDoc(stale, kept.sourceUri, kept.filePath, keptOptions, perf);
                return;
            }
            if (!failed) {
                this.lastBuilt = { doc, sourceUri, filePath: workflowFilePath, opts: resolvedOptions, drawnAt: Date.now() };
            }
            this.lastDocument = { doc, sourceUri, filePath: workflowFilePath, opts: resolvedOptions };
            if (watched) {
                const size = countOfGraph(doc);
                reporter?.sayPhase(
                    'drawing',
                    { message: 'Drawing the diagram', detail: sizeOfGraph(doc) },
                    { file: workflowFilePath, ...size }
                );
            }
            await this.finishLoadFromDoc(doc, sourceUri, workflowFilePath, resolvedOptions, perf, undefined, writes);
        } catch (error) {
            // No model follows a load that failed, so nothing else would end the
            // wait. One that was abandoned is not this load's to end: a newer
            // load has the indicator now, or there is no diagram to show it.
            if (watched && !(error instanceof LoadAbandoned)) {
                reporter?.endWithoutModel();
            }
            throw error;
        } finally {
            // Ended already once the product was asked; this is for a load
            // that ended before it was.
            if (signal) {
                this.loadCancellation?.end(signal);
            }
        }
    }

    /** The last graph that built, when a failed build of `filePath` asks for its view. */
    private keptGraphFor(filePath: string, failedOptions: Record<string, unknown>): SourceModelStorageBuilt | undefined {
        const built = this.lastBuilt;
        return built && built.filePath === filePath && asksForKeptView(built.opts, failedOptions) ? built : undefined;
    }

    /**
     * The places of the model shown, where it is the view of `filePath` and
     * `networkId`: given by its load, or by its first layout. A model not yet
     * laid out has none (a node without a place is not collected), and a
     * layout without them is not usable (`savedLayoutIsUsable`): it is
     * measured and laid out. `undefined` for another view, or one still shown
     * on its fallback's layout, which a load reads again as before.
     */
    private shownPlacesOf(filePath: string, networkId: string): { positions: Map<string, { x: number; y: number }>; routes: Map<string, { x: number; y: number }[]> } | undefined {
        const meta = this.modelState?.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as LayoutPersistenceMeta | undefined;
        const root = this.modelState?.root;
        if (!meta || !root || meta.workflowFilePath !== filePath || meta.networkId !== networkId || meta.layoutIsFallback === true) {
            return undefined;
        }
        return { positions: collectNodePositions(root), routes: collectEdgeRoutes(root) };
    }

    /**
     * Build the model again from the document it was last built from. The
     * positions and routes are `current`'s, the ones the diagram has now,
     * where given, and the layout file's otherwise; which bundles are open is
     * always the file's. `false` when there is no document yet.
     */
    async rebuildFromLastDocument(current?: { positions: Map<string, { x: number; y: number }>; routes: Map<string, { x: number; y: number }[]> }): Promise<boolean> {
        const last = this.lastDocument;
        if (!last) {
            return false;
        }
        await this.finishLoadFromDoc(last.doc, last.sourceUri, last.filePath, last.opts, undefined, current);
        return true;
    }

    /**
     * Publish the model source's pre-normalized {@link GraphDiagnostic}s to the VS Code Problems
     * panel with jump-to-line. Clears stale entries from the previous load. No-op outside a VS Code
     * host (tests/headless). The vscode Diagnostic construction is intentionally identical to the
     * pre-decoupling code (an entry with no `uri` defaults to the workflow file; line/column are
     * 0-indexed; the range spans to the end of the line) so published diagnostics are byte-identical.
     */
    private async publishGraphDiagnostics(
        diagnostics: GraphDiagnostic[],
        workflowFilePath: string
    ): Promise<void> {
        let vscode: typeof import('vscode');
        try {
            vscode = await import('vscode');
        } catch {
            return;
        }
        // Outside a real VS Code host (unit tests / headless) the module may be a partial mock
        // without the `languages`/`Diagnostic` APIs — degrade to a no-op rather than throwing.
        if (!vscode?.languages?.createDiagnosticCollection || typeof vscode.Diagnostic !== 'function') {
            return;
        }
        this.graphDiagnostics = getGraphDiagnosticsCollection(vscode, this.diagnosticCollection ?? DEFAULT_DIAGNOSTIC_COLLECTION);
        const severityOf = (s: GraphDiagnostic['severity']): import('vscode').DiagnosticSeverity =>
            s === 'warning' ? vscode.DiagnosticSeverity.Warning
                : s === 'info' ? vscode.DiagnosticSeverity.Information
                    : vscode.DiagnosticSeverity.Error;
        const byFile = new Map<string, import('vscode').Diagnostic[]>();
        for (const diagnostic of diagnostics) {
            const targetFile = typeof diagnostic.uri === 'string' && diagnostic.uri.trim() !== ''
                ? diagnostic.uri
                : workflowFilePath;
            const ln = Math.max(0, (typeof diagnostic.startLine === 'number' && Number.isFinite(diagnostic.startLine) ? diagnostic.startLine : 1) - 1);
            const hasColumn = typeof diagnostic.startColumn === 'number' && Number.isFinite(diagnostic.startColumn) && diagnostic.startColumn > 1;
            const startCol = hasColumn ? Math.max(0, diagnostic.startColumn! - 1) : 0;
            // Span to the end of the line so the squiggle is visible (a zero-width range renders as
            // an invisible caret). VS Code clamps the end character to the actual line length.
            const endCol = Number.MAX_SAFE_INTEGER;
            const diag = new vscode.Diagnostic(new vscode.Range(ln, startCol, ln, endCol), diagnostic.message, severityOf(diagnostic.severity));
            diag.source = this.diagnosticSource ?? DEFAULT_DIAGNOSTIC_SOURCE;
            if (typeof diagnostic.code === 'string' && diagnostic.code.trim() !== '') {
                diag.code = diagnostic.code.trim();
            }
            const list = byFile.get(targetFile) ?? [];
            list.push(diag);
            byFile.set(targetFile, list);
        }

        for (const stale of this.lastDiagnosedFiles) {
            this.graphDiagnostics.delete(vscode.Uri.file(stale));
        }
        const fresh: string[] = [];
        for (const [file, diags] of byFile) {
            this.graphDiagnostics.set(vscode.Uri.file(file), diags);
            fresh.push(file);
        }
        this.lastDiagnosedFiles = fresh;
    }

    private async finishLoadFromDoc(
        doc: any,
        sourceUri: string,
        filePath: string,
        opts: Record<string, unknown>,
        perf?: GraphLoadPerf,
        current?: { positions: Map<string, { x: number; y: number }>; routes: Map<string, { x: number; y: number }[]> },
        /** How many edits had been written when this was read (`placesWritten`). */
        writes = 0
    ): Promise<void> {
        // A file that is one unit's view and nothing else is answered with
        // that view, asked or not: shown, kept and edited as that view. Only
        // what is shown takes it; a request made again from here (the callers'
        // refresh) asks what was asked.
        const shown = withAnsweredView(opts, doc);
        const workflowRelationshipInfo = await this.getWorkflowRelationshipInfo(filePath);
        perf?.mark('relInfo');
        const localWorkflowNames = workflowRelationshipInfo.workflowNames;
        const requestedWorkflowName = typeof opts.networkName === 'string' && opts.networkName.trim() !== ''
            ? opts.networkName.trim()
            : undefined;
        const defaultWorkflowName = requestedWorkflowName
            ? undefined
            : this.ensureModelSource()?.analysis?.pickDefaultWorkflowName(
                filePath,
                localWorkflowNames,
                workflowRelationshipInfo.entryWorkflowNames
            );
        const selectedWorkflowName = requestedWorkflowName ?? defaultWorkflowName;

        const workflowName = selectedWorkflowName
            ?? String(doc?.graph?.id ?? '').replace(/^wf:/, '');

        let workflowFilePath = filePath;
        // Qualify hierarchical network IDs so each instance-path gets its own layout
        // (e.g. "qwen35_model/decoder_block/decoder_layer"). Only a hierarchical runtime ever
        // supplies the root-workflow arg, so gating on its presence (rather than the settings
        // namespace) preserves behavior while keeping storage product-neutral.
        let networkId = workflowName || String(doc?.graph?.id ?? 'workflow').replace(/^wf:/, '');
        const hierarchicalRoot = typeof opts[ROOT_WORKFLOW_ARG] === 'string' && String(opts[ROOT_WORKFLOW_ARG]).trim() !== ''
            ? String(opts[ROOT_WORKFLOW_ARG]).trim()
            : undefined;
        let fallbackLayout: LayoutTarget | undefined;
        if (hierarchicalRoot) {
            const hierarchicalInstancePath = parseStringListArg(opts[INSTANCE_PATH_ARG]);
            const parts = [hierarchicalRoot, ...hierarchicalInstancePath, networkId];
            networkId = parts.join('/');
        } else if (this.storageOptions?.nestedNavigation === 'in-place') {
            // A nested workflow shown in place is an instance of the editor's
            // root: its layout is the root's, per instance, falling back to the
            // workflow's standalone layout until it has one of its own.
            const instance = instanceLayoutFor(
                this.parseNavigationTrailArg(opts[NAV_TRAIL_ARG]),
                { filePath: workflowFilePath, workflowName: networkId },
                uri => URI.parse(uri).fsPath
            );
            if (instance) {
                workflowFilePath = instance.target.filePath;
                networkId = instance.target.networkId;
                fallbackLayout = instance.fallback;
            }
        }
        // A view other than the structure draws other nodes: its layout is its
        // own, under the workflow's key with the view's suffix (an instance
        // layout already carries it from the trail's last crumb).
        const view = parseViewArg(shown[VIEW_ARG]);
        if (view && !networkId.endsWith(`@${view}`)) {
            networkId = viewKey(networkId, view);
            if (fallbackLayout) {
                fallbackLayout = { ...fallbackLayout, networkId: viewKey(fallbackLayout.networkId, view) };
            }
        }
        // A rebuild keeps the diagram as it is now: a move undone in memory, or
        // one the layout file could not take, is not the file's. So does a
        // graph with groups to edit that is kept while its source does not
        // build: what an edit noted of them, and saved, is for the next
        // drawing made from the source, and waits for it.
        const kept = doc?.stale !== undefined;
        let before = groupsBefore(this.modelState, workflowFilePath, networkId, kept);
        const places = current ?? (kept && before.drawn.length > 0 ? this.shownPlacesOf(workflowFilePath, networkId) : undefined);
        const fromCurrent = places !== undefined && places.positions.size > 0;
        let loadedLayoutPositions = fromCurrent
            ? new Map(places!.positions)
            : await this.layoutPersistence.loadLayout(workflowFilePath, networkId);
        let edgeRoutes = fromCurrent
            ? (places!.routes.size > 0 ? new Map(places!.routes) : undefined)
            : await this.layoutPersistence.loadEdgeRoutes(workflowFilePath, networkId);
        // An agent-context refresh of the view shown, laid out, whose layout
        // no file holds (the profile keeps no record, or its write failed):
        // the places it shows, as a rebuild keeps them. Without them each
        // such refresh during a run was measured and laid out again.
        if (!loadedLayoutPositions && opts.agentContextOnly === true) {
            const shown = this.shownPlacesOf(workflowFilePath, networkId);
            if (shown) {
                loadedLayoutPositions = shown.positions;
                edgeRoutes = shown.routes.size > 0 ? shown.routes : undefined;
            }
        }
        let layoutIsFallbacks = false;
        if (!loadedLayoutPositions && fallbackLayout) {
            layoutIsFallbacks = true;
            loadedLayoutPositions = await this.layoutPersistence.loadLayout(fallbackLayout.filePath, fallbackLayout.networkId);
            edgeRoutes = await this.layoutPersistence.loadEdgeRoutes(fallbackLayout.filePath, fallbackLayout.networkId);
        }
        // Routes made for this drawing are not saved where it follows its
        // fallback, nor where it is a graph kept from before an edit.
        const unsaved = layoutIsFallbacks || (kept && !current && fromCurrent);
        // Which bundles are open is this view's once it has opened or closed
        // one, and until then the fallback's, as the positions are.
        let portBuses = await this.layoutPersistence.loadPortBuses(workflowFilePath, networkId);
        if (!portBuses && fallbackLayout) {
            portBuses = await this.layoutPersistence.loadPortBuses(fallbackLayout.filePath, fallbackLayout.networkId);
        }
        const hasPersistedEdgeRoutes = edgeRoutes !== undefined;
        // The states the reader placed that nothing is written of yet: the
        // editor holds them with the view's layout (unwritten-states.ts).
        const heldStates = allowsStateEdits(doc)
            ? await this.layoutPersistence.loadUnwrittenStates(workflowFilePath, networkId)
            : new Map<string, { x: number; y: number }>();
        perf?.mark('layoutIO');

        // The families are the product's; without them every external node
        // renders in the default family.
        const graphTransform = new GraphGModelSource(this.storageOptions);
        // The nodes that show a picture, and the sizes of the files the graph
        // names for one, read before the transform sizes their rooms.
        const pictures = await this.pictureOptionsOf(doc, workflowFilePath);
        // The rooms this drawing grows: a load before found their pictures.
        const growing = this.roomsGrowing.get(workflowFilePath) ?? new Map<string, { width: number; height: number }>();
        this.roomsGrowing.delete(workflowFilePath);
        const diagramModel = graphTransform.transform(withUnwrittenStates(doc, heldStates), {
            portBuses: portBusStateOf(portBuses),
            ...(pictures ? { pictures } : {})
        });
        perf?.mark('transform');
        // The port orders the file keeps for its definitions (a Free Ports
        // layout, an untangle applied), drawn once the model is built (below):
        // the routes saved with them end on those rows. A view drawn from its
        // fallback's layout takes the fallback's; a rebuild keeps the order
        // drawn now, as it keeps the positions: what is drawn is newer than
        // the file until its save lands (a move's is debounced).
        let portOrders = await this.layoutPersistence.loadPortOrders(
            layoutIsFallbacks && fallbackLayout ? fallbackLayout.filePath : workflowFilePath);
        if (fromCurrent && this.modelState?.root) {
            portOrders = withPortOrderChanges(portOrders, keptPortOrderChanges(this.modelState.root));
        }
        if (loadedLayoutPositions) {
            placeHeldStates((diagramModel as any).graph, heldStates, loadedLayoutPositions);
        }
        // A bundle of the unit's ports drawn as one, and its members opened,
        // are placed from the layout around them rather than re-laying out
        // the whole diagram for want of a saved place. So is a group whose
        // producer edits it, which an edit in the diagram makes.
        let groupPlaces: GroupPlaces | undefined;
        if (loadedLayoutPositions) {
            loadedLayoutPositions = withBoundaryBusPositions((diagramModel as any).graph, loadedLayoutPositions);
            loadedLayoutPositions = withOpenNodePositions((diagramModel as any).graph, loadedLayoutPositions, !fromCurrent);
            const graph = (diagramModel as any).graph;
            // A producer that says which version it drew says what it has
            // read: after an edit was written, that edit's text or a later one.
            const later = (written: number | undefined): boolean =>
                written !== undefined && written <= writes && drawnRevisionsOf(graph) !== undefined;
            if (before.putBack && !hasGroups(graph, before.putBack.groups) && later(before.putBack.written)) {
                // The text that came with that layout is not the one drawn.
                layoutDrawn(this.modelState, before.putBack);
                before = { ...before, putBack: undefined };
            }
            // With the groups it had before the edit, under the ids they had,
            // it was put back by hand: the new ids are of no text any more,
            // nor is the group the edit made.
            const takenBack = later(before.noted?.edit) && hasGroups(graph, before.drawn, true);
            groupPlaces = before.putBack && hasGroups(graph, before.putBack.groups)
                ? { ...withGroupPlaces(graph, loadedLayoutPositions, { ...before, later, shown: undefined, drawn: before.putBack.groups, asPutBack: true }), asPutBack: true }
                : withGroupPlaces(graph, loadedLayoutPositions, { ...before, later, ...(takenBack ? { made: undefined } : { ids: before.noted?.ids }) });
            loadedLayoutPositions = groupPlaces.positions;
            if (edgeRoutes && groupPlaces.renamed.size > 0) {
                edgeRoutes = withGroupsRenamed(edgeRoutes, groupPlaces.renamed);
            }
        }
        (diagramModel as any).workflowName = workflowName;
        (diagramModel as any).documentUri = sourceUri;

        if (loadedLayoutPositions) {
            // Every handler saves a node's ABSOLUTE position, and a model
            // position is relative to the node's parent. At the root the two
            // are the same, which is why writing the saved value straight back
            // went unnoticed; inside a container (a group, a branch) it added
            // the container's offset a second time and the member landed
            // outside it. So the walk carries each parent's absolute origin
            // and subtracts it.
            const applyLayoutPositions = (element: any, parentOrigin: { x: number; y: number }): void => {
                if (!element) {
                    return;
                }
                let origin = {
                    x: parentOrigin.x + (element.position?.x ?? 0),
                    y: parentOrigin.y + (element.position?.y ?? 0)
                };
                const type = element.type as string | undefined;
                if (typeof type === 'string' && type.startsWith('node:')) {
                    const args = element.args as Record<string, unknown> | undefined;
                    const key = (args?.[WorkflowDiagramMetadata.AST_PATH] ??
                        args?.[WorkflowDiagramMetadata.ENTITY_NAME] ??
                        args?.[WorkflowDiagramMetadata.PORT_NAME]) as unknown;
                    if (typeof key === 'string' && loadedLayoutPositions.has(key)) {
                        const pos = loadedLayoutPositions.get(key);
                        if (pos) {
                            element.position = relativeToParent(pos, parentOrigin);
                            origin = { x: pos.x, y: pos.y };
                        }
                    }
                }
                const children = element.children as any[] | undefined;
                if (Array.isArray(children)) {
                    for (const child of children) {
                        applyLayoutPositions(child, origin);
                    }
                }
            };
            applyLayoutPositions((diagramModel as any).graph, { x: 0, y: 0 });
        }

        // Count workflow nodes with no persisted position to enable partial layout for new nodes.
        let unpositionedNodeCount = 0;
        let totalNodeCount = 0;
        if (loadedLayoutPositions !== undefined) {
            const countMissing = (element: any): void => {
                if (!element) { return; }
                const type = element.type as string | undefined;
                if (typeof type === 'string' && type.startsWith('node:')) {
                    totalNodeCount++;
                    const args = element.args as Record<string, unknown> | undefined;
                    const key = (args?.[WorkflowDiagramMetadata.AST_PATH] ??
                        args?.[WorkflowDiagramMetadata.ENTITY_NAME] ??
                        args?.[WorkflowDiagramMetadata.PORT_NAME]) as unknown;
                    if (typeof key === 'string' && !loadedLayoutPositions.has(key)) {
                        unpositionedNodeCount++;
                    }
                }
                const children = element.children as any[] | undefined;
                if (Array.isArray(children)) {
                    for (const child of children) { countMissing(child); }
                }
            };
            countMissing((diagramModel as any).graph);
        }

        // A graph that grows, or whose groups are edited (and one all of whose
        // groups have just been taken out), keeps the places it has and gets
        // places for the rest; any other is laid out afresh for want of one.
        const edited = editsGroups((diagramModel as any).graph) || before.drawn.length > 0;
        const grows = graphGrows(doc as any) || edited;
        // A record saved for the frames of an `if` or a loop as an earlier
        // version drew them is laid out again whole, as one that misses a
        // node is: put back, it lays the frames over their neighbours.
        const framesRedrawn = loadedLayoutPositions !== undefined && !fromCurrent
            && savedForOtherFrames((diagramModel as any).graph, doc as any, loadedLayoutPositions);
        const hasPersistedLayout = savedLayoutIsUsable(
            loadedLayoutPositions !== undefined,
            unpositionedNodeCount,
            countCoincidentNodes(edited && loadedLayoutPositions
                ? placesDrawn((diagramModel as any).graph, loadedLayoutPositions) : loadedLayoutPositions?.values() ?? []),
            grows ? totalNodeCount - unpositionedNodeCount : undefined
        ) && !framesRedrawn;
        const hasPersistedEdgeRoutesEffective = hasPersistedLayout && hasPersistedEdgeRoutes;

        // Where every handler that saves this view's layout saves it.
        (diagramModel as any).layoutTarget = { filePath: workflowFilePath, networkId };

        // The layout state, the model and the root go into the session in one
        // step, at the end of the load (`updateRoot` below): this load waits
        // on files on its way there, and a submit of the model shown that
        // runs meanwhile (its sizes measured, its first layout) would read
        // this load's state with the root before it, and mark this model
        // laid out with the layout given to that one.
        const layoutMeta: Record<string, unknown> = {
            workflowFilePath,
            networkId,
            hasPersistedLayout,
            hasPersistedEdgeRoutes: hasPersistedEdgeRoutesEffective,
            didInitialLayout: false,
            hasClientBounds: false,
            allowInitialLayoutPersistence: true,
            unpositionedNodeCount,
            // Recorded next to the count it is judged against, so the decision
            // above can be read back from the state rather than recomputed from
            // the model when this goes wrong again.
            totalNodeCount,
            // The nodes without a place are put beside their neighbours, not under the diagram.
            incremental: grows,
            // Among the places given here, whichever layout they came from.
            appliedPositions: loadedLayoutPositions,
            layoutIsFallback: layoutIsFallbacks,
        };

        // Advance the agent auto-layout reload generation: a marked agent structural edit becomes
        // consumable only on a submit that follows THIS reload (the one carrying the new node/edge),
        // never on the premature post-operation submit that runs on the pre-reload model.
        // A rebuild is not a reload: the source it would confirm has not been read.
        if (!current) {
            this.agentEditSignal?.noteSourceReloaded();
        }

        const gmodelRoot = convertToGModelRoot(diagramModel as any);
        perf?.mark('convert');
        // A port's row is its node's, whatever the node's place.
        applyKeptPortOrders(gmodelRoot, portOrders);
        // The product's default layout, as graph options: the first layout on
        // open and Layout Diagram both run with the graph's options.
        const defaultLayout = this.storageOptions?.defaultLayout;
        if (defaultLayout) {
            (gmodelRoot as any).layoutOptions = {
                ...tunedLayoutOptions(defaultLayout),
                ...((gmodelRoot as any).layoutOptions ?? {})
            };
        }
        const navigationTrail = this.parseNavigationTrailArg(opts[NAV_TRAIL_ARG]);
        const sourcePathHints = this.collectSourcePathHints(workflowFilePath, opts);
        const workflowNameHints = this.collectWorkflowNameHints(workflowName || 'workflow', opts);
        // A view inside an instance answered by a past run is drawn from that
        // run, not from the latest or chosen run of its parent (recorded-run.ts).
        const recordedRun = recordedRunOfTrail(navigationTrail, uri => this.fsPathOfCrumb(uri));
        const askedRunId = typeof opts[RUN_ID_ARG] === 'string' && String(opts[RUN_ID_ARG]).trim() !== ''
            ? String(opts[RUN_ID_ARG]).trim()
            : undefined;
        const requestedRunId = await this.runChosenFor(
            askedRunId, recordedRun, workflowFilePath, workflowName || 'workflow', workflowNameHints, sourcePathHints);
        (gmodelRoot as any).args = (gmodelRoot as any).args || {};
        (gmodelRoot as any).args['wf:workflowName'] = workflowName || undefined;
        (gmodelRoot as any).args['wf:selectedWorkflow'] = workflowName || undefined;
        (gmodelRoot as any).args[RUNTIME_PROFILE_ARG] = this.storageOptions?.operationPrefix ?? '';
        (gmodelRoot as any).args['cal:networkName'] = workflowName || undefined;
        const shownView = parseViewArg(shown[VIEW_ARG]);
        if (shownView) {
            (gmodelRoot as any).args[VIEW_ARG] = shownView;
        }
        const unitViews = parseViewsMeta(doc?.graph?.meta?.['views']);
        if (unitViews) {
            (gmodelRoot as any).args[WorkflowDiagramMetadata.VIEWS] = unitViews;
        }
        // What the producer offers on the canvas, for its context menu.
        const canvasActions = parseNodeActions(doc?.graph?.meta?.['actions']);
        if (canvasActions.length > 0) {
            (gmodelRoot as any).args[WorkflowDiagramMetadata.ACTIONS] = canvasActions;
        }
        (gmodelRoot as any).args['sourceUri'] = sourceUri;
        (gmodelRoot as any).args['wf:workflowFile'] = workflowFilePath;
        // What the view was asked for by, for an edit made in it to name the same.
        (gmodelRoot as any).args[WorkflowDiagramMetadata.VIEW_REQUEST] = viewRequestOf(shown);
        if (workflowName) {
            const workflowDefinitionRange = await this.getWorkflowDefinitionRange(workflowFilePath, workflowName);
            if (workflowDefinitionRange) {
                (gmodelRoot as any).args['wf:workflowSourceUri'] = workflowFilePath;
                (gmodelRoot as any).args['wf:workflowSourceRange'] = workflowDefinitionRange;
            }
        }
        perf?.mark('wfRange');
        const availableWorkflows = [...localWorkflowNames];
        if (workflowName && !availableWorkflows.includes(workflowName)) {
            availableWorkflows.push(workflowName);
        }
        if (availableWorkflows.length > 0) {
            (gmodelRoot as any).args['wf:availableWorkflows'] = availableWorkflows;
        }
        const entryWorkflowNames = workflowRelationshipInfo.entryWorkflowNames.length > 0
            ? workflowRelationshipInfo.entryWorkflowNames
            : localWorkflowNames;
        if (entryWorkflowNames.length > 0) {
            (gmodelRoot as any).args['wf:rootWorkflows'] = entryWorkflowNames;
        }
        // Caller-reference discovery ("Used By" breadcrumb parents) walks every source file under
        // the scan roots — cheap once cached, but on a COLD cache in a large tree it dominated the
        // first render (~2s). So: on a warm cache, include the references synchronously (behavior is
        // byte-identical to the old always-synchronous path). On a cold cache, defer discovery off
        // this critical path and deliver the result through one background refresh (see
        // scheduleDeferredCallerDiscovery). The consumer (diagram-client navigation-ui "Used By"
        // FAB) simply hides itself when the arg is absent and reveals on the refresh, so delayed
        // arrival degrades gracefully — no node/edge geometry depends on it.
        const callersStartedAt = perfNow();
        // `deferCallerDiscovery` is resolved here (warm vs cold) but the background discovery is
        // *scheduled after* `updateRoot` below, so its completion-time `isModelStillCurrent` check
        // observes the freshly submitted root (the intervening overlay `await`s otherwise let the
        // background continuation run before the model is current).
        let deferCallerDiscovery = false;
        if (workflowName) {
            const callerCacheKey = `${path.resolve(workflowFilePath)}::${workflowName}`;
            const warmCallerReferences = this.peekCallerReferences(callerCacheKey);
            if (warmCallerReferences !== undefined) {
                if (warmCallerReferences.length > 0) {
                    (gmodelRoot as any).args['wf:parentWorkflows'] = warmCallerReferences;
                }
                perf?.setCallers(perfNow() - callersStartedAt);
            } else {
                deferCallerDiscovery = true;
                perf?.setCallers('deferred');
            }
        } else {
            perf?.setCallers(perfNow() - callersStartedAt);
        }
        perf?.mark('callerRefs');
        if (navigationTrail.length > 0) {
            (gmodelRoot as any).args[NAV_TRAIL_ARG] = JSON.stringify(navigationTrail);
        }

        // A reopened layout skips the layout run, and a group's size and the
        // ports on its frame come from that run alone: recover them from the
        // saved positions and routes before the routes are snapped to ports.
        let framed = false;
        const cleared: GNode[] = [];
        // The parts of a group that went down, under one that is higher than
        // it was when the record was written (an edit put a node in it), and
        // what went aside for a frame that is larger than it was drawn.
        const lowered: GNode[] = [];
        // The rooms the record kept for its picture nodes, as it was written:
        // read for a drawing that has picture nodes only. A drawing without
        // (none in the view, or the pictures off) neither reads nor writes
        // them, and a record keeps the rooms it had.
        const drawnRooms = this.pictureRoomsOf(gmodelRoot);
        const recordedRooms = drawnRooms.size === 0 ? undefined : await this.layoutPersistence.loadPictureRooms?.(
            layoutIsFallbacks && fallbackLayout ? fallbackLayout.filePath : workflowFilePath,
            layoutIsFallbacks && fallbackLayout ? fallbackLayout.networkId : networkId
        );
        if (hasPersistedLayout) {
            if (edited && edgeRoutes) {
                edgeRoutes = routesOfPlaced(gmodelRoot, edgeRoutes);
            }
            restoreGroupGeometry(gmodelRoot as any, edgeRoutes, undefined, lowered);
            // And what a frame came over that is larger than it was drawn.
            for (const aside of makeRoomForFrames(gmodelRoot, groupPlaces?.sizes ?? new Map(), edgeRoutes)) {
                if (!lowered.includes(aside)) {
                    lowered.push(aside);
                }
            }
            // A node whose room grew where it stands, over its neighbours, is
            // a node that opened: the view is laid out again as for a new
            // node and saved (the submission's first layout), or, making
            // room, what it covers goes beside it and the record is written
            // with it. A view showing its fallback's layout makes room unsaved.
            // So is a picture node whose room is larger than the room the
            // record kept for it, or that the record keeps no room for (a
            // record written before rooms were kept, by an earlier version or
            // with the pictures off): its room grew since the record was
            // written, and what it was is its size now less what the room
            // grew by. A picture node whose room is the record's did not
            // grow: what lies over it was put there, and stays.
            const roomGrown = new Map(growing);
            for (const [id, before] of this.roomsGrownSince(drawnRooms, recordedRooms)) {
                if (!roomGrown.has(id)) {
                    roomGrown.set(id, before);
                }
            }
            const grownOver = this.grownOver(gmodelRoot, roomGrown);
            if (grownOver.length > 0) {
                if (this.storageOptions?.toggleLayout !== 'make-room' && !layoutIsFallbacks) {
                    layoutMeta['hasPersistedLayout'] = false;
                    layoutMeta['hasPersistedEdgeRoutes'] = false;
                } else {
                    const sizes = frameSizes(gmodelRoot);
                    grownOver.forEach(node => clearAround(node, roomGrown.get(String(node.id))!, { moved: cleared }));
                    // The groups round what moved hold it where it is now, as
                    // the next drawing has them, and what one of them comes
                    // over goes aside in turn.
                    const round = new Set<GModelElement>();
                    for (const node of cleared) {
                        for (let at = node.parent as GModelElement | undefined; at; at = (at as { parent?: GModelElement }).parent) {
                            round.add(at);
                        }
                    }
                    restoreGroupGeometry(gmodelRoot as any, edgeRoutes, round, lowered);
                    lowered.push(...makeRoomForFrames(gmodelRoot, sizes, edgeRoutes).filter(aside => !lowered.includes(aside)));
                }
            }
            // And the frames of an `if` or a loop, from their members' places,
            // as the layout that saved them left them; a member dragged
            // inside its arm keeps the place it was dragged to. A node the
            // record puts over a frame (a drop an earlier version took, a
            // frame an edit grew) goes beside it, and the record is written
            // with its new place once the client has measured.
            framed = settleStructureFrames(gmodelRoot as any, false, { moved: cleared });
            if (cleared.length + lowered.length > 0) {
                layoutMeta['placesMoved'] = true;
                layoutMeta['movedNodeIds'] = [...cleared, ...lowered].map(node => String(node.id));
                layoutMeta['unroutedEdgesUnsaved'] = unsaved;
            }
        }
        // The rooms this drawing has, which the record keeps with the places
        // it writes next for this view: the places made for them, by a layout
        // or by the room made above, or put by the person after. Nothing is
        // written at the load.
        if (drawnRooms.size > 0) {
            this.layoutPersistence.noteDrawnRooms?.(workflowFilePath, networkId, new Map([...drawnRooms].map(([key, { room }]) => [key, room] as const)));
        }
        if (hasPersistedLayout && edgeRoutes && edgeRoutes.size > 0) {
            const squared = new Set<string>();
            const unrouted = applyPersistedEdgeRoutes(gmodelRoot, edgeRoutes, squared);
            // The edges of a node moved out of a frame's way are routed again,
            // as a move routes them, not put back onto their ports.
            unrouted.push(...unrouteEdgesOf(gmodelRoot, cleared).filter(id => !unrouted.includes(id)));
            // So are those into and out of a part that went down (those in it
            // went with it), those drawn out of the block they run in, and
            // those drawn through a frame they have no end in.
            for (const edge of new Set([
                ...edgesAcross(gmodelRoot, lowered), ...edgesOutOfTheirBlock(gmodelRoot), ...edgesThroughFrames(gmodelRoot)
            ])) {
                edge.routingPoints = [];
                if (!unrouted.includes(edge.id)) {
                    unrouted.push(edge.id);
                }
            }
            // In a frame, members stand nearer than two stubs: a route put
            // onto a port that moved goes straight across, not by a stair.
            // A route whose ports did not move is drawn as it was saved,
            // a stair a person drew in it included.
            if (framed && squared.size > 0) {
                unstairFrameRoutes(gmodelRoot as any, squared);
            }
            // An edge the saved routes do not cover would be drawn straight,
            // port to port, slanted wherever its ports are not level, until
            // one of its ends is moved: a connection added by an edit of the
            // source, the wires of the nodes a graph gained, a bus edge on a
            // layout saved before buses or drawn by a toggle. Each is routed
            // once the client has measured, as the layout routes an edge;
            // see the submission handler.
            const unroutedEdgeIds = unrouted;
            if (unroutedEdgeIds.length > 0) {
                layoutMeta['unroutedEdgeIds'] = unroutedEdgeIds;
                // A view showing its fallback's layout routes them without
                // saving: saving would give it a layout of its own, and it
                // would stop following the fallback's.
                layoutMeta['unroutedEdgesUnsaved'] = unsaved;
            }
        }

        const appliedOverlay = await this.applyViewerOverlayToEdges(
            gmodelRoot,
            workflowFilePath,
            workflowName || 'workflow',
            navigationTrail,
            workflowNameHints,
            opts.queueTraceStep as number | undefined,
            opts.queueTraceVisible as boolean | undefined,
            sourcePathHints,
            requestedRunId,
            recordedRun,
            typeof opts.queueTraceStepRun === 'string' ? opts.queueTraceStepRun : undefined
        );
        perf?.mark('ov:viewer');
        // What each picture node shows now: the file it names, or the token the
        // run left on an edge into it, as the overlay just put it there.
        // A token is read from the folder the run ran in (`NodePictureBase`).
        let picturesGrew = false;
        if (pictures || this.toldPictures) {
            const runBase = pictures ? await this.pictureBaseOf(workflowFilePath, appliedOverlay?.outDir) : undefined;
            const shown = pictures ? await applyNodePictures(gmodelRoot as any, runBase) : [];
            this.tellPictures(shown);
            // A node that takes its room once a picture reaches it: drawn
            // again with it, once, when one has (after this model is in).
            if (pictures?.candidates && pictures.candidates.size > 0) {
                const grown = this.grownRoomsOf(workflowFilePath);
                for (const key of await picturesArrived(gmodelRoot as any, pictures.candidates, runBase)) {
                    if (!grown.has(key)) {
                        grown.add(key);
                        picturesGrew = true;
                        const sizes = this.roomsGrowing.get(workflowFilePath) ?? new Map<string, { width: number; height: number }>();
                        for (const [id, candidate] of pictures.candidates) {
                            const size = candidate.key === key ? this.nodeOf(gmodelRoot, id)?.size : undefined;
                            if (size) {
                                sizes.set(id, { width: size.width, height: size.height });
                            }
                        }
                        this.roomsGrowing.set(workflowFilePath, sizes);
                    }
                }
            }
        }
        await this.attachNodeList(gmodelRoot, doc, appliedOverlay, workflowFilePath, navigationTrail, recordedRun, askedRunId);
        perf?.mark('ov:nodeList');
        await this.applyAgentContextToNodes(
            gmodelRoot,
            workflowFilePath,
            workflowName || 'workflow',
            workflowNameHints,
            sourcePathHints,
            requestedRunId,
            recordedRun
        );
        perf?.mark('ov:agentCtx');
        await this.attachWorkflowRunHistory(
            gmodelRoot,
            workflowFilePath,
            workflowName || 'workflow',
            workflowNameHints,
            sourcePathHints,
            requestedRunId,
            recordedRun
        );
        perf?.mark('ov:history');
        if (groupPlaces && !fromCurrent && !kept) {
            if (!layoutIsFallbacks) {
                await recordGroupPlaces(this.modelState, this.layoutPersistence, workflowFilePath, networkId, groupPlaces, before);
            }
            // The layout of the drawing on its own has the same groups.
            if (fallbackLayout && before.noted?.written) {
                await renameGroupsIn(this.layoutPersistence, fallbackLayout, before.noted.ids);
                groupIdsDrawn(this.modelState, before.noted);
            }
        }
        // In one step with no wait between them (see `layoutMeta` above).
        const again = kept || current !== undefined;
        if (again) {
            drawnAgain(this.modelState, diagramModel);
        }
        this.modelState.set(WORKFLOW_LAYOUT_PERSISTENCE_KEY, layoutMeta);
        this.modelState.set(WORKFLOW_NETWORK_MODEL_KEY, diagramModel as any);
        this.modelState.updateRoot(gmodelRoot);
        if (!again) {
            endAwaitedPlaces(this.modelState, { filePath: workflowFilePath, networkId }, groupPlaces);
        }
        perf?.mark('submit');
        // Now that the model is submitted and `modelState.root` is current, kick off the deferred
        // caller-reference walk (cold-cache case). Its completion delivers the "Used By" breadcrumb
        // via a single background refresh whose warm-cache reload includes it (see the method doc).
        if (deferCallerDiscovery && workflowName) {
            this.scheduleDeferredCallerDiscovery(sourceUri, workflowFilePath, workflowName, workflowRelationshipInfo, opts);
        }
        if (picturesGrew) {
            this.dispatchPictureRoomRefresh(sourceUri, opts);
        }
        const nodeCount = Array.isArray(doc?.graph?.nodes) ? doc.graph.nodes.length : 0;
        const edgeCount = Array.isArray(doc?.graph?.edges) ? doc.graph.edges.length : 0;
        perf?.done({ nodes: nodeCount, edges: edgeCount });
        // Always-on breadcrumb: one line per model build. The `#N` build counter reveals whether a
        // single open triggers more than one build (a redundant rebuild would print `#2` right after
        // `#1` for the same file). Layout/reroute cost lands on the separate `layout` line.
        perf?.emitOpenBreadcrumb(nextBuildCount(workflowFilePath), { nodes: nodeCount, edges: edgeCount });
    }

    /**
     * What the transform is told of pictures, or nothing when no node of the
     * graph can show one: the profile lists no family for it and no node's
     * producer asks for one, or the reader turned pictures off for the file
     * (`NODE_PICTURES_VIEW_OPTION`). Nothing, the model is as it was before
     * pictures.
     */
    private async pictureOptionsOf(doc: any, workflowFilePath: string): Promise<PictureOptions | undefined> {
        const specs = (this.storageOptions?.nodePictures ?? []).filter(spec => !!spec && typeof spec.family === 'string');
        const nodes = Array.isArray(doc?.graph?.nodes) ? doc.graph.nodes : [];
        const asked = nodes.some((node: any) => node?.meta?.['picture'] && typeof node.meta['picture'] === 'object');
        if (specs.length === 0 && !asked) {
            return undefined;
        }
        if (!picturesShown(doc?.viewOptions)) {
            return undefined;
        }
        const options: PictureOptions = {
            specs,
            // The families the client draws, as the node list reads them:
            // a product may keep them in its client behaviour alone.
            families: this.storageOptions?.clientNodeFamilies ?? this.storageOptions?.nodeFamilies ?? [],
            base: await this.pictureBaseOf(workflowFilePath),
            grown: this.grownRoomsOf(workflowFilePath),
            candidates: new Map()
        };
        try {
            const files = picturePathsOf(nodes, options);
            const facts = await pictureFactsOfAll(files, options.base);
            const sizes = new Map<string, { width: number; height: number }>();
            for (const [file, found] of facts) {
                if (found.width && found.height) {
                    sizes.set(file, { width: found.width, height: found.height });
                }
            }
            // A file a node names that is not a picture with a size at a
            // drawing (missing: a run writes it) keeps the square room it
            // had then, for as long as this session lasts: the run that
            // writes it moves nothing. A new editor sizes it by the file.
            for (const file of files) {
                if (!sizes.has(file)) {
                    this.squareRooms.add(file);
                } else if (this.squareRooms.has(file)) {
                    sizes.delete(file);
                }
            }
            return { ...options, sizes, facts };
        } catch {
            return options;
        }
    }

    /**
     * The folder a relative picture path of `file`'s diagram is read from:
     * the product's (`nodePictureBase`), for a path the graph names, or for a
     * token of the run that wrote `runFolder`; else, or when it gives none, a
     * relative one or one on another machine, the folder of `file`.
     */
    private async pictureBaseOf(file: string, runFolder?: string): Promise<string> {
        const home = path.dirname(file);
        const named = this.storageOptions?.nodePictureBase;
        if (typeof named !== 'function') {
            return home;
        }
        try {
            const base = await named(runFolder ? { file, runFolder } : { file });
            if (typeof base === 'string' && path.isAbsolute(base) && !isAnotherMachinesPath(base, home)) {
                return base;
            }
        } catch (error) {
            console.warn('[dialogram] the folder of relative picture paths could not be found:', error);
        }
        return home;
    }

    /** The nodes of `root` named in `ids` that lie over a node beside them. */
    private grownOver(root: GModelElement, ids: ReadonlyMap<string, unknown>): GNode[] {
        return [...ids.keys()].map(id => this.nodeOf(root, id)).filter((node): node is GNode => !!node && coversASibling(node));
    }

    /** The rooms of the picture nodes of `root`, at any depth, by node layout key. */
    private pictureRoomsOf(root: GModelElement): Map<string, { node: GNode; room: PictureRoomSize }> {
        const rooms = new Map<string, { node: GNode; room: PictureRoomSize }>();
        const visit = (element: GModelElement): void => {
            const room = (element.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.PICTURE_ROOM] as Partial<PictureRoomSize> | undefined;
            const key = element instanceof GNode ? nodeLayoutKeyOf(element) : undefined;
            if (key !== undefined && room && typeof room.width === 'number' && typeof room.height === 'number') {
                rooms.set(key, { node: element as GNode, room: { width: room.width, height: room.height } });
            }
            (element.children ?? []).forEach(visit);
        };
        visit(root);
        return rooms;
    }

    /**
     * The picture nodes `drawn` whose room grew since `recorded` was
     * written, by id, each with the size it had then: its size now less
     * what its room grew by, or its size now where `recorded` keeps no room
     * for it (what it was then is not known).
     */
    private roomsGrownSince(
        drawn: ReadonlyMap<string, { node: GNode; room: PictureRoomSize }>,
        recorded: ReadonlyMap<string, PictureRoomSize> | undefined
    ): Map<string, { width: number; height: number }> {
        const grown = new Map<string, { width: number; height: number }>();
        for (const [key, { node, room }] of drawn) {
            const was = recorded?.get(key);
            if (was && room.width <= was.width && room.height <= was.height) {
                continue;
            }
            const size = node.size ?? { width: 0, height: 0 };
            grown.set(String(node.id), was
                ? { width: size.width - Math.max(0, room.width - was.width), height: size.height - Math.max(0, room.height - was.height) }
                : { width: size.width, height: size.height });
        }
        return grown;
    }

    /** The node of `root` whose id is `id`. */
    private nodeOf(root: GModelElement, id: string): GNode | undefined {
        if (root instanceof GNode && String(root.id) === id) {
            return root;
        }
        for (const child of root.children ?? []) {
            const found = this.nodeOf(child, id);
            if (found) {
                return found;
            }
        }
        return undefined;
    }

    /** The graph's node ids of `file` whose inputs a picture has reached in this session. */
    private grownRoomsOf(file: string): Set<string> {
        let grown = this.grownRooms.get(file);
        if (!grown) {
            grown = new Set();
            this.grownRooms.set(file, grown);
        }
        return grown;
    }

    /**
     * Draw the diagram once more, as the load that found a picture reaching
     * a node that had no room asked it (its step, its run): that node now
     * takes its room. Quiet, as the refreshes of a run are.
     */
    private dispatchPictureRoomRefresh(sourceUri: string, opts: Record<string, unknown>): void {
        const dispatcher = this.actionDispatcher;
        if (!dispatcher) {
            return;
        }
        const refreshAction = RequestModelAction.create({
            requestId: `refresh-live-overlay-pictures-${Math.round(perfNow())}`,
            options: { ...opts, sourceUri }
        });
        void Promise.resolve(dispatcher.dispatch(refreshAction)).catch(err => {
            console.warn('[WorkflowSourceModelStorage] Failed to dispatch the refresh of a picture room', err);
        });
    }

    /** Tell the host which picture files this client's model shows now: those it may hand the webview. */
    private tellPictures(paths: string[]): void {
        if (!this.pictureSink || !this.clientId) {
            return;
        }
        try {
            this.pictureSink(this.clientId, paths);
            this.toldPictures = paths.length > 0;
        } catch (error) {
            console.warn('[dialogram] could not publish the pictures shown:', error);
        }
    }

    /**
     * What a file's units are to each other. A large file is read for it once
     * while it stays as it was (file-memo.ts), whichever editor asks: the
     * answer is the product's analysis of the text, so it is kept by product.
     */
    private async getWorkflowRelationshipInfo(filePath: string): Promise<WorkflowRelationshipInfo> {
        const none = (): WorkflowRelationshipInfo => ({ workflowNames: [], entryWorkflowNames: [], callersByWorkflow: {} });
        // This session's own analysis, asked at this ask: the memo keeps answers, and nothing of who asked.
        const analysis = this.ensureModelSource()?.analysis;
        if (!analysis) {
            return none();
        }
        try {
            return await memoFor(RELATIONSHIP_MEMOS, this.storageOptions?.operationPrefix).get(filePath, async () => {
                // A read that fails throws, and is not kept: the file is read again at the next ask.
                const sourceText = await fs.readFile(filePath, 'utf-8');
                // What the analysis makes of the text is the text's answer, whatever it is.
                try {
                    return analysis.analyzeWorkflowRelationships(sourceText) ?? none();
                } catch {
                    return none();
                }
            });
        } catch {
            return none();
        }
    }

    /** Where a unit is written in its file, as a range; kept the same way. `undefined` when it cannot be said. */
    private async getWorkflowDefinitionRange(filePath: string, workflowName: string): Promise<unknown> {
        const analysis = this.ensureModelSource()?.analysis;
        if (!analysis) {
            return undefined;
        }
        try {
            return await memoFor(DEFINITION_RANGE_MEMOS, this.storageOptions?.operationPrefix).get(filePath, async () => {
                const sourceText = await fs.readFile(filePath, 'utf-8');
                try {
                    return analysis.resolveWorkflowDefinitionRange(sourceText, workflowName);
                } catch {
                    return undefined;
                }
            }, workflowName);
        } catch {
            // Keep the graph-provided metadata when the source file cannot be read.
            return undefined;
        }
    }

    private async getWorkflowCallerReferences(
        filePath: string,
        workflowName: string,
        relationshipInfo: WorkflowRelationshipInfo
    ): Promise<WorkflowCallerReference[]> {
        const normalizedFilePath = path.resolve(filePath);
        const cacheKey = `${normalizedFilePath}::${workflowName}`;
        const cached = this.callerReferencesCache.get(cacheKey);
        if (cached && (perfNow() - cached.at) < WorkflowSourceModelStorage.CALLER_REFERENCES_TTL_MS) {
            return cached.value;
        }
        // Overlapping cold-cache builds (open + immediate refresh) share one walk rather than each
        // launching a full parallel traversal — see callerReferencesInFlight.
        const inFlight = this.callerReferencesInFlight.get(cacheKey);
        if (inFlight) {
            return inFlight;
        }
        const walk = this.computeWorkflowCallerReferences(normalizedFilePath, cacheKey, workflowName, relationshipInfo);
        this.callerReferencesInFlight.set(cacheKey, walk);
        try {
            return await walk;
        } finally {
            this.callerReferencesInFlight.delete(cacheKey);
        }
    }

    private async computeWorkflowCallerReferences(
        normalizedFilePath: string,
        cacheKey: string,
        workflowName: string,
        relationshipInfo: WorkflowRelationshipInfo
    ): Promise<WorkflowCallerReference[]> {
        const sameFileSourceUri = URI.file(normalizedFilePath).toString();
        const discovered: WorkflowCallerReference[] = [];
        const seen = new Set<string>();

        for (const callerName of relationshipInfo.callersByWorkflow[workflowName] ?? []) {
            const dedupeKey = `${sameFileSourceUri}::${callerName}`;
            if (seen.has(dedupeKey)) {
                continue;
            }
            seen.add(dedupeKey);
            discovered.push({ sourceUri: sameFileSourceUri, workflowName: callerName });
        }

        const scanRoots = await this.getWorkflowCallerScanRoots(normalizedFilePath);
        if (scanRoots.length === 0) {
            this.storeCallerReferences(cacheKey, discovered);
            return discovered;
        }
        const candidateFiles = (await this.ensureModelSource()?.analysis?.collectSourceFilesUnderRoots(scanRoots, normalizedFilePath)) ?? [];
        const crossFileCallers = (await this.ensureModelSource()?.analysis?.discoverCrossFileWorkflowCallers(normalizedFilePath, workflowName, candidateFiles)) ?? [];
        for (const caller of crossFileCallers) {
            const dedupeKey = `${caller.sourceUri}::${caller.workflowName}`;
            if (seen.has(dedupeKey)) {
                continue;
            }
            seen.add(dedupeKey);
            discovered.push(caller);
        }
        this.storeCallerReferences(cacheKey, discovered);
        return discovered;
    }

    /**
     * Non-computing peek at the caller-reference cache. Returns the cached value when it is still
     * within TTL (a "warm" cache), otherwise `undefined` (a "cold" cache — the caller should defer
     * discovery rather than block the first render). Mirrors the cache-hit read inside
     * {@link getWorkflowCallerReferences} so the warm path stays byte-identical.
     */
    private peekCallerReferences(cacheKey: string): WorkflowCallerReference[] | undefined {
        const cached = this.callerReferencesCache.get(cacheKey);
        if (cached && (perfNow() - cached.at) < WorkflowSourceModelStorage.CALLER_REFERENCES_TTL_MS) {
            return cached.value;
        }
        return undefined;
    }

    /**
     * Tracks the in-flight deferred discovery so tests can await it. Not used for correctness in
     * production (the work is fire-and-forget); the loop guard relies on the warm cache, not on this
     * handle.
     */
    private deferredCallerDiscovery?: Promise<void>;

    /**
     * Per-(file, workflow) re-entrancy guard for {@link scheduleDeferredCallerDiscovery}. The caller
     * walk is slow (it scans up to {@link MAX_SOURCE_FILES_PER_SCAN} files), so it is still cold when
     * the fast, agent-context-only redeliveries (a prior caller-refs refresh, an agent-context refresh)
     * re-enter `loadSourceModel`. Each re-entry would otherwise schedule its own discovery and fire a
     * duplicate refresh. Holding the key while a discovery is pending collapses every re-entrant
     * schedule onto the first one, so exactly one redelivery ever fires per open.
     */
    private readonly pendingCallerRedelivery = new Set<string>();

    /**
     * Run caller-reference discovery off the first-load critical path (cold-cache case). On
     * completion — only if it found references AND the diagram still shows this file+workflow —
     * deliver them via a single background model refresh. That refresh re-runs `loadSourceModel`,
     * which now finds a warm cache and includes the references synchronously; the warm-cache branch
     * does NOT re-schedule discovery, so there is no refresh loop. Empty results surface nothing
     * (the cache is warmed empty, so subsequent polling loads stay synchronous and silent).
     */
    private scheduleDeferredCallerDiscovery(
        sourceUri: string,
        workflowFilePath: string,
        workflowName: string,
        relationshipInfo: WorkflowRelationshipInfo,
        opts: Record<string, unknown>
    ): void {
        // Re-entrancy guard: an agent-context-only redelivery re-enters `loadSourceModel` while this
        // walk is still cold and would schedule a second discovery + a duplicate refresh. Collapse
        // all re-entrant schedules onto the first pending one so exactly one redelivery fires.
        const redeliveryKey = `${path.resolve(workflowFilePath)}::${workflowName}`;
        if (this.pendingCallerRedelivery.has(redeliveryKey)) {
            return;
        }
        this.pendingCallerRedelivery.add(redeliveryKey);
        const run = async (): Promise<void> => {
            try {
                const references = await this.getWorkflowCallerReferences(workflowFilePath, workflowName, relationshipInfo);
                if (references.length === 0) {
                    return;
                }
                if (!this.isModelStillCurrent(sourceUri, workflowName, opts)) {
                    return;
                }
                this.dispatchCallerReferenceRefresh(sourceUri, opts);
            } catch (err) {
                console.warn('[WorkflowSourceModelStorage] Deferred caller-reference discovery failed', err);
            } finally {
                this.pendingCallerRedelivery.delete(redeliveryKey);
            }
        };
        this.deferredCallerDiscovery = run();
        void this.deferredCallerDiscovery;
    }

    /**
     * True when the currently submitted model still corresponds to `sourceUri`+`workflowName` and to
     * the trail of `opts`, so a deferred caller-reference refresh would land on the right diagram (the
     * user has not navigated to a different workflow/file in the meantime, nor to another place of the
     * same workflow: the refresh loads the view of `opts`, its trail included).
     */
    private isModelStillCurrent(sourceUri: string, workflowName: string, opts: Record<string, unknown>): boolean {
        try {
            const args = (this.modelState.root as any)?.args as Record<string, unknown> | undefined;
            if (!args) {
                return false;
            }
            const sameSource = args['sourceUri'] === sourceUri;
            const sameWorkflow = args['wf:selectedWorkflow'] === workflowName || args['wf:workflowName'] === workflowName;
            // The root carries the trail as the load wrote it from `opts`, and none for an empty one.
            const trail = this.parseNavigationTrailArg(opts[NAV_TRAIL_ARG]);
            const shownTrail = typeof args[NAV_TRAIL_ARG] === 'string' ? args[NAV_TRAIL_ARG] : undefined;
            const sameTrail = shownTrail === (trail.length > 0 ? JSON.stringify(trail) : undefined);
            return sameSource && sameWorkflow && sameTrail;
        } catch {
            return false;
        }
    }

    /**
     * Dispatch one model refresh so the just-discovered caller references reach the client. Reuses
     * the existing `WorkflowRequestModelActionHandler` polling-refresh path (the `refresh-caller-refs-`
     * request-id prefix is matched there to suppress the loading notification). The re-load hits the
     * now-warm cache and includes the references synchronously. No-op when no dispatcher is bound
     * (headless/unit tests) — the cache is already warmed for the next polling load.
     */
    private dispatchCallerReferenceRefresh(sourceUri: string, opts: Record<string, unknown>): void {
        const dispatcher = this.actionDispatcher;
        if (!dispatcher) {
            return;
        }
        const refreshAction = RequestModelAction.create({
            requestId: `refresh-caller-refs-${Math.round(perfNow())}`,
            // Caller references only populate a root arg (`wf:parentWorkflows`, the "Used By"
            // breadcrumb) — no node/edge/position change — so this redelivery must run the
            // agent-context-only fast path: it re-applies the overlay off the warm plan cache and
            // skips the RequestBounds round-trip. The default full path re-submits the model mid-open,
            // which gives the model a new revision and invalidates the persisted-layout first render's
            // in-flight ComputedBounds — the diagram re-lays out and loses the stored layout (blank
            // spaces) until the user runs auto-layout. Without this flag the handler defaults
            // `agentContextOnly` to false and pays that full reload.
            options: { ...opts, sourceUri, agentContextOnly: true }
        });
        void Promise.resolve(dispatcher.dispatch(refreshAction)).catch(err => {
            console.warn('[WorkflowSourceModelStorage] Failed to dispatch caller-reference refresh', err);
        });
    }

    /** Record a caller-reference result with the current timestamp; bounds the cache size. */
    private storeCallerReferences(cacheKey: string, value: WorkflowCallerReference[]): void {
        this.callerReferencesCache.set(cacheKey, { at: perfNow(), value });
        // Bound memory: this map only ever holds one entry per (file, workflow) the user opens,
        // but evict the oldest if it somehow grows unbounded across a long session.
        while (this.callerReferencesCache.size > 64) {
            const oldest = this.callerReferencesCache.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.callerReferencesCache.delete(oldest);
        }
    }

    private async getWorkflowCallerScanRoots(filePath: string): Promise<string[]> {
        const roots = new Set<string>();
        const packageRoot = await this.ensureModelSource()?.analysis?.findPackageRootForFile(filePath);
        if (packageRoot) {
            roots.add(packageRoot);
        }
        roots.add(path.dirname(filePath));
        try {
            const vscode = await import('vscode');
            const wsFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
            const workspaceRoot = wsFolder?.uri?.fsPath;
            if (workspaceRoot) {
                roots.add(workspaceRoot);
            }
        } catch {
            // Ignore workspace resolution failures in tests or non-extension contexts.
        }
        return [...roots];
    }

    /**
     * Thin wrapper delegating to the shared `parseNavigationTrailArg` (see
     * `graph-load-request-options.ts`). Kept on the storage because existing tests call it
     * directly (see `cross-file-navigation-overlay.test.ts`), and because `finishLoadFromDoc`,
     * `collectSourcePathHints`, and `collectWorkflowNameHints` below still call it as `this.*`.
     */
    private parseNavigationTrailArg(raw: unknown): Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string; recordedRun?: string }> {
        return sharedParseNavigationTrailArg(raw);
    }

    /**
     * The run a view was asked for, when it is one of the view's. The client
     * carries the run it was showing on every navigation: one shown in another
     * view that is none of this view's runs (the past run of an instance, back
     * at its parent) is not chosen here, and the latest of its own is drawn.
     * Inside such an instance the run is the instance's whatever is asked.
     */
    private async runChosenFor(
        askedRunId: string | undefined,
        recordedRun: RecordedRunOfView | undefined,
        workflowFilePath: string,
        workflowName: string,
        workflowNameHints: string[],
        sourcePathHints: string[]
    ): Promise<string | undefined> {
        if (!askedRunId || recordedRun) {
            return askedRunId;
        }
        const runs = await this.discoverWorkflowRunHistory(workflowFilePath, workflowName, workflowNameHints, sourcePathHints);
        return runs.some(run => run.runId === askedRunId) ? askedRunId : undefined;
    }

    /** A crumb's file, by its source URI. */
    private fsPathOfCrumb(sourceUri: string): string {
        try {
            const parsed = URI.parse(sourceUri);
            return path.resolve(parsed.scheme === 'file' ? parsed.fsPath : sourceUri);
        } catch {
            return path.resolve(sourceUri);
        }
    }

    /**
     * Thin wrapper delegating to the shared `deriveTrailFallback` (see
     * `graph-load-request-options.ts`). Kept on the storage because existing tests call it
     * directly (see `cross-file-navigation-overlay.test.ts`).
     */
    private deriveTrailFallback(
        sourceUri: string,
        opts: Record<string, unknown>
    ): { graphSourceUri: string; rootWorkflowName: string; instancePath: string[] } | undefined {
        return sharedDeriveTrailFallback(sourceUri, opts);
    }

    private collectSourcePathHints(workflowFilePath: string, opts: Record<string, unknown>): string[] {
        const hints = new Set<string>();

        const addFilePath = (candidate: string | undefined): void => {
            if (!candidate || candidate.trim() === '') {
                return;
            }
            try {
                const parsed = URI.parse(candidate);
                if (parsed.scheme === 'file' && parsed.fsPath.trim() !== '') {
                    hints.add(parsed.fsPath);
                    return;
                }
            } catch {
                // Fall through to plain path handling.
            }
            hints.add(candidate);
        };

        addFilePath(workflowFilePath);
        addFilePath(typeof opts[GRAPH_SOURCE_URI_ARG] === 'string' ? String(opts[GRAPH_SOURCE_URI_ARG]) : undefined);
        for (const entry of this.parseNavigationTrailArg(opts[NAV_TRAIL_ARG])) {
            addFilePath(entry.sourceUri);
        }

        return [...hints];
    }

    private collectWorkflowNameHints(workflowName: string, opts: Record<string, unknown>): string[] {
        const hints = new Set<string>();

        const addWorkflowName = (candidate: string | undefined): void => {
            if (!candidate || candidate.trim() === '') {
                return;
            }
            hints.add(candidate.trim());
        };

        addWorkflowName(workflowName);
        for (const entry of this.parseNavigationTrailArg(opts[NAV_TRAIL_ARG])) {
            addWorkflowName(entry.workflowName);
        }

        return [...hints];
    }

    /**
     * The rule for the edges of one workflow instance of a run, from that
     * instance's records alone (overlay-scope.ts): what each edge last
     * carried, or its queue at the trace's step when the run's queue trace is
     * given (for an edge into the instance's output boundary with no queue of
     * its own, what its parent's queues out of that port had been given). Whether the run records its instances apart is decided once,
     * over both files. Each instance's rule is made once.
     */
    private edgeTokenRule(
        edges: Record<string, { lastToken?: unknown }>,
        queueTrace: Awaited<ReturnType<WorkflowSourceModelStorage['tryLoadQueueTraceAtStep']>>
    ): (instancePath: readonly string[]) => ReturnType<typeof edgeTokensOf> {
        const analysis = this.ensureModelSource()?.analysis;
        const signatureCandidatesForOverlay = (entry: { fromEntity?: string; outPort?: string; toEntity?: string; inPort?: string }): string[] => {
            return analysis?.buildOverlaySignatureCandidates(entry) ?? [];
        };
        const signatureCandidatesForEdge = (args: Record<string, unknown> | undefined): string[] => {
            if (!args) {
                return [];
            }
            return analysis?.buildOverlaySignatureCandidates({
                fromEntity: args['wf:from'],
                outPort: args['wf:outPort'],
                toEntity: args['wf:to'],
                inPort: args['wf:inPort']
            }) ?? [];
        };
        const astPathCandidatesForEdge = (args: Record<string, unknown> | undefined): string[] => {
            return analysis?.buildOverlayAstPathCandidates(args) ?? [];
        };

        const scoped = saysInstances(Object.values(edges)) || (queueTrace !== undefined && saysInstances(queueTrace.queues));
        const tokensByInstance = new Map<string, ReturnType<typeof edgeTokensOf>>();
        return (instancePath: readonly string[]): ReturnType<typeof edgeTokensOf> => {
            const known = tokensByInstance.get(JSON.stringify(instancePath));
            if (known) {
                return known;
            }
            const overlayEdges = edgesOfInstance(edges, instancePath, scoped);
            const overlayBySignature = new Map<string, unknown>();
            for (const entry of Object.values(overlayEdges)) {
                for (const signature of signatureCandidatesForOverlay(entry as any)) {
                    if (Object.prototype.hasOwnProperty.call(entry, 'lastToken')) {
                        overlayBySignature.set(signature, (entry as any).lastToken);
                    }
                }
            }

            const queueByAstPath = new Map<string, number>();
            const queueBySignature = new Map<string, number>();
            const queueTokenByAstPath = new Map<string, unknown>();
            const queueTokenBySignature = new Map<string, unknown>();
            if (queueTrace) {
                for (const q of recordsOfInstance(queueTrace.queues, instancePath, scoped)) {
                    if (typeof q.astPath === 'string' && q.astPath.trim() !== '') {
                        queueByAstPath.set(q.astPath, q.size);
                        if (Object.prototype.hasOwnProperty.call(q, 'lastToken')) {
                            queueTokenByAstPath.set(q.astPath, (q as any).lastToken);
                        }
                        continue;
                    }
                    for (const signature of signatureCandidatesForOverlay(q as any)) {
                        queueBySignature.set(signature, q.size);
                        if (Object.prototype.hasOwnProperty.call(q, 'lastToken')) {
                            queueTokenBySignature.set(signature, (q as any).lastToken);
                        }
                    }
                }
            }

            // The instance's edges into its output boundary that have no queue: what had
            // passed each at the step is on its parent's queues (overlay-scope.ts).
            const passedBySignature = new Map<string, { token: unknown } | undefined>();
            if (queueTrace) {
                for (const { record, passed } of outputEdgesAtStep(edges, queueTrace.queues, instancePath, scoped, queueTrace.selectedStep === queueTrace.stepCount - 1)) {
                    for (const signature of signatureCandidatesForOverlay(record as any)) {
                        passedBySignature.set(signature, passed);
                    }
                }
            }

            const tokens = edgeTokensOf({
                overlayEdges,
                overlayBySignature,
                queueByAstPath,
                queueBySignature,
                queueTokenByAstPath,
                queueTokenBySignature,
                passedBySignature,
                atTrace: queueTrace !== undefined,
                astPathCandidates: astPathCandidatesForEdge,
                signatureCandidates: signatureCandidatesForEdge
            });
            tokensByInstance.set(JSON.stringify(instancePath), tokens);
            return tokens;
        };
    }

    private async applyViewerOverlayToEdges(
        root: GModelRoot,
        workflowFilePath: string,
        workflowName: string,
        navigationTrail: Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string }>,
        workflowNameHints: string[],
        queueTraceStep?: number,
        queueTraceVisible?: boolean,
        sourcePathHints?: string[],
        preferredRunId?: string,
        recordedRun?: RecordedRunOfView,
        /**
         * The run `queueTraceStep` is a step of, when a navigation kept it
         * (the run the view it left showed): the step is drawn only when this
         * view shows that run, and its last step otherwise.
         */
        queueTraceStepRun?: string
    ): Promise<AppliedOverlay | undefined> {
        const _perfT0 = PERF_ENABLED ? perfNow() : 0;
        try {
            const overlay = await this.tryLoadLatestViewerOverlay(workflowFilePath, workflowName, sourcePathHints, workflowNameHints, preferredRunId, recordedRun);
            const _perfTLoad = PERF_ENABLED ? perfNow() : 0;
            if (!overlay) {
                console.log(`[WorkflowSourceModelStorage] applyViewerOverlay: no overlay found for workflowFile=${workflowFilePath} workflow=${workflowName}`);
                // Clear any stale glow state left from a previous cycle.
                this.clearExecutionGlowState(root);
                if ((root as any).args) {
                    delete (root as any).args['wf:runViewPath'];
                }
                walkGEdges(root, clearEdgeOverlay);
                return undefined;
            }
            const activeNamesLog = overlay.active
                ? overlay.active.map(a => a?.entityInstanceName ?? 'none').join(',')
                : 'none';
            console.log(`[WorkflowSourceModelStorage] applyViewerOverlay: found overlay runId=${overlay.runId} active=${activeNamesLog} edges=${Object.keys(overlay.edges).length}`);

            const liveGlowEnabled = await this.isLiveExecutionGlowEnabled(workflowFilePath);

            // Stash a tiny bit of info on the root for debugging/inspection.
            (root as any).args = (root as any).args || {};
            (root as any).args['wf:viewerOverlayRunId'] = overlay.runId;
            (root as any).args['wf:viewerOverlayOutDir'] = overlay.outDir;

            const stepOfThisRun = queueTraceStepRun === undefined || queueTraceStepRun === overlay.runId;
            // A request that names no step (a redraw: an edit, a save, a refresh) draws the step
            // drawn last where the run is the one drawn then and its trace as long as it was; the
            // last step of a new run, or of a trace that grew (a run going on).
            const drawn = this.stepDrawn;
            const kept = queueTraceStep === undefined && queueTraceStepRun === undefined
                && drawn !== undefined && drawn.runId === overlay.runId && drawn.outDir === overlay.outDir
                ? drawn
                : undefined;
            let queueTrace = queueTraceVisible === false
                ? undefined
                : await this.tryLoadQueueTraceAtStep(overlay.outDir, stepOfThisRun ? (queueTraceStep ?? kept?.step) : undefined);
            if (kept && queueTrace && queueTrace.stepCount !== kept.stepCount) {
                queueTrace = await this.tryLoadQueueTraceAtStep(overlay.outDir, undefined);
            }
            if (queueTrace) {
                this.stepDrawn = { runId: overlay.runId, outDir: overlay.outDir, stepCount: queueTrace.stepCount, step: queueTrace.selectedStep };
            }
            // The eye on the palette, off: nothing the run put on the edges is drawn, neither the
            // token an edge carried nor the queue size at a step. The nodes keep the run's state;
            // the ring is the live run, with its own setting.
            const edgeOverlayHidden = queueTraceVisible === false;
            if (queueTrace) {
                (root as any).args['wf:queueTraceStep'] = queueTrace.selectedStep;
                (root as any).args['wf:queueTraceStepCount'] = queueTrace.stepCount;
                (root as any).args['wf:queueTraceResumable'] = queueTrace.resumable;
                if (queueTrace.actorInstanceName) {
                    (root as any).args['wf:queueTraceActor'] = queueTrace.actorInstanceName;
                }
            } else {
                delete (root as any).args['wf:queueTraceStep'];
                delete (root as any).args['wf:queueTraceStepCount'];
                delete (root as any).args['wf:queueTraceResumable'];
                delete (root as any).args['wf:queueTraceActor'];
            }

            const analysis = this.ensureModelSource()?.analysis;
            // The rule for the edges of one workflow instance, from that instance's records alone
            // (overlay-scope.ts): the view's instance for the canvas, each row's for the node list.
            const tokensIn = this.edgeTokenRule(overlay.edges, queueTrace);
            // The run's instance paths start at the run's root: the trail's root, or a workflow
            // further down the trail when that one was run on its own. The view's path, and each
            // node-list row's, start at the trail's root, so both are measured from the run's root.
            const runSource = typeof overlay.sourcePath === 'string' && overlay.sourcePath.trim() !== ''
                ? path.resolve(overlay.sourcePath)
                : undefined;
            const crumbFile = (sourceUri: string): string => {
                try {
                    const parsed = URI.parse(sourceUri);
                    return path.resolve(parsed.scheme === 'file' ? parsed.fsPath : sourceUri);
                } catch {
                    return path.resolve(sourceUri);
                }
            };
            // A past run an instance is answered by has its root at that instance's crumb.
            const runRootAt = recordedRun
                ? trailInstancePath(navigationTrail.slice(0, recordedRun.at + 1))
                : runRootPrefix<(typeof navigationTrail)[number]>(
                    navigationTrail,
                    crumb => runSource !== undefined
                        && crumb.workflowName === overlay.workflowName?.trim()
                        && crumbFile(crumb.sourceUri) === runSource,
                    trailInstancePath
                );
            // The view's instance, by instance names from the run's root. The view is the trail's
            // last crumb, and the run's root a crumb on the way to it, so the view is under it.
            const viewInstancePath = fromRunRoot(trailInstancePath(navigationTrail), runRootAt) ?? trailInstancePath(navigationTrail);
            const tokensOfEdge = tokensIn(viewInstancePath);
            // The client places a firing's own end (an instance path from the run's root)
            // in this view by it, as the error and the active instances are placed here.
            (root as any).args['wf:runViewPath'] = viewInstancePath;

            // What runs, in this view: an instance with a path from the run's root is
            // placed as a failure is, on the one node of the view that is it, or the
            // member of an open node's frame that is it, or the closed node holding it
            // (`instanceNodeInView`), and on none when it is not under the view: a
            // node named like it elsewhere is another instance. One with no path is
            // matched by name, as the product reads it, among the view's own nodes
            // only (never a member of an open node's frame, nor a boundary node);
            // only such a name is looked for in the nested workflows when no node of
            // the view has it.
            const activeEntries = Array.isArray(overlay.active) ? overlay.active : overlay.active ? [overlay.active] : [];
            const placedActive = new Set<unknown>();
            const namedOnly: string[] = [];
            for (const entry of activeEntries) {
                // Read as the error's path is below, so both meet the view's path alike.
                const activePath = Array.isArray(entry?.entityInstancePath)
                    ? entry.entityInstancePath.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
                    : [];
                if (activePath.length > 0) {
                    const placed = instanceNodeInView(root as unknown as InstanceViewElement, activePath, viewInstancePath);
                    if (placed) {
                        placedActive.add(placed.node);
                    }
                } else {
                    const name = analysis?.resolveOverlayActiveEntityName(entry, workflowName, navigationTrail);
                    if (typeof name === 'string') {
                        namedOnly.push(name);
                    }
                }
            }
            const ownNodes = new Set<unknown>(instanceNodesOf(root as unknown as InstanceViewElement));
            const activeNameSet = new Set(namedOnly);
            const matchedActiveNames = new Set<string>();

            // Decide which CSS class to apply for the active entity:
            // - Running + liveGlowEnabled → cal-node-active (animated green glow)
            // - Not running → no active glow (state clears when run terminates)
            // - liveGlowEnabled disabled + running → skip glow entirely
            const activeGlowClass = placedActive.size > 0 || namedOnly.length > 0
                ? (overlay.running
                    ? (liveGlowEnabled ? 'cal-node-active' : undefined)
                    : undefined)
                : undefined;
            const activeMetadataKey = activeGlowClass === 'cal-node-active'
                ? WorkflowDiagramMetadata.IS_EXECUTING
                : (activeGlowClass === 'cal-node-finished' ? WorkflowDiagramMetadata.IS_FINISHED : undefined);

            // The failure happened after the trace's last step: at an earlier
            // step the node had not failed yet.
            const showsLastStep = !queueTrace || queueTrace.selectedStep >= queueTrace.stepCount - 1;
            // Where the run failed, by instance path from the root. In this
            // view it shows on the node it is in: the actor that failed, or the
            // nested workflow containing it (which "Go to Error" opens). A run
            // whose error carries no path is matched by name, as before.
            const rawErrorPath = overlay.error?.entityInstancePath;
            const errorPath = showsLastStep && Array.isArray(rawErrorPath)
                ? rawErrorPath.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
                : [];
            const errorPlaced = errorPath.length > 0
                ? instanceNodeInView(root as unknown as InstanceViewElement, errorPath, viewInstancePath)
                : undefined;
            // An error with no path is matched by its name among the view's own nodes.
            const errorEntityName = errorPath.length === 0 && showsLastStep && typeof overlay.error?.entityInstanceName === 'string'
                ? overlay.error.entityInstanceName.trim() || undefined
                : undefined;
            // How the node the error names is drawn: as the product reads the error
            // (a firing the run's stop interrupted is stopped), failed otherwise.
            const errorStopped = (!!errorPlaced || !!errorEntityName) && this.recordedErrorIsStop(analysis, overlay.error);
            // The firings that did not end well, as the product reads them from
            // the record (`overlayFiringOutcomes`), each placed as the client
            // places a firing's end from the run's events: on the node of the
            // view that is its instance, the member of an open node's frame that
            // is it, or the closed node holding it, and nowhere else. A node that
            // holds a failed firing and a stopped one is failed. The client draws
            // the mark as it draws a firing's end (see its execution-states).
            // At an earlier step of the trace no firing had ended yet.
            // Each node's end from the record, with its error: on a closed node
            // that holds several, a failed one, and its error.
            const recordedOutcomeOf = new Map<unknown, RecordedFiringOutcome>();
            if (showsLastStep && overlay.record) {
                for (const outcome of recordedFiringOutcomesOf(analysis, overlay.record)) {
                    const placed = instanceNodeInView(root as unknown as InstanceViewElement, outcome.instancePath, viewInstancePath);
                    if (placed && recordedOutcomeOf.get(placed.node)?.status !== 'failed') {
                        recordedOutcomeOf.set(placed.node, outcome);
                    }
                }
            }
            if (errorPath.length > 0) {
                (root as any).args['wf:errorPath'] = errorPath;
            } else {
                delete (root as any).args['wf:errorPath'];
            }

            // ── Pre-pass: clear stale execution-glow state synchronously ─────
            // This MUST happen immediately before the visitor that re-applies
            // the glow. All async I/O (overlay read, queue trace read) is done
            // above so the clear ↔ reapply window is fully synchronous.
            this.clearExecutionGlowState(root);

            const visit = (element: any): void => {
                if (!element) {
                    return;
                }
                // An edge that takes no part in what runs carried nothing, whatever
                // a run of other values left on one of its names.
                if (element instanceof GEdge && (edgeOverlayHidden || isInactive(element))) {
                    clearEdgeOverlay(element);
                } else if (element instanceof GEdge) {
                    // The rule the node list reads too (edge-tokens.ts).
                    const { shown, queueSize: queueSizeForEdge } = tokensOfEdge(element.args as Record<string, unknown> | undefined);
                    if (shown) {
                        element.args = element.args || {};
                        (element.args as any)[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN] = shown.token;
                    } else if (element.args) {
                        delete (element.args as any)[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN];
                    }
                    if (queueSizeForEdge !== undefined) {
                        element.args = element.args || {};
                        (element.args as any)[WorkflowDiagramMetadata.QUEUE_SIZE] = queueSizeForEdge;
                    } else if (element.args) {
                        delete (element.args as any)[WorkflowDiagramMetadata.QUEUE_SIZE];
                    }
                }
                // (Not the frame of an open node: a state is drawn on a node's
                // body, and on a frame every member's body would take it.)
                if (element instanceof GNode && element.type !== WorkflowDiagramTypes.NODE_GROUP) {
                    const args = element.args as Record<string, unknown> | undefined;
                    const nodeIdentityCandidates = analysis?.buildOverlayNodeIdentityCandidates(args) ?? [];
                    const own = ownNodes.has(element);
                    const matchesActive = !!activeGlowClass
                        && !!activeMetadataKey
                        && (placedActive.has(element)
                            || (own && nodeIdentityCandidates.some(candidate => activeNameSet.has(candidate))));
                    const matchesError = errorPlaced?.node === (element as unknown)
                        || (!!errorEntityName && own && nodeIdentityCandidates.includes(errorEntityName));

                    if (matchesActive && activeGlowClass && activeMetadataKey) {
                        element.args = element.args || {};
                        (element.args as any)[activeMetadataKey] = true;
                        const cssClasses = Array.isArray(element.cssClasses) ? element.cssClasses : [];
                        if (!cssClasses.includes(activeGlowClass)) {
                            element.cssClasses = [...cssClasses, activeGlowClass];
                        }
                        const matchedName = nodeIdentityCandidates.find(candidate => activeNameSet.has(candidate)) ?? '';
                        if (matchedName) {
                            matchedActiveNames.add(matchedName);
                        }
                        console.log(`[WorkflowSourceModelStorage] glow applied: active=${matchedName} candidates=${JSON.stringify(nodeIdentityCandidates)} class=${activeGlowClass} cssClasses=${JSON.stringify(element.cssClasses)}`);
                    }
                    const recordedOutcome = recordedOutcomeOf.get(element);
                    if (recordedOutcome) {
                        element.args = element.args || {};
                        (element.args as any)[WorkflowDiagramMetadata.RECORDED_FIRING_OUTCOME] = recordedOutcome.status;
                        if (recordedOutcome.error !== undefined) {
                            (element.args as any)[WorkflowDiagramMetadata.RECORDED_FIRING_ERROR] = recordedOutcome.error;
                        }
                    }
                    if (matchesError) {
                        element.args = element.args || {};
                        const [errorArg, errorClass] = errorStopped
                            ? [WorkflowDiagramMetadata.IS_STOPPED, 'cal-node-stopped']
                            : [WorkflowDiagramMetadata.IS_ERRORED, 'cal-node-error'];
                        (element.args as any)[errorArg] = true;
                        if (errorPlaced && errorPlaced.within.length > 0) {
                            // The failure is inside this node, this far down.
                            (element.args as any)['wf:errorWithin'] = errorPlaced.within;
                        }
                        const cssClasses = Array.isArray(element.cssClasses) ? element.cssClasses : [];
                        if (!cssClasses.includes(errorClass)) {
                            element.cssClasses = [...cssClasses, errorClass];
                        }
                        console.log(`[WorkflowSourceModelStorage] error applied: error=${errorEntityName ?? errorPath.join('/')} candidates=${JSON.stringify(nodeIdentityCandidates)} cssClasses=${JSON.stringify(element.cssClasses)}`);
                    }
                }
                const children = element.children as any[] | undefined;
                if (Array.isArray(children)) {
                    for (const child of children) {
                        visit(child);
                    }
                }
            };
            const _perfTPrep = PERF_ENABLED ? perfNow() : 0;
            visit(root);
            if (PERF_ENABLED) {
                const _perfTVisit = perfNow();
                // eslint-disable-next-line no-console
                console.log(`[perf]   viewer: load=${Math.round(_perfTLoad - _perfT0)} prep=${Math.round(_perfTPrep - _perfTLoad)} visit=${Math.round(_perfTVisit - _perfTPrep)} (overlayEdges=${Object.keys(overlay.edges).length})`);
            }

            if (namedOnly.length > 0 && activeGlowClass && activeMetadataKey) {
                for (const name of namedOnly) {
                    if (matchedActiveNames.has(name)) {
                        continue;
                    }
                    const ancestorWorkflowNode = await this.findUniqueAncestorWorkflowNodeForActiveInstance(root, name);
                    if (ancestorWorkflowNode) {
                        ancestorWorkflowNode.args = ancestorWorkflowNode.args || {};
                        (ancestorWorkflowNode.args as any)[activeMetadataKey] = true;
                        const cssClasses = Array.isArray(ancestorWorkflowNode.cssClasses) ? ancestorWorkflowNode.cssClasses : [];
                        if (!cssClasses.includes(activeGlowClass)) {
                            ancestorWorkflowNode.cssClasses = [...cssClasses, activeGlowClass];
                        }
                        console.log(`[WorkflowSourceModelStorage] ancestor glow applied: active=${name} workflowNode=${ancestorWorkflowNode.id}`);
                    }
                }
            }
            return {
                runId: overlay.runId,
                outDir: overlay.outDir,
                tokenOf: (args, instancePath) => {
                    // A row's path starts at the trail's root; one outside the run ran in none of it.
                    const inRun = instancePath ? fromRunRoot(instancePath, runRootAt) : viewInstancePath;
                    return inRun ? tokensIn(inRun)(args).shown : undefined;
                }
            };
        } catch (err) {
            console.warn('[WorkflowSourceModelStorage] Failed to apply viewer overlay', err);
            return undefined;
        }
    }

    /**
     * The list of one family's nodes across the hierarchy, on the root as
     * `wf:nodeList` (`node-list.ts`), when the product names a family
     * (`StorageRuntimeOptions.nodeList`) and the producer gave the
     * hierarchy's graphs. Each instance's graph is transformed as a view of
     * it would be, and its edges take the run's tokens as the canvas's do.
     *
     * The hierarchy is the trail root's, and so is its run: the view's, or,
     * when the view is in a unit answered by a past run, the root's latest.
     * A unit answered by a past run (`HierarchyGraph.recordedRun`) is that
     * run's: its edges carry what that run recorded, its nodes open with
     * that run's arguments.
     */
    private async attachNodeList(
        root: GModelRoot,
        doc: any,
        overlay: AppliedOverlay | undefined,
        /** The view's file. */
        workflowFilePath: string,
        navigationTrail: Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string }>,
        recordedRun: RecordedRunOfView | undefined,
        /** The run the request carried: the one the client was showing, the parent's when it stepped into a unit. */
        askedRunId?: string
    ): Promise<void> {
        const args = ((root as any).args = (root as any).args || {});
        delete args[NODE_LIST_ARG];
        const spec = this.storageOptions?.nodeList;
        const graphs = doc?.hierarchyGraphs as HierarchyGraph[] | undefined;
        if (!spec || !Array.isArray(graphs) || graphs.length === 0) {
            return;
        }
        try {
            const viewRun: ListRun | undefined = overlay
                ? { args: runArgs(overlay.runId, overlay.outDir), tokenOf: overlay.tokenOf }
                : undefined;
            // The view's own run covers the part it is in: the root's, or the unit it is drawn from
            // when the unit still names that run (its source may name another since the trail was made).
            const viewUnitPath = recordedRun ? trailInstancePath(navigationTrail.slice(0, recordedRun.at + 1)).join('/') : undefined;
            const units = recordedUnitsOf(graphs, uri => this.fsPathOfCrumb(uri));
            const runOfUnit = new Map<string, Promise<ListRun | undefined>>();
            for (const unit of units) {
                const key = unit.path.join('/');
                if (!runOfUnit.has(key)) {
                    const isViewRun = viewUnitPath === key && path.resolve(unit.runDir) === path.resolve(recordedRun!.runDir);
                    runOfUnit.set(key, isViewRun
                        ? Promise.resolve(viewRun)
                        : this.listRunOf(workflowFilePath, unit.workflowName, { recordedRun: { runDir: unit.runDir, at: 0, workflowName: unit.workflowName } }));
                }
            }
            // Inside a unit, the root's part is the run the client was showing at the root when one
            // of the root's (the one it carries on stepping in), else the root's latest. Its edges
            // are read as they last were: the view's step of a trace is its own run's.
            const rootCrumb = navigationTrail[0];
            const [rootRun, ...unitRuns] = await Promise.all([
                !recordedRun || !rootCrumb
                    ? Promise.resolve(viewRun)
                    : this.listRunOf(this.fsPathOfCrumb(rootCrumb.sourceUri), rootCrumb.workflowName, { preferredRunId: askedRunId }),
                ...[...runOfUnit.values()]
            ]);
            const unitRunByPath = new Map([...runOfUnit.keys()].map((key, i) => [key, unitRuns[i]]));
            const runAt = (instancePath: readonly string[]): { run: ListRun | undefined; from: readonly string[] } => {
                const unit = recordedUnitAt(units, instancePath);
                if (!unit) {
                    return { run: rootRun, from: instancePath };
                }
                const run = unitRunByPath.get(unit.path.join('/'));
                // The view's run measures its paths itself (from the trail's root); another past run's
                // paths start at its unit.
                return { run, from: run === viewRun ? instancePath : instancePath.slice(unit.path.length) };
            };

            const transform = new GraphGModelSource(this.storageOptions);
            const list = buildNodeList({
                spec,
                families: this.storageOptions?.clientNodeFamilies ?? this.storageOptions?.nodeFamilies ?? [],
                graphs,
                hierarchy: doc.hierarchy,
                transform: document => transform.transform(document as any).graph,
                tokenOf: (edgeArgs, instancePath) => {
                    const { run, from } = runAt(instancePath ?? []);
                    return run?.tokenOf(edgeArgs, from);
                },
                rootArgs: rootRun?.args,
                // A node in a unit answered by a past run opens with that run's arguments, or none
                // when it was not found: never with the root's.
                rootArgsOf: instancePath => (recordedUnitAt(units, instancePath) ? runAt(instancePath).run?.args ?? {} : undefined)
            });
            if (list) {
                args[NODE_LIST_ARG] = JSON.stringify(list);
            }
        } catch (err) {
            console.warn('[WorkflowSourceModelStorage] Failed to build the node list', err);
        }
    }

    /**
     * A run of a node list's other than the view's: the past run a unit is
     * answered by (`recordedRun`), else the run `preferredRunId` names when it
     * is one of `workflowName` in `file` (the trail's root), else that
     * workflow's latest. Its edges are read as they last were, with no step
     * of a trace; undefined when the run is not found.
     */
    private async listRunOf(
        file: string,
        workflowName: string,
        which: { recordedRun?: RecordedRunOfView; preferredRunId?: string } = {}
    ): Promise<ListRun | undefined> {
        const overlay = which.recordedRun
            ? await this.tryLoadLatestViewerOverlay(file, workflowName, undefined, undefined, undefined, which.recordedRun)
            : (which.preferredRunId ? await this.tryLoadLatestViewerOverlay(file, workflowName, [file], [workflowName], which.preferredRunId) : undefined)
                ?? await this.tryLoadLatestViewerOverlay(file, workflowName, [file], [workflowName]);
        if (!overlay) {
            return undefined;
        }
        const tokensIn = this.edgeTokenRule(overlay.edges, undefined);
        return { args: runArgs(overlay.runId, overlay.outDir), tokenOf: (edgeArgs, instancePath) => tokensIn(instancePath ?? [])(edgeArgs).shown };
    }

    private async findUniqueAncestorWorkflowNodeForActiveInstance(root: GModelRoot, activeName: string): Promise<GNode | undefined> {
        const networkNodes: GNode[] = [];

        const visit = (element: any): void => {
            if (element instanceof GNode) {
                const args = element.args as Record<string, unknown> | undefined;
                if (args?.[WorkflowDiagramMetadata.IS_NETWORK_INSTANCE] === true && !isInactive(element)) {
                    networkNodes.push(element);
                }
            }
            const children = element?.children as any[] | undefined;
            if (Array.isArray(children)) {
                for (const child of children) {
                    visit(child);
                }
            }
        };
        visit(root);

        if (networkNodes.length === 0) {
            return undefined;
        }

        const matches = await Promise.all(networkNodes.map(async node => {
            const args = node.args as Record<string, unknown> | undefined;
            const referencedUri = typeof args?.[WorkflowDiagramMetadata.REFERENCED_URI] === 'string'
                ? String(args[WorkflowDiagramMetadata.REFERENCED_URI]).trim()
                : undefined;
            const workflowName = this.ensureModelSource()?.analysis?.normalizeWorkflowReferenceName(
                typeof args?.[WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME] === 'string'
                    ? String(args[WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME])
                    : typeof args?.[WorkflowDiagramMetadata.ENTITY_TYPE] === 'string'
                        ? String(args[WorkflowDiagramMetadata.ENTITY_TYPE])
                        : undefined
            );

            if (!referencedUri || !workflowName) {
                return undefined;
            }

            let filePath: string;
            try {
                filePath = URI.parse(referencedUri).fsPath;
            } catch {
                return undefined;
            }

            const identities = await this.getWorkflowNodeIdentities(filePath, workflowName);
            if (!identities?.has(activeName)) {
                return undefined;
            }
            return node;
        }));

        const resolved = matches.filter((node): node is GNode => !!node);
        return resolved.length === 1 ? resolved[0] : undefined;
    }

    private async getWorkflowNodeIdentities(filePath: string, workflowName: string): Promise<Set<string> | undefined> {
        const cacheKey = `${filePath}::${workflowName}`;
        const cached = this.workflowNodeIdentityCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const pending = (async (): Promise<Set<string> | undefined> => {
            // Node-identity acquisition lives behind the `DiagramModelSource` seam; storage flattens
            // the neutral `GraphNodeIdentity[]` into the instance/definition-name set callers need.
            const identities: GraphNodeIdentity[] | undefined = await this.ensureModelSource()?.getNodeIdentities?.(
                URI.file(filePath).toString(),
                { requestOptions: { networkName: workflowName } }
            );
            if (!identities) {
                return undefined;
            }
            const names = new Set<string>();
            for (const identity of identities) {
                if (typeof identity.instanceName === 'string' && identity.instanceName.trim() !== '') {
                    names.add(identity.instanceName.trim());
                }
                if (typeof identity.definitionName === 'string' && identity.definitionName.trim() !== '') {
                    names.add(identity.definitionName.trim());
                }
            }
            return names;
        })();

        this.workflowNodeIdentityCache.set(cacheKey, pending);
        return pending;
    }

    /**
     * Synchronously remove execution-glow state (`IS_EXECUTING` arg and
     * `cal-node-active` CSS class) from every GNode in the tree.
     *
     * Called from `applyViewerOverlayToEdges()` AFTER all async I/O so the
     * clear ↔ reapply window is synchronous and no other handler can observe
     * the model without the active-glow styling.
     */
    private recordedErrorIsStop(
        analysis: GraphSourceAnalysis | undefined,
        error: { recorded?: Readonly<Record<string, unknown>> } | undefined
    ): boolean {
        if (!error || typeof analysis?.overlayErrorStatus !== 'function') {
            return false;
        }
        try {
            return analysis.overlayErrorStatus(error.recorded ?? {}) === 'stopped';
        } catch (e) {
            // The product's reading failed: the node is drawn failed, as without one.
            console.warn(`[WorkflowSourceModelStorage] the product's reading of a run's error failed: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private clearExecutionGlowState(root: GModelRoot): void {
        const visit = (element: any): void => {
            if (element instanceof GNode) {
                const args = element.args as Record<string, unknown> | undefined;
                if (args) {
                    delete args[WorkflowDiagramMetadata.IS_EXECUTING];
                    delete args[WorkflowDiagramMetadata.IS_FINISHED];
                    delete args[WorkflowDiagramMetadata.IS_ERRORED];
                    delete args[WorkflowDiagramMetadata.IS_STOPPED];
                    delete args[WorkflowDiagramMetadata.RECORDED_FIRING_OUTCOME];
                    delete args[WorkflowDiagramMetadata.RECORDED_FIRING_ERROR];
                }
                if (Array.isArray(element.cssClasses)) {
                    element.cssClasses = element.cssClasses.filter(
                        (c: string) => c !== 'cal-node-active' && c !== 'cal-node-finished' && c !== 'cal-node-error' && c !== 'cal-node-stopped'
                    );
                }
            }
            const children = element.children as any[] | undefined;
            if (Array.isArray(children)) {
                for (const child of children) {
                    visit(child);
                }
            }
        };
        visit(root);
    }

    /**
     * Load the agent context overlay (live or final) and attach chat history
     * metadata to matching agent GNodes so the property panel can display them.
     */
    private async applyAgentContextToNodes(
        root: GModelRoot,
        workflowFilePath: string,
        workflowName: string,
        workflowNameHints: string[] = [],
        sourcePathHints: string[] = [],
        preferredRunId?: string,
        recordedRun?: RecordedRunOfView
    ): Promise<void> {
        try {
            const agentCtx = await this.tryLoadAgentContext(workflowFilePath, workflowName, workflowNameHints, sourcePathHints, preferredRunId, recordedRun);
            if (!agentCtx || agentCtx.agents.length === 0) {
                return;
            }

            // Build lookups by both instance and entity names.
            // Instance name should be the primary key for runtime overlays.
            const byInstanceName = new Map<string, {
                fireCount: number;
                model?: string;
                contextBudget: number;
                truncationStrategy: string;
                chatHistory: Array<{ role: string; content: string }>;
            }>();
            const byEntityName = new Map<string, {
                fireCount: number;
                model?: string;
                contextBudget: number;
                truncationStrategy: string;
                chatHistory: Array<{ role: string; content: string }>;
            }>();
            for (const entry of agentCtx.agents) {
                if (entry.instanceName) {
                    byInstanceName.set(entry.instanceName, entry);
                }
                if (entry.entityName) {
                    byEntityName.set(entry.entityName, entry);
                }
            }

            // Walk the GModel tree and attach agent metadata to matching nodes.
            const visit = (element: any): void => {
                if (element instanceof GNode && !isInactive(element)) {
                    const args = element.args as Record<string, unknown> | undefined;
                    const entityName = typeof args?.[WorkflowDiagramMetadata.ENTITY_NAME] === 'string'
                        ? String(args[WorkflowDiagramMetadata.ENTITY_NAME]).trim()
                        : undefined;
                    const instanceName = typeof args?.['wf:entityInstanceName'] === 'string'
                        ? String(args['wf:entityInstanceName']).trim()
                        : entityName;
                    const entityType = typeof args?.[WorkflowDiagramMetadata.ENTITY_TYPE] === 'string'
                        ? String(args[WorkflowDiagramMetadata.ENTITY_TYPE]).trim()
                        : undefined;

                    const entry =
                        (instanceName ? byInstanceName.get(instanceName) : undefined)
                        ?? (entityType ? byEntityName.get(entityType) : undefined)
                        ?? (entityName ? byEntityName.get(entityName) : undefined);

                    if (entry) {
                        element.args = element.args || {};
                        (element.args as any)[WorkflowDiagramMetadata.AGENT_CHAT_HISTORY] = JSON.stringify(entry.chatHistory);
                        (element.args as any)[WorkflowDiagramMetadata.AGENT_FIRE_COUNT] = entry.fireCount;
                        (element.args as any)[WorkflowDiagramMetadata.AGENT_CONTEXT_BUDGET] = entry.contextBudget;
                        (element.args as any)[WorkflowDiagramMetadata.AGENT_TRUNCATION_STRATEGY] = entry.truncationStrategy;
                        if (entry.model) {
                            (element.args as any)[WorkflowDiagramMetadata.AGENT_MODEL] = entry.model;
                        }
                    }
                }
                const children = element.children as any[] | undefined;
                if (Array.isArray(children)) {
                    for (const child of children) {
                        visit(child);
                    }
                }
            };
            visit(root);
        } catch (err) {
            console.warn('[WorkflowSourceModelStorage] Failed to apply agent context', err);
        }
    }

    /**
     * Try to load the agent context overlay — preferring the live file during
     * execution, falling back to the persisted final file from the latest run.
     */
    private async tryLoadAgentContext(
        workflowFilePath: string,
        workflowName: string,
        workflowNameHints: string[] = [],
        sourcePathHints: string[] = [],
        preferredRunId?: string,
        recordedRun?: RecordedRunOfView
    ): Promise<{
        agents: Array<{
            instanceName: string;
            entityName: string;
            fireCount: number;
            model?: string;
            contextBudget: number;
            truncationStrategy: string;
            chatHistory: Array<{ role: string; content: string }>;
        }>;
    } | undefined> {
        const fsModule = await import('fs/promises');
        const pathModule = await import('path');

        const wantSourcePaths = new Set(
            sourcePathHints.map(p => pathModule.resolve(p)).filter(p => p !== '')
        );
        const wantWorkflowNames = new Set(
            workflowNameHints.map(name => name.trim()).filter(name => name !== '')
        );
        if (wantSourcePaths.size === 0) {
            wantSourcePaths.add(pathModule.resolve(workflowFilePath));
        }
        if (wantWorkflowNames.size === 0) {
            wantWorkflowNames.add(workflowName);
        }

        const tryReadFile = async (filePath: string): Promise<{
            agents: Array<{
                instanceName: string;
                entityName: string;
                fireCount: number;
                model?: string;
                contextBudget: number;
                truncationStrategy: string;
                chatHistory: Array<{ role: string; content: string }>;
            }>;
        } | undefined> => {
            try {
                const raw = await fsModule.readFile(filePath, 'utf-8');
                const parsed = JSON.parse(raw);
                if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.agents)) {
                    console.log(`[WorkflowSourceModelStorage] agent context rejected: version=${parsed?.version} agents=${Array.isArray(parsed?.agents)} at ${filePath}`);
                    return undefined;
                }
                if (preferredRunId && parsed.runId !== preferredRunId) {
                    return undefined;
                }
                if (typeof parsed.workflowName !== 'string' || !wantWorkflowNames.has(parsed.workflowName.trim())) {
                    console.log(`[WorkflowSourceModelStorage] agent context rejected: wfName=${parsed.workflowName} (wantAny=${[...wantWorkflowNames].join(',')}) at ${filePath}`);
                    return undefined;
                }
                if (typeof parsed.sourcePath === 'string' && !wantSourcePaths.has(pathModule.resolve(parsed.sourcePath))) {
                    console.log(`[WorkflowSourceModelStorage] agent context rejected: srcPath=${parsed.sourcePath} not in wanted=[${[...wantSourcePaths].join(', ')}] at ${filePath}`);
                    return undefined;
                }
                return { agents: parsed.agents };
            } catch {
                return undefined;
            }
        };

        // Inside an instance answered by a past run: that run's agents, and no other run's.
        if (recordedRun) {
            try {
                const parsed = JSON.parse(await fsModule.readFile(pathModule.join(recordedRun.runDir, 'run.wf-agent-context.json'), 'utf-8'));
                return parsed?.version === 1 && Array.isArray(parsed.agents)
                    && typeof parsed.workflowName === 'string' && parsed.workflowName.trim() === recordedRun.workflowName.trim()
                    ? { agents: parsed.agents }
                    : undefined;
            } catch {
                return undefined;
            }
        }

        // 1. Try the live file (in baseOutDir).
        // Resolve baseOutDir the same way as the run command — relative to the source file directory.
        const vscode = await import('vscode');
        const baseOutDirs = await this.resolveRunOutputDirs(workflowFilePath, sourcePathHints, vscode);
        console.log(`[WorkflowSourceModelStorage] tryLoadAgentContext: baseOutDirs=${baseOutDirs.join(',')} workflow=${workflowName} hints=${[...wantWorkflowNames].join(',')}`);
        // A live run first, in any of the folders (a run a terminal started in the file's own folder
        // too): the live file written last.
        const live = await this.newestOf(baseOutDirs.map(dir => pathModule.join(dir, 'run.wf-agent-context.live.json')), tryReadFile);
        console.log(`[WorkflowSourceModelStorage] agent-context live file: found=${!!live} agents=${live?.agents?.length ?? 0}`);
        if (live) {
            return live;
        }
        // Then the latest run's final agent context, the latest of the folders by the runs' own times.
        const latest: Array<{ result: NonNullable<Awaited<ReturnType<typeof tryReadFile>>>; atMs: number }> = [];
        for (const baseOutDir of baseOutDirs) {
            const logPath = pathModule.join(baseOutDir, 'run-log.jsonl');
            const logEntries = await this.readRunLogEntries(logPath);
            // Scan from latest to oldest.
            for (let i = logEntries.length - 1; i >= 0; i--) {
                const entry = logEntries[i] as any;
                if (preferredRunId && entry.runId !== preferredRunId) {
                    continue;
                }
                if (typeof entry.workflowName !== 'string' || !wantWorkflowNames.has(entry.workflowName.trim())) {
                    continue;
                }
                if (typeof entry.sourcePath === 'string' && !wantSourcePaths.has(pathModule.resolve(entry.sourcePath))) {
                    continue;
                }
                if (typeof entry.outDir === 'string') {
                    const finalResult = await tryReadFile(pathModule.join(entry.outDir, 'run.wf-agent-context.json'));
                    if (finalResult) {
                        latest.push({ result: finalResult, atMs: runLogTime(entry) });
                        break;
                    }
                }
            }
        }

        return latestOf(latest)?.result;
    }

    private async attachWorkflowRunHistory(
        root: GModelRoot,
        workflowFilePath: string,
        workflowName: string,
        workflowNameHints: string[] = [],
        sourcePathHints: string[] = [],
        preferredRunId?: string,
        recordedRun?: RecordedRunOfView
    ): Promise<void> {
        let runs = await this.discoverWorkflowRunHistory(workflowFilePath, workflowName, workflowNameHints, sourcePathHints);
        const rootArgs = ((root as any).args ?? {}) as Record<string, unknown>;
        // Inside an instance answered by a past run, that run is the one there is.
        const recordedRunId = recordedRun
            ? (typeof rootArgs['wf:viewerOverlayRunId'] === 'string' ? String(rootArgs['wf:viewerOverlayRunId']).trim() : '')
                || path.basename(recordedRun.runDir)
            : undefined;
        if (recordedRun) {
            const known = runs.filter(run => run.runId === recordedRunId);
            runs = known.length > 0 ? known : recordedRunId ? [{ runId: recordedRunId, label: recordedRunId }] : [];
        }
        if (runs.length > 0) {
            rootArgs['wf:availableRuns'] = JSON.stringify(runs);
        } else {
            delete rootArgs['wf:availableRuns'];
        }
        const loadedRunId = typeof rootArgs['wf:viewerOverlayRunId'] === 'string'
            ? String(rootArgs['wf:viewerOverlayRunId']).trim()
            : undefined;
        const selectedRunId = recordedRun ? recordedRunId : preferredRunId || loadedRunId || runs[0]?.runId;
        if (selectedRunId) {
            rootArgs['wf:selectedRunId'] = selectedRunId;
        } else {
            delete rootArgs['wf:selectedRunId'];
        }
        // Chosen: the run the request named (one of the view's, `runChosenFor`)
        // or the instance's past run; the latest run is shown, never chosen.
        if (selectedRunId && (recordedRun || preferredRunId)) {
            rootArgs[WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN] = true;
        } else {
            delete rootArgs[WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN];
        }
        (root as any).args = rootArgs;
    }

    private async discoverWorkflowRunHistory(
        workflowFilePath: string,
        workflowName: string,
        workflowNameHints: string[] = [],
        sourcePathHints: string[] = []
    ): Promise<Array<{ runId: string; label: string; running?: boolean }>> {
        const vscode = await import('vscode');
        const fs = await import('fs/promises');
        const path = await import('path');

        const wantSourcePaths = new Set(sourcePathHints.map(p => path.resolve(p)).filter(p => p !== ''));
        const wantWorkflowNames = new Set(workflowNameHints.map(name => name.trim()).filter(name => name !== ''));
        if (wantSourcePaths.size === 0) {
            wantSourcePaths.add(path.resolve(workflowFilePath));
        }
        if (wantWorkflowNames.size === 0) {
            wantWorkflowNames.add(workflowName);
        }

        // A path is the file's where the file system says so (`same-file.ts`), as the run driver tells
        // its run's files: each path once a read.
        const identities = new Map<string, Promise<FileIdentity>>();
        const identityOf = (candidate: string): Promise<FileIdentity> => {
            let known = identities.get(candidate);
            if (!known) {
                known = fileIdentity(candidate);
                identities.set(candidate, known);
            }
            return known;
        };
        const wanted = await Promise.all([...wantSourcePaths].map(identityOf));
        const settled = new Map<string, FileIdentity>();
        const settle = async (candidates: unknown[]): Promise<void> => {
            for (const candidate of candidates) {
                if (typeof candidate === 'string' && candidate.trim() !== '' && !settled.has(candidate)) {
                    settled.set(candidate, await identityOf(candidate));
                }
            }
        };
        const samePath = (a: string, b: string): boolean => {
            const x = settled.get(a);
            const y = settled.get(b);
            return x !== undefined && y !== undefined ? sameIdentity(x, y) : path.resolve(a) === path.resolve(b);
        };
        const matchesSourcePath = (candidate: unknown): boolean => {
            if (typeof candidate !== 'string' || candidate.trim() === '') {
                return false;
            }
            const identity = settled.get(candidate);
            return identity !== undefined && wanted.some(want => sameIdentity(want, identity));
        };

        const matchesWorkflowName = (candidate: unknown): boolean => {
            return typeof candidate === 'string' && wantWorkflowNames.has(candidate.trim());
        };

        const formatLabel = (entry: { runId: string; running?: boolean; startedAt?: string; finishedAt?: string; errorMessage?: string; stopped?: boolean; byRecord?: boolean; noRecord?: boolean }): string => {
            // A run the platform stopped ends on an error of the tool's: it is told stopped, not failed.
            // A run known by the platform's records alone (the tool wrote no entry) is stopped, or failed where
            // the last record says it was not stopped after all.
            const status = entry.running ? 'Live' : entry.errorMessage ? (entry.stopped ? 'Stopped' : 'Failed') : entry.byRecord ? (entry.stopped ? 'Stopped' : 'Failed') : 'Done';
            const when = entry.running ? entry.startedAt : (entry.finishedAt ?? entry.startedAt);
            const timestamp = typeof when === 'string' ? when.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '';
            // A run whose log line says it left no record in its folder (`recordWritten: false`): the line is all
            // there is of how it ended.
            return [status, entry.runId, timestamp, entry.noRecord ? RUN_LEFT_NO_RECORD : ''].filter(Boolean).join(' · ');
        };

        const seen = new Set<string>();
        const runs: Array<{ runId: string; label: string; running?: boolean }> = [];
        /** When each run of the log ended, to list a run known by a record alone among them. */
        const endedAt = new Map<string, number>();
        const addRun = (entry: { runId?: unknown; running?: boolean; startedAt?: unknown; finishedAt?: unknown; errorMessage?: unknown; stopped?: boolean; byRecord?: boolean; noRecord?: boolean }): void => {
            if (typeof entry.runId !== 'string' || entry.runId.trim() === '' || seen.has(entry.runId)) {
                return;
            }
            seen.add(entry.runId);
            runs.push({
                runId: entry.runId,
                label: formatLabel({
                    runId: entry.runId,
                    running: entry.running === true,
                    startedAt: typeof entry.startedAt === 'string' ? entry.startedAt : undefined,
                    finishedAt: typeof entry.finishedAt === 'string' ? entry.finishedAt : undefined,
                    errorMessage: typeof entry.errorMessage === 'string' ? entry.errorMessage : undefined,
                    stopped: entry.stopped === true,
                    byRecord: entry.byRecord === true,
                    noRecord: entry.noRecord === true,
                }),
                ...(entry.running === true ? { running: true } : {})
            });
        };

        const baseOutDirs = await this.resolveRunOutputDirs(workflowFilePath, sourcePathHints, vscode);
        if (baseOutDirs.length === 0) {
            return runs;
        }

        // The runs going on, of each folder; then each folder's log from its latest run, the folders
        // merged by the runs' own times (`mergeByTime`), so that a run of the file's own folder (a
        // terminal's, after a product named a base) is listed where its time puts it. A run id
        // found in two folders is the first folder's: the current one.
        const ofFolders: any[][] = [];
        /** The platform's records of the folder each entry is of. */
        const stopsOf = new Map<any, RunStopsIndex>();
        /** The records of each folder. */
        const stopsOfFolders: RunStopsIndex[] = [];
        for (const baseOutDir of baseOutDirs) {
            try {
                const liveOverlayPath = path.join(baseOutDir, 'run.wf-viewer.live.json');
                const parsed = JSON.parse(await fs.readFile(liveOverlayPath, 'utf-8'));
                await settle([parsed?.sourcePath]);
                if (parsed && parsed.version === 1 && parsed.running === true && matchesWorkflowName(parsed.workflowName) && matchesSourcePath(parsed.sourcePath)) {
                    addRun({ runId: parsed.runId, running: true, startedAt: parsed.startedAt });
                }
            } catch {
                // ignore
            }

            const historyEntries = await this.readRunLogEntries(path.join(baseOutDir, 'run-log.jsonl'));
            // The runs the platform stopped, by its own records (`run-stops.ts`) in the same folder, read once.
            let stops = indexRunStops([]);
            let stopPaths: string[] = [];
            try {
                const records = parseRunStops(await fs.readFile(path.join(baseOutDir, RUN_STOPS_FILE), 'utf-8'));
                stops = indexRunStops(records);
                stopPaths = records.map(record => record.sourcePath);
            } catch {
                // None recorded.
            }
            await settle([...historyEntries.map(entry => (entry as any)?.sourcePath), ...stopPaths]);
            const ofFolder = historyEntries
                .filter((entry: any) => matchesWorkflowName(entry.workflowName) && matchesSourcePath(entry.sourcePath))
                .reverse();
            for (const entry of ofFolder) {
                stopsOf.set(entry, stops);
            }
            stopsOfFolders.push(stops);
            ofFolders.push(ofFolder);
        }
        const taken = new Set(ofFolders.flatMap((entries, index) => index === 0 ? entries.map(entry => entry.runId) : []));
        const merged = mergeByTime(ofFolders.map((entries, index) => index === 0 ? entries : entries.filter(entry => !taken.has(entry.runId))));
        for (const entry of merged) {
            addRun({
                runId: entry.runId,
                startedAt: entry.startedAt,
                finishedAt: entry.finishedAt,
                errorMessage: typeof entry?.error?.message === 'string' ? entry.error.message : undefined,
                // By the records of the entry's own folder: a run is recorded where it writes.
                stopped: stopsOf.get(entry)?.stopped(entry, samePath) === true,
                // By its last line, the one listed (`addRun` takes a run's first entry from the latest).
                noRecord: !seen.has(entry.runId) && await leftNoRecord(entry),
            });
            if (typeof entry.runId === 'string') {
                endedAt.set(entry.runId, Date.parse(entry.finishedAt ?? entry.startedAt ?? ''));
            }
        }
        // A run the platform stopped of which the tool wrote no entry (killed, or ended by a signal it does
        // not catch): listed by the records of its folder, among the others by when it was stopped, under its
        // workflow; Stopped, or Failed where it was not stopped after all.
        for (const record of stopsOfFolders.flatMap(stops => stops.listedByRecord)) {
            if (seen.has(record.runId) || !matchesSourcePath(record.sourcePath) || !matchesWorkflowName(record.workflowName)) {
                continue;
            }
            const at = record.stoppedAtMs;
            const before = runs.length;
            addRun({ runId: record.runId, finishedAt: new Date(at).toISOString(), stopped: record.stopped, byRecord: true });
            const [listed] = runs.splice(before, 1);
            const later = (run: { runId: string }) => (endedAt.get(run.runId) ?? Number.NaN) > at;
            const index = runs.findIndex(run => !run.running && !later(run));
            runs.splice(index < 0 ? runs.length : index, 0, listed);
            endedAt.set(record.runId, at);
        }

        return runs;
    }

    /**
     * Of `paths`, the result `read` gives for the file written last among those it gives one for.
     */
    private async newestOf<T>(paths: string[], read: (filePath: string) => Promise<T | undefined>): Promise<T | undefined> {
        const fs = await import('fs/promises');
        let newest: { value: T; mtimeMs: number } | undefined;
        for (const filePath of paths) {
            let mtimeMs: number;
            try {
                mtimeMs = (await fs.stat(filePath)).mtimeMs;
            } catch {
                continue;
            }
            if (newest !== undefined && mtimeMs <= newest.mtimeMs) {
                continue;
            }
            const value = await read(filePath);
            if (value !== undefined) {
                newest = { value, mtimeMs };
            }
        }
        return newest?.value;
    }

    /**
     * The JSON a run-output file holds, through {@link jsonFileMemo}: `undefined` when there is no
     * file. A file that fails to parse is one being written, and is answered with what it last
     * parsed to, or `undefined` when it never did.
     */
    private async readJsonFileMemo(filePath: string): Promise<unknown> {
        const fs = await import('fs/promises');
        let stat: import('fs').Stats;
        try {
            stat = await fs.stat(filePath);
        } catch {
            this.jsonFileMemo.delete(filePath);
            return undefined;
        }
        const cached = this.jsonFileMemo.get(filePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return cached.value;
        }
        let value: unknown;
        try {
            value = JSON.parse(await fs.readFile(filePath, 'utf-8'));
        } catch {
            return cached?.value;
        }
        this.jsonFileMemo.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
        return value;
    }

    /** Whether `run-log.jsonl` at `runLogPath` records the run `runId`. */
    private async runLogHasRun(runLogPath: string, runId: string): Promise<boolean> {
        return (await this.readRunLogEntries(runLogPath)).some(entry => entry.runId === runId);
    }

    /**
     * The step of the queue trace this editor drew last, with its run and the trace's length then:
     * a redraw that names no step draws it again while the run and its trace are the same.
     */
    private stepDrawn?: { runId: string; outDir: string; stepCount: number; step: number };

    private async tryLoadQueueTraceAtStep(
        outDir: string,
        requestedStep?: number
    ): Promise<{
        selectedStep: number;
        stepCount: number;
        /** Every step carries a journal position: the run can be resumed at any of them. */
        resumable: boolean;
        actorInstanceName?: string;
        queues: Array<{
            astPath?: string;
            fromEntity?: string;
            outPort?: string;
            toEntity?: string;
            inPort?: string;
            size: number;
            lastToken?: unknown;
            /** The workflow instance the queue is in, from the run's root; none for the root's own. */
            instancePath?: string[];
        }>;
    } | undefined> {
        const path = await import('path');

        const queueTracePath = path.join(outDir, 'run.wf-queues.json');
        const trace: any = await this.readJsonFileMemo(queueTracePath);

        if (!trace || typeof trace !== 'object' || trace.version !== 1 || !Array.isArray(trace.steps) || trace.steps.length === 0) {
            return undefined;
        }

        const stepCount = trace.steps.length;
        const normalizedRequested = typeof requestedStep === 'number' && Number.isFinite(requestedStep)
            ? Math.trunc(requestedStep)
            : (stepCount - 1);
        const selectedStep = Math.max(0, Math.min(stepCount - 1, normalizedRequested));
        const step = trace.steps[selectedStep];
        if (!step || typeof step !== 'object' || !Array.isArray(step.queueSizes)) {
            return undefined;
        }

        const queues = step.queueSizes
            .map((entry: any) => {
                const size = typeof entry?.size === 'number' && Number.isFinite(entry.size)
                    ? Math.max(0, Math.trunc(entry.size))
                    : undefined;
                if (size === undefined) {
                    return undefined;
                }
                const overlayAstPath = typeof entry?.overlayAstPath === 'string' && entry.overlayAstPath.trim() !== ''
                    ? entry.overlayAstPath
                    : undefined;
                const astPath = typeof entry?.astPath === 'string' ? entry.astPath : undefined;
                return {
                    astPath: overlayAstPath ?? astPath,
                    fromEntity: typeof entry?.fromEntity === 'string' ? entry.fromEntity : undefined,
                    outPort: typeof entry?.outPort === 'string' ? entry.outPort : undefined,
                    toEntity: typeof entry?.toEntity === 'string' ? entry.toEntity : undefined,
                    inPort: typeof entry?.inPort === 'string' ? entry.inPort : undefined,
                    size,
                    ...(Object.prototype.hasOwnProperty.call(entry ?? {}, 'lastToken') ? { lastToken: entry.lastToken } : {}),
                    ...(instancePathOf(entry).length > 0 ? { instancePath: instancePathOf(entry) } : {})
                };
            })
            .filter((v: any): v is {
                astPath?: string;
                fromEntity?: string;
                outPort?: string;
                toEntity?: string;
                inPort?: string;
                size: number;
                lastToken?: unknown;
                instancePath?: string[];
            } => !!v);

        const actorInstanceName = typeof step.actorInstanceName === 'string' && step.actorInstanceName.trim() !== ''
            ? step.actorInstanceName
            : undefined;

        const resumable = trace.steps.every((entry: any) =>
            typeof entry?.journalSeq === 'number' && Number.isFinite(entry.journalSeq));

        return {
            selectedStep,
            stepCount,
            resumable,
            actorInstanceName,
            queues
        };
    }

    private async tryLoadLatestViewerOverlay(
        workflowFilePath: string,
        workflowName: string,
        sourcePathHints: string[] = [workflowFilePath],
        workflowNameHints: string[] = [workflowName],
        preferredRunId?: string,
        recordedRun?: RecordedRunOfView
    ): Promise<{
        runId: string;
        outDir: string;
        running: boolean;
        edges: Record<string, { lastToken?: unknown }>;
        /** The run's root: the file and workflow it ran, which its instance paths start at. */
        sourcePath?: string;
        workflowName?: string;
        active?: Array<{ entityInstanceName?: string; entityInstancePath?: string[] }>;
        error?: { entityInstanceName?: string; entityInstancePath?: string[]; message?: string; recorded?: Readonly<Record<string, unknown>> };
        /** The record as the runtime wrote it, every field: the product reads its firings' ends from it. */
        record?: Readonly<Record<string, unknown>>;
    } | undefined> {
        const vscode = await import('vscode');
        const fs = await import('fs/promises');
        const path = await import('path');
        const liveGlowEnabled = await this.isLiveExecutionGlowEnabled(workflowFilePath, vscode);

        const wantSourcePaths = new Set(
            sourcePathHints
                .map(p => path.resolve(p))
                .filter(p => p !== '')
        );
        const wantWorkflowNames = new Set(
            workflowNameHints
                .map(name => name.trim())
                .filter(name => name !== '')
        );
        if (wantSourcePaths.size === 0) {
            wantSourcePaths.add(path.resolve(workflowFilePath));
        }
        if (wantWorkflowNames.size === 0) {
            wantWorkflowNames.add(workflowName);
        }

        const matchesSourcePath = (candidate: unknown): boolean => {
            if (typeof candidate !== 'string' || candidate.trim() === '') {
                return false;
            }
            const resolved = path.resolve(candidate);
            return wantSourcePaths.has(resolved);
        };

        const matchesWorkflowName = (candidate: unknown): boolean => {
            return typeof candidate === 'string' && wantWorkflowNames.has(candidate.trim());
        };

        type ViewerOverlay = {
            runId: string;
            outDir: string;
            running: boolean;
            edges: Record<string, { lastToken?: unknown }>;
            sourcePath?: string;
            workflowName?: string;
            active?: Array<{ entityInstanceName?: string; entityInstancePath?: string[] }>;
            error?: { entityInstanceName?: string; entityInstancePath?: string[]; message?: string; recorded?: Readonly<Record<string, unknown>> };
            record?: Readonly<Record<string, unknown>>;
        };

        // The overlay `overlay` (a file's JSON) is, for this view: undefined when it is not one, or
        // is another run's, another workflow's, or (`requireRunning`) a finished run's. The past run
        // an instance is answered by (`ofRecorded`, its workflow) is this view's whatever run is
        // chosen, wherever its workflow's file is now.
        const acceptOverlay = (overlay: any, overlayPath: string, requireRunning = false, ofRecorded?: string): ViewerOverlay | undefined => {
            if (!overlay || typeof overlay !== 'object') {
                return undefined;
            }
            if (overlay.version !== 1) {
                return undefined;
            }
            if (typeof overlay.runId !== 'string' || typeof overlay.outDir !== 'string' || typeof overlay.edges !== 'object') {
                return undefined;
            }
            if (ofRecorded !== undefined) {
                if (typeof overlay.workflowName !== 'string' || overlay.workflowName.trim() !== ofRecorded.trim()) {
                    console.log(`[WorkflowSourceModelStorage] recorded run rejected: wfName=${overlay.workflowName} (want=${ofRecorded}) at ${overlayPath}`);
                    return undefined;
                }
            } else if (preferredRunId && overlay.runId !== preferredRunId) {
                return undefined;
            }
            if (requireRunning && overlay.running !== true) {
                console.log(`[WorkflowSourceModelStorage] viewer overlay rejected: running=${overlay.running} (required=true) at ${overlayPath}`);
                return undefined;
            }
            if (ofRecorded === undefined && (!matchesWorkflowName(overlay.workflowName) || !matchesSourcePath(overlay.sourcePath))) {
                console.log(`[WorkflowSourceModelStorage] viewer overlay rejected: wfName=${overlay.workflowName} (wantAny=${[...wantWorkflowNames].join(',')}) srcMatch=${matchesSourcePath(overlay.sourcePath)} src=${overlay.sourcePath} at ${overlayPath}`);
                return undefined;
            }

            const activeRaw = overlay.active;
            const activeEntries: Array<{ entityInstanceName?: string; entityInstancePath?: string[] }> = [];
            const normalizeEntry = (entry: any): void => {
                if (!entry || typeof entry !== 'object') {
                    return;
                }
                activeEntries.push({
                    entityInstanceName: typeof entry.entityInstanceName === 'string' ? entry.entityInstanceName : undefined,
                    entityInstancePath: Array.isArray(entry.entityInstancePath)
                        ? entry.entityInstancePath.filter((part: unknown): part is string => typeof part === 'string' && part.trim() !== '')
                        : undefined
                });
            };
            if (Array.isArray(activeRaw)) {
                for (const entry of activeRaw) {
                    normalizeEntry(entry);
                }
            } else {
                normalizeEntry(activeRaw);
            }
            const active = activeEntries.length > 0 ? activeEntries : undefined;

            const errorRaw = overlay.error;
            const error = errorRaw && typeof errorRaw === 'object'
                ? {
                    entityInstanceName: typeof errorRaw.entityInstanceName === 'string' ? errorRaw.entityInstanceName : undefined,
                    // Where it failed under the nested workflows: what places
                    // the error in each view and what "Go to Error" follows.
                    ...(Array.isArray(errorRaw.entityInstancePath)
                        ? { entityInstancePath: errorRaw.entityInstancePath.filter((p: unknown): p is string => typeof p === 'string') }
                        : {}),
                    message: typeof errorRaw.message === 'string' ? errorRaw.message : undefined,
                    // The error as the record wrote it, every field: the product reads
                    // from it how its node is drawn (`overlayErrorStatus`).
                    recorded: { ...errorRaw } as Readonly<Record<string, unknown>>
                }
                : undefined;

            return {
                runId: overlay.runId,
                outDir: overlay.outDir,
                running: overlay.running === true,
                edges: overlay.edges as Record<string, { lastToken?: unknown }>,
                ...(typeof overlay.sourcePath === 'string' ? { sourcePath: overlay.sourcePath } : {}),
                ...(typeof overlay.workflowName === 'string' ? { workflowName: overlay.workflowName } : {}),
                active,
                ...(error ? { error } : {}),
                record: overlay as Readonly<Record<string, unknown>>
            };
        };

        const readOverlayFromPath = async (overlayPath: string, requireRunning = false): Promise<ViewerOverlay | undefined> =>
            acceptOverlay(await this.readJsonFileMemo(overlayPath), overlayPath, requireRunning);

        // Inside an instance answered by a past run: that run, and no other. Its folder is where it
        // was found (the run may have been moved since it wrote `outDir`), and nothing runs in it:
        // the instance runs nothing, whatever its file said when it was written.
        if (recordedRun) {
            const overlayPath = path.join(recordedRun.runDir, 'run.wf-viewer.json');
            const recorded = acceptOverlay(await this.readJsonFileMemo(overlayPath), overlayPath, false, recordedRun.workflowName);
            if (!recorded) {
                console.log(`[WorkflowSourceModelStorage] recorded run not found: ${overlayPath} (instance of ${recordedRun.workflowName})`);
                return undefined;
            }
            return { ...recorded, outDir: recordedRun.runDir, running: false, active: undefined };
        }

        const readOverlay = async (entry: { workflowName?: string; sourcePath?: string; outDir?: string; runId?: string }): Promise<ViewerOverlay | undefined> => {
            if (preferredRunId && entry.runId !== preferredRunId) {
                return undefined;
            }
            if (!matchesWorkflowName(entry.workflowName)) {
                return undefined;
            }
            if (!matchesSourcePath(entry.sourcePath)) {
                return undefined;
            }
            if (typeof entry.outDir !== 'string' || typeof entry.runId !== 'string') {
                return undefined;
            }

            const overlayPath = path.join(entry.outDir, 'run.wf-viewer.json');
            const overlay = await readOverlayFromPath(overlayPath);
            // The line's run's, or none: a folder that holds another run's overlay does not show that run in its place.
            return overlay && overlay.runId === entry.runId ? overlay : undefined;
        };

        /** Whether the log's line `entry` is of a run of this view, the one chosen if one is. */
        const ofThisView = (entry: { workflowName?: string; sourcePath?: string; runId?: string }): boolean =>
            (!preferredRunId || entry.runId === preferredRunId) && matchesWorkflowName(entry.workflowName) && matchesSourcePath(entry.sourcePath);

        const pickLatestEntry = (entries: any[]): any | undefined => {
            const byTime = (value: any): number => {
                const raw = value?.finishedAt ?? value?.startedAt;
                const ts = typeof raw === 'string' ? Date.parse(raw) : NaN;
                return Number.isFinite(ts) ? ts : 0;
            };
            return entries.sort((a, b) => byTime(b) - byTime(a))[0];
        };

        const baseOutDirs = await this.resolveRunOutputDirs(workflowFilePath, sourcePathHints, vscode);
        console.log(`[WorkflowSourceModelStorage] tryLoadLatestViewerOverlay: baseOutDirs=${baseOutDirs.join(',')} workflow=${workflowName} liveGlow=${liveGlowEnabled}`);
        if (liveGlowEnabled) {
            // A live run first, in any of the folders (a run a terminal started in the file's own
            // folder too): the live file written last.
            const livePaths = baseOutDirs.map(dir => path.join(dir, 'run.wf-viewer.live.json'));
            const live = await this.newestOf(livePaths, async livePath => {
                const json = await this.readJsonFileMemo(livePath);
                const overlay = acceptOverlay(json, livePath, true);
                return overlay ? { overlay, json, dir: path.dirname(livePath) } : undefined;
            });
            console.log(`[WorkflowSourceModelStorage] viewer live overlay: found=${!!live}${live ? ` in ${live.dir}` : ''}`);
            if (live) {
                this.lastLiveOverlay.set(live.dir, live.json);
                return live.overlay;
            }
            for (const baseOutDir of baseOutDirs) {
                // The run has ended: its live file says so, or is gone. Until the log records the
                // run the loader would find the previous one, so the run's last live overlay
                // stands, finished and with nothing active (what the run's final overlay says
                // of it comes with the record).
                const liveOverlayPath = path.join(baseOutDir, 'run.wf-viewer.live.json');
                const liveJson = await this.readJsonFileMemo(liveOverlayPath);
                const ended = acceptOverlay(liveJson ?? this.lastLiveOverlay.get(baseOutDir), liveOverlayPath);
                if (ended && !(await this.runLogHasRun(path.join(baseOutDir, 'run-log.jsonl'), ended.runId))) {
                    console.log(`[WorkflowSourceModelStorage] viewer live overlay: run ${ended.runId} ended, not yet in the log`);
                    return { ...ended, running: false, active: undefined };
                }
            }
        }
        // The latest run of each folder's log, then the latest of those by the runs' own times. Where
        // the folder's latest line of this view is of a run that left no record (`leftNoRecord`), that
        // run is the folder's latest, shown by its overlay or with none: never the run before it in its
        // place. Otherwise the scan passes over a run without an overlay, as it always has.
        const latestOfFolders: Array<{ overlay: ViewerOverlay | undefined; atMs: number }> = [];
        for (const baseOutDir of baseOutDirs) {
            const runLogPath = path.join(baseOutDir, 'run-log.jsonl');
            const entries = await this.readRunLogEntries(runLogPath);
            let latestOfView = true;
            // Scan from the end (latest run wins).
            for (let i = entries.length - 1; i >= 0; i--) {
                const entry = entries[i] as any;
                const overlay = await readOverlay(entry);
                const noRecord = latestOfView && ofThisView(entry) && await leftNoRecord(entry);
                if (ofThisView(entry)) {
                    latestOfView = false;
                }
                if (overlay || noRecord) {
                    latestOfFolders.push({ overlay, atMs: runLogTime(entry) });
                    break;
                }
            }
        }
        const latestRun = latestOfFolders.length > 0 ? latestOf(latestOfFolders) : undefined;
        if (latestRun) {
            if (!latestRun.overlay) {
                console.log('[WorkflowSourceModelStorage] viewer overlay: the latest run left no record and no overlay');
            }
            return latestRun.overlay;
        }

        // Fallback: scan the workspace for run-log.jsonl (useful when the CLI wrote to a `--out-dir`
        // outside the resolved run-output dirs). Exclude-hardened, capped and memoized so this never
        // becomes a synchronous full-workspace crawl on the load path (see findRunOutputFallbackFiles).
        try {
            const candidatePaths = await this.findRunOutputFallbackFiles('**/run-log.jsonl', vscode);
            const entries: any[] = [];
            for (const candidatePath of candidatePaths) {
                for (const entry of await this.readRunLogEntries(candidatePath)) {
                    const e = entry as any;
                    if (!matchesWorkflowName(e.workflowName) || !matchesSourcePath(e.sourcePath)) {
                        continue;
                    }
                    entries.push(e);
                }
            }

            const latest = pickLatestEntry(entries);
            if (latest) {
                const overlay = await readOverlay(latest);
                if (overlay) {
                    return overlay;
                }
            }
        } catch {
            // ignore
        }

        // Fallback: scan the workspace for live overlays (useful when the CLI wrote to a `--out-dir`).
        // Same exclude-hardened / capped / memoized crawl as the run-log fallback above.
        if (liveGlowEnabled) {
            try {
                const candidatePaths = await this.findRunOutputFallbackFiles('**/run.wf-viewer.live.json', vscode);
                const overlays: Array<{
                    runId: string;
                    outDir: string;
                    running: boolean;
                    edges: Record<string, { lastToken?: unknown }>;
                    sourcePath?: string;
                    workflowName?: string;
                    active?: Array<{ entityInstanceName?: string; entityInstancePath?: string[] }>;
                    startedAt?: string;
                    finishedAt?: string;
                }> = [];
                for (const candidatePath of candidatePaths) {
                    const overlay = await readOverlayFromPath(candidatePath, true);
                    if (!overlay) {
                        continue;
                    }
                    overlays.push(overlay as any);
                }
                if (overlays.length > 0) {
                    const byTime = (value: any): number => {
                        const raw = value?.startedAt ?? value?.finishedAt;
                        const ts = typeof raw === 'string' ? Date.parse(raw) : NaN;
                        return Number.isFinite(ts) ? ts : 0;
                    };
                    overlays.sort((a, b) => byTime(b) - byTime(a));
                    return overlays[0];
                }
            } catch {
                // ignore
            }
        }

        return undefined;
    }

    private async isLiveExecutionGlowEnabled(
        workflowFilePath: string,
        vscodeModule?: typeof import('vscode')
    ): Promise<boolean> {
        const vscode = vscodeModule ?? await import('vscode');
        return vscode.workspace
            .getConfiguration(this.storageOptions?.settingsNamespace ?? '', vscode.Uri.file(workflowFilePath))
            .get<boolean>('liveExecutionGlow', true);
    }

    private async resolveRunOutputDir(workflowFilePath: string, vscode: typeof import('vscode')): Promise<string | undefined> {
        return this.resolveRunOutputFolders(workflowFilePath, vscode).current;
    }

    /** The folder a run of this file goes to, and the one it went to before the product named a base (`run-output-folder.ts`). */
    private resolveRunOutputFolders(workflowFilePath: string, vscode: typeof import('vscode')): { current: string; former?: string } {
        const config = vscode.workspace.getConfiguration(this.storageOptions?.settingsNamespace ?? '', vscode.Uri.file(workflowFilePath));
        // The run driver's rule: the folder a run of this file was written to.
        const key = this.storageOptions?.runOutputDirSettingKey || DEFAULT_RUN_OUTPUT_DIR_SETTING_KEY;
        return runOutputFolders(workflowFilePath, config.get(key), this.storageOptions?.runOutputBase);
    }

    /**
     * The folders the runs of the file and of the hints are read from: the
     * folder each goes to, then each folder a product's base moved them away
     * from, where that one holds runs (a `run-log.jsonl`), so that the runs
     * written before stay listed, after the new ones. Nothing is moved.
     */
    private async resolveRunOutputDirs(
        workflowFilePath: string,
        sourcePathHints: string[],
        vscode: typeof import('vscode')
    ): Promise<string[]> {
        const path = await import('path');
        const fs = await import('fs/promises');
        const candidateFiles = new Set<string>([path.resolve(workflowFilePath)]);
        for (const hint of sourcePathHints) {
            if (typeof hint === 'string' && hint.trim() !== '') {
                candidateFiles.add(path.resolve(hint));
            }
        }

        const outDirs = new Set<string>();
        const formerDirs = new Set<string>();
        for (const candidateFile of candidateFiles) {
            const { current, former } = this.resolveRunOutputFolders(candidateFile, vscode);
            outDirs.add(current);
            if (former !== undefined) {
                formerDirs.add(former);
            }
        }
        for (const former of formerDirs) {
            if (outDirs.has(former)) {
                continue;
            }
            // Runs there: a log, or a run going on (one a terminal started in the file's own folder).
            for (const name of ['run-log.jsonl', 'run.wf-viewer.live.json']) {
                try {
                    if ((await fs.stat(path.join(former, name))).isFile()) {
                        outDirs.add(former);
                        break;
                    }
                } catch {
                    // Not there.
                }
            }
        }

        return [...outDirs];
    }

    /**
     * Read and parse a run-output `run-log.jsonl`, memoized per absolute path and invalidated on any
     * change to the file's `size`/`mtimeMs`. Returns the valid JSON-object entries in file order
     * (blank and unparseable lines dropped), matching what the viewer-overlay, agent-context and
     * run-history scans each used to compute inline. Missing/unreadable logs resolve to an empty
     * array. Callers must treat the returned array as read-only — it is shared across the three
     * consumers and across loads.
     */
    private async readRunLogEntries(runLogPath: string): Promise<ReadonlyArray<Record<string, unknown>>> {
        const fsModule = await import('fs/promises');
        let stat: import('fs').Stats;
        try {
            stat = await fsModule.stat(runLogPath);
        } catch {
            this.runLogEntryCache.delete(runLogPath);
            return [];
        }
        const cached = this.runLogEntryCache.get(runLogPath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return cached.entries;
        }
        let text: string;
        try {
            text = await fsModule.readFile(runLogPath, 'utf-8');
        } catch {
            this.runLogEntryCache.delete(runLogPath);
            return [];
        }
        const entries: Array<Record<string, unknown>> = [];
        for (const line of text.split(/\r?\n/)) {
            if (line.trim() === '') {
                continue;
            }
            let entry: unknown;
            try {
                entry = JSON.parse(line);
            } catch {
                continue;
            }
            if (entry && typeof entry === 'object') {
                entries.push(entry as Record<string, unknown>);
            }
        }
        this.runLogEntryCache.set(runLogPath, { mtimeMs: stat.mtimeMs, size: stat.size, entries });
        return entries;
    }

    /**
     * Run one of the run-output *workspace* fallback file searches, exclude-hardened, capped and
     * memoized per glob for a short TTL. Returns absolute `fsPath`s of the matches (empty on any
     * error). This is the single choke point through which every workspace-wide run-output scan
     * flows: it guarantees the search is bounded ({@link RUN_OUTPUT_FALLBACK_EXCLUDE_GLOB} prunes
     * build/output/VCS/hidden trees, {@link RUN_OUTPUT_FALLBACK_MAX_RESULTS} caps the result set)
     * and that it runs at most once per TTL window ({@link runOutputFallbackCache}) — so a burst of
     * polling reloads, or the viewer + live-overlay fallbacks within one load, share a single crawl
     * instead of re-enumerating the workspace each time.
     */
    private async findRunOutputFallbackFiles(glob: string, vscode: typeof import('vscode')): Promise<string[]> {
        const now = perfNow();
        const cached = this.runOutputFallbackCache.get(glob);
        if (cached && now - cached.at < WorkflowSourceModelStorage.RUN_OUTPUT_FALLBACK_TTL_MS) {
            return cached.paths;
        }
        let paths: string[] = [];
        try {
            const found = await vscode.workspace.findFiles(
                glob,
                RUN_OUTPUT_FALLBACK_EXCLUDE_GLOB,
                RUN_OUTPUT_FALLBACK_MAX_RESULTS
            );
            paths = (found ?? []).map(uri => uri.fsPath);
        } catch {
            paths = [];
        }
        this.runOutputFallbackCache.set(glob, { at: now, paths });
        return paths;
    }

    /**
     * Save the source model back to the Workflow document.
     * This updates the AST and triggers document save.
     */
    async saveSourceModel(action: SaveModelAction): Promise<void> {
        const sourceUri = this.modelState.sourceUri ?? this.getSourceUri(action as any);
        if (!sourceUri) {
            return;
        }

        try {
            const vscode = await import('vscode');
            const textDoc = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceUri));
            await textDoc.save();
        } catch (err) {
            console.warn('[WorkflowSourceModelStorage] Failed to save document for SaveModelAction', err);
        }
    }

    /**
     * Extract sourceUri from RequestModelAction
     */
    private getSourceUri(action: RequestModelAction): string | undefined {
        return action.options?.sourceUri as string | undefined;
    }

}

/** The history's words for a run whose log line says it left no record in its folder. */
export const RUN_LEFT_NO_RECORD = 'left no record';

/**
 * Whether the run of a run log's line left no record in its folder: the line
 * says so (`recordWritten: false`: a runtime that gave up writing it, the line
 * holding what it would have said) and the folder holds none
 * (`run.wf-run.json`). The history and the diagram read a run by its last
 * line. A line without the field, or with it true, wrote its record.
 */
async function leftNoRecord(entry: any): Promise<boolean> {
    if (entry?.recordWritten !== false || typeof entry.outDir !== 'string') {
        return false;
    }
    return fs.stat(path.join(entry.outDir, 'run.wf-run.json')).then(() => false, () => true);
}

/** When a run of a log ended, else started (ms since the epoch), or `NaN` where its entry says neither. */
function runLogTime(entry: any): number {
    const raw = entry?.finishedAt ?? entry?.startedAt;
    return typeof raw === 'string' ? Date.parse(raw) : NaN;
}

/** Of runs each with its time, the latest; on a tie, or where none has a time, the first. */
function latestOf<T extends { atMs: number }>(runs: T[]): T | undefined {
    let latest: T | undefined;
    for (const run of runs) {
        if (latest === undefined || (Number.isFinite(run.atMs) && !(run.atMs <= latest.atMs))) {
            latest = run;
        }
    }
    return latest;
}

/**
 * The entries of several logs, each from its latest run, as one list from the
 * latest run: at each step the latest of the logs' next entries by their own
 * times (`runLogTime`). An entry with no time is taken where its own log has
 * it, and a tie goes to the earlier log (the current folder).
 */
export function mergeByTime<T>(logs: T[][]): T[] {
    const next = logs.map(() => 0);
    const merged: T[] = [];
    for (;;) {
        let pick = -1;
        for (let index = 0; index < logs.length; index++) {
            if (next[index] >= logs[index].length) {
                continue;
            }
            const at = runLogTime(logs[index][next[index]]);
            if (!Number.isFinite(at)) {
                pick = index;
                break;
            }
            if (pick < 0 || at > runLogTime(logs[pick][next[pick]])) {
                pick = index;
            }
        }
        if (pick < 0) {
            return merged;
        }
        merged.push(logs[pick][next[pick]++]);
    }
}
