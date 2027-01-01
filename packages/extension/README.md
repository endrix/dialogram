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
- cross-file drill-down navigation and file watching.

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

```
Consumer extension                 Dialogram extension host          Webview
------------------                 ------------------------          -------
DiagramProfile        ── activate ─▶ DialogramApi
(data + closures)                     └─▶ Custom editor provider ──▶ diagram-client (GLSP/Sprotty)
                                      └─▶ GLSP server (in-process) ─▶   ▲ model
                                      │      ├──▶ GLSP-MCP server (in-host, loopback HTTP)
                                      │      └──▶ Source file ◀──rewrites
                                      └─▶ Chat backend (ACP/opencode)
                                             ├─▶ Chat panel (webview)
                                             └─▶ attaches: GLSP-MCP + read-tools MCP (loopback HTTP)
```

The GLSP server runs **inside the extension host** (not a separate process),
and so do both MCP servers. Everything a profile registers is bound to the
*consumer's* `ExtensionContext`, so disposables die with the consumer
extension. Webview assets are served from Dialogram's own install directory.

### Packages

| Package | Role |
| --- | --- |
| `packages/shared` | Browser-safe types/constants shared by GLSP server and client: diagram types, DI binding keys, the seam interfaces (`DiagramModelSource`, `EditStrategy`, `DiagramEditBackend`, `ExecutionOverlaySink`, …) |
| `packages/diagram-server` | GLSP server: graph building, edit-operation handling, ELK layout, layout persistence, execution-overlay plumbing, load-time performance breadcrumbs |
| `packages/diagram-client` | GLSP/Sprotty webview client — ships the stock diagram **and** is consumable as a library (`createDiagramContainer`, `DiagramWebviewChannel`). See its [README](https://github.com/endrix/dialogram/blob/main/packages/diagram-client/README.md) for the full consumer contract |
| `packages/extension-core` | Profile-driven runtime: custom-editor activation, chat backend (ACP/opencode sessions, context injection, in-process MCP tools), run-event streaming. **`src/api.ts` is the public API contract** (future `@dialogram/api` package) |
| `packages/sidecar-toolkit` | Everything for *sidecar-backed* consumers: the CLI graph model source, the 21 edit-operation handlers, the run driver, Python navigation, and `createSidecarDiagramProfile` — the one-call profile assembler |
| `packages/extension` | The host extension shell: manifest, `activate()`, and the esbuild recipes for the two Node bundles and the webview assets |

Only `packages/extension` has a real build; the inner packages' `main` points
at `src/index.ts` and esbuild resolves `@dialogram/*` imports straight to
TypeScript sources.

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

### 2. Build-time library (custom views and model source)

For a consumer with **fully custom views and its own model source**. Instead
of calling across the extension boundary, the consumer bundles
`@dialogram/extension-core`, installed from npm, into its *own* extension
bundle (or, while it changes Dialogram too, read from a checkout) and calls
`activateProfileRuntime` directly. This unlocks the fields that may never
cross the extension API:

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
[`packages/diagram-client/README.md`](https://github.com/endrix/dialogram/blob/main/packages/diagram-client/README.md).

## The `DiagramProfile` contract

`packages/extension-core/src/api.ts` is the single source of truth
(`DIALOGRAM_API_VERSION = '0.9.0'`). A profile carries, in outline:

| Group | Fields |
| --- | --- |
| Identity | `key`, `displayName`, `settingsNamespace`, `customEditorViewType`, `glspClientId`, `glspClientName` |
| Commands | `commands` (22 consumer-owned command ids, three of them deprecated and ignored), `operationKinds` (port create/delete kind strings) |
| Model & edits | `modelSource` factory, `edits` (`'read-only'` or a strategy with operation modules), `serverModules`, `serverDiagramModule` (library mode only), `storageOptions` |
| Client | `clientBehavior` (neutral capability flags injected into the webview, and the product's words there: `kindLabels` for the kinds of a node, `run` for the Run and Stop icons; `paletteButtons` names the buttons of the palette's header the product does without), `clientAssets` (custom webview bundle — data only), `clientStylesheets` (the product's own stylesheets, served after the platform's — data only), `onWebviewMessage` (inbound message hook; its `ctx.revealRange(uri, range, { beside, preserveFocus })` opens a source over the diagram, or beside it) |
| Features | `watch` (file globs, and `affects`: which open diagrams a changed file reloads), `onEditorOpened` / `onEditorClosed` (a file's first diagram editor opened, its last closed), `loadPhaseWords` (the product's words, or none, for the platform's loading steps), `viewOptions` (what a reader may show and hide, from the palette), `outline` (a lazy outline group's rows on demand, and the product's rows), `navigation` (cross-file drill-down), `canOpenSource` (openability predicate), `editBackend` (chat mutation seam), `chat` (chat carry-overs), `runDriver` (factory receiving a `DiagramRunHost`), `newSourceFile` |

Everything optional degrades gracefully: no `chat` → no chat backend, no
`runDriver` → no run/stop commands or live glow, no `clientAssets` → the
stock webview bundle.

The returned `DiagramProfileHandle` exposes chat diagnostics, two
webview channels: `dispatchToWebview(uri, action)` (host→client GLSP action
over the overlay bridge) and `postToWebview(uri, message)` (raw
`webview.postMessage` for consumer-owned protocols such as cursor sync), and
the diagram's loading indicator: `loading.report(uri, { message, detail })`
and `loading.end(uri)`, for work the product does for a file's diagram
outside `getGraph` (a layout streamed in after the graph is drawn). Each
reaches every editor open on the file; a file can have two. So do
`revealOutlineRow(uri, row)` (the product's selection, shown in the
outline) and `setViewOptions(uri, changes)` (with `getViewOptions(uri)`, the
reader's choices, kept per file by the host). `loading`, `revealOutlineRow`,
`getViewOptions` and `setViewOptions` are optional: a Dialogram older than
them reports the same API version without them, so a product checks before
calling (`handle.loading?.report(...)`). What answers one webview's message,
`onWebviewMessage`'s `ctx.postToWebview`, goes to that editor alone.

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
- the source file is the single source of truth — no state-file overlays.

The toolkit's characterization suites run against fake sidecar/CLI fixtures
in `packages/sidecar-toolkit/test/fixtures/`, so the full protocol is
exercised without any product installed.

## The outline on demand

The outline (`GraphDocument.hierarchy`) rides on every model and is drawn
whole, which suits a hierarchy of views. A group of it that is a list of a
hundred thousand things is marked `lazy` with its `count`, and its rows stay
in the host: the panel asks the profile's
`outline.page(file, { group, offset, limit, query })` for the page the reader
scrolls to, and for the rows a filter finds. Only the rows on screen are in
the DOM. A row that is no node of the graph (no `nodeId`, or the role `item`)
is the product's: a click calls `outline.activate(file, { id, group, open })`.
To enter a view on a double click, run the profile's
`commands.refreshDiagramModel` with `{ sourceUri, workflowName, open: true }`:
the view is recorded as what the editor shows, so the next save or view
option marked `reload` is of it. The view entered is the editor's root, with
no crumb back to the file's root (a `trail` on the argument is ignored); a
product whose views lie below a root and that draws its own page enters them
from the page by the diagram's own navigation request, which carries the
trail (a model request with `wf:navTrail`, as a drill-down sends). The name
is not checked: one the file does not have is entered and asked for at every
save, so it is yours to give rightly. Only the file's own editor is asked,
not one showing the file in place inside another file's. Without `open: true` the
name is a refresh's hint: the view is drawn, nothing is recorded, and those
show the default view again. The command also takes `reload: true`, which
tells the model source to read the file again (`options.reload`, above);
entering a view does not need it.
`DiagramProfileHandle.revealOutlineRow(uri, { id, group, index, show })` shows
the product's own selection in the outline: the group opens, the page comes,
the row is selected and scrolled to. `outline.locate` answers where a row is
when the product did not say. A page may hold fewer rows than asked: the
panel asks for the rest from the first one missing, and only `total` ends the
list. With two editors on one file, each asks for its own pages and is
answered alone; a revealed row is shown in both; and `outline.activate` does
not say which editor the click was in, so what it selects is the file's. See
`DiagramOutline` in `api.ts` and shared `outline-pages.ts`.
`revealOutlineRow` is optional on the handle (`handle.revealOutlineRow?.(...)`):
a Dialogram older than it reports the same API version.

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

## View options

A profile (`viewOptions.groups`) or its model source (`GraphDocument.viewOptions`,
for groups that depend on the file) declares checkable groups of what a reader
may show and hide; the palette draws them under its tools. The host holds what
the reader chose, per file, in the file's layout record, so it survives a
reload and a reopen and applies before the first drawing.
`DiagramProfileHandle.getViewOptions(uri)` and `setViewOptions(uri, changes)`
read and set it with or without a diagram open (what a chat tool calls), and
`viewOptions.onDidChange` hears every change. Both are optional on the
handle, for a Dialogram older than them that reports the same API version;
check before calling. A reader's click in one editor of a file shows in every
other editor of it. In the webview a product's module handles
`ViewOptionsChangedAction` (diagram-client README, §6), a diagram surface's
included. A load abandoned through `ModelSourceOptions.signal` declares
nothing: its groups are not taken as the file's. See
`DiagramViewOptions` in `api.ts` and shared `view-options.ts`.

## Development

Requires Node 22 (volta pins Node 22.23.1 and npm 10.9.8). TypeScript strict,
four-space indentation, single quotes, all packages ESM (`"type": "module"`;
host bundles emitted as `.cjs`).

```bash
npm install
npm run build              # tsc -b + esbuild → out/, dist/
npm run watch              # incremental rebuild
npm test                   # vitest suites: diagram-server, diagram-client, extension-core, sidecar-toolkit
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

- [`packages/diagram-client/README.md`](https://github.com/endrix/dialogram/blob/main/packages/diagram-client/README.md)
  — the complete client-library consumer contract.

## Status

The DiagramProfile v2 program (fully neutral core, sidecar toolkit, client
library, first library-mode consumer) is complete; the API is at `0.9.0`. Known open items: a
`DiagramProfile.diagramType` field, publishing the `@dialogram/api` npm
package and the Marketplace publisher, and passing `opencodePath` into the
ACP client explicitly instead of via the environment.
