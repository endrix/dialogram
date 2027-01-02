import type { StorageRuntimeOptions } from '../server/storage-runtime-options';
import { parseBadgesMeta, parseBodyMeta, parseFactsMeta, parseLinesMeta, parseViewsMeta, type UnitBadge } from '../server/graph-load-request-options';
import { BoundaryPortGeometry, estimatePinLabelSize, estimateTextSize, headerHeight, headerLines, headerTextWidth, isBoundaryNodeType, summaryHeight, summaryLines, summaryWidth, portLabelSlot, SymbolGeometry, textColumns, WorkflowDiagramCss, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes, normalizePortSide, portSide, portColumnCentres, portColumnsWidth, portLabelX, portLabelY, portRowOffset, stateSize, ToggleNodeOpenOperation, transitionLabelWidth, transitionLabelsOf, viewCreatesOf, viewEditsOf, type NodeBody, type PortSide, type StateStep, type SelectionLink, type SymbolKind } from '@dialogram/shared';
import { normalizeViewOptionGroups, VIEW_OPTIONS_ARG } from '@dialogram/shared';
import { nodeFamilyName, resolveNodeFamily } from '@dialogram/shared';
import { isBoundaryNodeKind, parseGroupEdits, parseSourceRevisions } from '@dialogram/shared';
import { ProductReadOnlyParameters } from './product-read-only-parameters';
import * as path from 'node:path';
import { findLoopEdges } from './feedback-edges';
import { arrangeGroupRows, framePin, groupLayoutOptions, isGroupRow, rootRankOptions, settleFrames, splitEdgesAtGroups } from './group-edges';
import { URI } from 'vscode-uri';
import { boundaryMargin, bundlePorts, portSideOf, type PortBus, type PortBusState } from './port-bundles';
import { stableNodeId as stableNodeIdOf, stableNodeIds, stablePortNames } from './stable-ids';
import { canOpen, openNodes, openScopeId, startsOpen } from './open-nodes';
import { markInactive, spreadInactive } from './inactive';
import { compressAutomaton, type OpenRuns } from './automaton-compress';
import { listColumns, listRowOf, type ListColumns, type ListMember } from './list-rows';
import { picturePlanOf, pictureRoomOf, typedForPicture, type PictureOptions, type PortTyping } from './node-pictures';
import { NodePictureRule, pictureNameColumnAtMost, takesPictureRoom } from '@dialogram/shared';
import { armMinimum, armPadding, controlFrameGeometry, controlFrameTitle, controlsHolding, elkMinimum, elkPadding, frameLayoutOf, FRAME_PIN_LABEL_CLASS, framePinLabelBox, INWARD_PORT_ARG, inwardFramePorts, pinNameRoom, StructureFrameRule } from './structure-frames';

/** What an openable node's header toggle takes from its start: its ring and a gap. */
const OPEN_TOGGLE_ROOM_PX = 20;
/** The edits a read-only view can still allow (`graph.meta.edits`), of those the platform has. */
const KNOWN_VIEW_EDITS: ReadonlySet<string> = new Set(['transition', 'state']);

export type PyGraphPort = {
    id: string;
    name: string;
    direction: 'in' | 'out';
    type?: string;
    /**
     * The extension of the file the port carries, as its producer says it
     * apart from the type (`.png`, with `type` `File`). Read with the type
     * where a picture's port types are matched (`NodePictureSpec.portTypes`).
     */
    ext?: string;
    role?: string;
    /**
     * `west` or `east`: the producer placing the port with its bundle rather
     * than by its direction (a handshake's `ready` beside its `valid`). Absent,
     * inputs sit west and outputs east.
     */
    side?: string;
    /** The bundle the port belongs to (`s_axis`). */
    group?: string;
    /** On a node drawn as a symbol, the symbol's pins the port is wired to (`symbol-geometry.ts`). */
    pins?: string[];
    width?: number;
    source?: { file?: string; line?: number } | null;
    /** The platform's, never a producer's: this port is a bundle drawn as one (`port-bundles.ts`). */
    bus?: PortBus;
    /** The platform's: the open bundle this port is drawn under. */
    busMember?: string;
    /** The platform's: of a member of an open bundle, the pins its bus is on, the one it is named by first. */
    busPins?: string[];
};

export type PyGraphNode = {
    id: string;
    kind: string;
    label: string;
    type?: string;
    scope: string;
    ports: PyGraphPort[];
    meta?: Record<string, unknown>;
    /** It takes no part in what runs: drawn dimmed, and left out of what is
     *  about a run (`WorkflowDiagramMetadata.INACTIVE`). Only `true` counts. */
    inactive?: boolean;
    /** A few words about it, which its drawing does not say (what could not
     *  be drawn of it): on its hover and in the panel. */
    note?: string;
};

export type PyGraphEdge = {
    id: string;
    from: string;
    to: string;
    scope: string;
    source?: { file?: string; line?: number } | null;
    meta?: Record<string, unknown>;
    /** As a node's: it takes no part in what runs. An edge with an end that
     *  takes none is so whatever it says. */
    inactive?: boolean;
    /** The platform's: the connections this edge between two buses stands for. */
    bus?: { members: string[] };
};

export type PyGraphScope = {
    id: string;
    kind: string;
    /** What a `group` scope shows as its title; the last segment of its id
     *  when absent. */
    label?: string;
    parent?: string | null;
    controlNodeId?: string | null;
    /** The row of a `group` scope nested in a group laid out in rows, as a
     *  node's `meta.row`: a whole number from zero, the first row on top. */
    row?: number;
    /** Where a `group` scope of the root stands along the flow, as a node's
     *  `meta.rank`: a whole number from zero, rank 0 first. With any member
     *  of the root ranked, the root is laid out in ranks (`rootRankOptions`). */
    rank?: number;
    /** `'top'` pins a `group` scope above the rest of the diagram, out of its
     *  flow: what belongs to the whole picture rather than to a place in it
     *  (a legend, the variables a state machine works on); `'left'` pins it
     *  in a column on the left of the diagram. For a group of the root: one
     *  nested in another group stays where it is. */
    pin?: string;
    /** A `group` scope whose members are the rows of a list, one under
     *  another, each its name and its lines in columns the rows share
     *  (list-rows.ts), instead of cards side by side. */
    list?: boolean;
    /** Marks a `group` scope as the one the diagram's flow starts in: the
     *  initial state of a state machine, the first stage of a pipeline. Its
     *  frame gets the mark a statechart gives its initial state, before its
     *  title. It says what the group is, not where it goes: the layout does
     *  not move it. Only `true` counts. */
    initial?: boolean;
    /** The platform's: the key of the open node this group stands for (open-nodes.ts). */
    openNodeKey?: string;
    /** The platform's: that node's open bundles, kept while it is open and they are not drawn. */
    openNodeBundles?: string[];
    /**
     * The platform's: the open node itself, where its frame is that node (one
     * its producer draws open, or whose ports stay on its frame): the frame
     * then carries what the node carries closed.
     */
    openNode?: PyGraphNode;
    /** The frame's title is its producer's words (a line of a source, or the
     *  `meta.inner.title` of the node it opens), drawn as written, where a
     *  group's name is set in capitals. Only `true` counts. */
    titled?: boolean;
    /** `'code'` for a title that is a line of code: as written, in the
     *  editor's code font. */
    titleStyle?: string;
    /** The first characters of `label`, drawn in the colour the editor gives a
     *  keyword. One the label does not begin with is not drawn. */
    titleLead?: string;
    /** More words of `label` drawn in that colour, wherever they stand in it
     *  after `titleLead`: each one word, matched whole. */
    titleKeywords?: string[];
    /** A few words at the right end of the title's band: what the title alone
     *  does not say (a count, why the group is inactive). */
    note?: string;
    /** The title can be edited, and this is the text an edit starts from: a
     *  title may be drawn cut, and begin with a word that is not part of what
     *  is edited (`titleLead`). The edit goes to the producer as
     *  `updateScope`. */
    editTitle?: string;
    /** What the prompt for that text says, in the producer's words (what is
     *  asked, an example); "Edit Title" without it. */
    editTitlePrompt?: string;
    /** What else the producer offers to do to the group, in the order of its
     *  frame's context menu: each an `id` of its own, the `label` the menu
     *  shows and, where a text is needed first, what the prompt for it says
     *  (`ask`). The one chosen goes to the producer as `editScope`. */
    edits?: Array<{ id: string; label: string; ask?: string }>;
    /** The group takes nodes: one made with the palette where it is drawn is
     *  made in it (`createNode` carries its id as `scope`), and a node may be
     *  dragged into it, out of it, and between it and another that says so
     *  (`moveNode`). Only `true` counts. */
    accepts?: boolean;
    /** An edge that crosses the group's border is drawn through it as one
     *  line, its arrowhead at its end alone; otherwise a dot marks where it
     *  crosses. Only `true` counts. */
    edgesThrough?: boolean;
    /** What the group holds takes no part in what runs: the group, the groups
     *  and the nodes in it and their edges are drawn dimmed, its border
     *  dashed, and they are left out of what is about a run
     *  (`WorkflowDiagramMetadata.INACTIVE`). Only `true` counts. */
    inactive?: boolean;
    /** Where a `group` scope is written (lines from one, `endLine` the last
     *  one): "Go to Source" on its frame opens it. */
    source?: { file?: string; line?: number; endLine?: number } | null;
    /** What the producer says of a `group` scope, as of a node: what it
     *  offers on it (`actions`), what is wrong with it in its source
     *  (`diagnostics`, `isErrored`, `errorMessage`), which marks its frame. */
    meta?: Record<string, unknown>;
    /** The platform's: that node's own ports, drawn as pins of its frame (`meta.inner.pins`). */
    pins?: PyGraphPort[];
    /** A `group` scope whose members stand in one column, one under another in
     *  the order given (by `row` where they have one), their left edges on one
     *  line (group-edges.ts): the steps of a sequence, as listed. Only `true`
     *  counts. */
    column?: boolean;
    children?: string[];
    nodes?: string[];
    edges?: string[];
};

export type PyGraph = {
    id: string;
    nodes: PyGraphNode[];
    edges: PyGraphEdge[];
    subgraphs?: PyGraphScope[];
    /** What the producer says of the graph. `sourceRevisions`, by the absolute
     *  path of each file a workflow of the document is written in: the
     *  producer's own word for the version that is drawn, read before the file
     *  is, which an edit that names a group sends back (`expectedRevision`). */
    meta?: Record<string, unknown>;
};

/**
 * A graph document. A location (`source`, `referencedSource`, `authoredSource`
 * on a node, `source` on a port or an edge) may leave out its `file` when it
 * is the graph's own, `graph.meta.file`; see `resolveSourceFiles`.
 */
export type PyGraphDocument = {
    version: string;
    graph: PyGraph;
    partial?: boolean;
    errors?: Array<{ message?: string; file?: string; line?: number; column?: number }>;
    hierarchy?: unknown;
    viewOptions?: unknown;
    /** The last graph that built, kept while the file fails to (`GraphDocument.stale`). */
    stale?: { since: number; error?: { message: string; file?: string; line?: number; column?: number } };
};

export type GModelElement = {
    id: string;
    type: string;
    children?: GModelElement[];
    cssClasses?: string[];
    args?: Record<string, unknown>;
};

export type GNode = GModelElement & {
    position?: { x: number; y: number };
    size?: { width: number; height: number };
    layoutOptions?: Record<string, unknown>;
};

export type GPort = GModelElement & {
    position?: { x: number; y: number };
    size?: { width: number; height: number };
    layoutOptions?: Record<string, unknown>;
};

export type GEdge = GModelElement & {
    sourceId: string;
    targetId: string;
};

export type GGraph = GModelElement & {
    type: typeof WorkflowDiagramTypes.GRAPH;
    /** The graph options the model asks for itself (the root's ranks, `rootRankOptions`). */
    layoutOptions?: Record<string, unknown>;
};

/** True for the element types an edge can actually be attached to. */
function isEdge(element: GModelElement): element is GEdge {
    return (
        typeof (element as GEdge).sourceId === 'string' &&
        typeof (element as GEdge).targetId === 'string'
    );
}

/**
 * Tag the connections on a feedback loop.
 *
 * The graph is walked in `feedback-edges.ts`; this is the part that knows the
 * model. Two jobs: say which node owns each endpoint — an edge attaches to a
 * PORT, and an actor's in and out ports are the same node, so without this
 * every actor in a straight pipeline would look like a loop — and mark the
 * edges the walk names. A loop on one node, and an edge the producer declared,
 * are feedback whichever way they are drawn: they get the class here. Any
 * other edge on a loop is marked `ON_LOOP` with its two ends, and the client
 * gives it the class where it is drawn against the flow.
 *
 * Whether the class is DRAWN differently is the reader's choice, made in the
 * webview with no round trip, because it is a question about looking rather
 * than about the graph (see the palette toggle).
 */
function markFeedbackEdges(children: GModelElement[]): void {
    // A transition of an automaton sends no signal back up a pipeline: an
    // automaton is made of loops, and none of them is feedback. With no edge
    // there is nothing to mark, and the ports are not indexed.
    const edges = children.filter(isEdge).filter(edge => edge.type !== WorkflowDiagramTypes.EDGE_TRANSITION);
    if (edges.length === 0) {
        return;
    }
    /** endpoint id → owning node id, for every port under every node. */
    const ownerByEndpoint = new Map<string, string>();
    /** The endpoints on a node of the unit's boundary. */
    const onBoundary = new Set<string>();
    /** The side of its node each port is on. */
    const sideOf = new Map<string, PortSide>();
    const indexPorts = (element: GModelElement, owner: string | undefined, boundary: boolean): void => {
        if (element.type.startsWith('port')) {
            const args = (element.args ?? {}) as Record<string, unknown>;
            sideOf.set(element.id, portSide({
                absolute: { x: 0, y: 0 },
                direction: args[WorkflowDiagramMetadata.PORT_DIRECTION] as string | undefined,
                side: args[WorkflowDiagramMetadata.PORT_SIDE] as string | undefined,
                type: element.type
            }));
        }
        const isNode = !isEdge(element) && element.type !== WorkflowDiagramTypes.GRAPH;
        const nodeId = isNode ? element.id : owner;
        const isBoundary = isNode ? isBoundaryNodeType(element.type) : boundary;
        if (owner !== undefined) {
            ownerByEndpoint.set(element.id, owner);
            if (boundary) {
                onBoundary.add(element.id);
            }
        }
        for (const child of element.children ?? []) {
            indexPorts(child, nodeId, isBoundary);
        }
    };
    for (const child of children) {
        indexPorts(child, undefined, false);
    }


    // If the producer named any of them, its answer is the whole answer.
    //
    // The derived answer below is a fact about the DRAWING: which edges of a
    // loop the layout draws backwards. That is the right question when nobody
    // knows better, and it is why this is computed at all. But a producer
    // often does know better, because in its own terms the loop has a
    // designated closing element and the shape cannot show which one it is.
    //
    // All-or-nothing, deliberately. Merging the two sets would mark one cycle
    // twice, once where the producer said and once where the drawing ran
    // back, and a reader cannot tell which mark carries meaning.
    const declared = edges.filter(
        edge => edge.args?.[WorkflowDiagramMetadata.DECLARED_FEEDBACK] === true
    );
    const markFeedback = (edge: GEdge): void => {
        edge.cssClasses = [...(edge.cssClasses ?? []), WorkflowDiagramCss.EDGE_FEEDBACK];
        edge.args = { ...(edge.args ?? {}), [WorkflowDiagramMetadata.IS_FEEDBACK]: true };
    };
    if (declared.length > 0) {
        declared.forEach(markFeedback);
        return;
    }
    // A return wire runs against the flow by its ports' places: it leaves a
    // port on the west or enters one on the east, as a handshake's `ready`
    // does. It closes no loop of the network (the layout lays it back, as
    // `isReturnWire` in elk-layout-engine.ts says): with it, every channel's
    // `valid` and `ready` would be a loop, and every `ready` drawn as one.
    const isReturnWire = (edge: GEdge): boolean =>
        sideOf.get(edge.sourceId) === 'WEST' || sideOf.get(edge.targetId) === 'EAST';
    // An endpoint nothing claims is its own node: a boundary port hangs off
    // the graph itself, and calling two of them the same node would invent a
    // loop.
    const asLoop = new Map(edges.filter(edge => !isReturnWire(edge)).map(edge => [edge.id, asLoopEdge(edge, onBoundary)]));
    const ownerOf = ownerOfLoopEnd(ownerByEndpoint);
    const onLoop = findLoopEdges([...asLoop.values()], ownerOf);
    for (const edge of edges) {
        if (!onLoop.has(edge.id)) {
            continue;
        }
        const ends = asLoop.get(edge.id)!;
        if (ownerOf(ends.sourceId) === ownerOf(ends.targetId)) {
            markFeedback(edge);
        } else {
            edge.args = {
                ...(edge.args ?? {}),
                [WorkflowDiagramMetadata.ON_LOOP]: true,
                [WorkflowDiagramMetadata.LOOP_ENDS]: [[edge.sourceId, edge.targetId]]
            };
        }
    }
}

/** What an end on the unit's boundary is suffixed with: one node for what enters it, one for what leaves. */
const INTO_BOUNDARY = '\u0000in';
const OUT_OF_BOUNDARY = '\u0000out';

/**
 * An edge as the loop finder sees it. The unit's boundary is the world
 * outside it, so what enters a boundary node and what leaves it are two
 * nodes there: a closed bus of the unit's ports that a `ready` runs into and
 * a `valid` runs out of closes no loop, as its members do not once it is
 * open.
 */
export function asLoopEdge(edge: GEdge, onBoundary: ReadonlySet<string>): GEdge {
    const out = onBoundary.has(edge.sourceId);
    const into = onBoundary.has(edge.targetId);
    return out || into
        ? { ...edge, sourceId: out ? edge.sourceId + OUT_OF_BOUNDARY : edge.sourceId, targetId: into ? edge.targetId + INTO_BOUNDARY : edge.targetId }
        : edge;
}

/** The node an end of {@link asLoopEdge}'s belongs to: its port's, split at the boundary. */
export function ownerOfLoopEnd(ownerByEndpoint: ReadonlyMap<string, string>): (id: string) => string {
    return id => {
        const suffix = id.endsWith(INTO_BOUNDARY) ? INTO_BOUNDARY : id.endsWith(OUT_OF_BOUNDARY) ? OUT_OF_BOUNDARY : '';
        const endpoint = suffix ? id.slice(0, -suffix.length) : id;
        // An endpoint nothing claims is its own node.
        return (ownerByEndpoint.get(endpoint) ?? endpoint) + suffix;
    };
}

