# Proposal: a catalog of the workspace's definitions, beside the diagram

**Status:** phase 1 implemented (the contract and the tree, `@dialogram/extension-core/catalog`); phases 2 to 5 proposed.
**Affects:** dialogram (`shared`, `extension-core`, later `diagram-client` and
`sidecar-toolkit`), each editor that adopts it (wfpy-ide first), and later
wfpy (one query op).

A diagram draws instances of things defined elsewhere: a node of a workflow
is made from a task, an agent or a nested workflow defined in some file of
the project. Today a person finds those definitions in the palette of one
open diagram, one file's worth at a time. This proposes a catalog of every
definition the workspace holds, in a view of the editor's own in the activity
bar, grouped by kind in the editor's order, and a way to put a definition from
it onto the open diagram.

The question that started it was whether a person can drag a row of such a
tree onto the diagram. With today's API they cannot, on the systems where it
was run and read: VS Code and Chromium both stop that drag, for reasons no
extension can change (below). The catalog therefore offers the
tree for finding and opening definitions, commands on its rows for adding one
to the diagram, and a panel inside the diagram where the drag does work.

## What VS Code allows

Each statement below says how it is known: **run** (shown by a probe
extension, described at the end of this section), **source** (read in VS
Code's or Chromium's source, at the version given) or **inferred**.

### The view

- An activity bar container and its views are static: `viewsContainers` and
  `views` in the extension's own manifest. A library cannot add one at run
  time. It can do everything else at run time: the tree's data, its message,
  its description, its context keys, and the commands its menus name (the
  menus are static too). **Run.**
- The welcome content of an empty view (`viewsWelcome`, with command links)
  is chosen by a `when` clause, so a context key the catalog sets lets the
  view say why it is empty. **Run.** A view activates its extension by itself
  (`onView:<id>`, implicit since VS Code 1.74). **Run.**
- Two extensions that declare the same container id get one container with
  both their views, under the icon and title of the extension registered
  first (`registerCustomViewContainer` in `viewsExtensionPoint.ts` reuses an
  existing id). **Run** and **source.** The icon a person sees would then
  depend on load order, so each editor keeps its own container.

### The drag

The probe's tree had a `TreeDragAndDropController` with a MIME type of its
own; its custom editor was a webview that logged every drag event it
received, with the data and the drop's position.

| Drag | Shift held | What reached the diagram's webview |
|---|---|---|
| tree row onto the diagram | no | nothing (`handleDrag` was called) |
| tree row onto the diagram | yes | nothing |
| row of a webview view in the same container onto the diagram | no or yes | nothing; the source's `dragend` said `dropEffect: none` |
| element inside the diagram's webview onto its canvas | no | `dragenter`, `dragover` and `drop`, with the data and the position |
| tree row onto a text editor | no or yes | the `DocumentDropEditProvider` was called with the tree's data |
| tree row whose drag carries `text/uri-list`, onto the diagram | no | the editor group opened the definition's file over the diagram |

All **run**. The fourth row is the control: the harness drives a real HTML5
drag into the webview, so the empty rows are not the harness's doing.

Two mechanisms stop the drag, and either one is enough.

