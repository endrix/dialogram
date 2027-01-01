# Dialogram

**Talk to your diagrams.**

Dialogram is a general-purpose diagram platform for VS Code extensions, built
on [Eclipse GLSP](https://eclipse.dev/glsp/), with an integrated agent chat
driven by [opencode](https://opencode.ai) (2 or later) over the Agent Client
Protocol (ACP). A consumer extension contributes a **diagram profile** — its model
source, edit strategy, command ids, chat configuration — and gets the full
platform in return:

- a GLSP custom editor that opens a source file as an editable dataflow
  diagram (webview client, property panel, context menu, palette, grid,
  SVG export),
- automatic ELK layout with per-file layout persistence, undo/redo through
  reversible workspace edits,
- a chat panel whose agent can inspect and edit the *live* diagram through
  in-process MCP tools, with per-turn selection context,
- run integration: execution overlays streamed onto the diagram (live node
  glow, running-agents bar with SSE token streaming), run/stop commands,
  bounded event replay when a webview is closed and reopened mid-run,
- cross-file drill-down navigation and file watching,
- selection tracing (opt-in, `clientBehavior.selectionTrace`): select a node
  and every path through it is drawn, what leads to it in green and what it
  leads to in blue, the rest faded, across nested group frames.

The platform core is **strictly product-neutral**: no consumer vocabulary
appears in the core packages (enforced in CI, see
[Neutrality gates](#neutrality-gates)). Everything product-specific arrives
through the profile.

Multiple consumers can be installed simultaneously — every command id, view
type, and settings namespace is consumer-owned and disjoint by contract.

## Architecture

Dialogram ships as a VS Code extension (`ebezati.dialogram`). Its build
emits two Node bundles plus the webview client assets:

| Bundle | What it is |
| --- | --- |
| `out/main.cjs` | Extension host entry: `activate()` returns the `DialogramApi` |
| `dist/platform.cjs` | The platform runtime (GLSP server, editor provider, chat backend, sidecar toolkit) — loaded once and shared by every profile |
| `dist/webview/diagram-client.*` | The stock GLSP/Sprotty webview client (browser IIFE + CSS with inlined fonts) |

Agents reach the diagram through **two in-process MCP servers**, both attached
to each chat session over loopback HTTP (no spawned stdio process): the in-host
**GLSP-MCP** server, hosted on the diagram's GLSP server and exposing the
diagram read and operation tools (opt-in via `DiagramProfile.mcp`), and the
in-process **read-tools** MCP server, which serves the profile registry's
read-only tools. Each makes a key as it starts, which the chat gives to its
agent, and answers no request without it: not another program's, nor a web
page's.

```mermaid
flowchart LR
    subgraph consumer["Consumer extension"]
        P["DiagramProfile<br/>(data + closures)"]
    end
    subgraph dialogram["Dialogram extension host"]
        API["DialogramApi"]
        EP["Custom editor provider"]
        GS["GLSP server<br/>(in-process)"]
        CB["Chat backend<br/>(ACP / opencode)"]
        GMCP["GLSP-MCP server<br/>(in-host, loopback HTTP)"]
        RMCP["Read-tools MCP server<br/>(in-process, loopback HTTP)"]
    end
    subgraph webview["Webview"]
        DC["diagram-client<br/>(GLSP/Sprotty)"]
        CP["Chat panel"]
    end
    SRC[("Source file")]

    P -->|activateDiagramProfile| API
    API --> EP --> DC
    EP --> GS
    GS -->|model| DC
    GS --- GMCP
    CB --> CP
    CB -. attaches .-> GMCP
    CB -. attaches .-> RMCP
    GS <--> SRC
```

The GLSP server runs **inside the extension host** (not a separate process),
and so do both MCP servers. Everything a profile registers is bound to the
*consumer's* `ExtensionContext`, so disposables die with the consumer
extension. Webview assets are served from Dialogram's own install directory.

### Packages

| Package | Role |
| --- | --- |
| [`packages/shared`](packages/shared/README.md) | Browser-safe types/constants shared by GLSP server and client: diagram types, DI binding keys, the seam interfaces (`DiagramModelSource`, `EditStrategy`, `DiagramEditBackend`, `ExecutionOverlaySink`, …) |
| [`packages/diagram-server`](packages/diagram-server/README.md) | GLSP server: graph building, edit-operation handling, ELK layout, layout persistence, execution-overlay plumbing, load-time performance breadcrumbs |
| [`packages/diagram-client`](packages/diagram-client/README.md) | GLSP/Sprotty webview client — ships the stock diagram **and** is consumable as a library (`createDiagramContainer`, `DiagramWebviewChannel`). See its [README](packages/diagram-client/README.md) for the full consumer contract |
| [`packages/extension-core`](packages/extension-core/README.md) | Profile-driven runtime: custom-editor activation, chat backend (ACP/opencode sessions, context injection, in-process MCP tools), run-event streaming. **`src/api.ts` is the public API contract** (future `@dialogram/api` package) |
| [`packages/sidecar-toolkit`](packages/sidecar-toolkit/README.md) | Everything for *sidecar-backed* consumers: the CLI graph model source, the 21 edit-operation handlers, the run driver, Python navigation, and `createSidecarDiagramProfile` — the one-call profile assembler |
| [`packages/build`](packages/build/README.md) | `@dialogram/build`: what a product builds with. `dialogramBuild` (esbuild options with the decorator check), `singleCopy` (one copy of GLSP, inversify, reflect-metadata, sprotty and elkjs in a bundle) and `copyDialogramAssets` (the run-time files a product ships) |
| `packages/extension` | The host extension shell: manifest, `activate()`, and the esbuild recipes for the two Node bundles and the webview assets |

In the checkout, only `packages/extension` has a real build. The inner
packages resolve to their sources (`exports` points at `src`), and esbuild
resolves `@dialogram/*` imports straight to TypeScript sources.

The packages are also built to be published, all at one version (0.14.1).
`npm run build:lib` compiles each to `lib/` (ESM, one file per source, by
esbuild with the tsconfig of the package, so the legacy decorators stay;
declarations by `tsc`). `npm run pack:packages` packs each into
`packs/<name>-<version>.tgz`, with `main`, `types` and `exports` taken from
its `publishConfig`, which point at `lib`. `npm run test:consumer` bundles a
product from those tarballs and loads it (`scripts/consumer-smoke/run.mjs`).
GLSP, inversify and reflect-metadata are peer dependencies: a product has one
copy of each, shared with the platform.

They are published to npm under the `@dialogram` organization by
`.github/workflows/publish.yml`, when a tag `packages-<version>` is pushed on
main: the workflow builds, runs the consumer smoke test and publishes the
tarballs (`scripts/publish-packages.mjs`). npm trusts that workflow by name
(trusted publishing), so no npm token is stored, and each version records the
commit it was built from (provenance). A release raises the version in the six
`package.json` files, and the `@dialogram` dependencies between them, which
are exact. `npm install` then updates `package-lock.json`. The change is
merged, then tagged:

```bash
git tag packages-0.10.1 && git push origin packages-0.10.1
```

npm accepts a trusted publisher only for a package that exists, so the first
release of a new package is published by hand, logged in to npm
(`node scripts/publish-packages.mjs`), and the workflow is named as its
publisher after that (`node scripts/publish-packages.mjs --trust`). A
version already on npm is skipped, so a release that stopped half way finishes
when it runs again. `--dry-run` shows what would go out.

### Changing Dialogram and a product together

A product can take the platform from a Dialogram checkout in place of npm.
With `DIALOGRAM_ROOT` set to the checkout, the bundles and the vitest suites of
the product read the sources there. The type check does not. It still reads
the declarations of the `@dialogram` packages that the product installed from
npm. A change that adds an API to Dialogram and uses it in a product at the
same time therefore goes in four steps.

1. Develop the change with `DIALOGRAM_ROOT` set to this checkout, built with
   `npm run build`, and run `npm run watch` in the product. Watch runs tsc and
   esbuild side by side. esbuild rebuilds the bundle from the sources of the
   checkout. tsc reports an error at each use of the new API, because the
   installed packages lack it. These errors are expected until step 2, and so
   is a failing `npm run build` in the product, which stops at the type check.
   The vitest suites do not type-check, so they run against the checkout. A
   change to the webview client needs `npm run watch` in this checkout as well.
   It rebuilds the stock client into `packages/diagram-client/dist`. The
   product copies that folder only when its own bundle rebuilds, so save a
   file of the product, or restart its watch, after a change to the client
   alone.
2. Merge the Dialogram change. Releases are a few days apart, never several
   on one day, so the change waits on main for the next one with what else
   main gathers. Until then the product builds on a local version of the
   packages, which never goes to npm:

   ```bash
   npm run build && npm run pack:local          # on main: packs 0.15.0-dev.1
   npm run use:local -- ../sv-ide 0.15.0-dev.1  # puts it into the product
   ```

   `pack:local` (`scripts/pack-local.mjs`) packs the checkout as the next
   minor release with `-dev.<n>` after it, into `local-packs/<version>/`, and
   writes the commit it was packed from into `SOURCE` there. `use:local`
   (`scripts/use-local.mjs`) puts that version into the product's
   `node_modules`, in each place the product loads a `@dialogram` package
   from, and leaves its `package.json` and its lockfile on the release they
   name. (`npm install --no-save` of the tarballs does not do: in a product
   with workspaces, npm keeps the release inside the workspace, where its exact
   pins send it.) The type check, the tests, the bundles and the VSIX of the
   product then read the local version as they will read the release, with no
   `DIALOGRAM_ROOT`. A plain `npm install` in the product puts the release
   back. The pull request of the product stays a draft, since its CI installs
   from npm.
3. Release main as above, on a day of its own. Raise the version and the
   `@dialogram` dependencies in the six `package.json` files, run
   `npm install`, merge that, and push the tag `packages-<version>` on main.
   `.github/workflows/publish.yml` publishes the packages.
4. In the product, raise the exact pins of `@dialogram/*`, `@dialogram/build`
   included, to that version, and run `npm install`. The product then builds
   from npm again. `npm run build` passes, and so does the CI of the product,
   whose pull request is then ready to merge.

## Consuming Dialogram

There are two ways in, ordered from simplest to most invasive.

### 1. Sidecar-backed diagrams (the wfpy / calpy path)

For a consumer whose source files are rewritten by an external **sidecar
CLI** (see [The sidecar contract](#the-sidecar-contract)). Declare Dialogram
in `extensionDependencies`, then hand the platform one flat literal of
product values — command ids, settings namespace, sidecar op prefix,
behavior flags — and let it assemble the profile **inside its own bundle**:

```ts
import * as vscode from 'vscode';
import {
    DIALOGRAM_EXTENSION_ID,
    isApiVersionCompatible,
    type DialogramApi,
    type SidecarDialogramApi
} from './dialogram-api'; // vendored @dialogram/extension-core/api + sidecar-toolkit types
import { MY_PROFILE_INPUT } from './profile'; // plain data, `satisfies SidecarProfileInput`

export async function activate(context: vscode.ExtensionContext) {
    const base = vscode.extensions.getExtension<DialogramApi & SidecarDialogramApi>(DIALOGRAM_EXTENSION_ID);
    const api = await base.activate();
    if (!isApiVersionCompatible(api.apiVersion)) {
        throw new Error(`Dialogram API ${api.apiVersion} is incompatible`);
    }
    const profile = api.createSidecarDiagramProfile(MY_PROFILE_INPUT);
    const handle = await api.activateDiagramProfile(context, profile);
    context.subscriptions.push(handle);
}
```

`createSidecarDiagramProfile` wires the toolkit's model source, server
modules, operation handlers, edit backend, run driver, navigation provider
and new-source-file command — everything DI-decorated stays inside the
platform bundle (see [The bundle-boundary law](#the-bundle-boundary-law)).

The profile it returns also has `runCli(file, args)`, where the CLI runs a
diagram (`cliRuns` is not `false`): the product's own host code runs its CLI
with it, started exactly as a run of the file starts it (the command, the
module form for an interpreter, the run root: see
[Execution overlays and run drivers](#execution-overlays-and-run-drivers)),
stopped at the deadline: on POSIX the CLI leads its own process group and the
whole group is stopped, on Windows only the CLI itself, not what it started. A product asks the CLI what
a run would find this way, rather than copying where and how a run starts.

A consumer whose diagram is a pure projection of a file — drawn by a CLI,
with nothing to edit — takes the same path without a sidecar: `readOnly:
true` with `graphAcquisition: 'cli-plan'` assembles a profile whose `edits`
is `'read-only'`, spawns no sidecar anywhere (no probes, no fallback export,
no raw sidecar commands) and still gives the chat its graph, from the plan
document. Openability can then be the product's own call,
`openability.predicate: (text, file) => boolean`, a cheap synchronous look at
the file's text that wins over the sidecar probe and the decorator scan.

The same predicate decides where the product's Open Diagram button shows. It
becomes the profile's `sourceMarker`, and the platform keeps the open files
whose text passes in the context key `<key>.diagramSources`. A product that
shares its extension with others (every Python product draws `.py` files)
writes its button's `when` clause as

```
resourceExtname == .ext && resourcePath in <key>.diagramSources && !activeCustomEditorId
  || resourceExtname == .ext && !<key>.diagramSources && !activeCustomEditorId
```

on one line, with no parentheses, which an older VS Code does not parse in a
`when` clause (`&&` binds before `||` in every version). The key is set as
soon as the product activates, an empty list when no open file passes, so the
second half holds only where it was never set: under a Dialogram older than
the key, or before the product has activated, the button shows on every file
of the extension, as it did before, and a click activates the product, whose
own check then decides. The key is kept only for a profile with a marker. A
Python product gives its predicate as data,
`openability: { python: { packages: ['pkg'], decorators: ['network'] } }`:
a file is its own when it imports one of the packages and uses one of the
decorators.

### 2. Build-time library (custom views and model source)

For a consumer with **fully custom views and its own model source**. Instead
of calling across the extension boundary, the consumer installs the
`@dialogram` packages from npm, bundles `@dialogram/extension-core` into its
*own* extension bundle and calls `activateProfileRuntime` directly. While it
changes Dialogram too, its build reads the packages from a checkout instead
(see [Changing Dialogram and a product together](#changing-dialogram-and-a-product-together)).
This unlocks the fields that may never cross the extension API:

- `serverDiagramModule` — a custom GLSP `DiagramModule` with the consumer's
  own server-side DI classes,
- `edits.operationModules` / `serverModules` — consumer-constructed inversify
  modules,
- a custom webview bundle composed with `createDiagramContainer` and served
  through `DiagramProfile.clientAssets` (data-only: paths, never code).

One realm rule governs this mode: **one esbuild bundle = one inversify/GLSP
realm.** The consumer's bundler must force a single instance of `inversify`
and the GLSP packages. The complete recipe (starter wiring, DOM anchors,
CSP, esbuild options, timing constraints) is in
[`packages/diagram-client/README.md`](packages/diagram-client/README.md).

A product in this mode ships the platform's run-time files beside its own,
as the asset contract has them: the stock client when it has no client of
its own, libavoid for the webview and the host, the ELK server jar when it
lays out with it, and their licenses. `copyDialogramAssets` of
`@dialogram/build` lists them and copies them from a built Dialogram
checkout (`scripts/dialogram-assets.mjs` re-exports it there), or, with no
checkout named, from the installed packages:

```js
const { copyDialogramAssets } = await import(pathToFileURL(path.join(dialogramRoot, 'scripts/dialogram-assets.mjs')).href);
copyDialogramAssets({ to: productFolder, dialogramRoot, stockClient: true, elkServerJar: 'resources/elk-server/elk-server.jar' });
```

A product with a platform of its own names its diagram editors in its
`package.json`, so that the platform of every other product knows them:

```json
"dialogram": { "diagramEditors": ["myproduct.diagram"] }
```

The view types are those of its `customEditors` that draw a diagram. A
platform reads the key from every installed extension, beside the profiles
activated on it. Opening a file never lands in another product's diagram
editor in place of the file's text editor.

#### Loading the platform on first use

A product that bundles the platform pays for it when its bundle loads: about
50 MB of the extension host and most of a second. A product that activates
on the files of a common language pays that in most windows, with no diagram
open. Such a product builds two bundles. The first is its entry, light, and
the second holds the platform and the code of the product that runs on it.
The entry calls the light entry of the platform first in `activate`:

```ts
import { activateLazyPlatform } from '@dialogram/extension-core/lazy';

export function activate(context: vscode.ExtensionContext): Promise<void> {
    const platform = activateLazyPlatform(context, {
        displayName: 'My Product',
        // The second bundle, required on first use: it calls activateProfileRuntime.
        load: () => require('./platform.cjs').activatePlatform(context),
        // The key of the Open Diagram button, kept from activation on (a
        // sidecar product: `sidecarMarkedSources(input)` of
        // `@dialogram/sidecar-toolkit/sidecar-source-marker`).
        markedSources: { key: 'myproduct', sourceMarker, sourceExtensions: ['.ext'] }
    });
    // What needs no platform (a walkthrough) is registered here, as before.
    return platform.activated;
}
```

It registers a stand-in for every command of the manifest, and for every
diagram editor the manifest names under `"dialogram": { "diagramEditors" }`.
The first one used loads the second bundle. From then on, a registration of
the id of a stand-in goes to the stand-in, whoever makes it: the platform,
the toolkit or the product. The platform's code is unchanged. A command run
while the platform loads waits for the end of the load, as VS Code waits for
an extension to activate, and a diagram restored at startup opens once the
platform has loaded. A command registered before any load (a walkthrough)
runs at once. A load that fails is shown once, and the commands that waited
fail with its reason. The light entry imports nothing of GLSP, the server or
the chat (`test/lazy-entry-light.test.ts`). The second bundle is a `require`
that the build of the first bundle marks external.

## The `DiagramProfile` contract

`packages/extension-core/src/api.ts` is the single source of truth
(`DIALOGRAM_API_VERSION = '0.9.0'`). A profile carries, in outline:

| Group | Fields |
| --- | --- |
| Identity | `key`, `displayName`, `settingsNamespace`, `customEditorViewType`, `glspClientId`, `glspClientName`, `sourceExtensions` (which files this diagram is a view of) |
| Commands | `commands` (22 consumer-owned command ids, three of them deprecated and ignored), `operationKinds` (port create/delete kind strings) |
| Model & edits | `modelSource` factory, `edits` (`'read-only'` or a strategy with operation modules), `serverModules`, `serverDiagramModule` (library mode only), `storageOptions`, `supportsElementCreation` (`false` empties the creation palette) |
| Client | `clientBehavior` (neutral capability flags injected into the webview, and the product's words there: `kindLabels` for the kinds of a node, `run` for the Run and Stop icons; `paletteButtons` names the buttons of the palette's header the product does without), `clientAssets` (custom webview bundle — data only), `clientStylesheets` (the product's own stylesheets, served after the platform's — data only), `onWebviewMessage` (inbound message hook; its `ctx.revealRange(uri, range, { beside, preserveFocus })` opens a source over the diagram, or beside it) |
| Features | `watch` (file globs, and `affects`: which open diagrams a changed file reloads), `onEditorOpened` / `onEditorClosed` (a file's first diagram editor opened, its last closed), `loadPhaseWords` (the product's words, or none, for the platform's loading steps), `navigation` (cross-file drill-down), `canOpenSource` (openability predicate), `sourceMarker` (whether a file's text is the product's, for its buttons), `editBackend` (chat mutation seam), `chat` (chat carry-overs), `runDriver` (factory receiving a `DiagramRunHost`), `statusSource` (node states from a report, shown on demand), `newSourceFile`, `viewOptions` (checkable groups of what a reader may show and hide, drawn in the palette; the reader's choices kept per file), `outline` (the rows of a `lazy` outline group, a page at a time: `page`, `locate`, `activate`) |

Everything optional degrades gracefully: no `chat` → no chat backend, no
`runDriver` → no run/stop commands or live glow, no `clientAssets` → the
stock webview bundle, no `sourceExtensions` → the platform filters by
extension nowhere and words its "please open a source file" messages without
naming one, no `supportsElementCreation` → the full creation palette, since a
diagram that cannot be authored has to say so.

`supportsElementCreation: false` is for a diagram that is a projection of a
source artifact: the graph is generated by reading a file, so a creation tool
has nowhere to write. It empties the palette — the platform's own categories
and the profile's `storageOptions.entityPaletteItems` alike. It says nothing
about edits that DO have somewhere to go: moves, routing and the persisted
layout are unaffected, and so is `edits`.

`storageOptions.keepLayoutRecord: false` is for a product whose files lie in
folders it does not own (files another party keeps, a tool's output): the
platform then writes no layout record beside them (`.layout/<file>.layout.json`)
and reads none: a record already there is ignored and left as it is. Each
diagram is laid out when it opens. Held in memory: the open bundles and the
held states until the editor closes, the reader's view options until the
window does. Not held: the positions the reader moved, the routes and the
port orders a layout chose; they stay on screen until the model is asked for
again (a view option marked `reload`, a change of the file, the view entered
again), which lays it out afresh. Every session of the profile and the host's
view options are made without the record; another profile in the same window
keeps its own. `WORKFLOW_DIAGRAM_DISABLE_PERSISTENCE=1` still keeps none for
the whole process. Where the record is kept and its folder cannot be written,
the diagram works on, holding the same as without a record, and the log says
so once per file, in one line.

The returned `DiagramProfileHandle` exposes chat diagnostics, two
webview channels: `dispatchToWebview(uri, action)` (host→client GLSP action
over the overlay bridge) and `postToWebview(uri, message)` (raw
`webview.postMessage` for consumer-owned protocols such as cursor sync), and
the diagram's loading indicator: `loading.report(uri, { message, detail })`
and `loading.end(uri)`, for work the product does for a file's diagram
outside `getGraph` (a layout streamed in after the graph is drawn). Each
reaches every editor open on the file; a file can have two. It also
shows a row in the outline (`revealOutlineRow(uri, { id, group, index,
show })`) and reads and sets a file's view options with or without a
diagram open (`getViewOptions(uri)`, `setViewOptions(uri, changes)`). And
it tells the end of each run the profile's run driver started
(`onDidEndRun`: the file, the graph, `clean`, `failed` or `stopped`, the
run's folder and, for a failure, its headline), as soon as the process has
ended and before the message that tells the person, so a product does not
wait for that message to be closed.
`loading`, `revealOutlineRow`, `getViewOptions`, `setViewOptions` and
`onDidEndRun` are optional: a Dialogram older than them reports the same API
version without them, so a product checks before calling
(`handle.loading?.report(...)`, `handle.onDidEndRun?.(listener)`).
What answers one webview's message, `onWebviewMessage`'s `ctx.postToWebview`,
goes to that editor alone.

What a load is given and told:

- `getGraph(sourceUri, options)` gets `options.progress`, to say what it is
  doing while it reads, and `options.signal`, an `AbortSignal` aborted when
  nobody waits for the graph any more: the editor closed, or a newer request
  for the same diagram (a save, another view) arrived while `getGraph` ran,
  once the diagram shows a graph (a first load is let finish). Nothing of a
  load whose signal was aborted is drawn, whatever it returns; once
  `getGraph` has answered, the signal is never aborted, and the answer is
  drawn. A request replaced while it still waited behind another never
  calls `getGraph`.
- `getGraph` gets `options.reload` when a caller ran
  `commands.refreshDiagramModel` with `{ sourceUri, reload: true }`: the file
  is to be read again, not only drawn again, once per value. A value is new
  for each such refresh and is on each of its requests, one per editor of
  the file. It passes to a newer request the reader waits on that replaces
  one carrying it before that one's load has answered (a save, say, or a
  navigation in place to another file in that moment, whose file is then
  read again once, which does no harm). No other request has it, the
  platform's own refreshes among them, and `requestOptions` are as without
  it. A load given it that answers, or fails by throwing, uses it up; one
  abandoned while it worked passes it on, so the same value can come twice:
  count it read once a load given it has read the file. The palette runs the
  command with no argument, so a reload that reads is a command of the
  product's own that passes `reload: true`.
- The Problems panel names a graph diagnostic's source by the profile's
  `displayName` (it said `workflow` for every product).

The functions in `chat` (each tool's `handler`, `graphContextProvider`,
`turnContextProvider`, `selectionContext.render`, each slash command's
`handler`) are supported over `activateDiagramProfile`: every extension runs
in the one extension-host realm and the profile object is handed over as it
is. What does not cross is a DI object (`serverDiagramModule`,
`serverModules`, `edits.operationModules`); see the bundle-boundary law
below.

### API versioning

Pre-1.0, **major.minor must match exactly** — a minor bump may break.
Consumers must call `isApiVersionCompatible(api.apiVersion)` at activation
and fail with an actionable message. `0.9.0` is the contract described
here.

## The bundle-boundary law

The one rule that shapes the whole API, learned the hard way:

> **DI-decorated classes, inversify `ContainerModule`s, and `Symbol`-keyed
> bindings must never cross an esbuild bundle boundary. Only data, closures,
> and structurally-typed plain objects may.**

Each bundle carries its own inversify realm and Symbol table; a class
constructed in a consumer's bundle has no injection metadata in the
platform's realm and fails at resolution time (or worse, at GLSP's
DI-less `new ctor()` probes). Consequences baked into the API:

- Sidecar profiles are assembled **platform-side** by
  `createSidecarDiagramProfile`; the assembler stamps
  `Symbol.for('dialogram.platformAssembledProfile')` on the result so the
  platform can tell its own DI objects round-tripping through the consumer
  from foreign ones.
- `assertProfileCrossesPlatformApiSafely` rejects unbranded
  `serverModules` / `edits.operationModules` at the API boundary, and rejects
  `serverDiagramModule` unconditionally — that field is build-time-library
  only.
- `DiagramProfile.clientAssets` is path strings, never code objects.
- Library-mode consumers must force singleton resolution of inversify/GLSP
  in their bundler so their extension bundle is one realm.

## The sidecar contract

Sidecar-backed consumers never touch source text from the extension. Every
diagram edit becomes an operation sent to an external **sidecar CLI**
(e.g. `wfpy-sidecar`, `calpy-sidecar` — libcst-based) that rewrites the file
while preserving formatting. The wire protocol:

- one process per request: one JSON request on stdin, one JSON answer on
  stdout,
- requests `{ file, op: "<prefix>.<name>", args }`,
- responses carry a `revision` content hash; mutations pass
  `expectedRevision` for optimistic concurrency,
- capabilities discovered through `getCapabilities`,
- the source file is the single source of truth — no state-file overlays,
- an edit refused is `{ "status": "error", "message", "diagnostic": { "code" } }`:
  nothing is written, and the person is told the message,
- an edit written may carry warnings, `{ "status": "ok", "diagnostic":
  { "warnings": [{ "code", "message" }] } }`: the edit stands, and the
  warnings are said once, in one notification, in the producer's words
  (`Written, with a warning: …`). An entry without a `message` is skipped.
  A producer that gives none is answered exactly as before,
- a property panel's annotation editor that sets `readsEditOutcome` hears
  the outcome of its own Save (written with its warnings, refused with its
  code and message, or not answered) and shows it at its fields. The panel
  answers the server whether a card the person can see took it; the server
  shows the notification unless that answer says so within five seconds
  (another element shown, the panel collapsed, the tab closed). An outcome
  is never lost: the card says it, or the notification does when no card
  the person can see takes it. In three cases both do: the element shown
  again after the notification (the card says the outcome it kept), the
  panel collapsed or the page hidden when the answer comes (the card says
  it on reopening), and an answer from the panel later than five seconds,
- a gesture the producer writes in several steps (a cut, a paste) says the
  warnings of each step in a notification of its own,
- the files a producer writes are read back, and put back on undo, as UTF-8
  text. A producer should refuse an edit of a file whose bytes are not
  UTF-8: an undo of it would not put back its bytes.

The toolkit's characterization suites run against fake sidecar/CLI fixtures
in `packages/sidecar-toolkit/test/fixtures/`, so the full protocol is
exercised without any product installed.

## Execution overlays and run drivers

A profile's `runDriver` factory receives a `DiagramRunHost`:

- `overlay: ExecutionOverlaySink` — push neutral execution events; the
  platform routes them to the webview as `dialogram.executionOverlay`
  actions (node glow, running-agents bar, SSE token streaming),
- `requestRefresh(sourceUri, kind)` — ask for a model rebuild without
  holding the GLSP connector,
- `useLiveOverlaySignatureSource(...)` — drive live-execution glow for runs
  started outside the IDE.

Overlay events are replayed (bounded, anchor-preserving) when a webview is
closed and reopened mid-run, so the bar and glow survive tab churn. The
toolkit ships `CliRunDriver` — a complete implementation over a spawned CLI
with SSE event streaming, per-entity agent-tool overrides, and process
control — which sidecar profiles get for free.

Stop sends a run's process group SIGTERM and kills it 1.5 s later. A
product whose CLI stops in steps of its own on a signal, as on a terminal's
Ctrl-C pressed once and then again, gives `runStop` in its profile input
(`{ signals: ['SIGINT', 'SIGINT'] }`): each press then sends the next signal
to the group, with no kill timer (a press within 500 ms of the last is the
same press), the diagram's Stop and a notification say the run is stopping
and what the next press does, and a press after the last signal kills the
group. A run so signalled is told by how it ended and by its record: finished
when it had finished by itself, failed when it failed by itself, and
otherwise stopped, offered to be resumed where it can be, never to be fixed.
Closing the window sends the first signal and does not wait. On Windows a
run is stopped as without it. The toolkit's
[README](packages/sidecar-toolkit/README.md#how-a-run-is-stopped) says it in
full.

`overlay.publish(sourceUri, states)` sets the node states the diagram shows
(the whole set; `[]` takes them off): `running` draws the turning ring,
`succeeded` green, `failed` red, `stopped` (a firing the run's stop
interrupted) in the colour of a warning, the classes a live run draws with.
A node says its state in a word a screen reader reads. They are
kept, matched by node id in whatever view is shown, and drawn again when the
editor reopens. A profile whose states come from a report rather than a run
(a coverage table, a list of checks) declares a `statusSource` instead of a
driver: a label, a show and a clear command, and `collect(file)` returning the
states. The platform registers the commands, offers "Show <label>" and "Clear
<label>" on the canvas's context menu, and publishes what `collect` answers.
The toolkit's `SidecarProfileInput.statusSource` gives `collect` a runner for
the product's configured CLI that resolves to its JSON.

Every start of a product's CLI the toolkit makes runs in one folder, the run
root: a run, the profile's `runCli`, the `cli-plan` graph export (the plan,
the hierarchy export, a child's node identities, the chat's graph from the
plan) and a status source's reports. It is the workspace folder that holds
the file, the innermost one where folders are inside one another, and never a
folder above it: a `.git` or a `package.json` above the workspace folder (a
home directory kept in git, one planted in `/tmp`) does not move a run, and
neither does one between the file and its folder. A file outside every
workspace folder, or in a window with no folder, runs in its own folder. A
file VS Code finds in no folder is compared once more with symbolic links
followed, its own included: named by the path a link leads to, or itself a
link to a file in a workspace folder, it runs in that folder. The sidecar is
not the CLI: it starts at the file's Python package root, which an import of
the file needs.

## Development

Requires Node 22 (volta pins Node 22.23.1 and npm 10.9.8). TypeScript strict,
four-space indentation, single quotes, all packages ESM (`"type": "module"`;
host bundles emitted as `.cjs`).

```bash
npm install
npm run build              # tsc -b + esbuild → out/, dist/
npm run watch              # incremental rebuild
npm test                   # vitest suites: diagram-server, diagram-client, extension-core, sidecar-toolkit, build
npm run test:consumer      # pack every package, bundle and load a product built from the tarballs (needs npm run build)
node scripts/publish-packages.mjs --dry-run   # what a release would publish to npm
npm run check:neutrality   # the five product-neutrality gates (CI gate)
npm run package            # vsce package → dialogram-<version>.vsix at repo root
```

Single test file: from the package directory,
`npx vitest run test/<file>.test.ts`. Tests alias the `vscode` module to a
local mock and run in a node environment; the diagram-client suite also
proves the library consumer path by running the documented esbuild recipe
headlessly.

### Neutrality gates

`npm run check:neutrality` enforces that the platform stays product-free:

1. **Core content** — no `sidecar|wfpy|calpy|python` token anywhere in
   `diagram-server`, `diagram-client`, or `extension-core` sources.
2. **Toolkit content** — no `wfpy|calpy|calLang` token in `sidecar-toolkit`
   sources; the toolkit is sidecar-generic, products inject their strings.
3. **File names** — no product-derived file names in the core packages.
4. **No VS Code MCP host** — no `vscode.lm` in any package's sources; agents
   reach the diagram's MCP server over its loopback URL only.
5. **No product source extension** — the core never decides from a literal
   file extension whether a path is a product's source; it asks the profile's
   `sourceExtensions`.

If a change trips a gate, the fix is to move the product value into the
consumer's profile input — never to extend the allow-list.

### Debugging aids

- `[dialogram build] <bundle> <ISO timestamp> <git sha>` — stamped into each
  bundle at build time; check the extension host console to confirm the
  running bundles are fresh.
- `[dialogram perf] load <file>#<n>: acquire=… layout=… loadTotal=…` —
  per-load phase attribution emitted by the diagram server, including whether
  the caller-reference scan was deferred off the first paint. Loads after the
  first should be low-millisecond (memoized); the caller-reference scan runs
  bounded in the background and redelivers via a `refresh-*` model request.

## Documentation

- [`packages/diagram-client/README.md`](packages/diagram-client/README.md)
  — the complete client-library consumer contract.
- The READMEs of the other packages, as npm shows them:
  [`shared`](packages/shared/README.md),
  [`diagram-server`](packages/diagram-server/README.md),
  [`sidecar-toolkit`](packages/sidecar-toolkit/README.md),
  [`extension-core`](packages/extension-core/README.md) and
  [`build`](packages/build/README.md).

## Status

The DiagramProfile v2 program (fully neutral core, sidecar toolkit, client
library, first library-mode consumer) is complete; the API is at `0.9.0`. Known open items: a
`DiagramProfile.diagramType` field, publishing the `@dialogram/api` npm
package and the Marketplace publisher, and passing `opencodePath` into the
ACP client explicitly instead of via the environment.
