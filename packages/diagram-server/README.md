# @dialogram/diagram-server

The diagram server of [Dialogram](https://github.com/endrix/dialogram), a platform for diagram editors in VS Code. It is an Eclipse
GLSP server that runs in the extension host: it makes the model from the graph that a product hands over, applies the edits,
lays the diagram out with ELK, routes the edges and keeps the layout beside the source file.

You do not install it by hand as a rule: `@dialogram/extension-core` brings it and starts it. Name it in your own `package.json` when
your code imports from it, which it does when your product edits diagrams with handlers of its own, or builds its own model.

## Install

```bash
npm install --save-dev @dialogram/diagram-server @eclipse-glsp/graph@2.9.0 @eclipse-glsp/layout-elk@2.9.0 \
    @eclipse-glsp/protocol@2.9.0 @eclipse-glsp/server@2.9.0 @eclipse-glsp/server-mcp@2.9.0 \
    @eclipse-glsp/vscode-integration@2.9.0 inversify@^6.1.3 reflect-metadata@^0.2.2
```

All but the first are peer dependencies, and npm installs them by itself when you leave them out. The server runs in VS Code's
extension host, with Node 20 or later (VS Code 1.90 or later). Your `tsconfig.json` needs `experimentalDecorators`, which inversify is written for.

## Example

A handler for the Delete key. It takes the lines that name the selected nodes out of the source file, for files with a connection
such as `reader -> parser` on each line. The diagram is then read again from the file.
`src/editing.ts`:

```ts
import { DeleteElementOperation } from '@eclipse-glsp/protocol';
import { type Command, OperationHandler } from '@eclipse-glsp/server';
import { injectable } from 'inversify';
import * as vscode from 'vscode';
import type { DiagramOperationModule } from '@dialogram/diagram-server';
import { ReversibleWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { WorkflowDiagramMetadata } from '@dialogram/shared';

/** Delete on the canvas takes the lines of the selected nodes out of the source file. */
@injectable()
class DeleteHandler extends OperationHandler {
    override readonly operationType = DeleteElementOperation.KIND;

    override createCommand(operation: DeleteElementOperation): Command {
        const uri = vscode.Uri.parse(String(this.modelState.root.args?.sourceUri));
        const names = operation.elementIds.map(id => this.modelState.index.get(id).args?.[WorkflowDiagramMetadata.ENTITY_NAME]);
        return new ReversibleWorkspaceEditCommand({
            label: 'Delete',
            uri,
            computeEdits: async () => {
                const document = await vscode.workspace.openTextDocument(uri);
                return Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line))
                    .filter(line => line.text.split('->').some(name => names.includes(name.trim())))
                    .map(line => vscode.TextEdit.delete(line.rangeIncludingLineBreak));
            },
            // An undo and a redo save the file themselves.
            afterApply: async phase => {
                if (phase === 'execute') {
                    await (await vscode.workspace.openTextDocument(uri)).save();
                }
            }
        });
    }
}

export const editing: DiagramOperationModule = {
    __diagramOperationModule: true,
    configure: binding => binding.add(DeleteHandler)
};
```

The profile of [`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core) takes it: write
`edits: { operationModules: [editing] }` in place of `edits: 'read-only'`. The profile's `commands.undo` then undoes the edit and
saves the file. What the saves the diagram makes add (a final newline, a format) does not keep an edit from being undone or
redone, and the next save adds it again: so too for an edit your producer writes on disk itself, with
`ReversibleWorkspaceEditCommand` or `ReversibleMultiWorkspaceEditCommand`. After a save that changed the text in a way no save of
the edit's own text was seen to, a text editor's say, undo refuses, and says so.

## What it exports

| Use | Exports |
| --- | --- |
| Add operation handlers, and tools for an agent | `DiagramOperationModule` (`configure`, `configureMcpTools`) |
| Write an edit of several files that can be undone | `ReversibleMultiWorkspaceEditCommand` |
| State the graph with its types | `PyGraphDocument`, `PyGraphNode`, `PyGraphEdge` |
| Replace the server's diagram module with your own | `WorkflowDiagramModule`, to extend for `DiagramProfile.serverDiagramModule` |
| Make a GLSP model from a graph | `GraphGModelSource` |
| Draw the stock look in a model of your own | `stockNode`, `stockFrame`, `stockAutomaton` |
| Run the server without the runtime | `createWorkflowServerModules`, `useLibavoidFrom` |
| Find the folder a file's runs are in, as the run driver writes them | `runOutputFolder`, `RunOutputBase` |
| Tell whether a path a run wrote and the editor's name one file | `sameFile`, `sameFileSync` |

Every module is a path too. `@dialogram/diagram-server/operations/reversible-workspace-edit-command` holds the command of the
example, for one file, and `@dialogram/diagram-server/server/layout-cost` estimates what a layout costs.

## What to mind

- Handlers, modules and everything else decorated with `@injectable()` belong in the bundle that holds the server. They cannot cross
  the API of another extension, and a second copy of inversify or GLSP in the bundle breaks them. `singleCopy` of
  [`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build) keeps it to one.
- `ReversibleWorkspaceEditCommand` applies the edit in the editor and leaves the file unsaved. A product whose graph is read from the
  disk saves it in `afterApply`, as above.
- Layouts run on elkjs, in the extension host. For large graphs the package carries a Java server (`resources/elk-server`), used when
  the profile names its jar (`elkServer: { jar }`) and the extension ships it. It needs Java 17 or later, from
  `<settingsNamespace>.layout.javaPath`, `JAVA_HOME` or the `PATH`. `<settingsNamespace>.layout.engine` chooses: `auto`, `elkjs` or
  `elk-server`.
- The root of a model says the run it shows (`wf:selectedRunId`), and `wf:selectedRunChosen` when its request named that run or the
  view is inside an instance answered by a past run. A client of your own sends a run with a navigation only when it is chosen: the
  host refreshes an editor with the run it asked for, so the latest run sent as if chosen keeps the editor off the next run.
- A node of a run's record that did not end well carries `cal:recordedFiringOutcome`, and for a failed firing whose entry gives an
  `error`, `cal:recordedFiringError`: on a closed node that holds several, the failed one's. Both are taken off at the next reading.

## Pictures in nodes

With `nodePictures` in the storage options (see
[`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core)), the transform keeps a room in each node
that shows a picture (`wf:pictureRoom`) and sizes the node by the shared rule (`NodePictureRule`, `pictureNodeSize`): the picture
between the columns of the inputs' and the outputs' names, each side's ports centred on its height, a name longer than its column
cut (`cutPortLabel`, the class `port-label-cut`, which the client's view says whole in a title). After the
run's overlay, the storage reads what is at each picture's path (`wf:picture`: its kind and size, from the file's first bytes,
never its whole) and tells the host which files the model shows, through the sink `createWorkflowServerModules({ nodePictures })`
is given: the host hands the webview those files and no other. The facts of a file are kept while its modification time and
size stay the same. Without `nodePictures`, and with the reader's view option off, the transform is given nothing, and the model
is the same as without the feature. A relative path is read from the folder `nodePictureBase` gives (for a run's token, with the
run's folder), else from the folder of the file shown. A node of an `inputs` family whose port types say no picture is drawn as
a normal node, and is noted by the transform; when a token on its inputs names a picture, the storage keeps its id for the
session and asks for the model once more (`refresh-live-overlay-pictures-`), and that drawing gives it its room. A spec's `kinds`
says which ports and files are a video or a sound: the room carries the `kind`, and a sound's room is its player's (`soundRoom`).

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

- [The `DiagramProfile` contract](https://github.com/endrix/dialogram/blob/main/README.md#the-diagramprofile-contract),
  [the bundle boundary](https://github.com/endrix/dialogram/blob/main/README.md#the-bundle-boundary-law) and
  [the layout server](https://github.com/endrix/dialogram/blob/main/elk-server/README.md).
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