function normalizeNavigationFileUri(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    if (!trimmed) {
        return undefined;
    }

    try {
        const uri = URI.parse(trimmed);
        if (uri.scheme === 'file') {
            return URI.file(path.resolve(uri.fsPath)).toString();
        }
        if (uri.scheme !== '') {
            return uri.toString();
        }
    } catch {
        // Fall through to raw filesystem path handling.
    }

    return URI.file(path.resolve(trimmed)).toString();
}

/** The steps of the run a state stands for (`meta.steps`, automaton-compress.ts), when it stands for one. */
function stepsOf(node: PyGraphNode): StateStep[] | undefined {
    const steps = node.meta?.['steps'];
    if (!Array.isArray(steps) || steps.length === 0) {
        return undefined;
    }
    const valid = steps.filter((step): step is StateStep => typeof step?.action === 'string'
        && typeof step?.count === 'number' && Number.isInteger(step.count) && step.count >= 1);
    return valid.length > 0 ? valid : undefined;
}

/** A state's size: its name, its steps, and room at its right end for the toggle of the run it folds or opens. */
function stateSizeOf(node: PyGraphNode): { width: number; height: number } {
    const size = stateSize(node.label, stepsOf(node));
    return typeof node.meta?.['run'] === 'string'
        ? { width: size.width + WorkflowDiagramConstants.STATE_RUN_TOGGLE_PX, height: size.height }
        : size;
}

/** What of a producer's node its row in a list is made of. */
function listMemberOf(node: PyGraphNode): ListMember {
    return { label: node.label, lines: parseLinesMeta(node.meta?.['lines']) };
}

export class GraphGModelSource {
    /**
     * @param storageOptions the product's runtime options; only the node
     * families are read here, and a caller with none renders every external
     * node in the default family, which is what a product that declares none
     * should get.
     */
    constructor(private readonly storageOptions?: StorageRuntimeOptions) {}

