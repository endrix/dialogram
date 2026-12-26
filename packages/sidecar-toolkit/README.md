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
| Run the diagram with the product's tool, stop it, and show its report | `CliRunRequest`, `CliRunResult`, `RunWorkflowArgs`, `RUN_EXTRA_ARGS`, `WorkflowStopStages`, `ResumeStepAnswer`, `SidecarStatusSourceInput` |
| Mark which Python files hold a diagram | `PythonSourceMarkerSpec` |
| Use it through the installed Dialogram extension | `SidecarDialogramApi`, `CREATE_NODE_FEATURES` |

Two paths are for code of your own: `@dialogram/sidecar-toolkit/sidecar-source-marker` (`sidecarMarkedSources`, for the light entry of
a product that loads the platform late) and `@dialogram/sidecar-toolkit/python-tool-install-host` (`PythonToolInstaller`).

## What to mind

- The setting `<settingsNamespace>.sidecarCommand` is read before `sidecarCommandDefault`. Declare it in your `package.json`.
- A product with no sidecar sets `readOnly: true`, `graphAcquisition: 'cli-plan'` and `cliGraphArgs`: the tool named in
  `cliCommandDefault` prints the graph, and the diagram takes no edits.

## How a run is stopped

By default, Stop sends SIGTERM to the run's process group and kills the group (SIGKILL) 1.5 s later, on every press. That suits a
tool that ends on SIGTERM. A tool that stops in steps of its own on a signal, as on a terminal's Ctrl-C pressed once to stop when its
work in progress has ended and again to stop at once, is stopped by stages instead. The product says so in its input:

```ts
const input: SidecarProfileInput = {
    // ...
    runStop: { signals: ['SIGINT', 'SIGINT'], offers: ['Stop at once', 'Kill the run'] }
};
```

- Each press of Stop sends the next of `signals` to the run's process group, as a terminal sends Ctrl-C to its foreground group,
  so that the processes the tool started in its group hear it too. No kill timer is started. A press counts once its signal is
  sent; one that finds the process gone sends nothing and is not counted.
- A press within 500 ms of the last press that sent a signal is ignored, and the output says so in a line: a double-click is one
  press, from the diagram's Stop, a notification's button or the command alike. Without it, a double-click would be the second
  stage, and a triple-click would kill the run before it wrote anything.
- The run is then stopping. The diagram's Stop names what the next press does (`offers`: the first after the first press, and so
  on; by default "Stop at once" while a signal is left, then "Kill the run") and wears the colour of a warning, also in a diagram
  opened while the run stops, until the run has ended. The run's progress notification says it as well, and a notification of
  each press has the next press as its button. The run's output says each press and its signal.
- A press after the last signal kills the group. With `killAfterMs`, the group is also killed that many milliseconds after the last
  signal if the run still goes on. There is no such bound by default, since a tool's first stop may wait minutes on purpose.
