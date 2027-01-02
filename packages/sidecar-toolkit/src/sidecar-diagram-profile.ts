/**
 * Assemble a sidecar-backed diagram profile from one flat literal of product
 * values.
 *
 * This is the seam between the product shells and the neutral platform: the
 * shell owns every product string/behavior and passes it here as
 * {@link SidecarProfileInput}; this helper wires the toolkit's model source,
 * server/operation modules, edit backend, openability check, run driver,
 * status source, navigation provider and new-source-file commands into the shape the platform's
 * `DiagramProfile` expects. The return type is left to inference so the toolkit
 * needs no `@dialogram/extension-core` dependency; the shell annotates the
 * result as `DiagramProfile` at the assignment site.
 */
import type { DiagramClientAssets, DiagramCommandIds, EntityPaletteItemSpec, NodeFamilySpec, NodeListSpec, NodePictureBase, NodePictureSpec, ProductClientBehavior, ReadOnlyParameter, RecordedFiringOutcome } from '@dialogram/shared';
import * as vscode from 'vscode';
import { DEFAULT_EXPORT_OP, invokeSidecarOp } from './sidecar-graph-export.js';
import { createSourceReferenceContext } from './chat-source-reference.js';
import { createRegistryChatTools, type RegistryChatTool } from './registry-tools.js';
import { RESUME_TOOL, RUN_TOOL } from './run-failure.js';
import { runPictureBase } from './picture-base.js';
import { getCliInvocation,
    getCliVariables,
    getGraphLoadTimeoutMs,
    getSidecarCommand,
    type SidecarRuntimeConfig,
    type CreateNodeStrings,
    type CreateNodeVariant,
    type CreateNodeBehavior,
    type CliFolderListVariable
} from './server/sidecar-runtime-config.js';
import { createSidecarModelSource } from './server/cli-graph-model-source.js';
import { createSidecarServerModule } from './server/sidecar-server-module.js';
import { createSidecarOperationModules } from './server/operation-modules.js';
// The type of `edits.operationModules`, imported for the declarations of the package to name it.
import type { DiagramOperationModule } from '@dialogram/diagram-server/server/operation-modules';
import { exportGraphFromCli } from './cli-graph-export.js';
import {
    createDiagramOpenabilityCheck,
    createPredicateOpenabilityCheck,
    type DiagramOpenabilityPredicate
} from './diagram-openability.js';
import { createSidecarEditBackend } from './chat-edit-backend.js';
import { createPythonNavigationProvider } from './python-navigation.js';
import type { PythonSourceMarkerSpec } from './python-source-marker.js';
import { openabilityPredicateOf, sourceExtensionsOf } from './sidecar-source-marker.js';
import { registerSidecarCommands } from './sidecar-commands.js';
import { runCli, type CliRunResult } from './cli-invocation.js';
import type { WorkflowStopStages } from './process-control.js';
import { resolveRunRoot } from './run-root.js';
import { registerPythonAnalysisPaths } from './python-analysis-paths-host.js';
import { registerNewSourceFileCommand } from './new-source-file-command.js';
import { createCliStatusSource, type SidecarStatusSourceInput } from './cli-status-source.js';
import type { ResumeAnswer, ResumeQuestion, ResumeWay } from './resume-at-step.js';
import {
    CliRunDriver,
    plannedRunOf,
    resumeFailedRunCommandId,
    runFromChatCommandId,
    type CliRunDriverConfig,
    type CliRunDriverHost,
    type CliRunRequest,
    type AgentToolEntitySettings,
    type BeforeRunQuestion,
    type BeforeRunAnswer,
    type FailedRun,
    type RunFailureSaid
} from './cli-run-driver.js';

/**
 * FROZEN workspaceState key for the per-entity agent-tool overrides. Shared by
 * every sidecar-backed product (not per-runtime). Migration is a later concern;
 * the value stays byte-identical here.
 */
const AGENT_TOOL_OVERRIDES_STATE_KEY = 'workflow.agentToolEntityOverrides';

/** The webview behaviour flags a product sets; the platform's `DiagramClientBehavior` minus what it derives itself. */
export type SidecarClientBehavior = ProductClientBehavior;