    /**
     * @param options.portBuses which bundles the reader has opened; without
     * it every bundle is drawn closed, as a diagram first opens.
     * @param options.openRuns which runs of an automaton are drawn open, in
     * place of the reader's choices (`portBuses`).
     * @param options.oneNode the document is one node and nothing else, drawn
     * closed (a product's node, `stockNode`): the passes over the edges and
     * the groups of a graph, which have none to work on, are not run. Not
     * taken when the document has an edge or another node, or the reader's
     * choices may open the node.
     * @param options.flowDown with `oneNode`: the flow runs down, and the
     * node's inputs are on its top edge and its outputs on its bottom edge,
     * each named in its body in a column of its own (`NODE_PORT_ROWS`). A
     * symbol, a frame and a state are drawn as ever.
     * @param options.pictures the nodes that show a picture
     * (`storageOptions.nodePictures`, `meta.picture`; node-pictures.ts): each
     * gets the room for it, and nothing else changes. Absent, no node is
     * sized for a picture, whatever its producer says: pictures are off.
     */
    transform(
        doc: PyGraphDocument,
        options?: { portBuses?: PortBusState; openRuns?: OpenRuns; oneNode?: boolean; flowDown?: boolean; pictures?: PictureOptions }
    ): { graph: GGraph } {
        const oneNode = options?.oneNode === true && !options.portBuses
            && doc.graph.nodes.length === 1 && doc.graph.edges.length === 0;
        const flowDown = oneNode && options?.flowDown === true;
        doc = resolveSourceFiles(doc);
        // Where each node is written, for the producer's own edits of it (`nodeAddressOf`).
        const nodesEdited = (doc.graph?.subgraphs ?? []).some(scope =>
            scope.kind === 'group' && (scope.accepts === true || typeof scope.editTitle === 'string' || parseGroupEdits(scope.edits).length > 0));
        // A large automaton's runs folded and the ways into its hubs made stubs
        // (automaton-compress.ts); a run the reader unfolded is kept, as its
        // choice is kept: under the run's id, opened. A caller may say which
        // runs are open itself (`openRuns`: stockAutomaton opens them all).
        doc = compressAutomaton(doc, options?.openRuns ?? {
            has: runId => options?.portBuses?.isExpanded(runId, ToggleNodeOpenOperation.OPEN) ?? false
        });
        // Ids are settled on the producer's nodes. The only nodes bundling adds
        // are buses of the unit's ports, whose ids are their own and in no
        // producer's namespace, so the ids hold for both.
        const stableIds = stableNodeIds(doc.graph.nodes);
        // The product's read-only parameters, read so that a fault of its function leaves
        // a node without them, said once at the end, and never the graph undrawn.
        const productReadOnly = new ProductReadOnlyParameters(this.storageOptions?.readOnlyParameters);
        // The network is named by the producer's nodes: a bus bundling the
        // unit's ports is named after the bundle.
        const producerNodes = doc.graph.nodes;
        // An edge marked `onSelection` is no edge of the diagram (see below):
        // it is taken out before the document is rewritten, so that no bus
        // takes it for one of its wires, and its ends are found afterwards.
        const linkEdges = doc.graph.edges.filter(edge => edge.meta?.['onSelection'] === true);
        if (linkEdges.length > 0) {
            doc = { ...doc, graph: { ...doc.graph, edges: doc.graph.edges.filter(edge => edge.meta?.['onSelection'] !== true) } };
        }
        // A node the reader opened is drawn as the group of what it holds
        // (open-nodes.ts); its inner nodes keep the producer's ids.
        doc = openNodes(doc, options?.portBuses, stableIds);
        doc = bundlePorts(doc, options?.portBuses, stableIds);
        const children: GModelElement[] = [];
        const nodeMap = new Map<string, GNode>();
        const portIdMap = new Map<string, string>();
        const boundaryPortIds = new Set<string>();
        let workflowName: string | undefined;
        let workflowDefinitionSource: { file?: string; line: number } | undefined;
        const scopeNodes = new Map<string, string[]>();
        const scopeMeta = new Map<string, PyGraphScope>();
        const irNodeToStableId = new Map<string, string>();
        /** The states of an automaton, by the producer's ids: what a transition's ends name. */
        const stateIds = new Map<string, string>();
        const removedNodeIds = new Set<string>();
        /** The `if` and loop nodes, given their arms once every node is built. */
        const controlFrames: Array<{ node: PyGraphNode; gnode: GNode }> = [];
        const scopeById = new Map<string, PyGraphScope>();
        const controlBranchPortMap = new Map<string, Map<string, { inId: string; outId: string; inIndex: number; outIndex: number; branch: string }>>();
        for (const scope of doc.graph.subgraphs ?? []) {
            scopeMeta.set(scope.id, scope);
            scopeById.set(scope.id, scope);
        }
        /** The ports of an `if` or a loop that face inward (structure-frames.ts). */
        const inwardPorts = inwardFramePorts(doc);
        /** The `if` and loop nodes with something inside: the others are drawn closed, as nodes (structure-frames.ts). */
        const holding = controlsHolding(doc);
        // The columns each list's rows share, from all its members.
        const listColumnsOf = new Map<string, ListColumns>();
        const rowColumn = estimateTextSize('x', WorkflowDiagramConstants.LIST_ROW_FONT_SIZE_PX).width;
        for (const scope of doc.graph.subgraphs ?? []) {
            if (scope.kind === 'group' && scope.list === true) {
                const members = doc.graph.nodes.filter(node => node.scope === scope.id).map(listMemberOf);
                listColumnsOf.set(scope.id, listColumns(members, textColumns, rowColumn));
            }
        }

        // The types of the output ports wired to each input port, and their
        // extensions, for a node that shows a picture only when what it is
        // given is one (`NodePictureSpec.portTypes`).
        const pictures = options?.pictures;
        const feedingTypes = new Map<string, PortTyping[]>();
        if (pictures) {
            const portTypeOf = new Map<string, PortTyping>();
            for (const node of doc.graph.nodes) {
                for (const port of node.ports ?? []) {
                    portTypeOf.set(port.id, { type: port.type, ext: port.ext });
                }
            }
            for (const edge of doc.graph.edges) {
                const types = feedingTypes.get(edge.to) ?? [];
                const typing = portTypeOf.get(edge.from);
                if (typing) {
                    types.push(typing);
                }
                feedingTypes.set(edge.to, types);
            }
        }

        for (const node of producerNodes) {
            if (!workflowName && (node.kind === 'workflow' || node.kind === 'wf-input' || node.kind === 'wf-output')) {
                workflowName = node.label;
            }
        }
        // A container's frame is its node (open-nodes.ts): the node is built
        // here as it is drawn closed, and not drawn, for the frame to carry
        // what it carries (its place in the source, its fields and facts,
        // its views, what its producer says of it).
        const containers = new Set<PyGraphNode>((doc.graph.subgraphs ?? []).flatMap(scope => scope.openNode ? [scope.openNode] : []));
        const closedOf = new Map<string, GNode>();
        for (const node of [...doc.graph.nodes, ...containers]) {
            const undrawn = containers.has(node);
            if (!workflowDefinitionSource && node.kind === 'workflow') {
                const workflowSource = node.meta?.['source'] as { file?: string; line?: number } | undefined;
                if (typeof workflowSource?.line === 'number' && workflowSource.line > 0) {
                    workflowDefinitionSource = {
                        file: normalizeNavigationFileUri(typeof workflowSource.file === 'string' ? workflowSource.file : undefined),
                        line: workflowSource.line
                    };
                }
            }
            const stableNodeId = stableNodeIdOf(stableIds, node);
            if (node.kind === 'wf-input' || node.kind === 'wf-output') {
                const boundaryNode = this.createBoundaryNode(node, stableNodeId);
                if (node.inactive === true) {
                    markInactive(boundaryNode);
                }
                addNote(boundaryNode, node);
                children.push(boundaryNode);
                irNodeToStableId.set(node.id, boundaryNode.id);
                for (const port of node.ports) {
                    const stablePortId = `${stableNodeId}_port_${port.name ?? 'Port'}`;
                    portIdMap.set(port.id, stablePortId);
                    boundaryPortIds.add(stablePortId);
                }
                continue;
            }
            // A node the producer says is drawn as a symbol (a gate, a mux, a
            // register): its pins in the symbol's order, its size the symbol's.
            const openable = canOpen(node, doc.graph.subgraphs);
            // A node with badges stays a box: they are drawn in the header a
            // symbol has none of.
            // Nor does a node that opens: its toggle is in the header too.
            const symbolKind = node.kind !== 'if' && node.kind !== 'loop' && SymbolGeometry.isKind(node.meta?.['symbol'])
                && !(Array.isArray(node.meta?.['badges']) && (node.meta['badges'] as unknown[]).length > 0)
                && !openable
                ? node.meta['symbol'] as SymbolKind
                : undefined;
            // An open bus's members are drawn under it, inside its rail: ranked
            // with their bus, then by their own pins. A member ranked by its
            // own pin alone left its bus (an `en` member above the `d` bus it
            // is in). A bus is ranked by the pin it is named after, the one
            // most of its members are on first: by all its pins, one member
            // at a mux's select put it there (`pinRank` takes `s` first).
            const bySymbolPin = (ps: PyGraphPort[]): PyGraphPort[] => {
                if (!symbolKind) {
                    return ps;
                }
                // A member's bus, by its group: one bus of a group on a side.
                const busAt = new Map<string, number>();
                ps.forEach((p, k) => {
                    if (p.bus) {
                        busAt.set(p.bus.group, k);
                    }
                });
                return ps.map((p, k) => {
                    const at = p.busMember !== undefined ? busAt.get(p.busMember) ?? k : k;
                    return {
                        p, k, at,
                        rank: SymbolGeometry.pinRank(ps[at].bus ? ps[at].pins?.slice(0, 1) : ps[at].pins),
                        own: at === k ? -1 : SymbolGeometry.pinRank(p.pins)
                    };
                }).sort((a, b) => (a.rank - b.rank) || (a.at - b.at) || (a.own - b.own) || (a.k - b.k)).map(e => e.p);
            };
            // Ports are laid out by SIDE, which is the direction unless the
            // producer placed the port with its bundle (`port.side`).
            const inputs = bySymbolPin(node.ports.filter(p => portSideOf(p) === 'WEST'));
            // An output of an `if` or a loop that only its own members take
            // faces inward, on the left under the inputs (structure-frames.ts).
            const inward = node.ports.filter(p => inwardPorts.has(p.id) && portSideOf(p) === 'EAST');
            const outputs = bySymbolPin(node.ports.filter(p => portSideOf(p) === 'EAST' && !inward.includes(p)));
            // A register's clock is drawn at its wedge, not on a pin row: a
            // port of its own on `clk`. A bus never is, whatever its members
            // are on: it and its members are on the rows, in its rail, and a
            // member on another pin than its bus says which (`clk tick`).
            const clocks = symbolKind
                ? inputs.filter(p => !p.bus && p.busMember === undefined && SymbolGeometry.isClockPin(symbolKind, p.pins))
                : [];
            const rowInputs = clocks.length ? inputs.filter(p => !clocks.includes(p)) : inputs;

            const portW = WorkflowDiagramConstants.PORT_WIDTH_PX;
            const portH = WorkflowDiagramConstants.PORT_HEIGHT_PX;
            const portRowH = portH + WorkflowDiagramConstants.PORT_ROW_VERTICAL_GAP_PX;
            // An `if` or a loop with something inside is a frame round it; one
            // with nothing inside is drawn closed, as a node is
            // (structure-frames.ts).
            const control = node.kind === 'if' || node.kind === 'loop';
            const framed = control && holding.has(node.id);
            const defaultWidth = framed ? StructureFrameRule.MIN_WIDTH_PX : 140;

            // An `if` or a loop has a port in and a port out for each of its
            // arms besides its own (`createControlBranchPorts`), in the rows
            // under its own on each side.
            const branchRows = !framed ? 0 : node.kind === 'if' ? 2 : 1;
            const maxPorts = Math.max(inputs.length + inward.length, outputs.length) + branchRows;

            const labelGap = WorkflowDiagramConstants.PORT_LABEL_GAP_PX;
            const labelPad = WorkflowDiagramConstants.PORT_LABEL_PADDING_PX;
            const centreGap = 12;
            // Each port's label, estimated once: its box, the body it is
            // drawn on, and the label itself are all sized by it.
            const labels = new Map<PyGraphPort, PortLabelEstimate>();
            const labelOf = (p: PyGraphPort): PortLabelEstimate => {
                let known = labels.get(p);
                if (!known) {
                    known = portLabelEstimate(p, symbolKind);
                    labels.set(p, known);
                }
                return known;
            };
            let maxInputLabelW = 0;
            let maxOutputLabelW = 0;
            for (const p of inputs) {
                const w = labelOf(p).boxWidth;
                if (w > maxInputLabelW) maxInputLabelW = w;
            }
            for (const p of outputs) {
                const w = labelOf(p).boxWidth;
                if (w > maxOutputLabelW) maxOutputLabelW = w;
            }
            // The lines a producer puts in the node's middle (`meta.body`,
            // node-body.ts): a column between the inputs' names and the
            // outputs' (under and over them where the flow runs down), in
            // the fixed-width font of a node's lines. The node is wider
            // between its names by them, or taller. A symbol, a frame and a
            // state have no middle for them.
            const bodyLines = symbolKind || node.kind === 'if' || node.kind === 'loop' || node.kind === 'state'
                ? [] : parseBodyMeta(node.meta?.['body']);
            const bodyWidth = bodyLines.length === 0 ? 0
                : estimateTextSize('x', WorkflowDiagramConstants.NODE_LINE_FONT_SIZE_PX).width * Math.max(...bodyLines.map(line => textColumns(line.text)));
            const bodyHeight = bodyLines.length * WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;
            const bodyAsk = bodyLines.length === 0 ? 0 : bodyWidth + 2 * WorkflowDiagramConstants.NODE_LINE_PADDING_PX;
            const inputsInset = portW + labelGap + labelPad + maxInputLabelW;
            const outputsInset = maxOutputLabelW + labelPad + labelGap + portW;
            const labelRequiredWidth = inputsInset + Math.max(centreGap, bodyAsk) + outputsInset;
            // The badges share the header with the name, right-aligned, so
            // the node must be wide enough for both or the badges cover the
            // name's tail. Their widths follow the client's drawing: text at
            // the badge font, padding, a gap between badges.
            const unitBadges = parseBadgesMeta(node.meta?.['badges']) ?? [];
            const isNetworkInstanceNode = this.isNetworkInstanceNode(node);
            // Does this node get an italic type label under it? Mirrors the
            // condition used below when setting `wf:footerTypeLabel`.
            const footerTypeLabel = node.type
                ? (isNetworkInstanceNode ? node.type : (node.type !== node.label ? node.type : undefined))
                : undefined;
            // Reserve the label's band INSIDE the node height. The label is drawn
            // below the body, but leaving it out of the height hid it from
            // everything that reasons about geometry: ELK spaced nodes box to box
            // and could drop a label onto the node beneath, and both routers take
            // these same boxes as obstacles, so a route could cross a label.
            // The client draws the body shorter by the same amount, so nothing
            // changes visually.
            const footerReserve = footerTypeLabel && !symbolKind
                ? WorkflowDiagramConstants.NODE_FOOTER_LABEL_HEIGHT_PX
                : 0;
            // The lines a producer puts in the node: bands across the bottom
            // of its body, which grows by them. A symbol has no body for
            // them; an `if` or a loop is a frame around what it holds, sized
            // by that and drawn by a view of its own.
            const lines = symbolKind || control ? [] : parseLinesMeta(node.meta?.['lines']);
            const linesHeight = lines.length * WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;
            // The font is fixed-width: a line is as wide as its columns.
            const lineColumnWidth = estimateTextSize('x', WorkflowDiagramConstants.NODE_LINE_FONT_SIZE_PX).width;
            const linesWidth = lines.length === 0 ? 0 : 2 * WorkflowDiagramConstants.NODE_LINE_PADDING_PX
                + lineColumnWidth * Math.max(...lines.map(line => textColumns(line.text)));
            // What the header holds besides the name: its padding, the badges,
            // and an openable node's toggle (node-open-toggle.ts) on both
            // sides of the centred name.
            // What the node says (`meta.summary`, node-summary.ts): a
            // paragraph in its body under its ports, in the mark's place. A
            // node with a header of its own; it asks for its width.
            const summaryText = !symbolKind && !control && node.kind !== 'state' && typeof node.meta?.['summary'] === 'string'
                ? node.meta['summary'] as string
                : undefined;
            const summaryAsk = summaryWidth(summaryText);
            const headerChrome = WorkflowDiagramConstants.HEADER_LABEL_EXTRA_WIDTH_PX
                + this.badgesWidth(unitBadges)
                + (openable ? 2 * OPEN_TOGGLE_ROOM_PX : 0);
            // A long name breaks onto lines in its header (header-lines.ts),
            // which grows taller rather than the node wider: a node with a
            // header of its own, not a symbol, a state or a frame. It breaks
            // past the cap, or past the room the node has anyway when its
            // ports or its lines make it wider: a name that fits there on one
            // line stays on one. Unless the producer says otherwise for the
            // node (`meta.headerWrap`) or the product for all of them
            // (`StorageRuntimeOptions.headerWrap`): a name that is code reads
            // as written.
            // The flow runs down (`flowDown`): the inputs on the top edge and
            // the outputs on the bottom one, each in a column as wide as its
            // name, the names in rows in the body: the inputs' under the
            // header, the outputs' over the bottom edge, what the node says
            // and its lines between the two.
            const down = flowDown && !symbolKind && !control && node.kind !== 'state' && maxPorts > 0;
            const columnWidths = down ? [portColumnWidths(inputs, labelOf), portColumnWidths(outputs, labelOf)] : undefined;
            const portsWidth = columnWidths
                ? Math.max(portColumnsWidth(columnWidths[0]), portColumnsWidth(columnWidths[1]))
                : labelRequiredWidth;
            const room = Math.max(defaultWidth, portsWidth, linesWidth, summaryAsk, bodyAsk) - headerChrome;
            const nodeWrap = node.meta?.['headerWrap'];
            const wraps = typeof nodeWrap === 'boolean' ? nodeWrap : this.storageOptions?.headerWrap !== false;
            const nameLines = wraps && !symbolKind && !control && node.kind !== 'state'
                ? headerLines(node.label, Math.max(WorkflowDiagramConstants.HEADER_WRAP_WIDTH_PX, room))
                : [node.label];
            // An `if` says its condition, and a loop what it runs over
            // (`controlSubtitle`): a frame in its title, on one line in its
            // band (`name: condition`), as a container's title says what the
            // container is; drawn closed, on a second line of its header.
            const frameSubtitle = control ? this.controlSubtitle(node) : undefined;
            const headerLabelW = framed
                ? headerTextWidth(controlFrameTitle(node.label, frameSubtitle)) + headerChrome
                : Math.max(...[...nameLines, ...(frameSubtitle ? [frameSubtitle] : [])].map(headerTextWidth)) + headerChrome;
            const headerH = framed ? StructureFrameRule.HEADER_PX : headerHeight(nameLines.length + (frameSubtitle ? 1 : 0));
            // A frame's ports are pins, their names inside it over their
            // wires: the first row keeps room over it for its name.
            const yStart = headerH + WorkflowDiagramConstants.PORT_AREA_PADDING_PX + (framed ? StructureFrameRule.PIN_NAME_PX : 0);
            // The body keeps its height under a taller header, its family's mark with it.
            const minHeight = framed ? 0 : 60 + headerH - WorkflowDiagramConstants.HEADER_HEIGHT_PX;
            // Symmetric padding: PORT_AREA_PADDING_PX above the first port and below the last port.
            // requiredHeight = yStart + maxPorts * portRowH - PORT_ROW_VERTICAL_GAP_PX + PORT_HEIGHT + PORT_AREA_PADDING_PX
            const requiredHeight = yStart + maxPorts * portRowH
                - WorkflowDiagramConstants.PORT_ROW_VERTICAL_GAP_PX
                + WorkflowDiagramConstants.PORT_HEIGHT_PX
                + WorkflowDiagramConstants.PORT_AREA_PADDING_PX;
            // As wide as the label boxes drawn on the body, a bus's inset and
            // a member's rail slot with them.
            const pinNameWidth = (ps: PyGraphPort[]): number => Math.max(0, ...ps.map(p => labelOf(p).boxWidth));
            // Under a symbol, its caption: a register's name; any symbol's the
            // producer gives (`meta.caption`, a library mux's instance name).
            const producerCaption = typeof node.meta?.['caption'] === 'string' && node.meta['caption'] ? node.meta['caption'] as string : undefined;
            const symbolCaption = symbolKind ? producerCaption ?? (symbolKind === 'register' ? node.label : undefined) : undefined;
            const captioned = !!symbolKind && SymbolGeometry.isCaptioned(symbolKind, symbolCaption);
            // A node with lines and no ports (a declaration: a variable and
            // its value, a function and its parameters) has no port area to
            // keep: it is its header and its lines. Or its paragraph.
            const portless = maxPorts === 0 && (lines.length > 0 || summaryAsk > 0 || bodyLines.length > 0) && !control;
            const nodeWidth = Math.max(defaultWidth, portsWidth, headerLabelW, linesWidth, summaryAsk, bodyAsk);
            const summary = summaryText ? summaryLines(summaryText, nodeWidth) : [];
            const portRows = down ? portNameRows(inputs, outputs, labelOf, summary.length > 0 || linesHeight > 0 || bodyLines.length > 0) : undefined;
            const areaPad = WorkflowDiagramConstants.PORT_AREA_PADDING_PX;
            // The node without its paragraph, its lines and its type under
            // it: its header, its ports' rows and its middle.
            const areaHeight = portRows ? headerH + portRows.top + bodyHeight + portRows.bottom
                : portless ? headerH + (bodyLines.length > 0 ? bodyHeight + 2 * areaPad : 0)
                    : bodyLines.length > 0 ? Math.max(minHeight, requiredHeight, headerH + bodyHeight + 2 * areaPad)
                        : summary.length > 0 ? requiredHeight : Math.max(minHeight, requiredHeight);
            // A node that shows a picture (node-pictures.ts): under its header
            // and its ports' rows, over its lines, in the mark's place. Not a
            // symbol, a frame, a state or a row of a list, which have no such
            // place; nor a node whose flow runs down, or that has a paragraph
            // or a middle of its own to show there.
            const picturePlan = pictures && !symbolKind && !control && node.kind !== 'state' && !portRows
                && summary.length === 0 && bodyLines.length === 0
                && !(maxPorts === 0 && listColumnsOf.has(node.scope))
                ? picturePlanOf(node, pictures)
                : undefined;
            // A file it names: a room only for a picture or a video. Its
            // inputs: a room when their types say a picture, or once one has
            // reached them in this session; until then, a candidate the
            // storage looks at after the run's overlay.
            const roomed = picturePlan === undefined ? false
                : picturePlan.path !== undefined ? takesPictureRoom(picturePlan.path, pictures!.facts?.get(picturePlan.path))
                    : typedForPicture(node, picturePlan.portTypes, id => feedingTypes.get(id) ?? []) || (picturePlan.grows === true && pictures!.grown?.has(node.id) === true);
            if (picturePlan && !roomed && picturePlan.grows && picturePlan.inputs && picturePlan.inputs.length > 0) {
                pictures!.candidates?.set(stableNodeId, { key: node.id, inputs: picturePlan.inputs });
            }
            // The picture in the middle, between the column of the inputs'
            // names and the outputs', each column at most a part of the cap
            // (a longer name cut, `cutPortLabel`); each side's ports centred
            // on the middle's height as a group.
            const nameAtMost = picturePlan && roomed
                ? pictureNameColumnAtMost(picturePlan.scale) - (portW + labelGap + labelPad)
                : undefined;
            const nameColumn = (ports: PyGraphPort[], widest: number): number =>
                ports.length === 0 ? NodePictureRule.PADDING_PX : portW + labelGap + labelPad + Math.min(widest, nameAtMost ?? widest);
            const portsHeight = (count: number): number =>
                count === 0 ? 0 : count * portRowH - WorkflowDiagramConstants.PORT_ROW_VERTICAL_GAP_PX + portH;
            const picture = picturePlan && roomed
                ? pictureRoomOf(
                    picturePlan,
                    {
                        top: headerH + areaPad,
                        bottom: areaPad + linesHeight,
                        left: nameColumn(inputs, maxInputLabelW),
                        right: nameColumn(outputs, maxOutputLabelW),
                        minWidth: Math.max(defaultWidth, headerLabelW, linesWidth),
                        middle: Math.max(portsHeight(inputs.length), portsHeight(outputs.length), minHeight - headerH - 2 * areaPad)
                    },
                    pictures!.sizes
                )
                : undefined;
            // Where the first port's row of a side is: in a picture node, the
            // side's dots centred as a group on the middle's height, so that
            // one port's edge arrives at the picture's mid-height; else under
            // the header.
            const portsStart = (east: boolean): number => picture
                ? picture.middle.y + (picture.middle.height - ((east ? outputs.length : inputs.length) - 1) * portRowH - portH) / 2
                : yStart;
            // A frame: its band, its ports' rows, and under them its arms,
            // each as small as an arm with nothing in it (structure-frames.ts):
            // an `if`'s titled, a loop's body the frame's own inside. Its
            // inward ports' names keep their room on its left, before the lane.
            const frame = framed
                ? controlFrameGeometry(nodeWidth, requiredHeight,
                    (doc.graph.subgraphs ?? []).filter(scope => scope.controlNodeId === node.id).map(() => node.kind === 'if'),
                    inward.length > 0 ? pinNameRoom(Math.max(...inward.map(p => labelOf(p).boxWidth)), portW) : undefined)
                : undefined;
            const size = frame
                ? frame.size
                : picture
                ? { width: picture.width, height: picture.height + footerReserve }
                : symbolKind
                ? SymbolGeometry.size(symbolKind, rowInputs.length, outputs.length,
                    symbolKind === 'register' ? SymbolGeometry.registerBodyWidth(pinNameWidth(rowInputs), pinNameWidth(outputs))
                        : symbolKind === 'operator' && typeof node.meta?.['operator'] === 'string'
                            ? SymbolGeometry.operatorBodyWidth(node.meta['operator'] as string) : undefined,
                    captioned)
                : {
                    width: nodeWidth,
                    // The lines are under what the node is without them, so
                    // its ports and its family's mark keep their room. A
                    // paragraph takes the mark's place, under the ports.
                    height: areaHeight + summaryHeight(summary.length) + linesHeight + footerReserve
                };
            // Where each port's column is, on its edge, by its place on it: the columns centred.
            const columnsAt = columnWidths?.map(widths => portColumnCentres(widths, size.width));
            // A state of an automaton is its name in a pill: no header, no
            // ports, no lines; what it has to say is in its transitions.
            const isState = node.kind === 'state';
            // A member of a list is one row: no header, no lines under it, no
            // type under it; its name and its lines in the list's columns
            // (list-rows.ts).
            const columns = !isState && maxPorts === 0 && !symbolKind && !control ? listColumnsOf.get(node.scope) : undefined;
            const listRow = columns ? listRowOf(listMemberOf(node), columns) : undefined;
            const gnode: GNode = {
                id: stableNodeId,
                type: this.nodeType(node),
                children: [],
                cssClasses: this.getNodeCssClasses(node),
                layoutOptions: {
                    'elk.portConstraints': 'FIXED_POS'
                },
                size: isState ? stateSizeOf(node) : columns ? { width: columns.width, height: WorkflowDiagramConstants.LIST_ROW_HEIGHT_PX } : size,
                args: {
                    [WorkflowDiagramMetadata.AST_PATH]: stableNodeId,
                    [WorkflowDiagramMetadata.ENTITY_NAME]: node.label,
                    [WorkflowDiagramMetadata.ENTITY_TYPE]: node.type,
                    'wf:entityInstanceName': node.label,
                    'wf:entityRef': node.type,
                    'wf:nodeKind': node.kind,
                    'wf:scope': node.scope
                }
            };
            if (portRows) {
                gnode.args![WorkflowDiagramMetadata.NODE_PORT_ROWS] = portRows;
            }
            if (picture && !isState && !columns) {
                gnode.args![WorkflowDiagramMetadata.PICTURE_ROOM] = picture.room as any;
            }
            if (listRow) {
                gnode.args![WorkflowDiagramMetadata.LIST_ROW] = listRow as any;
            } else if (lines.length > 0 && !isState) {
                gnode.args![WorkflowDiagramMetadata.NODE_LINES] = lines;
            }
            if (!listRow && summary.length > 0) {
                gnode.args![WorkflowDiagramMetadata.NODE_SUMMARY] = summary;
            }
            if (!listRow && !isState && bodyLines.length > 0) {
                // Under the inputs' names where the flow runs down; else
                // centred in the height of the ports' rows, between the names.
                const nodeBody: NodeBody = portRows
                    ? { lines: bodyLines, top: headerH + portRows.top, left: 0, right: 0, width: bodyWidth }
                    : {
                          lines: bodyLines,
                          top: headerH + (areaHeight - headerH - bodyHeight) / 2,
                          left: maxPorts === 0 ? 0 : inputsInset,
                          right: maxPorts === 0 ? 0 : outputsInset,
                          width: bodyWidth
                      };
                gnode.args![WorkflowDiagramMetadata.NODE_BODY] = nodeBody as any;
            }
            if (isState && node.meta?.['initial'] === true) {
                gnode.args![WorkflowDiagramMetadata.STATE_INITIAL] = true;
            }
            if (isState && typeof node.meta?.['state'] === 'string') {
                gnode.args![WorkflowDiagramMetadata.STATE_NAME] = node.meta['state'] as string;
            }
            if (isState && node.meta?.['unwritten'] === true) {
                gnode.args![WorkflowDiagramMetadata.STATE_UNWRITTEN] = true;
            }
            // The producer lets the reader delete it, in a view that is otherwise read-only.
            if (node.meta?.['delete'] === true) {
                gnode.args![WorkflowDiagramMetadata.VIEW_DELETABLE] = true;
            }
            // The run a state folds, or opens: the toggle it draws folds or unfolds it.
            const run = isState && typeof node.meta?.['run'] === 'string' ? node.meta['run'] as string : undefined;
            if (run) {
                gnode.args![WorkflowDiagramMetadata.STATE_RUN] = run;
                if (node.meta?.['runOpen'] === true) {
                    gnode.args![WorkflowDiagramMetadata.STATE_RUN_OPEN] = true;
                }
            }
            const steps = isState ? stepsOf(node) : undefined;
            if (steps) {
                gnode.args![WorkflowDiagramMetadata.STATE_STEPS] = steps;
                const folded = node.meta?.['folded'];
                if (Array.isArray(folded)) {
                    gnode.args![WorkflowDiagramMetadata.STATE_FOLDED] = folded.filter(name => typeof name === 'string');
                }
            }
            // What the node is one drawing of, for the client to outline the others.
            const sameAs = node.meta?.['sameAs'];
            if (typeof sameAs === 'string' && sameAs.trim() !== '') {
                gnode.args![WorkflowDiagramMetadata.SAME_AS] = sameAs.trim();
            }
            // The row a producer puts a member of a group in.
            const row = node.meta?.['row'];
            if (isGroupRow(row)) {
                gnode.args![WorkflowDiagramMetadata.GROUP_ROW] = row;
            }
            // Its rank along the flow, as a member of the root.
            const rank = node.meta?.['rank'];
            if (isGroupRow(rank)) {
                gnode.args![WorkflowDiagramMetadata.RANK] = rank;
            }
            if (node.inactive === true) {
                markInactive(gnode);
            }
            addNote(gnode, node);
            if (node.meta) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.NODE_META]: node.meta
                };
                // A parameterized network/actor instance carries its factory function
                // name; surface it so definition-parameter edits target the factory
                // (`def make_top(...)`) rather than the network name.
                const nodeFactoryName = node.meta['factoryName'];
                if (typeof nodeFactoryName === 'string' && nodeFactoryName.trim() !== '') {
                    (gnode.args as Record<string, unknown>)[WorkflowDiagramMetadata.NETWORK_FACTORY_NAME] = nodeFactoryName.trim();
                }
                // The name the node navigates as, when that is not its label:
                // the instance name a drill-down puts on the crumb and the
                // outline matches its row against. A producer whose node
                // stands for a unit under another name (a clause drawn in the
                // document that refers to it, say, which drills into the
                // document that holds it) says so here; the label stays what
                // the node is called on the canvas.
                const instanceName = node.meta['instanceName'];
                if (typeof instanceName === 'string' && instanceName.trim() !== '') {
                    (gnode.args as Record<string, unknown>)['wf:entityInstanceName'] = instanceName.trim();
                }
            }
            if (node.kind === 'if' || node.kind === 'loop') {
                gnode.cssClasses = [WorkflowDiagramCss.NODE, WorkflowDiagramCss.NODE_STRUCTURE, node.kind === 'if' ? WorkflowDiagramCss.NODE_STRUCTURE_IF : WorkflowDiagramCss.NODE_STRUCTURE_FOREACH];
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.STRUCTURE_KIND]: node.kind
                };
            }
            if (framed) {
                // What ELK is told is what is drawn: the size the frame is
                // built at, and its arms under its ports' rows. One drawn
                // closed is laid out as any node is.
                gnode.layoutOptions = {
                    'elk.algorithm': 'layered',
                    'elk.direction': 'DOWN',
                    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
                    'elk.nodeSize.constraints': 'MINIMUM_SIZE',
                    'elk.nodeSize.minimum': elkMinimum(frame!.size),
                    'elk.padding': elkPadding(frame!.padding),
                    'elk.spacing.nodeNode': String(StructureFrameRule.ARM_GAP_PX),
                    'elk.portConstraints': 'FIXED_POS'
                };
            }
            if (this.isExternal(node)) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.IS_EXTERNAL_ACTOR]: true
                };
            }
            if (isNetworkInstanceNode) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.IS_NETWORK_INSTANCE]: true
                };
                // Answered by a past run: a view inside it is drawn from that run.
                const recordedRun = (node.meta?.['workflowInstance'] as { run?: unknown } | undefined)?.run;
                if (typeof recordedRun === 'string' && recordedRun.trim() !== '') {
                    gnode.args[WorkflowDiagramMetadata.RECORDED_RUN] = recordedRun.trim();
                }
            }
            gnode.args = { ...(gnode.args ?? {}), [WorkflowDiagramMetadata.GRAPH_NODE_ID]: node.id };
            const writtenAt = nodesEdited ? node.meta?.['source'] : undefined;
            if (writtenAt && typeof writtenAt === 'object') {
                gnode.args[WorkflowDiagramMetadata.GRAPH_NODE_SOURCE] = writtenAt as never;
            }
            if (openable) {
                // It holds a graph of its own: it can be opened in place.
                gnode.args = { ...(gnode.args ?? {}), [WorkflowDiagramMetadata.NODE_OPENABLE]: true };
                if (startsOpen(node)) {
                    // Drawn closed, it was closed by the reader: what the layout file is to keep.
                    gnode.args[WorkflowDiagramMetadata.NODE_STARTS_OPEN] = true;
                }
            }
            const openTarget = this.openTarget(node.meta?.['open']);
            if (openTarget) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.OPEN_TARGET]: openTarget as any
                };
            }
            const unitViews = parseViewsMeta(node.meta?.['views']);
            if (unitViews) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.VIEWS]: unitViews as any
                };
            }
            // Facts are already under `wf:nodeMeta` with the rest of the meta,
            // but the panel reads them from a key of their own, checked here,
            // so a malformed entry is dropped once on the way in rather than
            // defended against by every reader.
            const unitFacts = parseFactsMeta(node.meta?.['facts']);
            if (unitFacts) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.FACTS]: unitFacts as any
                };
            }
            if (node.meta) {
                const annots: Array<{ name: string; arguments?: Array<{ name?: string; value?: string }> }> = [];
                if (node.meta['tool']) annots.push({ name: 'tool' });
                if (node.meta['agent']) annots.push({ name: 'agent' });
                const viewerMeta = node.meta['viewer'];
                if (viewerMeta) {
                    const viewerArgs = this.annotationArgs(viewerMeta);
                    annots.push(viewerArgs.length > 0 ? { name: 'viewer', arguments: viewerArgs } : { name: 'viewer' });
                }
                const extraAnnots = node.meta['annotations'] as Record<string, unknown> | undefined;
                if (extraAnnots) {
                    for (const [name, value] of Object.entries(extraAnnots)) {
                        if (name === 'viewer') {
                            const existingIndex = annots.findIndex(annot => annot.name === 'viewer');
                            const next = { name, arguments: this.annotationArgs(value) };
                            if (existingIndex >= 0) {
                                annots[existingIndex] = next;
                            } else {
                                annots.push(next);
                            }
                        } else if (name === 'streaming' || name === 'pipeline' || name === 'keep') {
                            annots.push({ name });
                        }
                    }
                }
                if (annots.length > 0) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.ENTITY_DEFINITION_ANNOTATIONS]: annots
                    };
                }
                if (node.meta['parameters']) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.ENTITY_PARAMETERS]: node.meta['parameters']
                    };
                }
                if (node.meta['definitionParams']) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.ENTITY_DEFINITION_PARAMETERS]: node.meta['definitionParams']
                    };
                }
                // What the product shows of the node's parameters and keeps out of the panel's edits.
                const shownOnly = productReadOnly.of(node.id, node.meta);
                if (shownOnly.length > 0) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]: shownOnly
                    };
                }
                if (node.meta['definitionAnnotations']) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.ENTITY_DEFINITION_ANNOTATIONS]: node.meta['definitionAnnotations']
                    };
                }
                // Static graph diagnostics use DEDICATED durable classes. The run-overlay cleanup
                // (clearExecutionGlowState) strips the run-execution markers (cal-node-error /
                // IS_ERRORED) on every overlay apply; a graph-export diagnostic is a property of
                // the source, not run state, so it must survive that. Severity drives the color:
                // error → red (a wrong port you typed), warning → amber (e.g. a node shown from
                // source that couldn't be elaborated).
                const { severity: graphSeverity, message: graphDiagMessage } = sourceDiagnosisOf(node.meta);
                if (graphSeverity === 'error' && !gnode.cssClasses?.includes('cal-node-graph-error')) {
                    gnode.cssClasses = [...(gnode.cssClasses ?? []), 'cal-node-graph-error'];
                } else if (graphSeverity === 'warning' && !gnode.cssClasses?.includes('cal-node-graph-warning')) {
                    gnode.cssClasses = [...(gnode.cssClasses ?? []), 'cal-node-graph-warning'];
                }
                if (graphDiagMessage) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        'wf:errorMessage': graphDiagMessage
                    };
                }
                if (!node.meta['definitionAnnotations'] && annots.length > 0) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.ENTITY_DEFINITION_ANNOTATIONS]: annots
                    };
                }
                const sourceMeta = node.meta['source'] as { file?: string; line?: number } | undefined;
                const sourceMetaFile = normalizeNavigationFileUri(sourceMeta?.file);
                if (sourceMetaFile && sourceMeta?.line) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.SOURCE_RANGE]: {
                            start: { line: Math.max(0, sourceMeta.line - 1), character: 0 },
                            end: { line: Math.max(0, sourceMeta.line - 1), character: 0 }
                        },
                        [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: {
                            start: { line: Math.max(0, sourceMeta.line - 1), character: 0 },
                            end: { line: Math.max(0, sourceMeta.line - 1), character: 0 }
                        },
                        [WorkflowDiagramMetadata.REFERENCED_URI]: sourceMetaFile
                    };
                }
                const referencedSourceMeta = node.meta['referencedSource'] as { file?: string; line?: number } | undefined;
                const referencedSourceMetaFile = normalizeNavigationFileUri(referencedSourceMeta?.file);
                if (referencedSourceMetaFile && referencedSourceMeta?.line) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: {
                            start: { line: Math.max(0, referencedSourceMeta.line - 1), character: 0 },
                            end: { line: Math.max(0, referencedSourceMeta.line - 1), character: 0 }
                        },
                        [WorkflowDiagramMetadata.REFERENCED_URI]: referencedSourceMetaFile,
                        // The producer's own answer to "where is this defined".
                        [WorkflowDiagramMetadata.REFERENCED_IS_DEFINITION]: true
                    };
                }
                // Where a person wrote this, when the file on screen is not
                // that file. See `AUTHORED_URI`: it is a third target rather
                // than a competitor to the other two, because a generated
                // diagram needs drill-down to stay in the generated file and
                // still wants "go to source" to reach the source.
                const authoredSourceMeta = node.meta['authoredSource'] as { file?: string; line?: number } | undefined;
                const authoredSourceFile = normalizeNavigationFileUri(authoredSourceMeta?.file);
                if (authoredSourceFile && authoredSourceMeta?.line) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.AUTHORED_URI]: authoredSourceFile,
                        [WorkflowDiagramMetadata.AUTHORED_SOURCE_RANGE]: {
                            start: { line: Math.max(0, authoredSourceMeta.line - 1), character: 0 },
                            end: { line: Math.max(0, authoredSourceMeta.line - 1), character: 0 }
                        }
                    };
                }
                const referencedEntityName = node.meta['referencedEntityName'];
                if (typeof referencedEntityName === 'string' && referencedEntityName.trim() !== '') {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME]: referencedEntityName.trim()
                    };
                }
                if (node.meta['tool']) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.IS_EXTERNAL_ACTOR]: true
                    };
                }
                if (node.meta['agent']) {
                    const agentSpec = node.meta['agent'] as Record<string, unknown>;
                    const normalizedAgentSpec: Record<string, unknown> = { ...agentSpec };
                    if (typeof normalizedAgentSpec['skill'] === 'string') {
                        normalizedAgentSpec['skill'] = this.wfStringLiteral(String(normalizedAgentSpec['skill']));
                    }
                    if (typeof normalizedAgentSpec['claudeAgent'] === 'string') {
                        normalizedAgentSpec['claudeAgent'] = this.wfStringLiteral(String(normalizedAgentSpec['claudeAgent']));
                    }
                    if (typeof normalizedAgentSpec['prompt'] === 'string') {
                        normalizedAgentSpec['prompt'] = this.wfStringLiteral(String(normalizedAgentSpec['prompt']));
                    }
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        'wf:agentSpec': normalizedAgentSpec,
                        [WorkflowDiagramMetadata.IS_EXTERNAL_ACTOR]: true
                    };
                }
                if (node.meta['viewer']) {
                    gnode.args = {
                        ...(gnode.args ?? {}),
                        [WorkflowDiagramMetadata.IS_EXTERNAL_ACTOR]: true
                    };
                }
            }
            if (node.kind === 'if') {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.CONDITION_TEXT]: node.meta?.['condition'] ?? undefined,
                    [WorkflowDiagramMetadata.STRUCTURE_CONDITION]: node.meta?.['condition'] ?? undefined
                };
            }
            if (node.kind === 'loop') {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.STRUCTURE_FOREACH]: node.meta?.['iterable'] ?? undefined
                };
            }
            const headerLabelId = `${stableNodeId}_label_name`;
            const subtitle = this.controlSubtitle(node);
            const headerClasses = this.getHeaderCssClasses(node);
            if (symbolKind) {
                // The symbol is what the reader reads: no header, no type
                // under it; a register's name under its body.
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.SYMBOL]: symbolKind,
                    ...(typeof node.meta?.['operator'] === 'string' ? { [WorkflowDiagramMetadata.SYMBOL_OPERATOR]: node.meta['operator'] } : {}),
                    ...(symbolCaption !== undefined ? { [WorkflowDiagramMetadata.SYMBOL_CAPTION]: symbolCaption } : {})
                };
            } else if (!isState && !listRow) {
                gnode.children!.push(this.createHeaderCompartment(headerLabelId, node.label, subtitle, headerClasses, unitBadges, nameLines));
            }
            if (unitBadges.length > 0) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    [WorkflowDiagramMetadata.BADGES]: unitBadges as any
                };
            }
            const typeLabel = symbolKind || listRow ? undefined : footerTypeLabel;
            if (typeLabel) {
                gnode.args = {
                    ...(gnode.args ?? {}),
                    'wf:footerTypeLabel': typeLabel
                };
            }
            // Two ports of one node can share a name (stable-ids.ts).
            const portNames = stablePortNames(node.ports.filter(p => !p.bus));
            const mkPort = (port: PyGraphPort, side: PortSide, idx: number, inward = false): GPort => {
                // A bus is not one of the node's ports, and a member may be
                // named exactly like its bundle: the ids must not meet.
                const portId = port.bus
                    ? `${stableNodeId}_bus_${port.bus.key}`
                    : `${stableNodeId}_port_${portNames.get(port.id)!}`;
                const direction: 'input' | 'output' = port.direction === 'out' ? 'output' : 'input';
                const east = side === 'EAST';
                // A port sits centred on the node's border, as a group frame's
                // dots sit on the frame. A bus port's box is its larger dot,
                // square, centred on the same row, so its edge still ends on
                // the dot's rim.
                const busR = WorkflowDiagramConstants.PORT_BUS_DOT_RADIUS_PX;
                const boxW = port.bus ? 2 * busR : portW;
                const boxH = port.bus ? 2 * busR : portH;
                // Under a flow that runs down, on the top edge or the bottom
                // edge of the body, the type under it apart.
                const column = columnsAt?.[east ? 1 : 0][idx];
                const bodyBottom = size.height - footerReserve;
                const x = column !== undefined ? column - boxW / 2 : east ? size.width - boxW / 2 : -boxW / 2;
                const symbolBody = symbolKind ? SymbolGeometry.bodyHeight(symbolKind, size.height, captioned) : 0;
                const y = column !== undefined ? (east ? bodyBottom : 0) - boxH / 2 : !symbolKind
                    ? portsStart(east) + idx * portRowH + portRowOffset(boxH)
                    : clocks.includes(port)
                        ? SymbolGeometry.clockY(symbolBody) - boxH / 2
                        : SymbolGeometry.symbolPinY(symbolKind, symbolBody, !east,
                            east ? outputs.length : rowInputs.length, east ? idx : rowInputs.indexOf(port)) - boxH / 2;
                const shownLabel = nameAtMost !== undefined ? cutPortLabel(labelOf(port), nameAtMost) : labelOf(port);
                const { text: labelText, pin: labelPin, size: labelSize, boxWidth: labelBoxWidth } = shownLabel;
                const placed = column === undefined ? side : east ? 'SOUTH' : 'NORTH';
                const gport: GPort = {
                    id: portId,
                    type: direction === 'output' ? WorkflowDiagramTypes.PORT_OUTPUT : WorkflowDiagramTypes.PORT_INPUT,
                    position: { x, y },
                    size: { width: boxW, height: boxH },
                    args: {
                        [WorkflowDiagramMetadata.PORT_NAME]: port.name,
                        [WorkflowDiagramMetadata.PORT_DIRECTION]: direction,
                        [WorkflowDiagramMetadata.PORT_TYPE]: port.type,
                        [WorkflowDiagramMetadata.IS_INPUT_PORT]: direction === 'input',
                        [WorkflowDiagramMetadata.PORT_ROLE]: port.role,
                        // Kept beside the documented key: the property panel and
                        // the port views already read this one.
                        'wf:portRole': port.role,
                        ...(normalizePortSide(port.side) || column !== undefined ? { [WorkflowDiagramMetadata.PORT_SIDE]: placed } : {}),
                        // On the left border, its edges leaving to the right:
                        // its anchor, its hit area and its name's side are an
                        // output's (`cal:portSide` wins over the place).
                        ...(inward ? { [WorkflowDiagramMetadata.PORT_SIDE]: 'EAST', [INWARD_PORT_ARG]: true } : {}),
                        ...(port.group ? { [WorkflowDiagramMetadata.PORT_GROUP]: port.group } : {}),
                        ...busArgsOf(port)
                    },
                    layoutOptions: {
                        'elk.port.side': placed
                    }
                };
                gport.cssClasses = [
                    WorkflowDiagramCss.PORT,
                    direction === 'output' ? WorkflowDiagramCss.PORT_OUTPUT : WorkflowDiagramCss.PORT_INPUT
                ];
                if (port.role === 'control') {
                    gport.cssClasses.push('cal-port-control');
                }
                if (inward) {
                    gport.cssClasses.push('structure-port-inward');
                }
                // A frame's port is a pin of it, drawn as a container's is.
                if (framed) {
                    gport.cssClasses.push(WorkflowDiagramCss.GROUP_FRAME_PIN);
                }
                if (port.bus) {
                    gport.cssClasses.push(WorkflowDiagramCss.PORT_BUS);
                }
                if (port.busMember) {
                    gport.cssClasses.push(WorkflowDiagramCss.PORT_BUS_MEMBER);
                }
                if (symbolKind) {
                    gport.cssClasses.push(WorkflowDiagramCss.SYMBOL_PIN);
                }
                // `control` keeps its established class; every role also gets a
                // derived one. Without this a producer whose ports carry a role
                // this file has never heard of can neither style them nor hide
                // them — and roles are exactly the axis a reader wants to
                // switch off, because wiring present on every element carries
                // no information until the moment it does.
                const portRoleClass = this.derivedCssClass('port-role-', port.role);
                if (portRoleClass) {
                    gport.cssClasses.push(portRoleClass);
                }
                const labelId = `${portId}_label`;
                const label: GModelElement = {
                    id: labelId,
                    type: WorkflowDiagramTypes.LABEL_PORT,
                    text: labelText,
                    cssClasses: [
                        WorkflowDiagramCss.LABEL,
                        'port-label',
                        east || inward ? 'output-port-label' : 'input-port-label',
                        ...(framed ? [FRAME_PIN_LABEL_CLASS] : []),
                        ...(symbolKind && symbolKind !== 'register' ? [WorkflowDiagramCss.SYMBOL_PIN_LABEL_HIDDEN] : []),
                        // Cut to its column in a picture node: the view says it whole in a title.
                        ...(shownLabel !== labelOf(port) ? [PORT_LABEL_CUT_CLASS] : [])
                    ],
                    position: column !== undefined
                        // In its column, in the row under the header or over the bottom edge.
                        ? {
                            x: (boxW - labelBoxWidth) / 2,
                            y: (east ? bodyBottom - WorkflowDiagramConstants.PORT_AREA_PADDING_PX - labelSize.height
                                : headerH + WorkflowDiagramConstants.PORT_AREA_PADDING_PX) - y
                        }
                        : framed
                        // A frame's pin: its name inside the frame, over its
                        // wire, as a container's pin's (an inward port's on
                        // the left, as an input's).
                        ? framePinLabelBox(east && !inward, boxW, boxH, labelBoxWidth, labelSize.height)
                        : {
                            // A symbol's pin names sit inside its body, past the stubs.
                            x: portLabelX(east, boxW, labelBoxWidth, symbolKind ? SymbolGeometry.pinNameGap(boxW) : labelGap),
                            y: portLabelY(boxH, labelSize.height)
                        },
                    size: { width: labelBoxWidth, height: labelSize.height },
                    args: {
                        [WorkflowDiagramMetadata.PORT_ID]: portId,
                        [WorkflowDiagramMetadata.PORT_NAME]: port.name,
                        ...(labelPin ? { [WorkflowDiagramMetadata.PORT_LABEL_PIN]: labelPin } : {}),
                        ...busArgsOf(port),
                        [WorkflowDiagramMetadata.PORT_DIRECTION]: direction,
                        [WorkflowDiagramMetadata.PORT_TYPE]: port.type
                    }
                } as any;
                const portSourceFile = normalizeNavigationFileUri(port.source?.file);
                if (portSourceFile && port.source?.line) {
                    gport.args = {
                        ...(gport.args ?? {}),
                        [WorkflowDiagramMetadata.SOURCE_RANGE]: {
                            start: { line: Math.max(0, port.source.line - 1), character: 0 },
                            end: { line: Math.max(0, port.source.line - 1), character: 0 }
                        },
                        [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: {
                            start: { line: Math.max(0, port.source.line - 1), character: 0 },
                            end: { line: Math.max(0, port.source.line - 1), character: 0 }
                        },
                        [WorkflowDiagramMetadata.REFERENCED_URI]: portSourceFile
                    };
                }
                if (port.role) {
                    label.args = {
                        ...(label.args ?? {}),
                        'wf:portRole': port.role
                    };
                }
                gport.children = [label];
                if (!undrawn) {
                    portIdMap.set(port.id, portId);
                }
                return gport;
            };

            inputs.forEach((p, i) => gnode.children!.push(mkPort(p, 'WEST', i)));
            outputs.forEach((p, i) => gnode.children!.push(mkPort(p, 'EAST', i)));
            // Under the inputs and the arms' ports on the left.
            inward.forEach((p, k) => gnode.children!.push(mkPort(p, 'WEST', inputs.length + branchRows + k, true)));

            if (framed) {
                const branches = this.createControlBranchPorts(node.id, node.kind, inputs.length, outputs.length);
                if (branches.size > 0) {
                    controlBranchPortMap.set(node.id, branches);
                }
                for (const ports of branches.values()) {
                    const inName = `${ports.branch}_in`;
                    const outName = `${ports.branch}_out`;
                    const gport: GPort = {
                        id: ports.inId,
                        type: WorkflowDiagramTypes.PORT_INPUT,
                        position: { x: -portW / 2, y: yStart + ports.inIndex * portRowH },
                        size: { width: portW, height: portH },
                        args: {
                            [WorkflowDiagramMetadata.PORT_NAME]: inName,
                            [WorkflowDiagramMetadata.PORT_DIRECTION]: 'input',
                            [WorkflowDiagramMetadata.STRUCTURE_BRANCH]: ports.branch,
                            'wf:portRole': 'control'
                        },
                        layoutOptions: {
                            'elk.port.side': 'WEST',
                            'elk.port.index': ports.inIndex
                        }
                    };
                    const gportOut: GPort = {
                        id: ports.outId,
                        type: WorkflowDiagramTypes.PORT_OUTPUT,
                        position: { x: size.width - portW / 2, y: yStart + ports.outIndex * portRowH },
                        size: { width: portW, height: portH },
                        args: {
                            [WorkflowDiagramMetadata.PORT_NAME]: outName,
                            [WorkflowDiagramMetadata.PORT_DIRECTION]: 'output',
                            [WorkflowDiagramMetadata.STRUCTURE_BRANCH]: ports.branch,
                            'wf:portRole': 'control'
                        },
                        layoutOptions: {
                            'elk.port.side': 'EAST',
                            'elk.port.index': ports.outIndex
                        }
                    };
                    gport.cssClasses = [WorkflowDiagramCss.PORT, WorkflowDiagramCss.PORT_INPUT, 'cal-port-control', WorkflowDiagramCss.GROUP_FRAME_PIN];
                    gportOut.cssClasses = [WorkflowDiagramCss.PORT, WorkflowDiagramCss.PORT_OUTPUT, 'cal-port-control', WorkflowDiagramCss.GROUP_FRAME_PIN];
                    const inLabelSize = estimateTextSize(inName, WorkflowDiagramConstants.PORT_LABEL_FONT_SIZE_PX);
                    const outLabelSize = estimateTextSize(outName, WorkflowDiagramConstants.PORT_LABEL_FONT_SIZE_PX);
                    gport.children = [
                        {
                            id: `${ports.inId}_label`,
                            type: WorkflowDiagramTypes.LABEL_PORT,
                            text: inName,
                            cssClasses: [WorkflowDiagramCss.LABEL, 'port-label', 'input-port-label', FRAME_PIN_LABEL_CLASS],
                            position: framePinLabelBox(false, portW, portH, inLabelSize.width, inLabelSize.height),
                            size: { width: inLabelSize.width, height: inLabelSize.height },
                            args: {
                                [WorkflowDiagramMetadata.PORT_ID]: ports.inId,
                                [WorkflowDiagramMetadata.PORT_NAME]: inName,
                                [WorkflowDiagramMetadata.PORT_DIRECTION]: 'input'
                            }
                        } as any
                    ];
                    gportOut.children = [
                        {
                            id: `${ports.outId}_label`,
                            type: WorkflowDiagramTypes.LABEL_PORT,
                            text: outName,
                            cssClasses: [WorkflowDiagramCss.LABEL, 'port-label', 'output-port-label', FRAME_PIN_LABEL_CLASS],
                            position: framePinLabelBox(true, portW, portH, outLabelSize.width, outLabelSize.height),
                            size: { width: outLabelSize.width, height: outLabelSize.height },
                            args: {
                                [WorkflowDiagramMetadata.PORT_ID]: ports.outId,
                                [WorkflowDiagramMetadata.PORT_NAME]: outName,
                                [WorkflowDiagramMetadata.PORT_DIRECTION]: 'output'
                            }
                        } as any
                    ];
                    gnode.children!.push(gport, gportOut);
                }
            }
            if (undrawn) {
                closedOf.set(node.id, gnode);
                continue;
            }
            nodeMap.set(stableNodeId, gnode);
            irNodeToStableId.set(node.id, stableNodeId);
            if (isState) {
                stateIds.set(node.id, stableNodeId);
            }
            children.push(gnode);
            if (node.scope) {
                const list = scopeNodes.get(node.scope) ?? [];
                list.push(stableNodeId);
                scopeNodes.set(node.scope, list);
            }

            if (framed) {
                controlFrames.push({ node, gnode });
            }
        }

        // The arms of each `if` and loop, once every node is built: a member
        // the producer lists after its control node was not built yet when
        // the control node was, and was left outside its frame.
        for (const { node, gnode } of controlFrames) {
            const controlScopeIds: string[] = [];
            for (const scope of doc.graph.subgraphs ?? []) {
                if (scope.controlNodeId === node.id) {
                    controlScopeIds.push(scope.id);
                }
            }
            const ordered = this.orderControlScopes(controlScopeIds, scopeMeta);
            // An `if`'s arms are titled frames inside it; a loop's body is the
            // loop's frame's own inside, with no title of its own.
            const titled = node.kind === 'if';
            const arm = armMinimum(gnode.size?.width ?? StructureFrameRule.MIN_WIDTH_PX, frameLayoutOf(gnode)!.padding, titled);
            const branches = ordered.map(id => this.createScopeNode(id, scopeMeta, scopeNodes, irNodeToStableId, nodeMap, removedNodeIds, arm, titled));
            gnode.children!.push(...branches);
        }

        // A scope of kind `group` is a labelled container of the nodes that
        // declare it or that it lists, nested under its parent when that is a
        // group too. The members are untouched: the container only says they
        // belong together, and the layout keeps them together. What the group
        // is (a layer, a domain, a stage) is the producer's business and shows
        // only in its label; the control-flow containers above keep their own
        // kinds and never come through here.
        const groupScopes = (doc.graph.subgraphs ?? []).filter(scope => scope.kind === 'group' && !scope.controlNodeId);
        /** The group frames, by their id in the model. */
        const groupNodeByModelId = new Map<string, GNode>();
        if (groupScopes.length > 0) {
            const groupNodes = new Map<string, GNode>();
            for (const scope of groupScopes) {
                const group = this.createGroupNode(scope, scopeNodes, irNodeToStableId, nodeMap, removedNodeIds, portIdMap,
                    scope.openNode ? closedOf.get(scope.openNode.id) : undefined);
                groupNodes.set(scope.id, group);
                groupNodeByModelId.set(group.id, group);
            }
            // A group whose parent chain leads back to itself has no parent
            // worth the name; it sits at the root, as a group with no parent
            // does. Without the check two groups that name each other would
            // vanish from the model, each inside the other.
            const parentOf = (scope: PyGraphScope): GNode | undefined => {
                const seen = new Set<string>([scope.id]);
                let current: PyGraphScope | undefined = scope;
                while (current?.parent && groupNodes.has(current.parent)) {
                    if (seen.has(current.parent)) {
                        return undefined;
                    }
                    seen.add(current.parent);
                    current = groupScopes.find(candidate => candidate.id === current!.parent);
                }
                return scope.parent ? groupNodes.get(scope.parent) : undefined;
            };
            for (const scope of groupScopes) {
                const group = groupNodes.get(scope.id)!;
                const parent = parentOf(scope);
                if (parent && parent !== group) {
                    // Only a group of the root is pinned: the band is above
                    // the whole diagram, not above the inside of a group.
                    delete group.args?.[WorkflowDiagramMetadata.GROUP_PIN];
                    parent.children!.push(group);
                } else {
                    children.push(group);
                }
            }
        }

        // An edge may name a group as an end: it ends on the group's frame
        // (`group-edges.ts` gives it a place there).
        const groupEnd = (raw: string): string | undefined =>
            groupScopes.some(scope => scope.id === raw) ? `scope:${raw}` : undefined;
        // An edge marked `onSelection` is no edge of the diagram: it is drawn
        // by the client, between two nodes, only while one of them is
        // selected. It takes no part in the layout and crosses no frame. Its
        // ends name nodes; a port names its node, a group scope its group.
        // The node is the producer's: where the platform draws it as
        // something else, the link ends there (the frame of a node opened in
        // place, the bus a port of the unit is folded into).
        const selectionLinks: SelectionLink[] = [];
        if (linkEdges.length > 0) {
            const producerNodeOfPort = new Map<string, PyGraphNode>();
            const producerNodeById = new Map<string, PyGraphNode>();
            for (const node of producerNodes) {
                producerNodeById.set(node.id, node);
                for (const port of node.ports ?? []) {
                    producerNodeOfPort.set(port.id, node);
                }
            }
            const busOfMember = new Map<string, string>();
            for (const node of doc.graph.nodes) {
                const members = node.meta?.['busMembers'];
                for (const member of Array.isArray(members) ? members : []) {
                    busOfMember.set(String(member), node.id);
                }
            }
            // A transition of an automaton is an end too (what its action works
            // with), and one folded into a run is that run's state.
            const stateNodeIds = new Set(doc.graph.nodes.filter(node => node.kind === 'state').map(node => node.id));
            const transitionEnds = new Map<string, string>();
            for (const edge of doc.graph.edges) {
                if (stateNodeIds.has(edge.from) && stateNodeIds.has(edge.to)) {
                    transitionEnds.set(edge.id, edge.id);
                }
            }
            for (const node of doc.graph.nodes) {
                const folded = node.meta?.['foldedTransitions'];
                const fold = irNodeToStableId.get(node.id);
                for (const id of Array.isArray(folded) && fold ? folded : []) {
                    transitionEnds.set(String(id), fold!);
                }
            }
            const linkEnd = (raw: string): string | undefined => {
                const transition = transitionEnds.get(raw);
                if (transition) {
                    return transition;
                }
                const node = producerNodeById.get(raw) ?? producerNodeOfPort.get(raw);
                if (!node) {
                    return groupEnd(raw);
                }
                return irNodeToStableId.get(node.id)
                    ?? groupEnd(openScopeId(node.id))
                    ?? irNodeToStableId.get(busOfMember.get(stableNodeIdOf(stableIds, node)) ?? '');
            };
            // A frame and what is in it are not two ends: an edge between
            // them is the frame's loop, and a link would run through the node.
            const holds = (holder: string, id: string): boolean => {
                const inside = (element: GModelElement | undefined): boolean =>
                    (element?.children ?? []).some(child => child.id === id || inside(child));
                return inside(groupNodeByModelId.get(holder));
            };
            // Two links of a run's steps to one thing are one link of the run,
            // both ways when either is.
            const said = new Map<string, SelectionLink>();
            for (const edge of linkEdges) {
                const from = linkEnd(edge.from);
                const to = linkEnd(edge.to);
                if (!from || !to || from === to || holds(from, to) || holds(to, from)) {
                    continue;
                }
                // Only the steps of a run are merged: two links a producer drew
                // between the same two ends stay two, drawn side by side.
                const folded = (raw: string): boolean => (transitionEnds.get(raw) ?? raw) !== raw;
                const key = folded(edge.from) || folded(edge.to)
                    ? `${from}\u0000${to}\u0000${String(edge.meta!['role'] ?? '')}`
                    : `\u0000${edge.id}`;
                const before = said.get(key);
                if (before) {
                    if (edge.meta!['bidirectional'] === true) {
                        before.bidirectional = true;
                    }
                    continue;
                }
                const role = edge.meta!['role'];
                const label = edge.meta!['label'];
                const link: SelectionLink = {
                    id: edge.id,
                    from,
                    to,
                    ...(typeof role === 'string' && this.derivedCssClass('', role) ? { role } : {}),
                    ...(typeof label === 'string' && label.trim() !== '' ? { label: label.trim() } : {}),
                    ...(edge.meta!['bidirectional'] === true ? { bidirectional: true } : {})
                };
                said.set(key, link);
                selectionLinks.push(link);
            }
        }
        // (A container's ports are its frame's pins: an edge on one names the node, as it did closed.)
        const portOwners = portOwnersOf([...doc.graph.nodes, ...containers]);
        for (const edge of doc.graph.edges) {
            const scope = scopeById.get(edge.scope);
            const branch = this.scopeLabel(scope?.kind ?? '');
            const controlNodeId = scope?.controlNodeId ?? undefined;

            let sourceId = stateIds.get(edge.from) ?? portIdMap.get(edge.from) ?? groupEnd(edge.from) ?? this._edgePortId(edge.from);
            let targetId = stateIds.get(edge.to) ?? portIdMap.get(edge.to) ?? groupEnd(edge.to) ?? this._edgePortId(edge.to);

            const rawEdgeInfo = this.parseEdgeEndpoints(edge, portOwners, doc.graph.nodes);
            // Boundary ports are addressed through node-based IDs in the IR, which makes
            // parseEndpoint read the boundary label as an entity name unless we normalize it here.
            const edgeInfo = rawEdgeInfo
                ? {
                    ...rawEdgeInfo,
                    ...(boundaryPortIds.has(sourceId) ? { from: 'boundary' } : {}),
                    ...(boundaryPortIds.has(targetId) ? { to: 'boundary' } : {})
                }
                : undefined;

            if (controlNodeId && branch) {
                const branchPorts = controlBranchPortMap.get(controlNodeId);
                if (branchPorts) {
                    const branchPort = branchPorts.get(branch);
                    if (branchPort) {
                        if (edge.from === `port:${controlNodeId}:out`) {
                            sourceId = branchPort.outId;
                        }
                        if (edge.to === `port:${controlNodeId}:out`) {
                            targetId = branchPort.outId;
                        }
                        if (edge.from === `port:${controlNodeId}:iter`) {
                            sourceId = branchPort.inId;
                        }
                    }
                }
            }
            const gedge: GEdge = {
                id: edge.id,
                type: WorkflowDiagramTypes.EDGE_CONNECTION,
                sourceId: sourceId,
                targetId: targetId,
                args: {
                    [WorkflowDiagramMetadata.AST_PATH]: edge.id,
                    'wf:scope': edge.scope,
                    ...(branch ? { [WorkflowDiagramMetadata.STRUCTURE_BRANCH]: branch } : {}),
                    ...(edgeInfo?.from ? { 'wf:from': edgeInfo.from } : {}),
                    ...(edgeInfo?.to ? { 'wf:to': edgeInfo.to } : {}),
                    ...(edgeInfo?.outPort ? { 'wf:outPort': edgeInfo.outPort } : {}),
                    ...(edgeInfo?.inPort ? { 'wf:inPort': edgeInfo.inPort } : {}),
                    ...(edgeInfo?.outPort ? { [WorkflowDiagramMetadata.SOURCE_PORT_NAME]: edgeInfo.outPort } : {}),
                    ...(edgeInfo?.inPort ? { [WorkflowDiagramMetadata.TARGET_PORT_NAME]: edgeInfo.inPort } : {}),
                    ...(normalizeNavigationFileUri(edge.source?.file) && edge.source?.line
                        ? {
                            [WorkflowDiagramMetadata.SOURCE_RANGE]: {
                                start: { line: Math.max(0, edge.source.line - 1), character: 0 },
                                end: { line: Math.max(0, edge.source.line - 1), character: 0 }
                            },
                            [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: {
                                start: { line: Math.max(0, edge.source.line - 1), character: 0 },
                                end: { line: Math.max(0, edge.source.line - 1), character: 0 }
                            },
                            [WorkflowDiagramMetadata.REFERENCED_URI]: normalizeNavigationFileUri(edge.source?.file)
                        }
                        : {})
                }
            };
            // Mark edges the model source flagged (bad direction / type mismatch / cross-scope) so they
            // render red with the message on hover, mirroring the node error treatment.
            if (edge.bus) {
                gedge.cssClasses = [...(gedge.cssClasses ?? []), WorkflowDiagramCss.EDGE_BUS];
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_BUS_MEMBERS] = edge.bus.members.length;
            }
            if (edge.inactive === true) {
                markInactive(gedge);
            }
            const edgeMeta = edge.meta;
            if (edgeMeta && edgeMeta['isErrored'] === true) {
                gedge.cssClasses = [...(gedge.cssClasses ?? []), WorkflowDiagramCss.EDGE_ERROR];
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.IS_ERRORED] = true;
                const edgeErrorMessage = edgeMeta['errorMessage'];
                if (typeof edgeErrorMessage === 'string' && edgeErrorMessage.trim() !== '') {
                    (gedge.args as Record<string, unknown>)['wf:errorMessage'] = edgeErrorMessage.trim();
                }
            }
            // Surface the connection's queue capacity so the property panel can
            // show/edit it on the selected edge. Passed through additively.
            const edgeCapacity = edgeMeta?.['capacity'];
            if (typeof edgeCapacity === 'number' && Number.isFinite(edgeCapacity)) {
                (gedge.args as Record<string, unknown>)['wf:capacity'] = edgeCapacity;
            }
            // What this connection IS, as the producer sees it. A dataflow
            // network can carry several kinds of connection at once — a
            // token-carrying channel, a plain signal, the wiring that clocks
            // the whole thing — and drawn identically they can only be told
            // apart by tracing them. The platform learns none of those words;
            // it derives a hook and lets the profile's stylesheet name them.
            const edgeRoleClass = this.derivedCssClass('edge-role-', edgeMeta?.['role'] as string | undefined);
            if (edgeRoleClass) {
                gedge.cssClasses = [...(gedge.cssClasses ?? []), edgeRoleClass];
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_ROLE] = edgeMeta?.['role'];
            }
            // What the producer has to say about this one connection, beside
            // what it is: `warning` for one that breaks a rule of its own
            // (a refinement running against its layers), as a badge's tone.
            // Kept apart from the role, which edits read.
            const edgeToneClass = this.derivedCssClass('edge-tone-', edgeMeta?.['tone'] as string | undefined);
            if (edgeToneClass) {
                gedge.cssClasses = [...(gedge.cssClasses ?? []), edgeToneClass];
            }
            const edgeWidth = edgeMeta?.['width'];
            if (typeof edgeWidth === 'number' && Number.isFinite(edgeWidth)) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_WIDTH] = edgeWidth;
            }
            const edgeLabel = edgeMeta?.['label'];
            if (typeof edgeLabel === 'string' && edgeLabel.trim() !== '') {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_LABEL] = edgeLabel.trim();
            }
            // The bits of a port a wire is (`fromSlice`, `toSlice`: one operand
            // of a concatenation wired straight to the port): written at that
            // end, as an index is, and always, since the wire alone cannot say it.
            const sliceText = (raw: unknown): string | undefined =>
                typeof raw === 'number' && Number.isFinite(raw) ? String(raw)
                    : typeof raw === 'string' && raw.trim() !== '' ? raw.trim()
                        : undefined;
            const fromSlice = sliceText(edgeMeta?.['fromSlice']);
            const toSlice = sliceText(edgeMeta?.['toSlice']);
            if (fromSlice) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_FROM_INDEX] = fromSlice;
            }
            if (toSlice) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_TO_INDEX] = toSlice;
            }
            if (fromSlice || toSlice) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_SLICE] = true;
            }
            // As the producer's language writes the bits (VHDL's `(7 downto 4)`).
            const fromSliceLabel = fromSlice ? sliceText(edgeMeta?.['fromSliceLabel']) : undefined;
            const toSliceLabel = toSlice ? sliceText(edgeMeta?.['toSliceLabel']) : undefined;
            if (fromSliceLabel) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_FROM_INDEX_LABEL] = fromSliceLabel;
            }
            if (toSliceLabel) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.EDGE_TO_INDEX_LABEL] = toSliceLabel;
            }
            // Producer-declared feedback. Recorded per edge here; whether the
            // document uses declared or derived feedback is decided once, for
            // the whole graph, in `markFeedbackEdges`.
            if (edgeMeta?.['feedback'] === true) {
                (gedge.args as Record<string, unknown>)[WorkflowDiagramMetadata.DECLARED_FEEDBACK] = true;
            }
            // An undirected connection. The no-arrow edge type already existed
            // for structural wiring; this lets a producer ask for it, for a
            // connection that genuinely has no direction to draw.
            if (edgeMeta?.['undirected'] === true) {
                gedge.type = WorkflowDiagramTypes.EDGE_CONNECTION_NO_ARROW;
            }
            // An edge from a state to a state is a transition of an automaton.
            const fromState = stateIds.get(edge.from);
            const toState = stateIds.get(edge.to);
            if (fromState && toState) {
                this.asTransition(gedge, edge, nodeMap.get(fromState)!, nodeMap.get(toState)!);
            }
            children.push(gedge);
        }

        // After the edges exist and before anything is pruned: which of them
        // lie on a loop (the client draws as feedback those that run back).
        // Done over the finished model rather than over the IR because a loop
        // belongs to the NODES, and only the model knows which node owns a
        // port — see `feedback-edges.ts`.
        if (!oneNode) {
            markFeedbackEdges(children);
        }

        // Remove re-parented nodes from root children
        if (removedNodeIds.size > 0) {
            const filtered: GModelElement[] = [];
            for (const child of children) {
                if (removedNodeIds.has(child.id)) {
                    continue;
                }
                filtered.push(child);
            }
            children.length = 0;
            children.push(...filtered);
        }

        // What is in an inactive group takes no part in what runs, nor does an
        // edge that ends there (inactive.ts).
        spreadInactive(children, doc.graph);

        // An edge that enters or leaves a group is cut at the group's frame, so
        // each group can lay out on its own (see `group-edges.ts`). After the
        // loop marking, which the pieces inherit with the whole edge's ends,
        // and once the members sit
        // inside their groups, which decides what each edge crosses.
        if (!oneNode) {
            splitEdgesAtGroups(children);
            // Once the groups are nested and the edges cut: which groups lay out in rows.
            arrangeGroupRows(children);
            // And once every edge is where it ends: the room an open node's frame
            // keeps for its pins and its title, and which pins no edge ends on.
            settleFrames(children);
        }

        // Edges first, so nodes and ports paint over them.
        //
        // SVG has no z-index: what covers what is decided by document order, and
        // that comes straight from this array. Edges were appended last, so a
        // wire crossing a node was drawn ON TOP of it — over the boundary ports'
        // names in particular, since those sit at the ends of the wires that
        // reach them. Moving the edges to the front puts the shapes above the
        // lines, which is also the order the same click resolves in: a wire
        // passing behind a node no longer takes the click.
        //
        // Both groups keep their own relative order, which the feedback-edge
        // marking above and the persisted routes both read by id anyway.
        const isEdge = (child: GModelElement): boolean =>
            typeof child.type === 'string' && child.type.startsWith('edge:');
        const ordered = [...children.filter(isEdge), ...children.filter(child => !isEdge(child))];
        children.length = 0;
        children.push(...ordered);

        const graphArgs: Record<string, unknown> = workflowName
            ? { 'wf:workflowName': workflowName, [WorkflowDiagramMetadata.NETWORK_NAME]: workflowName }
            : {};
        const factoryName = doc.graph.meta?.['factoryName'];
        if (typeof factoryName === 'string' && factoryName.trim() !== '') {
            graphArgs[WorkflowDiagramMetadata.NETWORK_FACTORY_NAME] = factoryName.trim();
        }
        const networkParameters = doc.graph.meta?.['parameters'];
        if (networkParameters !== undefined) {
            graphArgs[WorkflowDiagramMetadata.NETWORK_PARAMETERS] = networkParameters;
        }
        if (selectionLinks.length > 0) {
            graphArgs[WorkflowDiagramMetadata.SELECTION_LINKS] = selectionLinks;
        }
        // The facts of the unit shown, for the root's own panel.
        const graphFacts = parseFactsMeta(doc.graph.meta?.['facts']);
        if (graphFacts) {
            graphArgs[WorkflowDiagramMetadata.FACTS] = graphFacts;
        }
        // The data of the diagram's surface, passed through unread: the
        // product's webview surface is its only reader.
        const surfaceData = doc.graph.meta?.['surface'];
        if (surfaceData !== undefined) {
            graphArgs[WorkflowDiagramMetadata.SURFACE] = surfaceData;
        }
        const sourceRevisions = parseSourceRevisions(doc.graph.meta?.['sourceRevisions']);
        if (sourceRevisions) {
            graphArgs[WorkflowDiagramMetadata.SOURCE_REVISIONS] = sourceRevisions;
        }
        if (doc.graph.meta?.['readOnly'] === true) {
            graphArgs[WorkflowDiagramMetadata.READ_ONLY_VIEW] = true;
            // What can still be edited in it, of the edits the platform knows.
            const edits = viewEditsOf({ [WorkflowDiagramMetadata.VIEW_EDITS]: doc.graph.meta?.['edits'] })
                .filter(edit => KNOWN_VIEW_EDITS.has(edit));
            if (edits.length > 0) {
                graphArgs[WorkflowDiagramMetadata.VIEW_EDITS] = edits;
            }
            // What else can be made in it, as the producer declared it.
            const creates = viewCreatesOf({ [WorkflowDiagramMetadata.VIEW_CREATES]: doc.graph.meta?.['creates'] });
            if (creates.length > 0) {
                graphArgs[WorkflowDiagramMetadata.VIEW_CREATES] = creates;
            }
            const labels = transitionLabelsOf({ [WorkflowDiagramMetadata.TRANSITION_LABELS]: doc.graph.meta?.['transitionLabels'] });
            if (edits.includes('transition') && labels.length > 0) {
                graphArgs[WorkflowDiagramMetadata.TRANSITION_LABELS] = labels.map(({ id, label, description }) =>
                    ({ id, label, ...(typeof description === 'string' && description.trim() !== '' ? { description: description.trim() } : {}) }));
            }
        }
        // The last graph that built, kept while the file fails to build
        // (stale-graph.ts): read-only while it lasts, as an edit would be made
        // to a file it no longer matches, with what the client's bar says.
        const stale = doc.stale as { since?: unknown; error?: { message?: unknown } } | undefined;
        if (stale && typeof stale.since === 'number' && Number.isFinite(stale.since)) {
            graphArgs[WorkflowDiagramMetadata.STALE_SINCE] = stale.since;
            if (stale.error && typeof stale.error.message === 'string' && stale.error.message.trim() !== '') {
                graphArgs[WorkflowDiagramMetadata.STALE_ERROR] = stale.error;
            }
            graphArgs[WorkflowDiagramMetadata.READ_ONLY_VIEW] = true;
            delete graphArgs[WorkflowDiagramMetadata.VIEW_EDITS];
            delete graphArgs[WorkflowDiagramMetadata.VIEW_CREATES];
            delete graphArgs[WorkflowDiagramMetadata.TRANSITION_LABELS];
        }
        if (doc.partial) {
            graphArgs['wf:partial'] = true;
        }
        if (Array.isArray(doc.errors) && doc.errors.length > 0) {
            graphArgs['wf:errors'] = doc.errors;
        }
        // The outline of the hierarchy this view is part of, as JSON: plain
        // data the client renders without laying anything out.
        if (doc.hierarchy && typeof doc.hierarchy === 'object') {
            graphArgs['wf:hierarchy'] = JSON.stringify(doc.hierarchy);
        }
        // What the reader may show and hide, for the palette: plain data too,
        // with the reader's choices for the file already applied by the host.
        const viewOptions = normalizeViewOptionGroups(doc.viewOptions);
        if (viewOptions.length > 0) {
            graphArgs[VIEW_OPTIONS_ARG] = JSON.stringify(viewOptions);
        }
        if (workflowDefinitionSource) {
            const definitionRange = {
                start: { line: Math.max(0, workflowDefinitionSource.line - 1), character: 0 },
                end: { line: Math.max(0, workflowDefinitionSource.line - 1), character: 0 }
            };
            graphArgs['wf:workflowSourceRange'] = definitionRange;
            if (workflowDefinitionSource.file) {
                graphArgs['wf:workflowSourceUri'] = workflowDefinitionSource.file;
            }
        }
        // The root's members in ranks, when the producer ranks any of them.
        const rankOptions = rootRankOptions(children);
        const graph: GGraph = {
            id: doc.graph.id,
            type: WorkflowDiagramTypes.GRAPH,
            children,
            args: Object.keys(graphArgs).length > 0 ? graphArgs : undefined,
            ...(rankOptions ? { layoutOptions: rankOptions } : {})
        };
        productReadOnly.end();
        return { graph };
    }

    private createScopeNode(
        scopeId: string,
        scopeMeta: Map<string, PyGraphScope>,
        scopeNodes: Map<string, string[]>,
        irNodeToStableId: Map<string, string>,
        nodeMap: Map<string, GNode>,
        removedNodeIds: Set<string>,
        minimum: { width: number; height: number },
        titled: boolean
    ): GNode {
        const scope = scopeMeta.get(scopeId);
        const kind = scope?.kind ?? 'scope';
        const name = this.scopeLabel(kind);
        const nodeId = `scope:${scopeId}`;

        const branchType = kind === 'if-then'
            ? WorkflowDiagramTypes.NODE_STRUCTURE_THEN
            : kind === 'if-else'
                ? WorkflowDiagramTypes.NODE_STRUCTURE_ELSE
                : WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH;

        const node: GNode = {
            id: nodeId,
            type: branchType,
            cssClasses: [WorkflowDiagramCss.NODE, WorkflowDiagramCss.NODE_STRUCTURE],
            // Its members under its header band; with none, as wide as its
            // frame holds, and that is the size ELK is told.
            size: { ...minimum },
            layoutOptions: {
                'elk.algorithm': 'layered',
                'elk.direction': 'DOWN',
                'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
                'elk.nodeSize.constraints': 'MINIMUM_SIZE',
                'elk.nodeSize.minimum': elkMinimum(minimum),
                'elk.padding': elkPadding(armPadding(titled)),
                'elk.spacing.nodeNode': String(StructureFrameRule.ARM_SPACING_PX)
            },
            // A titled arm's title is the scope's name, in its band.
            children: titled ? [this.createHeaderCompartment(`${nodeId}_label`, name, undefined, ['header-structure'])] : [],
            args: {
                [WorkflowDiagramMetadata.AST_PATH]: nodeId,
                'wf:scopeId': scopeId,
                [WorkflowDiagramMetadata.STRUCTURE_KIND]: kind,
                [WorkflowDiagramMetadata.STRUCTURE_BRANCH]: name
            }
        };
        if (scope?.inactive === true) {
            markInactive(node);
        }

        const memberIds = scope?.nodes ?? [];
        for (const memberIrId of memberIds) {
            const stableId = irNodeToStableId.get(memberIrId);
            if (!stableId) continue;
            const member = nodeMap.get(stableId);
            // A node two scopes list goes in the first arm built: a node is
            // drawn once, and a model with one element twice does not open.
            if (!member || removedNodeIds.has(stableId)) continue;
            node.children!.push(member);
            removedNodeIds.add(stableId);
        }

        return node;
    }

    /**
     * The container for a `group` scope: its label, its members moved under it
     * (and out of the root, through `removedNodeIds`), laid out on its own,
     * left to right (`groupLayoutOptions`): a group changes where its members
     * sit, and its frame takes edges in on its left side and out on its right.
     */
    private createGroupNode(
        scope: PyGraphScope,
        scopeNodes: Map<string, string[]>,
        irNodeToStableId: Map<string, string>,
        nodeMap: Map<string, GNode>,
        removedNodeIds: Set<string>,
        portIdMap: Map<string, string>,
        closed?: GNode
    ): GNode {
        const nodeId = `scope:${scope.id}`;
        // A label the producer gave is the label, an empty one included: a
        // frame with no title. Only a scope with no label at all is named by
        // its id.
        const label = typeof scope.label === 'string'
            ? scope.label.trim()
            : (scope.id.split(':').pop() || scope.id);
        const node: GNode = {
            id: nodeId,
            type: WorkflowDiagramTypes.NODE_GROUP,
            cssClasses: [WorkflowDiagramCss.NODE, WorkflowDiagramCss.NODE_STRUCTURE, WorkflowDiagramCss.NODE_GROUP],
            layoutOptions: groupLayoutOptions(),
            children: [],
            args: {
                [WorkflowDiagramMetadata.AST_PATH]: nodeId,
                [WorkflowDiagramMetadata.GROUP_SCOPE_ID]: scope.id,
                [WorkflowDiagramMetadata.STRUCTURE_KIND]: 'group',
                [WorkflowDiagramMetadata.GROUP_LABEL]: label,
                // The row this group sits in, inside a group laid out in rows.
                ...(isGroupRow(scope.row) ? { [WorkflowDiagramMetadata.GROUP_ROW]: scope.row } : {}),
                // Its rank along the flow, as a member of the root.
                ...(isGroupRow(scope.rank) ? { [WorkflowDiagramMetadata.RANK]: scope.rank } : {}),
                ...(scope.pin === 'top' || scope.pin === 'left' ? { [WorkflowDiagramMetadata.GROUP_PIN]: scope.pin } : {}),
                ...(scope.list === true ? { [WorkflowDiagramMetadata.GROUP_LIST]: true } : {}),
                ...(scope.column === true ? { [WorkflowDiagramMetadata.GROUP_COLUMN]: true } : {}),
                ...(scope.initial === true ? { [WorkflowDiagramMetadata.GROUP_INITIAL]: true } : {}),
                ...(scope.openNodeKey ? { [WorkflowDiagramMetadata.OPEN_NODE_KEY]: scope.openNodeKey } : {}),
                ...(scope.openNodeBundles ? { [WorkflowDiagramMetadata.OPEN_NODE_BUNDLES]: scope.openNodeBundles } : {})
            }
        };
        // A title that is code is as its source writes it, never in capitals.
        const code = scope.titleStyle === 'code';
        if (scope.titled === true || code) {
            node.cssClasses!.push(WorkflowDiagramCss.GROUP_TITLED);
        }
        if (code) {
            node.cssClasses!.push(WorkflowDiagramCss.GROUP_TITLE_CODE);
        }
        const args = node.args as Record<string, unknown>;
        const lead = typeof scope.titleLead === 'string' ? scope.titleLead.trim() : '';
        if (lead !== '' && label.startsWith(lead)) {
            args[WorkflowDiagramMetadata.GROUP_TITLE_LEAD] = lead;
        }
        const keywords = Array.isArray(scope.titleKeywords) ? scope.titleKeywords.filter(word => typeof word === 'string' && word !== '') : [];
        if (keywords.length > 0) {
            args[WorkflowDiagramMetadata.GROUP_TITLE_KEYWORDS] = keywords;
        }
        // (A frame with no title has no band for a note.)
        const note = typeof scope.note === 'string' ? scope.note.trim() : '';
        if (note !== '' && (label !== '' || scope.openNodeKey)) {
            args[WorkflowDiagramMetadata.GROUP_NOTE] = note;
        }
        // (Nor one to edit it from.)
        if (typeof scope.editTitle === 'string' && label !== '') {
            args[WorkflowDiagramMetadata.GROUP_EDIT_TITLE] = scope.editTitle;
            const prompt = typeof scope.editTitlePrompt === 'string' ? scope.editTitlePrompt.trim() : '';
            if (prompt !== '') {
                args[WorkflowDiagramMetadata.GROUP_EDIT_TITLE_PROMPT] = prompt;
            }
        }
        const edits = scope.openNodeKey ? [] : parseGroupEdits(scope.edits);
        if (edits.length > 0) {
            args[WorkflowDiagramMetadata.GROUP_EDITS] = edits;
        }
        // (What a node opened in place holds is another graph's.)
        if (scope.accepts === true && !scope.openNodeKey) {
            args[WorkflowDiagramMetadata.GROUP_ACCEPTS] = true;
        }
        if (scope.edgesThrough === true && !scope.openNodeKey) {
            args[WorkflowDiagramMetadata.GROUP_EDGES_THROUGH] = true;
        }
        if (!scope.openNodeKey && (code || scope.inactive === true || BLOCK_ARGS.some(key => args[key] !== undefined))) {
            node.cssClasses!.push(WorkflowDiagramCss.GROUP_BLOCK);
        }
        // Where the group is written, and what its producer says of it, as a
        // node has them. Its producer names the place itself: it is opened as
        // it is, and nothing is asked what is defined there.
        const sourceFile = normalizeNavigationFileUri(typeof scope.source?.file === 'string' ? scope.source.file : undefined);
        const sourceRange = lineRangeOf(scope.source);
        if (sourceFile && sourceRange) {
            args[WorkflowDiagramMetadata.REFERENCED_URI] = sourceFile;
            args[WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE] = sourceRange;
            args[WorkflowDiagramMetadata.REFERENCED_IS_DEFINITION] = true;
        }
        if (scope.meta && typeof scope.meta === 'object') {
            args[WorkflowDiagramMetadata.NODE_META] = scope.meta;
            args[WorkflowDiagramMetadata.GRAPH_NODE_ID] = scope.id;
            const { severity, message } = sourceDiagnosisOf(scope.meta);
            if (severity) {
                node.cssClasses!.push(severity === 'error' ? WorkflowDiagramCss.GROUP_SOURCE_ERROR : WorkflowDiagramCss.GROUP_SOURCE_WARNING);
            }
            if (message) {
                args['wf:errorMessage'] = message;
            }
        }
        if (scope.inactive === true) {
            markInactive(node);
        }
        const opened = scope.openNode;
        if (opened) {
            // A container's frame is that node: it carries what the node
            // carries closed (its name and type, its place in the source, its
            // fields, facts and views, what its producer says of it), so it is
            // selected, shown in the panel, edited and gone to as the node is.
            // Its own are the frame's: its key, and the graph it now shows.
            const meta = opened.meta ? { ...opened.meta } : undefined;
            if (meta) {
                delete meta['inner'];
            }
            const carried: Record<string, unknown> = { ...((closed?.args ?? {}) as Record<string, unknown>) };
            delete carried[WorkflowDiagramMetadata.NODE_OPENABLE];
            node.args = {
                [WorkflowDiagramMetadata.ENTITY_NAME]: opened.label,
                [WorkflowDiagramMetadata.ENTITY_TYPE]: opened.type,
                [WorkflowDiagramMetadata.GRAPH_NODE_ID]: opened.id,
                ...carried,
                ...(meta ? { [WorkflowDiagramMetadata.NODE_META]: meta } : {}),
                ...(startsOpen(opened) ? { [WorkflowDiagramMetadata.NODE_STARTS_OPEN]: true } : {}),
                ...node.args
            } as any;
            // An error or a warning in its source marks the frame, not what it holds.
            if (closed?.cssClasses?.includes('cal-node-graph-error')) {
                node.cssClasses!.push(WorkflowDiagramCss.GROUP_SOURCE_ERROR);
            } else if (closed?.cssClasses?.includes('cal-node-graph-warning')) {
                node.cssClasses!.push(WorkflowDiagramCss.GROUP_SOURCE_WARNING);
            }
        }
        for (const pin of scope.pins ?? []) {
            // Its own ports, on the frame: inputs on the left, outputs on the
            // right, each with its name inside the frame (`settleFrames` makes room).
            const pinId = `${nodeId}::pin::${pin.id}`;
            portIdMap.set(pin.id, pinId);
            node.children!.push(framePin(pinId, pin));
        }
        const memberIds = new Set<string>();
        for (const irId of scope.nodes ?? []) {
            const stableId = irNodeToStableId.get(irId);
            if (stableId) {
                memberIds.add(stableId);
            }
        }
        for (const stableId of scopeNodes.get(scope.id) ?? []) {
            memberIds.add(stableId);
        }
        for (const stableId of memberIds) {
            if (removedNodeIds.has(stableId)) {
                continue;
            }
            const member = nodeMap.get(stableId);
            if (!member) {
                continue;
            }
            node.children!.push(member);
            removedNodeIds.add(stableId);
        }
        return node;
    }

    private scopeLabel(kind: string): string {
        if (kind === 'if-then') return 'then';
        if (kind === 'if-else') return 'else';
        if (kind === 'loop-body') return 'loop';
        return kind;
    }

    /**
     * An arm's port in and port out on its frame, in the rows under the
     * frame's own ports (`inputs` and `outputs` of them on each side): on the
     * rows of the frame's own they were drawn over them, name over name.
     */
    private createControlBranchPorts(
        controlNodeId: string,
        kind: string,
        inputs: number,
        outputs: number
    ): Map<string, { inId: string; outId: string; inIndex: number; outIndex: number; branch: string }> {
        const ports = new Map<string, { inId: string; outId: string; inIndex: number; outIndex: number; branch: string }>();
        const branchNames = kind === 'if' ? ['then', 'else'] : ['loop'];
        for (let i = 0; i < branchNames.length; i++) {
            const branch = branchNames[i];
            ports.set(branch, {
                inId: `port_${controlNodeId}_${branch}_in`,
                outId: `port_${controlNodeId}_${branch}_out`,
                inIndex: inputs + i,
                outIndex: outputs + i,
                branch
            });
        }
        return ports;
    }

    /** The room a header's badges take, in the client's drawing: see the
     *  header view, which draws each badge at its text width plus padding,
     *  with a gap before the next. */
    private badgesWidth(badges: readonly UnitBadge[]): number {
        return badges.reduce((total, badge) => total + Math.round(badge.text.length * 5.6) + 10 + 4, 0);
    }

    private createHeaderCompartment(
        id: string,
        text: string,
        subtitle?: string,
        cssClasses?: string[],
        badges: readonly UnitBadge[] = [],
        lines: readonly string[] = [text]
    ): GModelElement {
        const children: GModelElement[] = [
            {
                id: id,
                type: WorkflowDiagramTypes.LABEL_NAME,
                text,
                // The name in the lines the node was sized by, when it breaks.
                ...(lines.length > 1 ? { args: { [WorkflowDiagramMetadata.HEADER_LINES]: [...lines] } } : {})
            } as any
        ];
        if (subtitle && subtitle.trim()) {
            children.push({
                id: `${id}_subtitle`,
                type: WorkflowDiagramTypes.LABEL_TYPE,
                text: subtitle
            } as any);
        }
        // A badge is a label of its own type in the header; the client draws
        // the badge labels as pills on the right and the others as before.
        badges.forEach((badge, index) => {
            children.push({
                id: `${id}_badge_${index}`,
                type: WorkflowDiagramTypes.LABEL_BADGE,
                text: badge.text,
                cssClasses: [`badge-tone-${badge.tone}`]
            } as any);
        });
        const classes = Array.isArray(cssClasses) && cssClasses.length > 0
            ? cssClasses
            : ['header-task'];
        return {
            id: `${id}_header`,
            type: WorkflowDiagramTypes.COMPARTMENT_HEADER,
            cssClasses: ['header-compartment', ...classes],
            children
        };
    }

    private getHeaderCssClasses(node: PyGraphNode): string[] {
        const classes: string[] = [];
        if (node.kind === 'if' || node.kind === 'loop') {
            classes.push('header-structure');
            return classes;
        }
        if (this.isNetworkInstanceNode(node)) {
            classes.push('header-workflow');
        } else if (this.isExternal(node)) {
            classes.push('header-external');
        } else {
            classes.push('header-task');
        }
        const defAnnots = node.meta?.['definitionAnnotations'] as Array<{ name?: string }> | undefined;
        const annots = Array.isArray(defAnnots) ? defAnnots : undefined;
        const family = this.nodeFamilyOf(annots);
        if (family) {
            classes.push(`external-actor-${family}`);
        } else if (this.isExternal(node)) {
            classes.push('external-actor-default');
        }
        return classes;
    }

    /**
     * A styling hook derived from a producer-supplied word.
     *
     * `<value>-node`, `node-role-<value>`, `port-role-<value>`,
     * `edge-role-<value>`, `edge-tone-<value>` — derived rather
     * than enumerated, so a product can style something this file has never
     * heard of. The pattern check is what keeps it from being an injection: the
     * value is interpolated into a class name, so it has to look like one.
     */
    private derivedCssClass(prefix: string, value: string | undefined, suffix = ''): string | undefined {
        if (typeof value !== 'string' || !/^[a-z][a-z0-9-]*$/.test(value)) {
            return undefined;
        }
        return `${prefix}${value}${suffix}`;
    }

    private getNodeCssClasses(node: PyGraphNode): string[] {
        const classes: string[] = [WorkflowDiagramCss.NODE];
        // Emitted for EVERY node, not only external ones.
        //
        // It used to sit inside the external branch below, which quietly made
        // the mechanism useless for any kind that is not external: a producer
        // introducing a kind of its own got a node the platform renders but its
        // own stylesheet cannot select, with nothing to say why. Nothing about
        // the hook ever depended on externality — that was just where the first
        // product happened to need it.
        const kindClass = this.derivedCssClass('', node.kind, '-node');
        if (kindClass) {
            classes.push(kindClass);
        }
        // What the node is to this picture, as the producer sees it, the way
        // `edge-role-<role>` says what a connection is: the clauses a
        // document's diagram is of, say, and the neighbours drawn only so its
        // edges have somewhere to go. Not its kind (a neighbour is a
        // requirement all the same) nor whether it can be opened (the
        // project's own documents can be); the platform derives the hook and
        // the product's stylesheet names it.
        const roleClass = this.derivedCssClass('node-role-', node.meta?.['role'] as string | undefined);
        if (roleClass) {
            classes.push(roleClass);
        }
        const defAnnots = node.meta?.['definitionAnnotations'] as Array<{ name?: string }> | undefined;
        const family = this.nodeFamilyOf(Array.isArray(defAnnots) ? defAnnots : undefined);
        if (this.isNetworkInstanceNode(node)) {
            classes.push(WorkflowDiagramCss.NODE_NETWORK, 'network-node');
            // A subgraph can be in a product's family too — one the product
            // draws differently from the rest, say — and without the class its
            // stylesheet has nothing to select it by. No default class here:
            // an unannotated network is the platform's own, already styled.
            if (family) {
                classes.push(`external-actor-${family}`);
            }
        } else if (this.isExternal(node)) {
            classes.push(WorkflowDiagramCss.NODE_EXTERNAL_ACTOR, 'external-actor-node');
            classes.push(family ? `external-actor-${family}` : 'external-actor-default');
        } else {
            classes.push(WorkflowDiagramCss.NODE_ACTOR, 'actor-node');
            // A plain node in a family is selected the same way. The class used
            // to reach only its header compartment, where neither the family's
            // header rule (`.actor-node.external-actor-<name> …`) nor its
            // watermark rule (`.external-actor-<name> .node-icon-<name>`) looks,
            // so every plain node kept the task amber whatever its family.
            if (family) {
                classes.push(`external-actor-${family}`);
            }
        }
        return classes;
    }

    /**
     * `meta.open`, the file a double-click on the node opens: `{ file, line? }`
     * with a 1-based line, as every location in a graph document. Anything else
     * is ignored rather than half-mapped.
     */
    private openTarget(value: unknown): { uri: string; line?: number } | undefined {
        if (!value || typeof value !== 'object') {
            return undefined;
        }
        const { file, line } = value as { file?: unknown; line?: unknown };
        const uri = typeof file === 'string' ? normalizeNavigationFileUri(file) : undefined;
        if (!uri) {
            return undefined;
        }
        return typeof line === 'number' && Number.isInteger(line) && line > 0 ? { uri, line } : { uri };
    }

    private controlSubtitle(node: PyGraphNode): string | undefined {
        if (node.kind === 'if') {
            const cond = node.meta?.['condition'];
            return cond ? String(cond) : undefined;
        }
        if (node.kind === 'loop') {
            const iterable = node.meta?.['iterable'];
            return iterable ? String(iterable) : undefined;
        }
        return undefined;
    }

    private annotationArgs(value: unknown): Array<{ name?: string; value?: string }> {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const result: Array<{ name?: string; value?: string }> = [];
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
                result.push({ name: String(k), value: this.annotationArgValue(v) });
            }
            return result;
        }
        if (typeof value === 'string') {
            return [{ value }];
        }
        if (typeof value === 'boolean') {
            return [{ value: value ? 'true' : 'false' }];
        }
        return [];
    }

    private annotationArgValue(value: unknown): string {
        if (Array.isArray(value) || (value && typeof value === 'object')) {
            return JSON.stringify(value);
        }
        return String(value);
    }

    private wfStringLiteral(value: string): string {
        const escaped = String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
        return `"${escaped}"`;
    }

    private createBoundaryNode(node: PyGraphNode, stableNodeId: string): GNode {
        const port = node.ports[0];
        const isInput = node.kind === 'wf-input';
        // Which margin the node sits in. By its direction, unless the producer
        // placed it with its bundle (`meta.side`): an output `ready` belongs
        // beside the input `valid` and `data` it answers. Then the glyph faces
        // the other way and the port sits on the other edge.
        const margin: PortSide = boundaryMargin(node);
        const mirrored = margin !== (isInput ? 'WEST' : 'EAST');
        const facesEast = margin === 'WEST';
        // One row tall now, not a 50px box — the port is a symbol on the wire's
        // axis rather than a container. Width stays fixed across every boundary
        // node so their inner edges, and therefore their glyphs, line up in a
        // column whatever ELK does with alignment inside the layer; the text
        // runs outward from that edge into the margin, where overflow is
        // harmless. See BoundaryPortGeometry.
        const size = { width: 120, height: BoundaryPortGeometry.ROW_PITCH_PX };
        const glyph = {
            width: BoundaryPortGeometry.glyphWidth(isInput),
            height: BoundaryPortGeometry.SOURCE_ARROW.height
        };
        const portId = `${stableNodeId}_port_${port?.name ?? 'Port'}`;
        // A bundle of the unit's ports drawn as one boundary node (port-bundles.ts)
        // carries the args an instance's bus port does, so the toggle and its
        // saved state work the same way.
        const busArgs = busArgsOf(port);
        const p: GPort = {
            id: portId,
            type: isInput ? WorkflowDiagramTypes.PORT_OUTPUT : WorkflowDiagramTypes.PORT_INPUT,
            cssClasses: [WorkflowDiagramCss.PORT],
            // Sits exactly where the client draws the glyph, so the anchor the
            // routers compute lands on the arrow's tip: an input's arrow ends at
            // the node's right edge, an output's begins at its left edge. The y
            // puts the anchor on the axis — the NAME's line, not the node's
            // centre, which is what used to run the wire between the two lines.
            position: {
                x: facesEast ? size.width - glyph.width : 0,
                y: BoundaryPortGeometry.AXIS_Y_PX - glyph.height / 2
            },
            size: glyph,
            args: {
                [WorkflowDiagramMetadata.PORT_NAME]: port?.name ?? '',
                [WorkflowDiagramMetadata.PORT_DIRECTION]: isInput ? 'output' : 'input',
                ...(mirrored ? { [WorkflowDiagramMetadata.PORT_SIDE]: facesEast ? 'EAST' : 'WEST' } : {}),
                ...(port?.group ? { [WorkflowDiagramMetadata.PORT_GROUP]: port.group } : {}),
                ...busArgs
            },
            layoutOptions: { 'elk.port.side': facesEast ? 'EAST' : 'WEST' }
        };

        // A bundle of the unit's ports drawn as one says what it holds where
        // a port says its type.
        const typeText = port?.bus ? `${port.bus.members} ports` : port?.type ?? '';
        // Where this port is declared, so "Go to Source" works on a boundary node
        // the way it already does on every other node. It was never wired at
        // all: the boundary node took `name` and `type` off its port and read
        // nothing else.
        //
        // Two places carry it, and BOTH are checked because the products differ
        // on which they fill in. `node.meta.source` is the established one —
        // every entity node above resolves its navigation from exactly that, so
        // a backend already emitting node source needs no change at all.
        // `port.source` is the typed field the schema declares on a port, used
        // by an entity's ports in `mkPort`. Preferring meta means a boundary node
        // behaves like its neighbours; falling back to the port keeps faith with
        // the declared schema.
        //
        // NOTE this reaches the PORT's declaration, not its type's definition —
        // navigating to where a type is defined needs a field the schema does
        // not have. See docs/proposals/structured-port-types.md.
        const boundaryMetaSource = node.meta?.['source'] as { file?: string; line?: number } | undefined;
        const boundarySource = boundaryMetaSource?.file && boundaryMetaSource?.line
            ? boundaryMetaSource
            : port?.source ?? undefined;
        const boundarySourceFile = normalizeNavigationFileUri(boundarySource?.file);
        const boundarySourceLine = boundarySource?.line;
        const boundaryNavigation = boundarySourceFile && boundarySourceLine
            ? (() => {
                const at = {
                    start: { line: Math.max(0, boundarySourceLine - 1), character: 0 },
                    end: { line: Math.max(0, boundarySourceLine - 1), character: 0 }
                };
                return {
                    [WorkflowDiagramMetadata.SOURCE_RANGE]: at,
                    [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: at,
                    [WorkflowDiagramMetadata.REFERENCED_URI]: boundarySourceFile
                };
            })()
            : {};
        return {
            id: stableNodeId,
            type: isInput ? WorkflowDiagramTypes.NODE_BOUNDARY_INPUT : WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT,
            cssClasses: [WorkflowDiagramCss.NODE_BOUNDARY, isInput ? WorkflowDiagramCss.NODE_BOUNDARY_INPUT : WorkflowDiagramCss.NODE_BOUNDARY_OUTPUT],
            position: { x: 0, y: 0 },
            size,
            layoutOptions: {
                'elk.portConstraints': 'FIXED_POS',
                'elk.layered.layering.layerConstraint': margin === 'WEST' ? 'FIRST_SEPARATE' : 'LAST_SEPARATE'
            },
            children: [
                {
                    id: `${stableNodeId}_label_name`,
                    type: WorkflowDiagramTypes.LABEL_BOUNDARY_NAME,
                    text: port?.name ?? '',
                    cssClasses: [WorkflowDiagramCss.LABEL, 'boundary-label', 'boundary-label-name'],
                    args: { [WorkflowDiagramMetadata.PORT_NAME]: port?.name ?? '' }
                } as any,
                {
                    id: `${stableNodeId}_label_type`,
                    type: WorkflowDiagramTypes.LABEL_BOUNDARY_TYPE,
                    text: typeText,
                    cssClasses: [WorkflowDiagramCss.LABEL, 'boundary-label', 'boundary-label-type'],
                    args: { [WorkflowDiagramMetadata.PORT_NAME]: port?.name ?? '' }
                } as any,
                p
            ],
            args: {
                [WorkflowDiagramMetadata.AST_PATH]: stableNodeId,
                [WorkflowDiagramMetadata.ENTITY_NAME]: port?.name ?? '',
                [WorkflowDiagramMetadata.ENTITY_TYPE]: 'Port',
                [WorkflowDiagramMetadata.PORT_NAME]: port?.name ?? '',
                [WorkflowDiagramMetadata.PORT_TYPE]: typeText,
                'wf:boundaryKind': isInput ? 'input' : 'output',
                'wf:portName': port?.name ?? '',
                ...(mirrored ? { [WorkflowDiagramMetadata.BOUNDARY_SIDE]: margin } : {}),
                ...busArgs,
                ...(Array.isArray(node.meta?.['busMembers']) ? { [WorkflowDiagramMetadata.BOUNDARY_BUS_MEMBERS]: node.meta!['busMembers'] } : {}),
                // The producer lets the reader delete it, in a view that is otherwise read-only.
                ...(node.meta?.['delete'] === true ? { [WorkflowDiagramMetadata.VIEW_DELETABLE]: true, [WorkflowDiagramMetadata.GRAPH_NODE_ID]: node.id } : {}),
                ...boundaryNavigation
            }
        };
    }

    private parseEdgeEndpoints(
        edge: PyGraphEdge,
        owners: ReadonlyMap<string, PortOwner>,
        nodes: readonly PyGraphNode[]
    ): { from?: string; to?: string; outPort?: string; inPort?: string } | undefined {
        const from = this.parseEndpoint(edge.from) ?? ownedEnd(edge.from, owners, nodes);
        const to = this.parseEndpoint(edge.to) ?? ownedEnd(edge.to, owners, nodes);
        if (!from || !to) return undefined;
        return {
            from: from.entity ?? 'boundary',
            to: to.entity ?? 'boundary',
            outPort: from.port,
            inPort: to.port
        };
    }

    private parseEndpoint(raw: string): { entity?: string; port?: string } | undefined {
        // A bus (`bus:<node>:<bundle>`) reads like a port of its node.
        const cleaned = raw.replace(/^port:/, '').replace(/^bus:/, '');
        const parts = cleaned.split(':');
        if (parts.length < 2) return undefined;
        if (parts[0] === 'wf') {
            if (parts.length >= 4 && (parts[1] === 'input' || parts[1] === 'output')) {
                return { entity: undefined, port: parts[parts.length - 2] };
            }
            return { entity: undefined, port: parts[parts.length - 1] };
        }
        if (parts[0] === 'node') {
            if (parts.length >= 3) {
                const entity = parts[parts.length - 2];
                const port = parts[parts.length - 1];
                return { entity, port };
            }
            return undefined;
        }
        return undefined;
    }

    /**
     * An edge whose two ends are states, as a transition: it ends on the
     * states themselves, and says what takes it (`meta.label`), where it comes
     * in the order its state tries its transitions in (`meta.order`, from 1),
     * the condition it is taken under (`meta.condition`) and what the panel
     * shows of it (`meta.facts`, as a node's). It has no route: the client
     * draws it from where its states are.
     */
    private asTransition(gedge: GEdge, edge: PyGraphEdge, from: GNode, to: GNode): void {
        gedge.type = WorkflowDiagramTypes.EDGE_TRANSITION;
        gedge.sourceId = from.id;
        gedge.targetId = to.id;
        const args = gedge.args as Record<string, unknown>;
        args['wf:from'] = from.args?.[WorkflowDiagramMetadata.ENTITY_NAME] ?? from.id;
        args['wf:to'] = to.args?.[WorkflowDiagramMetadata.ENTITY_NAME] ?? to.id;
        const label = typeof args[WorkflowDiagramMetadata.EDGE_LABEL] === 'string' ? args[WorkflowDiagramMetadata.EDGE_LABEL] as string : '';
        const order = edge.meta?.['order'];
        const hasOrder = typeof order === 'number' && Number.isInteger(order) && order >= 1;
        if (hasOrder) {
            args[WorkflowDiagramMetadata.TRANSITION_ORDER] = order;
        }
        const condition = edge.meta?.['condition'];
        const hasCondition = typeof condition === 'string' && condition.trim() !== '';
        if (hasCondition) {
            args[WorkflowDiagramMetadata.TRANSITION_CONDITION] = (condition as string).trim();
        }
        const tokens = typeof edge.meta?.['tokens'] === 'string' ? (edge.meta['tokens'] as string).trim() : '';
        if (tokens !== '') {
            args[WorkflowDiagramMetadata.TRANSITION_TOKENS] = tokens;
        }
        args[WorkflowDiagramMetadata.TRANSITION_LABEL_WIDTH] = transitionLabelWidth(label, hasOrder, hasCondition);
        if (edge.meta?.['stub'] === true) {
            args[WorkflowDiagramMetadata.TRANSITION_STUB] = true;
        }
        const facts = parseFactsMeta(edge.meta?.['facts']);
        if (facts) {
            args[WorkflowDiagramMetadata.FACTS] = facts;
        }
    }

    private orderControlScopes(ids: string[], scopeMeta: Map<string, PyGraphScope>): string[] {
        const order = ['if-then', 'if-else', 'loop-body'];
        return [...ids].sort((a, b) => {
            const ka = scopeMeta.get(a)?.kind ?? '';
            const kb = scopeMeta.get(b)?.kind ?? '';
            return order.indexOf(ka) - order.indexOf(kb);
        });
    }

    private _edgePortId(raw: string): string {
        const cleaned = raw.replace(/^port:/, '');
        const parts = cleaned.split(':');
        if (parts.length >= 2 && parts[0].startsWith('node')) {
            const nodeName = parts[1];
            const portName = parts.slice(2).join(':');
            return `${nodeName}_${portName}`;
        }
        return cleaned.replace(/:/g, '_');
    }

    private nodeType(node: PyGraphNode): string {
        if (node.kind === 'state') return WorkflowDiagramTypes.NODE_STATE;
        if (this.isNetworkInstanceNode(node)) return WorkflowDiagramTypes.NODE_NETWORK;
        // The TYPE matters beyond appearance: the viewer mouse listener refuses
        // to read a node's annotations unless it is NODE_EXTERNAL_ACTOR, so a
        // node that does not land here cannot be opened by double-click and
        // fails silently, with nothing logged.
        if (this.isExternal(node)) {
            return WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR;
        }
        if (node.kind === 'if') return WorkflowDiagramTypes.NODE_STRUCTURE_IF;
        if (node.kind === 'loop') return WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH;
        if (node.kind === 'wf-input') return WorkflowDiagramTypes.NODE_BOUNDARY_INPUT;
        if (node.kind === 'wf-output') return WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT;
        return WorkflowDiagramTypes.NODE_ACTOR;
    }

    private isNetworkInstanceNode(node: PyGraphNode): boolean {
        if (node.kind === 'workflow') {
            return true;
        }
        return node.meta?.['networkInstance'] === true;
    }

    private isExternalNodeKind(kind: string): boolean {
        return kind === 'external' || kind === 'tool' || kind === 'agent' || kind === 'viewer';
    }

    /**
     * Whether the producer said this node is external.
     *
     * Preferred over the kind list above, which a product cannot extend without
     * editing this file — and a platform that has to learn every product's
     * vocabulary is not neutral. The exporter already marks nodes this way
     * through `meta.tool` / `meta.agent` / `meta.viewer`; `meta.external` is the
     * same idea said plainly, so a product can introduce a kind the platform has
     * never heard of and still have it rendered and treated as external.
     */
    /**
     * Which family a node belongs to, or nothing if it is in none.
     *
     * The families are the product's, declared in its profile — `task` and
     * `network` are the platform's own, but a node that is an agent or a source
     * is one product's taxonomy, and knowing those names would mean rendering
     * every other product's graph plain.
     *
     * Declaration order decides, so a node in two families lands in the one the
     * product listed first. That matters: a node can carry the annotation that
     * makes it openable AND the one that says what it is, and only the second
     * describes the node.
     */
    private nodeFamilyOf(
        annotations: Array<{ name?: string; arguments?: Array<{ name?: string; value?: string }> }> | undefined
    ): string | undefined {
        const family = resolveNodeFamily(annotations, this.storageOptions?.nodeFamilies ?? []);
        return family ? nodeFamilyName(family) : undefined;
    }

    private isExternalByMeta(node: PyGraphNode): boolean {
        return node.meta?.['external'] === true;
    }

    /**
     * Whether this node stands for something outside the graph — by a kind the
     * platform knows, or because the producer said so.
     *
     * One question, asked in one place. It used to be asked twice: the body
     * consulted the producer and the header did not, so a node the producer
     * called external got an external body and a task header, and the tint its
     * annotation asks for never applied — those rules are written under
     * `.header-external`.
     */
    private isExternal(node: PyGraphNode): boolean {
        return this.isExternalNodeKind(node.kind) || this.isExternalByMeta(node);
    }
}

