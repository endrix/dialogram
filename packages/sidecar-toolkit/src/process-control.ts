import * as cp from 'node:child_process';
import * as os from 'node:os';

export const WORKFLOW_STOP_GRACE_PERIOD_MS = 1500;

export type WorkflowCliInvocation = {
    cmd: string;
    args: string[];
    cwd: string;
    /** The environment to start it with; this process's when absent. */
    env?: NodeJS.ProcessEnv;
};

export interface WorkflowProcessLike {
    pid?: number;
    killed: boolean;
    kill(signal?: NodeJS.Signals | number): boolean;
}

export interface WorkflowOutputLike {
    appendLine(value: string): void;
}

export interface ManagedWorkflowRun {
    child: WorkflowProcessLike;
    output: WorkflowOutputLike;
    stopRequested: boolean;
    /** How many presses of Stop a stop by stages has sent a signal for: none before the first. */
    stopPresses?: number;
    /** When the last press that sent a signal came (`Date.now()`). */
    lastStopPressAtMs?: number;
    /** The signals the presses sent, in order. */
    stopSignalsSent?: NodeJS.Signals[];
}

/**
 * A press of Stop this soon after the last press that sent a signal is the
 * same press, and is ignored: a double-click. 500 ms is the double-click
 * time of Windows and macOS by default and above GNOME's 400 ms, while a
 * second press made on purpose, after the tooltip or the notification has
 * said what it does, comes later than that.
 */
export const STOP_PRESS_SPACING_MS = 500;

/**
 * A stop by stages, for a command-line tool that stops on a signal of its
 * own in steps, as on a terminal's Ctrl-C pressed once and then again. Each
 * press of Stop sends the next of `signals` to the run's process group, as a
 * terminal sends Ctrl-C to its foreground group, and starts no kill timer. A
 * press after the last signal kills the group (SIGKILL), and so does
 * `killAfterMs` after the last signal, where it is given. Without it, a tool
 * is stopped as before: SIGTERM, then SIGKILL after
 * {@link WORKFLOW_STOP_GRACE_PERIOD_MS}.
 *
 * On Windows Node cannot send a console Ctrl-C to a process group (a SIGINT
 * sent there ends the process outright, as SIGKILL does), so a stop by stages
 * is the stop of every other tool there.
 *
 * Limits: a signal in the first instants of the tool's start, before the tool
 * has set up its own handling of it, meets its default handling. Processes the
 * tool started in a session of their own are not in the group, and are the
 * tool's to end, at the kill too. A press within
 * {@link STOP_PRESS_SPACING_MS} of the last is ignored.
 */
export interface WorkflowStopStages {
    /** The signal each press of Stop sends, the first press the first (`['SIGINT', 'SIGINT']`). */
    signals: NodeJS.Signals[];
    /**
     * What Stop offers once each signal has been sent, in the product's
     * words: the first is shown after the first press, and names what the
     * next press does. An entry left out, or empty, is the platform's: "Stop
     * at once" while a signal is left to send, "Kill the run" after the last.
     */
    offers?: string[];
    /** Milliseconds after the last signal after which a run still going is
     *  killed. None, the default: only a further press kills it. */
    killAfterMs?: number;
}

/** What a press of Stop did, in a stop by stages. */
export interface WorkflowStopPress {
    /** The signal of the press: sent when `sent`. */
    signal: NodeJS.Signals;
    /** Whether the signal was sent. A press whose signal was not sent (the
     *  process had ended, or the press was ignored) is not counted. */
    sent: boolean;
    /** The press came within {@link STOP_PRESS_SPACING_MS} of the last: ignored. */
    ignored?: boolean;
    /** The press it was, the first 1; for one not counted, the presses counted. */
    press: number;
    /** Whether this press killed the run (SIGKILL after the last signal). */
    kill: boolean;
    /** What the next press does, in the product's words, while the run goes on. */
    next: string;
}

const STOP_AT_ONCE = 'Stop at once';
const KILL_THE_RUN = 'Kill the run';

/**
 * The stages a product gave, when they can be used: at least one signal,
 * every one a name Node knows. `undefined` for none, or for stages that
 * cannot be used; the run is then stopped as every other one is.
 */
export function usableStopStages(stages: WorkflowStopStages | undefined): WorkflowStopStages | undefined {
    if (!stages || stopStagesFault(stages) !== undefined) {
        return undefined;
    }
    const after = stages.killAfterMs;
    return {
        signals: [...stages.signals],
        ...(Array.isArray(stages.offers) ? { offers: [...stages.offers] } : {}),
        ...(typeof after === 'number' && Number.isFinite(after) && after >= 0 ? { killAfterMs: after } : {})
    };
}

