// Shared constants used by both the GLSP server and the diagram webview client.
// Keep these aligned with the CSS in `packages/diagram-client/src/diagram-client.css`.

export const WorkflowDiagramConstants = {
    // Text sizes (px)
    // A node's name in its header: bold, at the size `.header-label` draws it.
    HEADER_LABEL_FONT_SIZE_PX: 12,
    PORT_LABEL_FONT_SIZE_PX: 12,

    // Port label placement/geometry: the gap between a port's dot and its name.
    PORT_LABEL_GAP_PX: 3,

    // Node sizing helpers
    HEADER_LABEL_EXTRA_WIDTH_PX: 16,

    // Header height (px) – must match the rendered header in views.ts / HeaderCompartmentView.
    // Used by the server to align port Y positions below the header.
    HEADER_HEIGHT_PX: 24,

    // A node's name breaks between words past this width, onto at most
    // HEADER_MAX_LINES lines, each adding HEADER_LINE_HEIGHT_PX to the header
    // (header-lines.ts); the client spaces the lines the same.
    HEADER_WRAP_WIDTH_PX: 200,
    HEADER_MAX_LINES: 3,
    HEADER_LINE_HEIGHT_PX: 14,

    // Vertical padding between the bottom of the header and the top edge of the first port.
    // Using the same value for bottom padding keeps nodes visually symmetric.
    PORT_AREA_PADDING_PX: 6,

    // Port sizing used in the model and client views
    PORT_WIDTH_PX: 9,
    PORT_HEIGHT_PX: 7,

    // Vertical gap between adjacent port rows inside a node.
    // Increasing this improves readability when many ports are present.
    PORT_ROW_VERTICAL_GAP_PX: 14,

    // Padding between the port marker and the start of the label box column when
    // computing node width.
    PORT_LABEL_PADDING_PX: 8,

    // A bus port is a dot about a port's own size, with its toggle (+ or −)
    // inside: 10px across, the smallest that keeps the mark legible at 100%
    // (at 9 its arms blur into the ring). Its box is the dot, square, centred
    // on the node's border like every port's, and its name keeps a small
    // inset. A member of an open bus keeps a slot for its rail, so its name
    // sits under the bundle's, one step in.
    PORT_BUS_DOT_RADIUS_PX: 5,
    PORT_BUS_LABEL_INSET_PX: 2,
    PORT_BUS_RAIL_SLOT_PX: 12,
    /** Between a symbol pin said before a port's name and the name (`portLabelParts`). */
    PORT_LABEL_PIN_GAP_PX: 4,

    // Vertical band reserved below a node for its italic type label (the
    // `wf:footerTypeLabel`), when it has one.
    //
    // The label is drawn OUTSIDE the node body — at `height + 4` with a 10px
    // font — but it still occupies space on the canvas. Leaving it out of the
    // node's height made it invisible to everything that reasons about
    // geometry: ELK spaced nodes box-to-box and could drop a label onto the
    // node below, and both edge routers took the same boxes as obstacles, so a
    // route could pass straight through a label.
    //
    // So the height INCLUDES this band, and the client draws the body that much
    // shorter and places the label inside it. The node looks identical; the
    // geometry is now honest.
    NODE_FOOTER_LABEL_GAP_PX: 4,
    NODE_FOOTER_LABEL_HEIGHT_PX: 14,

    /** The lines of text a producer puts in a node (`meta.lines`): each a band
     *  across the bottom of its body. */
    NODE_LINE_HEIGHT_PX: 16,
    NODE_LINE_FONT_SIZE_PX: 10,
    NODE_LINE_PADDING_PX: 6,
    /** The most of a line that is drawn, in columns of its fixed-width font
     *  (a wide character takes two): the rest is for the property panel. */
    NODE_LINE_MAX_CHARS: 48,
    /** The most lines a node draws. */
    NODE_LINE_MAX_COUNT: 6,
    /** The most lines a node draws in its middle (`meta.body`), a long one
     *  broken onto several. */
    NODE_BODY_MAX_LINES: 12,

    /** What a node says, in a paragraph in its body (`meta.summary`,
     *  node-summary.ts): a clause's rule, a step's purpose. In the UI font,
     *  a code span in the editor's; the server wraps it. */
    SUMMARY_FONT_SIZE_PX: 11,
    SUMMARY_LINE_HEIGHT_PX: 15,
    /** Between the paragraph and the body's sides, and above and below it. */
    SUMMARY_PADDING_PX: 8,
    /** The width a paragraph asks of its node, unless it is shorter: a node
     *  as narrow as its name made a sentence a column of words. */
    SUMMARY_WIDTH_PX: 240,
    /** The most lines a paragraph draws: the last ends in an ellipsis when
     *  there is more. */
    SUMMARY_MAX_LINES: 4,

    /** A member of a list (a group whose scope says `list`): one row of
     *  text, its name, its first line and its type in columns of a
     *  fixed-width font, under the row before it. */
    LIST_ROW_HEIGHT_PX: 20,
    LIST_ROW_FONT_SIZE_PX: 11,
    /** Inside a row, before its first column and after its last. */
    LIST_ROW_PADDING_PX: 8,
    /** Inside a list's frame, round its rows (under its header): it holds them close. */
    LIST_FRAME_PADDING_PX: 8,
    /** Between two columns of a list. */
    LIST_ROW_COLUMN_GAP_PX: 14,
    /** The family's mark: a band down the row's left edge. */
    LIST_ROW_MARK_PX: 3,

    // Group containers (a producer's `group` scopes), drawn as a nested
    // region: a header band carrying the label on top, the members laid out
    // below it. The server pads the layout by these,
    // the client draws by them and keeps a dragged member inside them, so all
    // three agree on where the inside of a group is.
    GROUP_HEADER_HEIGHT_PX: 24,
    GROUP_PADDING_PX: 14,
    /** In the header band (group-title.ts): before the title and after the note, between the two, and each text's font size. */
    GROUP_TITLE_INSET_PX: 10,
    GROUP_TITLE_FONT_SIZE_PX: 11,
    GROUP_NOTE_GAP_PX: 16,
    GROUP_NOTE_FONT_SIZE_PX: 10,
    /** Before the word that edits the title, at the band's right end, after the note. */
    GROUP_EDIT_GAP_PX: 12,
    /** The widest a frame is made for a title that is a line of code, and for a note: what is longer is cut, and said whole on hover. */
    GROUP_TITLE_MAX_WIDTH_PX: 420,
    GROUP_NOTE_MAX_WIDTH_PX: 200,
    /** The point on a group's frame an edge passes through on its way in or out. */
    GROUP_BOUNDARY_PORT_SIZE_PX: 8,
    /** One under another on an open node's frame, the pins no edge ends on: a pin and its name above it. */
    FRAME_PIN_PITCH_PX: 22,
    /** The loop on a group's frame (edges between the group and its own members). */
    GROUP_LOOP_RADIUS_PX: 14,
    /** Between the band of pinned groups and the diagram under it, and between two pinned groups. */
    GROUP_PIN_GAP_PX: 40,
    /** Between two parts of a group that stand one under another (`GROUP_COLUMN`). */
    GROUP_PARTS_GAP_PX: 16,
    /** The least a group is drawn at: one that holds nothing still has a title to show and edges to end at. */
    GROUP_MIN_WIDTH_PX: 140,
    GROUP_MIN_HEIGHT_PX: 66,

    // An automaton: states (nodes of kind `state`) and the transitions
    // between them. The server sizes a state by its name and a transition's
    // label by its text; the client draws by the same numbers.
    STATE_HEIGHT_PX: 36,
    /** A state with no name is a circle of its height. */
    STATE_MIN_WIDTH_PX: 36,
    STATE_LABEL_FONT_SIZE_PX: 12,
    /** Between a state's rounded end and its name. */
    STATE_LABEL_PADDING_PX: 16,
    /** A transition's label: one line beside the line of its transition. */
    TRANSITION_LABEL_FONT_SIZE_PX: 11,
    TRANSITION_LABEL_HEIGHT_PX: 18,
    /** The badge a label opens with when its transition has a place in its state's order. */
    TRANSITION_ORDER_BADGE_PX: 14,
    /** The mark a label ends with when its transition has a condition. */
    TRANSITION_CONDITION_MARK_PX: 8,
    /** Between the parts of a label, and between a label and its line. */
    TRANSITION_LABEL_GAP_PX: 5,
    /** A state that stands for a run of states: one line per step under its name. */
    STATE_STEP_HEIGHT_PX: 17,
    STATE_STEP_FONT_SIZE_PX: 11,
    /** Under the last step of a run's state. */
    STATE_STEPS_BOTTOM_PX: 8,
    /** How many steps a run's state lists before a last line says how many more there are. */
    STATE_STEPS_SHOWN: 5,
    /** A transition drawn as a stub: how long its arrow is, and the chip with its target's name. */
    TRANSITION_STUB_PX: 30,
    TRANSITION_STUB_CHIP_HEIGHT_PX: 18,
    /** The room a state gives the toggle that unfolds or folds its run, at its right end. */
    STATE_RUN_TOGGLE_PX: 24,
} as const;
