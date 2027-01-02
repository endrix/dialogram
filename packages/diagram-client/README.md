# @dialogram/diagram-client

The webview half of [Dialogram](https://github.com/endrix/dialogram), a platform for diagram editors in VS Code: the client, on
Eclipse GLSP and Sprotty, that draws a diagram and takes the reader's edits. The package holds two things. One is the stock client,
built (`dist/diagram-client.js` and `dist/diagram-client.css`), which a product ships as it is. The other is a library, from which a
product composes a client of its own: the stock diagram with its modules added, or the neutral base with views of its own.

You do not install it by hand for the stock client: `@dialogram/extension-core` brings it, and `copyDialogramAssets` of
[`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build) copies it into `dist/webview/` of your extension. Name it in your
own `package.json` when you bundle a client of your own. This document is for that case.

## Install

```bash
npm install --save-dev @dialogram/diagram-client @eclipse-glsp/client@2.9.0 @eclipse-glsp/protocol@2.9.0 \
    @eclipse-glsp/sprotty@2.9.0 @eclipse-glsp/vscode-integration-webview@2.9.0 inversify@^6.1.3 reflect-metadata@^0.2.2
npm install --save-dev @dialogram/build esbuild
```

All but the first of the first command are peer dependencies; npm installs them by itself when you leave them out. The second
command is for the build of your client (§3). The code runs in the webview, not in Node. Set `experimentalDecorators` and
`skipLibCheck` in your `tsconfig.json`: inversify is written for the first, and the types of some of GLSP's own dependencies need the
second.

## Consuming the client library

### 1. What the library owns

Import these from the package root (`@dialogram/diagram-client`):

| Export | Purpose |
| --- | --- |
| `createDiagramContainer(options, ...cfg)` | Compose a GLSP container: neutral base + your feature modules. |
| `composeDiagramModules(options)` | The ordered module list the factory loads (test/introspection seam). |
| `DiagramContainerOptions` | `{ clientId, features, withStockViews? }`. |
| `DiagramWebviewChannel`, `installDiagramWebviewChannel`, `getDiagramWebviewChannel` | The ONE host↔webview notification channel (see contract 2). |
| `diagramBaseModule` | The product-neutral base module (loaded first by the factory). |
| `workflowViewsModule`, `workflowFeaturesModule` | The stock model/view + feature-UI modules — reuse them or ignore them. |
| stock model / view classes (`WorkflowNode`, `ExternalActorNodeView`, …) | For consumers who want to EXTEND the stock elements. |

The library deliberately does **not** re-export GLSP/Sprotty. A custom-view
consumer imports `configureModelElement`, `RectangularNodeView`,
`PolylineEdgeView`, `IView`, `svg`, `ContainerModule`, etc. from
`@eclipse-glsp/client` / `@eclipse-glsp/sprotty` / `inversify` **directly**, and
must resolve them to the SAME copies the library resolves to, at the version its
peer dependencies name (a second GLSP realm means divergent DI Symbols and a
broken container).

The package root exports **no starter**. The stock start-up is
`startStockDiagram`, imported by its path
(`@dialogram/diagram-client/stock-starter`), because it brings GLSP's VS Code
webview integration with it; it starts the stock diagram with your modules added.
A consumer with views of its own alone brings its own
`class extends GLSPStarter` and wires the two library calls inside it (see §4).

### 2. Contracts (do not break these)

**Build-time composition only.** Consumer feature modules compose INSIDE the
consumer's own webview bundle, at build time. One inversify realm + one Symbol
table per bundle: a DI-decorated `ContainerModule` must never be constructed
host-side and passed across the extension API, and must never cross an esbuild
boundary. The `DiagramProfile.clientAssets` seam (§5) is therefore **data only** —
URI/path strings, never code objects.

**Single `acquireVsCodeApi()`.** A webview may acquire the VS Code API exactly
once. The host HTML acquires it in its inline bootstrap script and caches the
handle (e.g. on `window`), then overrides `acquireVsCodeApi` to return the cached
handle so libraries that call it internally do not throw. The library's channel,
the chat panel, and any custom feature all share that ONE handle — never acquire
it a second time.

**DOM-anchor contract.** The diagram is drawn into the element whose id is the
`clientId` you pass to `createDiagramContainer`. The HTML of the editor provider
has it, whichever bundle `clientAssets` (§5) names. A page that you write
yourself, such as a panel that draws with this client, MUST hold it before the
bundle runs: `<div id="${clientId}">`, or `<div id="${clientId}_container">`, in
which GLSP's webview widget makes it. Without it nothing is drawn. The offscreen
measuring layer (`${clientId}_hidden`) and the hover layer (`sprotty-popup`) are
made when the page has none.

**An agent's firing, as a run driver says it.** The Running agents bar
and the chat's run view read a run's events: `agent.message.start` (with
`fire`, the firing's number) starts a firing, and `agent.message.end` ends
it. Its `outcome` decides how it is shown: `ended` done, `failed`, `stopped`;
without one it knows, `stopReason` `error` is failed and `cancelled`
stopped; where neither decides, an end with an `error` is failed and one
without is done. `error` is shown as text with a firing that failed or was
stopped: its first line with text on it, as a terminal would have left it
(no escape sequences, no control characters, what follows a lone carriage
return over what came before, no characters that turn the order of text).
An end whose `fire` is below the firing running is not shown; a start with
no `fire` forgets the last number. `run.finished` with `status` `failed` or
`stopped`, or the stream closing before the run's end, leaves a firing still
running stopped; any other end of the run leaves it done, and where that end
said no status, a later `run.process.ended` (the platform's run driver, with
how the run's process ended) turns it stopped when the process failed or was
stopped.

**A firing's end, on its node.** A firing that ended failed or stopped is
drawn so on its node as soon as its end comes, while others still run: the
fold gives it, by its `instance` (an instance path from the run's root,
joined by `/`), to the painter of the published states, which places it on
the one node of the view that is that instance, or the member of an open
node's frame that is it, or the closed node that holds it
(`instanceNodeInView`, by the view's path from the run's root, the root's
`wf:runViewPath`, which the server sets, and each node's name as it
navigates, `wf:entityInstanceName` or its label); never on a boundary node, and
nowhere in a view with no such path. It puts the outcome on the node as an
arg of its own (`cal:firingOutcome`) and takes nothing else off: the node is
drawn with the outcome over its other run states while the arg is on
(`nodeRunState`, and `FiringOutcomePostprocessor`, which takes the hidden
classes off the drawing after the platform has copied the model's classes
onto it), and with them, as they then are, once it is off: when the agent
fires again, or a run starts. Where the record and the firing's end
disagree, the firing's end is drawn. Each node says its name and its run
state (`writer: failed`) in an SVG title, which a screen reader reads. A
failed firing's title says why on a line of its own (`writer: failed.` and the
error's first line with text, as a terminal leaves it, cut to 160 characters):
the end event's `error`, kept with the outcome as `cal:firingError`, or the
record's as `cal:recordedFiringError`, whichever goes with the end drawn
(`firingErrorOf`, `nodeRunState`'s `error`). A stopped firing says no reason.

**A firing's end from the run's record.** A window reload forgets the run's
events. Where the product reads, from the run's record, the firings that did
not end well (a sidecar profile's `recordedFiringOutcomes`), the server places
each as above and puts it on its node as `cal:recordedFiringOutcome`, and the
node is drawn with it as with a firing's end from the events
(`firingOutcomeOf`, read by `nodeRunState` and the postprocessor): the same
before a reload and after it. A node's end from the events, while the window
has one, is drawn over the record's. The fold hands the run the window last
saw start to the painter (`showLiveRun`), which puts it on the root
(`cal:liveRun`): a record draws its ends only when it is that run's
(`wf:viewerOverlayRunId`), or, for a run whose start gave no id, once that run
is no longer going; so a run's start hides the ends of an earlier run's record.

**The run a navigation carries.** The bar says the run the view shows
(`wf:selectedRunId`, for the run picker and the stepper) and, when the server
says it was asked for (`wf:selectedRunChosen`), the chosen run
(`chosenRunId`, also on `__calDiagramContext`). A step into a nested view, a
crumb and the caller and workflow pickers carry the chosen run only: the
latest run, sent as if chosen, would keep the editor on it when the next run
comes, since the host refreshes an editor with the run it asked for. A run
that starts in the editor releases the chosen run (`releaseChosenRun`, on a
batch with `run.started` that is not a `replay`): the crumbs and pickers read
it when they are used (`chosenRunOf`), so a navigation after the start
carries none, and a model that names a chosen run again is carried again.

**The button stack in a short canvas.** In a canvas shorter than its
buttons, the button stack is as high as the room between its bottom and the
palette's button (one button at the least) and scrolls inside, clear of the
palette's button in a canvas of 116 pixels and more. It shows no scrollbar:
while it holds more than it shows, the edge that holds more fades
(`wf-more-far`, `wf-more-near`) and a wheel over it scrolls it
(`overflow-cues.ts`).

**Parser-blocking script timing.** Load the client bundle with a **classic**
`<script nonce="…" src="…">` tag — parser-blocking on purpose. It runs (and
installs the messenger via the starter ctor) synchronously, in document order,
**before** VS Code flushes any queued `postMessage` to the webview. Do **not** add
`defer`, `async`, or `type="module"`: any of them defers execution past the
message flush, and early host notifications (the diagram identifier, an
in-progress run's overlay batch) are dropped before a handler exists.

### 3. The esbuild recipe

The stock client is bundled with esbuild (`packages/extension/esbuild.mjs` of the
repository). Your own entry is bundled with the SAME options, and with
`jsxFactory` when it has custom SVG views. `dialogramBuild` and `singleCopy` come
from [`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build):

```js
import * as esbuild from 'esbuild';
import { dialogramBuild, singleCopy } from '@dialogram/build';

await esbuild.build(dialogramBuild({
    entryPoints: ['src/webview-app.ts'], // your entry: imports createDiagramContainer or startStockDiagram
    outdir: 'dist/webview',
    bundle: true,
    format: 'iife',                      // webviews are not module-scoped
    platform: 'browser',
    target: 'ES2017',
    jsxFactory: 'svg',                   // Sprotty JSX views (.tsx `/** @jsx svg */`)
    minify: true,
    loader: {
        '.css': 'css',                   // GLSP + your CSS inlined into one stylesheet
        '.ttf': 'dataurl',               // codicon / fonts inlined as data URIs
        '.woff': 'dataurl',
        '.woff2': 'dataurl',
        '.eot': 'dataurl',
        '.svg': 'dataurl'
    },
    define: {
        'process.env.NODE_ENV': '"production"',
        global: 'window'
    },
    plugins: [singleCopy({ resolveDir: process.cwd() })] // one GLSP, one inversify
}, { packagesDir: null }));              // the packages are installed
```

Notes:
- The CSS loader emits ONE sibling stylesheet next to the JS bundle; serve both.
- Fonts (codicons) are inlined as data URIs, so the CSP needs `font-src … data:`.
- The library is authored in ESM; esbuild resolves and bundles it fine even if the
  consumer's own `tsconfig` is CommonJS (the module mismatch is papered over by
  the bundler — the type-check is a separate, consumer-side concern).

