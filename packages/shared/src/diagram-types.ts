/**
 * Workflow Diagram Types
 * 
 * Defines the GLSP model element types used in Workflow network diagrams.
 */

import type { GGraph } from '@eclipse-glsp/server';

/**
 * Minimal diagram model interface used by the operation handlers.
 *
 * The model source populates the graph and `workflowName`.
 */
export interface WorkflowDiagramModel {
    graph: GGraph;
    documentUri: string;
    /** Set when loading the source model as `(diagramModel as any).workflowName`. */
    workflowName?: string;
}

/**
 * Type identifiers for Workflow diagram elements
 */
export namespace WorkflowDiagramTypes {
    // Graph container
    export const GRAPH = 'graph';
    
    // Node types
    export const NODE_ACTOR = 'node:actor';
    export const NODE_EXTERNAL_ACTOR = 'node:external-actor';
    export const NODE_NETWORK = 'node:network';

    // wf-lang semantic aliases (keep GLSP type IDs stable)
    export const NODE_TASK = NODE_ACTOR;
    export const NODE_EXTERNAL_TASK = NODE_EXTERNAL_ACTOR;
    /** Palette-only element type: creates a viewer external task definition + instance. */
    export const NODE_VIEWER_TASK = 'node:viewer-task';
    export const NODE_WORKFLOW = NODE_NETWORK;
    // Structure visualization nodes
    export const NODE_STRUCTURE_IF = 'node:structure:if';
    /** Then container. Spec: 'node:structure:then' */
    export const NODE_STRUCTURE_THEN = 'node:structure:then';
    /** Else container. Spec: 'node:structure:else' */
    export const NODE_STRUCTURE_ELSE = 'node:structure:else';
    // Foreach container (purely structural)
    export const NODE_STRUCTURE_FOREACH = 'node:structure:foreach';
    /**
     * A producer's own grouping of nodes: a scope of kind `group` in the
     * document, drawn as a labelled container around its members. The
     * platform learns nothing from the grouping but that the members belong
     * together; what a group IS (a layer, a domain, a stage) is the
     * producer's business and shows only in its label.
     */
    export const NODE_GROUP = 'node:group';
    export const NODE_BOUNDARY_INPUT = 'node:boundary:input';
    export const NODE_BOUNDARY_OUTPUT = 'node:boundary:output';
    /**
     * A state of an automaton: a node of kind `state` in the document. It has
     * no ports; what leaves and enters it are transitions
     * ({@link EDGE_TRANSITION}).
     */
    export const NODE_STATE = 'node:state';
    
    // Port types
    export const PORT_INPUT = 'port:input';
    export const PORT_OUTPUT = 'port:output';
    /** Where an edge crosses a group's frame: the server splits an edge that
     *  enters or leaves a group at one of these, so each group lays out on its
     *  own. Not a port anyone connects to. */
    export const PORT_GROUP_BOUNDARY = 'port:group-boundary';
    
    // Edge types
    export const EDGE_CONNECTION = 'edge:connection';
    /** Connection edge variant without arrowheads (used for structural wiring inside grouping nodes like if/then/else/join). */
    export const EDGE_CONNECTION_NO_ARROW = 'edge:connection:no-arrow';
    /**
     * A transition of an automaton: an edge of the document whose two ends
     * name states. It ends on the states themselves and carries no route: it
     * is drawn from where its states are. What takes it is its label, and the
     * transitions between the same two states are drawn as one line with
     * their labels beside it, each selected on its own.
     */
    export const EDGE_TRANSITION = 'edge:transition';
    
    // Compartment types
    export const COMPARTMENT_HEADER = 'comp:header';
    
    // Label types
    export const LABEL_NAME = 'label:name';
    export const LABEL_TYPE = 'label:type';
    export const LABEL_BADGE = 'label:badge';
    // Port label (rendered inside node body near ports)
    export const LABEL_PORT = 'label:port';

    // Boundary port labels (editable)
    export const LABEL_BOUNDARY_NAME = 'label:boundary:name';
    export const LABEL_BOUNDARY_TYPE = 'label:boundary:type';
}

/**
 * The node types of a unit's boundary: its own ports, one by one or as a bus. The one list an
 * "is this a boundary node" check reads, so a further boundary type is added once.
 */
export const BOUNDARY_NODE_TYPES: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_BOUNDARY_INPUT,
    WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT
]);

/** Whether `type` is a boundary node's: one of a unit's own ports. (Not a type predicate: false would narrow a string to `never`.) */
export function isBoundaryNodeType(type: unknown): boolean {
    return typeof type === 'string' && BOUNDARY_NODE_TYPES.has(type);
}

/**
 * The `kind`s a graph document gives a unit's own ports, before they are drawn as the
 * boundary node types above. The one list a check of a document's node reads.
 */
export const BOUNDARY_NODE_KINDS: ReadonlySet<string> = new Set(['wf-input', 'wf-output']);

/** Whether a graph document's node of this `kind` is one of the unit's own ports. */
export function isBoundaryNodeKind(kind: unknown): boolean {
    return typeof kind === 'string' && BOUNDARY_NODE_KINDS.has(kind);
}

/**
 * CSS class names for Workflow diagram styling
 */
