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
| Run the diagram with the product's tool, stop it, and show its report | `CliRunRequest`, `CliRunResult`, `RunWorkflowArgs`, `RUN_EXTRA_ARGS`, `WorkflowStopStages`, `ResumeAnswer`, `ResumeQuestion`, `SidecarStatusSourceInput` |
| Mark which Python files hold a diagram | `PythonSourceMarkerSpec` |
| Use it through the installed Dialogram extension | `SidecarDialogramApi`, `CREATE_NODE_FEATURES` |

Two paths are for code of your own: `@dialogram/sidecar-toolkit/sidecar-source-marker` (`sidecarMarkedSources`, for the light entry of
a product that loads the platform late) and `@dialogram/sidecar-toolkit/python-tool-install-host` (`PythonToolInstaller`).

## What to mind

- The setting `<settingsNamespace>.sidecarCommand` is read before `sidecarCommandDefault`. Declare it in your `package.json`.
- `readOnlyParameters(meta)` gives, from a node's metadata as the sidecar or the CLI gave it, the parameters the property
  panel is to show and not let a person edit, each with a `reason` (where to change it instead). They are listed in the
  node's Instance Parameters, without a field. Called for every node: give nothing for a node that has none. It is
  synchronous and given a copy of the metadata. A value that is not a string is shown as JSON. A function that throws
  leaves that node without them (said in one line for the graph), and a Promise it returns gives nothing (said once).
- `graphProblem(problem)` gives the sentence a person reads where the graph the sidecar or the CLI gave cannot be drawn
  (`problem.kind`: `same-id`, `unreadable`, `no-graph`, `failed`) or a connection of it is left out (`loose-connection`).
  It shows on the card of the empty canvas, in the bar over the last graph drawn, or on the chip. What is wrong first,
  what to do last; `problem.detail`, with the ids, is shown on hover and in the Problems panel by the platform. It is
  synchronous. Nothing, or a throw: the platform's words.
- A product with no sidecar sets `readOnly: true`, `graphAcquisition: 'cli-plan'` and `cliGraphArgs`: the tool named in
  `cliCommandDefault` prints the graph, and the diagram takes no edits.