/**
 * The lines a source names, from one, as an editor selects them: the start of
 * its line, as of a node's, or, where it says its last line too (`endLine`),
 * every line from the first to that one, whole. Undefined with no line.
 */
function lineRangeOf(source: { line?: number; endLine?: number } | null | undefined): SourceRange | undefined {
    const line = source?.line;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) {
        return undefined;
    }
    const last = source?.endLine;
    const end = typeof last === 'number' && Number.isInteger(last) && last > line ? last : line - 1;
    return { start: { line: line - 1, character: 0 }, end: { line: end, character: 0 } };
}

type SourceRange = { start: { line: number; character: number }; end: { line: number; character: number } };

/**
 * What a producer says is wrong, in its source, with what `meta` is of (a
 * node, a group): the gravest of its `diagnostics` (`isErrored` is an error),
 * and its message, `errorMessage` or the first of theirs.
 */
function sourceDiagnosisOf(meta: Record<string, unknown>): { severity?: 'error' | 'warning'; message?: string } {
    const diagnostics = Array.isArray(meta['diagnostics'])
        ? meta['diagnostics'] as Array<{ severity?: string; message?: unknown } | null>
        : [];
    const severity = meta['isErrored'] === true || diagnostics.some(d => d?.severity === 'error') ? 'error'
        : diagnostics.some(d => d?.severity === 'warning') ? 'warning'
            : undefined;
    const own = meta['errorMessage'];
    const message = typeof own === 'string' && own.trim() !== ''
        ? own.trim()
        : (diagnostics.find(d => typeof d?.message === 'string')?.message as string | undefined)?.trim();
    return { ...(severity ? { severity } : {}), ...(message ? { message } : {}) };
}