/** Why `stages` cannot be used, in a few words; `undefined` when they can. */
export function stopStagesFault(stages: WorkflowStopStages | undefined): string | undefined {
    if (!stages || !Array.isArray(stages.signals)) {
        return '`signals` is not a list of signals';
    }
    if (stages.signals.length === 0) {
        return '`signals` names no signal';
    }
    const known = Object.keys(os.constants.signals);
    const unknown = stages.signals.filter(signal => typeof signal !== 'string' || !known.includes(signal));
    if (unknown.length > 0) {
        return `${unknown.map(signal => JSON.stringify(signal)).join(', ')} is no signal Node knows`;
    }
    return undefined;
}

/** How a run ended after a press of Stop that sent a signal, by what is known of its end. */
export type StoppedRunEnd = 'finished' | 'failed' | 'stopped';

/**
 * How a run that a stop by stages signalled ended:
 * - `finished`: it exited with 0, or it ended by a signal the stop sent but
 *   its record (`record`) is there and says no error: it had ended by
 *   itself when the signal came;
 * - `stopped`: it ended by a signal the stop sent (or by the exit code 128 +
 *   that signal's number, as a shell reports it), with no record or a record
 *   that says an error;
 * - `failed`: any other end, a non-zero exit code of its own or a signal the
 *   stop did not send: it failed by itself.
 */
export function endOfASignalledRun(
    exit: { code: number | null; signal: NodeJS.Signals | null },
    sent: readonly NodeJS.Signals[],
    record: 'none' | 'error' | 'no-error'
): StoppedRunEnd {
    if (exit.code === 0) {
        return 'finished';
    }
    const numbers = os.constants.signals as Record<string, number>;
    const bySent = exit.signal !== null
        ? sent.includes(exit.signal)
        : exit.code !== null && sent.some(signal => exit.code === 128 + (numbers[signal] ?? NaN));
    if (!bySent) {
        return 'failed';
    }
    return record === 'no-error' ? 'finished' : 'stopped';
}

/** Whether a run on `platform` is stopped by `stages`: given and usable, and not on Windows. */
export function stopsByStages(stages: WorkflowStopStages | undefined, platform: NodeJS.Platform = process.platform): stages is WorkflowStopStages {
    return platform !== 'win32' && usableStopStages(stages) !== undefined;
}

/** What Stop offers after press `press` (the first 1) of `stages`. */
export function stopOfferAfter(stages: WorkflowStopStages, press: number): string {
    const said = stages.offers?.[press - 1];
    if (typeof said === 'string' && said.trim() !== '') {
        return said;
    }
    return press < stages.signals.length ? STOP_AT_ONCE : KILL_THE_RUN;
}

export type SpawnWorkflowProcess = typeof cp.spawn;
export type KillWorkflowProcess = typeof process.kill;

function canSignalWorkflowProcessGroup(child: WorkflowProcessLike, platform: NodeJS.Platform): child is WorkflowProcessLike & { pid: number } {
    return platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0;
}

export function signalWorkflowProcess(
    child: WorkflowProcessLike,
    signal: NodeJS.Signals | number,
    platform: NodeJS.Platform = process.platform,
    killProcess: KillWorkflowProcess = process.kill
): boolean {
    if (canSignalWorkflowProcessGroup(child, platform)) {
        try {
            killProcess(-child.pid, signal);
            return true;
        } catch {
            // Fall through to direct child termination if group signaling is unavailable.
        }
    }

    try {
        return child.kill(signal);
    } catch {
        return false;
    }
}

export function spawnWorkflowProcess(
    invocation: WorkflowCliInvocation,
    spawnProcess: SpawnWorkflowProcess = cp.spawn,
    platform: NodeJS.Platform = process.platform
): cp.ChildProcessWithoutNullStreams {
    return spawnProcess(invocation.cmd, invocation.args, {
        cwd: invocation.cwd,
        env: invocation.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: platform !== 'win32'
    }) as cp.ChildProcessWithoutNullStreams;
}

/**
 * Writes `line` to a run's output, and does nothing when the output cannot
 * take it: in an extension host that is shutting down the channel is closed
 * before the run's stop is asked for, and its `appendLine` throws. A line
 * the output cannot take never costs the stop a signal.
 */
export function sayToRunOutput(output: WorkflowOutputLike, line: string): void {
    try {
        output.appendLine(line);
    } catch {
        // The channel is gone (the window is closing): nobody reads it.
    }
}

