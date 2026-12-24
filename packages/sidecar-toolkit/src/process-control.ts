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
    /** How many presses of Stop a stop by stages has handled: none before the first. */
    stopPresses?: number;
}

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
    /** The signal sent, or none when it could not be sent (the process had ended). */
    signal: NodeJS.Signals;
    sent: boolean;
    /** The press it was, the first 1. */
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
    if (!stages || !Array.isArray(stages.signals) || stages.signals.length === 0) {
        return undefined;
    }
    const known = Object.keys(os.constants.signals);
    if (!stages.signals.every(signal => typeof signal === 'string' && known.includes(signal))) {
        return undefined;
    }
    const after = stages.killAfterMs;
    return {
        signals: [...stages.signals],
        ...(Array.isArray(stages.offers) ? { offers: [...stages.offers] } : {}),
        ...(typeof after === 'number' && Number.isFinite(after) && after >= 0 ? { killAfterMs: after } : {})
    };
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

export function requestWorkflowStop(
    activeRun: ManagedWorkflowRun,
    getIsStillActive: () => boolean,
    schedule: typeof setTimeout = setTimeout,
    platform: NodeJS.Platform = process.platform,
    killProcess: KillWorkflowProcess = process.kill
): boolean {
    activeRun.stopRequested = true;
    activeRun.output.appendLine('[wf-lang] Stop requested. Sending SIGTERM...');

    const signalSent = signalWorkflowProcess(activeRun.child, 'SIGTERM', platform, killProcess);

    if (!signalSent) {
        activeRun.output.appendLine('[wf-lang] Could not send SIGTERM (process may have already exited).');
        return false;
    }

    schedule(() => {
        if (getIsStillActive()) {
            activeRun.output.appendLine('[wf-lang] Process still running after SIGTERM. Sending SIGKILL...');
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
    killProcess: KillWorkflowProcess = process.kill
): WorkflowStopPress | undefined {
    const usable = usableStopStages(stages);
    if (!usable || platform === 'win32') {
        requestWorkflowStop(activeRun, getIsStillActive, schedule, platform, killProcess);
        return undefined;
    }
    const out = activeRun.output;
    const press = (activeRun.stopPresses ?? 0) + 1;
    activeRun.stopPresses = press;
    activeRun.stopRequested = true;
    const count = usable.signals.length;
    const kill = press > count;
    const signal: NodeJS.Signals = kill ? 'SIGKILL' : usable.signals[press - 1];
    const next = stopOfferAfter(usable, press);

    out.appendLine(kill
        ? `[wf-lang] Stop requested again. Sending SIGKILL to the run's process group...`
        : `[wf-lang] Stop requested (${press} of ${count}). Sending ${signal} to the run's process group...`);
    const sent = signalWorkflowProcess(activeRun.child, signal, platform, killProcess);
    if (!sent) {
        out.appendLine(`[wf-lang] Could not send ${signal} (process may have already exited).`);
        return { signal, sent, press, kill, next };
    }
    if (kill) {
        return { signal, sent, press, kill, next };
    }

    const last = press === count;
    if (last && usable.killAfterMs !== undefined) {
        const afterMs = usable.killAfterMs;
        out.appendLine(`[wf-lang] The run is stopping. It is killed if it still runs ${afterMs} ms from now; the next press of Stop: ${next}.`);
        schedule(() => {
            if (getIsStillActive() && activeRun.stopPresses === press) {
                out.appendLine(`[wf-lang] Process still running ${afterMs} ms after ${signal}. Sending SIGKILL...`);
                signalWorkflowProcess(activeRun.child, 'SIGKILL', platform, killProcess);
            }
        }, afterMs);
    } else {
        out.appendLine(`[wf-lang] The run is stopping, with no kill timer; the next press of Stop: ${next}.`);
    }
    return { signal, sent, press, kill, next };
}