/** What the producer adds about the node, on the one drawn for it. */
function addNote(drawn: GNode, { note }: PyGraphNode): void {
    if (typeof note === 'string' && note.trim() !== '') {
        drawn.args = { ...(drawn.args ?? {}), [WorkflowDiagramMetadata.NODE_NOTE]: note.trim() };
    }
}

/** What makes a group a block of its producer's source, beside a title of code and being inactive (`GROUP_BLOCK`). */
const BLOCK_ARGS = [
    WorkflowDiagramMetadata.GROUP_TITLE_LEAD, WorkflowDiagramMetadata.GROUP_TITLE_KEYWORDS, WorkflowDiagramMetadata.GROUP_NOTE,
    WorkflowDiagramMetadata.GROUP_EDIT_TITLE, WorkflowDiagramMetadata.GROUP_EDITS, WorkflowDiagramMetadata.GROUP_ACCEPTS,
    WorkflowDiagramMetadata.GROUP_EDGES_THROUGH
];

type SourceLocation = { file?: string; line?: number } | null | undefined;

/**
 * A location without a `file` is in the graph's own file.
 *
 * A hierarchy export repeats one absolute path on every node, port, edge and
 * group of every graph; a producer may leave it out where it is the graph's `meta.file`
 * (a third of a large netlist's export), and this puts it back before anything
 * reads a location. A document whose locations all name their file, or whose
 * graph names no file, is returned as it is.
 */