`dialogramBuild` adds plugins around yours:
- before them, a check that fails the build, naming the module, when one was
  compiled with standard decorators: inversify's property `@inject` throws when
  such a bundle loads ("Cannot read properties of undefined (reading
  'prototype')");
- last, the write: only when no `onEnd` failed the build, and only the files
  that changed, so a failed build leaves the last good bundle.

It writes the bundle itself (leave `write` out); `{ inMemory: true }`
leaves the outputs in `outputFiles` instead, checked all the same. A "build
succeeded" line belongs in `{ onWritten }`, which runs once the files are on
disk: a plugin's `onEnd` of yours runs before the write.

`singleCopy` resolves every import of GLSP, Sprotty, inversify, reflect-metadata
and elkjs from one folder, yours here, so the bundle has one inversify realm.
`extraCopies(result.metafile)` of the same package names what is in a bundle
twice (build with `metafile: true`).

**Against a checkout.** The package has an `exports` map: installed, the path
imports in §4 (`@dialogram/diagram-client/stock-starter`,
`@dialogram/diagram-client/diagram-client.css`) resolve by themselves. A product
built against a Dialogram checkout instead takes the helpers from there and names
the checkout's packages, which maps `@dialogram/<pkg>[/<subpath>]` to their
sources:

```js
const { dialogramBuild, singleCopy } = await import(
    pathToFileURL(path.join(dialogramRoot, 'packages/build/src/index.mjs')).href
);

await esbuild.build(dialogramBuild({
    // ...the options above, with singleCopy({ resolveDir: dialogramRoot })
}, { packagesDir: path.join(dialogramRoot, 'packages') }));
```

