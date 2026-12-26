/**
 * A catalog of the definitions a workspace holds.
 *
 * A diagram draws the instances of things defined elsewhere: an actor of a
 * network is made from an actor's definition, a node of a workflow from a
 * task's. The catalog is the list of those definitions, read from the
 * workspace's files by the product, and shown by the platform as a tree in a
 * view of the product's own, grouped by kind (or by project, then kind),
 * with a problems group for the files the product could not read.
 *
 * The product supplies a {@link DefinitionCatalogProvider}: the kinds, in the
 * order it wants them shown, how to find its projects in the workspace's
 * folders, how to index one project (whole, or only the files that
 * changed), and the globs of the files whose change calls for an index. The
 * platform supplies the rest: the tree, the watcher and its debounce, the
 * cancellation of an index a newer one replaces, the filter, the reveal of a
 * definition's source, the context keys of the view, and the rule of
 * workspace trust.
 *
 * Everything here is plain data, with URIs as strings (`Uri.toString()` in
 * VS Code): the same types serve the extension host and, later, a webview.
 * The contract grows by optional members only, each said absent on an
 * older platform, as the diagram profile does; {@link DEFINITION_CATALOG_CONTRACT}
 * changes only for a change an existing provider would misread.
 */

/**
 * The version of the contract a provider is written against: what
 * {@link DefinitionCatalogProvider.contract} must say, typed as this number
 * alone, so that a provider written for another does not compile against this
 * platform. At run time a provider that says a number this platform does not
 * read is not called: its view says it cannot show this provider, and why,
 * and the product's activation goes on.
 *
 * A later platform reads a provider that says 1 by this contract's meaning
 * for as long as it supports contract 1; one that no longer does says so in
 * the view, as above. It never reads a provider written for 1 by another
 * contract's meaning.
 */
export const DEFINITION_CATALOG_CONTRACT = 1 as const;

/** One kind of definition: a group of the tree. */
export interface DefinitionKind {
    /** The product's id for the kind, which {@link DefinitionItem.kind} names. */
    id: string;
    /** What the group says. */
    label: string;
    /**
     * The name of a codicon (`symbol-class`, `tools`): the icon of the group and
     * of its rows when the kind has no {@link icon}, and in a high-contrast
     * theme when it has both. Absent with no `icon`, a neutral symbol.
     */
    codicon?: string;
    /**
     * The product's own drawing of the kind, as image files: the icon of the
     * group and of its rows. See {@link DefinitionIconFiles}.
     */
    icon?: DefinitionIconFiles;
}

/**
 * A drawing of the product's own, one image file for light themes and one for
 * dark ones, by URI (an SVG or a PNG). VS Code draws a file as it is, in the
 * 16 pixels a codicon takes, and does not tint it with the theme: hence the
 * two. A high-contrast theme shows the `dark` file in a dark one and the
 * `light` file in a light one, unless a codicon is given too, which is then
 * shown instead, in the theme's own colours.
 *
 * An icon is a file the product ships in its extension, or a file of a
 * folder the product names to the catalog (`iconFolders`: the folder of
 * another installed extension that contributes a kind, for instance); never
 * a value read from the workspace. A product names no folder of the
 * workspace, and no folder it took from a file of the workspace. Each URI is
 * a URI string under one of those folders, as `Uri.joinPath(context
 * .extensionUri, 'media', 'agent.svg').toString()` gives it; a Windows file
 * path or a relative path is not one. The tree draws no file from anywhere
 * else: VS Code loads an icon's file as
 * soon as the row is drawn, so a URI the workspace chose could have it fetch
 * from a server of the workspace's choosing. Files of which either URI is
 * elsewhere are read as no files, and the codicon, if any, is shown instead;
 * so are files whose path below the folder holds a percent sign once decoded
 * (a file named `100%.svg`, or a `..` encoded twice).
 */
export interface DefinitionIconFiles {
    /** The file for light themes. */
    light: string;
    /** The file for dark themes. */
    dark: string;
}