export function resolveSourceFiles(doc: PyGraphDocument): PyGraphDocument {
    const own = doc.graph?.meta?.['file'];
    if (typeof own !== 'string' || own === '') {
        return doc;
    }
    let changed = false;
    const fill = (loc: unknown): unknown => {
        const at = loc as SourceLocation;
        if (at && typeof at === 'object' && typeof at.line === 'number' && typeof at.file !== 'string') {
            changed = true;
            return { ...at, file: own };
        }
        return loc;
    };
    const fillKeys = <T extends Record<string, unknown>>(obj: T, keys: string[]): T => {
        let out: Record<string, unknown> = obj;
        for (const key of keys) {
            if (key in out) {
                const filled = fill(out[key]);
                if (filled !== out[key]) {
                    out = out === obj ? { ...obj } : out;
                    out[key] = filled;
                }
            }
        }
        return out as T;
    };
    const nodes = (doc.graph.nodes ?? []).map(node => {
        const meta = node.meta ? fillKeys(node.meta, ['source', 'referencedSource', 'authoredSource']) : node.meta;
        const ports = (node.ports ?? []).map(port => fillKeys(port, ['source']));
        return meta === node.meta && ports.every((port, i) => port === node.ports[i]) ? node : { ...node, meta, ports };
    });
    const edges = (doc.graph.edges ?? []).map(edge => fillKeys(edge, ['source']));
    const subgraphs = doc.graph.subgraphs?.map(scope => fillKeys(scope, ['source']));
    return changed ? { ...doc, graph: { ...doc.graph, nodes, edges, ...(subgraphs ? { subgraphs } : {}) } } : doc;
}