1. **VS Code turns a visible webview editor off during a workbench drag.**
   Each webview editor, while it is visible, registers a
   `WebviewWindowDragMonitor` (`src/vs/workbench/contrib/webview/browser/webviewWindowDragMonitor.ts`,
   created in `webviewEditor.ts` for the editor's own webview) on the
   workbench window. On `dragstart`, and on each `drag` or `dragover` without
   Shift, it sets `pointer-events: none` on that editor's webview so that the
   editor area's drop overlay gets the drop; with Shift held it sets them
   back. **Source**, and **run**: a recorder in the workbench page saw
   `pointer-events` go to `none` at the start of the drag and back to `auto`
   once Shift was down.
2. **Chromium refuses a drag started in a page over a frame of another
   origin.** Two checks do it, both the fix of crbug.com/59081, and which one
   applies depends on where Chromium put the frame.
   - For frames in one renderer process, the renderer refuses it:
     `DragController::TryDocumentDrag`
     (`third_party/blink/renderer/core/page/drag_controller.cc`, "the
     renderer-side check ... to prevent drags between cross-origin frames
     within the same page") returns without a drop when the document under
     the pointer cannot access the origin of the document that started the
     drag.
   - For frames in two processes, the browser refuses it first:
     `WebContentsViewDragSecurityInfo::IsValidDragTarget`
     (`content/browser/web_contents/web_contents_view_drag_security_info.cc`)
     lets a drag that the page started reach only a frame of the same site
     instance group, and leaves the rest to the renderer's check.
   A webview is an iframe of its own origin (`vscode-webview://<id>`) and the
   workbench is `vscode-file://vscode-app`, so either check refuses the
   drag. With Shift held the webview is under the pointer and still receives
   nothing: in the recorder, the workbench stops receiving events at the
   webview's edge, the webview's own listeners receive none, and the drag
   ends without a drop. **Source** and **run**.

The second is why Shift does not help, and why a palette in a webview view
does not help either: its rows are in yet another origin. VS Code's Shift is
for drags that start outside the window (a file from the desktop), which
Chromium lets into any frame. A text editor takes the tree's drop because it
is part of the workbench page.

Had the data crossed, it would have been: each of the tree's MIME types with
an empty value, plus `application/vnd.code.tree.<treeid>` with the item
handles (`treeView.ts`); the values that `handleDrag` sets stay in the
extension host and reach only VS Code's own drop targets. **Source**, and the
types **run**.

**Versions.** Run on VS Code 1.149.1 (commit `b26542a`, Electron 43.8.13,
Chromium 150.0.7871.250) on Linux, X11. VS Code's files were read at that
commit. Chromium's files were read on its 150 branch (`refs/branch-heads/7871`,
on 23 December 2026): the renderer's check at lines 443 to 456 of
`drag_controller.cc`, the browser's at line 69 of
`web_contents_view_drag_security_info.cc`.

**Elsewhere.** The claim is that the drag cannot be made to work with today's
API on the systems where it was run and read, not on every system.

- **Linux**: run, as above.
- **Windows**: not run. It draws its web contents through the same Aura view
  as Linux (`content/browser/web_contents/web_contents_view_aura.cc`), whose
  drag enter, over and drop call `IsValidDragTarget` (lines 1502, 1601, 1776,
  1849 and 1961 on the 150 branch), and the renderer's check and the monitor
  are the same code. **Source.**
- **macOS**: not run. Its drag destination
  (`content/browser/web_contents/web_drag_dest_mac.mm`) calls
  `IsValidDragTarget` on drag enter, update and drop (lines 324, 489 and 623
  on the 150 branch), and the renderer's check and the monitor are the same
  code. **Source.**
- **A remote window** (SSH, containers, WSL) draws its webviews in the local
  window, so it is the local system's case. **Inferred.**
- **VS Code for the Web** depends on the browser: a browser built on Chromium
  has the renderer's check above, and Firefox and Safari were neither run nor
  read. **Inferred** for Chromium.
- **Editors derived from VS Code** on Electron share the webview code and
  Chromium. **Inferred.**

**What was run.** A probe extension, kept out of this repository, with a
tree view that has a drag controller, a webview view with draggable rows in
the same container, a custom editor whose webview logs every drag event and
adds a node where something is dropped, an inline "add" command on the tree's
rows, a placement mode (the next click on the canvas places), and a document
drop provider for text editors. It ran in VS Code under a private X server,
driven by real pointer and key events (XTEST), with a recorder injected into
the workbench page and the webview through the DevTools protocol. A second
extension with the same container id tested the merge of containers.

### The other ways in

- **A command on the row** ("Add to Diagram", inline and in the context menu)
  adds the definition to the diagram last focused, at a free place. **Run.**
- **A placement mode** ("Place on Diagram") arms the diagram; the next click
  on the canvas places the node there; Escape cancels. **Run.** In Dialogram
  this is GLSP's node creation tool, which the palette already uses.
- **A panel inside the diagram's webview** with the same list, whose rows are
  dragged onto the canvas. A drag within one frame works. **Run.** This is
  the gesture that was asked for, in the one place it can work.
- **A drop on the text editor of the source file** works with or without
  Shift, through `languages.registerDocumentDropEditProvider`. **Run.** It
  writes text, not a diagram edit; a later step for the editors that want it.
- **`text/uri-list` on the tree's drag**: never, for a catalog. A drop on the
  diagram then opens the definition's file in the diagram's group, which reads
  as the diagram being replaced. **Run.**

A native tree gets type-to-find, arrow keys, the context menu key and screen
reader labels for nothing. Every inline action must also be in the context
menu, since an inline button is reachable by pointer only.

## What happens today in Dialogram

Line references are to `packages/` at `50e3284`.

- **How an editor is built.** In library mode the editor bundles
  `@dialogram/*` and activates in two steps: its light bundle calls
  `activateLazyPlatform` (`extension-core/src/lazy.ts`), which registers a
  stand-in for each command of the manifest; the first one used loads the
  second bundle, which makes a `DiagramProfile` and calls
  `activateProfileRuntime`. A stand-in adopts a handler registered before the
  load and runs it at once, so a command the light bundle registers loads
  nothing (`extension/lazy/lazy-platform.ts`, `CommandStandIn.adopt`).
- **How a node is created.** The palette's rows are `EntityPaletteItemSpec`
  (`shared/src/diagram-seams.ts`: an `elementTypeId`, a label, an icon,
  `args`). A row arms GLSP's node creation tool; a click sends a
  `CreateNodeOperation` with the location and the row's args. The toolkit's
  handler (`sidecar-toolkit/src/server/operations/create-node-handler.ts`)
  skips the type pick when `args.type` names it, asks the instance name and
  the required arguments, saves the click as the node's position, and makes
  the edit undoable as one step.
- **How the outcome is said.** `shared/src/edit-outcome.ts`: written with the
  producer's warnings, refused with its code and message, or unanswered.
- **Panels inside the diagram.** The hierarchy outline is a floating panel in
  the webview, fed by the host a page at a time with a filter
  (`shared/src/outline-pages.ts`).
- **What the catalog must not know.** The neutrality gates
  (`scripts/check-neutrality.sh`) refuse product vocabulary in the core
  packages and a source extension written into them. So the contract says
  "definition", "kind" and "project", and the files to watch are the
  provider's globs.

## The design

### What the editor supplies and what Dialogram supplies

The editor supplies the **list** and the **rules**: its projects, its kinds in
its order, each definition with its name, where it is defined, and (phase 2)
what a `CreateNodeOperation` for it carries and whether it can go on a given
diagram. Dialogram supplies the **view and the gestures**: the tree, the
grouping, the watch, the refresh, the reveal, the filter, the trust rule, and
(phase 2) Add, Place, the in-diagram panel and its drop, handed to the
editor's own create handler.

### The contract (`shared/src/definition-catalog.ts`, phase 1)

Plain data, with URIs as strings, so that the same types serve the extension
host and a webview.

- `DEFINITION_CATALOG_CONTRACT = 1`, which a provider repeats in `contract`,
  typed as that number alone: a provider written for another number does not
  compile. At run time a provider that says a number the platform does not
  read is not called, and the view says it cannot show it, and why; nothing
  is thrown out of the product's activation. A later platform reads a
  provider that says 1 by this contract's meaning for as long as it
  supports 1, and says so in the view once it does not.
- `DefinitionKind { id, label, codicon?, icon? }`: a group of the tree; the
  provider's array order is the tree's order. `icon` is the product's own
  drawing, `{ light, dark }`, two image files by URI: VS Code draws a file
  as it is, untinted, in a codicon's 16 pixels, hence one for each kind of
  theme. In a high-contrast theme VS Code shows the `dark` file in a dark
  one and the `light` file in a light one; a kind that gives a codicon as
  well shows the codicon there instead, in the theme's own colours. A
  codicon is drawn in the plain colour of icons (`icon.foreground`), not
  the tint VS Code gives the `symbol-*` codicons in its workbench: a row
  stands for the kind a product's palette draws plain. An icon is a file
  the product ships, never a value read from the workspace: both URIs must
  name files under the extension's own folder (`context.extensionUri`: the
  same scheme and authority, and a path under its path once `.` and `..`
  are resolved), or the files are read as none and the codicon is shown.
  VS Code loads an icon's file as soon as the row is drawn, and its
  workbench takes images from any `https:` origin, so a URI from a file
  of the workspace would let an untrusted workspace have VS Code contact a
  server of its choice, which `readsUntrusted` says cannot happen. The rule
  compares to the folder, not to a list of schemes, so it holds the same
  in a remote window and in VS Code for the Web. A product may name more
  folders (`iconFolders`), each held to the same rule: the folder of
  another installed extension that contributes a kind, whose drawing the
  product passes on; never a folder of the workspace. The list is fixed at
  registration, as the kinds are.
