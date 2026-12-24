/**
 * The stop of a run by stages, as a diagram opened during the run or after it
 * is told it: the registry holds the run's current stop state apart from the
 * replay window, whose cap keeps a run's oldest events, gives it after the
 * window to a webview that opens, and gives none once the run has ended.
 */
import { describe, expect, it } from 'vitest';
import { RUN_STOP_EVENT_TYPE } from '@dialogram/shared';
import { EXECUTION_EVENT_REPLAY_LIMIT, ExecutionOverlayRegistry } from '../src/extension/diagram/execution-overlay';

const URI = 'file:///w/a.flow';
const stopping = (next: string) => ({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next });
const ended = { type: RUN_STOP_EVENT_TYPE, state: 'ended' };
/** A run that has streamed more events than the window keeps. */
function chattyRun(reg: ExecutionOverlayRegistry): void {
    reg.emitEvents(URI, [{ type: 'run.started' }]);
    reg.emitEvents(URI, Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT + 50 }, (_, i) => ({ type: 'agent.message.delta', instance: 'a', delta: String(i) })));
}

describe('the stop state of a run, for a webview that opens', () => {
    it('is given after the window while the run is stopping, however many events the run streamed', () => {
        const reg = new ExecutionOverlayRegistry();
        chattyRun(reg);
        reg.emitEvents(URI, [stopping('Stop at once')]);
        reg.emitEvents(URI, [stopping('Kill the run')]);

        const replay = reg.replayEvents(URI);
        expect(replay).toHaveLength(EXECUTION_EVENT_REPLAY_LIMIT + 1);
        expect(replay.at(-1)).toEqual(stopping('Kill the run'));
        expect(replay.filter(event => (event as { type?: string }).type === RUN_STOP_EVENT_TYPE)).toHaveLength(1);
    });

    it('is none once the run has ended, even where the window is full', () => {
        const reg = new ExecutionOverlayRegistry();
        chattyRun(reg);
        reg.emitEvents(URI, [stopping('Kill the run')]);
        reg.emitEvents(URI, [ended]);

        expect(reg.replayEvents(URI).some(event => (event as { type?: string }).type === RUN_STOP_EVENT_TYPE)).toBe(false);
    });

    it('is none once the run says it ended, or another run starts', () => {
        for (const end of [{ type: 'run.finished' }, { type: 'run.stream.closing', reason: 'x' }, { type: 'run.started' }]) {
            const reg = new ExecutionOverlayRegistry();
            reg.emitEvents(URI, [{ type: 'run.started' }, stopping('Stop at once')]);
            reg.emitEvents(URI, [end]);
            expect(reg.replayEvents(URI).some(event => (event as { type?: string }).type === RUN_STOP_EVENT_TYPE)).toBe(false);
        }
    });

    it('is still handed to the live listeners as it comes, and goes with the source', () => {
        const reg = new ExecutionOverlayRegistry();
        const live: unknown[] = [];
        reg.onDidEmitEvents((_uri, events) => live.push(...events));
        reg.emitEvents(URI, [stopping('Stop at once')]);
        expect(live).toEqual([stopping('Stop at once')]);
        expect(reg.replayEvents(URI)).toEqual([stopping('Stop at once')]);
        reg.clear(URI);
        expect(reg.replayEvents(URI)).toEqual([]);
    });
});
