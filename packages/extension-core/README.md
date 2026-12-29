# @dialogram/extension-core

The runtime of [Dialogram](https://github.com/endrix/dialogram), a platform for diagram editors in VS Code built on Eclipse GLSP and
Sprotty. A product states what its diagram is in a `DiagramProfile`, and `activateProfileRuntime` makes the editor from it: the
custom editor and its webview, the commands, the outline, the layout, the export and the chat. This is the package that the author
of an extension installs. It brings `shared`, `diagram-server`, `diagram-client` and `sidecar-toolkit` with it.

## Install

```bash
npm install --save-dev @dialogram/extension-core @dialogram/build esbuild \
    @eclipse-glsp/protocol@2.9.0 @eclipse-glsp/vscode-integration@2.9.0 inversify@^6.1.3 reflect-metadata@^0.2.2
```

The second line names the peer dependencies; `@dialogram/build` and esbuild build the extension. The platform goes into the
extension's own bundle, so all of it is a development dependency. The code is compiled against the types of VS Code 1.67, and needs
VS Code 1.90 or later: the extension host has to run Node 20 or later. The chat uses `fetch` and `structuredClone`, and GLSP and
the diagram's MCP server take random ids from the global `crypto`, which Node 18 has only behind a flag. Set `skipLibCheck` in your
`tsconfig.json`.

## Example

A read-only diagram for files of the product's own, `*.flow`, with a connection such as `reader -> parser` on each line. `readFlow`
makes a `GraphDocument` from the text; it is the example of [`@dialogram/shared`](https://www.npmjs.com/package/@dialogram/shared).
`src/extension.ts`:

```ts
import * as vscode from 'vscode';
import { activateProfileRuntime, type DiagramProfile, type DiagramProfileHandle } from '@dialogram/extension-core';
import { readFlow } from './flow-source';

const id = (name: string): string => `myproduct.glsp.${name}`;

const profile: DiagramProfile = {
    key: 'myproduct', displayName: 'My Product',
    settingsNamespace: 'myproduct',
    customEditorViewType: 'myproduct.diagram',
    glspClientId: 'glsp.myproduct', glspClientName: 'myproduct',
    sourceExtensions: ['.flow'],
    commands: {
        openDiagram: id('openDiagram'), openDiagramSplit: id('openDiagramSplit'), refreshDiagramModel: id('refreshDiagramModel'),
        layoutDiagram: id('layoutDiagram'), layoutDiagramIfNeeded: id('layoutDiagramIfNeeded'), toggleGrid: id('toggleGrid'),
        undo: id('undo'), redo: id('redo'), fitToScreen: id('fitToScreen'), center: id('center'), exportSvg: id('exportSvg'),
        renameEntityByName: id('renameEntityByName'), setQueueTraceVisible: id('setQueueTraceVisible')
    },
    edits: 'read-only',
    modelSource: () => ({
        async getGraph(sourceUri) {
            const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(sourceUri));
            return readFlow(document.getText());
        }
    })
};

export function activate(context: vscode.ExtensionContext): Promise<DiagramProfileHandle> {
    return activateProfileRuntime(context, profile);
}
```

The extension's `package.json` says, beside its name and `engines` (the example of
[`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build) makes `out/extension.cjs`):

```json
{
    "main": "./out/extension.cjs", "activationEvents": ["onCustomEditor:myproduct.diagram"],
    "contributes": {
        "customEditors": [{
            "viewType": "myproduct.diagram", "displayName": "My Product Diagram",
            "selector": [{ "filenamePattern": "*.flow" }], "priority": "default"
        }]
    },
    "dialogram": { "diagramEditors": ["myproduct.diagram"] }
}
```

## What it exports

| Use | Exports |
| --- | --- |
| Start a diagram editor | `activateProfileRuntime(context, profile)`, which answers a `DiagramProfileHandle` |
| State what the diagram is | `DiagramProfile`, `DiagramCommandIds`, `DiagramChatConfig` |
| Run the diagram and colour its nodes | `DiagramRunDriverFactory`, `DiagramRunHost`, `DiagramStatusSource` |
| Call the installed Dialogram extension instead | `DialogramApi`, `DIALOGRAM_EXTENSION_ID`, `DIALOGRAM_API_VERSION`, `isApiVersionCompatible` |
| Find the file that a command of yours is about | `resolveDiagramOpenTarget` |

Three paths load less than the root: `@dialogram/extension-core/api` (the contract: types and the version check),
`@dialogram/extension-core/lazy` (`activateLazyPlatform`, with which the platform loads when a diagram is first opened) and
`@dialogram/extension-core/catalog` (`registerDefinitionCatalog`, the tree of the workspace's definitions below).

## A tree of definitions

A view of the product's own can list the definitions the workspace holds (the blocks, tasks or modules a diagram makes nodes
of), grouped by kind, or by project and then kind, with a group of the files that could not be read. The product reads its
files; the platform draws the tree, watches the files and the folders, indexes a burst of changes once, runs one index of a
project at a time and indexes the changes that came meanwhile after it, filters, opens a definition's source, and calls
nothing of the product in a workspace that is not trusted unless the product says it reads the files as text only. Nothing of
GLSP is loaded: register it beside `activateLazyPlatform`. Its two modules add about 52 kB to the product's light entry as built
by esbuild, and about 26 kB minified, measured in the first product's bundle.

```ts
import * as vscode from 'vscode';
import { DEFINITION_CATALOG_CONTRACT, registerDefinitionCatalog, type DefinitionIndex } from '@dialogram/extension-core/catalog';

/** The folders the product never reads: the platform leaves out `node_modules` and `.git` for changes, and `out` as asked. */
const SKIPPED = '**/{node_modules,.git,out}/**';

/** The product's drawing of a kind, the same one its diagram draws: a file for light themes and one for dark ones. */
function drawing(context: vscode.ExtensionContext, name: string): { light: string; dark: string } {
    const file = (theme: string) => vscode.Uri.joinPath(context.extensionUri, 'media', `${name}-${theme}.svg`).toString();
    return { light: file('light'), dark: file('dark') };
}

export function activate(context: vscode.ExtensionContext): void {
    registerDefinitionCatalog(context, {
        viewId: 'myproduct.definitions',
        provider: {
            contract: DEFINITION_CATALOG_CONTRACT,
            // The drawing, and the codicon a high-contrast theme shows instead.
            kinds: [{ id: 'block', label: 'Blocks', icon: drawing(context, 'block'), codicon: 'symbol-class' }],
            watch: { globs: ['**/*.flow'], ignoreFolders: ['out'] },
            indexesFiles: true,
            readsUntrusted: true,
            async index(project, request, signal): Promise<DefinitionIndex> {
                const index: DefinitionIndex = { items: [], faults: [] };
                const files = request.files?.map(uri => vscode.Uri.parse(uri))
                    ?? await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.parse(project.root), '**/*.flow'), SKIPPED);
                for (const file of files) {
                    if (signal.aborted) break;
                    const text = await vscode.workspace.fs.readFile(file).then(bytes => new TextDecoder().decode(bytes), () => undefined);
                    if (text === undefined) continue; // Deleted: the answer has nothing of it.
                    const seen = new Map<string, number>();
                    for (const [line, row] of text.split('\n').entries()) {
                        const name = /^block\s+(\w+)/.exec(row)?.[1];
                        if (name === undefined) continue;
                        const first = seen.get(name);
                        if (first !== undefined) {
                            // An id names one definition: a second block of one name is a fault, not a second row.
                            index.faults.push({ uri: file.toString(), line, message: `${name} is defined at line ${first + 1} already` });
                            continue;
                        }
                        seen.set(name, line);
                        index.items.push({ id: `${file}#${name}`, kind: 'block', name, location: { uri: file.toString(), line } });
                    }
                }
                return index;
            }
        }
    });
}
```

The view and its container are in the manifest, as every view is; the welcome content of an empty view reads
`myproduct.definitions.state`, and the menus name the commands the platform registers under the view's id (`refresh`,
`filter`, `clearFilter`, `groupBy` and `reveal`). The palette shows a command with its category, and a command that needs a
row or a filter is kept out of it:

```json
{
    "activationEvents": ["onView:myproduct.definitions"],
    "capabilities": {
        "untrustedWorkspaces": { "supported": "limited", "description": "Blocks are listed from the text of the files; nothing is run." }
    },
    "contributes": {
        "viewsContainers": { "activitybar": [{ "id": "myproduct", "title": "My Product", "icon": "resources/icon.svg" }] },
        "views": { "myproduct": [{ "id": "myproduct.definitions", "name": "Definitions" }] },
        "viewsWelcome": [
            { "view": "myproduct.definitions", "when": "myproduct.definitions.state == empty",
              "contents": "No block was found in the workspace's folders.\n[Look Again](command:myproduct.definitions.refresh)" },
            { "view": "myproduct.definitions", "when": "myproduct.definitions.state == untrusted",
              "contents": "The workspace is not trusted, so its blocks are not read.\n[Manage Workspace Trust](command:workbench.trust.manage)" }
        ],
        "commands": [
            { "command": "myproduct.definitions.refresh", "title": "Refresh Definitions", "category": "My Product", "icon": "$(refresh)" },
            { "command": "myproduct.definitions.filter", "title": "Filter Definitions", "category": "My Product", "icon": "$(filter)" },
            { "command": "myproduct.definitions.clearFilter", "title": "Clear the Filter of Definitions", "category": "My Product", "icon": "$(clear-all)" },
            { "command": "myproduct.definitions.groupBy", "title": "Group Definitions by Project or Kind", "category": "My Product", "icon": "$(list-tree)" },
            { "command": "myproduct.definitions.reveal", "title": "Open Definition", "category": "My Product" }
        ],
        "menus": {
            "view/title": [
                { "command": "myproduct.definitions.filter", "when": "view == myproduct.definitions", "group": "navigation@1" },
                { "command": "myproduct.definitions.clearFilter", "when": "view == myproduct.definitions && myproduct.definitions.filtered", "group": "navigation@2" },
                { "command": "myproduct.definitions.groupBy", "when": "view == myproduct.definitions", "group": "navigation@3" },
                { "command": "myproduct.definitions.refresh", "when": "view == myproduct.definitions", "group": "navigation@4" }
            ],
            "commandPalette": [
                { "command": "myproduct.definitions.clearFilter", "when": "myproduct.definitions.filtered" },
                { "command": "myproduct.definitions.reveal", "when": "false" }
            ]
        }
    }
}
```

The state is `untrusted`, `indexing`, `empty`, `ready` or `unsupported`, and a later version may add values: a `when` clause
tests for the value it means (`myproduct.definitions.state == empty`), never for the absence of another
(`myproduct.definitions.state != ready`). Without welcome content for the `untrusted` state, the view's message says why the
view is empty (VS Code hides the welcome content of a view that has a message). A provider written for another contract does
not compile against this one; one that says another number at run time is not called, and the view says why. The first index
runs when the view is first shown.

A kind's icon is a codicon (`codicon`) or the product's own drawing (`icon: { light, dark }`, two image files by URI, one for
light themes and one for dark ones, since VS Code draws a file untinted in the 16 pixels a codicon takes). A kind that gives
both shows its files, and its codicon in a high-contrast theme, where a file keeps its own colours; with files alone a
high-contrast theme shows the `dark` file in a dark one and the `light` file in a light one. An item may give an icon of its
own the same way, for a variant of its kind drawn otherwise: it replaces the kind's on that row, and the group keeps the
kind's. A codicon is drawn in the plain colour of icons (`icon.foreground`): VS Code tints the `symbol-*` codicons in
its workbench (a class orange), while a product's palette, in its webview, draws the same glyph plain, and a row of the
tree stands for the palette's kind, not for a symbol of a language.

An icon's file is a URI string under the extension's own folder, as `Uri.joinPath(context.extensionUri, ...).toString()`
gives it, read from the context given to `registerDefinitionCatalog`; a Windows file path or a relative path is not one, and
a file anywhere else (an `https:` URL, a `data:` URI, a file outside the folder, by `..` or not) is not drawn, its codicon
shown instead: VS Code loads an icon as soon as its row is drawn, so an icon is the product's own, never a value read from
the workspace. A file whose path below the folder holds a percent sign once decoded (a file named `100%.svg`, or a `..`
encoded twice) is not drawn either.

A product that passes on the drawing of a kind another installed extension contributes names that extension's folder in
`iconFolders` (its `extension.extensionUri`), and gives the files as URIs under it; each folder named is held to the same
rule as the product's own. A product names only folders it vouches for: never a folder of the workspace, and never one it
took from a file of the workspace. The list is read once, at registration, while the provider's kinds are read at each
draw: a kind whose folder would be named later shows its codicon until the catalog is registered again.

A project is each workspace folder unless the provider finds its own (`findProjects`). A provider that does should name the
files that mark a project (`watch.projectGlobs`, such as `**/project.toml`): a change of one makes the catalog look for the
projects again, wherever it is, and a change of another file under no project does nothing. Without them, a changed file
under no project makes the catalog look for the projects again, and a marker created inside a project is read as a file of
that project. After a search only the projects that are new, that moved, or that nest in or hold one that did, are indexed
again.

What the catalog does not do, as this version stands:

- The untrusted path runs only for an extension whose manifest declares `capabilities.untrustedWorkspaces`, as above:
  without it VS Code does not activate the extension in Restricted Mode at all. A provider that says `readsUntrusted` runs
  nothing of the workspace, and that counts the workspace's own settings: a program whose path a workspace setting can name
  is a program of the workspace.
- The catalog reads the disk: what an editor holds unsaved is not in it, and a folder that `files.watcherExclude` leaves out
  sends no change.
- A file belongs to the deepest project root that holds it. A file in two projects, or one outside its project's root, is
  not expressed.
- With `indexesFiles`, an answer's items about other files than those asked for are dropped: a provider whose definitions in
  one file depend on other files leaves `indexesFiles` out.
- The filter applies when its text is entered, not at each key, and the Problems group is not filtered.
- An index or a search that takes longer than `timeoutMs` (a minute unless the provider says another; `Infinity` for none)
  is abandoned and said under Problems; a provider should honour the abort signal, since the catalog stops waiting for its
  answer when the signal is aborted. After an index of the whole project failed, every change of the project asks for the
  whole project until one such index succeeds.
- A group of more than 200 definitions starts collapsed.

The catalog is a part of the platform that a product bundles: the installed Dialogram extension's API does not offer it.
[The proposal](https://github.com/endrix/dialogram/blob/main/docs/proposals/definition-catalog.md) says what comes next: adding a
definition to the open diagram.

## Pictures in nodes

The nodes of some families can show a picture in their body: a file the node's definition names, or the file named by the
token the last run left on an edge into the node, at the step the stepper shows. The profile names the families, in its
storage options:

```ts
const profile: DiagramProfile = {
    // ...
    storageOptions: {
        nodeFamilies: [{ annotation: 'holder', color: '#4fa97a' }, { annotation: 'display', color: '#49a6b8' }],
        nodePictures: [
            // The file named by the `file` argument of the node's `display` annotation.
            { family: 'holder', from: 'argument', argument: { annotation: 'display', name: 'file' } },
            // The file a run hands the node, for a node whose input is typed as a picture; up to 3 normal widths.
            // `kinds`: which types say a video and which a sound. The node is empty before a run and says
            // which will come; a sound is played there, by a small player.
            {
                family: 'display', from: 'inputs', portTypes: ['.png', '.jpg', '.webp', '.gif', '.mp4'], scale: 3,
                kinds: { video: ['.mp4'], sound: ['.wav', '.mp3', '.ogg', '.flac'] }
            }
        ],
        // Optional: the folder a relative path is read from (see below).
        nodePictureBase: ({ file, runFolder }) => runFolder ? folderTheRunRanIn(runFolder) : projectRootOf(file)
    }
};
```

The families are read as the node list reads them: the client's (`clientBehavior.nodeFamilies`) where the profile gives
them, the storage options' otherwise.

A producer can ask for one node's picture, or refuse it, in the node's `meta.picture` (shared `NodePictureMeta`), which is read
before the profile's families.

- A node grows to hold its picture, never past `scale` normal node widths (140 pixels) on either side: 2 by default, and a value
  outside 1.5 to 3 is clamped. The picture keeps its aspect and is never scaled up. The cap counts the node without the type
  line under it (14 pixels more), and gives way in two cases: a node with more ports on a side than fit beside the picture is
  as tall as its column of ports (20 inputs: 449 pixels at every `scale`), and a node whose name is wider than the cap is as
  wide as its name (48 characters: 389 pixels at 1.5 and 2), the picture centred as ever.
- The picture is in the middle of the node's body, under its header, between the column of the inputs' names at its left and
  the column of the outputs' names at its right; no row of names is over it. Each side's ports are stacked as on any node and
  centred as a group on the picture's height, so the edge into a node with one input arrives at the picture's mid-height. With
  ports on one side only, the picture is centred in the width that side's column leaves, a padding on the other side. A column
  takes at most a quarter of `scale × 140` across (70 pixels at 2, 105 at 3), port and gaps included: a longer name is cut with
  an ellipsis and said whole in its title.
- A node whose picture comes from its inputs, and one of whose input ports is typed as a picture (`portTypes`, matched against
  the port's type or the type of the port that feeds it), keeps a square room of that size from the first drawing: nothing
  moves during a run.
- A node of an `inputs` family whose port types say no picture (a port typed `File` alone, or a spec with no `portTypes`) is
  drawn as a normal node, exactly as without the feature, until a token on its inputs names a picture (by the file's bytes) at
  the run or step the diagram shows. The diagram is then drawn once more, and the node takes its square room, which it keeps for
  as long as the editor is open, at a later step with no picture too; the next editor of the diagram draws it as a normal node
  again until a picture reaches it. When it grows, a node whose place is kept (a saved layout, or the layout computed for the
  diagram's first drawing and saved then) keeps its place and grows over its neighbours until Layout Diagram is run, and a saved
  route to a port that moved is drawn square to the port's new place, not written to the record until the next save; a diagram
  whose layout is not kept (`keepLayoutRecord: false`) is laid out again at that drawing, and the nodes around it move. A spec
  with `growOnFirstPicture: false` never gives such a node a picture.
- A node whose definition names a file is sized by that file at each drawing. While the file is missing it has the square
  room, and keeps it for as long as the editor is open, so that a run that writes the file moves nothing; the next editor of the
  diagram sizes it by the file. A file that is there and changes its aspect resizes the node at the next drawing, and with a
  saved layout the node then grows over its neighbours.
- PNG, JPEG, WebP and GIF are drawn, a GIF at its first frame. Any file of the ISO media container (an `ftyp` box: MP4 and
  QuickTime, but also AVIF and HEIC still pictures) or of WebM shows a video's placeholder and its name. A file that is missing,
  larger than 50 MiB or 8192 pixels a side, or that is none of the four by its first bytes (an SVG too) shows why.
- The host reads a picture for the webview only when the server published it for that webview's model, and in a workspace that is
  not trusted only inside the workspace's folders, links followed. It never fetches a URL. The webview draws a small copy as a
  `data:` image: nothing is added to its resource roots or its content security policy, and an export carries the pictures.
- The server does not look at a network path (a Windows share such as `\\host\share\a.png`, or a `file:` URI with a host)
  unless it is on the share the diagram's own file is on: opening a diagram connects to no host its text names. A workspace
  opened from a share draws the pictures on that share.
- The bytes in flight are bounded (`NodePictureRule`): the host reads two files at a time at most, for every webview together,
  each through one open handle and never past the size it had when opened; each webview asks for two at a time, holds the bytes
  of no more than two, and keeps at most 200 copies taking at most 64 MiB.
- The platform adds a view option, Pictures on nodes, after the profile's own groups. Turned off, the nodes go back to their
  normal size.
- A path a definition names takes a room only when it is a picture or a video: by the file's bytes when it is there, by its
  extension when it is missing (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.mp4`, `.m4v`, `.mov`, `.webm`). A folder, a URL, a
  file of other bytes, or a missing file of another extension leaves the node exactly as without the feature: its size, its
  family's mark, no frame, nothing published. "Not a picture" is said only for a file whose extension names a picture and whose
  bytes are none.