- An item may carry an icon of its own (`DefinitionItem.icon`, `codicon`),
  which replaces its kind's on its row only; the group's row keeps the
  kind's. An editor whose nodes of one kind are told apart by their drawing
  (a tool that runs a script beside one that runs a program) shows the same
  difference in the tree, and the group stays one kind.
- `DefinitionProject { id, label, root }`: what is indexed as a whole. A
  changed file belongs to the deepest project root that holds it.
- `DefinitionItem { id, kind, name, detail?, summary?, location?, tags?,
  icon?, codicon? }`.
  An item with a `location` belongs to that file; one without is replaced
  only by an index of its whole project.
- `DefinitionFault { uri, line?, message }`: a file that could not be read.
- `DefinitionIndex { items, faults, incomplete? }`.
- `DefinitionIndexRequest { files?, trusted }`: `files` is given only to a
  provider that says `indexesFiles`; the answer is then about those files
  alone, and replaces what the catalog held of them. A deleted file is among
  them, and the answer has nothing of it.
- `DefinitionCatalogProvider { contract, kinds, findProjects?, index,
  indexesFiles?, readsUntrusted?, timeoutMs?, watch? }`, with `watch { globs,
  ignoreFolders?, projectGlobs? }`. Without `findProjects`, each workspace
  folder is a project. `projectGlobs` names the files that mark a project.