The mapping is esbuild's `alias` (`dialogramAlias`), not an `onResolve` plugin:
esbuild applies a `tsconfig.json` only to a path its own resolver found, so a
module a plugin resolves is compiled without the package's
`experimentalDecorators`. It shows only once a decorated module is first imported
by package name, which is why a plugin can seem to work. With the alias, a
`@dialogram/` path that it does not map and `external` does not name is refused,
after your plugins: esbuild would otherwise look for it in `node_modules`
(another checkout, perhaps).

The repository tests these builds: `test/consumer-build.test.ts` bundles a
fixture that imports `createDiagramContainer`, `test/stock-starter-build.test.ts`
a product entry through the alias, with its stylesheet order and its decorators,
and `scripts/consumer-smoke` a product that installs the packed packages.

### 4. Wiring your starter

**The stock diagram with your modules added.** When your bundle is the stock
diagram plus a few modules of your own (a property-panel contribution, a view,
a rebinding), do not write a starter: call the stock one. It is what the
shipped bundle runs, so you get the same channel, overlay routing, palette
header controls and SVG export. Your modules load after the stock views and
feature UI, where a `rebind` replaces what a stock feature module bound. The
VS Code integration and GLSP's grid, helper-line, hover and context-menu
modules still load after yours, and the context-menu service is rebound last,
so those you cannot replace this way. Do not pass a stock module in
`features`: the starter already loads them, and it throws rather than register
them twice.

`@dialogram/diagram-client/stock-starter` is a path import, which the package
root does not repeat. Built against a checkout, it needs the alias in §3.

```ts
// Import the starter FIRST: its imports bring GLSP's own stylesheets, and
// esbuild writes CSS in the order it meets it, so the stock rules, then yours,
// override GLSP's.
import { startStockDiagram } from '@dialogram/diagram-client/stock-starter';
import '@eclipse-glsp/vscode-integration-webview/css/glsp-vscode.css';
import '@eclipse-glsp/client/css/grid.css';
import '@vscode/codicons/dist/codicon.css';
import '@dialogram/diagram-client/diagram-client.css';
import './my-client.css';
import { myFeaturesModule } from './my-modules';

startStockDiagram({ features: [myFeaturesModule] });
```

A sidecar product names the built bundle with `clientAssets` on its
`createSidecarDiagramProfile` input (§5).

**An annotation editor.** The property panel draws a card for every
annotation on a node's definition: Save, Remove, and a free key/value row per
argument. To give one annotation controls of its own, bind an
`AnnotationEditor` in your features module:

```ts
import { ContainerModule } from 'inversify';
import { AnnotationEditor } from '@dialogram/diagram-client';

export const myFeaturesModule = new ContainerModule(bind => {
    bind<AnnotationEditor>(AnnotationEditor).toConstantValue({
        annotationName: 'retry',     // edits @retry(...)
        reservedArgs: ['times'],     // the free rows skip it
        render({ args, body }) {
            const input = document.createElement('input');
            input.value = args.get('times') ?? '';
            input.addEventListener('input', () => args.set('times', input.value));
            body.appendChild(input); // Save reads `args`
        }
    });
});
```

Without `formatAnnotation`, Save writes `@name(key=value, ...)`. With
`mergeArgUpdates`, Save also sends the arguments, so the server keeps the
ones the card does not show. `guiOnlyArgs` are keys your editor keeps in
`args` for its own state; Save writes them nowhere. `quickAdd` puts an "add
from template" button in the Annotations header. With `readsEditOutcome`,
the editor hears what became of its Save: `context.onEditOutcome(listener)`
is called with `{ ok, code?, message?, unanswered?, warnings }` while the
card is drawn (a refusal redraws nothing, so the fields still hold what was
typed), and `context.editOutcome` carries the last one when the card is
drawn again after it arrived: after an edit written, or after a refusal
when the panel is drawn again. It is kept until the card's next Save, until
another element is shown, and, for an edit written, until the card is drawn
from the arguments it was saved from after the edit was seen (the edit
undone). A card in the page, not collapsed, that listens shows the outcome
for the person, and the panel tells the server so; otherwise the server
says it in a notification, as for an editor that does not read it. The
card is also given an outcome a notification said, when the element is
shown again, the panel reopened or the page shown, so in those cases the
person is told by both. There is one editor per
name: a later binding replaces an earlier one, so a module loaded later can
replace an editor an earlier one bound.