export function requestWorkflowStop(
    activeRun: ManagedWorkflowRun,
    getIsStillActive: () => boolean,
    schedule: typeof setTimeout = setTimeout,
    platform: NodeJS.Platform = process.platform,
    killProcess: KillWorkflowProcess = process.kill
): boolean {
    activeRun.stopRequested = true;
    sayToRunOutput(activeRun.output, '[wf-lang] Stop requested. Sending SIGTERM...');

    const signalSent = signalWorkflowProcess(activeRun.child, 'SIGTERM', platform, killProcess);

    if (!signalSent) {
        sayToRunOutput(activeRun.output, '[wf-lang] Could not send SIGTERM (process may have already exited).');
        return false;
    }

    schedule(() => {
        if (getIsStillActive()) {
            sayToRunOutput(activeRun.output, '[wf-lang] Process still running after SIGTERM. Sending SIGKILL...');
            signalWorkflowProcess(activeRun.child, 'SIGKILL', platform, killProcess);
        }
    }, WORKFLOW_STOP_GRACE_PERIOD_MS);

    return true;
}

/**
 * One press of Stop in a stop by stages ({@link WorkflowStopStages}): the
 * next signal to the run's process group, or the kill once every signal has
 * been sent. No kill timer is started, unless the last signal is sent and the
 * stages give `killAfterMs`. On Windows, or with stages that cannot be used,
 * it is {@link requestWorkflowStop}, and answers `undefined`.
 */
export function requestWorkflowStopByStages(
    activeRun: ManagedWorkflowRun,
    stages: WorkflowStopStages,
    getIsStillActive: () => boolean,
    schedule: typeof setTimeout = setTimeout,
    platform: NodeJS.Platform = process.platform,
    killProcess: KillWorkflowProcess = process.kill,
    now: () => number = Date.now
): WorkflowStopPress | undefined {
    const usable = usableStopStages(stages);
    if (!usable || platform === 'win32') {
        requestWorkflowStop(activeRun, getIsStillActive, schedule, platform, killProcess);
        return undefined;
    }
    // Every line is said after the signal, and a line the output cannot take
    // costs nothing: at the window's close the output is already gone.
    const say = (line: string): void => sayToRunOutput(activeRun.output, line);
    const count = usable.signals.length;
    const counted = activeRun.stopPresses ?? 0;
    const at = now();
    if (activeRun.lastStopPressAtMs !== undefined && at - activeRun.lastStopPressAtMs < STOP_PRESS_SPACING_MS) {
        say(`[wf-lang] Stop pressed again within ${STOP_PRESS_SPACING_MS} ms of the last press: ignored, as the same press.`);
        return {
            signal: counted >= count ? 'SIGKILL' : usable.signals[counted],
            sent: false,
            ignored: true,
            press: counted,
            kill: counted >= count,
            next: stopOfferAfter(usable, counted)
        };
    }
    const press = counted + 1;
    const kill = press > count;
    const signal: NodeJS.Signals = kill ? 'SIGKILL' : usable.signals[press - 1];
    const next = stopOfferAfter(usable, press);

    // The signal first, and the press counted at once: nothing said before.
    const sent = signalWorkflowProcess(activeRun.child, signal, platform, killProcess);
    if (sent) {
        // Counted only once sent: a press that signalled nothing stopped nothing.
        activeRun.stopPresses = press;
        activeRun.stopRequested = true;
        activeRun.lastStopPressAtMs = at;
        activeRun.stopSignalsSent = [...(activeRun.stopSignalsSent ?? []), signal];
    }
    say(kill
        ? `[wf-lang] Stop requested again. Sending SIGKILL to the run's process group...`
        : `[wf-lang] Stop requested (${press} of ${count}). Sending ${signal} to the run's process group...`);
    if (!sent) {
        say(`[wf-lang] Could not send ${signal} (process may have already exited).`);
        return { signal, sent, press: counted, kill, next: stopOfferAfter(usable, counted) };
    }
    if (kill) {
        return { signal, sent, press, kill, next };
    }

    const last = press === count;
    if (last && usable.killAfterMs !== undefined) {
        const afterMs = usable.killAfterMs;
        try {
            schedule(() => {
                if (getIsStillActive() && activeRun.stopPresses === press) {
                    if (signalWorkflowProcess(activeRun.child, 'SIGKILL', platform, killProcess)) {
                        activeRun.stopSignalsSent = [...(activeRun.stopSignalsSent ?? []), 'SIGKILL'];
                    }
                    say(`[wf-lang] Process still running ${afterMs} ms after ${signal}. Sending SIGKILL...`);
                }
            }, afterMs);
        } catch {
            // A host that is shutting down keeps no timer: the run is not waited for.
        }
        say(`[wf-lang] The run is stopping. It is killed if it still runs ${afterMs} ms from now; the next press of Stop: ${next}.`);
    } else {
        say(`[wf-lang] The run is stopping, with no kill timer; the next press of Stop: ${next}.`);
    }
    return { signal, sent, press, kill, next };
}
