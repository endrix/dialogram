import { RUN_STOP_EVENT_TYPE, type ExecutionNodeState, type ExecutionOverlaySink } from '@dialogram/shared';

export type ExecutionOverlayListener = (sourceUri: string) => void;
export type ExecutionOverlayEventsListener = (sourceUri: string, events: unknown[]) => void;

/**
 * Upper bound on the per-sourceUri replay window (Task 4). A run.started resets
 * the window, so a buffer holds at most the CURRENT run's events; this caps the
 * retained size within a single, unusually chatty run.
 */
export const EXECUTION_EVENT_REPLAY_LIMIT = 256;

/**
 * True for an event shaped like the client's run-boundary marker. The client's
 * folding (`RunAgentStreamActionHandler.apply`) keys its clear-and-restart on
 * `ev.type === 'run.started'`; the buffer resets on the SAME field so replay
 * anchoring and client folding never disagree.
 */
function isRunStartedEvent(event: unknown): boolean {
    return (
        !!event &&
        typeof event === 'object' &&
        (event as { type?: unknown }).type === 'run.started'
    );
}

/** The type of an event, when it has one. */
function eventType(event: unknown): unknown {
    return event && typeof event === 'object' ? (event as { type?: unknown }).type : undefined;
}

/** The run said it ended, or its driver said how its process ended (`run.process.ended`). */
function endsTheRun(event: unknown): boolean {
    const type = eventType(event);
    return type === 'run.finished' || type === 'run.stream.closing' || type === 'run.process.ended';
}

/** An event after which a run's stop no longer stands: the run ended, or another started. */
function endsTheStop(event: unknown): boolean {
    const type = eventType(event);
    return type === 'run.started' || type === 'run.finished' || type === 'run.stream.closing';
}

/**
 * What an event past the cap of the window says of how its agent stands now:
 * the agent, and the event's kind, of which the last alone counts. Nothing for
 * an event that names no agent, and for the text and the tool calls of one,
 * which are a part of its transcript and say nothing of where it is.
 */
function standingOf(event: unknown): { instance: string; type: string } | undefined {
    const { instance, type } = (event && typeof event === 'object' ? event : {}) as { instance?: unknown; type?: unknown };
    if (typeof instance !== 'string' || instance === '' || typeof type !== 'string') {
        return undefined;
    }
    return type === 'agent.message.delta' || type.startsWith('agent.tool_call') ? undefined : { instance, type };
}

/**
 * Neutral per-diagram execution-state registry (v2 seam). Consumers push
 * node states from whatever runner they own (a run driver, a profile's status
 * source); the host forwards each change to the diagram, which draws them.
 * Nothing here spawns processes or reads run artifacts.
 */
export class ExecutionOverlayRegistry implements ExecutionOverlaySink {
    private readonly states = new Map<string, ExecutionNodeState[]>();
    private readonly listeners = new Set<ExecutionOverlayListener>();
    private readonly eventsListeners = new Set<ExecutionOverlayEventsListener>();
    /**
     * Bounded per-sourceUri replay window (Task 4). Holds the current run's
     * emitted events so a webview that closes and reopens MID-RUN can be replayed
     * back to the live bar state. Anchored at run.started; capped at
     * {@link EXECUTION_EVENT_REPLAY_LIMIT}.
     */
    private readonly replayBuffers = new Map<string, unknown[]>();
    /**
     * How each agent stands, by the events the cap kept out of the window: the
     * last of each kind of its last firing, in the order they came. A few an
     * agent, however long the run. A webview that opens is given them after
     * the window, or it would show an agent where it was at the cap: one that
     * has ended as running, and one that began since not at all.
     */
    private readonly standings = new Map<string, Map<string, unknown>>();
    /** The run's end and how its process ended, where they came past the cap. */
    private readonly runEnds = new Map<string, unknown[]>();
    /**
     * How the stop of each source's run stands: its last `RUN_STOP_EVENT_TYPE`
     * event while the run is stopping, none once it has ended. Held apart from
     * the replay window, whose cap keeps a run's oldest events: a stop comes
     * late in a run, and its end later still. A webview that opens is given it
     * after the window.
     */
    private readonly stopStates = new Map<string, unknown>();

    /**
     * Derives the replay-buffer key from a source URI. Injected so the buffer
     * keys through the SAME canonicalization the editor provider uses for its
     * client/URI resolution (Task-4 review M2): the run driver emits with one URI
     * form and the provider replays with another, and those must resolve to the
     * same buffer even when the raw strings differ. Defaults to identity so the
     * registry stays product- and vscode-neutral and unit-testable without a host.
     */
    constructor(private readonly bufferKeyOf: (sourceUri: string) => string = uri => uri) {}

    /**
     * Replace the states of a source; an empty list takes them off. The states
     * key through the same canonicalization as the replay window, for the same
     * reason: the publisher names the diagram with one URI form and the editor
     * provider asks for it, on a reopen, with another. Listeners get the URI as
     * it was published.
     */
    publish(sourceUri: string, states: ExecutionNodeState[]): void {
        const key = this.bufferKeyOf(sourceUri);
        if (states.length === 0) {
            this.states.delete(key);
        } else {
            this.states.set(key, [...states]);
        }
        for (const l of this.listeners) l(sourceUri);
    }