export namespace WorkflowDiagramCss {
    export const NODE = 'workflow-node';
    export const NODE_ACTOR = 'workflow-node-actor';
    export const NODE_EXTERNAL_ACTOR = 'workflow-node-external-actor';
    export const NODE_NETWORK = 'workflow-node-network';
    export const NODE_STRUCTURE = 'workflow-node-structure';
    export const NODE_STRUCTURE_IF = 'workflow-node-structure-if';
    export const NODE_STRUCTURE_FOREACH = 'workflow-node-structure-foreach';
    export const NODE_GROUP = 'workflow-node-group';
    /** A symbol's pin, drawn as its stub. */
    export const SYMBOL_PIN = 'symbol-pin';
    /** A symbol pin's name, shown on a register only. */
    export const SYMBOL_PIN_LABEL_HIDDEN = 'symbol-pin-label-hidden';
    export const GROUP_BOUNDARY_PORT = 'workflow-group-boundary-port';
    /** A boundary port where edges arrive at the group itself: no dot, the arrowhead meets the frame. */
    export const GROUP_END_PORT = 'workflow-group-end-port';
    /** On a boundary port that is an open node's own port, named on its frame. */
    export const GROUP_FRAME_PIN = 'workflow-group-frame-pin';
    /** A frame its producer titled (`titled` on its scope, `meta.inner.title` on the node it opens): the title is drawn as written, not in capitals. */
    export const GROUP_TITLED = 'workflow-group-titled';
    /** Such a frame whose title is a line of code (`titleStyle: 'code'`): in the editor's code font. */
    export const GROUP_TITLE_CODE = 'workflow-group-title-code';
    /** A frame whose producer says any of what a block of its source says: a
     *  title of code, a keyword in it, a note, what an edit starts from, that
     *  it takes nodes, that it is inactive, that edges run through it; and
     *  every group in such a one. It is highlighted without the frames in it,
     *  and the parts stacked in it have one width (`alignParts`). */
    export const GROUP_BLOCK = 'workflow-group-block';
    /** A frame that would take the node dragged over it, while it is dragged. */
    export const GROUP_TAKES = 'workflow-group-takes';
    /** A node, a frame or an edge that takes no part in what runs (`INACTIVE`): dimmed, a frame's border and an edge's line dashed. */
    export const INACTIVE = 'workflow-inactive';
    /** A frame with an error, or a warning, in its source: its scope's, or those of the node it opens. */
    export const GROUP_SOURCE_ERROR = 'workflow-group-source-error';
    export const GROUP_SOURCE_WARNING = 'workflow-group-source-warning';
    /** A group whose loop stands for an edge in error. */
    export const GROUP_LOOP_ERROR = 'workflow-group-loop-error';
    /** An edge the producer marked as in error. */
    export const EDGE_ERROR = 'cal-edge-error';
    export const NODE_BOUNDARY = 'workflow-node-boundary';
    export const NODE_BOUNDARY_INPUT = 'workflow-node-boundary-input';
    export const NODE_BOUNDARY_OUTPUT = 'workflow-node-boundary-output';
    
    export const PORT = 'workflow-port';
    export const PORT_INPUT = 'workflow-port-input';
    export const PORT_OUTPUT = 'workflow-port-output';
    
    /**
     * A connection that closes a feedback loop — it feeds a stage that runs
     * before it. The server applies it to a connection that is feedback
     * whatever way it is drawn (`IS_FEEDBACK`), the client to one on a loop
     * that is drawn against the flow (`ON_LOOP`); whether it is drawn
     * differently is the reader's choice, made in the webview.
     */
    export const EDGE_FEEDBACK = 'workflow-edge-feedback';
    /** A bundle of ports drawn as one port, a bus (see `PORT_BUS_GROUP`). */
    export const PORT_BUS = 'workflow-port-bus';
    /** A port drawn under its open bundle's header row. */
    export const PORT_BUS_MEMBER = 'workflow-port-bus-member';
    /** The one edge that stands for every connection between two buses. */
    export const EDGE_BUS = 'workflow-edge-bus';
    
    export const LABEL = 'workflow-label';
}

/**
 * Metadata keys stored on diagram elements
 */