/** A workspace folder, as a provider is given it. */
export interface DefinitionFolder {
    /** Its URI. */
    uri: string;
    /** Its name in the workspace. */
    name: string;
}

/**
 * One project of the workspace: what is indexed as a whole, and what the tree
 * groups by when the person asks for projects.
 */
export interface DefinitionProject {
    /** The product's id for it, unique in the workspace. */
    id: string;
    /** What the tree says of it. */
    label: string;
    /**
     * The URI of its folder. A changed file belongs to the project whose root
     * holds it, the deepest one when roots nest; a file under no root makes
     * the catalog look for the projects again.
     */
    root: string;
}

/** Where a definition, or a problem, is in its file. */
export interface DefinitionLocation {
    /** The file's URI. */
    uri: string;
    /** The line, from 0. */
    line: number;
    /** The column, from 0. Absent, the start of the line. */
    column?: number;
}

/** One definition: a row of the tree. */
export interface DefinitionItem {
    /** The product's id for it, unique in its project. */
    id: string;
    /** Its kind's id ({@link DefinitionKind.id}). A kind the provider does not list gets a group of its own, last. */
    kind: string;
    /** What the row says. */
    name: string;
    /** Said after the name, dimmed: a module, a signature. */
    detail?: string;
    /** A sentence or two, shown on hover. */
    summary?: string;
    /**
     * Its source. An item with one belongs to that file, and an index of that
     * file replaces it; an item with none is replaced only by an index of its
     * whole project, and its row reveals nothing.
     */
    location?: DefinitionLocation;
    /** Words the filter also matches, besides the name and the detail. */
    tags?: string[];
    /**
     * The row's own icon, for a definition of a variant of its kind that the
     * product draws otherwise (a tool that runs a script, beside one that runs
     * a program): it replaces the kind's icon on this row only, and the group
     * keeps the kind's. Read as {@link DefinitionKind.icon}.
     */
    icon?: DefinitionIconFiles;
    /** The row's own codicon, read as {@link DefinitionKind.codicon}. */
    codicon?: string;
    /**
     * How the definition is put on a diagram: the node the palette's row of
     * its kind creates, with the type already named. Absent, the row offers
     * no "Add to Diagram". See {@link DefinitionPlacement}.
     */
    place?: DefinitionPlacement;
}

/** The value of one argument of a placement: what an operation's `args` hold. */
export type PlacementArgument = string | number | boolean;

/**
 * The node a definition is put on a diagram as: the shape of a palette's row
 * (its element type, and the arguments the row gives its create operation),
 * with the definition's own type among the arguments, as the product's create
 * handler reads it. "Add to Diagram" sends the create operation the palette
 * would send, to the diagram editor in front, so that the product's own
 * create handler does what it does for the palette: the questions it must
 * ask, the write, the node's place, undo, and the outcome. Nothing else
 * writes a file.
 */
export interface DefinitionPlacement {
    /** The element type of the node, as the palette's row names it. */
    elementTypeId: string;
    /** The arguments of the create operation: the row's own, and the definition's type. */
    args?: Record<string, PlacementArgument>;
}

/** The diagram a definition would be put on: what {@link DefinitionCatalogProvider.canPlace} is asked about. */
export interface PlacementTarget {
    /** The URI of the file whose graph the diagram shows: the file a node would be written into. */
    uri: string;
    /** The URI of the diagram editor's own document: {@link uri}, or the file a nested view is shown inside. */
    documentUri: string;
    /** The root of the catalog's project that holds {@link uri}, the deepest one. Absent when no project holds it. */
    rootUri?: string;
    /** That project's id. */
    projectId?: string;
    /** The name of the graph the diagram shows, when the diagram says it. */
    view?: string;
    /** Whether the view takes no new node. The platform refuses a read-only view itself, before it asks. */
    readOnly: boolean;
}

/**
 * Whether a definition may go on a diagram: yes, with arguments to add to
 * its placement's, or no, with the reason the person is told.
 */