**Parameters shown and not edited.** A node's `READ_ONLY_PARAMETERS`
argument (`ReadOnlyParameter` entries, `name`, `value`, `type`, `reason`,
from `@dialogram/shared`) is listed in its Instance Parameters after the
editable parameters: name, type, the value as text and the reason under it
("Not editable here." without one), with no field and no button. A node with
only such parameters gets the section too. The title keeps the editable
count (`Instance Parameters (1/2)`) and the header says the read-only one
beside it (`2 read-only`). The
product's entry wins over the panel's field: a name shown read-only gets no
field even where the node also gives it as a parameter, and it is not
offered to add. A name is shown once, as its first entry gives it. A long
value is bounded in height and scrolls in its row; while it does, it is a
region the keyboard reaches (`tabindex="0"`, `role="region"`), and Ctrl+A
in it selects the value only. A row is a `group` whose label says it is
read-only, whatever the reason says. The server puts them there from the
product's `readOnlyParameters(meta)` (its storage options); they are kept
apart from `ENTITY_PARAMETERS`, which a paste and an edit write back.

**Node sections.** To show more about a node than the panel's own sections,
bind a `NodeSectionContribution`. It needs an `id`; every hook is optional:

```ts
import { ContainerModule } from 'inversify';
import { NodeSectionContribution, createPropertySection } from '@dialogram/diagram-client';

export const myFeaturesModule = new ContainerModule(bind => {
    bind<NodeSectionContribution>(NodeSectionContribution).toConstantValue({
        id: 'owner',
        infoRows: node => [{ label: 'Owner', value: String(node.args?.['my:owner'] ?? '') }],
        last: node => {
            const section = createPropertySection('History');
            section.querySelector('.property-section-content')!.textContent = '…';
            return section;
        }
    });
});
```

- `infoRows` are rows of Basic Info, after the node's type. A frame that is
  not a node opened in place has no type, no annotations and no parameters,
  and its title for a name; where a contribution gives rows, they are all it
  has. Where a person can edit the title of a frame (`editTitle` on its
  scope), the panel has a field for it, named "Title", before the rows. A row
  with `editsTitle: true` names the field, and has it in its place; its
  `value` is shown where the title cannot be edited, as in a read-only view.
- `afterAnnotations` and `last` return a section, or nothing.
- `prepare(node, root)` runs before a selected node is drawn.
- `modelChanged(node, content)` runs on every model change while the panel
  shows the node. The panel does not redraw then: the contribution updates
  its own section in place.
- `install(host)` runs once. Its `host.redrawIfShowing(id)` draws the node
  again, for an answer that arrives later.

Contributions are asked in the order their ids were first bound. A later
binding for an id replaces the earlier one.

**Why a click made nothing.** A click of the palette's tool on a place that
does not take what the tool makes sends nothing. To say why, in one line,
bind a `CreationRefusalContribution`:

```ts
import { ContainerModule } from 'inversify';
import { CreationRefusalContribution } from '@dialogram/diagram-client';

export const myFeaturesModule = new ContainerModule(bind => {
    bind<CreationRefusalContribution>(CreationRefusalContribution).toConstantValue({
        id: 'where-nodes-go',
        refusalOf: (element, elementTypeId) => (element.args?.['my:parts'] ? 'Click in one of its parts.' : undefined)
    });
});
```

`element` is the one that does not take it: the innermost under the pointer
that holds others. The first line given is shown as the client's other
notices are; with none, nothing is shown.

**Annotation templates.** The Annotations header's "Wizard…" adds an
annotation from a template, or from a name and arguments typed in. To offer a
template, bind an `AnnotationTemplate`:

```ts
import { ContainerModule } from 'inversify';
import { AnnotationTemplate } from '@dialogram/diagram-client';

export const myFeaturesModule = new ContainerModule(bind => {
    bind<AnnotationTemplate>(AnnotationTemplate).toConstantValue({
        annotationName: 'retry',
        label: '@retry (run again on failure)',
        async compose({ existing }) {
            const times = existing?.arguments?.find(a => a.name === 'times')?.value ?? '3';
            return `@retry(times=${times})`; // or undefined: the person cancelled
        }
    });
});
```

There is one template per annotation name, and a later binding replaces an
earlier one. The wizard lists them before its own "Custom annotation…" entry
(`custom`), which a template cannot replace.

The stock bundle binds no editors, sections or templates.

**Node openers.** A double-click on a node opens its definition, unless the
network navigation opens something for it. To open something else for some
of your nodes, bind a `NodeOpener` with an `id`: its `open(node, { sourceUri })`
returns the actions to run, or `undefined` to leave the node to the platform.
Openers are asked in the order their ids were first bound, and the first
that answers wins; a later binding for an id replaces the earlier one. The
stock bundle binds none.

**The palette.** Its body holds the tools and the view options, its header a
row of buttons. To add to either, extend `ViewToolPalette` and rebind
`ToolPalette` to it:

```ts
import { ToolPalette } from '@eclipse-glsp/client';
import { ContainerModule, injectable } from 'inversify';
import { ViewToolPalette, type PaletteButton } from '@dialogram/diagram-client';
import { editor } from './my-editor'; // your own code

@injectable()
class MyPalette extends ViewToolPalette {
    protected override headerButtons(): readonly PaletteButton[] {
        return [
            { id: 'undo', icon: 'discard', title: 'Undo (Ctrl+Z)', cluster: 'history', enabled: editor.canUndo, press: () => editor.undo() },
            { id: 'rotate', icon: 'refresh', title: 'Rotate', cluster: 'edit', enabled: editor.picked > 0, press: () => editor.rotate() },
            { id: 'snap', icon: 'magnet', title: 'Snap to the grid', cluster: 'edit', pressed: editor.snaps, press: () => editor.turnSnap() }
        ];
    }
    protected override opensPalette(chosen: boolean | undefined): boolean {
        return chosen ?? editor.canEdit;
    }
}

export const myFeaturesModule = new ContainerModule((bind, unbind, isBound, rebind) => {
    rebind(ToolPalette).to(MyPalette).inSingletonScope();
});
```

- `headerButtons()` names your buttons: a codicon, the words of the tooltip,
  which a screen reader says too, whether it can act now (`enabled`) and is
  pressed (`pressed`), and what it does. They look as the platform's do, and
  the Tab key goes through the row in its order. One that is not `enabled` is
  drawn dim, is said to be disabled, does nothing, and keeps the keyboard.