- A relative path is read from the folder `nodePictureBase` gives (shared `NodePictureBase`): called with `{ file }`, the file
  the diagram shows, for a path the graph names, and with `{ file, runFolder }`, the folder of the run shown, for a run's token.
  A profile that gives none, or a function that gives nothing, a relative path or a folder on a network share other than the
  diagram's own, reads it from the folder of the file the diagram shows. The toolkit's profile gives one by default (its README).
- A node drawn as a symbol, a frame, a state, a row of a list, with ports down its side, or with a summary or a body of its own
  keeps no room for a picture.
- Limits: a JPEG whose start-of-frame comes after its first megabyte is not drawn. A path that is missing is looked at again at
  each drawing, since a run writes it. A node with two picture inputs shows the picture of the first port, in the order of its
  ports, that holds a token. A token must be a path (or a list whose last item is one): a token that is a JSON object naming a
  path gives no picture. Hiding the run's queue overlay hides the pictures that come from the run. A file that does not parse or
  import gives a partial graph whose nodes carry no families, so its nodes show no pictures. A picture smaller than the room (64
  by 64 pixels, say) is shown at its own size in the middle of the room, since a picture is never scaled up. A path that leads
  to another machine through a local link or a mapped drive letter is reached, since its spelling does not say so. The webview's
  queue of pictures is first in, first out: pictures queued while on screen and scrolled away are made before one on screen now.
  A saved route whose end's port moved is squared at that end only: where a bend the person kept lies behind the moved port, the
  jog goes out of the port and back to it (main drew a slanted segment there) until the next Layout Diagram. The bend next to
  a moved end is carried along its own line to the port's new height where the end segment was straight, as before. The repair
  does not look at other nodes, so a jog can cross a node that stands between the two ends, until the next Layout Diagram.