export type PlacementAnswer =
    | { ok: true; args?: Record<string, PlacementArgument> }
    | { ok: false; reason: string };

/**
 * What the catalog asks of the platform's place command (the profile's
 * `placeDefinition`), on the diagram editor in front: what it shows
 * (`target`), then to put the definition there (`place`).
 */
export interface DefinitionPlacementRequest {
    step: 'target' | 'place';
    /** The diagram editor's document, as the tab in front names it. */
    documentUri: string;
    /** The editor group of that tab: of two editors of one document, the one in front. */
    viewColumn?: number;
    /** For `place`: the operation, its arguments merged with those the provider's answer added. */
    placement?: DefinitionPlacement;
    /** For `place`: the definition, as the person is told of it (`task 'A'`). */
    label?: string;
    /**
     * For `place`: the view the provider's `canPlace` was asked about, as the
     * `target` step gave it. The command places nothing on an editor that
     * shows another view by then, or for a request that names none.
     */
    checked?: PlacementChecked;
}

/** The view a placement was checked for: the editor's document, the file it draws and its graph. */
export interface PlacementChecked {
    documentUri: string;
    uri: string;
    view?: string;
}

/** The place command's answer: the target, or that the placement is sent; or why not, in words for the person. */
export type DefinitionPlacementReply =
    | { ok: true; target?: Omit<PlacementTarget, 'rootUri' | 'projectId'> }
    | { ok: false; reason: string };

/** A file, or a part of one, that could not be read: a row of the problems group. */
export interface DefinitionFault {
    /** The file's URI. An index of that file replaces the faults it had. */
    uri: string;
    /** The line, from 0, when known. */
    line?: number;
    /** What went wrong, in the product's words. */
    message: string;
}

/** What one index of a project gives. */
export interface DefinitionIndex {
    items: DefinitionItem[];
    faults: DefinitionFault[];
    /**
     * Said when the index stopped short of the whole project (a budget of
     * files or time): the view shows it as its message, and the items found
     * are shown.
     */
    incomplete?: string;
}

/** What one index of a project is asked for. */
export interface DefinitionIndexRequest {
    /**
     * The files to index, by URI, when only these changed: the answer is about
     * them alone. Every item and fault the catalog holds of these files is
     * replaced by those of the answer, and those of the answer that are about
     * other files are dropped, so a provider whose definitions in one file
     * depend on other files does not say {@link DefinitionCatalogProvider.indexesFiles}.
     * A file that was deleted, or that was under a folder deleted or moved,
     * is among them, and the answer then has nothing of it. Absent, the whole
     * project.
     *
     * Only a provider that says {@link DefinitionCatalogProvider.indexesFiles}
     * is given files; another is asked for its whole project at each change.
     */
    files?: string[];
    /**
     * Whether the workspace is trusted. False only for a provider that says
     * {@link DefinitionCatalogProvider.readsUntrusted}: it reads the files as
     * text, and runs nothing of the workspace.
     */
    trusted: boolean;
}

/** The files whose change calls for an index. */
export interface DefinitionWatch {
    /**
     * Globs relative to each workspace folder (`**\/*.ext`). A change, a
     * creation or a deletion of a matching file is an index of that file (or
     * of its project), a quarter of a second after the first change of a
     * burst, as one index for the whole burst.
     */
    globs: string[];
    /**
     * Names of folders whose files are never indexed for a change, at any
     * depth below a project's root (or a workspace folder, for a file in no
     * project), besides `node_modules` and `.git` (a build tree: `out`,
     * `build`). A folder above the project's root is not looked at.
     */
    ignoreFolders?: string[];
    /**
     * Globs relative to each workspace folder of the files that mark a project
     * (`**\/pyproject.toml`, `**\/hdl.json`). A change, a creation or a deletion of
     * one makes the catalog look for the projects again, wherever it is, and
     * a change of another file under no project does nothing. Absent, a change
     * of any watched file under no project makes the catalog look for the
     * projects again, and a marker created inside a project is indexed as an
     * ordinary file of that project.
     */
    projectGlobs?: string[];
}

