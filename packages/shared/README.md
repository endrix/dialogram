# @dialogram/shared

The types and constants that the two halves of a [Dialogram](https://github.com/endrix/dialogram) diagram share with each other and
with a product: the graph that a product hands over, the interfaces it implements, and the names of elements, arguments and
CSS classes. Dialogram is a platform for diagram editors in VS Code, built on Eclipse GLSP and Sprotty.

You do not install it by hand as a rule: `@dialogram/extension-core` brings it, and so do the server, the client and the sidecar
toolkit. Name it in your own `package.json` when your code imports from it and your package manager gives a package only what it
names (pnpm does).

## Install

```bash
npm install --save-dev @dialogram/shared @eclipse-glsp/server@2.9.0
```

GLSP's server package is its peer dependency, for the types of an action and a graph. The package needs no VS Code API and no Node API, so the same import works in the
extension host and in a webview.

## Example

A model source answers with a `GraphDocument`. This function makes one from a text with a connection on each line, such as
`reader -> parser`. It is all that the drawing needs to know of the file format; the example of
[`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core) uses it.
`src/flow-source.ts`:

```ts
import type { GraphDocument } from '@dialogram/shared';

/** A file with a connection on each line, `reader -> parser`, as a graph. */
export function readFlow(text: string): GraphDocument {
    const pairs = [...text.matchAll(/^\s*(\w+)\s*->\s*(\w+)\s*$/gm)].map(([, from, to]) => ({ from, to }));
    const names = [...new Set(pairs.flatMap(pair => [pair.from, pair.to]))];
    return {
        version: '1',
        graph: {
            id: 'flow',
            nodes: names.map(name => ({
                id: name,
                kind: 'task',
                label: name,
                scope: 'root',
                ports: [
                    { id: `${name}.in`, name: 'in', direction: 'in' },
                    { id: `${name}.out`, name: 'out', direction: 'out' }
                ]
            })),
            edges: pairs.map(({ from, to }, index) => ({ id: `e${index}`, from: `${from}.out`, to: `${to}.in`, scope: 'root' }))
        }
    };
}
```

`from` and `to` are the ids of ports, not of nodes. Keep a node's `label` and `id` the same from one reading to the next: the saved
layout finds a node by its label, or by its id where an earlier node has the same label. `graph` is typed `unknown` here;
`PyGraphDocument` of `@dialogram/diagram-server` states its shape.

## What it exports

Everything is exported from the package root.

| Use | Exports |
| --- | --- |
| State a graph | `GraphDocument` |
| Answer requests for a graph | `DiagramModelSource`, `ModelSourceOptions` |
| Say how a diagram is edited | `EditStrategy`, `DiagramOperationModuleHandle` |
| Read or write an element's type and arguments | `WorkflowDiagramTypes`, `WorkflowDiagramMetadata`, `WorkflowDiagramCss` |
| Colour the kinds of node of your product | `NodeFamilySpec` |
| Offer groups that the reader shows and hides | `ViewOptionGroup`, `ViewOptionsChangedAction` |
| Show a picture in the body of a node, and size the node for it | `NodePictureSpec`, `NodePictureMeta`, `NodePictureBase`, `NodePictureRule`, `pictureScale`, `fitPicture`, `pictureBox`, `pictureNodeSize`, `PictureFrame`, `pictureNameColumnAtMost`, `sniffPicture`, `takesPictureRoom` |
| Fill the outline of a hierarchy, and find a way in it | `HierarchyOutlineEntry`, `hierarchyRootAt`, `hierarchyTrailTo` |
| Adjust the webview client | `ProductClientBehavior` |
| Name a view of your own server, so that a refresh keeps its viewport | `VIEWPORT_KEY_ARG` |
| Open and close a node in place | `ToggleNodeOpenOperation` |
| Say, from a run's record, the firings that did not end well, and check the answer | `GraphSourceAnalysis.overlayFiringOutcomes`, `RecordedFiringOutcome`, `recordedFiringOutcomesOf` |
| Say why a node's firing failed, from the events or the record | `WorkflowDiagramMetadata.FIRING_ERROR`, `WorkflowDiagramMetadata.RECORDED_FIRING_ERROR` |
| Tell a batch of a run's history sent again from events that happen now | `ExecutionOverlayActionPayload.replay` |

Each module is also a path of its own, `@dialogram/shared/diagram-seams` for instance.

## What to mind

- What crosses the API of another VS Code extension is data: objects, strings, functions. The types of this package are safe there.
  Classes and dependency-injection modules of the other packages are not.
- The arguments that the platform writes on elements begin with `wf:` or `cal:`. Give your own another prefix.
- The rule of a node's picture is in one place, `NodePictureRule` of `node-picture.ts`: the normal width the cap counts in
  (140), the default and the bounds of the scale (2, 1.5 to 3), the part of the cap a column of port names takes at most
  (a quarter), the room of a picture not known yet (square), the limits
  of a file (50 MiB, 8192 pixels a side), and the bounds of what is in flight (two pictures at a time) and of a webview's
  copies (200, 64 MiB). The server sizes the node and the client draws it by the same functions. `isAnotherMachinesPath`
  is the rule of a network path.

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

- [How the parts work together](https://github.com/endrix/dialogram/blob/main/README.md#architecture), and
  [the `DiagramProfile` contract](https://github.com/endrix/dialogram/blob/main/README.md#the-diagramprofile-contract), which
  takes most of these types.
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