- `cluster` says where a button stands. The platform's clusters are `run`
  (Run and Stop), `edges` (the eye, the feedback highlight), `view` (Fit, the
  export) and `tools` (find, Select and GLSP's others), in that order, a line
  between two; yours comes after what is there. Any other word is a cluster
  of your own, between `edges` and `view`, in the order you name them.
- Call `headerButtonsChanged()` when what a button can do has changed, or
  which there are. They are asked for again and changed where they stand: the
  header is not made anew, and a button that is still there keeps the focus.
- The header is one row, and the palette as wide as it. Where the pane, or a
  width your stylesheet gives the palette, has not the room, the row goes on
  in a second one: no button is cut off or put in a menu.
- `clientBehavior.paletteButtons` leaves out what your product does without,
  each by its name: `{ select: false, eraser: false, marquee: false,
  validate: false, grid: false, feedback: false, find: false }`, and `run`,
  `stop`, `fit`, `export` and `debug` (the eye is `run.edgeToggle`). What is
  left out is not made, so nothing of it is left to the Tab key. No key of
  the platform's opens find: without its loupe there is no way to it but one
  of yours that calls `this.find().toggle()`.
- `opensPalette(chosen)` says whether the palette opens with the diagram.
  `chosen` is how the reader last left it, `undefined` while they never
  opened or minimized it; without the override the palette is minimized until
  they do. It is asked before the palette is first seen. When you learn only
  from the model whether the diagram can be edited, call `openingChanged()`
  then, and it is asked again.
- `openPalette(open)` opens or minimizes it, `isPaletteOpen()` says which it
  is, and `paletteTurned(open)` hears the reader's own turn of its button.
  The reader's choice, which the next diagram opens with, stays as it was;
  with `{ keep: true }` the call is their choice, for a key of yours that
  they pressed.
  Not on every update of the model: `openPalette(true)` would open again what
  the reader just minimized. When it is the model that says how the palette
  opens, that is `openingChanged()`, which asks with their choice in hand.
- `foldsViewOptions(group, chosen)` says the same of a group of the view
  options, which is otherwise folded as it is declared (`collapsed`). Call
  `drawViewOptions()` when the answer changes.
- `drawOwnContent(body)` draws what you have of your own in the body, between
  the tools and the view options.

With a stylesheet of your own in place of `diagram-client.css`, import
`palette-buttons.css` beside `view-options.css`: it draws your buttons and
the one that opens the palette.

**A view's own facts.** The facts a producer states for the view itself
(`graph.meta.facts`, `[{ label, value, markdown? }]`, on the root as
`wf:facts`) are drawn in the panel with the view's name: after a double
click on the background, and by themselves over a surface that hears clicks
(below). A product whose readers look at them before selecting anything sets
`clientBehavior.viewFactsWhileNothingSelected: true`: for a view with facts
the panel then shows them while nothing is selected, with or without a
surface: from the first model on, in place of the "Select an element" hint,
and again when a click on nothing clears a node's selection or a surface's.
Not over a surface's selection the reader has just made, nor over a field of
the panel that has the focus or holds text typed and not committed: the
panel is left as it is then. What is typed counts as committed after an
Enter the field takes (it prevents the key's default, as each of the panel's
fields whose Enter commits does; Ctrl+Enter in a field of lines) or the
change of a field marked `data-commits-on="change"`; in a field committed
only by its button it counts as not committed until the panel is drawn anew.
The producer's fields carry that mark; a product's own field in the panel
that commits on its change must carry it too, or its text is held as not
committed. A search field holds nothing. A selection that goes because the
model no longer has the element (an edit renamed it) gives way to its node,
or to the view, as it always did. The pin keeps the panel visible, as its
button says, and keeps no content. Escape clears a surface's selection and
shows the view's properties, as it does without the option; no key clears a
node's selection. Without the option, and for a view with no facts, the
panel opens on the hint and keeps what it shows on a deselection.

**Lines of a fact, with buttons.** A fact may list its value's lines too
(`lines`, `[{ text, edits? }]`, on a node's, a transition's or the view's
facts). Each edit is a button beside its line: `icon` a codicon's name,
`title` its tooltip and the name of the step on the undo stack, and `edit`
an object the platform hands back to the producer as it was written. The
panel shows the lines, as plain text, in place of the value, with the
buttons in a column per icon. A platform that does not read `lines` shows
the value, so a producer writes both. A press has the producer make the
edit (`viewEdit`, with `edit` beside the args that name the view), only for
an edit the element's lines offer and once a model (a second press before
the model is read back from what the producer wrote, a double click, is
dropped), undone as one edit of the diagram's document. A producer may answer `needs_confirmation`, its message saying
what else the edit changes and `details.confirm` the words of the button
that agrees. The person is then asked first, in a modal, and once they
agree the edit is sent again with `confirmed`: the `details` sent back, so
the producer can ask again if the edit now reaches further. Any other
refusal is shown in the producer's words.

**A diagram surface.** To draw the diagram's content yourself (a canvas, a
WebGL context) while the platform keeps the viewport, Fit and Center, the
palette, the outline, the property panel and the chat, bind a
`DiagramSurface` (`diagram-surface.ts`). It never sees a Sprotty or GLSP
type; coordinates are the model's, and a model point `(x, y)` is drawn at
CSS pixel `((x - scrollX) * zoom, (y - scrollY) * zoom)` of your element.