/** What a bus port, or a member of an open bundle, carries for the toggle and the views (port-bundles.ts). */
function busArgsOf(port: PyGraphPort | undefined): Record<string, unknown> {
    if (port?.bus) {
        return {
            [WorkflowDiagramMetadata.PORT_BUS_GROUP]: port.bus.group,
            [WorkflowDiagramMetadata.PORT_BUS_EXPANDED]: port.bus.expanded,
            [WorkflowDiagramMetadata.PORT_BUS_MEMBERS]: port.bus.members
        };
    }
    return port?.busMember ? { [WorkflowDiagramMetadata.PORT_BUS_MEMBER_OF]: port.busMember } : {};
}

/** The node a port is a port of, and the port's name. */
interface PortOwner {
    node: PyGraphNode;
    name: string;
}

/** Each port of `nodes`, by its id, with the node it is a port of. */
function portOwnersOf(nodes: readonly PyGraphNode[]): Map<string, PortOwner> {
    const owners = new Map<string, PortOwner>();
    for (const node of nodes) {
        for (const port of node.ports ?? []) {
            if (port.id && !owners.has(port.id)) {
                owners.set(port.id, { node, name: port.name });
            }
        }
    }
    return owners;
}

/**
 * An end of an edge whose id `parseEndpoint` cannot read, from the document:
 * the port the end names and the node it is a port of (by its name, as
 * `ENTITY_NAME` gives it), or a bus of a node (`bus:<node id>:<bundle>`).
 * A port of a node standing for the unit's own port names no node. Without
 * it, an edge of a producer whose port ids are of another form (`n:a:p:Out`)
 * named no ends, and every edit of one (delete, capacity, reconnect,
 * duplicate, paste) left it out.
 */
