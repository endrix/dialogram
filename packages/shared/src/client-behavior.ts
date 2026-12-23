/**
 * What the webview is told about the product behind a diagram, through
 * `window.diagramIdentifier.clientBehavior`. Each field names a behaviour;
 * the product supplies its truth value, and the client reads these instead of
 * comparing a product-identity string. One declaration for the host, the
 * toolkit and the webview.
 */
import type { NodeFamilySpec } from './diagram-seams';

/** One ACP connector as the platform read it (the known agents, the user's
 *  and the workspace's files): what an agent node may name. */
export interface AcpConnectorInfo {
    name: string;
    /** The connector's command resolves on the PATH. */
    available: boolean;
    /** discovered | user | workspace */
    source: string;
    command: string;
    /** The process also serves opencode's HTTP API (revert, message ids). */
    httpApi?: boolean;
    model?: string | null;
    mode?: string | null;
    env?: Record<string, string>;
}

export interface DiagramClientBehavior {
    /** The ACP connectors the property panel offers on an agent's `connector`;
     *  listed per document by the platform from the profile's `chat.acpConnector`. */
    acpConnectors?: AcpConnectorInfo[];
    /** Cross-file drill-down navigation resolves through the graph source model. */
    graphSourceNavigation?: boolean;
    /** Property panel renders the network-model sections and labels. */
    networkPropertySections?: boolean;
    /**
     * The product's words for a node's kind, as the property panel names it:
     * an `instance` of a definition (an Actor, a Module, a Task) and a
     * `network` instantiated in another (a Network, a Workflow). Unset, the
     * panel says Task and Network or Workflow.
     */
    kindLabels?: { instance?: string; network?: string };
    /**
     * The product's words for a run in the palette's header: `start` and
     * `stop` are the tooltip and the accessible name of the Run and Stop
     * icons, as plain text. Unset, empty or not a string, they are "Run
     * workflow" and "Stop workflow run". `edgeToggle: false` leaves out the
     * eye that hides what a run put on the edges, for a product whose runs put
     * nothing there; what one did put there is then always shown. It offers
     * nothing by itself: without a run driver there is no Run, Stop or eye.
     */
    run?: { start?: string; stop?: string; edgeToggle?: boolean };
    /**
     * Buttons of the palette's header a product does without, each `false` to
     * leave it out: `run` and `stop`, `feedback` (the highlight of the
     * connections that run back on a loop), `fit`, `export`, `find` (the
     * loupe), `select`, `eraser`, `marquee` (the box that selects),
     * `validate`, `grid`, and `debug` where GLSP's debug mode is loaded. One
     * left out is not made: no tooltip and no stop of the Tab key stays
     * behind. What `feedback` hid is then always shown. The eye is not here:
     * `run.edgeToggle` leaves it out. All shown by default; a name the
     * header has no button of is warned about.
     */
    paletteButtons?: {
        run?: boolean;
        stop?: boolean;
        feedback?: boolean;
        fit?: boolean;
        export?: boolean;
        find?: boolean;
        select?: boolean;
        eraser?: boolean;
        marquee?: boolean;
        validate?: boolean;
        grid?: boolean;
        debug?: boolean;
    };
    /** Cross-file navigation UI uses the network entity vocabulary. */
    networkNavigationLabels?: boolean;
    /** Sentinel option value/default for the agent CLI-tools "none" selection. */
    noneSentinel?: string;
    /** @deprecated Nothing reads it (node families decide the icon); accepted and ignored. */
    scriptInterpreterCommands?: string[];
    /**
     * Artwork for icon ids this product uses, keyed by id.
     *
     * A palette icon is only a CSS class — GLSP renders `<i class="codicon
     * codicon-<id>">` — so an icon exists only if some rule draws it. The
     * platform's own rules cannot carry a product's mark, so a product supplies
     * the image and the webview writes the rule.
     *
     * Each value is a complete `url(...)` source: a `data:image/svg+xml,...` URI
     * is the portable choice, since a webview cannot load arbitrary file paths.
     * `light`/`dark` are picked by the viewer's theme; give only `dark` and it is
     * used for both.
     */
    paletteIcons?: Record<string, { dark: string; light?: string }>;
    nodeFamilies?: NodeFamilySpec[];
    /** Where a nested workflow defined in another file opens: `in-place` shows it in
     *  this editor, as a view of the editor's root (one editor per hierarchy);
     *  `new-editor` (the default) opens the file in its own editor. */
    nestedNavigation?: 'in-place' | 'new-editor';
    /** Whether a double-click on a node that is not a network instance opens the
     *  source it references in the text editor. Off (the default), such a node
     *  does nothing on double-click. For a product whose leaves have a body of
     *  their own that no diagram shows yet: an HDL module or entity of processes
     *  and assignments lands at its definition. */
    doubleClickOpensSource?: boolean;
    /** Whether anything is written on a wire: the carried label (a width, a
     *  payload type), the queue badge and last-token button of a run, the
     *  index labels of a list connection. Default true. Off, an edge is its
     *  line, and the tooltip on hover still says what it carries. 'once': as
     *  true, but of the edges that leave or reach one port together with the
     *  same carried label, only the first writes it; the others say it in
     *  their tooltip (a node with many edges of one type, all on one trunk). */
    edgeCaptions?: boolean | 'once';
    /** Whether selecting an element draws its path: what leads to it in one
     *  colour, what it leads to in another, the rest faded. A node traces every
     *  path through it, an edge itself and its two ends, a container what feeds
     *  it and what it feeds across its frame; a path crosses group frames as
     *  its edge does. A state of an automaton traces one transition each way,
     *  by the transitions' direction: where it is come to from, where it
     *  goes. Beside links drawn on selection, all they keep in sight is left
     *  as it is. The model says which way the diagram runs (`FLOW_DIRECTION`
     *  on its root), and what part a node or an edge has in a trace where it
     *  is not the common one (`TRACE`: a frame, a node a path ends at, an
     *  edge read by its arrow, an edge no path runs along). Off by default. */
    selectionTrace?: boolean;
    /** Property-panel sections a product does without, each `false` to hide it:
     *  `ports` (the input and output port lists), `annotations` (the raw
     *  definition annotations), `parameters` (the definition's parameters; a
     *  producer's editable fields still show), `entityType` (Basic Info's Type
     *  row and its change-type button). All shown by default. */
    propertySections?: { ports?: boolean; annotations?: boolean; parameters?: boolean; entityType?: boolean };
    /** The property panel shows a view's own properties (its name, then the
     *  facts its producer states for it, `graph.meta.facts`) while nothing is
     *  selected, for a view that has facts: from the first model on, in place
     *  of the "Select an element" hint, and again when a click on nothing
     *  clears a node's selection or a surface's. Not over a surface's
     *  selection, nor over a field that has the focus or holds text typed and
     *  not committed (by an Enter the field takes, or the change of a field
     *  marked `data-commits-on="change"`). The pin keeps the panel visible,
     *  as its button says, and keeps no content. Escape on a surface's
     *  selection shows the view's properties, with or without this. Off by
     *  default: the panel opens on the hint and keeps what it shows on a
     *  deselection, and a double click on the background shows the view's
     *  properties, as it does either way (diagram-client README, "A view's
     *  own facts"). */
    viewFactsWhileNothingSelected?: boolean;
    /** What the hierarchy outline panel is called (its title and its button's
     *  tooltip); "Hierarchy" by default. */
    outlineTitle?: string;
    /** The VS Code command that carries out what a producer offers on a node
     *  or on the canvas (`meta.actions`, node-actions.ts), called with one
     *  `NodeActionRequest`. Without it the actions are neither offered nor
     *  done. */
    nodeActionCommand?: string;
    /**
     * The zoom range the reader can reach, in CSS pixels per model unit;
     * GLSP's 0.1 to 20 when absent. Both must be positive and finite, `min`
     * below `max`, or the range is ignored with a warning. A diagram surface's
     * own `zoomLimits` wins over this one. A `min` below 0.1 also widens the
     * scroll range, so the floor can be reached on a wide canvas.
     */
    zoomLimits?: { min: number; max: number };
    /**
     * What a view shows the first time it is opened. Absent, the content is
     * fitted into the canvas clear of the palette and the other overlays, no
     * larger than drawn (nor than `fitMaxZoom`): a drawing that fits at zoom
     * 1 is shown at zoom 1, a larger one is made smaller until it fits.
     * `center` centres it at zoom 1 whatever its size, and `fit` fits it as
     * Fit does, magnified if it is small. Done once per view, as soon as the
     * content has bounds (a diagram surface's included), and once more when
     * it was done before VS Code sized the webview's frame; a view navigated
     * back to returns to where it was left, as before.
     */
    initialView?: 'center' | 'fit';
    /**
     * The largest zoom a fit takes, in CSS pixels per model unit: the first
     * view's fit (with no `initialView`, where it is never above 1 either,
     * and with `'fit'`), Fit, and a surface's `reveal` with `fit`. A fit that
     * names its own `maxZoom` keeps it. Absent, Fit and a `'fit'` first view
     * zoom as far as the zoom range lets them, so a diagram of two small
     * boxes is magnified many times; `1` keeps it at its drawn size.
     * Positive and finite, or it is ignored with a warning. The zoom limits
     * win over it: a cap below `zoomLimits.min` fits at that minimum.
     */
    fitMaxZoom?: number;
    /**
     * Whether the host has a chat backend behind this diagram.
     *
     * Derived by the platform from `DiagramProfile.chat`, not supplied by a
     * product: the two must agree, and a field a product sets by hand is a field
     * it can set wrongly. Read it, do not write it.
     *
     * The stock feature module boots a chat panel eagerly. When the host has no
     * chat backend, that panel opened, sent its first message into a host with no
     * handler for it, logged an unknown-method error, and timed out five seconds
     * later — leaving a chat button that could never answer. A consumer that
     * composes the stock features without configuring chat is a normal thing to
     * be; the platform documents that module as the stock product's feature set,
     * which is precisely the case that has to degrade quietly.
     */
    chatBackend?: boolean;
    /**
     * Whether a run can be resumed at a step of its queue trace, which turns on
     * the stepper's resume button and "Rerun from here". Derived from the
     * product's run arguments for it (`cliResumeArgs`), not set by hand.
     */
    resumeAtStep?: boolean;
    /**
     * The profile's status source, as the diagram's context menu offers it:
     * its label and its two commands. Derived by the platform from
     * `DiagramProfile.statusSource`, like {@link chatBackend}; read it, do not
     * write it.
     */
    statusSource?: { label: string; showCommand: string; clearCommand: string };
    /**
     * Whether a run driver is behind this diagram: the Run and Stop buttons are
     * offered exactly then. Derived by the platform from `DiagramProfile.runDriver`,
     * like {@link chatBackend}; read it, do not write it. A button that invokes a
     * command nothing registered, or a CLI subcommand that does not exist, is
     * worse than no button.
     */
    runDriver?: boolean;
}

/**
 * The fields a product may set. The other five ({@link DiagramClientBehavior.chatBackend},
 * `acpConnectors`, `resumeAtStep`, `statusSource`, `runDriver`) the platform
 * derives on the way to the webview; a product-facing type that declared them
 * would invite setting them by hand, the one way the two halves could disagree.
 */
export type ProductClientBehavior = Omit<DiagramClientBehavior, 'chatBackend' | 'acpConnectors' | 'resumeAtStep' | 'statusSource' | 'runDriver'>;