export namespace WorkflowDiagramMetadata {
    // Node metadata
    export const ENTITY_NAME = 'cal:entityName';
    export const ENTITY_TYPE = 'cal:entityType';
    export const AST_PATH = 'cal:astPath';
    export const IS_READ_ONLY = 'cal:readOnly';
    export const IS_NETWORK_INSTANCE = 'cal:isNetworkInstance';
    /**
     * A nested unit answered by a past run rather than run with its parent
     * (a workflow instance): that run's directory, or its record, as the
     * producer listed it on `meta.workflowInstance.run`, relative to the file
     * of the workflow the node is drawn in. A view inside the node is drawn
     * from that run (`recorded-run.ts`).
     */
    export const RECORDED_RUN = 'wf:recordedRun';
    /**
     * On the root, `true` when the run the view shows (`wf:selectedRunId`) is
     * the one its request asked for, or the past run of the instance the view
     * is inside; absent when it is the latest run, shown because nobody asked
     * for one. Only a chosen run goes with a navigation: the host keeps the
     * run an editor asked for and refreshes the editor with it, so the latest
     * run sent as if chosen kept the editor on it and the next run was not
     * drawn.
     */
    export const SELECTED_RUN_CHOSEN = 'wf:selectedRunChosen';
    /** The views the producer offers of the unit behind a node besides its
     *  structure, `[{ id, label, of? }]` as it listed them on `meta.views` (a
     *  leaf's synthesis, say; `of: 'instance'` for a view of this instance and
     *  not of the definition). On the root: the views of the unit shown. */
    export const VIEWS = 'wf:views';
    /**
     * Labelled values a producer states about the unit behind a node, as it
     * listed them on `meta.facts`: `[{ label, value, markdown? }]`, in its
     * order. On the root: the facts of the unit shown, which the property
     * panel shows while nothing is selected where the product asks
     * (`clientBehavior.viewFactsWhileNothingSelected`; diagram-client
     * README, "A view's own facts").
     *
     * The platform displays them and never interprets them. No label is
     * special and none is expected, so a product says whatever it knows (a
     * clock, a cost, a revision) without the platform learning the word. An
     * entry with `markdown: true` has its value rendered as Markdown through
     * the same sanitizer the chat uses; the rest is shown verbatim. An
     * entry may list its value's lines too, each with buttons that have the
     * producer make an edit (`lines`, fact-lines.ts).
     */
    export const FACTS = 'wf:facts';
    /** On the root: what the producer offers on the canvas (`graph.meta.actions`, node-actions.ts). */
    export const ACTIONS = 'wf:actions';
    /**
     * On the root: the producer's `graph.meta.surface`, as it sent it, for the
     * diagram's surface (diagram-client `diagram-surface.ts`), which hears it
     * through `modelChanged`. The platform never reads it.
     */
    export const SURFACE = 'wf:surface';
    /**
     * Short marks a producer puts on a node's header, as it listed them on
     * `meta.badges`: `[{ text, tone? }]`, drawn right-aligned in the header
     * in that order. `tone` is `neutral` (the default), `info`, `warning` or
     * `error` and picks the colour; the text is the producer's word and the
     * platform reads nothing into it. For what a reader must see without
     * opening the panel: a modality, a status, a count.
     */
    export const BADGES = 'wf:badges';
    /**
     * On a node's name label: its name in lines, when it is long enough to
     * break (header-lines.ts). The server sized the node by them; the client
     * draws them, and the header as tall as they need.
     */
    export const HEADER_LINES = 'wf:headerLines';
    /** What a double-click on the node opens, `{ uri, line? }`, as the
     *  producer said on `meta.open` (`{ file, line? }`): a file the node stands
     *  for, such as the code a specification clause names. It wins over a
     *  drill-down, the node's views and its definition. */
    export const OPEN_TARGET = 'wf:open';
    /** The node's id in the producer's graph document. The diagram names a
     *  node after its label, so this is how a producer's own reference to a
     *  node (a `#<id>` link in its text, a published node state, an outline
     *  row) finds it. */
    export const GRAPH_NODE_ID = 'wf:graphNodeId';
    /** Where the node is written, as the producer's document says it (its
     *  `meta.source`: `{ file, line }`), for an edit of the node to say back,
     *  as long as no edit wrote that file since.
     *  Given only where the document has groups that are edited. */
    export const GRAPH_NODE_SOURCE = 'wf:graphNodeSource';
    export const IS_EXTERNAL_ACTOR = 'cal:isExternalActor';
    /** Marks a node as actively executing during a live run overlay. */
    export const IS_EXECUTING = 'cal:isExecuting';
    /** Marks a node as the entity that was last active when a run finished successfully. */
    export const IS_FINISHED = 'cal:isFinished';
    /** Marks a node as the entity that caused a run failure. */
    export const IS_ERRORED = 'cal:isErrored';
    /** Marks a node whose firing the run's stop interrupted (neither finished nor failed). */
    export const IS_STOPPED = 'cal:isStopped';
    /**
     * How the node's last firing ended, as the run's events said it (`failed` or
     * `stopped`): drawn over every run state the node carries while it is on.
     */
    export const FIRING_OUTCOME = 'cal:firingOutcome';
    /**
     * The error the run's events gave the node's last firing, with
     * `FIRING_OUTCOME`, as the end event wrote it: said after a failed
     * firing's word in the node's title (its first line with text, as a
     * terminal leaves it, cut to fit a tooltip).
     */
    export const FIRING_ERROR = 'cal:firingError';
    /**
     * How the node's last firing ended, as the run's record says it (`failed`
     * or `stopped`, `GraphSourceAnalysis.overlayFiringOutcomes`), put on by the
     * server. Drawn as `FIRING_OUTCOME` is, where the node has no firing's end
     * from the run's events and the record is of the run the window last saw
     * start (`LIVE_RUN`), or the window has seen none start.
     */
    export const RECORDED_FIRING_OUTCOME = 'cal:recordedFiringOutcome';
    /**
     * The error the run's record gives the node's last firing, with
     * `RECORDED_FIRING_OUTCOME` (an entry's `error`), put on by the server.
     * Said as `FIRING_ERROR` is, where the record's end is the one drawn.
     */
    export const RECORDED_FIRING_ERROR = 'cal:recordedFiringError';
    /**
     * On the root, put on by the client: the run the window last saw start
     * (`{ runId?: string; active: boolean }`), so that a record of an earlier
     * run draws no firing's end once a new run has started.
     */
    export const LIVE_RUN = 'cal:liveRun';
    /**
     * Marks a connection as feedback whatever way it is drawn: one the
     * producer declared, or a loop on one node.
     */
    export const IS_FEEDBACK = 'cal:isFeedback';
    /**
     * On a connection on a loop of the network (its two ends' nodes in one
     * strongly connected part): the client draws it as feedback where it runs
     * against the flow, as the layout draws the edges it reverses.
     */
    export const ON_LOOP = 'wf:onLoop';
    /**
     * On a connection on a loop: `[source, target]` pairs, the ids of the
     * ends of each connection on a loop it carries — one, or several for a
     * piece at a group's frame that edges share. The pieces keep them, so that
     * each is drawn by which way the whole connections run.
     */
    export const LOOP_ENDS = 'wf:loopEnds';
    /**
     * Set when the PRODUCER named this connection as the loop-closing one,
     * rather than the platform deriving it from the graph's shape.
     *
     * Both are legitimate and they answer slightly different questions. The
     * derived answer is a fact about the drawing — which edges point backwards
     * in the order the layout will use — and it is the only answer available
     * when the producer has no opinion. But a producer often knows something
     * the shape cannot show: in a synchronous design every loop is closed by a
     * state element, and which edge that is has a right answer that a
     * cycle-breaking heuristic can miss, because several edges of one cycle
     * are equally good candidates by shape alone.
     *
     * So the presence of this key anywhere in a document switches the whole
     * graph to the producer's answer. All-or-nothing on purpose: mixing a
     * declared set with a derived one would mark a cycle twice — once where
     * the producer said, once where the heuristic guessed — and a reader
     * cannot tell which of the two marks means anything.
     */
    export const DECLARED_FEEDBACK = 'cal:declaredFeedback';
    /**
     * How much a connection carries, when the producer states it.
     *
     * A number in whatever unit the producer counts in; the platform displays
     * it and never interprets it. {@link EDGE_LABEL} says the same thing in the
     * producer's own words and takes precedence where both are given.
     */
    export const EDGE_WIDTH = 'cal:edgeWidth';
    /**
     * What a connection carries, in the producer's own words.
     *
     * Formatted by the producer and displayed verbatim, for the same reason a
     * port's type is: the platform re-rendering it from anything structural
     * would drift from how the language actually writes it, and differ between
     * products. Takes precedence over {@link EDGE_WIDTH}, which describes the
     * same thing at lower resolution.
     */
    export const EDGE_LABEL = 'cal:edgeLabel';
    /** What a connection is for, beyond carrying data. Producer-defined. */
    export const EDGE_ROLE = 'cal:edgeRole';
    /** What a port is for, beyond carrying data. Producer-defined. */
    export const PORT_ROLE = 'cal:portRole';
    export const REFERENCED_URI = 'cal:referencedUri';
    /** Resolved referenced definition name (not alias text), used for robust drill-down. */
    export const REFERENCED_ENTITY_NAME = 'cal:referencedEntityName';

    /**
     * Where this element was AUTHORED, when that is a different file again.
     *
     * A third navigation target, because two were not enough for a diagram
     * whose own file nobody wrote by hand.
     *
     * `REFERENCED_URI` already answers two questions at once — *drill into this
     * element* and *show me its source* — and that works only while both have
     * the same answer. For a diagram generated from something else they come
     * apart: drilling has to stay inside the generated file, because that is
     * where the definitions being drilled into live, while "show me the source"
     * wants the file a person actually typed. Forcing both through one slot
     * means choosing which of the two features to break.
     *
     * So a producer that knows both says so, and neither has to lose. Nothing
     * here names a language or a toolchain: any product with a compile step
     * between what someone wrote and what the diagram is built from has exactly
     * this shape.
     *
     * Absent for a diagram whose file IS the authored one, which is the common
     * case and behaves exactly as before.
     */
    export const AUTHORED_URI = 'cal:authoredUri';
    export const AUTHORED_SOURCE_RANGE = 'cal:authoredSourceRange';