## What to mind

- One bundle holds one copy of GLSP and inversify. Two copies do not know each other's classes, and injected fields stay undefined.
  `singleCopy` of `@dialogram/build` sees to it.
- The webview loads files from the folder of the extension. Without `dist/webview/diagram-client.js` and `.css` the diagram stays
  empty. `copyDialogramAssets` of `@dialogram/build` puts them there, and `.vscodeignore` must let them through.
- GLSP registers `center`, `fit`, `layout`, `selectAll` and `exportAsSVG` under the profile's `key` (`myproduct.center`). The
  activation refuses a command of the profile with such an id before it registers anything: "My Product: commands.center is
  'myproduct.center', which is GLSP's own command for this profile's diagrams; give commands.center another id." Hence the
  `glsp.` in the example.
- Titles, menus and keys of the commands are the product's, in its `package.json`. Name every diagram editor there under
  `"dialogram"`, so that the platform of another product knows it.
- The server reads a run's overlay, agent context and history from the folder the run-output setting names
  (`storageOptions.runOutputDirSettingKey`, `runOutputDir` by default). A relative one is under the folder
  `storageOptions.runOutputBase(file)` gives, else under the file's own folder: a product with a run driver of its own gives the
  same function to both, or the diagram reads runs from another folder than its runs are written to.