```ts
import { ContainerModule } from 'inversify';
import { DiagramSurface, type DiagramSurfaceContext } from '@dialogram/diagram-client';
import { startStockDiagram } from '@dialogram/diagram-client/stock-starter';
import { dataBounds, draw, load, pick, selectionFor } from './my-drawing'; // your own code

let context: DiagramSurfaceContext;
const canvas = document.createElement('canvas');
const surface: DiagramSurface = {
    id: 'my-surface',
    zoomLimits: { min: 0.01, max: 5000 },          // over clientBehavior.zoomLimits, over GLSP's 0.1–20
    mount(c) { context = c; return canvas; },        // put under the SVG, sized to the canvas
    render(viewport) { draw(canvas, viewport); },    // every viewport change, the first included
    bounds: () => dataBounds(),                      // Fit and Center frame it with the graph
    modelChanged({ data }) {
        context.setSelection(undefined);             // first: a value still typed is committed to the old data
        load(data); context.boundsChanged(); context.requestRender();
    },
    click(point) { context.setSelection(pick(point.x, point.y)); },   // a click on no diagram element
    followLink(link) { context.setSelection(selectionFor(link)); },   // a link in the panel's rows
    exportImage: () => new Promise(resolve => canvas.toBlob(blob => resolve(blob ?? undefined), 'image/png'))
};
startStockDiagram({ features: [new ContainerModule(bind => { bind(DiagramSurface).toConstantValue(surface); })] });
```

- The producer sends the surface's data on the graph: `meta.surface` reaches
  `modelChanged` (plain, small JSON, once per change). An empty graph
  (`nodes: []`) with a surface is a diagram like any other; no scaffold node.
  Larger data goes over the product's own channel: `postToHost(message)` and
  `onHostMessage(listener)` (also `context.host`), heard on the host by
  `DiagramProfile.onWebviewMessage` and answered with `postToWebview`. Types
  starting with `dialogram.` or `chat.` are the platform's and are refused.
  Do not reach for the VS Code handle that the host HTML keeps on `window`.
- A selection (`setSelection({ ids, title, kind?, note?, source?, sections?, bounds? })`)
  is drawn by the property panel as a node's is, put in the chat's context,
  framed by Fit and Center by its `bounds`, and cleared by Escape or a node
  selected (`selectionCleared` tells you); without a `click`, by a click on
  no diagram element too, which leaves the panel as it is, or shows the
  view's facts where the product asks for them (below). A row's `link`, or
  a value's parts with links, come back to `followLink`.
- A row of the selection can be edited: give it `edit: { field, choices?,
  suggestions?, description?, mixed? }` and give the surface
  `commitField(ids, field, value)`. The panel shows the control a node's
  field has, commits it on Enter or when the focus leaves it (a list as it is
  chosen from), and puts the value back on Escape. Do the edit, then call
  `setSelection` again with what is selected now: with the same ids the field
  typed in keeps its focus, its caret and its text. Answer a sentence, or a
  promise of one, to refuse the value: it is shown under the field, unless
  something else is selected by then; tell the person yourself in that case.
  A `mixed` field, for things that differ, is empty until something is typed
  in it. Without `commitField` the row is a plain one.
- A typed value goes to the ids it was typed for: when something else is
  selected it is committed first, to those. While the person is in another
  window it stays in the field uncommitted, and after that too until they are
  in the field again and leave it; a model may come meanwhile.
  So either your ids tell the things of one file from another's, or
  `modelChanged` clears the selection before it takes the new data, as above.
- A double-click on no diagram element reaches `click` with `clickCount: 2`
  (after the first click's `1`) and is yours alone: with a `click`, the
  platform does not show the root's properties there, so what you select
  stays in the panel. The panel shows the root's properties by itself
  instead while nothing is selected: from the first model on, in place of
  its "Select an element" hint, and again once a selection is cleared by
  Escape or by you. A node or a selection of yours in the panel is never
  replaced by them because a model came, and a click on nothing that you
  leave unanswered leaves the panel as it is.
- To drag things of your own, take the press: `press(at)` is asked when the
  main button goes down where no diagram element is, and a press it answers
  `true` to does not pan. `drag(at)` then comes for each move, outside the
  canvas too, once the pointer is 4 px from the press, and `release(at,
  cancelled)` exactly once: `cancelled` after Escape, which leaves the
  selection, when the window loses the focus, and when the diagram goes
  away. A press released without a drag is a `click` too, after its
  `release`. `hover(at)` says where the pointer is with no button down, at
  most once a frame, and `undefined` once it left the canvas, for a diagram
  element or an overlay too.
- A drawing the one viewport cannot show (two axes that zoom apart, several
  panes) has a view of its own: `ownView: { wheel(at, deltaX, deltaY),
  pan(dx, dy), fit(free), zoom?(factor), center?(free) }`, all in CSS pixels.
  The platform's viewport then stays at 0, 0 and zoom 1, whatever asks to move
  it: `render` is called for the canvas's size and pixel ratio alone, a point's
  `x` and `y` are the canvas's, and `setViewport` and `reveal` do nothing.
  `fit` is what the palette's Fit, the command, `context.fit` and the first
  view call. The keys are the surface's too, whatever the graph has selected:
  an arrow calls `pan`, 40 px at a time (4 with Shift), + and - call `zoom`,
  and the Center command and Ctrl+0 call `center`, which shows what is
  selected. A Center of the whole drawing (`ofWholeDrawing`) calls `fit`.
  Call `context.requestRender()` once your view moved. The modifier keys are
  on `at`; a trackpad's pinch is a wheel with `ctrlKey`.
- The palette's search box looks in the drawing too: `find(text, limit)`
  answers `{ total, hits: [{ id, text, detail? }] }`, listed after the
  graph's own nodes, and `showFound(id)` is called for the hit picked. The
  surface is not asked for a regular expression, nor while the search is
  confined to a node.
- `context.reveal(bounds)` centres a rectangle in the free area at the zoom
  there is, as Center does: a rectangle that fits the canvas but not the
  free area stays on the canvas, a margin inside its edge, and one wider or
  taller than the canvas covers its whole width or height, as near the free
  area's middle as that allows. `{ fit: true }` fits it as Fit does, into
  the whole canvas when no free area has room for the margin; a zoom the
  limits stop keeps it in the middle, and on the canvas by the same rule.
  `context.freeArea()` is that area, the canvas less the platform's overlays
  and the cards of your own marked `data-canvas-overlay`.
  `context.freeArea({ underPalette: true })` lets the palette lie over it: the
  reader puts the palette away with a click, and a drawing that fills its
  area then keeps its size while the palette opens and closes. Bring what you
  select out from under it: `context.paletteArea()` says what it covers, and
  is `undefined` while it is put away.
  `reveal` and `fit` are animated unless `{ animate: false }`; `setViewport`,
  for your own pan and zoom, is not unless `{ animate: true }`.
- `overview()` says something of the whole you draw: sections as a
  selection's, in the property panel while nothing is selected, after the
  view's own name and facts. Their links come to `followLink`;
  `context.overviewChanged()` has them drawn again. With it, a click on
  nothing brings the panel back to the view.
- The zoom limits are those of the surface used: with several bound, the
  last, a later binding of an `id` taking an earlier one's place.
- In a product on the installed Dialogram extension, the host and the server
  are that extension's, not your bundle's. Require API 0.9
  (`isApiVersionCompatible` of `@dialogram/extension-core/api`): an older
  server leaves `modelChanged`'s `data` undefined, as a producer that sends
  none does.
- The first view is a fit no larger than drawn unless the profile's
  `clientBehavior.initialView` says `'center'` (zoom 1) or `'fit'` (a fit that
  may magnify). It is done once the canvas has a size and `bounds()` answers:
  data that comes later over `context.host` is waited for, as long as
  `boundsChanged()` is called when it is in. A first view done before VS Code sized the
  webview's frame (its canvas an iframe's default 300 × 150) is done once
  more when the frame takes its size. `clientBehavior.fitMaxZoom` caps how far that
  fit, Fit and `reveal` with `fit` zoom in (`1`: a small diagram opens at its
  drawn size, not magnified); `reveal`'s own `maxZoom` wins over it, and the
  zoom limits over both.