function ownedEnd(raw: string, owners: ReadonlyMap<string, PortOwner>, nodes: readonly PyGraphNode[]): { entity?: string; port?: string } | undefined {
    const end = (node: PyGraphNode, port: string) => (isBoundaryNodeKind(node.kind) ? { port } : { entity: node.label, port });
    const owned = owners.get(raw);
    if (owned) {
        return end(owned.node, owned.name);
    }
    if (raw.startsWith('bus:')) {
        const rest = raw.slice('bus:'.length);
        let owner: PyGraphNode | undefined;
        for (const node of nodes) {
            if (rest.startsWith(node.id + ':') && rest.length > node.id.length + 1 && (!owner || node.id.length > owner.id.length)) {
                owner = node;
            }
        }
        if (owner) {
            return end(owner, rest.slice(owner.id.length + 1));
        }
    }
    return undefined;
}

/**
 * What a register's pin is called on its body: what it is (`d`, `en`, `q`),
 * and, of a bus opened on it, the field it carries. A register of a bundle
 * has a `d` per field: the bus is the `d`, and each member says which field
 * it is, where a column of `d`s said nothing. A member on another pin than
 * the one its bus is named by says which (`pin`), drawn apart from the name
 * (`portLabelParts`) so no name can be taken for it.
 */
function registerPinLabel(port: PyGraphPort): { text: string; pin?: string } {
    const pin = port.pins?.[0];
    if (!pin) {
        return { text: port.name };
    }
    if (port.busMember === undefined) {
        return { text: pin };
    }
    return pin === port.busPins?.[0] ? { text: port.name } : { text: port.name, pin };
}

/** The width of each port's column on an edge of a node whose flow runs down: its name's, or its dot's. */
function portColumnWidths(ports: readonly PyGraphPort[], labelOf: (port: PyGraphPort) => PortLabelEstimate): number[] {
    return ports.map(port => Math.max(WorkflowDiagramConstants.PORT_WIDTH_PX, labelOf(port).boxWidth));
}

/**
 * The rows of names of a node whose flow runs down (`NODE_PORT_ROWS`): each
 * as tall as its tallest name, padded from the header or the bottom edge;
 * what the node says and its lines (`said`) are padded from both. With no
 * output there is no row at the bottom, and the lines end there as on any
 * node (the client reads a bottom row as outputs leaving from the middle).
 */
function portNameRows(
    inputs: readonly PyGraphPort[],
    outputs: readonly PyGraphPort[],
    labelOf: (port: PyGraphPort) => PortLabelEstimate,
    said: boolean
): { top: number; bottom: number } {
    const pad = WorkflowDiagramConstants.PORT_AREA_PADDING_PX;
    const row = (ports: readonly PyGraphPort[]): number => ports.length === 0 ? 0 : pad + Math.max(...ports.map(port => labelOf(port).size.height));
    return { top: row(inputs) + pad, bottom: outputs.length === 0 ? 0 : row(outputs) + (said ? pad : 0) };
}

/** A port's label as the server sizes it: its text, the pin said before it, its size, and the box it is drawn in. */
export interface PortLabelEstimate {
    text: string;
    pin?: string;
    size: { width: number; height: number };
    boxWidth: number;
}

/**
 * A port's label, estimated: a register's pins named by what they are and
 * sized as the client draws them (`estimatePinLabelSize`), any other port by
 * its name. Its box is that, and in front of it the inset a bus's larger dot
 * needs or a member's rail slot; a gate's pin names are hidden, and their box
 * takes no room in its body.
 */
/** The class of a port's name cut to its column (`cutPortLabel`); the client's view says the whole name in a title. */
export const PORT_LABEL_CUT_CLASS = 'port-label-cut';

/**
 * A port's name no wider than `atMost` with its slot: the label itself when
 * it fits, else its text cut where the rest and an ellipsis fit (one
 * character at least).
 */
export function cutPortLabel(label: PortLabelEstimate, atMost: number): PortLabelEstimate {
    if (label.boxWidth <= atMost || label.pin) {
        return label;
    }
    const slot = label.boxWidth - label.size.width;
    const characters = Array.from(label.text);
    let kept = characters.length - 1;
    let size = estimateTextSize(characters.slice(0, kept).join('') + '\u2026', WorkflowDiagramConstants.PORT_LABEL_FONT_SIZE_PX);
    while (kept > 1 && size.width + slot > atMost) {
        kept--;
        size = estimateTextSize(characters.slice(0, kept).join('') + '\u2026', WorkflowDiagramConstants.PORT_LABEL_FONT_SIZE_PX);
    }
    return { text: characters.slice(0, kept).join('') + '\u2026', size, boxWidth: size.width + slot };
}

function portLabelEstimate(port: PyGraphPort, symbolKind: SymbolKind | undefined): PortLabelEstimate {
    const pinLabel = symbolKind === 'register' ? registerPinLabel(port) : undefined;
    const text = pinLabel ? pinLabel.text : port.name;
    const size = pinLabel
        ? estimatePinLabelSize(text, pinLabel.pin)
        : estimateTextSize(text, WorkflowDiagramConstants.PORT_LABEL_FONT_SIZE_PX);
    const slot = portLabelSlot({ bus: !!port.bus, busMember: port.busMember !== undefined });
    return {
        text,
        ...(pinLabel?.pin ? { pin: pinLabel.pin } : {}),
        size,
        boxWidth: symbolKind && symbolKind !== 'register' ? 0 : size.width + slot
    };
}