    // When an element refers to a definition in another file (e.g. actor/network type),
    // this range points into that referenced document.
    export const REFERENCED_SOURCE_RANGE = 'cal:referencedSourceRange';

    /**
     * `REFERENCED_URI` and its range are the element's DEFINITION, named by
     * the producer: where the class or function it instantiates is declared,
     * in whichever file the producer found it.
     *
     * Without it the referenced target may be only the place the element is
     * written in the file on screen, and "go to definition" asks the host's
     * language tooling to find the definition from there. A producer that
     * resolved the name itself (it imported the module, or elaborated the
     * design) knows the answer for certain, and the language tooling may be
     * configured for another interpreter or other import roots: so when this
     * is set the target is opened as it is and nothing else is asked.
     */
    export const REFERENCED_IS_DEFINITION = 'cal:referencedIsDefinition';

    // Source navigation metadata
    // Range is serialized as { start: { line, character }, end: { line, character } }
    // using 0-based line/character positions.
    export const SOURCE_RANGE = 'cal:sourceRange';
    
    // Port metadata
    export const PORT_ID = 'cal:portId';
    export const PORT_NAME = 'cal:portName';
    export const PORT_TYPE = 'cal:portType';
    export const PORT_DIRECTION = 'cal:portDirection';
    export const IS_INPUT_PORT = 'cal:isInputPort';
    /**
     * Which side of its node the port sits on, `'WEST'` or `'EAST'`, when the
     * producer places it with its bundle rather than by its direction: a
     * handshake's `ready` beside the `valid` and `data` it answers, so the wire
     * between two nodes runs straight instead of looping around both. Absent,
     * the side follows the direction. The direction itself is untouched.
     */
    export const PORT_SIDE = 'cal:portSide';
    /** The bundle the port belongs to (`s_axis`), a producer's fact. */
    export const PORT_GROUP = 'cal:portGroup';
    /**
     * On a bus port: the bundle it stands for. A bus is the platform's, never
     * the producer's: the ports of one {@link PORT_GROUP} drawn as one row, with
     * a toggle in front of the name that opens the bundle. Open, the row stays
     * as the bundle's header and its members are drawn under it.
     */
    export const PORT_BUS_GROUP = 'cal:portBusGroup';
    /** On a bus port: `true` when the bundle is open, its members drawn under it. */
    export const PORT_BUS_EXPANDED = 'cal:portBusExpanded';
    /** On a bus port: how many ports the bundle has. */
    export const PORT_BUS_MEMBERS = 'cal:portBusMembers';
    /** On a port: the bundle whose open header it is drawn under. */
    export const PORT_BUS_MEMBER_OF = 'cal:portBusMemberOf';
    /**
     * On a port's label: the symbol pin said before the name, drawn apart
     * from it (a register's `en` among the `d`s of the bus it is in).
     */
    export const PORT_LABEL_PIN = 'cal:portLabelPin';
    /** On a bus edge: how many connections it stands for. */
    export const EDGE_BUS_MEMBERS = 'cal:edgeBusMembers';
    /**
     * On a boundary node: `'WEST'` or `'EAST'` when the producer places it with
     * its bundle rather than by its direction (an output `ready` beside the
     * input bundle it belongs to). The glyph, the text and the port mirror.
     */
    export const BOUNDARY_SIDE = 'cal:boundarySide';
    /**
     * On a boundary node standing for a bundle of the unit's ports: its
     * members' node ids, in order (port-bundles.ts).
     */
    export const BOUNDARY_BUS_MEMBERS = 'wf:busMembers';
    /** The producer's `meta` of a node, as it sent it. */
    export const NODE_META = 'wf:nodeMeta';
    /** On a node holding a graph of its own: it can be opened in place (node-open.ts). */
    export const NODE_OPENABLE = 'wf:openable';
    /**
     * On a node that can be opened: what its `+` says when pointed at, where
     * the producer has more to say than the stock "Open <name>" (what opening
     * a dense container costs).
     */
    export const NODE_OPEN_TITLE = 'wf:openTitle';
    /** On the frame an open node is drawn as: the node's key, to close it by. */
    export const OPEN_NODE_KEY = 'wf:openNodeKey';
    /**
     * On such a node, and on its frame: its producer draws it open to begin
     * with (`meta.inner.open`), so closing it is what the layout file records.
     */
    export const NODE_STARTS_OPEN = 'wf:startsOpen';
    /**
     * On a boundary port of an open node's frame: it is one of the node's own
     * ports (`meta.inner.pins`), drawn on the frame with its name, and with a
     * clock's wedge when its role is `clock`.
     */
    export const FRAME_PIN = 'wf:framePin';
    /**
     * On such a pin no edge ends on (a clock whose net the diagram leaves
     * out): the layout does not place it. Its frame does, under its members,
     * at the bottom of its side (`placeUnwiredPins`), so it is where it was
     * when a saved layout is opened again, which keeps no place for a port.
     */
    export const FRAME_PIN_UNWIRED = 'wf:framePinUnwired';
    /**
     * On an open node's frame: the room it keeps beyond a group's padding,
     * `{ left, right, bottom, width }`: beside its members for the names of
     * its pins, under them for the pins no edge ends on, and the least width
     * its title needs. A group with a title of its producer's, or a note, has
     * the width alone. What sizes the frame reads it: the layout, and a saved
     * layout opened again.
     */
    export const FRAME_ROOM = 'wf:frameRoom';
    /** On that frame: the node's open bundles, saved again while they are not drawn. */
    export const OPEN_NODE_BUNDLES = 'wf:openNodeBundles';
    /** What a node is drawn as, when not a box (`SymbolKind`, symbol-geometry.ts). */
    export const SYMBOL = 'wf:symbol';
    /** The glyph an `operator` symbol shows (`+`, `==`, `&`). */
    export const SYMBOL_OPERATOR = 'wf:symbolOperator';
    /** The name shown under a symbol: a `register`'s label, or any symbol's `meta.caption`. */
    export const SYMBOL_CAPTION = 'wf:symbolCaption';
    export const IS_ARRAY_PORT = 'cal:isArrayPort';
    export const ARRAY_SIZE = 'cal:arraySize';
    
    // Edge metadata
    export const SOURCE_PORT_NAME = 'cal:sourcePortName';
    export const TARGET_PORT_NAME = 'cal:targetPortName';