/** `word` with its first letter in upper case: "actor" -> "Actor". */
function capitalized(word: string): string {
    return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The panel's words for a node's kind, from the product's create-node prompts; none when it names no kind. */
function kindLabelsOf(strings: Partial<CreateNodeStrings> | undefined): { instance: string; network: string } | undefined {
    const typeLabel = strings?.typeLabel;
    return typeof typeLabel === 'function'
        ? { instance: capitalized(typeLabel('task')), network: capitalized(typeLabel('workflow')) }
        : undefined;
}

/**
 * The command ids a sidecar diagram profile carries. A product may name any of
 * them; the ones it leaves out are derived (see {@link resolveSidecarProfileInput}):
 * `<glspClientName>.glsp.<field>` for the diagram commands, and
 * `<sidecarOperationPrefix>.sidecar.edit` / `.send` for the two raw sidecar
 * commands. The derived id is what every product spelled by hand before.
 */
export interface SidecarProfileCommandIds extends DiagramCommandIds {
    /** Registered by the run driver, so always present here. */
    stopWorkflow: string;
    runWorkflow: string;
    setAgentToolConfig: string;
    getAgentToolConfig: string;
    /** Registered with the product's template, so always present here. */
    createNewContainer: string;
    sidecarEdit: string;
    sidecarSend: string;
}

/**
 * The live-overlay signature source hookup a run host exposes so the platform's
 * editor provider can drive live-execution glow. Structural twin of the
 * platform's `DiagramRunHost.useLiveOverlaySignatureSource` argument.
 */
interface RunHost extends CliRunDriverHost {
    useLiveOverlaySignatureSource(source: {
        watch(sourceUri: vscode.Uri): { dispose(): void };
        onSignature(listener: (sourceUri: string, signature: string | undefined) => void): { dispose(): void };
    }): void;
}

/** An input a run asks for: its name, and its type where the product names one (`File`: a file is picked). */
export interface RunInput {
    name: string;
    type?: string;
}

/** The run whose inputs are asked for ({@link SidecarProfileInput.runInputs}). */
export interface RunInputsRequest {
    /** The file run, a path. */
    file: string;
    /** The graph of the file that runs, where the run names one. */
    workflowName?: string;
}

/**
 * One flat literal of the product values a shell owns: everything sidecar- or
 * product-specific the platform needs enters here.
 */
export interface SidecarProfileInput {
    // Identity + GLSP.
    key: string;
    displayName: string;
    settingsNamespace: string;
    customEditorViewType: string;
    /** Default `glsp.<glspClientName>`. */
    glspClientId?: string;
    /** The first segment of the derived command ids. Default `key`. */
    glspClientName?: string;
    /** Command ids the product spells itself; the rest are derived (see {@link SidecarProfileCommandIds}). */
    commands?: Partial<SidecarProfileCommandIds>;
    /** Default `<sidecarOperationPrefix>.createEntityPort` / `.deleteEntityPort`. */
    operationKinds?: { createEntityPort: string; deleteEntityPort: string };
    /** Neutral behavior flags forwarded into the diagram webview. */
    clientBehavior?: SidecarClientBehavior;
    /**
     * The product's own stylesheets, absolute paths, served into the stock
     * webview after the platform's: how the product's `<kind>-node`,
     * `node-role-<role>`, `edge-role-<role>` and family hooks look. Data only; threaded straight
     * onto `DiagramProfile.clientStylesheets`.
     */
    clientStylesheets?: string[];
    /**
     * The product's own webview bundle, absolute paths: a script that calls
     * `startStockDiagram` from `@dialogram/diagram-client/stock-starter` with
     * the product's feature modules, its stylesheet and the directories they
     * load from. Absent, the platform serves its stock bundle. Data only;
     * threaded straight onto `DiagramProfile.clientAssets`.
     */
    clientAssets?: DiagramClientAssets;

    /**
     * A diagram that is a projection of a file drawn by the CLI, with nothing to
     * edit and no sidecar. Default `false`, which changes nothing. `true`:
     *
     * - the profile's `edits` is `'read-only'` and `supportsElementCreation` is
     *   `false` whatever the input says;
     * - the toolkit spawns no sidecar: no capability probe, no openability
     *   probe, no create-node type listing, no sidecar graph export when the
     *   plan fails. `graphAcquisition` must be `'cli-plan'` (assembly throws
     *   otherwise) and the model source reads the graph from the CLI alone;
     * - the chat works read-only: `get_graph` and the session's graph context
     *   come from the CLI plan document, there is no `editBackend` (so the
     *   platform offers no edit slash commands), and the registry listings
     *   and validation verdict, which only a sidecar answers, are not offered;
     * - `sidecarCommandSettingKey`, `sidecarCommandDefault` and `exportOp` may
     *   be left out, and the raw sidecar commands (`commands.sidecarEdit`,
     *   `commands.sidecarSend`) are not registered.
     */
    readOnly?: boolean;

    // Sidecar/CLI transport.
    sidecarOperationPrefix: string;
    /** The setting and default naming the sidecar command. The default is
     *  required unless `readOnly` (assembly throws without it otherwise); the
     *  setting key defaults to `sidecarCommand` when the default is given. */
    sidecarCommandSettingKey?: string;
    sidecarCommandDefault?: string;
    /** The setting naming the CLI command, under `settingsNamespace`. Default `cliCommand`. */
    cliCommandSettingKey?: string;
    cliCommandDefault: string;
    cliPythonModule?: string;
    /**
     * Environment variables every start of the CLI is given (a run, `runCli`,
     * the plan and hierarchy exports, the chat's graph, a status source), each
     * from a setting that lists folders: see {@link CliFolderListVariable}.
     * The sidecar is started without them. A workspace's own settings reach
     * the CLI's environment through them: an extension that runs in an
     * untrusted workspace must list these settings in its
     * `restrictedConfigurations`, so that only the user's value is read there.
     */
    cliEnvironment?: CliFolderListVariable[];
    /**
     * The setting, under `settingsNamespace`, that names variables every
     * start of the CLI is given, each with its value: an object whose keys
     * are the names (`resolveVariablesSetting`). The `cliEnvironment`
     * variables go over them, and the sidecar is started without them, as
     * without those. A workspace's own settings reach the CLI's environment
     * through it too: an extension that runs in an untrusted workspace lists
     * it in its `restrictedConfigurations`. Absent: no such setting.
     */
    cliVariablesSettingKey?: string;
    /** Default `[sidecarOperationPrefix]`. */
    acceptedOperationPrefixes?: string[];
    graphAcquisition: 'sidecar-export' | 'cli-plan';
    cliGraphArgs?: (file: string, requestedWorkflow?: string) => string[];
    /**
     * The runtime arguments that export the whole hierarchy rooted at
     * `rootWorkflow` in `file` (product syntax). With it, a view of a nested
     * workflow, and the outline, are read from one cached export per root
     * instead of a plan per view (see `hierarchy-cache.ts`).
     */
    cliHierarchyArgs?: (file: string, rootWorkflow: string) => string[];
    graphExportFailureLabel?: string;
    /**
     * The run arguments that resume the run in `runDir` at `step` of its queue
     * trace (the step the stepper shows). Product syntax, so the product says
     * it; without it the stepper offers no resume. A product without
     * `cliResumeHow` is called with these two arguments alone, as it always
     * was, and every resume it is asked for is one at `step`.
     *
     * A product with `cliResumeHow` is given a third, `resume`, the way it
     * answered, and must read it: `step` is the step answered for `at-step`
     * and 0 for `from-start`. For `by-tool`, `step` is only the step the
     * platform read from the trace (the step asked about), or 0 where it
     * read none: it is no resume point, and 0 there does not mean from the
     * start. A `cliResumeArgs` that reads only `runDir` and `step` turns every
     * resume its product answers `by-tool` into one at that step, which for a
     * run with no step is `step` 0: write it with three parameters when you
     * add `cliResumeHow`. A throw is told to the person ("The run in <run>
     * could not be resumed: <why>"), and nothing runs.
     */
    cliResumeArgs?: (runDir: string, step: number, resume?: Exclude<ResumeWay, 'none'>) => string[];
    /**
     * How the run in `runDir` is resumed: asked wherever the platform offers
     * a resume or says a word about one, and it says only what the answer
     * says. `question` is what the platform read of the run's queue trace
     * (`ResumeQuestion`): the step it would resume at (the trace's last step
     * for a resume where the run ended, the stepper's step, the step before a
     * node's last firing for "Rerun from Here"), or, for a resume where the
     * run ended whose trace gives no step, why it gives none (`noStep`:
     * `no-trace`, `no-step`, or `unreadable`, which may hold steps all the
     * same). `chosen` says the person chose the step (the stepper's, "Rerun
     * from Here"), the trace's last included, where a resume where the run
     * ended takes that step without it. Answer one of four (`ResumeAnswer`), each with one line if you
     * give one: written once in the run's output below the platform's own
     * line, and given to a model too (the chat tool's replies, the chat's
     * question, a refused resume's error, the fix's task) as `What the
     * runtime says of the resume: <line>`, so write it for both:
     *
     * - `{ resume: 'at-step', step }`: at `step`, no later than the step
     *   asked about; the platform's lines name that step ("from where it
     *   stopped" where it is the trace's last).
     * - `{ resume: 'from-start' }`: from its start; the lines say "from its
     *   start", and no replay is promised.
     * - `{ resume: 'by-tool' }`: as your tool resumes it, with no step the
     *   platform names; its lines say only that the run can be resumed, and
     *   your line says how. `cliResumeArgs` is then given `resume` `by-tool`
     *   and a step that is no resume point (see there).
     * - `{ resume: 'none' }`: not at all: no Resume is offered anywhere, no
     *   line promises one, and a resume asked for by a step or a node (the
     *   stepper's, "Rerun from Here") is refused with your line as the reason.
     *
     * Asked at a stopped run's end (its output's line, its notice, the chat
     * tool's reply), at a failed run's end (the chat tool's reply, the fix's
     * task), by the chat's resume of a failed run (its question and its
     * reply), and at each press that starts a resume (Resume, the chat's
     * resume, the stepper's resume, "Rerun from Here"). The answer at the
     * press is the one done; where it is not the one offered (at the run's
     * end, or in the chat's question), the output says so below the
     * platform's "Resuming" line, and the chat's reply says the resume done.
     * A resume asked for at a step (the stepper's, "Rerun from Here") that
     * the answer does not do at that step is said by the platform too:
     * `Step N was asked for; the runtime resumes the run <at step M | from
     * its start | its own way, with no step named>.`
     * Nothing, a throw, a promise, a way that is not one of the four, an
     * `at-step` without a whole step from 0 to the step asked about (or for
     * a question with no step), or a `line` that is not text: the platform's
     * own rule, as without the field (at the step the trace gives; a run
     * whose trace gives none is not resumed), and nothing fails. Called at
     * each of those places, so keep it quick.
     */
    cliResumeHow?: (runDir: string, question: ResumeQuestion) => ResumeAnswer | undefined;
    /**
     * How Stop stops a run, for a CLI that stops in steps of its own on a
     * signal, as on a terminal's Ctrl-C pressed once and then again. Left
     * out, a run is sent SIGTERM and its process group is killed 1.5 s later,
     * on every press. Given (`{ signals: ['SIGINT', 'SIGINT'] }`), each press
     * of Stop sends the next signal to the run's process group, as a terminal
     * does, with no kill timer: the run is then stopping, and the diagram's
     * Stop, the run's progress notification and a notification of its own
     * offer the next press in the product's words (`offers`; "Stop at once",
     * then "Kill the run"). A press within 500 ms of the last is the same
     * press. A press after the last signal kills the group, and so does
     * `killAfterMs` after the last signal where it is given. A run a press
     * signalled is told by how it ended and by its record: finished when it
     * exited with 0 or its record says no error, failed when it ended by a
     * code of its own or a signal the stop did not send, and stopped
     * otherwise, then offered to be resumed where `cliResumeArgs` is given, as
     * `cliResumeHow` answers, or, without it, where its queue trace gives a
     * step to resume at. Closing the window sends the first
     * signal to a run no press has stopped, and does not wait for it. On
     * Windows, where Node cannot send a console signal to a process group, a
     * run is stopped as without it. See `WorkflowStopStages`.
     */
    runStop?: WorkflowStopStages;
    /**
     * How the node a run's recorded error names is drawn (the record's
     * `run.wf-viewer.json` error, every field as the runtime wrote it):
     * `'stopped'` where the run's stop interrupted that firing, `'failed'`
     * otherwise. Product words, so the product reads them. Left out, every
     * such node is drawn failed, as before.
     */
    recordedErrorStatus?: (error: Readonly<Record<string, unknown>>) => 'failed' | 'stopped' | undefined;
    /**
     * The firings of a run that did not end well, read from the run's record
     * (`run.wf-viewer.json`, every field as the runtime wrote it), each by its
     * instance path from the run's root, as the run's events name a firing.
     * The diagram draws each on its node as it draws a firing's end from the
     * run's events, so a node says the same before a window reload and after
     * it. Left out, a throw, an answer that is not a list, and each entry not
     * of the shape (an empty path, a status other than `failed` or `stopped`,
     * an `error` that is not text) give nothing: the record's error alone
     * marks a node, as before.
     */
    recordedFiringOutcomes?: (record: Readonly<Record<string, unknown>>) => readonly RecordedFiringOutcome[] | undefined;
    /**
     * The arguments of a new run of a diagram, after the CLI's own prefix and
     * in the product's syntax, for a CLI whose `run` is not the workflow
     * runtime's. Left out, a run is the runtime's (`run <file> --out-dir
     * <dir> --keep-intermediates --run-id <id>`, `--workflow`, an `--input
     * <name>=<value>` per input, and the agent-tool, ACP and `--elicit-socket`
     * flags). Given, a run takes these arguments alone: see
     * `CliRunDriverConfig.cliRunArgs`. A product whose CLI writes the run's
     * live files names `run.runId` among them, so that a stop is recorded for
     * this run and no other (`CliRunRequest.runId`).
     * Arguments code of the extension host gives one run (`RUN_EXTRA_ARGS` of the run
     * command) still go after them.
     */
    cliRunArgs?: (run: CliRunRequest) => string[];
    /**
     * The inputs every run of a diagram asks for, where the diagram is not
     * drawn from the CLI's plan (`graphAcquisition: 'cli-plan'`), whose plan
     * names its own and which ignores these. A `File` input is picked as a
     * file, offering the one picked last; any other is typed. The values
     * reach `cliRunArgs`, or go as `--input <name>=<value>`, and the chat's
     * run takes them as it takes a plan's. A product whose CLI requires an
     * input file names it here. A resumed run asks for nothing and takes the
     * values it was given last.
     *
     * A list is asked for by every run. A function answers for the run given,
     * where what a run takes depends on the file or on the graph it names;
     * none is asked for where it answers an empty list. It is asked before
     * each run, the chat's included, and before a resumed one that
     * `cliRunArgs` starts afresh, which takes its last values. It may take its time
     * (a sidecar's answer). Where it fails, the reason is in the run output, a
     * run from the diagram asks for nothing and the CLI says what it lacks,
     * and a run from the chat that gives inputs is not started, so a product
     * that can still name an input names it rather than fail. A platform older
     * than the function asks for nothing.
     */
    runInputs?: RunInput[] | ((run: RunInputsRequest) => RunInput[] | Promise<RunInput[]>);
    /**
     * Whether the product's CLI runs a diagram (`<cli> run <file> --out-dir ...`),
     * which the toolkit's run driver calls. Default `true`. `false` for a
     * product whose CLI has no `run`: no run driver is registered, the
     * diagram offers no Run, Stop, run toggle or agent-tool switches, the chat
     * offers no resume, and the run-driver setting keys are not read.
     */
    cliRuns?: boolean;

    // User-visible strings / behavior.
    /** Appended to every undo label. Default ` (<key>)`. */
    undoLabelSuffix?: string;
    createNodeStrings: CreateNodeStrings;
    createNodeBehavior: CreateNodeBehavior;
    createNodeVariants?: CreateNodeVariant[];

    // Source file + palette.
    /** The extension the product's source files have, with the dot (`.py`). */
    sourceExtension: string;
    /**
     * Every extension the product's source files may have (`['.sv', '.v']`),
     * for a language with more than one. The platform's open/rename commands,
     * the file watcher, the openability probe and the raw sidecar commands
     * accept any of them; new files take the first. `sourceExtension` stays
     * honoured: alone it is the one extension, beside this it is ignored.
     */
    sourceExtensions?: string[];
    /** @deprecated The platform's two Entities lists are gone; declare the rows in `entityPaletteItems`. Accepted and ignored. */
    useAlternateEntityPalette?: boolean;
    /** `false` empties the creation palette — for a diagram that is a projection
     *  of a source artifact and so has nothing to create. Default `true`. */
    supportsElementCreation?: boolean;
    /** The Entities palette: the product's rows, in its order. Plain data; the platform adds none of its own. */
    entityPaletteItems?: EntityPaletteItemSpec[];
    /** @deprecated The platform has no Entities entries of its own any more. Accepted and ignored. */
    platformEntityItems?: boolean;
    nodeFamilies?: NodeFamilySpec[];
    /**
     * A second outline beside the hierarchy: the nodes of one family
     * (`nodeFamilies`) wherever they are in it, a double click opening what
     * one on the node opens. Needs `cliHierarchyArgs`: the rows are built
     * from the hierarchy's export.
     */
    nodeList?: NodeListSpec;
    /**
     * The node families that show a picture in their body (shared
     * `NodePictureSpec`): a file their definition names, or the file the
     * last run's token on an edge into them names. Passed to the platform as
     * `storageOptions.nodePictures`.
     */
    nodePictures?: NodePictureSpec[];
    /**
     * The folder a relative picture path is read from (shared
     * `NodePictureBase`). Absent, with `nodePictures`: where the CLI works
     * (`runPictureBase`: the run root of the file for a path the graph
     * names, the folder the run ran in for a token it left).
     */
    nodePictureBase?: NodePictureBase;
    /**
     * The layout the diagrams open with and Layout > Default Layout runs:
     * `untangled` or `free-ports`, two of the Layout submenu's others.
     * Absent, the boundary-flow layout.
     */
    defaultLayout?: 'untangled' | 'free-ports';
    /**
     * What opening or closing a bus, or a node in place, does to the rest of
     * the view: `relayout` (the default) lays it all out again, `make-room`
     * keeps every node and pushes down the ones under the toggled one.
     */
    toggleLayout?: 'relayout' | 'make-room';
    /**
     * Whether a long node name breaks onto lines in its header. Default
     * `true`; `false` keeps names on one line, for names that are code. A
     * node's `meta.headerWrap` (a boolean) wins over it, so the sidecar can
     * keep the wrap off for some nodes only.
     */
    headerWrap?: boolean;
    /**
     * The parameters of a node the property panel shows and does not let a
     * person edit, read from the node's metadata as the sidecar gave it,
     * each with the reason (where to change it instead). They are listed in
     * the node's Instance Parameters after the editable ones, without a
     * field. Called for every node; nothing for most.
     */
    readOnlyParameters?: (meta: Readonly<Record<string, unknown>>) => readonly ReadOnlyParameter[] | undefined;
    /**
     * Whether a layout record is kept beside each source
     * (`.layout/<file>.layout.json`). Default `true`; `false` keeps none and
     * reads none, for a product whose files lie in folders it does not own.
     * Forwarded as the profile's `storageOptions.keepLayoutRecord`
     * (extension-core `api.ts`, which says what is held without it).
     */
    keepLayoutRecord?: boolean;

    // Chat edit backend.
    exportOp?: string;
    /** @deprecated Nothing reads it (the MCP rollback lever is the platform's `dialogram.chat.useGlspMcp`); accepted and ignored. */
    mcpEnabledSetting?: { section: string; key: string; default: boolean };
    /** The op argument that scopes an edit to a sub-graph. Default `workflow`, the sidecar protocol's name for it. */
    scopeArgKey?: string;

    /**
     * The Java ELK server the product ships, for large graphs: its fat jar,
     * relative to the extension's root. Threaded onto `profile.elkServer`; the
     * engine is the person's choice, under `<settingsNamespace>.layout.*`. No
     * rates are named here (`DiagramProfile.elkServer.rates`): a sidecar
     * product lays out with the presets of the platform, which has the rates
     * of each.
     */
    elkServer?: { jar: string };

    // New-source-file scaffold. `template` gives the whole text from the name,
    // for a product whose file is not a decorated Python function; absent, the
    // scaffold is the import line, the decorator and an empty function.
    newContainer: { label: string; decorator: string; importLine: string; template?: (name: string) => string };
    identifierNoun?: string;

    // Openability (omit for "always openable"). With only `probeOp`, the
    // sidecar's answer decides and an undecidable probe opens the file.
    openability?: {
        probeOp?: string;
        decoratorName?: string;
        /**
         * The product's own answer, from the file's text and path. Given, it
         * decides alone: no sidecar probe and no decorator scan run, whatever
         * else is set here (and it is the only form a `readOnly` profile may
         * probe with). A closure crosses the extension API, so it threads
         * straight into the profile's `canOpenSource`, and into its
         * `sourceMarker`: the platform then keeps `<key>.diagramSources`, the
         * open files that pass, for the `when` clause of the product's
         * Open Diagram button.
         *
         * It should be synchronous and cheap -- it runs on every candidate file
         * before anything is on screen -- and look only at the text it is given
         * (a marker, a header, a pattern near the top): no I/O beyond that text,
         * no process, no full parse when a prefix would do. A throw counts as
         * `false`; a file with none of the source extensions is refused before
         * it is called.
         */
        predicate?: DiagramOpenabilityPredicate;
        /**
         * The predicate of a Python product, as data: a file is the
         * product's when it imports one of `packages` and uses one of
         * `decorators` (`{ packages: ['pkg'], decorators: ['network'] }`).
         * The toolkit writes the predicate (`python-source-marker.ts`), so a
         * product keeps to type-only imports of the toolkit. `predicate`
         * wins when both are given.
         */
        python?: PythonSourceMarkerSpec;
    };

    /**
     * How cross-file navigation targets are resolved. `'python'` uses the
     * Python symbol providers and a `.py` workspace search, and scans sibling
     * Python files for callers; `'none'` (the default) resolves nothing itself:
     * the runtime emits absolute source locators and the platform navigates to
     * them. A Python product names `'python'`.
     */
    navigation?: 'python' | 'none';

    /**
     * A Python product whose sidecar answers `pythonEnvironment`: the boolean
     * setting, under `settingsNamespace`, that lets the import paths of the
     * sidecar's interpreter be added to the Python language server's
     * (`python.analysis.extraPaths` of the workspace folder) when a diagram is
     * opened. The product declares the setting, default `true`. Absent:
     * nothing is asked and nothing written.
     */
    pythonAnalysisPathsSettingKey?: string;

    /**
     * Whether a loaded document's own `errors` go to the Problems panel with
     * their file, line and column. A compiler's errors belong there; a Python
     * runtime's recoverable load errors stay in the diagram's overlay. Default
     * `false`.
     */
    documentErrorsToProblems?: boolean;

    /**
     * Node states from a report the CLI prints, shown on demand with the run
     * overlay's drawing: the platform registers the two commands, offers them
     * on the diagram's context menu, and calls `collect` with a runner for the
     * configured CLI (see `cli-status-source.ts`). Independent of the run
     * driver. Absent, there is none.
     */
    statusSource?: SidecarStatusSourceInput;

    // Run driver. The settings it reads under `settingsNamespace`; each
    // defaults to the key every product declares: `runOutputDir`,
    // `liveExecutionGlow`, `agentTools`, `agentToolAuth`, `agentToolPolicy`,
    // `agentToolTimeoutMs`, `agentToolRegistry`, `agentMcpBridgeCmd`.
    runOutputDirSettingKey?: string;
    /**
     * The folder a relative run-output setting is read from, for a file named
     * by its absolute path: an absolute path, found synchronously. The run's
     * `--out-dir`, its live records, the folder a failed run is resumed from,
     * and the viewer overlay, agent context and run history the diagram reads
     * all follow it; runs written in the file's own folder before are still
     * read, after the new ones. Absent, or answering a path that is not
     * absolute, the file's own folder (diagram-server `run-output-folder.ts`).
     * Called on every poll of an open diagram (about once a second) and for
     * each file of every model load: it must be cheap and pure, the same
     * folder for the same file until what it depends on changes. The file is
     * the editor's path (`Uri.fsPath`: on Windows with a lowercase drive
     * letter), and on the server also the paths the graph names (the CLI's
     * spelling). On a Dialogram platform older than this option the server
     * ignores it and the diagram shows none of the runs the driver writes
     * under the base (extension-core `DiagramStorageOptions.runOutputBase`).
     */
    runOutputBase?: (file: string) => string;
    /**
     * What a viewer's, an edge's or a node's "open" of a file opens in its
     * place (a `file:` URI as `vscode.Uri.toString()` spells it), or undefined to
     * open it as it is: a product's rule of what a token stands for (a folder
     * opened as the one report it holds, say). Asked once per open; what it
     * throws or rejects opens the target as it is. Not asked for an
     * `openWith`, a `command`, a `diff` or a reveal.
     * (extension-core `DiagramProfile.openTargetOf`).
     */
    openTargetOf?: (uri: string) => Promise<string | undefined>;
    /**
     * Asked once before each run's process starts, at every door (the
     * header's Run, the chat's run tool, a resume), with the file, the
     * workflow and the run's arguments: a product's check of what the run
     * needs. `{ go: true, args }` starts it, `args` added for this run only
     * before the person's own; `{ go: false, said }` starts nothing, records
     * no run and says nothing of a failed run: the product has told the
     * person already, and `said` is what the output and the chat's run tool
     * are told. A throw or a reject is said in the output and the run goes as
     * asked. No bound: a person may answer, or wait for a download. A
     * Dialogram older than this option ignores it and asks nothing.
     */
    beforeRun?: (question: BeforeRunQuestion) => Promise<BeforeRunAnswer>;
    /**
     * Asked once for each run that failed, before the person is told: a
     * product that knows more than the platform's headline (what its runtime
     * lacks, what to press) gives the message and buttons of its own, and the
     * platform shows them in its one message in place of the headline, with
     * its own buttons after them. A product that shows a notification of its
     * own for a failed run (from `onDidEndRun`) tells the failure twice.
     * Undefined, a throw, or no answer in 15 seconds: the platform's headline.
     * A Dialogram older than this option ignores it and says the headline.
     */
    runFailed?: (run: FailedRun) => Promise<RunFailureSaid | undefined>;
    liveExecutionGlowSettingKey?: string;
    agentToolsSettingKey?: string;
    agentToolAuthSettingKey?: string;
    agentToolPolicySettingKey?: string;
    agentToolTimeoutMsSettingKey?: string;
    agentToolRegistrySettingKey?: string;
    agentMcpBridgeCmdSettingKey?: string;
    /** The setting naming the ACP connector (`<namespace>.<key>`, e.g.
     *  `acp.connector`): the one the chat talks to, offered by the property
     *  panel, and, with `runAcpFlags` on, the run's default (`--acp-connector`).
     *  The platform reads the connectors itself: the known agents on the
     *  PATH, then the runtime's connectors files, `acpConnectorFiles`. */
    acpConnectorSettingKey?: string;
    /** The runtime's connectors files, relative: `user` under `~/.config`
     *  (`$XDG_CONFIG_HOME`), `workspace` under the project root. Required
     *  with `acpConnectorSettingKey`. `workspace` left out, no file of the
     *  folder the chat starts in is read: a product that opens files from
     *  anywhere leaves it out, so an opened file's folder can neither bring a
     *  connector nor replace one. Only the platform's own reading (the chat,
     *  the property panel) leaves it out: a run with `runAcpFlags` passes the
     *  connector's name, and the runtime reads its own files for it. */
    acpConnectorFiles?: { user: string; workspace?: string };
    /** The setting the run driver forwards as `--agent-cli-acp-permissions`. */
    acpPermissionsSettingKey?: string;
    /** Whether the run driver forwards the two ACP settings to `<cli> run`.
     *  Default true; a product whose `run` is not the workflow runtime's sets
     *  false, and the connector then serves the chat and the panel only. */
    runAcpFlags?: boolean;

    // Chat carry-overs.
    chat: {
        /** @deprecated Nothing reads it; accepted and ignored. */
        name?: string;
        fullName: string;
        skill?: string;
        nodeCommands?: Array<{ command: string; nodeType: string; description: string }>;
        /** The MIME type the agent receives the source file as. Default `text/plain`; a Python product names `text/x-python`. */
        sourceMimeType?: string;
        /**
         * How the session gets its source. `embed` (the default) attaches the
         * file whole (up to the platform's bound) and the resolved graph as
         * JSON, and names a selected node by id. `reference` attaches neither:
         * the graph goes in as a line per node with its file and line, and a
         * selected node as its name, what it is and where to read it, with a
         * link to the file. For a generated design the first fills the agent's
         * context before the question is read.
         */
        sourceContext?: 'embed' | 'reference';
        /** When the chat's agent starts: `on-demand` (the default) or `eager` (`DiagramChatConfig.agentStart`). */
        agentStart?: 'on-demand' | 'eager';
    };

    // Diagram source-file watch globs (default derived from the source extensions).
    watchGlobs?: string[];
}

/** The fields {@link resolveSidecarProfileInput} fills in when the product leaves them out. */
type DerivedSidecarProfileFields =
    | 'glspClientId' | 'glspClientName' | 'operationKinds' | 'cliCommandSettingKey' | 'acceptedOperationPrefixes'
    | 'undoLabelSuffix' | 'scopeArgKey'
    | 'runOutputDirSettingKey' | 'liveExecutionGlowSettingKey' | 'agentToolsSettingKey' | 'agentToolAuthSettingKey'
    | 'agentToolPolicySettingKey' | 'agentToolTimeoutMsSettingKey' | 'agentToolRegistrySettingKey' | 'agentMcpBridgeCmdSettingKey';

/** A {@link SidecarProfileInput} with every derivable field filled in. */
export type ResolvedSidecarProfileInput =
    Omit<SidecarProfileInput, DerivedSidecarProfileFields | 'commands'>
    & Required<Pick<SidecarProfileInput, DerivedSidecarProfileFields>>
    & { commands: SidecarProfileCommandIds };

/** The command ids `input` leaves out, derived as every product spelled them by hand. */
export function resolveSidecarCommandIds(
    input: Pick<SidecarProfileInput, 'key' | 'glspClientName' | 'sidecarOperationPrefix' | 'commands'>
): SidecarProfileCommandIds {
    const client = nonBlank(input.glspClientName) ?? input.key;
    const glsp = (field: string): string => `${client}.glsp.${field}`;
    const given: Partial<Record<keyof SidecarProfileCommandIds, string>> = input.commands ?? {};
    const derived: SidecarProfileCommandIds = {
        openDiagram: glsp('openDiagram'),
        openDiagramSplit: glsp('openDiagramSplit'),
        layoutDiagram: glsp('layoutDiagram'),
        refreshDiagramModel: glsp('refreshDiagramModel'),
        renameEntityByName: glsp('renameEntityByName'),
        undo: glsp('undo'),
        redo: glsp('redo'),
        fitToScreen: glsp('fitToScreen'),
        center: glsp('center'),
        exportSvg: glsp('exportSvg'),
        toggleGrid: glsp('toggleGrid'),
        setQueueTraceVisible: glsp('setQueueTraceVisible'),
        stopWorkflow: glsp('stopWorkflow'),
        runWorkflow: glsp('runWorkflow'),
        layoutDiagramIfNeeded: glsp('layoutDiagramIfNeeded'),
        setAgentToolConfig: glsp('setAgentToolConfig'),
        getAgentToolConfig: glsp('getAgentToolConfig'),
        sidecarEdit: `${input.sidecarOperationPrefix}.sidecar.edit`,
        sidecarSend: `${input.sidecarOperationPrefix}.sidecar.send`,
        createNewContainer: glsp('createNewContainer')
    };
    // Only the ids the platform registers come through: a deprecated id a
    // product still spells, or a key it made up, stays out of the profile.
    const resolved: Record<string, string> = {};
    for (const [field, derivedId] of Object.entries(derived)) {
        resolved[field] = nonBlank(given[field as keyof SidecarProfileCommandIds]) ?? derivedId;
    }
    // The launcher starts programs: a product has it by naming it, never by default.
    const launch = nonBlank(given.launch);
    if (launch) {
        resolved.launch = launch;
    }
    // A catalog's Add to Diagram places through the diagram: a product has it by naming it.
    const placeDefinition = nonBlank(given.placeDefinition);
    if (placeDefinition) {
        resolved.placeDefinition = placeDefinition;
    }
    return resolved as unknown as SidecarProfileCommandIds;
}

/** `value` when it says something; `undefined` for an absent or blank one, so a default applies. */
function nonBlank(value: string | undefined): string | undefined {
    return value !== undefined && value.trim() !== '' ? value : undefined;
}

/**
 * `input` with every field a product may leave out filled in: the command
 * ids, the operation kinds, the GLSP client identity, the setting keys and
 * the undo suffix, each as the products spelled them by hand. A value the
 * product gives wins.
 */
export function resolveSidecarProfileInput(input: SidecarProfileInput): ResolvedSidecarProfileInput {
    const glspClientName = nonBlank(input.glspClientName) ?? input.key;
    const prefix = input.sidecarOperationPrefix;
    return {
        ...input,
        glspClientName,
        glspClientId: nonBlank(input.glspClientId) ?? `glsp.${glspClientName}`,
        commands: resolveSidecarCommandIds(input),
        operationKinds: input.operationKinds ?? {
            createEntityPort: `${prefix}.createEntityPort`,
            deleteEntityPort: `${prefix}.deleteEntityPort`
        },
        sidecarCommandSettingKey: nonBlank(input.sidecarCommandSettingKey)
            ?? (input.sidecarCommandDefault !== undefined ? 'sidecarCommand' : undefined),
        cliCommandSettingKey: nonBlank(input.cliCommandSettingKey) ?? 'cliCommand',
        acceptedOperationPrefixes: input.acceptedOperationPrefixes ?? [prefix],
        undoLabelSuffix: nonBlank(input.undoLabelSuffix) ?? ` (${input.key})`,
        scopeArgKey: nonBlank(input.scopeArgKey) ?? 'workflow',
        runOutputDirSettingKey: nonBlank(input.runOutputDirSettingKey) ?? 'runOutputDir',
        liveExecutionGlowSettingKey: nonBlank(input.liveExecutionGlowSettingKey) ?? 'liveExecutionGlow',
        agentToolsSettingKey: nonBlank(input.agentToolsSettingKey) ?? 'agentTools',
        agentToolAuthSettingKey: nonBlank(input.agentToolAuthSettingKey) ?? 'agentToolAuth',
        agentToolPolicySettingKey: nonBlank(input.agentToolPolicySettingKey) ?? 'agentToolPolicy',
        agentToolTimeoutMsSettingKey: nonBlank(input.agentToolTimeoutMsSettingKey) ?? 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: nonBlank(input.agentToolRegistrySettingKey) ?? 'agentToolRegistry',
        agentMcpBridgeCmdSettingKey: nonBlank(input.agentMcpBridgeCmdSettingKey) ?? 'agentMcpBridgeCmd'
    };
}

/**
 * The sidecar command an editable profile must name. Checked here, where the
 * message can say which fields and why, rather than at the first spawn.
 */
function requireSidecarCommand(input: ResolvedSidecarProfileInput): { settingKey: string; commandDefault: string } {
    if (input.sidecarCommandSettingKey === undefined || input.sidecarCommandDefault === undefined) {
        throw new Error(
            'createSidecarDiagramProfile: sidecarCommandSettingKey and sidecarCommandDefault are required unless readOnly is true.'
        );
    }
    return { settingKey: input.sidecarCommandSettingKey, commandDefault: input.sidecarCommandDefault };
}

/** Build the neutral {@link SidecarRuntimeConfig} the toolkit model source needs. */
function sidecarRuntimeConfig(input: ResolvedSidecarProfileInput): SidecarRuntimeConfig {
    return {
        settingsNamespace: input.settingsNamespace,
        sidecarOperationPrefix: input.sidecarOperationPrefix,
        sidecarCommandSettingKey: input.sidecarCommandSettingKey,
        sidecarCommandDefault: input.sidecarCommandDefault,
        readOnly: input.readOnly,
        cliCommandSettingKey: input.cliCommandSettingKey,
        cliCommandDefault: input.cliCommandDefault,
        cliPythonModule: input.cliPythonModule,
        cliEnvironment: input.cliEnvironment,
        cliVariablesSettingKey: input.cliVariablesSettingKey,
        operationKinds: {
            createEntityPort: input.operationKinds.createEntityPort,
            deleteEntityPort: input.operationKinds.deleteEntityPort
        },
        acceptedOperationPrefixes: input.acceptedOperationPrefixes,
        graphAcquisition: input.graphAcquisition,
        exportOp: input.exportOp,
        cliGraphArgs: input.cliGraphArgs,
        cliHierarchyArgs: input.cliHierarchyArgs,
        listsNodes: input.nodeList !== undefined,
        graphExportFailureLabel: input.graphExportFailureLabel,
        undoLabelSuffix: input.undoLabelSuffix,
        createNodeStrings: input.createNodeStrings,
        createNodeBehavior: input.createNodeBehavior,
        createNodeVariants: input.createNodeVariants,
        navigation: input.navigation,
        documentErrorsToProblems: input.documentErrorsToProblems,
        recordedErrorStatus: input.recordedErrorStatus,
        recordedFiringOutcomes: input.recordedFiringOutcomes
    };
}

/**
 * Assemble a sidecar-backed `DiagramProfile`. See {@link SidecarProfileInput}.
 *
 * MUST be invoked inside the dialogram extension's own bundle (platform.cjs).
 * The returned profile carries inversify `ContainerModule`s and DI-decorated
 * operation-handler classes; DI class identities and injection metadata cannot
 * cross an esbuild bundle boundary, so a consumer shell must NOT call this in its
 * own bundle and hand the result across the API — it passes a plain
 * {@link SidecarProfileInput} literal to `DialogramApi.createSidecarDiagramProfile`
 * and lets the platform build the profile in-realm.
 */
/**
 * API surface the Dialogram BASE EXTENSION adds on top of the neutral
 * `DialogramApi` for sidecar-backed consumers. Declared here (not in
 * extension-core's api.ts) so the neutral core carries zero sidecar
 * vocabulary; shells intersect it onto the base type at the call site:
 *
 *     const api = raw as DialogramApi & SidecarDialogramApi;
 *
 * MUST be implemented inside the Dialogram extension's own bundle: the
 * returned profile carries inversify ContainerModules and DI-decorated
 * operation-handler classes, and DI class identities plus injection
 * metadata CANNOT cross an esbuild bundle boundary. Consumers pass only
 * the plain input literal (data + closures cross safely).
 */
export interface SidecarDialogramApi {
    createSidecarDiagramProfile(input: SidecarProfileInput): ReturnType<typeof createSidecarDiagramProfile>;
    /**
     * What the assembler understands beyond the API version
     * (the toolkit's `CREATE_NODE_FEATURES`). Absent on a platform older than the
     * list: test for a feature, `api.createNodeFeatures?.includes('variantChoices')`,
     * before declaring what an older platform would misread.
     */
    readonly createNodeFeatures?: readonly string[];
}

export function createSidecarDiagramProfile(givenInput: SidecarProfileInput) {
    const input = resolveSidecarProfileInput(givenInput);
    // A read-only profile has no sidecar, so the sidecar fields may be absent
    // and nothing may need one; an editable profile must name its sidecar.
    // Both are checked here, where the message can say which field and why,
    // rather than at the first spawn.
    const readOnly = input.readOnly === true;
    const sidecarCommand = readOnly ? undefined : requireSidecarCommand(input);
    const cliGraphArgs = input.cliGraphArgs;
    if (readOnly && (input.graphAcquisition !== 'cli-plan' || !cliGraphArgs)) {
        throw new Error(
            `createSidecarDiagramProfile: readOnly requires graphAcquisition 'cli-plan' with cliGraphArgs (got '${input.graphAcquisition}'): `
            + 'a read-only profile reads its graph from the CLI and never spawns a sidecar.'
        );
    }
    // The product's own answer: its predicate, or the one its Python imports
    // and decorators give.
    const openabilityPredicate = openabilityPredicateOf(input.openability);
    if (readOnly && input.openability?.probeOp && !openabilityPredicate) {
        throw new Error(
            'createSidecarDiagramProfile: readOnly cannot probe a sidecar for openability (openability.probeOp); '
            + 'use openability.predicate, openability.python or openability.decoratorName.'
        );
    }

    const runtimeConfig = sidecarRuntimeConfig(input);
    const sourceExtensions = sourceExtensionsOf(input);
    const primarySourceExtension = sourceExtensions[0];

    // The product's predicate decides alone when given; otherwise the sidecar
    // probe and the decorator scan, as before.
    const canOpenSource = openabilityPredicate
        ? createPredicateOpenabilityCheck({
            predicate: openabilityPredicate,
            sourceExtension: primarySourceExtension,
            sourceExtensions
        })
        : input.openability
            ? createDiagramOpenabilityCheck({
                settingsNamespace: input.settingsNamespace,
                sidecarCommandSettingKey: sidecarCommand?.settingKey,
                sidecarCommandDefault: sidecarCommand?.commandDefault,
                sidecarOperationPrefix: input.sidecarOperationPrefix,
                probeOp: input.openability.probeOp,
                sourceExtension: primarySourceExtension,
                sourceExtensions,
                decoratorName: input.openability.decoratorName
            })
            : undefined;

    // No edit backend for a read-only profile: the platform then offers the
    // chat without its edit slash commands (its own gate), and the graph the
    // backend would have exported comes from the CLI below.
    const editBackend = sidecarCommand
        ? createSidecarEditBackend({
            settingsNamespace: input.settingsNamespace,
            sidecarCommandSettingKey: sidecarCommand.settingKey,
            sidecarCommandDefault: sidecarCommand.commandDefault,
            sidecarOperationPrefix: input.sidecarOperationPrefix,
            acceptedOperationPrefixes: input.acceptedOperationPrefixes,
            exportOp: input.exportOp,
            scopeArgKey: input.scopeArgKey
        })
        : undefined;

    // Resolve the sidecar command for a given ABSOLUTE file path through the SAME
    // helper the diagram's edit path uses (`getSidecarCommand`, via
    // `SidecarRuntimeService.getSidecarCommand`), driven by the SAME `runtimeConfig`
    // the DI-bound model source / operation handlers use. Single source of truth:
    // if the diagram resolves (and spawns) a working sidecar, these registry READ
    // tools resolve the identical command — no second resolver, no blank-setting
    // leak or hardcoded path divergence. The registry-tool handlers receive an
    // fsPath (the platform adapter converts the GLSP sourceUri before calling), so
    // scope the config lookup by that file.
    const resolveSidecarCommand = (file: string): string =>
        getSidecarCommand(runtimeConfig, vscode, vscode.Uri.file(file));

    // Bridge the sidecar-registry READ tools into the profile's chat tools so the
    // platform adapter exposes them over GLSP-MCP. Library-mode only (function
    // closures share the platform realm) — the cross-extension API path leaves
    // chat.tools absent, which is acceptable (the tools are simply unavailable).
    //
    // Read-only, the one op anyone asks for is the graph export, and the CLI
    // plan answers it, in the sidecar's envelope, with the same deadline the
    // model source gives the plan, from the same folder (the run root); the op
    // name is not looked at.
    const planGraph = cliGraphArgs
        ? async (file: string, args: Record<string, unknown>) => {
            const scopeUri = vscode.Uri.file(file);
            const scoped = args[input.scopeArgKey];
            const cwd = await resolveRunRoot(scopeUri);
            return exportGraphFromCli(file, {
                ...getCliInvocation(runtimeConfig, vscode, scopeUri),
                variables: getCliVariables(runtimeConfig, vscode, scopeUri, cwd),
                cliGraphArgs,
                networkName: typeof scoped === 'string' ? scoped : undefined,
                timeoutMs: getGraphLoadTimeoutMs(runtimeConfig, vscode, scopeUri),
                cwd
            });
        }
        : undefined;
    const invoke = readOnly && planGraph
        ? (file: string, _opName: string, args: Record<string, unknown>) => planGraph(file, args)
        : (file: string, opName: string, args: Record<string, unknown>) =>
            invokeSidecarOp(
                file,
                { sidecarCommand: resolveSidecarCommand(file), sidecarOperationPrefix: input.sidecarOperationPrefix },
                opName,
                args
            );
    // The diagram of a profile drawn from the CLI plan shows what the plan makes of the file,
    // so the agent's verdict is the plan's too, never the export's (see RegistryToolsConfig).
    const elaborate = input.graphAcquisition === 'cli-plan' ? planGraph : undefined;
    const chatTools = createRegistryChatTools({
        scopeArgKey: input.scopeArgKey,
        exportOp: input.exportOp,
        invoke,
        graphOnly: readOnly,
        elaborate
    });
    // The source by reference (`chat.sourceContext: 'reference'`): no file
    // attached, a compact graph summary, and a selected node as a file and line.
    const sourceContextConfig = input.chat.sourceContext === 'reference'
        ? (() => {
            const context = createSourceReferenceContext({
                invoke,
                exportOp: input.exportOp,
                sourceMimeType: input.chat.sourceMimeType ?? 'text/plain'
            });
            return {
                sourceMaxBytes: 0,
                graphContextProvider: (file: string) => context.graphContextProvider(file),
                turnContextProvider: (file: string, selectedNodeIds: string[]) => context.turnContextProvider(file, selectedNodeIds),
                selectionContext: false as const
            };
        })()
        : readOnly
            // Embedded and read-only: the graph as JSON, as the edit backend's
            // export would have given it, from the CLI plan instead.
            ? {
                graphContextProvider: async (file: string): Promise<string | undefined> => {
                    const result = await invoke(file, input.exportOp ?? DEFAULT_EXPORT_OP, {});
                    const graph = result.ok ? result.response?.diagnostic?.graph : undefined;
                    return graph && typeof graph === 'object' ? JSON.stringify(graph) : undefined;
                }
            }
            : {};
    // A product that can resume runs gives the chat a way to offer it: the
    // agent that fixed a failed run proposes resuming it, and the person says
    // yes or no.
    // A run can only be resumed, or driven at all, where the CLI runs one.
    const runs = input.cliRuns !== false;
    // What a run asks for where the plan does not name it.
    const runInputs = input.graphAcquisition === 'cli-plan' ? [] : input.runInputs ?? [];
    const asksRunInputs = typeof runInputs === 'function' || runInputs.length > 0;
    if (runs && !readOnly) {
        // The IDE's own run, so the diagram and the chat's Run tab show it. A
        // read-only diagram's chat only reads.
        // Inputs only where a plan or the product names them: a run with
        // neither hands none on, and the tool would be refused every call.
        chatTools.push(runWorkflowTool(input.commands.runWorkflow, {
            takesInputs: (input.graphAcquisition === 'cli-plan' && Boolean(planGraph)) || asksRunInputs
        }));
    }
    if (runs && input.cliResumeArgs) {
        chatTools.push(resumeFailedRunTool(input.commands.runWorkflow));
    }

    const runDriver = runs ? (context: vscode.ExtensionContext, host: RunHost): vscode.Disposable => {
        const config: CliRunDriverConfig = {
            settingsNamespace: input.settingsNamespace,
            customEditorViewType: input.customEditorViewType,
            cliCommandSettingKey: input.cliCommandSettingKey,
            cliCommandDefault: input.cliCommandDefault,
            cliPythonModule: input.cliPythonModule,
            cliEnvironment: input.cliEnvironment,
            cliVariablesSettingKey: input.cliVariablesSettingKey,
            runOutputDirSettingKey: input.runOutputDirSettingKey,
            runOutputBase: input.runOutputBase,
            ...(input.openTargetOf ? { openTargetOf: input.openTargetOf } : {}),
            ...(input.beforeRun ? { beforeRun: input.beforeRun } : {}),
            ...(input.runFailed ? { runFailed: input.runFailed } : {}),
            liveExecutionGlowSettingKey: input.liveExecutionGlowSettingKey,
            agentToolsSettingKey: input.agentToolsSettingKey,
            agentToolAuthSettingKey: input.agentToolAuthSettingKey,
            agentToolPolicySettingKey: input.agentToolPolicySettingKey,
            agentToolTimeoutMsSettingKey: input.agentToolTimeoutMsSettingKey,
            agentToolRegistrySettingKey: input.agentToolRegistrySettingKey,
            agentMcpBridgeCmdSettingKey: input.agentMcpBridgeCmdSettingKey,
            acpConnectorSettingKey: input.runAcpFlags === false ? undefined : input.acpConnectorSettingKey,
            acpPermissionsSettingKey: input.runAcpFlags === false ? undefined : input.acpPermissionsSettingKey,
            runWorkflowCommandId: input.commands.runWorkflow,
            stopWorkflowCommandId: input.commands.stopWorkflow,
            cliRunArgs: input.cliRunArgs,
            cliResumeArgs: input.cliResumeArgs,
            ...(input.cliResumeHow ? { cliResumeHow: input.cliResumeHow } : {}),
            ...(input.runStop ? { runStop: input.runStop } : {}),
            agentToolConfigCommands: {
                set: input.commands.setAgentToolConfig,
                get: input.commands.getAgentToolConfig
            },
            overrideState: {
                get: () => context.workspaceState.get<Record<string, AgentToolEntitySettings>>(AGENT_TOOL_OVERRIDES_STATE_KEY),
                update: (value: Record<string, AgentToolEntitySettings>) =>
                    context.workspaceState.update(AGENT_TOOL_OVERRIDES_STATE_KEY, value)
            },
            // A diagram drawn from the CLI plan shows the plan's workflow; a run
            // of it runs that one, and asks for the inputs the plan lists.
            // Drawn otherwise, a run asks for the inputs the product names.
            planRun: input.graphAcquisition === 'cli-plan' && planGraph
                ? async (sourceUri, workflowName) => {
                    const planned = await planGraph(sourceUri.fsPath, workflowName ? { [input.scopeArgKey ?? 'workflow']: workflowName } : {});
                    return planned.ok ? plannedRunOf(planned.response?.diagnostic?.graph) : undefined;
                }
                : asksRunInputs
                    ? async (sourceUri, workflowName) => {
                        const named = workflowName ? { workflowName } : {};
                        const inputs = typeof runInputs === 'function'
                            ? await runInputs({ file: sourceUri.fsPath, ...named })
                            : runInputs;
                        return { ...named, inputs: inputs.map(runInput => ({ ...runInput })) };
                    }
                    : undefined
        };
        const driver = new CliRunDriver(config, {
            overlay: host.overlay,
            requestRefresh: host.requestRefresh,
            output: host.output,
            // The human port: a running agent's question goes to the platform
            // (the chat panel on the diagram); without it the driver prompts.
            askUser: host.askUser ? (question, sourceUri) => host.askUser!(question, sourceUri) : undefined,
            // "Fix with AI" on a failed run: a task for the diagram's chat.
            startChatTask: host.startChatTask ? (task, sourceUri) => host.startChatTask!(task, sourceUri) : undefined,
            // Resuming the run the chat fixed: confirmed in that chat.
            confirmInChat: host.confirmInChat ? (confirm, sourceUri) => host.confirmInChat!(confirm, sourceUri) : undefined,
            // The end of each run, for the product's profile handle (`onDidEndRun`).
            runEnded: host.runEnded ? (end) => host.runEnded!(end) : undefined
        });
        driver.registerCommands(context);
        host.useLiveOverlaySignatureSource({
            watch: (sourceUri) => driver.watchLiveOverlay(sourceUri),
            onSignature: (listener) => driver.onLiveOverlaySignature(listener)
        });
        return { dispose: () => driver.dispose() };
    } : undefined;

    const newSourceFile = (context: vscode.ExtensionContext): vscode.Disposable => {
        // The raw sidecar commands need a sidecar; a read-only profile has none.
        if (sidecarCommand) {
            registerSidecarCommands(context, {
                editCommandId: input.commands.sidecarEdit,
                sendCommandId: input.commands.sidecarSend,
                opNamespace: input.key,
                settingsNamespace: input.settingsNamespace,
                sidecarCommandSettingKey: sidecarCommand.settingKey,
                sidecarCommandDefault: sidecarCommand.commandDefault,
                sourceFileExtension: primarySourceExtension,
                sourceFileExtensions: sourceExtensions
            });
            const analysisPathsSettingKey = nonBlank(input.pythonAnalysisPathsSettingKey);
            if (analysisPathsSettingKey) {
                registerPythonAnalysisPaths(context, {
                    displayName: input.displayName,
                    customEditorViewType: input.customEditorViewType,
                    settingsNamespace: input.settingsNamespace,
                    settingKey: analysisPathsSettingKey,
                    sidecarOperationPrefix: input.sidecarOperationPrefix,
                    acceptedOperationPrefixes: input.acceptedOperationPrefixes,
                    sidecarCommand: resolveSidecarCommand
                });
            }
        }
        registerNewSourceFileCommand(context, input.commands.createNewContainer, input.customEditorViewType, {
            label: input.newContainer.label,
            decorator: input.newContainer.decorator,
            importLine: input.newContainer.importLine,
            template: input.newContainer.template,
            sourceExtension: primarySourceExtension,
            identifierNoun: input.identifierNoun
        });
        // Both commands self-register on `context.subscriptions`; the returned
        // disposable is a harmless no-op the platform additionally tracks.
        return { dispose: () => undefined };
    };

    // The product's own host code runs its CLI as a run does (`cli-invocation.ts`),
    // where the CLI runs at all: a CLI without `run` is not one to start.
    const runCliOfProfile = runs
        ? (file: vscode.Uri, args: readonly string[], options?: { timeoutMs?: number }): Promise<CliRunResult> =>
            runCli(runtimeConfig, file, args, options)
        : undefined;

    const profile = {
        key: input.key,
        displayName: input.displayName,
        settingsNamespace: input.settingsNamespace,
        customEditorViewType: input.customEditorViewType,
        glspClientId: input.glspClientId,
        glspClientName: input.glspClientName,
        commands: input.commands,
        // The extensions this builder already knows, handed to the platform so
        // its open/rename commands and file watchers filter on them — and so the
        // "please open a ... file" warnings name them. Without this the platform
        // falls back to accepting anything, which is the right default for a
        // profile that cannot say, and the wrong one for a builder that can.
        sourceExtensions,
        // A projection creates nothing, whatever the input says.
        supportsElementCreation: readOnly ? false : input.supportsElementCreation,
        operationKinds: input.operationKinds,
        clientBehavior: {
            ...input.clientBehavior,
            // The panel names a node's kind in the words the product's
            // create-node prompts use (an actor, a module, a task).
            kindLabels: input.clientBehavior?.kindLabels ?? kindLabelsOf(input.createNodeStrings),
            ...(runs && input.cliResumeArgs ? { resumeAtStep: true } : {})
        },
        clientStylesheets: input.clientStylesheets,
        clientAssets: input.clientAssets,
        // Read-only, the server registers no writing operation handler at all
        // (the platform's own guard on `'read-only'`), so no create-node flow
        // and no capability probe can ever run.
        edits: readOnly
            ? ('read-only' as const)
            : { operationModules: createSidecarOperationModules(runtimeConfig) satisfies DiagramOperationModule[] },
        modelSource: () => createSidecarModelSource(runtimeConfig),
        serverModules: [createSidecarServerModule(runtimeConfig)],
        storageOptions: {
            settingsNamespace: input.settingsNamespace,
            operationPrefix: input.sidecarOperationPrefix,
            entityPaletteItems: input.entityPaletteItems,
            nodeFamilies: input.nodeFamilies,
            nodeList: input.nodeList,
            nodePictures: input.nodePictures,
            nodePictureBase: input.nodePictureBase ?? ((input.nodePictures?.length ?? 0) > 0 ? runPictureBase : undefined),
            nestedNavigation: input.clientBehavior?.nestedNavigation,
            defaultLayout: input.defaultLayout,
            toggleLayout: input.toggleLayout,
            headerWrap: input.headerWrap,
            keepLayoutRecord: input.keepLayoutRecord,
            readOnlyParameters: input.readOnlyParameters,
            runOutputDirSettingKey: input.runOutputDirSettingKey,
            runOutputBase: input.runOutputBase
        },
        watch: { globs: input.watchGlobs ?? sourceExtensions.map(ext => `**/*${ext}`) },
        // No provider at all for a product that resolves nothing itself: the
        // platform then navigates straight to the referenced target.
        navigation: input.navigation === 'python' ? createPythonNavigationProvider() : undefined,
        canOpenSource,
        // The same answer, asked of each open file, for the buttons that
        // open the diagram (`resourcePath in <key>.diagramSources`).
        sourceMarker: openabilityPredicate,
        editBackend,
        // Sidecar-backed products ship the in-host GLSP-MCP server on; the
        // per-user rollback lever is the `dialogram.chat.useGlspMcp` setting
        // (read per-turn in ChatRuntime), so no setting is read here.
        mcp: { enabled: true },
        elkServer: input.elkServer,
        chat: {
            fullName: input.chat.fullName,
            skill: input.chat.skill,
            nodeCommands: input.chat.nodeCommands,
            // Read-only sidecar-registry tools bridged to GLSP-MCP by the platform adapter.
            tools: chatTools,
            // What the agent receives the file as; plain text unless the product says.
            sourceMimeType: input.chat.sourceMimeType ?? 'text/plain',
            ...sourceContextConfig,
            // The ACP connector: the setting the chat and the property panel
            // read. Without it the chat keeps its opencode default.
            acpConnector: input.acpConnectorSettingKey && input.acpConnectorFiles
                ? { settingKey: input.acpConnectorSettingKey, files: input.acpConnectorFiles }
                : undefined,
            agentStart: input.chat.agentStart
        },
        runDriver,
        ...(input.openTargetOf ? { openTargetOf: input.openTargetOf } : {}),
        statusSource: input.statusSource ? createCliStatusSource(input.statusSource, runtimeConfig) : undefined,
        newSourceFile,
        /**
         * Run the product's CLI for `file` with `args`, started exactly as a
         * run of the file starts it, stopped at the deadline
         * (`options.timeoutMs`, else the graph-load deadline): on POSIX with
         * all it started, on Windows the CLI alone. Never throws. Absent when
         * the CLI runs no diagram (`cliRuns: false`).
         */
        runCli: runCliOfProfile
    };
    // Brand: assembled inside the platform bundle — DI fields may round-trip the API.
    Object.defineProperty(profile, Symbol.for('dialogram.platformAssembledProfile'), {
        value: true,
        enumerable: false
    });
    return profile;
}


/**
 * The chat tool that resumes a failed run once the agent's fix is in. It asks
 * the person first, in the chat (the run driver's `resumeFailedRun`); the agent learns the
 * answer, and the run's outcome shows on the diagram.
 */
/** The chat tool that runs the workflow the way the diagram's Run does (see `CliRunDriver.runFromChat`). */
export function runWorkflowTool(runWorkflowCommandId: string, options: { takesInputs?: boolean } = {}): RegistryChatTool {
    const takesInputs = options.takesInputs !== false;
    return {
        name: RUN_TOOL,
        description:
            'Run the workflow of this file the way the diagram\'s Run button does: its nodes light up on the diagram as they fire, '
            + "and its log shows in the chat's Run tab. Use it instead of running the CLI in a shell, which shows nowhere. "
            + (takesInputs ? 'Pass a value for each workflow input in `inputs` (the result names any missing; ask the user for values you do not know). ' : '')
            + 'The call waits for the run to end, up to `waitSeconds` (default 60), and says how it ended and which files hold its outputs; '
            + 'called again while that run is going, it waits for it instead of starting another.',
        inputSchema: {
            type: 'object',
            properties: {
                workflow: { type: 'string', description: 'The workflow to run, when the file defines several. Default: the one the diagram shows.' },
                ...(takesInputs ? {
                    inputs: {
                        type: 'object',
                        additionalProperties: { type: 'string' },
                        description: 'A value for each workflow input, by name: text as it is, a number as digits, a File as a path. "" gives an input no token.'
                    }
                } : {}),
                waitSeconds: { type: 'number', description: 'How long to wait for the run to end, in seconds (0 to 600). Default 60.' }
            }
        },
        // It starts processes (and an agent node's model calls): never on the
        // auto-approved read-only bridge.
        mutates: true,
        handler: async (file, args) => {
            const result = await vscode.commands.executeCommand<string>(runFromChatCommandId(runWorkflowCommandId), {
                file,
                workflowName: typeof args.workflow === 'string' ? args.workflow : undefined,
                inputs: args.inputs && typeof args.inputs === 'object' ? args.inputs : undefined,
                waitSeconds: typeof args.waitSeconds === 'number' ? args.waitSeconds : undefined
            });
            return typeof result === 'string' ? result : 'The run could not be started.';
        }
    };
}

export function resumeFailedRunTool(runWorkflowCommandId: string): RegistryChatTool {
    return {
        name: RESUME_TOOL,
        description:
            'After fixing the cause of a failed workflow run, offer the user to resume that run: from where it failed, '
            + 'with what ran before the failure replayed rather than run again, or from its start where the run left no step to resume at. '
            + 'The user is asked to confirm in this chat (do not ask them yourself first), in words that say which of the two it is. '
            + 'Call it once the fix is applied to the files -- not before, and not to start a new run.',
        inputSchema: { type: 'object', properties: {} },
        handler: async (file) => {
            const result = await vscode.commands.executeCommand<string>(
                resumeFailedRunCommandId(runWorkflowCommandId),
                { file }
            );
            return typeof result === 'string' ? result : 'The resume could not be offered.';
        }
    };
}