/** What a product supplies: its kinds and how to read its definitions. */
export interface DefinitionCatalogProvider {
    /** The contract this provider is written against: {@link DEFINITION_CATALOG_CONTRACT}. */
    contract: typeof DEFINITION_CATALOG_CONTRACT;
    /** The kinds, in the order the tree shows them. */
    kinds: DefinitionKind[];
    /**
     * The projects in the workspace's folders. Absent, each folder is a
     * project. Called again at a refresh, when the folders change, and when a
     * file that marks a project changes ({@link DefinitionWatch.projectGlobs});
     * one search runs at a time, and a reason to search again that comes
     * meanwhile is a search after it. The signal is aborted, and the answer
     * dropped, when a refresh or a change of the folders replaces the search,
     * when the catalog is disposed, and when the search takes longer than
     * {@link timeoutMs}.
     */
    findProjects?(folders: DefinitionFolder[], signal: AbortSignal): Promise<DefinitionProject[]> | DefinitionProject[];
    /**
     * One project's definitions. One index of a project runs at a time: the
     * changes that come meanwhile are indexed after it, in one request.
     *
     * The signal is aborted when a refresh, a change of the folders or the
     * disposal of the catalog replaces the index, and when the index takes
     * longer than {@link timeoutMs}. The catalog stops waiting at that moment:
     * the answer, if one comes, is dropped. A provider should honour the signal
     * and stop its work (end a process, close a session); one that does not
     * wastes that work, and its promise is no longer waited for. An index
     * that took too long is said in the problems group.
     *
     * A throw, or a rejection, is shown in the problems group, and the project
     * keeps what its last index gave. After an index of the whole project
     * failed, the next request for that project is for the whole project
     * (changes of some files included), and the failure stays in the problems
     * group until such an index succeeds. Two items with one `id` in a project:
     * the first is shown, and the other is said in the problems group.
     */
    index(project: DefinitionProject, request: DefinitionIndexRequest, signal: AbortSignal): Promise<DefinitionIndex> | DefinitionIndex;
    /**
     * True when {@link index} honours {@link DefinitionIndexRequest.files}: a
     * change then indexes only the files that changed. Absent, every change
     * indexes the whole project.
     */
    indexesFiles?: boolean;
    /**
     * True when the provider reads the workspace as text and runs none of it
     * (no interpreter, no build, no tool of the workspace, and no program
     * whose path a setting of the workspace can name): it is then called in
     * a workspace that is not trusted, with `trusted: false`. Absent, it is
     * not called there at all, and the view says the catalog waits for trust.
     * VS Code activates an extension in a workspace that is not trusted only
     * when its manifest declares `capabilities.untrustedWorkspaces`.
     */
    readsUntrusted?: boolean;
    /**
     * How long, in milliseconds, an index or a search for projects may take
     * before the catalog aborts it and says so in the problems group.
     * `Infinity` is no deadline. A number above what a timer of JavaScript
     * takes (2^31 - 1, about 24.8 days) is cut to it, and a value that is
     * not a positive number gives the default, a minute.
     */
    timeoutMs?: number;
    /** The files to watch. Absent, the catalog changes only at a refresh. */
    watch?: DefinitionWatch;
    /**
     * Whether `item` may go on the diagram `target` shows, asked before each
     * "Add to Diagram" of an item that has a {@link DefinitionItem.place}.
     * Refuse what the diagram's file cannot reach (a definition of another
     * project, one no import path leads to) and a graph put inside itself,
     * each with its reason; the answer's `args` are added to the placement's.
     * Absent, every placement is sent, and the product's create handler says
     * what it refuses. A throw is said as the reason.
     */
    canPlace?(item: DefinitionItem, target: PlacementTarget): Promise<PlacementAnswer> | PlacementAnswer;
}