    // Viewer overlay metadata
    // Attached by the GLSP server when a recent successful run overlay is available.
    // Value is the “last token” observed for this connection during the last run (often an absolute file path).
    export const VIEWER_LAST_TOKEN = 'cal:viewerLastToken';
    // Queue trace metadata (when run.wf-queues.json is available).
    // Value is the queue length for the selected step.
    export const QUEUE_SIZE = 'cal:queueSize';

    // Structure-aware edge metadata (for if/else/foreach visualization)
    export const STRUCTURE_BRANCH = 'cal:structureBranch';
    export const STRUCTURE_CONDITION = 'cal:structureCondition';
    export const STRUCTURE_FOREACH = 'cal:structureForeach';

    // Indexed entity/list references in connections (e.g. bf[0].In)
    export const EDGE_FROM_INDEX = 'cal:fromIndex';
    export const EDGE_TO_INDEX = 'cal:toIndex';
    /** The edge's indices are the bits of a port it is (a producer's `fromSlice`/`toSlice`): always written. */
    export const EDGE_SLICE = 'wf:slice';
    /**
     * The bits written as the producer's language writes them (a producer's
     * `fromSliceLabel`/`toSliceLabel`: VHDL's `(7 downto 4)`), drawn as they
     * are instead of `[7:4]`. The index stays the bits, by which wires meeting
     * one port are ordered.
     */
    export const EDGE_FROM_INDEX_LABEL = 'wf:fromIndexLabel';
    export const EDGE_TO_INDEX_LABEL = 'wf:toIndexLabel';

    /** Marks an edge as derived (not in the source), hence read-only. */
    export const IS_VIRTUAL = 'cal:isVirtual';
    
    // Entity parameter metadata
    export const ENTITY_PARAMETERS = 'cal:entityParameters';
    export const ENTITY_DEFINITION_PARAMETERS = 'cal:entityDefParams';
    /**
     * Parameters of a node a person sees and cannot edit in the panel, each
     * with the reason (`read-only-parameters.ts`). Kept apart from
     * `ENTITY_PARAMETERS`, which a paste and an edit write back.
     */
    export const READ_ONLY_PARAMETERS = 'cal:readOnlyParameters';

    // Entity definition annotations (from referenced task/workflow definition)
    // Array of: { name: string, text?: string, arguments?: Array<{ name: string, value: string }> }
    export const ENTITY_DEFINITION_ANNOTATIONS = 'cal:entityDefAnnotations';

    // Agent context metadata (from run.wf-agent-context.live.json or run.wf-agent-context.json)
    // Attached to agent nodes when a matching run exists.
    /** JSON string — full chat history: Array<{ role: string, content: string }> */
    export const AGENT_CHAT_HISTORY = 'cal:agentChatHistory';
    /** Number of times the agent has fired. */
    export const AGENT_FIRE_COUNT = 'cal:agentFireCount';
    /** Context budget (max messages). */
    export const AGENT_CONTEXT_BUDGET = 'cal:agentContextBudget';
    /** Truncation strategy: "sliding" | "summarize". */
    export const AGENT_TRUNCATION_STRATEGY = 'cal:agentTruncationStrategy';
    /** Model identifier (e.g. "openai/gpt-5-mini"). */
    export const AGENT_MODEL = 'cal:agentModel';
    /** Skill status summary for agent node. */
    export const AGENT_SKILL_STATUS = 'cal:agentSkillStatus';
    
    // Network-level metadata (for graph/background)
    /**
     * On the root: the view shown is read-only, as the producer marked it
     * (`graph.meta.readOnly`). A projection of a file it reads but does not
     * write, a project overview: nothing in it can be created, renamed,
     * duplicated or removed, so the client hides the palette's tools while it
     * is shown and the editing items leave the context menu. Moving nodes and laying them out stay;
     * they change the drawing, not the source. Per view, so one editor can
     * pass from an editable view to a read-only one and back.
     */
    export const READ_ONLY_VIEW = 'wf:readOnlyView';
    /**
     * On the root: which version of each file is drawn, in the producer's own
     * word (`graph.meta.sourceRevisions`, by absolute path). What an edit that
     * names a group is checked by (source-revisions.ts); absent for none.
     */
    export const SOURCE_REVISIONS = 'wf:sourceRevisions';
    /**
     * On the root: the graph shown is the last one the file built, kept
     * because the latest build failed. Its value is when that graph was
     * drawn, in epoch ms. The client dims the graph under a red bar that
     * names the error (`STALE_ERROR`), and the view is read-only while it
     * lasts: an edit would be made to a file the graph no longer matches.
     * The next build that succeeds draws without it, which clears the bar.
     */
    export const STALE_SINCE = 'wf:staleSince';
    /**
     * On the root of a stale graph (`STALE_SINCE`): the first error of the
     * build that failed, as `{ message, file?, line?, column? }` (one-based
     * line and column). The bar offers to go to its line.
     */
    export const STALE_ERROR = 'wf:staleError';
    /**
     * On a node: what find in the diagram (the palette's loupe) matches
     * besides the name of the node (`ENTITY_NAME`, or `GROUP_LABEL` on a
     * frame). A text, matched with the name, or a text per search field the
     * root names in `SEARCH_FIELDS`. The field `name` stands for the name of
     * the node, where the producer names it otherwise for find.
     */
    export const SEARCH_TEXT = 'wf:searchText';
    /**
     * On a node: a text shown after a match on its row, so that like matches
     * can be told apart (the value a step defines, say). It is shown only
     * where the match does not already hold it.
     */
    export const SEARCH_DETAIL = 'wf:searchDetail';
    /**
     * On the root: the fields find offers as tabs, `[{ key, label, title? }]`,
     * each matched against the text of that key in a node's `SEARCH_TEXT`.
     * The first is chosen first. Tabs take two fields or more: with one, or
     * none, find matches a node by its name and any text it has.
     */
    export const SEARCH_FIELDS = 'wf:searchFields';
    /**
     * On the root of a read-only view: what the reader can still edit in it,
     * as the producer said (`graph.meta.edits`). `transition`: the
     * transitions of its automaton, drawn from a state to a state with the
     * palette's Transition (taken by one of `TRANSITION_LABELS`) and deleted.
     * `state`: its states, placed with the palette's State (held by the
     * editor until a transition names them, `STATE_UNWRITTEN`) and deleted.
     * The palette shows the tools of these edits and no other.
     */
    export const VIEW_EDITS = 'wf:viewEdits';
    /**
     * On the root of a read-only view: what else the reader can make in it,
     * as the producer said (`graph.meta.creates`, each a `ViewCreate`). The
     * palette offers each, in its group; placing one asks what it asks and
     * has the producer write it (`viewCreate`).
     */
    export const VIEW_CREATES = 'wf:viewCreates';
    /**
     * On an element of a read-only view: the producer lets the reader delete
     * it (`meta.delete`); Delete has the producer take it out (`viewDelete`).
     */
    export const VIEW_DELETABLE = 'wf:viewDeletable';
    /**
     * On the root of a view whose transitions can be edited: what a drawn
     * transition can be taken by (`graph.meta.transitionLabels`, each
     * `{ id, label, description? }`); drawing one asks which, and the
     * producer is told its `id`.
     */
    export const TRANSITION_LABELS = 'wf:transitionLabels';
    /**
     * On the root: what the view was asked of its producer by (the unit's
     * name, the view, and for a view of an instance the root and the path of
     * instances to it, the file asked), so that an edit made in it names the
     * same thing (`ViewRequest`).
     */
    export const VIEW_REQUEST = 'wf:viewRequest';
    export const NETWORK_NAME = 'cal:networkName';
    export const NETWORK_FACTORY_NAME = 'cal:networkFactoryName';
    export const NETWORK_PARAMETERS = 'cal:networkParameters';