- The rest of the diagram works with a surface as without one. What the
  reader shows and hides reaches it as it reaches any module (§6: handle
  `ViewOptionsChangedAction`, then `requestRender()`); the outline, its lazy
  groups too, sits beside it, and Fit and `freeArea()` keep clear of it. A
  selection the outline should show as well goes to the host, which calls
  `DiagramProfileHandle.revealOutlineRow`; a click on a product's row in the
  outline reaches the host's `outline.activate`, which can tell the surface
  with `postToWebview`. Each editor of a file has its own surface; a
  `postToWebview` reaches all of them, `ctx.postToWebview` only the asker.

**Tables.** Lists of what the diagram is about, in a panel along the bottom
of the canvas, one tab a table. Bind a `DiagramTables` (`diagram-tables.ts`),
and a button opens it from the floating stack, under the chat's; `T` does
too.

```ts
import { DiagramTables, type DiagramTable, type DiagramTablesContext } from '@dialogram/diagram-client';

let context: DiagramTablesContext | undefined;
const parts: DiagramTable = {
    id: 'parts',
    title: 'Parts',
    length: names.length,
    idOf: row => names[row],
    sort: { column: 'area', descending: true },
    columns: [
        { id: 'name', title: 'Part', value: row => names[row] },
        { id: 'area', title: 'Area', numeric: true, value: row => areas[row],
          cell: row => ({ text: `${areas[row]} µm²`, share: areas[row] / total }) }   // text with a bar before it
    ]
};
bind(DiagramTables).toConstantValue({
    id: 'my-tables',
    mount(c) { context = c; },
    tables: () => [parts],
    picked: (table, row) => select(row)          // select it in the diagram
});
```

- A table says how many rows it has and what a column holds of row `i`.
  Nothing is copied, and only the rows in view are asked for what they show,
  so a hundred thousand rows will do.
- The order by a column, the filter, the keys and the export to CSV are the
  platform's, and work on `value`; `cell` is only how it is shown (a bar, a
  colour, a codicon, the secondary ink), always as text.
- Call `context.changed()` when the rows, their number or the tables changed:
  `tables()` is asked again, also while the panel is closed, as it says
  whether there is a button. `context.select(table, row)` marks the row of
  what was selected in the diagram, and brings it into sight; it does not come
  back as `picked`.
- With no table there is no button. `opened(table)` says when a table is
  looked at, for rows that are costly to have; `empty` is what it says until
  they are there.
- The panel is an overlay as the palette is: Fit and `freeArea()` keep clear
  of it, and the crumbs stand above it.
- A diagram module of your own binds the panel too:
  `bind(TablesPanel).toSelf().inSingletonScope()` and
  `bind(TYPES.IGModelRootListener).toService(TablesPanel)`, with
  `tables-panel.css`.

**A card of your own over the canvas.** Fit, Center and a surface's
`reveal` keep the drawing clear of the platform's overlays (the palette, the
outline, the chat card) and of any element marked `data-canvas-overlay`
(`CANVAS_OVERLAY_ATTRIBUTE`). Mark the one element that holds your card, and
put it on the page before the first view, empty if its content comes later:
the mark is read when a fit runs. A card that is `hidden`, not visible, or
marked `"false"` is not counted.

**A view your server names.** A model set again (a `SetModelAction`, such as
the answer to a `RequestModelAction` after the source changed) keeps the
viewport when it is the same view, and gets the first view
(`clientBehavior.initialView`) when it is a view never shown. The platform
tells views apart by the root's `sourceUri`, workflow and shown view
(`wf:view`), and the instance path of a nested workflow. A root without a
source or a workflow is named by its server instead, with
`VIEWPORT_KEY_ARG` (`'wf:viewportKey'`, from `@dialogram/shared`): a
non-empty string or a number, one stable key per view, such as the file's
URI. Without either, every model set is a view never shown, so a refresh is
centred or fitted again.

**A diagram of your own.** When you compose the container yourself:

