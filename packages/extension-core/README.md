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

Two paths load less than the root: `@dialogram/extension-core/api` (the contract: types and the version check) and
`@dialogram/extension-core/lazy` (`activateLazyPlatform`, with which the platform loads when a diagram is first opened).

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
