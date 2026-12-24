import { RUN_STOP_EVENT_TYPE } from '@dialogram/shared';

/**
 * How the stop of the diagram's run stands, for the Stop control of the
 * palette's header. A run driver that stops a run by stages says it among
 * the run's execution events (`RUN_STOP_EVENT_TYPE`): `stopping` once a
 * stage was sent, with what the next press does, and `ended` once the run
 * has ended. A run that starts afresh (`run.started`), or that says it has
 * ended (`run.finished`, `run.stream.closing`), is not stopping.
 * Without such events, which is every run stopped as before, Stop stays as
 * it is drawn.
 */
export interface RunStopState {
    stopping: boolean;
    /** While stopping: what the next press of Stop does, in the product's words. */
    next?: string;
}

/** The window event fired when the state changes. */
export const RUN_STOP_UPDATED_EVENT = 'dialogram.runStop.updated';

let current: RunStopState = { stopping: false };

export function runStopState(): RunStopState {
    return current;
}

function become(next: RunStopState): void {
    if (current.stopping === next.stopping && current.next === next.next) {
        return;
    }
    current = next;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(RUN_STOP_UPDATED_EVENT));
    }
}

/**
 * Folds one execution event into the state. True when the event was the
 * stop's own, which then needs nothing else.
 */
export function applyRunStopEvent(event: { type?: unknown; state?: unknown; next?: unknown }): boolean {
    if (event.type === 'run.started' || event.type === 'run.finished' || event.type === 'run.stream.closing') {
        become({ stopping: false });
        return false;
    }
    if (event.type !== RUN_STOP_EVENT_TYPE) {
        return false;
    }
    if (event.state === 'stopping') {
        const next = typeof event.next === 'string' && event.next.trim() !== '' ? event.next : undefined;
        become({ stopping: true, ...(next ? { next } : {}) });
    } else {
        become({ stopping: false });
    }
    return true;
}