    // wf-lang semantic alias (keeps the metadata key stable)
    export const WORKFLOW_NAME = NETWORK_NAME;
    
    export const CONDITION_TEXT = 'cal:conditionText';

    // Structure node metadata (used on node:structure:* elements)
    export const STRUCTURE_KIND = 'cal:structureKind';
    /** The label a group container shows: the scope's `label`, else the last
     *  segment of its id. */
    export const GROUP_LABEL = 'wf:groupLabel';
    /** On a group: the first characters of its label, drawn in the colour the
     *  editor gives a keyword (`titleLead` on its scope). */
    export const GROUP_TITLE_LEAD = 'wf:groupTitleLead';
    /** On a group: the other words of its label drawn in that colour
     *  (`titleKeywords` on its scope). */
    export const GROUP_TITLE_KEYWORDS = 'wf:groupTitleKeywords';
    /** On a group: a few words at the right end of its title's band (`note`
     *  on its scope). */
    export const GROUP_NOTE = 'wf:groupNote';
    /** On a group: its producer's id for it (the scope's), which an edit of
     *  the frame names it by. */
    export const GROUP_SCOPE_ID = 'wf:scopeId';
    /** On a group whose title can be edited: the text an edit starts from
     *  (`editTitle` on its scope), which need not be the title drawn. */
    export const GROUP_EDIT_TITLE = 'wf:groupEditTitle';
    /** On such a group: what the prompt for that text says, where its
     *  producer words it (`editTitlePrompt` on its scope). */
    export const GROUP_EDIT_TITLE_PROMPT = 'wf:groupEditTitlePrompt';
    /** On a group: what its producer offers on it in the context menu of its
     *  frame, as `GroupEditSpec`s (`edits` on its scope); absent for none. */
    export const GROUP_EDITS = 'wf:groupEdits';
    /** On a group, `true` when it takes nodes: one may be made in it, or moved
     *  into it and out of it (`accepts` on its scope). */
    export const GROUP_ACCEPTS = 'wf:groupAccepts';
    /** On a group, `true` when an edge runs through its border as one line:
     *  no dot where it crosses (`edgesThrough` on its scope). */
    export const GROUP_EDGES_THROUGH = 'wf:groupEdgesThrough';
    /**
     * On a node, a group or an edge, `true` when it takes no part in what
     * runs: its producer says so (`inactive` in the document), or it is in a
     * group that says so, or it is an edge with such an end. It is drawn
     * dimmed, selected and gone to as any other, and left out of what is
     * about a run: a run's marks, a list of nodes, what a run is resumed at.
     */
    export const INACTIVE = 'wf:inactive';
    /** On a piece of an edge split at group frames: the id of the edge it is a
     *  piece of (the first, for a piece several edges share). The piece that
     *  keeps the edge's own id carries it too. */
    export const EDGE_OF = 'wf:edgeOf';
    /** Every edge a piece stands for, as a list: one for the stretch between
     *  frames, several for a stretch inside a group that edges share. */
    export const EDGES_OF = 'wf:edgesOf';
    /** Which piece: `source` (inside the source's groups), `middle` (between
     *  the outermost frames), or `target`. */
    export const EDGE_SEGMENT = 'wf:edgeSegment';
    /** On a port of a group's frame: an edge ends (or starts) here, at the
     *  frame itself, instead of crossing it to a member. */
    export const GROUP_END = 'wf:groupEnd';
    /** On a group: it has edges between itself and its own members, drawn as
     *  one loop on the frame. */
    export const GROUP_LOOP = 'wf:groupLoop';
    /** On a group with a loop: what the edges it stands for said (their
     *  captions, their error messages), one line each, for the loop's tooltip. */
    export const GROUP_LOOP_NOTES = 'wf:groupLoopNotes';
    /** On a member of a group, a node or a group nested in it: the row the
     *  producer puts it in (a node's `meta.row`, a scope's `row`), the first
     *  row on top. */
    export const GROUP_ROW = 'wf:groupRow';
    /**
     * On a member of the root (a node, a group): where it stands along the
     * diagram's flow, a whole number from zero (`meta.rank` on a node, `rank`
     * on a group scope). With any member ranked, the root is laid out in
     * ranks, rank 0 first (`group-edges.ts`, `rootRankOptions`): a ladder of
     * layers, the stages of a pipeline. Edges run between ranks either way.
     */
    export const RANK = 'wf:rank';
    /** On a group: its members are laid out in rows (`GROUP_ROW`). */
    export const GROUP_ROWS = 'wf:groupRows';
    /** On a group: its members stand in one column, one under another in
     *  the order given (`column` on its scope, `meta.inner.column` on the
     *  node its frame opens): the steps of a sequence, as listed. */
    export const GROUP_COLUMN = 'wf:groupColumn';
    /** On a group: where the producer pins it (`pin: 'top'`), out of the flow
     *  of the diagram: in a band above everything else. */
    export const GROUP_PIN = 'wf:groupPin';
    /** On a group: its members are the rows of a list (`list` on its scope),
     *  one under another, each drawn as one row of text (`LIST_ROW`). */
    export const GROUP_LIST = 'wf:groupList';
    /** On a member of a list: what its row shows after its name (`ListRow`). */
    export const LIST_ROW = 'wf:listRow';
    /** On a group: the producer marks it as the one the diagram's flow starts
     *  in (`initial` on its scope): the initial state of a state machine. Not
     *  the pair of `GROUP_END`, which is where an edge meets a frame. */
    export const GROUP_INITIAL = 'wf:groupInitial';
    /** On a node: the lines of text a producer puts in it (`NodeLine[]`, from
     *  `meta.lines`): bands across the bottom of its body, their text drawn
     *  only close in. */
    export const NODE_LINES = 'wf:nodeLines';
    /** On a node: a few words its producer adds about it (`note` of the node
     *  in the document), said on its hover and in the panel. */
    export const NODE_NOTE = 'wf:nodeNote';
    /** On a node: what it says, wrapped (`string[]`, from `meta.summary`;
     *  node-summary.ts): a paragraph in its body, a code span in backticks. */
    export const NODE_SUMMARY = 'wf:nodeSummary';
    /** On a node: the lines a producer puts in its middle (`NodeBody`, from
     *  `meta.body`; node-body.ts): a column between the inputs' names and
     *  the outputs', their text drawn only close in. */
    export const NODE_BODY = 'wf:nodeBody';
    /** On a node that shows a picture: the room it keeps for it, and where the
     *  picture comes from (`NodePictureRoom`; node-picture.ts). Set as the
     *  node is sized; a run does not change it. */
    export const PICTURE_ROOM = 'wf:pictureRoom';
    /** On a node that shows a picture: what is at its path now
     *  (`NodePictureFacts`; node-picture.ts), at the step of the run shown. */
    export const PICTURE = 'wf:picture';
    /**
     * On a node whose flow runs down (a product's node, `stockNode` with
     * `direction: 'DOWN'`): its ports are on its top and bottom edges, and
     * this is the room their names take in its body (`NodePortRows`), the
     * inputs' under the header and the outputs' over the bottom edge. What
     * the node says and its lines are drawn between the two.
     */
    export const NODE_PORT_ROWS = 'wf:nodePortRows';
    /** On the root: the links drawn only while one of their ends is selected
     *  (`SelectionLink[]`, from the edges a producer marks `meta.onSelection`). */
    export const SELECTION_LINKS = 'wf:selectionLinks';
    /**
     * On the root: which way the flow of the diagram runs (`FlowDirection`),
     * `'DOWN'` for one laid out from the top down. Absent, it runs across the
     * page to the right. The selection trace reads a wire by it: one drawn
     * back against the flow (to the left, or up) is walked against its arrow.
     */
    export const FLOW_DIRECTION = 'wf:flowDirection';
    /**
     * On a node or an edge: its part in the selection trace, where it is not
     * the common one (a `TraceRole`). A node is on a path and passes it on,
     * and an edge is walked the way it is drawn, unless this says otherwise.
     */
    export const TRACE = 'wf:trace';
    /** On a node: the thing it is one drawing of (`meta.sameAs`). Selecting a
     *  node outlines the others that draw the same thing. */
    export const SAME_AS = 'wf:sameAs';
    /** On a state: the automaton starts in it (`meta.initial` of the node). */
    export const STATE_INITIAL = 'wf:stateInitial';
    /** On a transition: how wide the server takes its label to be drawn, in
     *  px, so that the client places it without measuring. */
    export const TRANSITION_LABEL_WIDTH = 'wf:transitionLabelWidth';
    /** On a transition: its place in the order its state tries its
     *  transitions in, from 1 (`meta.order` of the edge). Transitions of one
     *  state with the same place are tried in no order. */
    export const TRANSITION_ORDER = 'wf:transitionOrder';
    /** On a transition: the condition it is taken under, as the producer
     *  writes it (`meta.condition` of the edge). */
    export const TRANSITION_CONDITION = 'wf:transitionCondition';
    /** On a transition: the tokens its action takes and gives, as the
     *  producer writes them (`meta.tokens` of the edge): `In×384 → Out`. */
    export const TRANSITION_TOKENS = 'wf:transitionTokens';
    /**
     * On a state: the steps of the run of states it stands for. A run of
     * states each with one way in and one way out (a sequence a program goes
     * through) is drawn as one state that lists the actions taken along it,
     * in order (`automaton-compress.ts`); each step is `{ action, count }`,
     * `count` the times the action is taken in a row.
     */
    export const STATE_STEPS = 'wf:stateSteps';
    /** On a state that stands for a run: the names of the states it folds, in order. */
    export const STATE_FOLDED = 'wf:stateFolded';
    /**
     * On a transition into a state entered from many: it is drawn as a short
     * arrow at its source towards that state, ending in the state's name,
     * not as a curve across the drawing (`automaton-compress.ts`).
     */
    export const TRANSITION_STUB = 'wf:transitionStub';
    /**
     * On a state that folds a run, and on the first state of a run the reader
     * unfolded: the run's id, under which the choice is kept in the layout
     * file (`ToggleNodeOpenOperation`). The state draws the toggle: `+`
     * unfolds the run, `−` folds it again.
     */
    export const STATE_RUN = 'wf:stateRun';
    /** On the first state of an unfolded run (`STATE_RUN`): the run is open. */
    export const STATE_RUN_OPEN = 'wf:stateRunOpen';
    /**
     * On a state: its name in what the automaton is written in, as the
     * producer said (`meta.state`); a transition drawn from or to it names it
     * so. A state with none (one the producer draws that no transition is
     * written from, a run folded into one state) has no transition drawn
     * from or to it.
     */
    export const STATE_NAME = 'wf:stateName';
    /**
     * On a state the reader placed that nothing is written of yet: the
     * editor holds it, with the view's layout, until a transition from or to
     * it is written, which writes the state (`UNWRITTEN_STATE_ID_PREFIX`).
     */
    export const STATE_UNWRITTEN = 'wf:stateUnwritten';
}