- How a run that a press signalled is told depends on how it ended and on its record (`run.wf-run.json` of its run folder):
  - it exited with 0, or it ended by a signal the stop sent while its record says no error: it had finished by itself, and it is
    told as a finished run is;
  - it ended otherwise, with an exit code of its own or by a signal the stop did not send: it failed by itself, and it is told as a
    failed run is, with the offer to have it fixed;
  - it ended by a signal the stop sent (or by the exit code 128 and that signal's number, as a shell reports it), with no record or
    a record of an error: it was stopped, and it is told so, with no offer to fix it. Where the product gives `cliResumeArgs` and
    the run left a queue trace that can be resumed (`run.wf-queues.json`, its steps with their journal positions), the
    notification offers to resume it from its last step, as a failed run is resumed, and the chat's `run_workflow` tool says that
    it can be resumed. The profile handle's `onDidEndRun` hears `stopped` with the run's folder.
- The node a stopped run's record names in its error is drawn failed, as any run's, unless the product reads that error:
  `recordedErrorStatus(error)` is given the error as the record wrote it (every field) and answers `'stopped'` where the run's
  stop interrupted that firing, `'failed'` otherwise. A stopped node is drawn in the colour of a warning, dashed. Left out, or
  an answer it does not know, or a throw, is failed.
- A window reload forgets the run's events, and with them each firing's end. `recordedFiringOutcomes(record)` is given the
  run's record as the runtime wrote it (`run.wf-viewer.json`, every field) and answers the firings that did not end well:
  `{ instancePath, status, error? }`, each by its instance path from the run's root as the run's events name it, `status`
  `'failed'` or `'stopped'`. Each is drawn on its node as a firing's end from the events is, so a node says the same before
  a reload and after it; where the two disagree, the events' word is drawn while the window has it. The record of an earlier
  run than the one the window last saw start draws none. Left out, a throw, an answer that is not a list, and each entry not
  of the shape give nothing: the record draws what it drew before.
- The diagram is told how the run's process ended, read as above (after a press) or from the Stop asked and the exit code
  (otherwise), where the run's last event (`run.finished`) says no `status`: an event `run.process.ended` with `status`
  `succeeded`, `failed` or `stopped`. A firing whose own end never came, and that the run's end left done, is then drawn stopped
  when the process failed or was stopped. A run whose last event says its status, or that never said it ended (the diagram is told
  `run.stream.closing` then), is told nothing more. A run followed from a terminal is not the driver's child, and its process's
  end is not known to it: nothing is told of it.
- Closing the window sends the first signal to a run that no press has stopped, and does not wait for it. So do reloading the
  window, quitting VS Code, restarting the extensions (as disabling or updating an extension asks for), and removing the first
  folder of the workspace, which restarts the extensions too: each ends the extension host, which deactivates the extension. The
  signal is the first thing done there, and nothing the host can no longer do (write to the output, show a notification, tell a
  diagram) costs it. Its group is not killed, and the host ends a moment later: the tool goes on alone, stops as on a first press,
  and writes its records with no one reading its output. Its standard output and standard error are then closed pipes, so a tool
  that writes to them must survive that (a write that fails, or `SIGPIPE`) to finish its stop. An extension host that is killed
  outright, or crashes, deactivates nothing, and the run is sent nothing; nor is it when the extension's activation has not
  finished, since the host deactivates only an extension that has finished activating.
- On Windows, Node cannot send a console Ctrl-C to a process group (a SIGINT sent there ends the process outright, as SIGKILL
  does), so there a run is stopped as by default, `runStop` or not. The output says so at the run's first press.
- Stages that cannot be used (no signal, or a name Node does not know) are ignored, the run is stopped as by default, and the
  output says what is wrong at the run's first press, where whoever tries the stop reads it.

Its limits:

- A signal in the first instants of the tool's start, before the tool has set up its own handling of the signal, meets its default
  handling of it: the tool may end at once, with nothing written.
- Processes the tool started in a session of their own are not in the run's process group: no press reaches them, the kill
  included, and they are the tool's to end.

## Arguments for one run

A run of the diagram takes the arguments the driver builds: the runtime's (`run <file> --out-dir <dir> --keep-intermediates`,
`--workflow`, an `--input` per input, the agent-tool, ACP and `--elicit-socket` flags), or the product's own (`cliRunArgs`), which
replace them, and for a resume the product's `cliResumeArgs`. Code of the extension host that must give one run an argument its other runs do not
get, because a person asked for it at that moment (a notification's "Run Again" with a permission for that run only), gives it to the
run command under `RUN_EXTRA_ARGS`:

```ts
import { RUN_EXTRA_ARGS } from '@dialogram/sidecar-toolkit';

await vscode.commands.executeCommand(input.commands.runWorkflow, {
    sourceUri, workflowName,
    [RUN_EXTRA_ARGS]: ['--allow-this-once']
});
```

- They go at the end of the command line, after every argument of the driver's and of the product's, the `--elicit-socket` flag
  included, for a fresh run and for a resume (`resumeFrom`) alike. With `cliRunArgs` they go after the product's arguments, which
  still replace the runtime's flags.
- They are for that run only. The driver reads them once and keeps them nowhere else: the next run, a rerun, the stepper's resume,
  Resume of a stopped run and the chat's resume of a failed run go without them.
- The key is a symbol (`Symbol.for('dialogram.runWorkflow.extraArgs')`, so a bundle with a copy of its own of the toolkit names the
  same key), so that nothing that reaches the run command as JSON can carry them: a diagram webview's command bridge, a viewer's
  command, a command link, the chat's tools. Only code of the extension host can set it; `Symbol.for` is the process's registry, so
  that is any code there, which gains nothing by it that it did not have. A field named `extraArgs` is ignored, with a line in the
  output that says so.
- Anything other than a list of strings is ignored, with a line in the output that says what it was, and the run starts without it.
  A list is taken as it is, an empty string too, since it may be a flag's value.
- The output says them in a line of their own (`For this run only: ...`) and in the line of the command as run.

Its limits:

- The call must stay in the extension host the run command is registered in: a call that crosses a host boundary goes through JSON,
  the key is dropped without a line, and the run starts without the arguments.
- The arguments are shown in the output channel and are visible in the process list, so they are no place for a secret.
- Last on the line is where the tool's own parser takes them: a flag given again there overrides the earlier one, and after a trailing
  list of values or a `--` of the product's arguments they are read as values. Only the product knows how its tool reads them.

## The step a resume starts at

Every resume of a run starts at a step of its queue trace (`run.wf-queues.json`): its last step for Resume of a stopped run and
for the chat's resume of a failed run, the step shown for the stepper's resume, and the step before a node's last firing for "Rerun
from Here". The platform reads that step from the trace alone. A product may know that a resume of a given run can only start at an
earlier step, because the run's own files hold its later steps only in part. It says so in its input:

```ts
const input: SidecarProfileInput = {
    // ...
    cliResumeArgs: (runDir, step) => ['resume', runDir, '--step', String(step)],
    cliResumeStep: (runDir, step) => {
        const whole = wholeStepsOf(runDir);
        return whole < step ? { step: whole, line: `Resumed at step ${whole}, not ${step}: ...` } : undefined;
    }
};
```

- `cliResumeStep(runDir, step)` is given the run's folder and the step the platform picked, and answers
  `{ step, line? }` (`ResumeStepAnswer`): the step the resume starts at, and one line for the person, if any.
- The step answered is the step of the resume: `cliResumeArgs` is given it, and the output's line `Resuming <run> at step N` names
  it. The product's line is written once, right below that line. Every resume asks, through each of its doors: Resume of a stopped
  run, the chat's resume of a failed run, the stepper's resume and "Rerun from Here".
- An answer is taken only when its `step` is a whole number from 0 to the step picked: a product lowers the step, never raises it.
  Nothing, a throw (in the call, or in any read of the answer: a getter, a proxy), an answer without such a `step` (a number alone,
  a list), a promise or any other object with a `then` (refused, and a rejection of it handled), or a `line` that is not text: the
  step picked, and nothing more is said. The seam never fails a resume. Each field of the answer is read once. A step of -0 is 0.
- The line is written as one line: each line break and other control character (U+0000 to U+001F, U+007F to U+009F, U+2028,
  U+2029) is a space, runs of spaces are kept, and a line longer than 500 characters (counted by code point,
  so a character is never cut in two) is cut there and ends in `…`. A line that is then spaces alone is no line.
- It is called once at each resume, on the extension host, before the run starts: keep it quick. It is not asked whether a run can
  be resumed at all (a stopped run's offer to resume it), only where.

Its limits:

- The stepper's resume button says, before it is pressed, the step it asks for (`Resume the run from step N`); the product's answer
  comes only when the resume starts, so where the product lowers it, the output's line says the step the resume really starts at.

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
