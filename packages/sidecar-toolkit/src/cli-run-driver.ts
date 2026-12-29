/**
 * CLI run driver. Owns the configured `run`/`stop` commands, the 400ms
 * live-overlay file polling, and the read-only SSE agent stream.
 *
 * Seams (the driver never touches the GLSP connector, editor provider, or the
 * profile object directly):
 *  - refresh dispatch → {@link CliRunDriverHost.requestRefresh} (core builds the
 *    exact `RequestModelAction` and dispatches under the `refresh-during-run-*` /
 *    `refresh-agent-ctx-*` request ids the diagram-server matches on);
 *  - live SSE events → {@link CliRunDriverHost.overlay} (`ExecutionOverlaySink`);
 *  - profile values → {@link CliRunDriverConfig};
 *  - agent-tool overrides → owned by the driver: the `setAgentToolConfig` /
 *    `getAgentToolConfig` commands (ids from {@link CliRunDriverConfig.agentToolConfigCommands})
 *    mutate an in-memory map persisted through {@link CliRunDriverConfig.overrideState}
 *    (a memento-backed accessor the adapter builds from `context.workspaceState`),
 *    and the run command consumes the same map when building the CLI args.
 *
 * Drop+replay contract: the pre-extraction flush consulted the editor provider's
 * `getClientIdForDocumentUri` and retained batches for closed diagrams. The
 * driver cannot see the editor provider, so it publishes every batch to the
 * overlay sink unconditionally; the core host bridge drops events for a diagram
 * that is not open. This is lossless because `RunEventStreamClient` issues a
 * cursorless request to the run's SSE `/events` endpoint on every (re)connect,
 * so the server replays full history on initial connect and on connection
 * loss. NOTE: a webview reopened mid-run does NOT re-trigger an SSE connect,
 * so it may miss interim events until the stream reconnects — accepted; the
 * headline case (run started before the diagram opens) is fully covered.
 */
import * as vscode from 'vscode';
import { noCliCommandMessage, resolveCliInvocation } from './cli-invocation.js';
import { cliProcessEnv, shownVariableValue, type CliFolderListVariable } from './server/sidecar-runtime-config.js';
import { fileExists } from './server/source-files';
import * as cp from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, unlinkSync } from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as readline from 'node:readline';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { compactRunStops, parseRunStops, RUN_STOP_EVENT_TYPE, RUN_STOPS_FILE, RUN_STOPS_MAX_BYTES, runStopLine, type ExecutionOverlaySink, type RunStopEvent, type RunStopRecord } from '@dialogram/shared';
import { runOutputFolders } from '@dialogram/diagram-server/server/run-output-folder';
import { sameFile, sameFileSync } from '@dialogram/diagram-server/server/same-file';
import { oneLine, productResumeHow, resumeStepFor, type ResumeAnswer, type ResumeHow, type ResumeQuestion, type ResumeWay } from './resume-at-step.js';
import { newRunId } from './run-id.js';
import { appendTail, failureHeadline, failureWhere, fixTask, type FixResume, type FixTask, type RunFailure } from './run-failure.js';
import {
    endOfASignalledRun,
    requestWorkflowStop,
    requestWorkflowStopByStages,
    sayToRunOutput,
    spawnWorkflowProcess,
    stopsByStages,
    stopStagesFault,
    type WorkflowCliInvocation,
    type WorkflowStopStages
} from './process-control.js';
import { probeStream, RunStreamForwarder } from './run-stream-forwarder.js';
import { streamLogKind } from './run-event-stream-client.js';

/**
 * The key of the arguments code of the extension host gives one run of the
 * run command, as a person asked at that moment (a notification's button): a list of strings,
 * put at the end of the command line, after the driver's own arguments and
 * the product's (`cliRunArgs`, `cliResumeArgs`), for that run only.
 *
 * It is a symbol, not a name, so that no message can carry it: whatever
 * reaches the run command as JSON (a diagram webview's command bridge, a
 * viewer's command and its arguments, a command link) has string keys only.
 * Only code of the extension host can set it (`Symbol.for` is the process's
 * registry, so any code there can, and gains nothing it did not have):
 *
 * ```ts
 * vscode.commands.executeCommand(runCommandId, { sourceUri, [RUN_EXTRA_ARGS]: ['--flag'] });
 * ```
 *
 * `Symbol.for`, so that a product bundle with a copy of its own of this
 * module, or none, names the same key.
 */
export const RUN_EXTRA_ARGS: unique symbol = Symbol.for('dialogram.runWorkflow.extraArgs') as typeof RUN_EXTRA_ARGS;

/** What the run command takes. */
export type RunWorkflowArgs = {
    sourceUri?: string;
    workflowName?: string;
    namespaceName?: string;
    /** Resume the run in this directory instead of starting a new one. */
    resumeFrom?: string;
    /** With `resumeFrom`: the step of its queue trace to resume at. */
    atStep?: number;
    /** With `resumeFrom`: resume at the step before this node's last firing. */
    resumeAtActor?: string;
    /** With `resumeFrom`: resume at its last completed step -- where it failed. */
    resumeAtLastStep?: boolean;
    /** Values for the workflow's inputs, as the person would type them; an input
     *  named here is not asked for. An empty value gives that input no token. */
    inputs?: Record<string, string>;
    /** Ask for the inputs `inputs` leaves out (default true). A caller that
     *  cannot wait on a person (the chat's tool) passes false: those inputs get no token. */
    askInputs?: boolean;
    /** The plan its caller already made (the chat's run checks the inputs against it), so the
     *  file is not planned twice. */
    planned?: PlannedRun;
    /** Arguments for this run only: see {@link RUN_EXTRA_ARGS}. */
    [RUN_EXTRA_ARGS]?: readonly string[];
};

/**
 * What a product is asked once before a run's process starts
 * (`CliRunDriverConfig.beforeRun`): the run as it is about to start, for
 * every door (the header's Run, the chat's run tool, a resume).
 */
export type BeforeRunQuestion = {
    /** Which door asked for the run ({@link RunDoor}). */
    door: RunDoor;
    /** The workflow's file, as a path. */
    file: string;
    workflowName?: string;
    namespaceName?: string;
    /** The run folder a resume continues, or undefined for a new run. */
    resumeFrom?: string;
    /** The run's arguments as they will be given to the CLI, without its prefix: the
     *  driver's, the product's own (`cliRunArgs`, `cliResumeArgs`) and this run's alone. */
    args: readonly string[];
    /**
     * What starts the same run again through the run command
     * (`runWorkflowCommandId`): its file, workflow, inputs as given, resume and
     * arguments for one run. A product that stops a run to do something first
     * (a download) starts it with this once that is done; that run is asked
     * again, by the door `product` or `stepper` its arguments make it.
     */
    again: RunWorkflowArgs;
    /**
     * Aborted when the wait before the run ends without the product: Stop
     * pressed, the diagram that asked closed, the window closed. The run is
     * then not started and an answer after it is not read; what the product
     * started meanwhile (a download) is its own to say.
     */
    signal: AbortSignal;
};

/**
 * The door a run was asked for by: `run` the run command (the header's Run,
 * the command palette), `chat` the chat's `run_workflow` tool, `end-resume`
 * Resume of a stopped run's notice, `chat-resume` the chat's resume of a
 * failed run once its fix is in, `stepper` the run command resuming a run
 * (the stepper's resume, a node's Rerun from Here), `product` the run command
 * given arguments for one run by the product's own code (`RUN_EXTRA_ARGS`).
 * A door of the chat (`chat`, `chat-resume`) is a tool call that waits for
 * the answer within its own bound (`run_workflow`'s `waitSeconds`, from the
 * call): a product answers it without waiting for a download.
 */
export type RunDoor = 'run' | 'chat' | 'end-resume' | 'chat-resume' | 'stepper' | 'product';

/**
 * A product's answer before a run: `go`, with arguments added for this run
 * only (put before the person's own, which come last), or not: no process
 * is started, no run is recorded and nothing of a failed run is said. The
 * product has said its own thing to the person already; `said` is what the
 * output and the chat's run tool are told of why the run did not start.
 */
export type BeforeRunAnswer =
    | { go: true; args?: readonly string[] }
    | { go: false; said?: string };

/** A run that failed, as a product is asked for its words (`CliRunDriverConfig.runFailed`). */
export type FailedRun = {
    /** The workflow's file, as a path. */
    file: string;
    workflowName?: string;
    /** The run's folder, where it made one. */
    runDir?: string;
    /** What the platform says of the failure where the product says nothing. */
    headline: string;
    exitCode: number;
};

/**
 * What a product says of a failed run in the platform's place: the message,
 * and buttons of its own. The platform's (Fix with AI, Show Output) follow
 * them.
 */
export type RunFailureSaid = {
    message: string;
    actions?: ReadonlyArray<{ label: string; run: () => unknown }>;
};

/** How long a product is waited for before the platform says a failure in its own words. */
export const RUN_FAILED_ANSWER_MS = 15_000;

/**
 * The run command's result where it failed and the person has been told so
 * already, by a notification of the driver's. One failure, one message: who
 * called the command shows an `error` only where it is not `told`.
 */
function toldError(error: string): { error: string; told: true } {
    return { error, told: true };
}

/**
 * The arguments `args` gives its run alone, and what the output says of what
 * was given and not taken. A list of strings is taken as it is, an empty
 * string too (it may be a flag's value, and leaving it out would shift the
 * next); anything else is not taken, and the run starts without it. A field
 * named `extraArgs` is never taken: it could have come from a message.
 */
export function oneRunArgsOf(args: unknown): { args: string[]; said?: string } {
    if (!args || typeof args !== 'object') {
        return { args: [] };
    }
    const given = (args as { [RUN_EXTRA_ARGS]?: unknown })[RUN_EXTRA_ARGS];
    const named = Object.prototype.hasOwnProperty.call(args, 'extraArgs');
    if (given === undefined) {
        return named
            ? { args: [], said: 'A field named extraArgs was given to the run and is ignored: arguments for one run are taken only under the run command\'s own key (RUN_EXTRA_ARGS), which no message can carry.' }
            : { args: [] };
    }
    if (!Array.isArray(given) || !given.every(arg => typeof arg === 'string')) {
        return { args: [], said: `The arguments given for this run only are ignored: they are not a list of strings (${describeValue(given)}). The run starts without them.` };
    }
    return { args: [...given] };
}

/** A flag's name: `--out-dir` of `--out-dir` and of `--out-dir=x`. */
function flagName(arg: string): string {
    const at = arg.indexOf('=');
    return at > 0 ? arg.slice(0, at) : arg;
}

/** A value, in a few words, for a line of the output. */
function describeValue(value: unknown): string {
    if (Array.isArray(value)) {
        const odd = value.find(item => typeof item !== 'string');
        return `a list with ${odd === null ? 'null' : typeof odd} in it`;
    }
    return value === null ? 'null' : `a ${typeof value}`;
}

/**
 * Where `args` give the id `id`: the flag before it (`--run-id <id>`, two
 * arguments) or the flag it follows after an `=` (`--run-id=<id>`, one).
 */
function idFlagIn(args: readonly string[], id: string): { flag: string; index: number; count: number } | undefined {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === id && i > 0) {
            return { flag: args[i - 1], index: i - 1, count: 2 };
        }
        if (args[i].endsWith(`=${id}`) && args[i].length > id.length + 1) {
            return { flag: args[i].slice(0, -(id.length + 1)), index: i, count: 1 };
        }
    }
    return undefined;
}

/** The id `args` give by `flag`, as `<flag> <id>` or `<flag>=<id>`: the last, as a command line's parser takes it. */
function idGivenBy(args: readonly string[], flag: string): string | undefined {
    let id: string | undefined;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === flag && i + 1 < args.length) {
            id = args[i + 1];
            i++;
        } else if (args[i].startsWith(`${flag}=`)) {
            id = args[i].slice(flag.length + 1);
        }
    }
    return id !== undefined && id !== '' ? id : undefined;
}

/** What a run of a file needs to know before it starts, from the plan the diagram is drawn from. */
export interface PlannedRun {
    /** The workflow the plan shows for the file: what a run of the diagram runs. */
    workflowName?: string;
    /** Its inputs, each a value the run asks for. */
    inputs: Array<{ name: string; type?: string }>;
}

/** A new run of a file, as a product whose CLI has a `run` of its own reads
 *  it ({@link CliRunDriverConfig.cliRunArgs}). */
export interface CliRunRequest {
    /** The file run, a path. */
    file: string;
    /** Where runs go: the product's run-output setting, resolved. */
    outDir: string;
    /** The workflow its caller or the plan names. */
    workflowName?: string;
    /** The namespace its caller names. */
    namespaceName?: string;
    /** Each input given a value, as typed, with the type the plan gives it. */
    inputs: Array<{ name: string; value: string; type?: string }>;
    /**
     * The id the run is to take (`run-id.ts`), new for each run, a resumed
     * one included. A command line that names it, as an argument of its own or
     * after an `=`, gives the run that id: the tool is then to write it as the
     * `runId` of its live files and of the run's entry in its run log. Where
     * the person's arguments for this run give an id by the same flag, theirs
     * is the run's and this one is taken off the line. A command line that
     * does not name it leaves the driver to learn the id from the run's live
     * files, where another run of the same file started just after can be
     * taken for it.
     */
    runId: string;
}

/** The plan's run of a file: its workflow (the graph's id, `wf:<name>`) and its root inputs. */
export function plannedRunOf(graph: unknown): PlannedRun | undefined {
    const g = graph as { id?: unknown; nodes?: Array<{ kind?: string; label?: string; scope?: string; ports?: Array<{ name?: string; type?: string }> }>; subgraphs?: Array<{ id?: string; kind?: string }> } | undefined;
    if (!g || typeof g !== 'object' || !Array.isArray(g.nodes)) {
        return undefined;
    }
    const root = g.subgraphs?.find(scope => scope.kind === 'root')?.id;
    const inputs = g.nodes
        .filter(node => node.kind === 'wf-input' && (!root || !node.scope || node.scope === root))
        .map(node => ({ name: String(node.ports?.[0]?.name ?? node.label ?? ''), type: node.ports?.[0]?.type }))
        .filter(input => input.name !== '');
    const id = typeof g.id === 'string' ? g.id.replace(/^wf:/, '').trim() : '';
    return { ...(id ? { workflowName: id } : {}), inputs };
}

/** An input's value as `--input` takes it: text stays text even when it reads as a number. */
export function runInputValue(value: string, type: string | undefined): string {
    const bare = (type ?? '').trim();
    if ((bare === 'str' || bare === 'string') && !value.startsWith('"')) {
        return JSON.stringify(value);
    }
    return value;
}

/** The command the chat's `run_workflow` tool runs (see `CliRunDriver.runFromChat`). */
export function runFromChatCommandId(runWorkflowCommandId: string): string {
    return `${runWorkflowCommandId}.fromChat`;
}

/**
 * How a run that ended is resumed, as its product answers (`ResumeHow`, the
 * platform's own rule where it gives none), and what the platform read of
 * its queue trace: the trace's last step (`picked`), or none, and then
 * why (`noStep`, `why`: the trace's own words, which the platform's own
 * rule says where the run is not resumed).
 */
interface Resumption {
    how: ResumeHow;
    picked?: number;
    noStep?: boolean;
    why?: string;
}

/**
 * Where the resume `r` of a run that `ended` starts, in the platform's words:
 * "from where it stopped" (or failed) at the trace's last step, "at step N"
 * at an earlier one, "from its start". Undefined for a resume by the
 * product's tool, of which the platform says nothing of its own, and for
 * none.
 */
function resumeWords(r: Resumption, ended: 'stopped' | 'failed' | 'ended'): string | undefined {
    switch (r.how.resume) {
        case 'at-step':
            return r.how.step === r.picked ? `from where it ${ended}` : `at step ${r.how.step}`;
        case 'from-start':
            return 'from its start';
        default:
            return undefined;
    }
}

/** Whether `r` is a resume the person may be offered. */
function offers(r: Resumption | undefined): boolean {
    return r !== undefined && r.how.resume !== 'none';
}

/** Whether two answers are the same resume: the same way, and for `at-step` the same step. */
function sameResume(a: ResumeHow, b: ResumeHow): boolean {
    return a.resume === b.resume && (a.resume !== 'at-step' || b.resume !== 'at-step' || a.step === b.step);
}

/** The fix's resume, as its task says it (`fixTask`). */
function fixResume(r: Resumption): FixResume {
    const how = r.how;
    const line = how.line !== undefined ? { line: how.line } : {};
    return how.resume === 'at-step'
        ? (how.step === r.picked ? { way: 'where-it-failed', ...line } : { way: 'at-step', step: how.step, ...line })
        : how.resume === 'from-start' ? { way: 'from-start', ...(r.noStep ? { noStep: true } : {}), ...line } : { way: 'by-tool', ...line };
}

/** The product's line of an answer it gave, if it gave one. */
function productLine(r: Resumption | undefined): string | undefined {
    return r && !r.how.own ? r.how.line : undefined;
}

/**
 * The product's line where a model reads it (the chat tool's replies, the
 * chat's question, a refused resume's error), said as the runtime's, as the
 * fix's task says it (`fixTask`), so that it does not read as the platform's
 * own sentence. Empty where there is no line; else it begins with a space.
 */
function saidByTheRuntime(line: string | undefined): string {
    return line ? ` What the runtime says of the resume: ${line}` : '';
}

/**
 * Where a resume was offered, for the output's line when the resume done at
 * the press is another: when the run ended (Resume of a stopped run), or in
 * the chat's question (the chat's resume of a failed run).
 */
type OfferedAt = 'end' | 'chat';

/** The resume done at a press: its answer and the step the trace gave, if any. */
interface DoneResume {
    how?: ResumeHow;
    picked?: number;
}

/**
 * How a run ended, for a caller waiting on it, with how it is resumed
 * (`resumes`) where the platform asked.
 */
type RunEnd =
    | { kind: 'clean'; runDir?: string }
    | {
        kind: 'failed'; headline: string; runDir?: string; resumes?: Resumption; noRecord?: boolean;
        /** `refused`: a resume the runtime refused, which made no run (`refusedResume`);
         *  `not-started`: a process that could not be started (`processNotStarted`).
         *  Either way there is nothing to fix and nothing to resume. */
        cause?: 'refused' | 'not-started';
    }
    | { kind: 'stopped'; runDir?: string; resumes?: Resumption; noRecord?: boolean };

/**
 * What the person is told when a run, or the resume of the run in
 * `args.resumeFrom`, could not be started because something on its way
 * threw (a product's arguments, its output folder, the CLI's resolution):
 * the error's first line, made one line as a product's line is.
 */
function couldNotStart(args: RunWorkflowArgs | undefined, error: unknown): string {
    let why: string | undefined;
    try {
        const text = error instanceof Error ? error.message : String(error);
        const first = String(text).split(/\r\n|[\n\r\u0085\u2028\u2029]/).find(line => line.trim() !== '');
        why = first === undefined ? undefined : oneLine(first)?.trim();
    } catch {
        why = undefined;
    }
    const reason = why || 'no reason was given';
    const resumeFrom = typeof args?.resumeFrom === 'string' && args.resumeFrom.trim() ? args.resumeFrom.trim() : undefined;
    if (resumeFrom) {
        return `The run in ${resumeFrom} could not be resumed: ${reason}`;
    }
    const name = typeof args?.workflowName === 'string' && args.workflowName.trim() ? args.workflowName.trim() : undefined;
    return `The run${name ? ` of ${name}` : ''} could not be started: ${reason}`;
}

/**
 * What the person is told when the runtime refused the resume of the run in
 * `resumeFrom`: its process started, ended by itself (no signal) with an exit
 * code other than 0, and made no run (`madeRunFolder`). The reason
 * is the runtime's last line of its error output, made one line and cut as a
 * product's line is (`oneLine`), or, where it said nothing, its exit code.
 */