/**
 * The parts a node or an edge can have in the selection trace
 * (`WorkflowDiagramMetadata.TRACE`), set by the server that builds the model.
 */
export namespace TraceRole {
    /**
     * On a node: it is only a frame around what it holds, as a group is. It
     * is never on a path. An edge cut at it is followed through its ports to
     * the node on the other side. This holds while the node holds a node:
     * drawn closed, or empty, it stands for what it would hold and is on a
     * path as any node, so a server can say it of a kind of node whether or
     * not one is open.
     */
    export const FRAME = 'frame';
    /**
     * On a node: a path reaches it and ends there. For what holds a value
     * from one step to the next (a register, a state variable): what writes
     * it leads to it, what reads it comes from it, and the two are not one
     * path through it. An edge into it or out of it is read by its arrow,
     * wherever the node is drawn: every piece of it across frames, and every
     * piece that shares a frame port with one of them. Selected, it is traced
     * as any node, and where what reads it leads back to what writes it the
     * trace is cut to those two, as on any cycle.
     */
    export const STOP = 'stop';
    /** On an edge: it is read by its arrow, wherever its ends are drawn (a call, a transition). */
    export const BY_ARROW = 'arrow';
    /**
     * On an edge: no path runs along it (an order between two nodes, which
     * is not a flow from one to the other). It joins the two nodes as the
     * server wrote it: it is not followed across a frame, so a server does
     * not cut it at one. Selected, it is drawn with its two ends, as any
     * edge.
     */
    export const OFF = 'off';
}