- An editor on a run the reader chose keeps asking for it, until a run of its file starts: the run's start, as the events emitted
  for the file say it (`run.started`), releases the run each editor of that file asked for, and the editor follows the new run. An
  editor of another file that shows the file in place keeps its run. The run's history sent again to a diagram that opens carries
  `replay: true` and releases nothing.
- A product that calls the API of the installed extension passes data and functions only. `serverModules`,
  `serverDiagramModule` and `edits.operationModules` hold classes: they work only in a product that bundles the platform.

## The six packages

| Package | What it holds |
| --- | --- |
| [`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core) | The runtime in the extension host: it makes a diagram editor from a `DiagramProfile`. It brings the next four. |
| [`@dialogram/sidecar-toolkit`](https://www.npmjs.com/package/@dialogram/sidecar-toolkit) | A profile assembled from a sidecar process or a command-line tool. |
| [`@dialogram/diagram-server`](https://www.npmjs.com/package/@dialogram/diagram-server) | The GLSP server: the model made from a graph, the edits, the layout. |
| [`@dialogram/diagram-client`](https://www.npmjs.com/package/@dialogram/diagram-client) | The client in the webview: the stock diagram, and the parts to compose another. |
| [`@dialogram/shared`](https://www.npmjs.com/package/@dialogram/shared) | Types and constants that the server, the client and a product share. |
| [`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build) | What a product builds with: esbuild options and checks, and the files it ships. Installed by itself. |

The version of all six is the same, and each asks for exactly that version of the others: raise them together.

## More

- [The two ways to use Dialogram](https://github.com/endrix/dialogram/blob/main/README.md#consuming-dialogram),
  [the `DiagramProfile` contract](https://github.com/endrix/dialogram/blob/main/README.md#the-diagramprofile-contract) and
  [the bundle boundary](https://github.com/endrix/dialogram/blob/main/README.md#the-bundle-boundary-law).
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