- The abort signal given to `findProjects` and `index`: a provider should
  honour it. The catalog stops waiting at the abort whether the provider
  answers or not, and at `timeoutMs` (a minute by default) it aborts the
  signal itself and says so under Problems, so a provider that never answers
  holds neither the progress nor a refresh. `Infinity` is no deadline, a
  value past what a timer takes (2^31 - 1 ms) is cut to it, and a value that
  is not a positive number gives the default.

### The tree (`@dialogram/extension-core/catalog`, phase 1)

`registerDefinitionCatalog(context, { viewId, provider, commands?,
contextKey?, debounceMs? })` returns a handle with `refresh(projectId?)`,
`reveal(itemId)`, `snapshot()`, `onDidChange` and `dispose`.

- **Light.** The entry imports VS Code and the contract only, never the
  index of `@dialogram/shared` (which brings GLSP's protocol);
  `test/lazy-entry-light.test.ts` bundles it alone and with the lazy
  platform, and fails on any GLSP, inversify, layout, diagram server or chat
  module in the bundle. A product registers its catalog in its light bundle.
  Its commands then are stand-ins of the lazy platform all the same, for
  those the manifest names, but each adopts the catalog's handler, registered
  before the platform loads, and runs it at once: using one loads nothing
  (`CommandStandIn.adopt`, and the test "runs the catalog's commands the
  manifest names at once, without loading the platform").
- **Grouping.** By kind (the default), each row naming its project when there
  are several, or by project and then kind; the choice is kept per workspace.
  A kind the provider does not list gets a group after the listed ones; an
  empty kind is not shown.
- **Watch and debounce.** One watcher per workspace folder and glob, one per
  folder and marker glob, and one per folder for every path, which hears the
  creations and deletions only: VS Code reports a folder deleted or moved as
  one event for the folder, which no glob of files matches
  (`createFileSystemWatcher` in `vscode.d.ts`). A folder deleted or moved
  away is each file the catalog holds under it; a folder created or moved in
  is the watched files under it (`workspace.findFiles` under that folder,
  the ignored folders left out), or its project whole for a provider that
  does not index files. A change, creation or deletion is held for a quarter
  of a second from the first change of a burst, and the burst becomes one
  request per project. A file or folder under `node_modules`, `.git` or a
  folder the provider names, below the project's root or the workspace
  folder (never above it), is never a change.
- **One index of a project at a time.** Changes that come while a project's
  index runs wait for it and are indexed after it, in one request, so that
  steady changes cannot keep an index from ending. Only a refresh, a change
  of the workspace's folders and the disposal abort a running index; its
  answer is then dropped even if it comes. The search for projects is held to
  the same rule: one at a time, and a reason to search again that comes
  meanwhile is a search after it.
- **Where a project begins.** With `projectGlobs`, a change of a marker
  makes the catalog look for the projects again, wherever it is, and a
  change of another file under no project does nothing. Without them, a
  changed file under no project makes the catalog look for the projects
  again. After a search only the projects that are new, that moved, or that
  nest in or hold one that did, are indexed again.
- **Ids.** Two items of one id in a project: the first is shown, and the
  other is a row of the Problems group at its file and line. The tree's own
  ids escape each part, so the ids of two projects never meet.
- **Faults and failures.** A provider that throws, rejects or takes longer
  than `timeoutMs` keeps its project's last index; the failure is a row of the
  Problems group until an index of the project succeeds, as is each fault,
  which opens its file at its line. After an index of the whole project
  failed, the next request for it is for the whole project, a change of one
  file included, and its failure stays until such an index succeeds: an index
  of one file never makes a project that was not read look read.
- **The tree's own work.** VS Code is asked to draw the tree again only when
  what it shows changed (the items, faults or failures, the grouping, the
  filter), at most once in a tenth of a second and once more when the
  indexes end: a refresh of 50 projects draws it once, where it drew it 102
  times. Only the groups whose rows, or own row, changed are drawn again
  (the same objects VS Code was given, since it finds an element by the
  object), or the whole tree when its top rows changed. A kind's group of
  more than 200 definitions starts collapsed, so that a change does not make
  VS Code draw thousands of rows. In a development host with 20,000
  definitions in four groups of 5,000, one changed file took, as the median
  of seven, 180 ms of the extension host's CPU and 40 ms of the renderer's
  with the groups collapsed, and 370 ms and 270 ms with all four open,
  against 890 ms and 1,590 ms for the first version of this code, open.
- **Screen readers.** Each row has its own label for a screen reader
  (`accessibilityInformation`): a definition says its kind, name, detail,
  project, file and line; a problem says its file and line, or its project;
  a project and a group say their counts. A tooltip alone would replace the
  label and the description as the row's name.
- **Workspace trust.** In a workspace that is not trusted, nothing of the
  provider is called (neither `findProjects` nor `index`) unless it says
  `readsUntrusted`, which means it reads the files as text and runs nothing of
  the workspace; it is then told `trusted: false`. Otherwise the state key
  says `untrusted`, the view says why it is empty, and the catalog indexes
  once trust is granted, without a reload. The reason is the product's
  welcome content for that state when the manifest has one, and the view's
  message otherwise: VS Code hides a view's welcome content while the view
  has a message (`TreeViewPane.shouldShowWelcome` in `treeView.ts`).
- **State for the manifest.** `<view>.state` (`untrusted`, `indexing`,
  `empty`, `ready`, `unsupported`), `<view>.hasDefinitions`, `<view>.groupBy`
  and `<view>.filtered`. The first index runs when the view is first shown.
  The values are public through `when` clauses, and a later version may add
  one: welcome content tests for the value it means
  (`<view>.state == empty`), never for the absence of another
  (`<view>.state != ready`).
- **Commands**, registered under the view's id unless the product names
  others: `refresh`, `filter`, `clearFilter`, `groupBy` and `reveal`. The
  filter matches a definition's name, detail and tags, and is said in the
  view's message: a view's description is not shown when it is the only
  view of its container.
- **No drag controller.** A drag that does nothing on the diagram teaches the
  wrong gesture.

### Limits of phase 1

- The untrusted path runs only for an extension whose manifest declares
  `capabilities.untrustedWorkspaces`: without it VS Code does not activate the
  extension in Restricted Mode. A provider's `readsUntrusted` counts the
  workspace's own settings: a program whose path a workspace setting can name
  is a program of the workspace.
- The catalog reads the disk: what an editor holds unsaved is not in it, and
  a folder that `files.watcherExclude` leaves out sends no change.
- A file belongs to the deepest project root that holds it. A file in two
  projects, or one outside its project's root, is not expressed.
- With per-file indexing, an answer's items about other files are dropped, so
  a provider whose definitions in one file depend on other files does not
  say `indexesFiles`.
- The filter applies when its text is entered, and the Problems group is not
  filtered.
- The state values are public through `when` clauses: a later version may add
  values, and welcome content tests for the value it means, as above.

### On the diagram (phase 2)

Of these, Add to Diagram is built (below, "Add to Diagram, as built"); Place
on Diagram, the panel in the diagram and its drop are not, by the decision of
2026-12-26 ("Decided").

- `DefinitionItem.place?: { elementTypeId, args }`: the shape of a palette
  row. Putting a definition on a diagram sends the `CreateNodeOperation` the
  palette would send, with the type already named, so every editor's own
  create handler does what it does today (the questions it must ask, the
  write, the position, undo, the outcome).
- `DefinitionCatalogProvider.canPlace?(item, target)` with
  `PlacementTarget { uri, rootUri, view?, readOnly }` and
  `PlacementAnswer = { ok: true, args? } | { ok: false, reason }`: a
  definition another import root cannot reach, a workflow on its own view,
  or a read-only view is refused with the reason.
- "Add to Diagram" and "Place on Diagram" on the tree's rows, and a panel in
  the diagram's webview that pages the catalog through the host (as the
  outline does) and whose rows are dragged onto the canvas.

### Add to Diagram, as built

- **The contract.** `DefinitionItem.place?: DefinitionPlacement`
  (`{ elementTypeId, args? }`, a palette row's shape) and
  `DefinitionCatalogProvider.canPlace?(item, target)`, with
  `PlacementTarget { uri, documentUri, rootUri?, projectId?, view?, readOnly }`
  and `PlacementAnswer = { ok: true, args? } | { ok: false, reason }`. Both
  are optional: `contract` stays 1, and a provider of phase 1 compiles and
  behaves the same (its rows have no `place`, and the command says so).
- **The tree.** `DefinitionCatalogOptions.placement { viewType, command }`
  names the product's diagram editor and the platform's place command (the
  profile's `commands.placeDefinition`). With it, a row whose definition has
  a `place` has the context value `definition.placeable` (or
  `definitionWithoutSource.placeable`), for the manifest's menus
  (`viewItem =~ /\.placeable$/`: the row's context menu and its inline
  button), and the command `addToDiagram` (default `<viewId>.addToDiagram`)
  puts the row's definition, or the selected row's when given none (a
  keybinding), on the diagram editor in front. From the keyboard it is the
  row's context menu (the menu key or Shift+F10 on the focused row): a
  command run from the Command Palette is given no row, and the tree's
  selection does not follow the keyboard's focus. The tree
  stays in the light bundle: it reaches the diagram only through that
  command.
- **The diagram in front** is the tab in front of VS Code's active editor
  group, when it is a custom editor of `viewType`. When the tree has the
  focus, the active group is still the one last used in the editor area. Of
  two diagram editors of one file in two groups, the one of the active group;
  of two in one group, the one used last. A diagram open but not in front is
  not used. The entry is not disabled with no diagram in front: it says to
  open one.
- **The steps.** The command asks the platform what the editor shows
  (`step: 'target'`: the file whose graph is drawn, a nested view's own file
  included, its graph, whether the view takes a node, as the diagram last
  told the host at its last model), adds the project of that file from the
  catalog's projects, asks `canPlace`, and has the platform send the
  placement (`step: 'place'`) with the provider's `args` merged in and the
  view it was checked for (`checked`: the editor's document, the file drawn
  and the graph). The platform places nothing on an editor that shows
  another view by then. Only `{ ok: true }` is a yes; `canPlace` is waited
  for 5 seconds at most (`CHECK_WAIT_MS`), and an answer after that places
  nothing. The
  diagram sends its palette's `CreateNodeOperation` with the placement's
  arguments and `placedFromCatalog: true`; the product's create handler does
  the write, its questions, undo and the outcome. The toolkit's create
  handler takes the instance name it would offer, or the placement's `name`,
  without asking when it sees that mark; every other question is asked as
  for the palette.
- **Where the node lands.** The palette's create without a pointer position
  has no rule of its own, so: the free place nearest the middle of the part
  of the canvas in sight that the floating panels leave free, on a grid,
  with 30 units clear of every node, frame and container of the graph's top
  level and of the places given to earlier presses whose node the diagram
  does not show yet (kept until a model draws a box there, or 30 seconds),
  so that two quick presses get two places. The node is taken to be the
  size of the drawing's nodes (the median, at any depth; never a frame, a
  container or a boundary port's node), or a task node's with none. Where
  what is in sight cannot hold the node (a view zoomed far in), the places
  looked over are those around its middle, as far out as three of the
  node's rooms; where nothing looked over is free, to the right of
  everything, level with the topmost box; with nothing drawn and no canvas
  measured, 30 units in from the corner of what is in sight. A place not
  wholly in sight is shown: the view is scrolled to it, and zoomed out only
  as far as the node needs. A view with a saved layout keeps
  that position, as the palette's create does; a view with none is laid out
  again, and the node goes where the layout puts it.
- **Refused, with its words** (each a notice):
  - a row that is no definition: "Add to Diagram adds a definition: choose
    the row of a definition in the tree.";
  - a definition the product gives no node: "'A' cannot be added to a
    diagram: this view gives it no node.";
  - no diagram editor of the product in front, or the platform not loaded:
    "Open a diagram first: Add to Diagram puts 'A' on the diagram in
    front.";
  - a diagram that has not drawn its graph: "The diagram in front has not
    drawn its graph yet: add 'A' again once it shows.";
  - a read-only view, asked before the provider and again in the diagram:
    "The diagram in front shows a view that takes no new node: 'A' is not
    added.";
  - the provider's refusal: "'A' cannot be added to this diagram: <its
    reason>", the reason made one line and cut at 500 characters as a
    product's line is (`oneLine`); a refusal with no reason: "'A' cannot be
    added to this diagram, and its check gave no reason."; a `canPlace`
    that throws is said as "the check of it failed (<the first line of its
    message>).";
  - an answer of `canPlace` that is neither `{ ok: true }` nor
    `{ ok: false }`: "'A' was not added: the check of whether it may go on
    this diagram gave no answer it could read.";
  - a `canPlace` that does not answer within 5 seconds: "'A' was not added:
    the check of whether it may go on this diagram did not answer within 5
    seconds.";
  - a view that changed between the check and the placement (a navigation
    into a nested view, or to another graph): "The diagram in front showed
    another view once 'A' was checked: 'A' is not added. Add it again to
    check it for the view it shows now.".
- **A run shown at a step.** The placement is an edit as the palette's is;
  what an edit does to the stepper is the same for both.

## Three editors on paper

The contract was drawn against three editors, to keep any one editor's
vocabulary out of it.

- **wfpy-ide** (the first adopter). Kinds in this order: agent, task, tool,
  viewer, source, workflow. Projects are import roots that hold a file
  importing wfpy. The first provider can use the sidecar's existing read-only
  ops (`listTaskTypes`, `listWorkflowTypes`) in one sidecar session per
  project: on wfpy 1.4.1 the sidecar answered 120 requests in one process in
  1.5 s, against 0.9 s for a process that answers one. Those ops miss a
  decorator written through an alias or as an attribute, and refuse a file
  with a syntax error whole; a later wfpy op reads a whole project (phase 5).
  The workspace's interpreter runs the sidecar, so this provider does not
  say `readsUntrusted`.
- **The CalPy editor.** Kinds: actor, network. Its sidecar already scans a
  folder for creatable definitions without importing them.
- **The SystemVerilog editor.** Kinds: module, interface, package, program.
  Projects are designs. Its list is a text scan per design, which a design of
  thousands of files needs; that is why `incomplete` and the per-file index
  are in the contract.

An `importFrom` on every item was dropped (SystemVerilog needs none, CalPy
calls it something else): what a placement carries is the editor's own
`args`. Projects were added because "can this go here" depends on the design
of both sides.

## Phasing

Editors take Dialogram from npm, so each Dialogram step is released before an
editor uses it.

1. **Dialogram: the contract and the tree.** Built: `shared/src/definition-catalog.ts`,
   `extension-core/src/catalog.ts` and `extension-core/src/extension/catalog/`,
   tested on the VS Code mock with fake providers
   (`test/definition-catalog.test.ts`) and by the light-entry test, and
   tried in a VS Code 1.149.1 development host with a provider of plain text
   files: the two groupings, a Problems group, the filter, the source opened
   at its line, a file changed on disk, a row revealed through the handle,
   the welcome content of a workspace with no definitions, a workspace that
   was not trusted and then was, a folder moved and then deleted, file names
   that hold `%`, a provider that never answers (the progress ends at the
   deadline), saves every 600 ms against a provider that takes a second (the
   tree follows each second), 20,000 definitions, and the rows' labels for a
   screen reader read from the page.
2. **Dialogram: on the diagram.** Built: the placement types, Add to
   Diagram on the rows, the place command and the diagram's create. Not
   built, by the decision of 2026-12-26: Place on Diagram, the in-diagram
   panel and its drop.
3. **Dialogram: the toolkit.** Built: the create handler takes a placement's
   arguments and the default instance name without asking. Not built: a
   transport that sends one sidecar process many requests.
4. **wfpy-ide: adoption.** The manifest (container, view, welcome, commands,
   menus), the provider on today's ops, the kinds and placements. Two things
   must be answered first. The toolkit's sidecar transport imports from the
   index of `@dialogram/shared`, which would bring the diagram protocol into
   the light bundle that registers the catalog: the provider needs a
   transport reached by a subpath, or one of its own. And the listing ops it
   would use (`listTaskTypes`, `listWorkflowTypes`) give names without a file
   or a line, so a row could not open its source: the provider needs the
   location from another op, or phase 5 first.
5. **wfpy: a `listDefinitions` op** reading a whole project without importing
   it, announced as a feature; wfpy-ide uses it when announced.

## Decided

- No drag from the VS Code tree onto the diagram: it cannot be made to work
  with today's API on the systems where it was run and read (Linux, run;
  Windows and macOS, read). The tree has no drag controller; the drag is
  inside the diagram (phase 2).
- **The placement types are not in phase 1.** An editor that implements the
  phase 1 contract implements nothing of placement, so phase 2 adds them as
  optional members (`DefinitionItem.place`, `DefinitionCatalogProvider.canPlace`,
  and the two new types) and a provider written against phase 1 compiles and
  behaves the same; `contract` stays 1. A type that nothing calls would be a
  promise no test holds, and phase 2 may need to change it once Add and Place
  exist.
- The catalog is a part of the platform that a product bundles. The installed
  Dialogram extension's API (`DialogramApi`) does not offer it.
- A placement is the palette's operation. Nothing new writes a file.
- One container per editor, with the editor's icon.
- **Add to Diagram is what is built of phase 2** (2026-12-26, the owner's
  decision): a menu entry on the rows is sufficient. Place on Diagram, the
  panel in the diagram, its drop and the client's routes for them are not
  built.
- **The instance name is not asked** on Add to Diagram: the create handler
  takes the name it would offer, and the person renames the node as any
  other.

## Open questions

- **The installed extension's API.** A product that calls the installed
  Dialogram extension instead of bundling it would need the catalog in
  `DialogramApi`, with a step of `DIALOGRAM_API_VERSION`.
- **A drop into a container** (a branch or a loop body shown open) would carry
  its container's id; the create handler reads none today.
- **What VS Code may add**: no proposal for a drop on a custom editor was
  found. Such an API would let the tree's drag work, and the contract would
  not change.
- **Not run**: macOS and Windows (read only), a remote window, the web in any
  browser (Firefox and Safari not read either), and the editors derived from
  VS Code.