/**
 * The palette's group of the Transition tool, by its id: the element the
 * client shows only while a view allows drawing a transition
 * (`diagram-client.css`).
 */
export const TRANSITIONS_PALETTE_GROUP = 'palette-transitions';

/** The palette's group of the State tool, by its id. */
export const STATES_PALETTE_GROUP = 'palette-states';

/**
 * The element type a palette entry of a view's own creates places
 * (`VIEW_CREATES`): which one it is, is the entry's `create` arg.
 */
export const VIEW_CREATE_ELEMENT_TYPE = 'view-create';

/** The id of a state the editor holds (`STATE_UNWRITTEN`), by its name. */
export const UNWRITTEN_STATE_ID_PREFIX = 'unwritten-state:';

/** One thing a view lets the reader make (`VIEW_CREATES`), as its producer declared it. */
export interface ViewCreate {
    /** What the producer is told to make (`create`). */
    id: string;
    /** The palette entry's words. */
    label: string;
    description?: string;
    /** A codicon's name, without `codicon-`. */
    icon?: string;
    /** The palette group it is under, by its label. */
    group?: string;
    /** What placing it asks, in order: each answer goes to the producer under its `key`. */
    asks?: Array<{ key: string; prompt: string; value?: string }>;
}
/** What a view was asked of its producer by (`WorkflowDiagramMetadata.VIEW_REQUEST`). */
export interface ViewRequest {
    /** The unit's name, as the view was asked for by it. */
    networkName?: string;
    /** The view, when it is not the unit's structure. */
    view?: string;
    /** For a view of an instance: the root it was asked of, and the path of instances from it. */
    rootWorkflow?: string;
    instancePath?: string[];
    /** The file the view was asked of, when it is not the diagram's own. */
    graphSourceUri?: string;
}

/** The edits a view still allows (`VIEW_EDITS` on its root): none when it says none. */
export function viewEditsOf(rootArgs: Record<string, unknown> | undefined): string[] {
    const edits = rootArgs?.[WorkflowDiagramMetadata.VIEW_EDITS];
    return Array.isArray(edits) ? edits.filter((edit): edit is string => typeof edit === 'string' && edit !== '') : [];
}

/** What a view lets the reader make (`VIEW_CREATES` on its root): none when it says none, or says it wrongly. */
export function viewCreatesOf(rootArgs: Record<string, unknown> | undefined): ViewCreate[] {
    const creates = rootArgs?.[WorkflowDiagramMetadata.VIEW_CREATES];
    if (!Array.isArray(creates)) {
        return [];
    }
    const text = (value: unknown): string | undefined =>
        typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
    const out: ViewCreate[] = [];
    for (const entry of creates) {
        const id = text(entry?.id);
        const label = text(entry?.label);
        if (!id || !label || out.some(seen => seen.id === id)) {
            continue;
        }
        const asks = Array.isArray(entry.asks)
            ? entry.asks.flatMap((ask: any) => {
                const key = text(ask?.key);
                const prompt = text(ask?.prompt);
                // `create` names the entry to the producer: no answer takes its place.
                return key && key !== 'create' && prompt ? [{ key, prompt, ...(typeof ask.value === 'string' ? { value: ask.value } : {}) }] : [];
            })
            : [];
        const description = text(entry.description);
        const icon = text(entry.icon);
        const group = text(entry.group);
        out.push({
            id,
            label,
            ...(description ? { description } : {}),
            ...(icon ? { icon } : {}),
            ...(group ? { group } : {}),
            ...(asks.length > 0 ? { asks } : {})
        });
    }
    return out;
}

/** A field of find in the diagram, as a root names it in `SEARCH_FIELDS`. */
export interface SearchField {
    /** The key of the text it matches in a node's `SEARCH_TEXT`. */
    key: string;
    /** What its tab reads. */
    label: string;
    /** What its tab says on hover. */
    title?: string;
}

/** The fields of find a root names (`SEARCH_FIELDS`), those that are well formed. */
export function searchFieldsOf(rootArgs: Record<string, unknown> | undefined): SearchField[] {
    const fields = rootArgs?.[WorkflowDiagramMetadata.SEARCH_FIELDS];
    if (!Array.isArray(fields)) {
        return [];
    }
    const seen = new Set<string>();
    const out: SearchField[] = [];
    for (const field of fields) {
        const key = (field as { key?: unknown } | null)?.key;
        const label = (field as { label?: unknown } | null)?.label;
        const title = (field as { title?: unknown } | null)?.title;
        if (typeof key === 'string' && key !== '' && typeof label === 'string' && label !== '' && !seen.has(key)) {
            seen.add(key);
            out.push(typeof title === 'string' && title !== '' ? { key, label, title } : { key, label });
        }
    }
    return out;
}

/** What a drawn transition can be taken by (`TRANSITION_LABELS` on a root): none when it says none. */
export function transitionLabelsOf(rootArgs: Record<string, unknown> | undefined): Array<{ id: string; label: string; description?: string }> {
    const labels = rootArgs?.[WorkflowDiagramMetadata.TRANSITION_LABELS];
    return Array.isArray(labels)
        ? labels.filter((entry): entry is { id: string; label: string; description?: string } =>
            typeof entry?.id === 'string' && entry.id !== '' && typeof entry?.label === 'string')
        : [];
}

/**
 * Type guards for diagram element types
 */
export namespace WorkflowDiagramTypeGuards {
    /** Check if element is read-only (a derived element, or one the producer marked so) */
    export function isReadOnlyElement(type: string, args?: Record<string, unknown>): boolean {
        return args?.[WorkflowDiagramMetadata.IS_READ_ONLY] === true 
            || args?.[WorkflowDiagramMetadata.IS_VIRTUAL] === true;
    }
}