    clear(sourceUri: string): void {
        // A cleared source has no live run: drop its replay window too so a later
        // reopen does not resurrect a stale run's bar.
        const key = this.bufferKeyOf(sourceUri);
        this.replayBuffers.delete(key);
        this.standings.delete(key);
        this.runEnds.delete(key);
        this.stopStates.delete(key);
        if (this.states.delete(key)) {
            for (const l of this.listeners) l(sourceUri);
        }
    }

    get(sourceUri: string): readonly ExecutionNodeState[] {
        return this.states.get(this.bufferKeyOf(sourceUri)) ?? [];
    }

    onDidChange(listener: ExecutionOverlayListener): { dispose(): void } {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    }

    /**
     * Opaque event channel, separate from the states channel. Consumers push a
     * batch of stream events (e.g. an agent token stream) for a source URI; the
     * platform's bridge forwards them to the owning webview. The exact array is
     * handed to each listener (zero-copy live path — onDidChange never fires), and
     * a bounded copy is appended to the source's replay window so a webview
     * reopened MID-RUN can be replayed back to the live bar state.
     */
    emitEvents(sourceUri: string, events: unknown[]): void {
        this.appendToReplayBuffer(sourceUri, events);
        for (const l of this.eventsListeners) l(sourceUri, events);
    }

    onDidEmitEvents(listener: ExecutionOverlayEventsListener): { dispose(): void } {
        this.eventsListeners.add(listener);
        return { dispose: () => this.eventsListeners.delete(listener) };
    }

    /**
     * The current replay window for a source URI, as a copy (callers may mutate
     * freely). Empty for a source that never emitted — the host drain then skips
     * the bridge send entirely. The window is anchored at the current run's
     * run.started and bounded by {@link EXECUTION_EVENT_REPLAY_LIMIT}; how each
     * agent stands since, and the run's end, come after it.
     */
    replayEvents(sourceUri: string): unknown[] {
        const key = this.bufferKeyOf(sourceUri);
        const stop = this.stopStates.get(key);
        return [
            ...(this.replayBuffers.get(key) ?? []),
            ...(this.standings.get(key)?.values() ?? []),
            ...(this.runEnds.get(key) ?? []),
            ...(stop !== undefined ? [stop] : [])
        ];
    }

    /**
     * Fold a live batch into the source's bounded replay window.
     *
     * Semantics (see task-4-report):
     *  - a run.started event RESETS the window; the run.started itself becomes the
     *    window's first entry (matching the client's clear-and-restart);
     *  - otherwise events append until the window reaches
     *    {@link EXECUTION_EVENT_REPLAY_LIMIT} — ANCHOR-PRESERVING overflow: once
     *    the cap is hit, further events for the current run are dropped from the
     *    window (the newest 256th..N are shed), keeping the OLDEST window that
     *    still starts at run.started. Dropping the anchor instead (a newest-N ring)
     *    would leave the client's runActive false and the bar diverging from the
     *    never-closed case, so the anchor is retained on purpose. How each agent
     *    stands is kept past the cap (see `standings`), and so are the run's end
     *    (`run.finished`, `run.stream.closing`) and how its process ended
     *    (`run.process.ended`), the last of each.
     * The window is rebuilt as a new array (no in-place mutation of the stored one).
     */
    private appendToReplayBuffer(sourceUri: string, events: unknown[]): void {
        const key = this.bufferKeyOf(sourceUri);
        let next = (this.replayBuffers.get(key) ?? []).slice();
        for (const event of events) {
            // The stop's state is held apart, never in the window (see `stopStates`).
            if (eventType(event) === RUN_STOP_EVENT_TYPE) {
                if ((event as { state?: unknown }).state === 'stopping') {
                    this.stopStates.set(key, event);
                } else {
                    this.stopStates.delete(key);
                }
                continue;
            }
            if (endsTheStop(event)) {
                this.stopStates.delete(key);
            }
            if (isRunStartedEvent(event)) {
                next = [event];
                this.standings.delete(key);
                this.runEnds.delete(key);
            } else if (next.length < EXECUTION_EVENT_REPLAY_LIMIT) {
                next.push(event);
            } else if (endsTheRun(event)) {
                // The end is kept past the cap, once, and how the run's process ended
                // once beside it: without them a webview that opens after a long run
                // is told the run still runs.
                const processEnd = (e: unknown): boolean => eventType(e) === 'run.process.ended';
                const others = (this.runEnds.get(key) ?? []).filter(end => processEnd(end) !== processEnd(event));
                this.runEnds.set(key, [...others, event]);
            } else {
                this.keepStanding(key, event);
            }
            // The rest is shed: anchor-preserving cap reached.
        }
        this.replayBuffers.set(key, next);
    }

    /** Keep `event`, past the cap, where it says how its agent stands. */
    private keepStanding(key: string, event: unknown): void {
        const said = standingOf(event);
        if (!said) {
            return;
        }
        const standing = this.standings.get(key) ?? new Map<string, unknown>();
        this.standings.set(key, standing);
        const agent = `${JSON.stringify(said.instance)} `;
        if (said.type === 'agent.message.start') {
            // A firing begins: nothing of the one before says where the agent is.
            for (const kept of [...standing.keys()]) {
                if (kept.startsWith(agent)) {
                    standing.delete(kept);
                }
            }
        }
        // Deleted first, so that the kept ones stay in the order they came.
        standing.delete(agent + said.type);
        standing.set(agent + said.type, event);
    }
}