- `nodePictures` (shared `NodePictureSpec`) is passed to the platform as `storageOptions.nodePictures`: the families whose nodes
  show a picture, from a file their definition names or from the file a run hands them. See
  [`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core).
- `nodePictureBase` (shared `NodePictureBase`) is the folder a relative picture path is read from. With `nodePictures` and no
  `nodePictureBase`, the profile gives `runPictureBase`: the run root of the file shown (`resolveRunRoot`, where the CLI starts)
  for a path the graph names, and for a run's token the folder the run ran in, as its record says it (`run.wf-run.json`,
  `cwd`, an absolute path), or the run root when the record says none. A record that is not a regular file or holds more than
  `RUN_RECORD_BYTES_AT_MOST` (1 MiB) says none; its answer is kept while its modification time and size stay the same.

## How a run is stopped

By default, Stop sends SIGTERM to the run's process group and kills the group (SIGKILL) 1.5 s later, on every press. That suits a
tool that ends on SIGTERM. The run's progress notification says that it is stopping, and the run is recorded as stopped (below),
so that the run history says Stopped for it. A press that finds the process gone says so in a notification that closes by itself.
The window's close leaves such a run as it is. A tool that stops in steps of its own on a signal, as on a terminal's Ctrl-C pressed
once to stop when its work in progress has ended and again to stop at once, is stopped by stages instead. The product says so in its input:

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
  press, from the diagram's Stop or the command alike. Without it, a double-click would be the second
  stage, and a triple-click would kill the run before it wrote anything.
- The run is then stopping. The diagram's Stop names what the next press does (`offers`: the first after the first press, and so
  on; by default "Stop at once" while a signal is left, then "Kill the run") and wears the colour of a warning, also in a diagram
  opened while the run stops, until the run has ended. The run's progress notification says it as well, and ends with the run.
  A press opens no notification of its own, since VS Code closes none an extension has shown: one would stay after the run has
  ended. A press that finds the run ended says so in a notification that closes by itself after a few seconds (a progress
  notification), and so do a Stop with no run, a start while a run is active, and a start while a run waits for its inputs: an
  answer to what the person just did is seen, also by one who hides the status bar, and nothing stale is left in the notification
  centre. The run's output says each press and its signal.
- The next press is wherever the first is: the diagram's Stop, and the product's stop command (`commands.stopWorkflow` of the
  profile) in the command palette, which is there when the diagram is closed. The run's progress notification names the command
  by its title in the palette (`stopping (Stop again, or "Workflow: Stop": Stop at once)`). For that, the product contributes
  the command in its manifest (`contributes.commands`, with a `title`, and a `category` where it has one), does not hide it from
  the palette (`menus.commandPalette` with `when: "false"`), and may give it a key (`contributes.keybindings`). A command the
  palette does not show is not named, and with the diagram closed the next press is then out of reach. The progress
  notification's own Cancel button is not used for it: its label is VS Code's "Cancel" whatever the next press does, and a press
  of it closes the run's progress notification for the rest of the run.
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
- A press that sends a signal records the run in its output folder (`dialogram-run-stops.jsonl`, `RUN_STOPS_FILE` of
  `@dialogram/shared`), so that the run history says Stopped for it and not Failed, as the tool's record of an error would have
  it. The window's close records the run as a press does, and so does a stop with no stages. A run a press signalled that then
  finished or failed by itself gets a second record that says so. A press and a run's end write by the file system's
  asynchronous calls; the window's close by its synchronous ones, since it has no later moment. A record goes on a line of its
  own, after a line end where the last one was cut short. The record names the run by its file and the time the driver started
  it, by its workflow (the one the driver ran, or the one the run's live file names), and by its id. The tool reads none of it.
- The driver names its run: before the run starts it makes the run's id (`run-id.ts`) and gives it to the run's command line,
  the runtime's as `--run-id <id>`, a product's as `run.runId` of what `cliRunArgs` receives. Where the person's arguments for
  this run (`RUN_EXTRA_ARGS`) give an id of their own, by the same flag (`--run-id <id>` or `--run-id=<id>` for the runtime; for a
  product, the flag its `cliRunArgs` put before the driver's id or before its `=`), that id is the run's, and the driver's is left
  off the line: one id on it. The whole command line, as it is spawned, says whether the run has an id given (an argument that is
  the id, or ends with `=` and the id). The tool is to write that id as the `runId` of its live files (`run.wf-viewer.live.json`
  and the others below) and of the run's entry in its run log (`run-log.jsonl`), and to name nothing else by it. The run is then
  the one whose live file or entry names that id, never another run's of the same file: the records name the id once a file of
  the run has carried it, the live files taken away are those that name it, and the run's folder after its end is that of its
  entry in the run log. A record written before any file carried the id names none, and is followed by one that names it. Where
  the tool wrote another id in place of the one given (it ignores the flag, or changes the id), the run's end settles it: with no
  file that names the id given, and a live file of a run of the same file that started at or after the driver's start of this one
  seen while it ran, that file's id is the run's. Where neither is found the run keeps no id: it is never listed by its records
  under an id that no file of a run carried. The id is the time the run started, in UTC,
  then 16 hex digits, 64 random bits (`2026-12-25T17-46-43-460Z_9f2c4e1a0b7d3c58`): an id a tool makes for itself in that form
  has 8, so no id a tool makes is ever the driver's, and two windows that start a run of one file in the same millisecond draw
  two of 2^64 values. It holds only letters, digits, `-` and `_`, so a tool that names a folder by it keeps it as it is. A
  resumed run is a new run of the tool, and gets a new id; the tool says which run it resumed (the runtime's `resumedFrom`).
- A product whose command line does not name the id leaves the driver to learn it once: from the live file
  (`run.wf-viewer.live.json`) of a run of the same file (the same file by its real path: through a symlinked folder, and without
  case on Windows and macOS) that says it started at or after the driver started this run. A file left by an earlier
  run, which started before, is not taken, and an id once learned is kept whatever run of the file writes there next. A run of
  the same file that a terminal or another window starts after the driver's, and that writes its live file first, is taken for
  the driver's run: such a product names the id to be rid of that. The driver looks for it as the run starts and every 250 ms
  after until it has it, and again at each press and at the run's end; a record written before the id was known is followed by
  one that names it. For a run whose id it gave, the driver reads the live file that names that id only for the workflow, where
  neither the caller nor the plan named one. A record with no id (a run stopped before it said one) is matched to the tool's
  entry by the entry's start, between the driver's start of the run and the stop; a record with an id, by the id alone.
- A stop that comes before the run has made its output folder makes the folder for the record, where the run's command line
  names that folder (the runtime's `--out-dir`, or an argument of the product's `cliRunArgs` that is the folder or ends with `=`
  and the folder): the run is to make it, and keeps all its runs there. A run whose command line does not name the folder writes
  no history there; it gets no record and no folder.
- A stopped run of which the tool wrote no entry in its run log (a run killed, or ended by a signal the tool does not catch) is
  listed by its record, as Stopped, among the other runs by when it was stopped, where the records name its id and its workflow,
  and in that workflow's history only. One whose last record says it was not stopped after all (a press, then the run killed by
  something other than the driver) is listed the same way as Failed. One whose workflow no record names is not listed, since its file may hold several; its
  run folder is there all the same.
- A run left no record where its last entry in its run log says so (`recordWritten: false`: a runtime that gave up writing
  its record, the entry holding what the record would have said) and its folder holds no record (`run.wf-run.json`). The
  history, the diagram and the run's end read it by that one rule. Such a run:
  - is listed as any run, with `left no record` after its time (`Stopped · <run> · <time> · left no record`);
  - at a stopped run's end, has the output line `The stopped run left no record in <run>, only its line in the run log`, in
    place of `The stopped run wrote its records in <run>`, followed by where it can be resumed as for any run: the product is
    asked how it is resumed with the step its trace gives, or, with no trace, `{ noStep: 'no-trace' }`, so that Resume is
    offered where the product says so;
  - at a failed run's end, has the output line `The failed run left no record in <run>, only its line in the run log.` added,
    and its failure (the headline, the notice, the fix's task) is read from the error of its entry in the run log;
  - is told to the chat tool as `It left no record, only its line in the run log; its folder is <run>` where any other run is
    told `Its records are in <run>`;
  - is shown, with no run chosen and where it is the latest entry of the workflow in its folder's log, by its overlay, or,
    where its folder holds none, with no overlay: never the run before it in its place. An older such run is passed over as a
    run without an overlay always was.
- With no run chosen, an overlay is shown for an entry of the run log only where it is that entry's run's (its `runId`): a
  folder that holds another run's overlay is read as one with none.
- An entry without `recordWritten`, or with it `true`, reads as before.
- The records file is read once for each read of the history. It grows by one or two lines (about 250 bytes each) for each
  stopped run, and once past 512 KiB it is made small again at the next write of a press or a run's end: one record a run, for
  the 1000 runs stopped last, about 250 KiB. A stopped run older than those is told by the tool's own record again (Failed, or
  absent if the tool wrote none).
- Once a run's process has ended, the driver takes away the live files it left (`run.wf-viewer.live.json`,
  `run.wf-agent-context.live.json`, `run.wf-stream.live.json`, `run.wf-context.live.json`), which a run killed outright, or one
  that died, never takes away: they would go on saying that it runs, as Live in the run history and as a glow on the diagram.
  Only a file that names the run's id is taken. A file that names another run, or none, is left, and so is every file of a run
  whose id the driver never learned. The records and the live files are those of the folder the run writes to: with a product's
  base (`runOutputBase`), the base's folder. The history reads each run by the records of the folder it is listed from, the
  folder the base moved runs away from included, and lists a run of either folder known by its record alone.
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
- The diagram is told, at the end of each process the driver starts (a run, a resume from a notice, the stepper or "Rerun from
  Here") whose stream never said the run's start (`run.started`), that the process made a run: an event `run.made`, before
  anything of the end is drawn, where the run log has an entry of it or the run root a new folder (and, where the platform can
  know neither, for every process that started). A run the person starts takes the view once there is a run: the run an editor
  of the file chose in the run history is released at `run.made` as at `run.started`, and the diagram draws the run. A process
  that made no run (a resume the runtime refused, one killed before it made its folder, a program that could not be run) is
  told nothing of the kind, and every editor keeps the run it showed. The process's start (the child's `spawn`, else its first
  output, else its close) is what the chat's resume waits for. A process that could not be started (its program missing) is
  told with the system's reason: `The run of <workflow> could not be started: its program could not be run (<reason>).`, or
  `The run in <run> could not be resumed: its program could not be run (<reason>).` for a resume. A run that only appears in
  the run log (started elsewhere and not followed) takes no choice away.
- A failed run whose record says no error is headlined by what ended its process: `Run failed: ended by the signal <signal>`
  where a signal ended it, else `Run failed: exit code <code>`, in the notice, the platform's end of the run (`runEnded`) and
  the chat's reply; the fix's task says the same.
- Closing the window sends the first signal to a run that no press has stopped, and does not wait for it. So do reloading the
  window, quitting VS Code, restarting the extensions (as disabling or updating an extension asks for), and removing the first
  folder of the workspace, which restarts the extensions too: each ends the extension host, which deactivates the extension. The
  signal is the first thing done there, and nothing the host can no longer do (write to the output, show a notification, tell a
  diagram) costs it. Its group is not killed, and the host ends a moment later: the tool goes on alone, stops as on a first press,
  and writes its records with no one reading its output. Its standard output and standard error are then closed pipes, so a tool
  that writes to them must survive that (a write that fails, or `SIGPIPE`) to finish its stop. An extension host that is killed
  outright, or crashes, deactivates nothing, and the run is sent nothing; nor is it when the extension's activation has not
  finished, since the host deactivates only an extension that has finished activating. A run the close signalled that then
  failed by itself is listed Stopped all the same: no one hears how it ended, and the tool's own text of its error is not the
  platform's to read. It is the one case the platform cannot tell (one that finished is Done, since its entry has no error).
- On Windows, Node cannot send a console Ctrl-C to a process group (a SIGINT sent there ends the process outright, as SIGKILL
  does), so there a run is stopped as by default, `runStop` or not. The output says so at the run's first press.
- Stages that cannot be used (no signal, or a name Node does not know) are ignored, the run is stopped as by default, and the
  output says what is wrong at the run's first press, where whoever tries the stop reads it.

Its limits:

- A signal in the first instants of the tool's start, before the tool has set up its own handling of the signal, meets its default
  handling of it: the tool may end at once, with nothing written.
- Processes the tool started in a session of their own are not in the run's process group: no press reaches them, the kill
  included, and they are the tool's to end.

## The folder of a run

A run writes its records in the folder the run-output setting names (`runOutputDirSettingKey`, `runOutputDir` by default, its
value `wf-out` by default). An absolute value is that folder. A relative one is read from the folder the product's
`runOutputBase(file)` gives for the file, an absolute path found synchronously, and from the file's own folder when the product
gives none (or gives a path that is not absolute, or fails). One rule for every place that names a run's folder: the run's
`--out-dir`, the live records the driver watches, a run started in a terminal that it follows, the folder a failed run is resumed
from, and on the server the viewer overlay, the agent context and the run history (diagram-server `runOutputFolder`). A product
whose files sit in a folder of their project gives the project's root, so that its runs go to the project's folder. The runs
written in the file's own folder before the product gave a base are still read (listed among the new ones by their own times, shown
and resumed from where they are); new runs go to the base's folder only. A run started in a terminal from the file's own folder,
by a tool whose default folder is that of where it starts, writes there still: the driver follows it, and the diagram shows it,
as a run of the base's folder, the live record written last of the two winning, of the runs not known to be over: a run whose
stream is refused (a run killed, its files left behind) is followed in neither folder, and its file, however recent, never hides
a run going on in the other. The two folders' files are ordered by their modification times as their file systems stamp them: two
file systems whose clocks or stamps differ order them by those. A run id found in both folders is the run of the
base's folder: the other run of that id is neither listed nor shown, since a run is chosen by its id alone. The base is called on every poll of an open diagram and for each file of
every model load, so it must be cheap and pure: a product that searches the disk keeps its answers and drops them when what it
searched for changes. A base that throws or answers a relative path is warned of once. A live record of another file in the
same folder (its `sourcePath`) does not reload the diagram. For example:

```ts
createSidecarDiagramProfile({
    // ...
    runOutputBase: (file) => projectRootOf(file)
});
```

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

## How a run is resumed

Wherever the platform offers a resume or says a word about one, it asks the product how that run is resumed, and says only what
the answer says. Without the field it reads the step from the run's queue trace (`run.wf-queues.json`) alone, as before.

```ts
const input: SidecarProfileInput = {
    // ...
    cliResumeArgs: (runDir, step, resume) => resume === 'by-tool'
        ? ['resume', runDir]
        : ['resume', runDir, '--step', String(step)],
    cliResumeHow: (runDir, question) => {
        if (!canBeResumed(runDir)) {
            return { resume: 'none', line: 'This run cannot be resumed: start it again.' };
        }
        if (hasCheckpoint(runDir)) {
            return { resume: 'by-tool', line: 'Resumed from the checkpoint it left, where it stopped.' };
        }
        return 'step' in question ? { resume: 'at-step', step: Math.min(question.step, wholeStepsOf(runDir)) } : undefined;
    }
};
```

- `cliResumeHow(runDir, question)` is given the run's folder and what the platform read of its trace (`ResumeQuestion`):
  `{ step }`, the step it would resume at (the trace's last step for a resume where the run ended, the stepper's step, the step
  before a node's last firing for "Rerun from Here"), or, for a resume where the run ended whose trace gives no step, `{ noStep }`
  and why (`NoStepReason`): `no-trace`, there is no trace; `no-step`, the trace has no step; `unreadable`, the trace cannot be
  read (not JSON, cut short, empty, a folder in its place, JSON that is not an object with a list of steps, or a step that is
  not an object), which may hold steps all the same. The product is given a question of its own: what it does to it changes
  nothing.
- It answers one of four (`ResumeAnswer`), each with one line, if any. The line is shown to the person and to a model alike: it
  is written below the platform's own line in the output, and a model reads it in the chat tool's replies, the chat's question,
  a refused resume's error and the fix's task, there as `What the runtime says of the resume: <line>`. Write it for both.
  - `{ resume: 'at-step', step }`: at `step`, a whole number from 0 to the step asked about (a product lowers the step, never
    raises it). The platform's words name it: `from where it stopped` (or failed) at the trace's last step, `at step N` at an
    earlier one, and the output's `Resuming <run> at step N`. Only for a question with a step.
  - `{ resume: 'from-start' }`: from its start. The words say `from its start`, and promise no replay.
  - `{ resume: 'by-tool' }`: as the product's tool resumes it, with no step the platform names. The platform says only that the
    run can be resumed (`It can be resumed.`, `Resuming <run>`), makes no claim of its own about where it restarts or what is
    replayed, and the product's line says how.
  - `{ resume: 'none' }`: not at all. No Resume is offered anywhere, no line promises one, and a resume asked for by a step or a
    node (the stepper's, "Rerun from Here") is refused with the product's line as the reason.
- `cliResumeArgs(runDir, step, resume)` is then given the way answered and its step: the step answered for `at-step`, 0 for
  `from-start`, and for `by-tool` the step the platform read (the step asked about, or 0 where it read none). For `by-tool` that
  step is no resume point, and 0 there does not mean from the start: read `resume` first. A product without `cliResumeHow` is
  given `(runDir, step)` alone, as before, and every resume it is asked for is one at `step`. A product that adds `cliResumeHow`
  writes its `cliResumeArgs` with the third parameter: one that reads only `runDir` and `step` turns each `by-tool` answer into a
  resume at that step, which for a run whose trace gives no step is `step` 0, a resume from its start the product did not answer.
  A throw there starts nothing, and the person is told why.
- Where it is asked, and what each answer says there:

  | Place | `at-step` | `from-start` | `by-tool` | `none` |
  | --- | --- | --- | --- | --- |
  | A stopped run's output line | `...; it can be resumed from where it stopped.` or `at step N.` | `...; it can be resumed from its start.` | `...; it can be resumed.` | `The stopped run wrote its records in <run>.` |
  | Its notice | `The run of <workflow> was stopped. It can be resumed from where it stopped.` or `at step N.`, with Resume | `... from its start.`, with Resume | `... It can be resumed.`, with Resume | `The run of <workflow> was stopped.`, Show Output only |
  | The chat tool's reply (stopped) | `...; the user can resume it from where it stopped.` or `at step N.` | `... from its start.` | `...; the user can resume it.` | `The run of <workflow> was stopped.` |
  | The chat tool's reply (failed) | `...; after a fix, resume_failed_run resumes it from where it failed.` or `at step N.` | `... from its start.` | `...; after a fix, resume_failed_run resumes it.` | `The user is offered to have it looked at.` |
  | The fix's task | `from where it failed, with what ran before replayed rather than run again.` or `at step N of its queue trace, with what ran up to that step replayed rather than run again.` | `from its start.` (`..., since it failed with no step it can be resumed at.` for a run with no step) | `as its runtime resumes it.` | no resume offered |
  | The chat's question | `Resume the run of <workflow> from where it failed (<node>)? What ran before is replayed, not run again.` or `Resume the run of <workflow> at step N? It failed in <node>; what ran up to that step is replayed, not run again.` | `Resume the run of <workflow> from its start? It failed in <node>; it runs again from its start.` (`... with no step it can be resumed at.` for a run with no step) | `Resume the run of <workflow>? It failed in <node>. What the runtime says of the resume: <line>` | not asked: `The failed run cannot be resumed. What the runtime says of the resume: <line> Ask the user ...` |
  | The chat's reply (the answer at the press) | `The run is resuming from where it failed.` or `at step N.` | `... from its start.` | `The run is resuming.` | `The run was not resumed: ...` |
  | The press (output) | `Resuming <run> at step N` | `Resuming <run> from its start` | `Resuming <run>` | refused: `The run in <run> cannot be resumed. What the runtime says of the resume: <line>` |
  | The stepper's resume or "Rerun from Here" at step N, done otherwise (output, below the product's line) | `Step N was asked for; the runtime resumes the run at step M.` | `Step N was asked for; the runtime resumes the run from its start.` | `Step N was asked for; the runtime resumes the run its own way, with no step named.` | refused, as at the press |

  The product's line is written once below the platform's line in the output, both at a stopped run's end and at the press. The
  chat tool's replies (stopped and failed, after the table's text), the chat's question for `by-tool`, the chat's reply when the
  run cannot be resumed, a refused press and the fix's task carry it as `What the runtime says of the resume: <line>`.
- The answer at the press is the one done, and the chat's reply says it. Where it is not the one offered (another way, or
  another step), the output says so below the `Resuming` line and the product's, naming where it was offered: `When the run
  ended, Resume was offered <words>; its runtime now resumes it as said above.` for Resume of a stopped run (`<words>`: `from
  where it ended`, `at step N`, `from its start`, or `with no step named`), and `The chat's question offered the resume <words>;
  its runtime now resumes it as said above.` for the chat's resume of a failed run (`from where it failed` for the first). The
  line is written only where at least one of the two is a product's answer: a product without the field, whose trace gained
  steps between the run's end and the press, is resumed at the trace's step as before, with no such line. An answer of none at
  the press of a resume that was offered: nothing runs, and the person is told `The run in <run> can no longer be resumed. What
  the runtime says of the resume: <line>`; the chat is told `The run was not resumed: ...`.
- A press claims the run before its first wait: a second press in the same moment (the notice's Resume and the run command, a
  double press) starts nothing, and is told `A workflow run is starting: wait for it, and stop it first if needed.`
- Nothing, a throw (in the call or in any read of the answer: a getter, a proxy), a promise or other object with a `then`
  (refused, and a rejection of it handled), a way that is not one of the four, an `at-step` without a whole step from 0 to the
  step asked about (or for a question with no step), or a `line` that is not text: the platform's own rule, as without the field,
  at that place (at the step the trace gives; a run whose trace gives none is not resumed), and nothing fails. Each field of the
  answer is read once. A step of -0 is 0.
- The line is written as one line. A terminal's escape sequence goes whole: a CSI (`ESC [` or U+009B, its parameter bytes
  0x30 to 0x3F, its intermediate bytes 0x20 to 0x2F and its final byte 0x40 to 0x7E) and an OSC (`ESC ]` or U+009D, then
  anything but a control up to its end, BEL, `ESC \` or U+009C). Of a sequence that is not whole (a CSI with no final byte, an
  OSC with no end) only its introducer goes, as a space, and the rest is kept as text. Then each line break and other control
  character is a space: U+0000 to U+001F, U+007F to U+009F, U+2028, U+2029, and the bidirectional controls (U+061C, U+200E,
  U+200F, U+202A to U+202E, U+2066 to U+2069), so that the line cannot reorder the text after it. Runs of spaces are kept,
  and a line longer than 500 characters (counted by code point, so a character is never cut in two) is cut there and ends in
  `…`. A line that is then spaces alone is no line.
- It is called at each of those places on the extension host: keep it quick.

Its limits:

- The stepper's resume button says, before it is pressed, the step it asks for (`Resume the run from step N`), and "Rerun from
  Here" is on a node's menu: neither asks the product before it is pressed. The output's `Resuming` line says the resume done, and
  an answer of none refuses it with the product's line.

A press that starts nothing is told. A product's call on the way from a press to the run's process that throws (`cliRunArgs`,
`cliResumeArgs`), or a process that cannot be spawned, starts no run: the person is told `The run in <run> could not be resumed:
<why>` (or `The run of <workflow> could not be started: <why>`), `<why>` the error's first line made one line as a product's line
is, the run command answers that error, the chat is told it, and nothing rejects. The planner (`planRun`), the output base
(`runOutputBase`) and `cliResumeHow` were already read so that a throw is none of these.

A resume the runtime refuses is told as one. Its process started, ended by itself (no signal) with an exit code other than
0, and made no run: no entry of the run log and no new folder in the run root since its start (a runtime writes its line at
the run's end, so the log alone does not say it). A resume killed outright, or one that failed after it made its folder, is a
failed run as any other, resumed from the folder it made; where the platform can know neither (no run log and no run root), a
failed resume is told as any failed run. A refused resume: the person is told `The run in <run> could not be resumed: <line>`, `<line>` the runtime's last line of its error output made one
line and cut as a product's line is (or `its process ended with exit code N and said nothing.`), with Show Output and nothing
else: no fix of a run that did not run, and no word of a resume. The run command answers that text as its error, and the
platform's end of the run (`runEnded`) is `failed` with it as the headline and `resumeRefused: true`. The chat's wait on the
run is told `The run of <workflow> was not resumed: <text> The runtime made no run; its output is in the chat's Run tab. Ask
the user to run the workflow again from its start.` (`<text>` with a full stop where it has no end of its own), and the chat's
resume tool (`resume_failed_run`) answers `<text>` with the same two sentences and resumes nothing. A first run that fails before it starts is told as before.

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