export function refusedResume(resumeFrom: string, stderrTail: string, exitCode: number): string {
    const last = stderrTail.split(/\r\n|[\n\r\u0085\u2028\u2029]/).reverse().map(line => oneLine(line)?.trim()).find(line => !!line);
    return `The run in ${resumeFrom} could not be resumed: ${last ?? `its process ended with exit code ${exitCode} and said nothing.`}`;
}

/** `text` ended as a sentence, so that another can follow it: a full stop where it has no end of its own. */
function asSentence(text: string): string {
    const kept = text.trimEnd();
    return /[.!?\u2026]$/.test(kept) ? kept : `${kept}.`;
}

/**
 * What the person is told when the process of a run, or of the resume of the
 * run in `args.resumeFrom`, could not be started (its program missing, not
 * allowed to run): the system's reason. Never said as a resume the runtime
 * refused: no runtime ran.
 */
export function processNotStarted(args: RunWorkflowArgs | undefined, error: unknown): string {
    let reason: string | undefined;
    try {
        const text = error instanceof Error ? error.message : String(error);
        const first = String(text).split(/\r\n|[\n\r\u0085\u2028\u2029]/).find(line => line.trim() !== '');
        reason = first === undefined ? undefined : oneLine(first)?.trim();
    } catch {
        reason = undefined;
    }
    const why = `its program could not be run (${reason || 'the system gave no reason'}).`;
    const resumeFrom = typeof args?.resumeFrom === 'string' && args.resumeFrom.trim() ? args.resumeFrom.trim() : undefined;
    if (resumeFrom) {
        return `The run in ${resumeFrom} could not be resumed: ${why}`;
    }
    const name = typeof args?.workflowName === 'string' && args.workflowName.trim() ? args.workflowName.trim() : undefined;
    return `The run${name ? ` of ${name}` : ''} could not be started: ${why}`;
}

/**
 * The folders in the run root `root`, by name, or `undefined` where there is
 * no such folder to read.
 */
async function runFoldersIn(root: string): Promise<Set<string> | undefined> {
    try {
        const entries = await fs.readdir(root, { withFileTypes: true });
        return new Set(entries.filter(entry => entry.isDirectory()).map(entry => entry.name));
    } catch {
        return undefined;
    }
}

/**
 * The folder a run made in the run root `root` since `before` was read, only
 * where it can be that run's and no other's: the new folder named by the id
 * its command line gave it (`runId`), or, with no such id, the one new folder.
 * Two runs can write into one root at once (two files of one folder, a shared
 * output folder), so the folder written last is no answer. `unsure` where new
 * folders appeared and none of them can be told to be this run's: nothing is
 * then taken as its run, and it is not said to have made none. `knowable`
 * where the platform can know whether a run was made there: the root was
 * there before or after (a run log is in it).
 */
export async function madeRunFolder(
    root: string,
    before: Set<string> | undefined,
    runId?: string
): Promise<{ knowable: boolean; folder?: string; unsure?: true }> {
    const after = await runFoldersIn(root);
    const knowable = before !== undefined || after !== undefined;
    const made = [...(after ?? [])].filter(name => !before?.has(name));
    if (runId !== undefined) {
        return made.includes(runId) ? { knowable, folder: path.join(root, runId) } : { knowable };
    }
    if (made.length === 0) {
        return { knowable };
    }
    return made.length === 1 ? { knowable, folder: path.join(root, made[0]) } : { knowable, unsure: true };
}

/** What the chat's `run_workflow` tool passes: the file, and optionally the workflow, its inputs and how long to wait. */
export interface RunFromChatArgs {
    file?: string;
    workflowName?: string;
    inputs?: Record<string, unknown>;
    waitSeconds?: number;
}

/** The command the chat's `resume_failed_run` tool runs (see `CliRunDriver.resumeFailedRun`). */
export function resumeFailedRunCommandId(runWorkflowCommandId: string): string {
    return `${runWorkflowCommandId}.resumeFailed`;
}

/**
 * Per-entity agent tool-calling settings, keyed by entity instance name.
 * Persisted (via {@link CliRunDriverConfig.overrideState}) so it survives VS
 * Code restarts.
 */
export type AgentToolEntitySettings = {
    enabled: boolean;
    auth: 'deny-all' | 'allow-all' | 'policy';
};

type RunLogEntry = {
    runId?: string;
    workflowName?: string;
    sourcePath?: string;
    startedAt?: string;
    finishedAt?: string;
    outDir?: string;
    /** False where the run left no record in its folder, the line holding what the record would have said. */
    recordWritten?: unknown;
    /** What the record would have said of the run's error, on a line whose run left no record. */
    error?: unknown;
};

/** A run's failure as its record's error (or its run log line's, where it left no record) says it. */
function failureOf(error: any): RunFailure | undefined {
    if (!error || typeof error !== 'object') {
        return undefined;
    }
    return {
        ...(typeof error.message === 'string' ? { message: error.message } : {}),
        ...(typeof error.entityInstanceName === 'string' ? { entityInstanceName: error.entityInstanceName } : {}),
        ...(Array.isArray(error.entityInstancePath)
            ? { entityInstancePath: error.entityInstancePath.filter((p: unknown): p is string => typeof p === 'string') }
            : {})
    };
}

/**
 * Where a run's records are, as the chat tool tells the model: in its folder,
 * or, for a run that left no record, that it left none and where its folder is.
 */
function recordsAre(runDir: string, noRecord: boolean | undefined): string {
    return noRecord ? `It left no record, only its line in the run log; its folder is ${runDir}` : `Its records are in ${runDir}`;
}

/**
 * The output's line for a run whose log line says it left no record in its
 * folder (`runDir`), in place of the line that says where its records are;
 * `then` ends it (`.`, or where it can be resumed).
 */
function noRecordLine(ended: 'stopped' | 'failed', runDir: string, then: string): string {
    return `[wf-lang] The ${ended} run left no record in ${runDir}, only its line in the run log${then}`;
}

/** The files a run keeps while it runs, each naming the run's id: gone once the run has ended. */
const LIVE_FILES = ['run.wf-viewer.live.json', 'run.wf-agent-context.live.json', 'run.wf-stream.live.json', 'run.wf-context.live.json'];
/** The live file that says when the run started, from which the driver learns its run's id. */
const LIVE_START_FILE = 'run.wf-viewer.live.json';
/** How often the driver looks for its run's id while it does not have it. */
const RUN_ID_POLL_MS = 250;

/** How long an answer to a press of Stop, or to a start, stays on screen: a notification that then closes. */
const ANSWER_MS = 6000;

/** What a record of a run's stop says: a stop, the id of a stop recorded before it, or that the run was not stopped after all. */
type RecordKind = 'stop' | 'id' | 'notStopped';

type ActiveWorkflowRun = {
    sourceUri: vscode.Uri;
    workflowName?: string;
    startedAtMs: number;
    /** Where the run writes its runs (`--out-dir`): where the platform records its stop. */
    outDir: string;
    /** The run's command line names `outDir`: the folder is the run's to make, and the record may make it first. */
    namesOutDir: boolean;
    /** When the platform recorded the run's stop (`RUN_STOPS_FILE`). */
    stopRecordedAtMs?: number;
    /**
     * The run's id, once a file of the run has carried it (`learnRunId`): the
     * id its command line gave it (`givenRunId`), read in its live file or
     * its run log's entry; for a command line that gives none, or a tool that
     * wrote another in place of the one given, the id of the live file of a
     * run of this file that started at or after the driver started this one.
     * The records name it; only the files that name it are the run's.
     */
    runId?: string;
    /** The id the run's command line gives it (`CliRunRequest.runId`, or the person's own for this run). */
    givenRunId?: string;
    /**
     * For a run given an id: the id of the first live file of a run of this
     * file that started at or after the driver started this one and named
     * another id. The run's own id, where its tool never wrote the one given,
     * once the run has ended with no file that names that one.
     */
    otherRunId?: { runId: string; workflowName?: string };
    /** The workflow the run's live file names. */
    liveWorkflowName?: string;
    /** The id the run's records have named. */
    recordedRunId?: string;
    /** The writes of the run's records, one after the other. */
    records?: Promise<void>;
    /** Looks for the run's id until it has it. */
    idTimer?: ReturnType<typeof setInterval>;
    child: cp.ChildProcessWithoutNullStreams;
    output: vscode.OutputChannel;
    stopRequested: boolean;
    /** The presses of Stop a stop by stages has sent a signal for (`process-control.ts`). */
    stopPresses?: number;
    lastStopPressAtMs?: number;
    stopSignalsSent?: NodeJS.Signals[];
    /** The output has said why this run is not stopped by the product's stages. */
    stagesFallbackSaid?: boolean;
    /** Says a word on the run's progress notification, after its title. */
    say?: (message: string) => void;
};

/** Profile-derived values the run machinery reads (all the configured settings
 *  keys, the settings namespace, the custom-editor viewType, and the
 *  two command ids the driver registers). */
export interface CliRunDriverConfig {
    settingsNamespace: string;
    customEditorViewType: string;
    cliCommandSettingKey: string;
    cliCommandDefault: string;
    cliPythonModule?: string;
    /** Variables a run is given from the product's settings (`CliFolderListVariable`). */
    cliEnvironment?: readonly CliFolderListVariable[];
    /** The setting naming more variables a run is given, each with its value (`resolveVariablesSetting`). */
    cliVariablesSettingKey?: string;
    runOutputDirSettingKey: string;
    /** The folder a relative run-output setting is read from (diagram-server
     *  `run-output-folder.ts`). Absent, the file's own folder. */
    runOutputBase?: (file: string) => string;
    /** What an open of an output opens in its place (`SidecarDiagramProfileInput.openTargetOf`):
     *  a folder output is listed in a finished run's summary as the file it names. */
    openTargetOf?: (uri: string) => Promise<string | undefined>;
    /** Asked once before each run's process starts (`SidecarDiagramProfileInput.beforeRun`). */
    beforeRun?: (question: BeforeRunQuestion) => Promise<BeforeRunAnswer>;
    /** A product's own words for a run that failed, in the platform's one message (`SidecarDiagramProfileInput.runFailed`). */
    runFailed?: (run: FailedRun) => Promise<RunFailureSaid | undefined>;
    liveExecutionGlowSettingKey: string;
    agentToolsSettingKey: string;
    agentToolAuthSettingKey: string;
    agentToolPolicySettingKey: string;
    agentToolTimeoutMsSettingKey: string;
    agentToolRegistrySettingKey: string;
    agentMcpBridgeCmdSettingKey: string;
    /** The ACP connector a run's agents spawn when they name none (the runtime's
     *  `--acp-connector`) and what their permission
     *  requests get when no user answers (`--agent-cli-acp-permissions`); both
     *  optional, a shell without them passes nothing. */
    acpConnectorSettingKey?: string;
    acpPermissionsSettingKey?: string;
    /** Host the run's questions on a Unix socket (`--elicit-socket`): an
     *  agent's `ask_user` question or, over ACP, a permission request reaches
     *  {@link CliRunDriverHost.askUser}, or a VS Code prompt when the host has
     *  none. Default true; never on Windows, where the runtime's side is AF_UNIX. */
    elicitSocket?: boolean;
    runWorkflowCommandId: string;
    stopWorkflowCommandId: string;
    /** The arguments of a new run, after the CLI's own prefix and in the
     *  product's syntax, for a CLI whose `run` is not the workflow runtime's.
     *  Without it a run is the runtime's: `run <file> --out-dir <dir>
     *  --keep-intermediates --run-id <id>`, `--workflow` or `--namespace`, an `--input
     *  <name>=<value>` per input given a value, then the agent-tool and ACP
     *  flags the settings give and `--elicit-socket`. With it a run takes
     *  these arguments alone: no flag of the runtime's is added, and no
     *  question socket is opened. `cliResumeArgs` still applies, after
     *  these. `run.workflowName` is absent where neither the caller nor the
     *  plan names one, and `run.inputs` is empty for a namespace's run.
     *  `run.outDir` is where the driver reads the runtime's live records
     *  (the run overlay, the stream, the run folder a failed run is resumed
     *  from): a CLI that writes none of them simply gets none of that.
     *  `run.runId` is the id the run is to take: named on the command line
     *  (`--run-id <id>`, or `--run-id=<id>`, in whatever flag the CLI
     *  takes), it is the run's from its start, and the CLI is to write it as
     *  the `runId` of its live files and of its run log's entry. */
    cliRunArgs?: (run: CliRunRequest) => string[];
    /** The run arguments that resume the run in `runDir` at `step` (the
     *  product's syntax). Given `resume`, the way answered, only where
     *  `cliResumeHow` is given; with `by-tool`, `step` is no resume point.
     *  Without it a run cannot be resumed at a step. See
     *  `SidecarDiagramProfileInput.cliResumeArgs`. */
    cliResumeArgs?: (runDir: string, step: number, resume?: Exclude<ResumeWay, 'none'>) => string[];
    /**
     * How the run in `runDir` is resumed (`ResumeAnswer`), asked wherever a
     * resume is offered or said. See `SidecarDiagramProfileInput.cliResumeHow`.
     */
    cliResumeHow?: (runDir: string, question: ResumeQuestion) => ResumeAnswer | undefined;
    /** How a run is stopped, by stages of signals, for a CLI that stops in
     *  steps of its own on a signal (`WorkflowStopStages`). Without it, or on
     *  Windows, a run is sent SIGTERM and killed 1.5 s later. */
    runStop?: WorkflowStopStages;
    /** The two non-run config command ids the driver registers to mutate/read
     *  the per-entity agent-tool overrides (from the profile). */
    agentToolConfigCommands: { set: string; get: string };
    /** Memento-backed accessor for the persisted agent-tool overrides. The
     *  adapter builds this from `context.workspaceState` (the workspaceState KEY
     *  stays in the adapter); the driver owns the in-memory map and round-trips
     *  it through here. */
    overrideState: {
        get(): Record<string, AgentToolEntitySettings> | undefined;
        update(value: Record<string, AgentToolEntitySettings>): Thenable<void>;
    };
    /** The plan's run of a file, for the workflow named or, when none is, the one
     *  the diagram shows; `undefined` when the plan cannot say. Without it a run
     *  names only the workflow its caller named, and asks for no input. */
    planRun?: (sourceUri: vscode.Uri, workflowName: string | undefined) => Promise<PlannedRun | undefined>;
}

/** A question a running agent puts to the user (the runtime's elicitation channel,
 *  one JSON object a line on the socket; `SocketElicitationHandler` in the runtime
 *  documents the wire format). A permission request over ACP arrives as one:
 *  the tool call's title as the question, the agent's options as the choices. */
export interface RunQuestion {
    id: number;
    agent: string;
    model?: string;
    runId?: string;
    question: string;
    context?: string;
    choices?: string[];
    timeoutMs?: number;
}

/** A question as the runtime writes it on the socket, where what it leaves out may be `null`. */
type WireRunQuestion = Omit<RunQuestion, 'context' | 'choices'> & {
    type?: string;
    context?: string | null;
    choices?: string[] | null;
};

/** The question of a line, with what is `null` there left out, as {@link RunQuestion} and the platform's `DiagramRunQuestion` have it. */
function runQuestionOf(wire: WireRunQuestion): RunQuestion {
    const { context, choices, ...rest } = wire;
    return { ...rest, ...(context != null ? { context } : {}), ...(choices != null ? { choices } : {}) };
}

/** The user's answer: one of the choices (or free text), or a refusal. */
export interface RunAnswer {
    answer?: string;
    declined?: boolean;
    reason?: string;
}

export interface CliRunDriverHost {
    /** Neutral execution-overlay sink; the SSE flush publishes batches here. */
    overlay: ExecutionOverlaySink;
    /** Answers a running agent's question for the diagram at `sourceUri`.
     *  Optional, and may resolve `undefined` (no one there to ask, e.g. no chat
     *  open on that diagram): then, as without it, the driver asks through a
     *  VS Code quick pick (choices) or input box (free text). */
    askUser?(question: RunQuestion, sourceUri: string): Promise<RunAnswer | undefined>;
    /** Core-owned diagram refresh (the driver must not hold the connector).
     *  Core builds the exact `RequestModelAction` for `kind` — request-id prefix
     *  `refresh-during-run-*` (full) / `refresh-agent-ctx-*` (agentContextOnly) —
     *  passing the run's `networkName` through so the dispatch stays byte-exact. */
    requestRefresh(sourceUri: string, kind: 'full' | 'agentContextOnly', networkName?: string): void;
    /** Run output channel, owned by core. */
    output: vscode.OutputChannel;
    /** Starts a task in the chat on the diagram at `sourceUri` (a new session in
     *  `task.mode`, its first message `task.prompt`); `false` when no chat can.
     *  Without it a failed run is reported, and nothing is offered. */
    startChatTask?(task: FixTask, sourceUri: string): Promise<boolean>;
    /** Asks the person to confirm in the chat session on the diagram at
     *  `sourceUri` (`choices` as buttons): the button pressed, none when
     *  declined, `undefined` when no chat can ask -- then a VS Code prompt does. */
    confirmInChat?(confirm: { title: string; text: string; choices: string[] }, sourceUri: string): Promise<{ choice?: string } | undefined>;
    /** Told as soon as a run this driver started has ended, before the person
     *  is told: the platform's `DiagramRunHost.runEnded`, which products hear
     *  on their profile handle. Optional: a platform older than it has none. */
    runEnded?(end: RunEndNotice): void;
}

/** How a run ended, for the platform: the structural twin of its `DiagramRunEnd`. */
export interface RunEndNotice {
    /** The file of the diagram the run was started on (`vscode.Uri.toString()`). */
    sourceUri: string;
    /** The graph of the file that ran, when the run named one. */
    scope?: string;
    outcome: 'clean' | 'failed' | 'stopped';
    runDir?: string;
    headline?: string;
    /** A resume the runtime refused: it made no run, and nothing is to be fixed or resumed. */
    resumeRefused?: boolean;
}

/** Subscription handle returned by the driver's live-overlay APIs. */
export interface LiveOverlaySubscription {
    dispose(): void;
}

/** What a run's `run.wf-stream.live.json` says about its stream. */
interface StreamDiscovery {
    runId?: string;
    sourcePath?: string;
    host?: string;
    port: number;
}

/** The queue trace a run wrote into its folder, if it wrote one. */
async function queueTraceIn(runDir: string | undefined): Promise<string | undefined> {
    if (!runDir) {
        return undefined;
    }
    const queueTracePath = path.join(runDir, 'run.wf-queues.json');
    return (await fileExists(queueTracePath)) ? queueTracePath : undefined;
}

/** What a `run.wf-stream.live.json`'s JSON says, or `undefined` where it says no stream. */
function streamDiscoveryOf(parsed: Partial<StreamDiscovery> | undefined): StreamDiscovery | undefined {
    if (!parsed || typeof parsed !== 'object' || typeof parsed.port !== 'number') {
        return undefined;
    }
    return {
        runId: typeof parsed.runId === 'string' && parsed.runId ? parsed.runId : undefined,
        sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : undefined,
        host: typeof parsed.host === 'string' && parsed.host ? parsed.host : undefined,
        port: parsed.port,
    };
}

/**
 * Appends a record to a run output folder's `RUN_STOPS_FILE`, on a line of
 * its own: after a line end where the file's last record was cut short (a
 * window closed in its write), so that the cut line costs no other. A file
 * grown past `RUN_STOPS_MAX_BYTES` is then made small again
 * (`compactRunStops`), written beside it and renamed over it.
 */
async function appendRunStop(file: string, record: RunStopRecord): Promise<void> {
    let lead = '';
    try {
        const handle = await fs.open(file, 'r');
        try {
            const { size } = await handle.stat();
            if (size > 0) {
                const last = Buffer.alloc(1);
                await handle.read(last, 0, 1, size - 1);
                lead = last[0] === 0x0a ? '' : '\n';
            }
        } finally {
            await handle.close();
        }
    } catch {
        // No file yet.
    }
    await fs.appendFile(file, lead + runStopLine(record));
    const { size } = await fs.stat(file);
    if (size > RUN_STOPS_MAX_BYTES) {
        const kept = compactRunStops(parseRunStops(await fs.readFile(file, 'utf-8')));
        const next = `${file}.${process.pid}.next`;
        await fs.writeFile(next, kept.map(runStopLine).join(''));
        await fs.rename(next, file);
    }
}