```ts
import 'reflect-metadata';
import type { ContainerConfiguration } from '@eclipse-glsp/client';
import { GLSPStarter } from '@eclipse-glsp/vscode-integration-webview';
import type { Container } from 'inversify';
import { createDiagramContainer, installDiagramWebviewChannel } from '@dialogram/diagram-client';
import { myViewsModule, myFeaturesModule } from './my-modules';

class MyDiagramStarter extends GLSPStarter {
    constructor() {
        super();
        // Publish the ONE canonical channel over GLSP's messenger BEFORE the
        // stock GLSP handlers register — first-class handler composition means
        // your custom action-kind routes and GLSP's late `actionMessage` handler
        // coexist regardless of registration order.
        installDiagramWebviewChannel(this.messenger as never);
    }

    createContainer(...cfg: ContainerConfiguration): Container {
        const id = (globalThis as { diagramIdentifier?: { clientId?: string } }).diagramIdentifier;
        const clientId = typeof id?.clientId === 'string' ? id.clientId : '';
        // Your modules compose AFTER the neutral base, in array order.
        return createDiagramContainer({ clientId, features: [myViewsModule, myFeaturesModule] }, ...cfg);
    }
}

new MyDiagramStarter();
```

**`withStockViews` caveat.** `withStockViews: true` prepends
`workflowViewsModule` ahead of `features`. Do **not** also pass
`workflowViewsModule` inside `features` — the stock model/view set would be
registered twice and GLSP throws on the duplicate `configureModelElement`
binding. Use the flag as a convenience OR list the module explicitly, never both.

### 5. Serving your bundle via `DiagramProfile.clientAssets`

The neutral editor provider builds the webview HTML from your profile's
`clientAssets` (data only: paths, never code, for the bundle boundary):

```ts
import type { DiagramProfile } from '@dialogram/extension-core';

export const clientAssets: DiagramProfile['clientAssets'] = {
    scriptPath: '/abs/path/to/dist/webview/webview-app.js', // your esbuild output
    stylePath: '/abs/path/to/dist/webview/webview-app.css', // the sibling stylesheet
    localResourceRoots: ['/abs/path/to/dist/webview']
};
```

- Paths are absolute fs paths (or `file:` URI strings); the provider converts them
  via `webview.asWebviewUri` and appends a per-file `?v=<mtime>` cache-bust token
  (the webview otherwise serves a stale bundle across rebuilds).
- `localResourceRoots` EXTENDS — never replaces — the stock roots, so both your
  assets and the platform's codicons remain loadable under the CSP.
- Omit `clientAssets` entirely and the provider serves the stock client,
  `dist/webview/diagram-client.js` and `.css`. A path that cannot be read is
  served all the same, with a warning in the log, not replaced by the stock one.

### 6. Following the view options in your modules

What a reader may show and hide is declared by the profile or the model
source (`DiagramProfile.viewOptions`, `GraphDocument.viewOptions`) and drawn
by the platform under the palette's tools. The palette opens minimized until
the reader opens it, and then as the reader last left it, in any diagram of
the product, unless the product's palette says otherwise (§4). A renderer of your own follows it
in the webview, with no round trip, by handling the action the platform
dispatches each time what is checked changes (the first model that has the
groups, a reader's click, a change the host made):

```ts
import { ContainerModule, inject, injectable } from 'inversify';
import { configureActionHandler } from '@eclipse-glsp/client';
import { ViewOptionsChangedAction, ViewOptionsService } from '@dialogram/diagram-client';

export const myFeaturesModule = new ContainerModule((bind, unbind, isBound, rebind) => {
    bind(MyRenderer).toSelf().inSingletonScope();
    configureActionHandler({ bind, isBound }, ViewOptionsChangedAction.KIND, MyRenderer);
});

@injectable()
class MyRenderer {
    @inject(ViewOptionsService) private readonly options!: ViewOptionsService;
    handle(action: ViewOptionsChangedAction.Action): void {
        // `action.changed` is the lines that turned, `action.groups` all of them.
        this.redraw(this.options.isChecked('kinds', 'a') !== false);
    }
    private redraw(showsA: boolean): void { /* your drawing */ }
}
```

The platform binds `ViewOptionsService` and a handler of its own for the
action, so the action is known whether or not you handle it. The state is the
host's, per file, kept beside the layout; do not keep a copy of it in the
webview's storage.

### 7. Pictures in nodes

A node with a picture room (`wf:pictureRoom`, from the server when the profile has `nodePictures`) is drawn by the stock entity
view with its picture in place of the family's mark (`renderNodePicture` of `node-picture-view.ts`, for a view of your own). The
webview asks the host for the picture's bytes (`dialogram.picture.read`, answered by `dialogram.picture.bytes`), makes a copy at
the size it is drawn with `createImageBitmap`, and draws it as a `data:` image: the content security policy already allows
those, and an SVG or PNG export carries them (the export waits for the copies its drawing asked for, five seconds at most). Two
pictures at most are asked for, answered or decoding at once (`NodePictureRule.IN_FLIGHT_AT_MOST`), the others waiting as their
paths, and one is decoded at a time; at most 200 copies are kept, taking at most 64 MiB as `data:` URLs
(`COPIES_AT_MOST`, `COPIES_BYTES_AT_MOST`), the least recently drawn given up first. A host that does not answer within 15 seconds, as one older than the
request, leaves the node saying the picture cannot be read.

Each state is a group `node-picture node-picture-<state>` with `role="img"` and an `aria-label`: `none` (the run has not reached
the node), `loading`, `image`, `animated` (a GIF, at its first frame), `video`, `missing`, `too-large`, `unsupported` and
`unreadable`. Its colours are the stylesheet's, from the theme's variables: a stylesheet of your own restyles
`.node-picture-frame`, `.node-picture-glyph`, `.node-picture-words` and `.node-picture-chip`.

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

- [The bundle boundary](https://github.com/endrix/dialogram/blob/main/README.md#the-bundle-boundary-law),
  [the product that bundles the platform](https://github.com/endrix/dialogram/blob/main/README.md#2-build-time-library-custom-views-and-model-source) and
  [the `DiagramProfile` contract](https://github.com/endrix/dialogram/blob/main/README.md#the-diagramprofile-contract).
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
