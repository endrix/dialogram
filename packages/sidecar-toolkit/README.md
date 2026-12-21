# @dialogram/sidecar-toolkit

For a product whose diagrams are read and edited by a program of its own. The program (the sidecar) reads a source file and says
what its graph is, and rewrites the file when the diagram is edited. This package assembles the whole `DiagramProfile` of
[Dialogram](https://github.com/endrix/dialogram), a platform for diagram editors in VS Code, from a description of that program, and
can run the diagram with the product's command-line tool.

You do not install it by hand as a rule: `@dialogram/extension-core` brings it. Name it in your own `package.json` when your package
manager gives a package only what it names (pnpm does).

## Install

```bash
npm install --save-dev @dialogram/sidecar-toolkit @eclipse-glsp/protocol@2.9.0 @eclipse-glsp/server@2.9.0 \
    @eclipse-glsp/server-mcp@2.9.0 inversify@^6.1.3 reflect-metadata@^0.2.2
```

All but the first are peer dependencies, and npm installs them by itself when you leave them out. The code runs in VS Code's
extension host, with Node 20 or later (VS Code 1.90 or later). The sidecar is any program that can be started.

## Example

The whole `src/extension.ts` of a product for files `*.flow`:

```ts
import type * as vscode from 'vscode';
import { activateProfileRuntime, type DiagramProfileHandle } from '@dialogram/extension-core';
import { createSidecarDiagramProfile, type SidecarProfileInput } from '@dialogram/sidecar-toolkit';

const input: SidecarProfileInput = {
    key: 'myproduct', displayName: 'My Product',
    settingsNamespace: 'myproduct',
    customEditorViewType: 'myproduct.diagram',
    sourceExtension: '.flow',
    // The sidecar: the command, and the prefix of its operations (`myproduct.exportGraph`).
    sidecarCommandDefault: 'myproduct-sidecar',
    sidecarOperationPrefix: 'myproduct',
    graphAcquisition: 'sidecar-export',
    // The command-line tool that runs a diagram: this product has none.
    cliCommandDefault: 'myproduct',
    cliRuns: false,
    // The words of the prompts, and what a new file holds.
    createNodeStrings: {
        newTypeNamePrompt: kind => `Name of the new ${kind}`,
        typeLabel: kind => kind,
        classNamePlaceholder: () => 'Name',
        sidecarDisplayName: 'My Product sidecar',
        invalidCapabilitiesResponse: 'The sidecar answered no capabilities.',
        missingCapabilities: ops => `The sidecar cannot ${ops.join(', ')}.`,
        invalidListResponse: (action, field) => `The sidecar answered ${action} without ${field}.`
    },
    createNodeBehavior: { capabilityProbeBeforeCreate: true, mergeProjectDiscoveredTypes: false, surfaceSidecarListErrors: true },
    newContainer: { label: 'Flow', decorator: '', importLine: '', template: name => `${name} -> output\n` },
    chat: { fullName: 'My Product' }
};

export function activate(context: vscode.ExtensionContext): Promise<DiagramProfileHandle> {
    return activateProfileRuntime(context, createSidecarDiagramProfile(input));
}
```

The manifest is that of the example of [`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core), the
build that of [`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build).

The sidecar is started once for each request. It reads one JSON object from its standard input, such as
`{ "file": "/work/demo.flow", "op": "myproduct.exportGraph", "args": {} }`, and writes the answer to its standard output:

```json
{ "status": "ok", "diagnostic": { "graph": {
    "nodes": [
        { "id": "a", "kind": "task", "label": "reader", "ports": [{ "id": "a.out", "name": "out", "direction": "out" }] },
        { "id": "b", "kind": "task", "label": "parser", "ports": [{ "id": "b.in", "name": "in", "direction": "in" }] }
    ],
    "edges": [{ "id": "e", "from": { "portId": "a.out" }, "to": { "portId": "b.in" } }]
} } }
```

An edit is a request too. Delete on a node asks for `myproduct.deleteNode` with its name in `args`; the sidecar rewrites the file and
answers `{ "status": "ok" }`, or `{ "status": "error", "message": "..." }`, which the user is shown. An edit written may carry warnings,
`{ "status": "ok", "diagnostic": { "warnings": [{ "code": "...", "message": "..." }] } }`: the edit stands, and the user is shown them
once, in one notification, or by the panel that asked for the edit when a card the user can see takes the outcome (in a few cases
by both)
([the sidecar contract](https://github.com/endrix/dialogram/blob/main/README.md#the-sidecar-contract)).

## What it exports

| Use | Exports |
| --- | --- |
| Assemble the profile | `createSidecarDiagramProfile(input)`, `SidecarProfileInput` |
| Word and shape the creation of nodes | `CreateNodeStrings`, `CreateNodeBehavior`, `CreateNodeVariant` |
| Run the diagram with the product's tool, and show its report | `CliRunRequest`, `CliRunResult`, `SidecarStatusSourceInput` |
| Mark which Python files hold a diagram | `PythonSourceMarkerSpec` |
| Use it through the installed Dialogram extension | `SidecarDialogramApi`, `CREATE_NODE_FEATURES` |

Two paths are for code of your own: `@dialogram/sidecar-toolkit/sidecar-source-marker` (`sidecarMarkedSources`, for the light entry of
a product that loads the platform late) and `@dialogram/sidecar-toolkit/python-tool-install-host` (`PythonToolInstaller`).

## What to mind

- The setting `<settingsNamespace>.sidecarCommand` is read before `sidecarCommandDefault`. Declare it in your `package.json`.
- A product with no sidecar sets `readOnly: true`, `graphAcquisition: 'cli-plan'` and `cliGraphArgs`: the tool named in
  `cliCommandDefault` prints the graph, and the diagram takes no edits.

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

- [The sidecar contract](https://github.com/endrix/dialogram/blob/main/README.md#the-sidecar-contract) and
  [the `DiagramProfile` contract](https://github.com/endrix/dialogram/blob/main/README.md#the-diagramprofile-contract).
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