/** {@link appendRunStop} by the synchronous calls, at the window's close: the file is made small at a later write. */
function appendRunStopAtOnce(file: string, record: RunStopRecord): void {
    let lead = '';
    try {
        const fd = openSync(file, 'r');
        try {
            const { size } = fstatSync(fd);
            if (size > 0) {
                const last = Buffer.alloc(1);
                readSync(fd, last, 0, 1, size - 1);
                lead = last[0] === 0x0a ? '' : '\n';
            }
        } finally {
            closeSync(fd);
        }
    } catch {
        // No file yet.
    }
    appendFileSync(file, lead + runStopLine(record));
}

/**
 * A path or a port as a run's summary says it: its control characters
 * escaped (`\n`, `\u001b`), so that a name holding one cannot make a line
 * of the summary of its own.
 */
function said(text: string): string {
    return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, c => c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t'
        : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** A run of a watched diagram's file that the IDE did not start, followed. */
interface FollowedRun {
    runId: string;
    forwarder: RunStreamForwarder;
    /** A dropped connection is being looked into. */
    checking: boolean;
    /** When its discovery file went or came to name another run: the run is ending. */
    leavingSince?: number;
}

export class CliRunDriver {
    private activeRun: ActiveWorkflowRun | undefined;
    /** The last failed run of each workflow file (by fsPath), until it runs clean. */
    private readonly failedRuns = new Map<string, { sourceUri: vscode.Uri; workflowName?: string; runDir: string; failure?: RunFailure }>();
    private lastFailedFile: string | undefined;
    /** What the person was told of the last resume the runtime refused, by the run it resumed (`refusedResume`). */
    private readonly refusedResumes = new Map<string, string>();
    /** Per-entity agent-tool overrides; mutated by the config commands and read
     *  when building run args. Persisted through `config.overrideState`. */
    private readonly agentToolOverrides = new Map<string, AgentToolEntitySettings>();
    /** The value last given to each input, by file, workflow and input: the next run offers it. */
    private readonly lastInputValues = new Map<string, string>();
    /** A run is asking for its inputs: another waits for it. */
    private askingForInputs = false;
    /**
     * The runs waiting for their product's answer before their start
     * (`beforeRun`), by file: each ended by Stop, by the close of the diagram
     * that asked (where one was open) or of the window. A wait holds no claim
     * on the window's run: another file's run may start meanwhile.
     */
    private readonly beforeRunWaits = new Map<string, { abort: AbortController; hadDiagram: boolean }>();
    /** The run claimed by a press, from before its first wait until its process starts or it is not started. */
    private startingRun: { started: boolean } | undefined;
    /** Told once when the run in progress ends: the chat's run waits on it. */
    private readonly runEndListeners = new Set<(end: RunEnd) => void>();
    /** Told when a run's process has started: the chat's run times its wait from there. */
    private readonly runStartListeners = new Set<() => void>();

    /** Always-on live-overlay watch: the driver owns the knowledge of the
     *  `run.wf-viewer.live.json` file (name, schema, out-dir resolution) that the
     *  editor provider used to read directly. Consumers register a source URI via
     *  {@link watchLiveOverlay} and receive its signature through
     *  {@link onLiveOverlaySignature}. Runs independently of a driver-managed run
     *  so externally-started runs (a CLI run in a terminal writing to the run
     *  out-dir) still refresh the glow — as the provider's old passive poll did. */
    private readonly liveOverlayListeners = new Set<(sourceUri: string, signature: string | undefined) => void>();
    private readonly watchedLiveOverlayUris = new Map<string, vscode.Uri>();
    /** How many watches each source URI has (two editors of one file are two). */
    private readonly liveOverlayWatchCounts = new Map<string, number>();
    private liveOverlayWatchTimer: ReturnType<typeof setInterval> | undefined;
    private liveOverlayPollInFlight = false;
    /** The agent stream of a run of a watched diagram's file that the IDE did not
     *  start (a run of the CLI in a terminal writing to the same out dir), forwarded to
     *  the diagram as the IDE's own run's is: keyed by the diagram's source URI. */
    private readonly followedRuns = new Map<string, FollowedRun>();
    /** Per watched diagram, the runs whose stream was refused: a killed run leaves
     *  its discovery file behind, and it is not tried again until the file goes. */
    private readonly goneRuns = new Map<string, Set<string>>();
    /** The diagrams whose run the IDE started, from the start of its stream to the
     *  run's end (`activeRun` is set only once the process is spawned). */
    private readonly ideRunKeys = new Set<string>();
    /** How long a run whose discovery file went is still read: its last events
     *  (its `run.finished`) may come after the file is gone. */
    private static readonly FOLLOW_LEAVE_GRACE_MS = 2000;

    /** Passive live-overlay poll cadence. Preserves the editor provider's old
     *  `PASSIVE_LIVE_REFRESH_POLL_MS` (distinct from the 400ms run poll). */
    private static readonly LIVE_OVERLAY_WATCH_POLL_MS = 500;

    constructor(
        private readonly config: CliRunDriverConfig,
        private readonly host: CliRunDriverHost
    ) {}

    registerCommands(context: vscode.ExtensionContext): void {
        // Restore persisted agent tool overrides.
        this.loadAgentToolOverrides();

        // Command: Stop currently running workflow process.
        context.subscriptions.push(
            vscode.commands.registerCommand(this.config.stopWorkflowCommandId, async () => this.stopWorkflow())
        );
        // A wait before a run (`beforeRun`) whose diagram was open ends when no tab shows it any more.
        try {
            const tabs = vscode.window.tabGroups?.onDidChangeTabs?.(() => {
                for (const [file, wait] of [...this.beforeRunWaits]) {
                    if (wait.hadDiagram && !this.diagramOpen(file)) {
                        this.endBeforeRunWaits('closed', file);
                    }
                }
            });
            if (tabs) {
                context.subscriptions.push(tabs);
            }
        } catch {
            // A host without tab events: Stop and the window's close end the wait.
        }

        // Command: resume the last failed run, at the user's word -- what the
        // chat's `resume_failed_run` tool runs once the agent's fix is in.
        context.subscriptions.push(
            vscode.commands.registerCommand(
                resumeFailedRunCommandId(this.config.runWorkflowCommandId),
                async (args?: { file?: string }) => this.resumeFailedRun(args?.file)
            )
        );
        context.subscriptions.push(
            vscode.commands.registerCommand(
                runFromChatCommandId(this.config.runWorkflowCommandId),
                async (args?: RunFromChatArgs) => this.runFromChat(args ?? {})
            )
        );

        // Command: Run workflow (invokes the configured runtime CLI)
        context.subscriptions.push(
            vscode.commands.registerCommand(this.config.runWorkflowCommandId, async (args?: RunWorkflowArgs) => this.runWorkflow(args))
        );

        // Command: Set agent tool config (called from property panel webview)
        context.subscriptions.push(
            vscode.commands.registerCommand(
                this.config.agentToolConfigCommands.set,
                (payload: { entityName?: string; enabled: boolean; auth: string }) => {
                    if (!payload) { return; }
                    const { entityName, enabled, auth } = payload;
                    const authValue = (auth ?? 'allow-all') as AgentToolEntitySettings['auth'];
                    if (enabled && entityName) {
                        this.agentToolOverrides.set(entityName, { enabled: true, auth: authValue });
                    } else if (!enabled && entityName) {
                        this.agentToolOverrides.delete(entityName);
                    }
                    this.persistAgentToolOverrides();
                }
            )
        );

        // Command: Query agent tool config (called from property panel to render current state)
        context.subscriptions.push(
            vscode.commands.registerCommand(
                this.config.agentToolConfigCommands.get,
                (entityName: string): { enabled: boolean; auth: string } => {
                    const entry = typeof entityName === 'string'
                        ? this.agentToolOverrides.get(entityName)
                        : undefined;
                    return entry
                        ? { enabled: entry.enabled, auth: entry.auth }
                        : { enabled: false, auth: 'deny-all' };
                }
            )
        );
    }

    private loadAgentToolOverrides(): void {
        const saved = this.config.overrideState.get();
        if (saved && typeof saved === 'object') {
            this.agentToolOverrides.clear();
            for (const [k, v] of Object.entries(saved)) {
                if (v && typeof v.enabled === 'boolean' && typeof v.auth === 'string') {
                    this.agentToolOverrides.set(k, v);
                }
            }
        }
    }

    private persistAgentToolOverrides(): void {
        const obj: Record<string, AgentToolEntitySettings> = {};
        for (const [k, v] of this.agentToolOverrides) {
            obj[k] = v;
        }
        void this.config.overrideState.update(obj);
    }

    dispose(): void {
        // Command subscriptions are owned by the extension context; the run
        // output channel is owned by core. Release only the always-on watch timer,
        // and the runs it was following.
        //
        // The run's stop first: in a host that is shutting down the output,
        // the webviews and the notifications may be gone already, and what is
        // released after it is released apart, so that nothing that throws
        // costs the signal, or what follows it.
        CliRunDriver.whateverHappens(() => this.stopRunLeftBehind());
        CliRunDriver.whateverHappens(() => void this.endBeforeRunWaits('closed'));
        CliRunDriver.whateverHappens(() => this.stopLiveOverlayWatchTimer());
        for (const key of [...this.followedRuns.keys()]) {
            CliRunDriver.whateverHappens(() => this.stopFollowedRun(key, 'the IDE stopped following the run'));
        }
    }

    /** Runs `step`, and goes on when it throws: what it would have told, or released, is not worth the stop. */
    private static whateverHappens(step: () => void): void {
        try {
            step();
        } catch {
            // The host is shutting down: what could not be released goes with it.
        }
    }

    /**
     * The window closes, or the extension deactivates, while a run stopped by
     * stages goes on: it is sent the first stage of its stop, if no press of
     * Stop has sent it yet, and not waited for. The run then stops as on a
     * first press, and writes what it writes then, with no one reading its
     * output. A run stopped as before is left as it was.
     */
    private stopRunLeftBehind(): void {
        const active = this.activeRun;
        const stages = this.config.runStop;
        if (!active || !stages || !stopsByStages(stages) || (active.stopPresses ?? 0) > 0) {
            return;
        }
        const press = requestWorkflowStopByStages(active, stages, () => false);
        if (press?.sent) {
            CliRunDriver.recordRunStopAtOnce(active);
        }
    }

    /**
     * Records in the run's output folder that the platform stopped the run
     * (`stopped`), or, at its end, that it was not stopped after all, so that
     * the run's history tells it stopped rather than failed (`RUN_STOPS_FILE`
     * of `@dialogram/shared`). A run's first record names its id where the
     * driver has learned it; one learned later is recorded then, at a press or
     * at the run's end. A stop that comes before the run has made its output
     * folder makes it, where the run's command line names that folder: the run
     * is to make it, and keeps its runs there beside others. A run not told the
     * folder writes no history there: it gets no record, and no folder. A
     * record that cannot be written is left out. The records of a run are
     * written one after the other, by the file system's asynchronous calls;
     * the window's close writes by {@link recordRunStopAtOnce}.
     */
    private static recordRunStop(run: ActiveWorkflowRun, kind: RecordKind): Promise<void> {
        const atMs = Date.now();
        const write = async (): Promise<void> => {
            try {
                await CliRunDriver.learnRunId(run);
                const record = CliRunDriver.nextRecord(run, kind, atMs);
                if (!record) {
                    return;
                }
                try {
                    await fs.stat(run.outDir);
                } catch {
                    if (!run.namesOutDir) {
                        return;
                    }
                    await fs.mkdir(run.outDir, { recursive: true });
                }
                await appendRunStop(path.join(run.outDir, RUN_STOPS_FILE), record);
                CliRunDriver.recorded(run, record);
            } catch {
                // No record: the history tells the run by the tool's record alone.
            }
        };
        run.records = (run.records ?? Promise.resolve()).then(write);
        return run.records;
    }

    /**
     * {@link recordRunStop} of a stop, by the file system's synchronous calls,
     * at the window's close: nothing else of the host may still work then, and
     * there is no later moment to write it.
     */
    private static recordRunStopAtOnce(run: ActiveWorkflowRun): void {
        try {
            CliRunDriver.learnRunIdAtOnce(run);
            const record = CliRunDriver.nextRecord(run, 'stop', Date.now());
            if (!record) {
                return;
            }
            if (!existsSync(run.outDir)) {
                if (!run.namesOutDir) {
                    return;
                }
                mkdirSync(run.outDir, { recursive: true });
            }
            appendRunStopAtOnce(path.join(run.outDir, RUN_STOPS_FILE), record);
            CliRunDriver.recorded(run, record);
        } catch {
            // No record: the history tells the run by the tool's record alone.
        }
    }

    /**
     * The record of `kind` to write now, if any: a stop's (its first, or again
     * once its id is known and not yet recorded); the id of a recorded stop,
     * once known; or that a run with a stop recorded was not stopped after all.
     */
    private static nextRecord(run: ActiveWorkflowRun, kind: RecordKind, atMs: number): RunStopRecord | undefined {
        const recorded = run.stopRecordedAtMs !== undefined;
        const idNew = run.runId !== undefined && run.recordedRunId !== run.runId;
        const writes = kind === 'stop' ? !recorded || idNew : kind === 'id' ? recorded && idNew : recorded;
        if (!writes) {
            return undefined;
        }
        const stopped = kind !== 'notStopped';
        const workflowName = run.workflowName ?? run.liveWorkflowName;
        return {
            sourcePath: run.sourceUri.fsPath,
            startedAtMs: run.startedAtMs,
            stoppedAtMs: run.stopRecordedAtMs ?? atMs,
            ...(run.runId ? { runId: run.runId } : {}),
            ...(workflowName ? { workflowName } : {}),
            stopped
        };
    }

    /**
     * A run the process made and the run log has no line for (its runtime
     * killed before it wrote one): a record of its folder, as of a run that
     * was not stopped, so that the history lists it (as failed) by its id and
     * its workflow. A run whose workflow is not known is not listed; a record
     * that cannot be written is left out.
     */
    private static async recordUnloggedRun(folder: string, run: { sourcePath: string; startedAtMs: number; workflowName?: string }): Promise<void> {
        if (!run.workflowName) {
            return;
        }
        try {
            await appendRunStop(path.join(path.dirname(folder), RUN_STOPS_FILE), {
                sourcePath: run.sourcePath,
                startedAtMs: run.startedAtMs,
                stoppedAtMs: Date.now(),
                runId: path.basename(folder),
                workflowName: run.workflowName,
                stopped: false
            });
        } catch {
            // No record: the history lists the run by the tool's record alone.
        }
    }

    private static recorded(run: ActiveWorkflowRun, record: RunStopRecord): void {
        run.stopRecordedAtMs = record.stoppedAtMs;
        if (record.runId !== undefined) {
            run.recordedRunId = record.runId;
        }
    }

    /**
     * Learns the run's id, once, from the live file of a run of the same file
     * that started at or after the driver started this run: a file of a run
     * left behind by an earlier one, which started before, is not taken. Once
     * learned it is kept, whatever run writes the live file after. A run whose
     * command line gives it an id takes that id from the live file that names
     * it, and from no other until its end (`settleRunId`).
     */
    private static async learnRunId(run: ActiveWorkflowRun): Promise<void> {
        if (run.runId !== undefined) {
            return;
        }
        try {
            const live = JSON.parse(await fs.readFile(path.join(run.outDir, LIVE_START_FILE), 'utf-8'));
            if (CliRunDriver.isTheGivenId(run, live)) {
                CliRunDriver.takeRunId(run, live);
            } else if (CliRunDriver.startedWithOrAfter(run, live) && await sameFile(live.sourcePath, run.sourceUri.fsPath)) {
                CliRunDriver.takeRunIdOrOther(run, live);
            }
        } catch {
            // Not written yet, or gone.
        }
    }

    /** {@link learnRunId} by the synchronous calls, at the window's close. */
    private static learnRunIdAtOnce(run: ActiveWorkflowRun): void {
        if (run.runId !== undefined) {
            return;
        }
        try {
            const live = JSON.parse(readFileSync(path.join(run.outDir, LIVE_START_FILE), 'utf-8'));
            if (CliRunDriver.isTheGivenId(run, live)) {
                CliRunDriver.takeRunId(run, live);
            } else if (CliRunDriver.startedWithOrAfter(run, live) && sameFileSync(live.sourcePath, run.sourceUri.fsPath)) {
                CliRunDriver.takeRunIdOrOther(run, live);
            }
        } catch {
            // Not written yet, or gone.
        }
    }

    private static startedWithOrAfter(run: ActiveWorkflowRun, live: any): boolean {
        const startedAt = typeof live?.startedAt === 'string' ? Date.parse(live.startedAt) : NaN;
        return typeof live?.runId === 'string' && live.runId !== '' && typeof live.sourcePath === 'string'
            && Number.isFinite(startedAt) && startedAt >= run.startedAtMs;
    }

    private static takeRunId(run: ActiveWorkflowRun, live: { runId: string; workflowName?: unknown }): void {
        if (run.runId === undefined) {
            run.runId = live.runId;
            run.liveWorkflowName = typeof live.workflowName === 'string' && live.workflowName !== '' ? live.workflowName : undefined;
        }
    }

    /** The live file names the id the run's command line gave it. */
    private static isTheGivenId(run: ActiveWorkflowRun, live: any): boolean {
        return run.givenRunId !== undefined && live?.runId === run.givenRunId;
    }

    /**
     * A live file of a run of the file that started at or after the driver's
     * start of this one: its id is the run's where the command line gave none;
     * where it gave one, the file is another run's (a terminal's started just
     * after, written first) or this run's under an id its tool wrote in place
     * of the one given, which only the run's end tells (`settleRunId`).
     */
    private static takeRunIdOrOther(run: ActiveWorkflowRun, live: { runId: string; workflowName?: unknown }): void {
        if (run.givenRunId === undefined) {
            CliRunDriver.takeRunId(run, live);
        } else if (run.otherRunId === undefined) {
            run.otherRunId = {
                runId: live.runId,
                ...(typeof live.workflowName === 'string' && live.workflowName !== '' ? { workflowName: live.workflowName } : {})
            };
        }
    }

    /**
     * The run's id, at its end, for a run given one whose live file never
     * named it: the given one where the run's entry in the run log names it;
     * otherwise the id of the live file of a run of the file that started at
     * or after this one (`otherRunId`), the run's own where its tool did not
     * write the id given. Where neither is found, the run keeps no id, and its
     * records none: a run is never listed by its records under an id that no
     * file of a run ever carried.
     */
    private static async settleRunId(run: ActiveWorkflowRun): Promise<void> {
        await CliRunDriver.learnRunId(run);
        if (run.runId !== undefined || run.givenRunId === undefined) {
            return;
        }
        try {
            const log = await fs.readFile(path.join(run.outDir, 'run-log.jsonl'), 'utf-8');
            for (const line of log.split('\n')) {
                try {
                    const entry = JSON.parse(line) as { runId?: unknown; workflowName?: unknown };
                    if (entry?.runId === run.givenRunId) {
                        CliRunDriver.takeRunId(run, { runId: run.givenRunId, workflowName: entry.workflowName });
                        return;
                    }
                } catch {
                    // A line cut short.
                }
            }
        } catch {
            // No log.
        }
        if (run.otherRunId !== undefined) {
            CliRunDriver.takeRunId(run, run.otherRunId);
        }
    }

    /**
     * The live files the run left behind once its process has ended, taken
     * away: a run killed outright, or one that died, never takes away its own,
     * and they would go on saying that it runs (the history's Live, the
     * diagram's glow). Only a file that names the run's id: a file that names
     * another run, or none, is left, and so is every file of a run whose id the
     * driver never learned.
     */
    private static async removeLiveFilesOf(run: ActiveWorkflowRun): Promise<void> {
        const ids = [run.runId, run.givenRunId].filter((id): id is string => id !== undefined);
        if (ids.length === 0) {
            return;
        }
        for (const name of LIVE_FILES) {
            const file = path.join(run.outDir, name);
            try {
                const live = JSON.parse(await fs.readFile(file, 'utf-8')) as { runId?: unknown };
                if (typeof live?.runId === 'string' && ids.includes(live.runId)) {
                    await fs.unlink(file);
                }
            } catch {
                // None left, or not one this driver can tell is its run's.
            }
        }
    }

    /** Shows an answer to what the person just did, on a notification that closes by itself. */
    private static sayForAMoment(message: string): void {
        CliRunDriver.whateverHappens(() => {
            void vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: message, cancellable: false },
                () => new Promise<void>(resolve => setTimeout(resolve, ANSWER_MS))
            );
        });
    }

    /**
     * The title the command palette shows for the stop command, where an
     * extension contributes it to the palette: the second press is there when
     * the diagram is not.
     */
    private stopCommandTitle(): string | undefined {
        const id = this.config.stopWorkflowCommandId;
        for (const extension of vscode.extensions.all ?? []) {
            const contributes = (extension.packageJSON as { contributes?: any } | undefined)?.contributes;
            const commands: any[] = Array.isArray(contributes?.commands) ? contributes.commands : [];
            const command = commands.find(entry => entry?.command === id && typeof entry.title === 'string');
            if (!command) {
                continue;
            }
            const palette: any[] = Array.isArray(contributes?.menus?.commandPalette) ? contributes.menus.commandPalette : [];
            if (palette.some(entry => entry?.command === id && entry.when === 'false')) {
                return undefined;
            }
            return typeof command.category === 'string' && command.category !== '' ? `${command.category}: ${command.title}` : command.title;
        }
        return undefined;
    }

    /**
     * Subscribe to live-overlay signature updates. The listener fires once per
     * poll for every watched source URI with the URI it was registered under and
     * the current overlay signature (`undefined` when the overlay file is absent,
     * a stable string derived from the overlay content + mtime/size otherwise, or
     * `'unreadable'` on a non-ENOENT read/parse failure). The consumer decides
     * whether a change warrants a refresh.
     */
    onLiveOverlaySignature(
        listener: (sourceUri: string, signature: string | undefined) => void
    ): LiveOverlaySubscription {
        this.liveOverlayListeners.add(listener);
        return {
            dispose: () => {
                this.liveOverlayListeners.delete(listener);
            }
        };
    }

    /**
     * Register interest in a source URI's live overlay. While at least one URI is
     * watched, an always-on poll (500ms) publishes each URI's signature through
     * {@link onLiveOverlaySignature}. Non-`file` URIs are never polled (matching
     * the provider's old scheme guard). Dispose the returned handle to stop
     * watching; the poll timer stops once no URIs remain.
     */
    watchLiveOverlay(sourceUri: vscode.Uri): LiveOverlaySubscription {
        if (sourceUri.scheme !== 'file') {
            return { dispose: () => { /* non-file overlays are never polled */ } };
        }
        const key = sourceUri.toString();
        this.watchedLiveOverlayUris.set(key, sourceUri);
        this.liveOverlayWatchCounts.set(key, (this.liveOverlayWatchCounts.get(key) ?? 0) + 1);
        this.ensureLiveOverlayWatchTimer();
        let disposed = false;
        return {
            dispose: () => {
                if (disposed) {
                    return;
                }
                disposed = true;
                // Another editor of the file still shows it: keep watching for that one.
                const left = (this.liveOverlayWatchCounts.get(key) ?? 1) - 1;
                if (left > 0) {
                    this.liveOverlayWatchCounts.set(key, left);
                    return;
                }
                this.liveOverlayWatchCounts.delete(key);
                this.watchedLiveOverlayUris.delete(key);
                this.goneRuns.delete(key);
                this.stopFollowedRun(key, 'the diagram closed');
                if (this.watchedLiveOverlayUris.size === 0) {
                    this.stopLiveOverlayWatchTimer();
                }
            }
        };
    }

    private ensureLiveOverlayWatchTimer(): void {
        if (this.liveOverlayWatchTimer) {
            return;
        }
        this.liveOverlayWatchTimer = setInterval(() => {
            void this.pollWatchedLiveOverlays();
        }, CliRunDriver.LIVE_OVERLAY_WATCH_POLL_MS);
    }

    private stopLiveOverlayWatchTimer(): void {
        if (this.liveOverlayWatchTimer) {
            clearInterval(this.liveOverlayWatchTimer);
            this.liveOverlayWatchTimer = undefined;
        }
    }

    private async pollWatchedLiveOverlays(): Promise<void> {
        if (this.liveOverlayPollInFlight || this.watchedLiveOverlayUris.size === 0) {
            return;
        }
        this.liveOverlayPollInFlight = true;
        try {
            for (const [key, uri] of this.watchedLiveOverlayUris) {
                const signature = await this.computeLiveOverlaySignature(uri);
                this.emitLiveOverlaySignature(key, signature);
                try {
                    await this.followExternalRun(key, uri);
                } catch (error) {
                    // eslint-disable-next-line no-console
                    console.log(`[wf-lang overlay] host: following ${uri.fsPath} failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        } finally {
            this.liveOverlayPollInFlight = false;
        }
    }

    /**
     * Follow the agent stream of a run of this diagram's file that the IDE did not
     * start: a run of the CLI in a terminal writes the same `run.wf-stream.live.json`
     * in the out dir, naming its file (`sourcePath`), its run id and where its
     * stream listens, and removes it when the run ends. The diagram then shows the
     * run's agents as it does the IDE's own run's. Following stops when the run says
     * it finished, or a little after its file goes or names another run; when its
     * stream is refused; when the diagram closes; and when the IDE starts a run of
     * its own.
     */
    private async followExternalRun(key: string, uri: vscode.Uri): Promise<void> {
        // In each folder the file's runs may go to, the discovery of a run of this file, the one written last first.
        const { files } = await this.liveFilesOf<Partial<StreamDiscovery>>(uri, 'run.wf-stream.live.json', async json => {
            const said = streamDiscoveryOf(json);
            return said?.runId !== undefined && await sameFile(said.sourcePath, uri.fsPath);
        });
        const candidates = files.flatMap(file => {
            const discovery = streamDiscoveryOf(file.json);
            return discovery?.runId !== undefined ? [{ discovery, runId: discovery.runId, filePath: file.filePath }] : [];
        });
        // A run whose file has gone is tried again if its file comes back: only the files there now are skipped.
        const gone = this.goneRuns.get(key);
        if (gone) {
            for (const runId of [...gone]) {
                if (!candidates.some(candidate => candidate.runId === runId)) {
                    gone.delete(runId);
                }
            }
            if (gone.size === 0) {
                this.goneRuns.delete(key);
            }
        }
        const ideRun = (): boolean => this.ideRunKeys.has(key)
            || (this.activeRun !== undefined && this.activeRun.sourceUri.toString() === key);

        const followed = this.followedRuns.get(key);
        if (followed) {
            if (ideRun()) {
                this.stopFollowedRun(key, 'a run started from the IDE');
            } else if (candidates.some(candidate => candidate.runId === followed.runId)) {
                followed.leavingSince = undefined;
            } else {
                // The run is ending: let what it still sends arrive, then let go. The
                // next run of the file is followed on a later poll.
                const now = Date.now();
                followed.leavingSince ??= now;
                if (followed.forwarder.runEnded || now - followed.leavingSince >= CliRunDriver.FOLLOW_LEAVE_GRACE_MS) {
                    this.stopFollowedRun(key);
                }
            }
            return;
        }
        if (ideRun()) {
            return;
        }
        // Of the runs whose stream answers, the one whose file was written last: a file a killed run left in
        // one folder, however recent, never hides a run going on in the other.
        let chosen: (typeof candidates)[number] | undefined;
        for (const candidate of candidates) {
            if (this.goneRuns.get(key)?.has(candidate.runId)) {
                continue;
            }
            const state = await probeStream(candidate.discovery.host ?? '127.0.0.1', candidate.discovery.port);
            if (state === 'refused') {
                const set = this.goneRuns.get(key) ?? new Set<string>();
                set.add(candidate.runId);
                this.goneRuns.set(key, set);
                continue;
            }
            // No answer in time says nothing about the run (a busy host): ask again next poll, and follow no
            // run written before it meanwhile.
            if (state !== 'open') {
                return;
            }
            chosen = candidate;
            break;
        }
        if (chosen === undefined) {
            return;
        }
        const { discovery, runId, filePath: discoveryFilePath } = chosen;
        const host = discovery.host ?? '127.0.0.1';
        // Things may have moved while the stream was asked.
        if (!this.watchedLiveOverlayUris.has(key) || this.followedRuns.has(key) || ideRun()) {
            return;
        }
        const forwarder = new RunStreamForwarder({
            discoveryFilePath,
            runId,
            emit: (events) => this.host.overlay.emitEvents(key, events),
            onDisconnect: () => void this.checkFollowedRun(key, runId, host, discovery.port),
        });
        this.followedRuns.set(key, { runId, forwarder, checking: false });
        // eslint-disable-next-line no-console
        console.log(`[wf-lang overlay] host: following run ${runId} of ${uri.fsPath}, started outside the IDE`);
        // The diagram keeps the last run's agents until a run starts, and the stream
        // replays only its recent history, which a long run's start is not in.
        this.host.overlay.emitEvents(key, [{ type: 'run.started', runId }]);
        forwarder.start();
    }

    /** A followed run's connection dropped: stop following when its stream is refused. */
    private async checkFollowedRun(key: string, runId: string, host: string, port: number): Promise<void> {
        const followed = this.followedRuns.get(key);
        if (!followed || followed.runId !== runId || followed.checking) {
            return;
        }
        followed.checking = true;
        try {
            if (await probeStream(host, port) === 'refused') {
                const set = this.goneRuns.get(key) ?? new Set<string>();
                set.add(runId);
                this.goneRuns.set(key, set);
                if (this.followedRuns.get(key) === followed) {
                    this.stopFollowedRun(key);
                }
            }
        } finally {
            followed.checking = false;
        }
    }

    private stopFollowedRun(key: string, reason?: string): void {
        const followed = this.followedRuns.get(key);
        if (!followed) {
            return;
        }
        this.followedRuns.delete(key);
        followed.forwarder.stop(reason);
    }

    private emitLiveOverlaySignature(sourceUri: string, signature: string | undefined): void {
        for (const listener of this.liveOverlayListeners) {
            try {
                listener(sourceUri, signature);
            } catch {
                // A misbehaving listener must not break the poll loop or starve
                // the other listeners.
            }
        }
    }

    /**
     * Compute the live-overlay signature for a source URI. Mirrors the editor
     * provider's former `readLiveOverlaySignature` byte-for-byte, except that an
     * absent overlay file maps to `undefined` (the provider's old `'missing'`
     * sentinel collapses into the caller's `previous === next` equality check).
     */
    private async computeLiveOverlaySignature(sourceUri: vscode.Uri): Promise<string | undefined> {
        type LiveOverlay = {
            runId?: string;
            sourcePath?: unknown;
            running?: boolean;
            active?: Array<{ entityInstanceName?: string; entityInstancePath?: string[]; fireCount?: number }> | { entityInstanceName?: string; entityInstancePath?: string[]; fireCount?: number };
            error?: { entityInstanceName?: string };
        };
        // A run of another file that writes to the same folder (a product's
        // base puts a project's runs in one) is not this diagram's: no
        // signature, so its firings do not reload it. Of this file's, the
        // live file written last, in the folder its runs go to or in the
        // file's own folder (a run a terminal started there).
        // A file of a run whose stream was refused (a killed run's, `goneRuns`) is taken only where no other is.
        const { files, unreadable } = await this.liveFilesOf<LiveOverlay>(sourceUri, 'run.wf-viewer.live.json', async overlay =>
            typeof overlay?.sourcePath !== 'string' || await sameFile(overlay.sourcePath, sourceUri.fsPath));
        const gone = this.goneRuns.get(sourceUri.toString());
        const newest = files.find(file => typeof file.json?.runId !== 'string' || !gone?.has(file.json.runId)) ?? files[0];
        if (!newest) {
            return unreadable ? 'unreadable' : undefined;
        }
        const overlay = newest.json;
        const activeEntries = Array.isArray(overlay?.active)
            ? overlay.active
            : (overlay?.active ? [overlay.active] : []);
        const activeName = activeEntries.map(e => e?.entityInstanceName ?? '').filter(Boolean).join(',');
        const activePath = activeEntries
            .map(e => Array.isArray(e?.entityInstancePath) ? e.entityInstancePath.join('>') : '')
            .filter(Boolean)
            .join('|');
        const fireCount = activeEntries.length > 0 ? (activeEntries[0]?.fireCount ?? -1) : -1;
        const errorName = overlay?.error?.entityInstanceName ?? '';
        const running = overlay?.running === true ? '1' : '0';
        const runId = overlay?.runId ?? '';
        return `${runId}|${running}|${activeName}|${activePath}|${fireCount}|${errorName}|${Math.trunc(newest.mtimeMs)}|${newest.size}`;
    }

    /**
     * The folder the runs of a file go to: the run-output setting as the file
     * has it, so that of its workspace folder wins over the workspace's. A
     * relative one is under the folder the profile's `runOutputBase` gives,
     * else the folder of the file (`runOutputFolder`, the server's rule too).
     * The run writes there and the live-overlay watch reads there, so both
     * ask here.
     */
    private runOutDirOf(forUri: vscode.Uri): string {
        return this.runOutDirsOf(forUri)[0];
    }

    /**
     * The folders a run of the file may be writing to: the folder its runs go
     * to, then the file's own folder where the profile's `runOutputBase` moved
     * them away from it (`runOutputFolders`). A run the IDE starts goes to the
     * first; one started in a terminal from the file's folder, by a tool whose
     * default folder is that of where it starts, goes to the second.
     */
    private runOutDirsOf(forUri: vscode.Uri): string[] {
        const cfg = vscode.workspace.getConfiguration(this.config.settingsNamespace, forUri);
        const { current, former } = runOutputFolders(forUri.fsPath, cfg.get<string>(this.config.runOutputDirSettingKey), this.config.runOutputBase);
        return former === undefined ? [current] : [current, former];
    }

    /**
     * The live file `name` in each folder the file's runs may be writing to
     * that is of this file (`isOfFile`, given its JSON), with its path and
     * JSON, the one written last first: the run a terminal started in the
     * file's own folder is seen as the IDE's own is. The two folders' files
     * are ordered by their modification times as their file systems stamp
     * them.
     */
    private async liveFilesOf<T>(
        forUri: vscode.Uri,
        name: string,
        isOfFile: (json: T) => Promise<boolean>
    ): Promise<{ files: Array<{ filePath: string; json: T; mtimeMs: number; size: number }>; unreadable: boolean }> {
        const files: Array<{ filePath: string; json: T; mtimeMs: number; size: number }> = [];
        let unreadable = false;
        for (const dir of this.runOutDirsOf(forUri)) {
            const filePath = path.join(dir, name);
            try {
                const [text, stat] = await Promise.all([fs.readFile(filePath, 'utf-8'), fs.stat(filePath)]);
                const json = JSON.parse(text) as T;
                if (await isOfFile(json)) {
                    files.push({ filePath, json, mtimeMs: stat.mtimeMs, size: stat.size });
                }
            } catch (error) {
                // None there; or one being written, or out of reach.
                unreadable ||= !(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT');
            }
        }
        files.sort((a, b) => b.mtimeMs - a.mtimeMs);
        return { files, unreadable };
    }

    private getActiveWorkflowDiagramUri(): vscode.Uri | undefined {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const input: any = tab?.input;
        // vscode.TabInputCustom has shape { viewType: string, uri: vscode.Uri }
        if (input && typeof input === 'object' && input.viewType === this.config.customEditorViewType && input.uri) {
            return input.uri as vscode.Uri;
        }
        return undefined;
    }

    /**
     * The agent-tool and ACP arguments of a run of the workflow runtime: the
     * settings of the shell, and the per-entity overrides of "Configure Agent
     * Tools...", which win where they are the more permissive.
     */
    private pushRuntimeAgentArgs(cliArgs: string[], sourceUri: vscode.Uri): void {
        const wfConfig = vscode.workspace.getConfiguration(this.config.settingsNamespace, sourceUri);
        let effectiveToolsEnabled = wfConfig.get<boolean>(this.config.agentToolsSettingKey, false);
        let effectiveAuth = wfConfig.get<string>(this.config.agentToolAuthSettingKey, 'deny-all') ?? 'deny-all';

        // Per-entity overrides from "Configure Agent Tools..." context menu
        // take priority over global settings.
        const authPriority: Record<string, number> = { 'deny-all': 0, 'policy': 1, 'allow-all': 2 };
        for (const [, settings] of this.agentToolOverrides) {
            if (settings.enabled) {
                effectiveToolsEnabled = true;
                // Use the most permissive auth mode among all configured entities.
                if ((authPriority[settings.auth] ?? 0) > (authPriority[effectiveAuth] ?? 0)) {
                    effectiveAuth = settings.auth;
                }
            }
        }

        if (effectiveToolsEnabled) {
            cliArgs.push('--agent-tools');
            if (effectiveAuth !== 'deny-all') {
                cliArgs.push('--agent-tool-auth', effectiveAuth);
            }
        }
        const agentToolPolicy = wfConfig.get<string>(this.config.agentToolPolicySettingKey, '');
        if (agentToolPolicy) {
            cliArgs.push('--agent-tool-policy', agentToolPolicy);
        }
        const agentToolTimeout = wfConfig.get<number>(this.config.agentToolTimeoutMsSettingKey, 20000);
        if (agentToolTimeout && agentToolTimeout !== 20000) {
            cliArgs.push('--agent-tool-timeout-ms', String(agentToolTimeout));
        }
        const agentToolRegistry = wfConfig.get<string>(this.config.agentToolRegistrySettingKey, '');
        if (agentToolRegistry) {
            cliArgs.push('--agent-tool-registry', agentToolRegistry);
        }
        const agentMcpBridgeCmd = wfConfig.get<string>(this.config.agentMcpBridgeCmdSettingKey, '');
        if (agentMcpBridgeCmd) {
            cliArgs.push('--agent-mcp-bridge-cmd', agentMcpBridgeCmd);
        }

        // The ACP connector and the permission policy, from the shell's settings.
        if (this.config.acpConnectorSettingKey) {
            const connector = (wfConfig.get<string>(this.config.acpConnectorSettingKey, '') ?? '').trim();
            if (connector) {
                cliArgs.push('--acp-connector', connector);
            }
        }
        if (this.config.acpPermissionsSettingKey) {
            const permissions = (wfConfig.get<string>(this.config.acpPermissionsSettingKey, '') ?? '').trim();
            if (permissions) {
                cliArgs.push('--agent-cli-acp-permissions', permissions);
            }
        }
    }

    private elicitSourceUri: string | undefined;
    private elicitServer: net.Server | undefined;
    private elicitSocketPath: string | undefined;

    /** Listen for the run's questions on a fresh Unix socket; returns its path
     *  for `--elicit-socket`. One connection per run, one question at a time
     *  (the runtime serializes them); each is answered on the same connection as one
     *  JSON line, `{id, answer}` or `{id, declined, reason}`. */
    private async startElicitSocket(sourceUri: string): Promise<string | undefined> {
        this.stopElicitSocket();
        this.elicitSourceUri = sourceUri;
        // AF_UNIX paths are short (108 bytes on Linux): the tmp dir, not the run dir.
        const socketPath = path.join(os.tmpdir(), `acp-elicit-${process.pid}-${Date.now().toString(36)}.sock`);
        const server = net.createServer((conn) => {
            conn.setEncoding('utf8');
            const lines = readline.createInterface({ input: conn });
            let chain: Promise<void> = Promise.resolve();
            lines.on('line', (line) => {
                chain = chain.then(async () => {
                    let wire: WireRunQuestion;
                    try {
                        wire = JSON.parse(line) as WireRunQuestion;
                    } catch {
                        this.host.output.appendLine(`[wf-lang ask] not JSON: ${line.slice(0, 200)}`);
                        return;
                    }
                    if (wire.type !== 'question' && typeof wire.question !== 'string') {
                        return;
                    }
                    const question = runQuestionOf(wire);
                    const answer = await this.answerQuestion(question);
                    const reply = answer.declined || answer.answer === undefined
                        ? { id: question.id, declined: true, reason: answer.reason ?? 'declined' }
                        : { id: question.id, answer: answer.answer };
                    if (!conn.destroyed) {
                        conn.write(JSON.stringify(reply) + '\n');
                    }
                });
            });
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(socketPath, () => {
                server.off('error', reject);
                resolve();
            });
        }).catch((err: unknown) => {
            this.host.output.appendLine(`[wf-lang ask] no socket: ${err instanceof Error ? err.message : String(err)}`);
            return undefined;
        });
        if (!server.listening) {
            return undefined;
        }
        this.elicitServer = server;
        this.elicitSocketPath = socketPath;
        return socketPath;
    }

    private stopElicitSocket(): void {
        const server = this.elicitServer;
        const socketPath = this.elicitSocketPath;
        this.elicitServer = undefined;
        this.elicitSocketPath = undefined;
        if (server) {
            server.close();
        }
        if (socketPath) {
            try {
                unlinkSync(socketPath);
            } catch {
                // already gone
            }
        }
    }

    /** The host's `askUser`, else a VS Code prompt: a quick pick over the
     *  choices, an input box otherwise; dismissing either declines. */
    private async answerQuestion(question: RunQuestion): Promise<RunAnswer> {
        const who = question.agent ? `Agent ${question.agent}` : 'An agent';
        this.host.output.appendLine(`[wf-lang ask] ${who}: ${question.question}`
            + (question.choices?.length ? ` [${question.choices.join(' | ')}]` : ''));
        let answer: RunAnswer | undefined;
        try {
            if (this.host.askUser) {
                answer = await this.host.askUser(question, this.elicitSourceUri ?? '');
            }
            if (answer) {
                // answered by the host
            } else if (question.choices && question.choices.length > 0) {
                const picked = await vscode.window.showQuickPick(question.choices, {
                    title: `${who} asks`,
                    placeHolder: question.question,
                    ignoreFocusOut: true
                });
                answer = picked === undefined ? { declined: true, reason: 'dismissed' } : { answer: picked };
            } else {
                const typed = await vscode.window.showInputBox({
                    title: `${who} asks`,
                    prompt: question.question,
                    placeHolder: question.context,
                    ignoreFocusOut: true
                });
                answer = typed === undefined ? { declined: true, reason: 'dismissed' } : { answer: typed };
            }
        } catch (err: unknown) {
            answer = { declined: true, reason: err instanceof Error ? err.message : String(err) };
        }
        this.host.output.appendLine(`[wf-lang ask] -> ${answer.declined ? `declined (${answer.reason ?? ''})` : answer.answer}`);
        return answer;
    }

    /**
     * The directory of the latest run of this workflow that started after
     * `startedAfterMs`; with `runId`, of the run of that id alone: a run of the
     * same file that another started after the driver's is never taken for it.
     */
    private async findLatestRunDir(opts: {
        baseOutDir: string;
        sourcePath: string;
        startedAfterMs: number;
        workflowName?: string;
        runId?: string;
    }): Promise<string | undefined> {
        const runLogPath = path.join(opts.baseOutDir, 'run-log.jsonl');
        let content: string;
        try {
            content = await fs.readFile(runLogPath, 'utf-8');
        } catch {
            return undefined;
        }

        const lines = content
            .split(/\r?\n/)
            .map(l => l.trim())
            .filter(l => l.length > 0);

        let latest: RunLogEntry | undefined;
        let latestTs = -1;

        for (const line of lines) {
            let entry: RunLogEntry;
            try {
                entry = JSON.parse(line) as RunLogEntry;
            } catch {
                continue;
            }

            if (opts.runId !== undefined) {
                if (entry.runId === opts.runId) {
                    latest = entry;
                }
                continue;
            }
            // The same file where the file system says so: a tool writes the path it read, a link's target.
            if (typeof entry.sourcePath !== 'string' || !(await sameFile(entry.sourcePath, opts.sourcePath))) {
                continue;
            }
            if (opts.workflowName && entry.workflowName !== opts.workflowName) {
                continue;
            }

            const startedMs = entry.startedAt ? Date.parse(entry.startedAt) : NaN;
            const finishedMs = entry.finishedAt ? Date.parse(entry.finishedAt) : NaN;
            const ts = Number.isFinite(finishedMs) ? finishedMs : startedMs;
            if (!Number.isFinite(ts) || ts < opts.startedAfterMs) {
                continue;
            }
            if (ts > latestTs) {
                latest = entry;
                latestTs = ts;
            }
        }

        return latest?.outDir;
    }


    /**
     * Starts the run's process and resolves with its exit code. `onSpawn` is
     * given the child as soon as it is made; `started` is told once its
     * process has started (the child's `spawn`), and `notStarted`, with the
     * system's error, when it could not be (an `error` before that). A child
     * that says nothing of its start (not a Node child process) has started
     * by its first output or its close without an error before.
     */
    private async spawnRun(
        inv: WorkflowCliInvocation,
        output: vscode.OutputChannel,
        onSpawn?: (child: cp.ChildProcessWithoutNullStreams) => void,
        wasStopRequested?: () => boolean,
        onStderr?: (text: string) => void,
        onClose?: (code: number | null, signal: NodeJS.Signals | null) => void,
        onStart?: { started?: () => void; notStarted?: (error: unknown) => void }
    ): Promise<number> {
        return await new Promise<number>((resolve) => {
            const child = spawnWorkflowProcess(inv);
            let startSaid: 'started' | 'not-started' | undefined;
            const started = (): void => {
                if (startSaid === undefined) {
                    startSaid = 'started';
                    onStart?.started?.();
                }
            };

            if (child.stdout && child.stderr) {
                onSpawn?.(child as cp.ChildProcessWithoutNullStreams);
            }

            child.once('spawn', started);
            child.stdout.on('data', (d) => {
                started();
                output.append(d.toString());
            });
            child.stderr.on('data', (d) => {
                started();
                const text = d.toString();
                output.append(text);
                onStderr?.(text);
            });
            child.on('close', (code, signal) => {
                started();
                const exitSummary = `\n[wf-lang] Process exited (code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''})\n`;
                output.append(exitSummary);
                onClose?.(code, signal);
                if (wasStopRequested?.()) {
                    output.append('[wf-lang] Run stopped by user request.\n');
                    resolve(130);
                    return;
                }
                if (typeof code === 'number' && code < 0) {
                    output.append('[wf-lang] Note: negative exit codes often indicate a spawn/system failure.\n');
                }
                resolve(code ?? 1);
            });
            child.on('error', (err) => {
                const msg = err instanceof Error ? err.message : String(err);
                output.append(`[wf-lang] Spawn error: ${msg}\n`);
                if (startSaid === undefined) {
                    startSaid = 'not-started';
                    onStart?.notStarted?.(err);
                }
                resolve(1);
            });
        });
    }

    /**
     * Resume the last failed run of `file`'s workflow from where it failed, if
     * the person agrees. Returns what happened, in words, for the agent that
     * asked: it proposed this after fixing the failure.
     *
     * `file` is the chat session's file. Navigating a hierarchy in place that
     * can be a nested workflow's file, not the root that ran; then the last run
     * that failed is the one meant.
     */
    async resumeFailedRun(file?: string): Promise<string> {
        if (!this.config.cliResumeArgs) {
            return 'This runtime cannot resume a run; ask the user to run the workflow again.';
        }
        const failed = (file ? this.failedRuns.get(file) : undefined)
            ?? (this.lastFailedFile ? this.failedRuns.get(this.lastFailedFile) : undefined);
        if (!failed) {
            return 'There is no failed run to resume: the workflow has run clean since, or has not failed in this session.';
        }
        if (this.activeRun) {
            return 'A run is already in progress; the failed run can be resumed once it ends.';
        }
        const refused = this.refusedResumes.get(path.resolve(failed.runDir));
        if (refused !== undefined) {
            // The runtime refused its resume: it is not offered again.
            return `${asSentence(refused)} The runtime made no run; its output is in the chat's Run tab. `
                + 'Ask the user to run the workflow again from its start.';
        }
        // Checked before the person is asked: they are not asked to agree to what cannot happen.
        const resumes = await this.howItResumes(failed.runDir);
        if (!offers(resumes)) {
            // The trace's own words for the platform's rule; the product's line, said as the runtime's.
            const why = resumes.how.own ? (resumes.why ? `: ${resumes.why}` : '.') : `.${saidByTheRuntime(resumes.how.line)}`;
            return `The failed run cannot be resumed${why} Ask the user to run the workflow again once the fix is in.`;
        }
        const RESUME = 'Resume';
        const NOT_NOW = 'Not now';
        const where = failureWhere(failed.failure);
        const of = failed.workflowName ? ` of ${failed.workflowName}` : '';
        const how = resumes.how;
        const line = productLine(resumes);
        const text = how.resume === 'from-start'
            ? (resumes.noStep
                ? `Resume the run${of} from its start? It failed${where ? ` in ${where}` : ''} with no step it can be resumed at.`
                : `Resume the run${of} from its start? It failed${where ? ` in ${where}` : ''}; it runs again from its start.`)
            : how.resume === 'by-tool'
                ? `Resume the run${of}? It failed${where ? ` in ${where}` : ''}.${saidByTheRuntime(line)}`
                : how.resume === 'at-step' && how.step === resumes.picked
                    ? `Resume the run${of} from where it failed${where ? ` (${where})` : ''}? What ran before is replayed, not run again.`
                    : `Resume the run${of} at step ${how.resume === 'at-step' ? how.step : 0}? It failed${where ? ` in ${where}` : ''}; what ran up to that step is replayed, not run again.`;
        // Asked in the chat that made the fix, where the person is; a VS Code
        // prompt only when no chat can ask.
        const answer = this.host.confirmInChat
            ? await this.host.confirmInChat({ title: 'Resume the failed run', text, choices: [RESUME, NOT_NOW] }, failed.sourceUri.toString())
            : undefined;
        const choice = answer
            ? answer.choice
            : await vscode.window.showInformationMessage(`The chat's fix is in. ${text}`, RESUME, NOT_NOW);
        if (choice !== RESUME) {
            return 'The user chose not to resume the run now.';
        }
        // Waited for until its process starts, not to its end: a run can
        // outlast a tool call. Its outcome shows on the diagram, and a new
        // failure is offered for fixing again.
        const done: DoneResume = {};
        const notStarted = await this.untilItStarts(() => this.runWorkflow({
            sourceUri: failed.sourceUri.toString(),
            workflowName: failed.workflowName,
            resumeFrom: failed.runDir,
            resumeAtLastStep: true
        }, { resumption: resumes, at: 'chat' }, done));
        if (notStarted !== undefined) {
            return `The run was not resumed: ${notStarted}`;
        }
        // The resume done at the press, which the product was asked about again: not the one the question offered.
        const words = done.how ? resumeWords({ how: done.how, picked: done.picked }, 'failed') : undefined;
        return `The run is resuming${words ? ` ${words}` : ''}. `
            + 'Its result will show on the diagram; if it fails again, the user is offered a new fix.';
    }

    /**
     * Starts a run (`start`) and waits until its process has started:
     * undefined then, or what kept it from starting.
     */
    private async untilItStarts(start: () => Promise<unknown>): Promise<string | undefined> {
        let onStart: (() => void) | undefined;
        const begun = new Promise<void>(resolve => {
            onStart = resolve;
            this.runStartListeners.add(onStart);
        });
        try {
            return await Promise.race([
                begun.then(() => undefined),
                start().then(result => (result && typeof result === 'object' && 'error' in result
                    ? String((result as { error: unknown }).error)
                    : 'it ended before its process started.'))
            ]);
        } finally {
            this.runStartListeners.delete(onStart!);
        }
    }

    /** The error a run recorded, if its record has one. */
    private async readRunFailure(runDir: string): Promise<RunFailure | undefined> {
        try {
            const record = JSON.parse(await fs.readFile(path.join(runDir, 'run.wf-run.json'), 'utf-8'));
            return failureOf(record?.error);
        } catch {
            return undefined;
        }
    }

    /**
     * The run log's line for the run in `runDir` where the run left no record
     * there: its folder holds none (`run.wf-run.json`), and its last line in
     * the run log of `baseOutDir` says so (`recordWritten: false`), holding
     * what the record would have said. Undefined otherwise: a folder that
     * holds a record, a last line without the field or with it true, no line.
     */
    private async noRecordLine(baseOutDir: string, runDir: string): Promise<RunLogEntry | undefined> {
        if (await fs.stat(path.join(runDir, 'run.wf-run.json')).then(() => true, () => false)) {
            return undefined;
        }
        let content: string;
        try {
            content = await fs.readFile(path.join(baseOutDir, 'run-log.jsonl'), 'utf-8');
        } catch {
            return undefined;
        }
        const id = path.basename(runDir);
        let last: RunLogEntry | undefined;
        for (const line of content.split(/\r?\n/)) {
            try {
                const entry = JSON.parse(line) as RunLogEntry;
                if (entry && (entry.runId === id || (typeof entry.outDir === 'string' && path.resolve(entry.outDir) === path.resolve(runDir)))) {
                    last = entry;
                }
            } catch {
                // Not a line of JSON.
            }
        }
        return last?.recordWritten === false ? last : undefined;
    }

    /**
     * What the run's record says of an error: `none` when there is no record
     * to read, `no-error` when it has none (the run finished), `error` when it
     * has one. Read as `readRunFailure` reads it.
     */
    private async readRunRecordError(runDir: string): Promise<'none' | 'error' | 'no-error'> {
        try {
            const record = JSON.parse(await fs.readFile(path.join(runDir, 'run.wf-run.json'), 'utf-8'));
            if (!record || typeof record !== 'object') {
                return 'none';
            }
            return record.error === undefined || record.error === null ? 'no-error' : 'error';
        } catch {
            return 'none';
        }
    }

    /**
     * Tell the person the run failed, and where. With a chat behind the
     * diagram, offer to have the chat find the cause and propose a fix: a new
     * session in plan mode, its first message the failure.
     */
    private async reportFailure(opts: {
        sourceUri: vscode.Uri;
        workflowName?: string;
        failure: RunFailure | undefined;
        exitCode: number;
        /** The signal that ended the run's process, where one did. */
        signal?: string;
        stderrTail: string;
        runDir?: string;
        resumes?: Resumption;
        output: vscode.OutputChannel;
    }): Promise<void> {
        const headline = failureHeadline(opts.failure, opts.exitCode, opts.signal);
        const FIX = 'Fix with AI';
        const OUTPUT = 'Show Output';
        const actions = this.host.startChatTask ? [FIX, OUTPUT] : [OUTPUT];
        const said = await this.productSaysOfFailure({
            file: opts.sourceUri.fsPath,
            ...(opts.workflowName ? { workflowName: opts.workflowName } : {}),
            ...(opts.runDir ? { runDir: opts.runDir } : {}),
            headline,
            exitCode: opts.exitCode
        });
        const own = (said?.actions ?? []).filter(action => !actions.includes(action.label));
        const choice = await vscode.window.showErrorMessage(said?.message ?? headline, ...own.map(action => action.label), ...actions);
        const picked = own.find(action => action.label === choice);
        if (picked) {
            try {
                await picked.run();
            } catch (error) {
                opts.output.appendLine(`[wf-lang] "${picked.label}" failed: ${error instanceof Error ? error.message : String(error)}`);
            }
            return;
        }
        if (choice === OUTPUT) {
            opts.output.show(true);
            return;
        }
        if (choice !== FIX || !this.host.startChatTask) {
            return;
        }
        const task: FixTask = fixTask({
            workflowName: opts.workflowName,
            sourceFile: opts.sourceUri.fsPath,
            failure: opts.failure,
            exitCode: opts.exitCode,
            ...(opts.signal ? { signal: opts.signal } : {}),
            stderrTail: opts.stderrTail,
            runDir: opts.runDir,
            // The platform's own rule offers the fix's resume as before; a
            // product's answer offers it unless the answer is none.
            canResume: !!this.config.cliResumeArgs && !!opts.runDir && (!opts.resumes || opts.resumes.how.own === true || offers(opts.resumes)),
            ...(opts.resumes && offers(opts.resumes) && !opts.resumes.how.own ? { resume: fixResume(opts.resumes) } : {})
        });
        const started = await this.host.startChatTask(task, opts.sourceUri.toString());
        if (!started) {
            void vscode.window.showWarningMessage('Open the chat on this diagram to have the failure looked at.');
        }
    }

    /**
     * The product's words for a failed run (`runFailed`), read: undefined
     * where it has none, throws, answers what is no message, or has not
     * answered in {@link RUN_FAILED_ANSWER_MS}. The failure is then said in
     * the platform's words, and a later answer is not read: one failure, one
     * message.
     */
    private async productSaysOfFailure(run: FailedRun): Promise<RunFailureSaid | undefined> {
        if (!this.config.runFailed) {
            return undefined;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const said = await Promise.race([
                Promise.resolve().then(() => this.config.runFailed!(run)),
                new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), RUN_FAILED_ANSWER_MS); })
            ]);
            if (typeof said?.message !== 'string' || !said.message.trim()) {
                return undefined;
            }
            const actions = Array.isArray(said.actions) ? said.actions : [];
            return {
                message: said.message.trim(),
                actions: actions.filter(action => typeof action?.label === 'string' && action.label.trim() !== '' && typeof action.run === 'function')
            };
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            this.host.output.appendLine(`[wf-lang] The product could not say why the run failed (${why}).`);
            return undefined;
        } finally {
            clearTimeout(timer);
        }
    }

    /** Tell the person a resume the runtime refused could not be made (`refusedResume`), with its output to show. */
    private async reportRefusedResume(message: string, output: vscode.OutputChannel): Promise<void> {
        const OUTPUT = 'Show Output';
        if (await vscode.window.showErrorMessage(message, OUTPUT) === OUTPUT) {
            output.show(true);
        }
    }

    /**
     * How the run in `runDir` that stopped or failed is resumed where it
     * ended, as its product answers (`cliResumeHow`), asked with its queue
     * trace's last step or, where the trace gives none, why. A trace of a
     * runtime that cannot resume at a step is not asked about: it is not
     * resumed. The one fact every message about such a resume reads.
     */
    private async howItResumes(runDir: string): Promise<Resumption> {
        const found = await resumeStepFor(runDir, { atLastStep: true });
        if ('step' in found) {
            return { how: productResumeHow(runDir, { step: found.step }, this.config.cliResumeHow), picked: found.step };
        }
        if (found.noStep !== undefined) {
            return { how: productResumeHow(runDir, { noStep: found.noStep }, this.config.cliResumeHow), noStep: true, why: found.error };
        }
        return { how: { resume: 'none', own: true }, why: found.error };
    }

    /**
     * Tell the person a run stopped by stages was stopped, and, where it can
     * be resumed (`runDir` given), offer to resume it from where it stopped,
     * as the chat's fix resumes a failed run. A stop the person asked for is
     * no failure: nothing is offered to fix.
     */
    private async reportStop(opts: {
        sourceUri: vscode.Uri;
        workflowName?: string;
        runDir?: string;
        resumes?: Resumption;
        output: vscode.OutputChannel;
    }): Promise<void> {
        const which = opts.workflowName ? `The run of ${opts.workflowName}` : 'The run';
        const RESUME = 'Resume';
        const OUTPUT = 'Show Output';
        const resumes = opts.runDir && opts.resumes && offers(opts.resumes) ? opts.resumes : undefined;
        const words = resumes ? resumeWords(resumes, 'stopped') : undefined;
        const choice = resumes
            ? await vscode.window.showInformationMessage(`${which} was stopped. It can be resumed${words ? ` ${words}` : ''}.`, RESUME, OUTPUT)
            : await vscode.window.showInformationMessage(`${which} was stopped.`, OUTPUT);
        if (choice === OUTPUT) {
            opts.output.show(true);
        } else if (choice === RESUME && opts.runDir && resumes) {
            // Never rejects: what keeps the resume from starting is told to the person.
            void this.runWorkflow({
                sourceUri: opts.sourceUri.toString(),
                workflowName: opts.workflowName,
                resumeFrom: opts.runDir,
                resumeAtLastStep: true
            }, { resumption: resumes, at: 'end' });
        }
    }

    /** Tells the chat's waits, and the platform, how the run of `run` ended: one that throws keeps none of the others from hearing it. */
    private tellRunEnd(end: RunEnd, run: { sourceUri: vscode.Uri; workflowName?: string }): void {
        for (const listener of [...this.runEndListeners]) {
            try {
                listener(end);
            } catch {
                // A wait that failed is its own; the run has ended all the same.
            }
        }
        if (this.host.runEnded) {
            try {
                this.host.runEnded({
                    sourceUri: run.sourceUri.toString(),
                    ...(run.workflowName ? { scope: run.workflowName } : {}),
                    outcome: end.kind,
                    ...(end.runDir ? { runDir: end.runDir } : {}),
                    ...(end.kind === 'failed' ? { headline: end.headline } : {}),
                    ...(end.kind === 'failed' && end.cause === 'refused' ? { resumeRefused: true } : {})
                });
            } catch {
                // What a product does with the end is its own; the run has ended all the same.
            }
        }
    }

    /**
     * The chat's `run_workflow`: the IDE's own run of the file, so the diagram
     * shows it running and the chat's Run tab its log, where a run the agent
     * starts in its shell shows nowhere. A workflow with inputs is not started
     * until each has a value: the agent is told which, to ask the person. The
     * call waits for the run to end, up to `waitSeconds`, and says how it ended
     * and where its outputs are; a run of the file already going is waited on,
     * not started again.
     */
    async runFromChat(args: RunFromChatArgs): Promise<string> {
        if (!args.file) {
            return 'Name the workflow file to run.';
        }
        const sourceUri = vscode.Uri.file(args.file);
        const waitMs = Math.min(Math.max(Number(args.waitSeconds ?? 60) || 0, 0), 600) * 1000;
        if (this.activeRun) {
            if (this.activeRun.sourceUri.fsPath !== sourceUri.fsPath) {
                return `Another workflow is running (${path.basename(this.activeRun.sourceUri.fsPath)}); this one can run once it ends.`;
            }
            // Read before the wait: the run is no longer active once it has ended.
            const runningName = this.activeRun.workflowName;
            return this.describeRunEnd(await this.nextRunEnd(waitMs), runningName, waitMs);
        }
        if (this.askingForInputs) {
            return 'A run is waiting for the person to give its inputs in the editor.';
        }
        let workflowName = typeof args.workflowName === 'string' && args.workflowName.trim() ? args.workflowName.trim() : undefined;
        const inputs: Record<string, string> = Object.fromEntries(
            Object.entries(args.inputs ?? {}).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)])
        );
        if (!this.config.planRun && Object.keys(inputs).length > 0) {
            // Only a run whose inputs the plan names hands them on: dropped, they would start a
            // run with no tokens that "finishes" with nothing to show.
            return 'Not started: runs here take no inputs from the chat. Start it again without `inputs`.';
        }
        let planned: PlannedRun | undefined;
        if (this.config.planRun) {
            const plan = await this.planOf(sourceUri, workflowName);
            planned = plan.planned;
            if (!planned && Object.keys(inputs).length > 0) {
                // The plan names the inputs; without it the run would drop them all.
                return plan.failure !== undefined
                    ? `Not started: what the run takes could not be found out (${plan.failure}), so its inputs cannot be handed on.`
                    : 'Not started: the workflow could not be planned, so its inputs cannot be handed on. '
                        + 'Call validate_workflow to see why, and fix that first.';
            }
            workflowName ??= planned?.workflowName;
            const unknown = planned ? Object.keys(inputs).filter(name => !planned.inputs.some(input => input.name === name)) : [];
            if (unknown.length > 0) {
                const known = planned!.inputs.map(input => input.name).join(', ') || 'none';
                return `Not started: ${workflowName ?? 'the workflow'} has no input ${unknown.map(name => `'${name}'`).join(', ')}; its inputs are ${known}.`;
            }
            const missing = (planned?.inputs ?? []).filter(input => inputs[input.name] === undefined);
            if (missing.length > 0) {
                const list = missing.map(input => `${input.name}${input.type ? ` (${input.type})` : ''}`).join(', ');
                return `Not started: ${workflowName ?? 'the workflow'} takes the input${missing.length > 1 ? 's' : ''} ${list}. `
                    + 'Pass a value for each in `inputs` (text as it is, a number as digits, a File as a path; "" gives that input no token), '
                    + 'and ask the user for any you do not know.';
            }
        }
        // The wait is timed from the call: a product asked before the run
        // (`beforeRun`) may wait on the person, and the call is not held past its bound.
        const calledAt = Date.now();
        let ended: Promise<RunEnd | undefined> | undefined;
        let onStart: (() => void) | undefined;
        const begun = new Promise<void>(resolve => {
            onStart = (): void => {
                this.runStartListeners.delete(onStart!);
                ended = this.nextRunEnd(Math.max(0, waitMs - (Date.now() - calledAt)));
                resolve();
            };
            this.runStartListeners.add(onStart);
        });
        const started = this.runWorkflow({ sourceUri: sourceUri.toString(), workflowName, inputs, askInputs: false, planned }, undefined, undefined, 'chat');
        let timer: ReturnType<typeof setTimeout> | undefined;
        const early = await Promise.race([
            begun.then(() => undefined),
            started.then(result => (result && typeof result === 'object' && 'error' in result
                ? String((result as { error: unknown }).error)
                : 'it ended before its process started.')),
            new Promise<'unanswered'>(resolve => { timer = setTimeout(() => resolve('unanswered'), waitMs); })
        ]).finally(() => clearTimeout(timer));
        if (!ended) {
            this.runStartListeners.delete(onStart!);
            if (early === 'unanswered') {
                return this.beforeRunWaits.has(sourceUri.fsPath)
                    ? `The run has not started after ${Math.round(waitMs / 1000)} s: it waits for the user's answer before it starts. `
                        + 'Call run_workflow again on this file later; the user can end the wait with Stop.'
                    : `The run has not started after ${Math.round(waitMs / 1000)} s: it is still being started. Call run_workflow again on this file to wait for it.`;
            }
            return `The run did not start: ${early ?? 'it ended before its process started.'}`;
        }
        return this.describeRunEnd(await ended, workflowName, waitMs);
    }

    /** The end of the run in progress or the next one, or `undefined` after `waitMs`. */
    private nextRunEnd(waitMs: number): Promise<RunEnd | undefined> {
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.runEndListeners.delete(listener);
                resolve(undefined);
            }, waitMs);
            const listener = (end: RunEnd): void => {
                clearTimeout(timer);
                this.runEndListeners.delete(listener);
                resolve(end);
            };
            this.runEndListeners.add(listener);
        });
    }

    private async describeRunEnd(end: RunEnd | undefined, workflowName: string | undefined, waitMs: number): Promise<string> {
        const which = workflowName ? `The run of ${workflowName}` : 'The run';
        if (!end) {
            return `${which} is still going after ${Math.round(waitMs / 1000)} s: the diagram shows it as it runs, and the chat's Run tab its log. `
                + 'Call run_workflow again on the file to wait for it to end.';
        }
        if (end.kind === 'stopped') {
            const line = productLine(end.resumes);
            const words = end.resumes ? resumeWords(end.resumes, 'stopped') : undefined;
            return (end.resumes && offers(end.resumes) && end.runDir
                ? `${which} was stopped. ${recordsAre(end.runDir, end.noRecord)}; the user can resume it${words ? ` ${words}` : ''}.`
                : `${which} was stopped.`) + saidByTheRuntime(line);
        }
        if (end.kind === 'failed' && end.cause === 'refused') {
            return `${which} was not resumed: ${asSentence(end.headline)} The runtime made no run; its output is in the chat's Run tab. `
                + 'Ask the user to run the workflow again from its start.';
        }
        if (end.kind === 'failed' && end.cause === 'not-started') {
            return `${which} did not start: ${end.headline} Its output is in the chat's Run tab.`;
        }
        if (end.kind === 'failed') {
            const line = productLine(end.resumes);
            // Without a product's answer, as before: the fix's resume is told as one where it failed.
            const resumes = end.resumes && !end.resumes.how.own ? end.resumes : undefined;
            const words = resumes ? resumeWords(resumes, 'failed') : 'from where it failed';
            const after = resumes && !offers(resumes)
                ? 'The user is offered to have it looked at.'
                : `The user is offered to have it looked at; after a fix, resume_failed_run resumes it${words ? ` ${words}` : ''}.`;
            return `${which} failed: ${end.headline}${end.runDir ? ` ${recordsAre(end.runDir, end.noRecord)}.` : ''} ${after}` + saidByTheRuntime(line);
        }
        const outputs = end.runDir ? await this.runOutputs(end.runDir) : [];
        if (!end.runDir) {
            return `${which} finished.`;
        }
        return outputs.length > 0
            ? `${which} finished. Its outputs:\n${outputs.map(file => `- ${file}`).join('\n')}`
            : `${which} finished, but made no output: an input without a token, or a node that never fired. Its records are in ${end.runDir}.`;
    }

    /**
     * What a finished run gave for the workflow's outputs, as its summary in
     * the chat lists it, one line an entry:
     *
     * - first what the run's record (`run.wf-run.json`) names in its
     *   `outputs` (each output port with the list of its values): each value
     *   that is an absolute path to a file or a folder that is there,
     *   `<port>: <path>`, port by port in the record's order, a folder as the
     *   file the product's open rule names in its place (the one report it
     *   holds, say), else as the folder with a `/` at its end;
     * - then the files at the top of the run's folder but its `run.` records
     *   that the record did not name: a value that is no file (a number, a
     *   text) is recorded as itself, and the file the runtime writes for it
     *   there is listed so (the whole listing where there is no record, or it
     *   has no `outputs`).
     *
     * At most {@link OUTPUTS_PER_PORT} values of one port and
     * {@link OUTPUTS_AT_MOST} entries in all, each cut said as "and N more";
     * the open rule is asked only of the folders listed. A path is said with
     * its control characters escaped, so that no name makes a line of its own.
     */
    private async runOutputs(runDir: string): Promise<string[]> {
        const recorded = await this.recordedOutputs(runDir) ?? [];
        const named = new Set(recorded.map(entry => path.resolve(entry.at)));
        let top: string[] = [];
        try {
            top = (await fs.readdir(runDir, { withFileTypes: true }))
                .filter(entry => entry.isFile() && !entry.name.startsWith('run.'))
                .map(entry => path.join(runDir, entry.name))
                .filter(file => !named.has(path.resolve(file)))
                .sort();
        } catch {
            // No folder to read: the record's word alone.
        }
        const lines: Array<Promise<string>> = [];
        let room = CliRunDriver.OUTPUTS_AT_MOST;
        const ports = new Map<string, Array<{ at: string; folder: boolean }>>();
        for (const entry of recorded) {
            ports.set(entry.port, [...(ports.get(entry.port) ?? []), entry]);
        }
        for (const [port, entries] of ports) {
            const shown = entries.slice(0, Math.max(0, Math.min(CliRunDriver.OUTPUTS_PER_PORT, room)));
            room -= shown.length;
            for (const entry of shown) {
                lines.push((entry.folder ? this.listedFolder(entry.at) : Promise.resolve(entry.at)).then(at => `${said(port)}: ${said(at)}`));
            }
            if (entries.length > shown.length) {
                lines.push(Promise.resolve(`${said(port)}: and ${entries.length - shown.length} more`));
            }
        }
        const files = top.slice(0, Math.max(0, room));
        for (const file of files) {
            lines.push(Promise.resolve(said(file)));
        }
        if (top.length > files.length) {
            lines.push(Promise.resolve(`and ${top.length - files.length} more files at the top of the run's folder`));
        }
        return Promise.all(lines);
    }

    /** How many values of one port a run's summary lists, and how many entries in all. */
    private static readonly OUTPUTS_PER_PORT = 5;
    private static readonly OUTPUTS_AT_MOST = 30;

    /**
     * The values of the record's `outputs` that are an absolute path to a file
     * or a folder that is there, with their port, in the record's order; none
     * where there is no record or its `outputs` is not an object of ports.
     */
    private async recordedOutputs(runDir: string): Promise<Array<{ port: string; at: string; folder: boolean }> | undefined> {
        let outputs: unknown;
        try {
            outputs = (JSON.parse(await fs.readFile(path.join(runDir, 'run.wf-run.json'), 'utf-8')) as { outputs?: unknown })?.outputs;
        } catch {
            return undefined;
        }
        if (!outputs || typeof outputs !== 'object' || Array.isArray(outputs)) {
            return undefined;
        }
        const ports = await Promise.all(Object.entries(outputs as Record<string, unknown>).map(async ([port, values]) => {
            const paths = (Array.isArray(values) ? values : [values])
                .filter((value): value is string => typeof value === 'string' && path.isAbsolute(value));
            const entries = await Promise.all(paths.map(async at => {
                const stat = await fs.stat(at).catch(() => undefined);
                return stat?.isDirectory() || stat?.isFile() ? { port, at, folder: stat.isDirectory() } : undefined;
            }));
            return entries.filter((entry): entry is { port: string; at: string; folder: boolean } => entry !== undefined);
        }));
        return ports.flat();
    }

    /** A folder output as a finished run's summary lists it: the file the open rule names, else the folder. */
    private async listedFolder(folder: string): Promise<string> {
        const rule = this.config.openTargetOf;
        if (rule) {
            try {
                const named = await Promise.race([
                    rule(vscode.Uri.file(folder).toString()),
                    new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), CliRunDriver.OPEN_TARGET_WAIT_MS))
                ]);
                const uri = typeof named === 'string' && named.trim() !== '' ? vscode.Uri.parse(named.trim()) : undefined;
                if (uri?.scheme === 'file') {
                    return uri.fsPath;
                }
            } catch {
                // The folder, as an open of it would open it.
            }
        }
        return folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`;
    }

    /** How long the summary waits for the product's open rule for one folder (as an open does). */
    private static readonly OPEN_TARGET_WAIT_MS = 3000;

    private inputMemoryKey(sourceUri: vscode.Uri, workflowName: string | undefined, input: string): string {
        return `${sourceUri.toString()}#${workflowName ?? ''}#${input}`;
    }

    /**
     * Ask for the value of one input of the run: a file for a `File` input, text
     * otherwise, offering the value given last time. `undefined` when the person
     * cancelled the run; an empty string runs it with no token on that input.
     */
    private async askRunInput(
        sourceUri: vscode.Uri,
        workflowName: string | undefined,
        input: { name: string; type?: string },
        index: number,
        count: number
    ): Promise<string | undefined> {
        const last = this.lastInputValues.get(this.inputMemoryKey(sourceUri, workflowName, input.name));
        const title = `Run ${workflowName ?? path.basename(sourceUri.fsPath)}: input ${index + 1} of ${count}`;
        if (/(^|\.)File$/.test((input.type ?? '').trim())) {
            const picked = await vscode.window.showOpenDialog({
                title: `${title}, '${input.name}' (a file)`,
                openLabel: `Use as ${input.name}`,
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                defaultUri: last ? vscode.Uri.file(last) : vscode.Uri.file(path.dirname(sourceUri.fsPath))
            });
            return picked?.[0]?.fsPath;
        }
        return vscode.window.showInputBox({
            title,
            prompt: `Type a value for '${input.name}'${input.type ? ` (${input.type})` : ''}. Leave it empty to send nothing.`,
            value: last ?? '',
            ignoreFocusOut: true
        });
    }

    private async stopWorkflow(): Promise<{ ok: boolean; message: string }> {
        const active = this.activeRun;
        if (!active && this.beforeRunWaits.size > 0) {
            // A run waiting to start: the one of the diagram in front, else every one.
            let front: string | undefined;
            try {
                front = this.getActiveWorkflowDiagramUri()?.fsPath;
            } catch {
                front = undefined;
            }
            this.endBeforeRunWaits('stop', front !== undefined && this.beforeRunWaits.has(front) ? front : undefined);
            return { ok: true, message: 'The run was stopped before it started.' };
        }
        if (!active) {
            // Said for a moment: a notification that stayed would outlive the moment it is true.
            const message = 'No workflow run is currently active.';
            CliRunDriver.sayForAMoment(message);
            return { ok: false, message };
        }

        const stages = this.config.runStop;
        if (stages && stopsByStages(stages)) {
            return this.stopByStages(active, stages);
        }
        const saysWhy = Boolean(stages) && !active.stagesFallbackSaid;

        const signalled = requestWorkflowStop(active, () => this.activeRun === active);
        if (signalled) {
            // A run Stop ended is a stopped run in its history too.
            void CliRunDriver.recordRunStop(active, 'stop');
            CliRunDriver.whateverHappens(() => active.say?.('stopping (SIGTERM sent)'));
        }

        if (stages && saysWhy) {
            // Said once a run, where whoever pressed Stop reads it: after the
            // signal, which a line the output cannot take must not cost.
            active.stagesFallbackSaid = true;
            const fault = stopStagesFault(stages);
            sayToRunOutput(active.output, fault
                ? `[wf-lang] The product's stop by stages cannot be used (${fault}): the run is stopped as any other run is.`
                : '[wf-lang] On Windows a run is not stopped by stages: Node cannot send a console Ctrl-C to its process group. It is stopped as any other run is.');
        }

        if (!signalled) {
            const message = 'The run could not be signalled: it may have ended already.';
            CliRunDriver.sayForAMoment(message);
            return { ok: false, message };
        }
        // Said on the run's progress, which ends with the run: no notification of its own.
        return { ok: true, message: 'Stop requested for workflow run.' };
    }

    /**
     * A press of Stop on a run stopped by stages: its next stage. The diagram's
     * Stop control and the run's progress notification say that the run is
     * stopping and what the next press does. The stop opens no notification
     * of its own: VS Code closes none it has shown, so it would stay after the
     * stop is over and after the run has ended, a reloaded window's included,
     * while the run's progress notification ends with the run.
     */
    private stopByStages(active: ActiveWorkflowRun, stages: WorkflowStopStages): { ok: boolean; message: string } {
        const press = requestWorkflowStopByStages(active, stages, () => this.activeRun === active);
        if (press?.ignored) {
            // A double-click: the output says so, and nothing else is told.
            return { ok: false, message: 'Ignored: Stop was pressed again at once, as the same press.' };
        }
        if (!press || !press.sent) {
            // Said for a moment: the run it is about may be gone.
            const message = 'The run could not be signalled: it may have ended already.';
            CliRunDriver.sayForAMoment(message);
            return { ok: false, message };
        }
        void CliRunDriver.recordRunStop(active, 'stop');
        this.tellStopState(active, { type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: press.next });
        if (press.kill) {
            CliRunDriver.whateverHappens(() => active.say?.('being killed'));
            return { ok: true, message: 'The run is being killed (SIGKILL).' };
        }
        // Where the next press is when the diagram is closed: the stop command, by its title in the palette.
        const title = this.stopCommandTitle();
        CliRunDriver.whateverHappens(() => active.say?.(title
            ? `stopping (Stop again, or "${title}": ${press.next})`
            : `stopping (Stop again: ${press.next})`));
        return { ok: true, message: `The run is stopping (${press.signal} sent).` };
    }

    /** Tells the diagram of `run` how its stop stands; one that cannot be told is left as it is. */
    private tellStopState(run: ActiveWorkflowRun, event: RunStopEvent): void {
        try {
            this.host.overlay.emitEvents(run.sourceUri.toString(), [event]);
        } catch {
            // The diagram's Stop says less; the stop itself goes on.
        }
    }

    /**
     * The product's answer before a run (`beforeRun`), read: arguments that
     * are not a list of strings are said and left out, and a question that
     * throws or rejects is said and the run goes as asked, since a check that
     * could not be made stops no run. No time bound: a person may answer a
     * dialog. The wait is the run's, and the person can end it: Stop, or a
     * close of the diagram that asked or of the window, ends it (`ended`), the
     * product's signal aborted and a later answer not read.
     */
    private async askBeforeRun(question: Omit<BeforeRunQuestion, 'signal'>): Promise<
        { go: true; args: string[] } | { go: false; said?: string } | { ended: 'stop' | 'closed' }
    > {
        const abort = new AbortController();
        this.beforeRunWaits.set(question.file, { abort, hadDiagram: this.diagramOpen(question.file) });
        const ended = new Promise<{ ended: 'stop' | 'closed' }>(resolve => {
            abort.signal.addEventListener('abort', () => resolve({ ended: abort.signal.reason === 'closed' ? 'closed' : 'stop' }), { once: true });
        });
        let answer: unknown;
        try {
            const raced = await Promise.race([
                Promise.resolve().then(() => this.config.beforeRun!({ ...question, signal: abort.signal })).then(value => ({ value })),
                ended
            ]);
            if ('ended' in raced) {
                return raced;
            }
            answer = raced.value;
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            this.host.output.appendLine(`[wf-lang] The product's check before the run could not be made (${why}); the run starts as asked.`);
            return { go: true, args: [] };
        } finally {
            this.beforeRunWaits.delete(question.file);
        }
        const given = answer && typeof answer === 'object' ? answer as { go?: unknown; args?: unknown; said?: unknown } : undefined;
        if (given?.go === false) {
            return { go: false, ...(typeof given.said === 'string' ? { said: given.said } : {}) };
        }
        if (given?.go !== true) {
            this.host.output.appendLine(`[wf-lang] The product's answer before the run says neither go nor stop; the run starts as asked.`);
            return { go: true, args: [] };
        }
        if (given.args === undefined) {
            return { go: true, args: [] };
        }
        if (!Array.isArray(given.args) || !given.args.every(arg => typeof arg === 'string')) {
            this.host.output.appendLine(`[wf-lang] The arguments the product gave this run are ignored: they are not a list of strings (${describeValue(given.args)}).`);
            return { go: true, args: [] };
        }
        return { go: true, args: [...given.args] };
    }

    /** Whether a diagram of `file` is open in a tab of the window. */
    private diagramOpen(file: string): boolean {
        try {
            return vscode.window.tabGroups.all.some(group => group.tabs.some(tab => {
                const input: any = tab.input;
                return input && typeof input === 'object' && input.viewType === this.config.customEditorViewType
                    && input.uri?.fsPath === file;
            }));
        } catch {
            return false;
        }
    }

    /**
     * Ends the waits before a run (`beforeRun`): of `file`, or every one.
     * `closed` for the close of the diagram or the window, `stop` for Stop.
     */
    private endBeforeRunWaits(how: 'stop' | 'closed', file?: string): number {
        let count = 0;
        for (const [each, wait] of [...this.beforeRunWaits]) {
            if (file === undefined || each === file) {
                wait.abort.abort(how);
                count += 1;
            }
        }
        return count;
    }

    /** The plan of a run. A plan that fails is none; why is in the run output, and in `failure`. */
    private async planOf(sourceUri: vscode.Uri, workflowName: string | undefined): Promise<{ planned?: PlannedRun; failure?: string }> {
        try {
            return { planned: await this.config.planRun?.(sourceUri, workflowName) };
        } catch (error) {
            const failure = error instanceof Error ? error.message : String(error);
            this.host.output.appendLine(`[wf-lang] What the run takes could not be found out: ${failure}`);
            return { failure };
        }
    }

    /**
     * Runs a workflow, or resumes the run in `args.resumeFrom`. `offered` is
     * how the door that resumes it offered the resume, and where (Resume of a
     * stopped run when it ended, the chat's question for a failed run), so
     * that a resume the product now answers otherwise is told as that. `done`
     * is given, before the run's process starts, the resume done: the
     * product's answer at this press. Never rejects before the run's process
     * starts: what threw on the way is told to the person and returned as the
     * error (`couldNotStart`).
     */
    private async runWorkflow(
        args?: RunWorkflowArgs,
        offered?: { resumption: Resumption; at: OfferedAt },
        done?: DoneResume,
        door?: RunDoor
    ): Promise<unknown> {
        const run = { started: false };
        try {
            return await this.runWorkflowOnce(args, offered, run, done ?? {}, door);
        } catch (error) {
            if (run.started) {
                throw error;
            }
            const message = couldNotStart(args, error);
            vscode.window.showErrorMessage(message);
            return toldError(message);
        } finally {
            if (this.startingRun === run) {
                this.startingRun = undefined;
            }
        }
    }

    private async runWorkflowOnce(
        args: RunWorkflowArgs | undefined,
        offeredAt: { resumption: Resumption; at: OfferedAt } | undefined,
        begun: { started: boolean },
        done: DoneResume,
        givenDoor?: RunDoor
    ): Promise<unknown> {
        const offered = offeredAt?.resumption;
        if (this.activeRun) {
            const runningLabel = this.activeRun.workflowName?.trim() || path.basename(this.activeRun.sourceUri.fsPath);
            // Short enough for the one line of a notification that closes by itself.
            const message = `A workflow run is already active (${runningLabel}): stop it first.`;
            // For a moment: that run will end, and a notification that stayed would outlive it.
            CliRunDriver.sayForAMoment(message);
            return toldError(message);
        }

        const runStartedAtMs = Date.now();
        const sourceUriStr = args?.sourceUri;
        const sourceUri = sourceUriStr ? vscode.Uri.parse(sourceUriStr) : this.getActiveWorkflowDiagramUri();
        if (!sourceUri) {
            vscode.window.showWarningMessage('No active workflow diagram found. Focus an open diagram and try again.');
            return toldError('No active workflow diagram found');
        }

        let workflowName = typeof args?.workflowName === 'string' && args.workflowName.trim() ? args.workflowName.trim() : undefined;
        const namespaceName = typeof args?.namespaceName === 'string' && args.namespaceName.trim() ? args.namespaceName.trim() : undefined;

        // A new run (a resumed one replays its own): the workflow the diagram
        // shows when the caller named none -- the command palette names none,
        // and a file that imports a workflow defines two -- and a value for
        // each of its inputs, asked for, since a run without them makes no
        // token there and "finishes" with nothing to show.
        const inputArgs: string[] = [];
        const givenInputs: CliRunRequest['inputs'] = [];
        // The values of a new run's inputs, as given or typed, for `again`.
        const typedInputs: Record<string, string> = {};
        const resuming = typeof args?.resumeFrom === 'string' && args.resumeFrom.trim() !== '';
        // A namespace's run is not the diagram's workflow: its inputs are not the plan's.
        const namespaceOnly = Boolean(namespaceName) && !workflowName;
        const resumesAfresh = resuming && Boolean(this.config.cliRunArgs);
        const plans = !namespaceOnly && (!resuming || resumesAfresh) && Boolean(this.config.planRun);
        if (plans && this.askingForInputs) {
            const message = 'A run is waiting for its inputs: answer or cancel it first.';
            // For a moment: the wait will end, and a notification that stayed would outlive it.
            CliRunDriver.sayForAMoment(message);
            return toldError(message);
        }
        // Claimed before the first wait: a second press in the same moment
        // (the notice's Resume and the run command, say) starts no second run.
        if (this.beforeRunWaits.has(sourceUri.fsPath)) {
            const message = 'A run of this workflow is waiting to start: answer what it asks, or press Stop to end the wait.';
            CliRunDriver.sayForAMoment(message);
            return toldError(message);
        }
        if (this.startingRun) {
            const message = 'A workflow run is starting: wait for it, and stop it first if needed.';
            CliRunDriver.sayForAMoment(message);
            return toldError(message);
        }
        this.startingRun = begun;
        if (plans && !resuming) {
            this.askingForInputs = true;
            try {
                const planned = args?.planned ?? (await this.planOf(sourceUri, workflowName)).planned;
                if (!workflowName && !namespaceName && planned?.workflowName) {
                    workflowName = planned.workflowName;
                }
                const inputs = planned?.inputs ?? [];
                for (const [index, input] of inputs.entries()) {
                    // Every value given, an empty one too: what starts this run again asks for none.
                    const given = args?.inputs?.[input.name];
                    const value = given !== undefined
                        ? String(given)
                        : args?.askInputs === false
                            ? ''
                            : await this.askRunInput(sourceUri, workflowName, input, index, inputs.length);
                    if (value === undefined) {
                        return { error: `Run cancelled: no value was given for the input '${input.name}'.` };
                    }
                    typedInputs[input.name] = value;
                    if (value !== '') {
                        this.lastInputValues.set(this.inputMemoryKey(sourceUri, workflowName, input.name), value);
                        inputArgs.push('--input', `${input.name}=${runInputValue(value, input.type)}`);
                        givenInputs.push({ name: input.name, value, ...(input.type ? { type: input.type } : {}) });
                    }
                }
            } finally {
                this.askingForInputs = false;
            }
        }
        // A resume asks for nothing, since the firings up to the step are
        // replayed; a CLI with a `run` of its own is started afresh all the
        // same, and takes the values it took before. The ones remembered for
        // this file go to it, and an input never given a value is left out.
        if (plans && resuming) {
            // No second run starts while the plan is on its way.
            this.askingForInputs = true;
            const { planned } = await this.planOf(sourceUri, workflowName).finally(() => {
                this.askingForInputs = false;
            });
            if (!workflowName && !namespaceName && planned?.workflowName) {
                workflowName = planned.workflowName;
            }
            for (const input of planned?.inputs ?? []) {
                const value = this.lastInputValues.get(this.inputMemoryKey(sourceUri, workflowName, input.name));
                if (value) {
                    givenInputs.push({ name: input.name, value, ...(input.type ? { type: input.type } : {}) });
                }
            }
        }

        const runOutDir = this.runOutDirOf(sourceUri);
        // The run's id, made before its start and given to its command line (`run-id.ts`), unless the
        // person's arguments for this run give one of their own (below).
        let runId = newRunId();

        const isPython = sourceUri.fsPath.endsWith('.py');
        // The run root and the CLI by the rules `runCli` starts a product's CLI by too (`cli-invocation.ts`).
        const leftOut: string[] = [];
        const cli = await resolveCliInvocation(this.config, sourceUri, isPython, message => leftOut.push(message));
        if (!cli) {
            const message = noCliCommandMessage(this.config);
            vscode.window.showErrorMessage(message);
            return toldError(message);
        }

        const output = this.host.output;
        output.show(true);
        // This run's own arguments, read once and kept nowhere but this run's
        // command line: no rerun or resume started from it inherits them.
        const oneRun = oneRunArgsOf(args);
        if (oneRun.said) {
            output.appendLine(`[wf-lang] ${oneRun.said}`);
        }

        // A product whose CLI has a `run` of its own says what a run takes;
        // then none of the runtime's flags below are added either.
        const ownRunArgs = this.config.cliRunArgs;
        const cliArgs: string[] = [...cli.argsPrefix];
        if (ownRunArgs) {
            const productArgs = [...ownRunArgs({
                file: sourceUri.fsPath,
                outDir: runOutDir,
                ...(workflowName ? { workflowName } : {}),
                ...(namespaceName ? { namespaceName } : {}),
                inputs: givenInputs,
                runId
            })];
            // The person's own id for this run, in the flag the product gives the id by: the run's, and the
            // driver's left off the line.
            const flag = idFlagIn(productArgs, runId);
            const persons = flag !== undefined ? idGivenBy(oneRun.args, flag.flag) : undefined;
            if (flag !== undefined && persons !== undefined) {
                productArgs.splice(flag.index, flag.count);
                runId = persons;
            }
            cliArgs.push(...productArgs);
        } else {
            const persons = idGivenBy(oneRun.args, '--run-id');
            if (persons !== undefined) {
                runId = persons;
            }
            cliArgs.push('run', sourceUri.fsPath, '--out-dir', runOutDir, '--keep-intermediates', ...(persons === undefined ? ['--run-id', runId] : []));
            if (workflowName && namespaceName) {
                cliArgs.push('--workflow', `${namespaceName}.${workflowName}`);
            } else if (workflowName) {
                cliArgs.push('--workflow', workflowName);
            }
            if (namespaceName && !workflowName) {
                cliArgs.push('--namespace', namespaceName);
            }
            cliArgs.push(...inputArgs);
        }

        // Resume a run at a step the stepper shows, or before a node's last
        // firing: the firings up to it are replayed by the runtime, not run.
        const resumeFrom = typeof args?.resumeFrom === 'string' && args.resumeFrom.trim() ? args.resumeFrom.trim() : undefined;
        if (resumeFrom) {
            if (!this.config.cliResumeArgs) {
                const message = 'This runtime cannot resume a run at a step.';
                vscode.window.showErrorMessage(message);
                return toldError(message);
            }
            const atLastStep = args?.resumeAtLastStep === true;
            const resolved = await resumeStepFor(resumeFrom, {
                atStep: args?.atStep,
                atLastStep,
                actor: typeof args?.resumeAtActor === 'string' && args.resumeAtActor.trim() ? args.resumeAtActor.trim() : undefined
            });
            // The product is asked again: its answer now is the one done. A
            // run whose trace gives no step is asked about only where it is
            // resumed where it ended; a step or a node names a step of the trace.
            // A step the person chose (the stepper's, a node's) is said as chosen, the trace's last too.
            const question: ResumeQuestion | undefined = 'step' in resolved
                ? { step: resolved.step, ...(atLastStep ? {} : { chosen: true as const }) }
                : resolved.noStep !== undefined && atLastStep ? { noStep: resolved.noStep } : undefined;
            const how = question ? productResumeHow(resumeFrom, question, this.config.cliResumeHow) : undefined;
            if (!how || how.resume === 'none') {
                const why = how && !how.own ? how.line : undefined;
                const error = how && !how.own
                    ? `The run in ${resumeFrom} ${offered && offers(offered) ? 'can no longer' : 'cannot'} be resumed.${saidByTheRuntime(why)}`
                    : offered && offers(offered) && !offered.how.own
                        ? `The run in ${resumeFrom} can no longer be resumed.`
                        : 'error' in resolved ? resolved.error : `The run in ${resumeFrom} cannot be resumed.`;
                vscode.window.showErrorMessage(error);
                return toldError(error);
            }
            const step = how.resume === 'at-step' ? how.step : how.resume === 'from-start' ? 0 : 'step' in resolved ? resolved.step : 0;
            done.how = how;
            if ('step' in resolved) {
                done.picked = resolved.step;
            }
            // A product without `cliResumeHow` is given the two arguments it always was.
            cliArgs.push(...(this.config.cliResumeHow
                ? this.config.cliResumeArgs(resumeFrom, step, how.resume)
                : this.config.cliResumeArgs(resumeFrom, step)));
            output.appendLine(`[wf-lang] Resuming ${path.basename(resumeFrom)}${how.resume === 'at-step' ? ` at step ${how.step}`
                : how.resume === 'from-start' ? ' from its start' : ''}`);
            if (!how.own && how.line !== undefined) {
                output.appendLine(how.line);
            }
            // Said only where one side is a product's answer: the platform's own
            // reading twice (a trace that gained steps since) is as it always was.
            if (offeredAt && offered && offers(offered) && !(offered.how.own && how.own) && !sameResume(offered.how, how)) {
                const was = resumeWords(offered, offeredAt.at === 'chat' ? 'failed' : 'ended') ?? 'with no step named';
                output.appendLine(offeredAt.at === 'chat'
                    ? `[wf-lang] The chat's question offered the resume ${was}; its runtime now resumes it as said above.`
                    : `[wf-lang] When the run ended, Resume was offered ${was}; its runtime now resumes it as said above.`);
            }
            // A step the person named (the stepper's, "Rerun from Here's"): said
            // where the resume done is not at it, whatever the product's line says.
            if (!atLastStep && 'step' in resolved && !(how.resume === 'at-step' && how.step === resolved.step)) {
                output.appendLine(`[wf-lang] Step ${resolved.step} was asked for; the runtime resumes the run ${how.resume === 'at-step'
                    ? `at step ${how.step}` : how.resume === 'from-start' ? 'from its start' : 'its own way, with no step named'}.`);
            }
        }

        // The runtime's agent-tool and ACP flags. A run in the product's own
        // syntax takes none of them.
        if (!ownRunArgs) {
            this.pushRuntimeAgentArgs(cliArgs, sourceUri);
        }

        // The product's answer before the run starts, given the run as it
        // would start: go (with arguments of its own for this run), or not.
        if (this.config.beforeRun) {
            // The run command's own arguments, as given: what starts this run again.
            const again: RunWorkflowArgs = { ...(args ?? {}), sourceUri: sourceUri.toString() };
            delete again.planned;
            if (workflowName) {
                again.workflowName = workflowName;
            }
            if (!resuming && Object.keys(typedInputs).length > 0) {
                again.inputs = { ...(args?.inputs ?? {}), ...typedInputs };
                again.askInputs = false;
            }
            const door: RunDoor = givenDoor
                ?? (offeredAt ? (offeredAt.at === 'chat' ? 'chat-resume' : 'end-resume')
                    : args && Object.prototype.hasOwnProperty.call(args, RUN_EXTRA_ARGS) ? 'product'
                        : resumeFrom ? 'stepper' : 'run');
            // The wait holds no claim: a run of another file may start meanwhile.
            if (this.startingRun === begun) {
                this.startingRun = undefined;
            }
            const answer = await this.askBeforeRun({
                door,
                again,
                file: sourceUri.fsPath,
                ...(workflowName ? { workflowName } : {}),
                ...(namespaceName ? { namespaceName } : {}),
                ...(resumeFrom ? { resumeFrom } : {}),
                args: [...cliArgs.slice(cli.argsPrefix.length), ...oneRun.args]
            });
            if ('ended' in answer) {
                const said = answer.ended === 'closed'
                    ? 'the diagram was closed while the run waited to start; the run was not started.'
                    : 'the run was stopped before it started.';
                output.appendLine(`[wf-lang] Not started: ${said}`);
                return { error: said };
            }
            if (answer.go === false) {
                const said = typeof answer.said === 'string' && answer.said.trim() ? answer.said.trim() : 'the product did not start it.';
                output.appendLine(`[wf-lang] Not started: ${said}`);
                return { error: said };
            }
            // The window's run is claimed again: another may have started while this one waited.
            if (this.activeRun || this.startingRun) {
                const other = this.activeRun
                    ? (this.activeRun.workflowName?.trim() || path.basename(this.activeRun.sourceUri.fsPath))
                    : 'another workflow';
                const said = `a run of ${other} started while this one waited to start; the run was not started.`;
                output.appendLine(`[wf-lang] Not started: ${said}`);
                return { error: said };
            }
            this.startingRun = begun;
            // The flags the platform sets for this run and reads back (its folder,
            // its id, the resume's, the elicit socket's, and every other of the
            // line so far) are not the product's: a second value would send the
            // run where the driver does not follow it. Such an answer starts no
            // run, since the run without them would not be the one the product asked for.
            const own = new Set(cliArgs.slice(cli.argsPrefix.length).filter(arg => arg.startsWith('-')).map(flagName));
            own.add('--elicit-socket');
            const clashing = [...new Set(answer.args.filter(arg => arg.startsWith('-') && own.has(flagName(arg))).map(flagName))];
            if (clashing.length > 0) {
                const said = `the product gave the run ${clashing.join(', ')}, which the platform sets for the run and reads back; the run was not started.`;
                output.appendLine(`[wf-lang] Not started: ${said}`);
                return { error: said };
            }
            if (answer.args.length > 0) {
                cliArgs.push(...answer.args);
                output.appendLine(`[wf-lang] Given by the product for this run: ${answer.args.map(arg => JSON.stringify(arg)).join(' ')}`);
            }
        }

        // The human port: the run's questions come in on a Unix socket this
        // driver listens on, and go to the host's `askUser` or a VS Code prompt.
        const elicitSocketPath = !ownRunArgs && this.config.elicitSocket !== false && process.platform !== 'win32'
            ? await this.startElicitSocket(sourceUri.toString())
            : undefined;
        if (elicitSocketPath) {
            cliArgs.push('--elicit-socket', elicitSocketPath);
        }
        // Last of all: whatever the driver and the product put before them.
        if (oneRun.args.length > 0) {
            cliArgs.push(...oneRun.args);
            output.appendLine(`[wf-lang] For this run only: ${oneRun.args.map(arg => JSON.stringify(arg)).join(' ')}`);
        }
        // The whole command line, as it is spawned, gives the run its id: the driver knows its run from the start.
        const namesRunId = cliArgs.some(arg => arg === runId || arg.endsWith(`=${runId}`));

        const title = workflowName ? `Running workflow ${workflowName}` : 'Running workflow';
        const liveGlowEnabled = vscode.workspace
            .getConfiguration(this.config.settingsNamespace, sourceUri)
            .get<boolean>(this.config.liveExecutionGlowSettingKey, true);
        const liveOverlayPath = path.join(runOutDir, 'run.wf-viewer.live.json');
        const liveAgentContextPath = path.join(runOutDir, 'run.wf-agent-context.live.json');
        let lastOverlaySignature: string | undefined;
        let lastAgentCtxSignature: string | undefined;

        const refreshDiagram = async (force = false): Promise<void> => {
            try {
                if (!force) {
                    try {
                        const raw = await fs.readFile(liveOverlayPath, 'utf-8');
                        const overlay = JSON.parse(raw) as {
                            runId?: string;
                            running?: boolean;
                            active?: Array<{ entityInstanceName?: string; fireCount?: number }> | { entityInstanceName?: string; fireCount?: number };
                        };
                        const activeEntries = Array.isArray(overlay?.active)
                            ? overlay.active
                            : (overlay?.active ? [overlay.active] : []);
                        const activeName = activeEntries.map(e => e?.entityInstanceName ?? '').filter(Boolean).join(',');
                        const fireCount = activeEntries.length > 0 ? (activeEntries[0]?.fireCount ?? -1) : -1;
                        const running = overlay?.running === true ? '1' : '0';
                        const runId = overlay?.runId ?? '';
                        // Track overlay and agent context signatures separately
                        // so we can skip full model rebuild when only agent context changed.
                        const overlaySig = `${runId}|${running}|${activeName}|${fireCount}`;
                        let agentCtxSize = 0;
                        try {
                            const stat = await fs.stat(liveAgentContextPath);
                            agentCtxSize = stat.size;
                        } catch {
                            // ignore — file may not exist (no stateful agents)
                        }
                        const agentCtxSig = `${agentCtxSize}`;
                        const overlayChanged = lastOverlaySignature === undefined || overlaySig !== lastOverlaySignature;
                        const agentCtxChanged = lastAgentCtxSignature === undefined || agentCtxSig !== lastAgentCtxSignature;
                        lastOverlaySignature = overlaySig;
                        lastAgentCtxSignature = agentCtxSig;
                        if (!overlayChanged && !agentCtxChanged) {
                            return;
                        }
                        output.appendLine(`[wf-lang live] change detected: overlay=${overlayChanged} agentCtx=${agentCtxChanged} active=${activeName} fire=${fireCount}`);
                        // Fast path: only agent context changed → lightweight refresh.
                        if (!overlayChanged && agentCtxChanged) {
                            this.host.requestRefresh(sourceUri.toString(), 'agentContextOnly', workflowName);
                            return;
                        }
                    } catch (readErr) {
                        // Silently ignore ENOENT — the live overlay file may not exist yet
                        // (e.g. run just started, or no overlay has been written).
                        if (readErr && typeof readErr === 'object' && (readErr as NodeJS.ErrnoException).code === 'ENOENT') {
                            return;
                        }
                        // Log other transient file read failures during live polling.
                        output.appendLine(`[wf-lang live] overlay read error: ${readErr instanceof Error ? readErr.message : String(readErr)}`);
                        return;
                    }
                }

                this.host.requestRefresh(sourceUri.toString(), 'full', workflowName);
            } catch (refreshErr) {
                output.appendLine(`[wf-lang live] refresh error: ${refreshErr instanceof Error ? refreshErr.message : String(refreshErr)}`);
            }
        };

        let refreshTimer: ReturnType<typeof setInterval> | undefined;

        // Live agent message stream: connect (read-only) to the run's SSE endpoint
        // (advertised in run.wf-stream.live.json) and forward batched events to the
        // diagram client, which renders them in the read-only "Running agents" bar.
        // Best-effort; the file-polling overlay above remains the fallback. A stopped
        // (killed) or crashed run never closes its own stream, and the diagram's chat
        // would show its agents streaming for good: the forwarder closes it for them.
        let streamForwarder: RunStreamForwarder | undefined;
        let streamEventCount = 0;
        // Permanent, ungated host breadcrumbs (console.log so a webview/console
        // paste captures them — the extension host relays console.log). Every hop
        // of the run-stream pipeline logs, mirroring the client-side `[wf-lang
        // overlay]` breadcrumbs, so the dying hop is visible with zero inference.
        const streamFailuresShown = new Set<string>();
        const hostLog = (message: string): void => {
            // eslint-disable-next-line no-console
            console.log(`[wf-lang overlay] host: ${message}`);
        };
        // Whether the run's own start (`run.started`) was read from its stream.
        let runStartRead = false;
        const startStream = (): void => {
            // A run of this diagram's that the IDE was following from a terminal gives
            // way, and is not followed again while this one runs.
            this.ideRunKeys.add(sourceUri.toString());
            this.stopFollowedRun(sourceUri.toString(), 'a run started from the IDE');
            const discoveryFilePath = path.join(runOutDir, 'run.wf-stream.live.json');
            hostLog(`constructing RunEventStreamClient discovery=${discoveryFilePath}`);
            streamForwarder = new RunStreamForwarder({
                discoveryFilePath,
                // Route through the neutral execution-overlay seam; the core host bridge
                // resolves the target clientId and dispatches (dropping if the diagram is
                // closed — history is replayed on connect, see the file header).
                emit: (events) => {
                    hostLog(`flush ${events.length} events -> emitEvents(${sourceUri.toString()})`);
                    runStartRead ||= events.some(event => event?.type === 'run.started');
                    this.host.overlay.emitEvents(sourceUri.toString(), events);
                },
                onEvent: (event) => hostLog(`SSE event #${++streamEventCount} type=${String(event.type)}`),
                // The stream's own breadcrumbs (discovery, connect) are the
                // host log's: in the run's output they stood among what the run
                // printed. A failure is the reader's too, the reason the live
                // view stays empty: shown once while the stream is down (each
                // retry says it again), and again after it has connected.
                onLog: (m) => {
                    hostLog(m);
                    const kind = streamLogKind(m);
                    if (kind === 'connected') {
                        streamFailuresShown.clear();
                    } else if (kind === 'failure' && !streamFailuresShown.has(m)) {
                        streamFailuresShown.add(m);
                        output.appendLine(m);
                    }
                },
            });
            streamForwarder.start();
        };
        /** Stop following the run's stream; the forwarder stopped, to tell how the run's process ended. */
        const stopStream = (): RunStreamForwarder | undefined => {
            this.ideRunKeys.delete(sourceUri.toString());
            const stopped = streamForwarder;
            streamForwarder?.stop();
            streamForwarder = undefined;
            this.stopElicitSocket();
            return stopped;
        };

        // The end of what the run wrote to stderr -- its traceback, when it fails.
        let stderrTail = '';
        let exitCode: number;
        let closed: { code: number | null; signal: NodeJS.Signals | null } = { code: null, signal: null };
        // Whether the run's process started, and why not where it could not.
        let processStart: { started: boolean; error?: unknown } = { started: false };
        // The folders of runs in the run root before the start: a run that ran
        // made one beside them, whether or not it wrote its line.
        const runsBefore = await runFoldersIn(runOutDir);
        try {
            exitCode = await vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title,
                    cancellable: false
                },
                async (progress) => {
                    output.appendLine(`[wf-lang] cwd=${cli.cwd}`);
                    for (const [name, value] of Object.entries(cli.variables ?? {})) {
                        output.appendLine(`[wf-lang] ${name}=${shownVariableValue(name, value)}`);
                    }
                    for (const message of leftOut) {
                        output.appendLine(`[wf-lang] ${message}`);
                    }
                    output.appendLine(`[wf-lang] ${cli.cmd} ${cliArgs.map(a => JSON.stringify(a)).join(' ')}`);
                    output.appendLine('');
                    if (liveGlowEnabled) {
                        refreshTimer = setInterval(() => void refreshDiagram(), 400);
                    }
                    startStream();
                    return await this.spawnRun(
                        { cmd: cli.cmd, args: cliArgs, cwd: cli.cwd, env: cliProcessEnv(cli.variables) },
                        output,
                        (child) => {
                            begun.started = true;
                            if (this.startingRun === begun) {
                                this.startingRun = undefined;
                            }
                            this.activeRun = {
                                sourceUri,
                                workflowName,
                                startedAtMs: runStartedAtMs,
                                outDir: runOutDir,
                                namesOutDir: cliArgs.some(arg => arg === runOutDir || arg.endsWith(`=${runOutDir}`)),
                                ...(namesRunId ? { givenRunId: runId } : {}),
                                child,
                                output,
                                stopRequested: false,
                                say: (message) => progress.report({ message })
                            };
                            const run = this.activeRun;
                            const learn = (): void => {
                                if (run.runId !== undefined || this.activeRun !== run) {
                                    clearInterval(run.idTimer);
                                    return;
                                }
                                void CliRunDriver.learnRunId(run);
                            };
                            run.idTimer = setInterval(learn, RUN_ID_POLL_MS);
                            learn();
                        },
                        // A run stopped by stages is told by how it ended, below.
                        () => this.activeRun?.stopRequested === true && !this.activeRun.stopPresses,
                        (text) => {
                            stderrTail = appendTail(stderrTail, text);
                        },
                        (code, signal) => {
                            closed = { code, signal };
                        },
                        {
                            started: () => {
                                processStart = { started: true };
                                for (const listener of [...this.runStartListeners]) {
                                    listener();
                                }
                            },
                            notStarted: (error) => {
                                processStart = { started: false, error };
                            }
                        }
                    );
                }
            );
        } catch (error) {
            // The run could not start (a spawn that throws): let go of what it held.
            clearInterval(this.activeRun?.idTimer);
            this.activeRun = undefined;
            if (refreshTimer) {
                clearInterval(refreshTimer);
            }
            stopStream();
            throw error;
        }

        const endedRun = this.activeRun;
        const stopRequested = endedRun?.stopRequested === true;
        this.activeRun = undefined;

        if (refreshTimer) {
            clearInterval(refreshTimer);
        }
        // How the run's process ended is told to its stream once it is read below
        // (`tellProcessEnd`): the diagram reads by it a firing whose end never came,
        // where the run's own last event says no status. After a press of Stop it is
        // read from how the run ended and what its record says; otherwise from the
        // Stop asked, then the exit code.
        const stoppedStream = stopStream();
        if (endedRun) {
            clearInterval(endedRun.idTimer);
            // The id, if it is learned only now, before the files that say it are taken away; then its record.
            await CliRunDriver.settleRunId(endedRun);
            await CliRunDriver.recordRunStop(endedRun, 'id');
            await CliRunDriver.removeLiveFilesOf(endedRun);
        }
        // The run the process made: the run log's, else a folder it made in the
        // run root, which a runtime killed before its line still leaves.
        const logged = await this.findLatestRunDir({
            baseOutDir: runOutDir,
            sourcePath: sourceUri.fsPath,
            startedAfterMs: runStartedAtMs,
            workflowName,
            ...(endedRun?.givenRunId !== undefined ? { runId: endedRun.runId ?? endedRun.givenRunId } : {})
        });
        const made: { knowable: boolean; folder?: string; unsure?: true } = logged !== undefined
            ? { knowable: true, folder: logged }
            : await madeRunFolder(runOutDir, runsBefore, namesRunId ? runId : undefined);
        // A run the person starts takes the view once there is a run: at its own
        // start (`run.started`, from its stream), or, where its stream never said
        // it (a run that ended before it was read), here, before anything of its
        // end is drawn (`run.made`). A process that made no run (a resume the
        // runtime refused, a program that could not be run) leaves every editor
        // on the run it showed. Where the platform can know no run (no run log,
        // no run root), a process that started takes the view at its end.
        if (processStart.started && !runStartRead && (made.folder !== undefined || made.unsure || !made.knowable)) {
            this.host.overlay.emitEvents(sourceUri.toString(), [{ type: 'run.made' }]);
        }

        if (endedRun && (endedRun.stopPresses ?? 0) > 0) {
            // A press sent a signal: told by how the run ended, and what it wrote.
            this.tellStopState(endedRun, { type: RUN_STOP_EVENT_TYPE, state: 'ended' });
            const runDir = logged;
            const record = runDir ? await this.readRunRecordError(runDir) : 'none';
            const end = endOfASignalledRun(closed, endedRun.stopSignalsSent ?? [], record);
            if (end === 'stopped') {
                stoppedStream?.tellProcessEnd('stopped');
                output.append('[wf-lang] Run stopped by user request.\n');
                await refreshDiagram(true);
                const resumes = this.config.cliResumeArgs && runDir ? await this.howItResumes(runDir) : undefined;
                const noRecord = runDir !== undefined && await this.noRecordLine(runOutDir, runDir) !== undefined;
                if (runDir) {
                    const words = resumes && offers(resumes) ? resumeWords(resumes, 'stopped') : undefined;
                    const can = !offers(resumes) ? '.' : words ? `; it can be resumed ${words}.` : '; it can be resumed.';
                    output.appendLine(noRecord
                        ? noRecordLine('stopped', runDir, can)
                        : `[wf-lang] The stopped run wrote its records in ${runDir}${can}`);
                    const line = productLine(resumes);
                    if (line !== undefined) {
                        output.appendLine(line);
                    }
                }
                this.tellRunEnd({
                    kind: 'stopped',
                    ...(runDir ? { runDir } : {}),
                    ...(resumes ? { resumes } : {}),
                    ...(noRecord ? { noRecord } : {})
                }, { sourceUri, workflowName });
                void this.reportStop({ sourceUri, workflowName, runDir: offers(resumes) ? runDir : undefined, ...(resumes ? { resumes } : {}), output });
                return { ok: false, canceled: true };
            }
            // Not stopped after all: its history says so too.
            await CliRunDriver.recordRunStop(endedRun, 'notStopped');
            if (end === 'finished') {
                output.appendLine('[wf-lang] The run had finished by itself when the stop reached it.');
                exitCode = 0;
            } else {
                output.appendLine('[wf-lang] The run failed by itself after Stop was pressed.');
                exitCode = closed.code !== null && closed.code !== 0 ? closed.code : 1;
            }
        } else if (stopRequested) {
            stoppedStream?.tellProcessEnd('stopped');
            this.tellRunEnd({ kind: 'stopped' }, { sourceUri, workflowName });
            vscode.window.showInformationMessage('Workflow run canceled.');
            return { ok: false, canceled: true };
        }

        stoppedStream?.tellProcessEnd(exitCode !== 0 ? 'failed' : 'succeeded');
        if (!processStart.started && 'error' in processStart) {
            // Nothing ran: the system's reason, nothing to fix, nothing to resume.
            const message = processNotStarted(args, processStart.error);
            this.tellRunEnd({ kind: 'failed', headline: message, cause: 'not-started' }, { sourceUri, workflowName });
            void this.reportRefusedResume(message, output);
            return toldError(message);
        }
        if (exitCode !== 0) {
            // Show where it failed on the diagram, then say so -- and, with a
            // chat behind the diagram, offer to have it looked at.
            // A run's run is the run log's, or else the folder it made (a runtime
            // killed before its line still leaves it), a first run's as a resume's.
            const runDir = made.folder;
            if (logged === undefined && runDir !== undefined) {
                // Recorded as failed, so that the history lists it as the latest
                // run and the refresh draws it, not the log's older one.
                await CliRunDriver.recordUnloggedRun(runDir, {
                    sourcePath: sourceUri.fsPath,
                    startedAtMs: runStartedAtMs,
                    workflowName: endedRun?.workflowName ?? endedRun?.liveWorkflowName ?? workflowName
                });
            }
            await refreshDiagram(true);
            // A resume the runtime refused: its process started (one that could
            // not start is told above), ended by itself with an error (an exit
            // code: a process a signal ended has none), and made no run. Said as
            // a resume that could not be made, with the runtime's own last line;
            // nothing to fix, nothing to resume. Where the platform can know no
            // run (no run log, no run root), the failure is told as any other.
            if (resuming && !runDir && made.knowable && !made.unsure && closed.code !== null) {
                const message = refusedResume(args!.resumeFrom!.trim(), stderrTail, closed.code);
                this.refusedResumes.set(path.resolve(args!.resumeFrom!.trim()), message);
                this.tellRunEnd({ kind: 'failed', headline: message, cause: 'refused' }, { sourceUri, workflowName });
                void this.reportRefusedResume(message, output);
                return toldError(message);
            }
            // A run that left no record: its run log line says what the record would have said.
            const noRecord = runDir ? await this.noRecordLine(runOutDir, runDir) : undefined;
            const failure = runDir ? (noRecord ? failureOf(noRecord.error) : await this.readRunFailure(runDir)) : undefined;
            if (runDir && noRecord) {
                output.appendLine(noRecordLine('failed', runDir, '.'));
            }
            if (runDir) {
                // What the agent's fix resumes (`resume_failed_run`).
                this.failedRuns.set(sourceUri.fsPath, { sourceUri, workflowName, runDir, failure });
                this.lastFailedFile = sourceUri.fsPath;
            }
            // What the agent is told the fix's resume does, as the product answers.
            const resumes = this.config.cliResumeArgs && runDir ? await this.howItResumes(runDir) : undefined;
            // What ended it where its record says no error: the signal that ended its process, else its exit code.
            const signal = closed.signal ?? undefined;
            const headline = failureHeadline(failure, exitCode, signal);
            this.tellRunEnd({ kind: 'failed', headline, runDir, ...(resumes ? { resumes } : {}), ...(noRecord ? { noRecord: true } : {}) }, { sourceUri, workflowName });
            void this.reportFailure({ sourceUri, workflowName, failure, exitCode, signal, stderrTail, runDir, ...(resumes ? { resumes } : {}), output });
            return toldError(headline);
        }

        // Refresh diagram so overlay decorations can pick up the new run artifacts.
        await refreshDiagram(true);
        // It ran clean: nothing left to resume for it.
        this.failedRuns.delete(sourceUri.fsPath);

        // The run log's read: the run's folder, and the queue trace in it.
        const runDir = logged;
        const queueTracePath = await queueTraceIn(runDir);
        this.tellRunEnd({ kind: 'clean', runDir }, { sourceUri, workflowName });

        if (queueTracePath) {
            const openAction = 'Open Queue Trace';
            const selected = await vscode.window.showInformationMessage('Workflow run finished.', openAction);
            if (selected === openAction) {
                await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(queueTracePath));
            }
        } else {
            vscode.window.showInformationMessage('Workflow run finished.');
        }
        return true;
    }
}
