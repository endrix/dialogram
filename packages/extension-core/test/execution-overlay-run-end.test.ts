/**
 * The end of a run, for a webview that opens after it: the replay window keeps
 * a run's oldest events, so a run that streamed more than the window holds
 * would be replayed as still running (its `run.started` and no end), and the
 * diagram would show its agents as running. The end is kept whatever the run
 * streamed.
 */
import { describe, expect, it } from 'vitest';
import { EXECUTION_EVENT_REPLAY_LIMIT, ExecutionOverlayRegistry } from '../src/extension/diagram/execution-overlay';

const URI = 'file:///w/a.flow';
const typeOf = (event: unknown): unknown => (event as { type?: unknown }).type;

describe('the end of a run in the replay window', () => {
    for (const end of [{ type: 'run.finished' }, { type: 'run.stream.closing', reason: 'finished' }]) {
        it(`is kept after a run that streamed more than the window holds (${end.type})`, () => {
            const reg = new ExecutionOverlayRegistry();
            reg.emitEvents(URI, [{ type: 'run.started' }]);
            reg.emitEvents(URI, Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT + 50 }, (_, i) => ({ type: 'agent.message.delta', instance: 'a', delta: String(i) })));
            reg.emitEvents(URI, [end]);

            const replay = reg.replayEvents(URI);
            expect(typeOf(replay[0])).toBe('run.started');
            expect(replay.at(-1)).toEqual(end);
            expect(replay).toHaveLength(EXECUTION_EVENT_REPLAY_LIMIT + 1);
        });
    }

    it('is kept once, the last one the run said', () => {
        const reg = new ExecutionOverlayRegistry();
        reg.emitEvents(URI, [{ type: 'run.started' }]);
        reg.emitEvents(URI, Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT }, () => ({ type: 'agent.message.delta', instance: 'a', delta: 'x' })));
        reg.emitEvents(URI, [{ type: 'run.finished' }, { type: 'run.stream.closing', reason: 'finished' }]);

        const ends = reg.replayEvents(URI).filter(event => typeOf(event) === 'run.finished' || typeOf(event) === 'run.stream.closing');
        expect(ends).toEqual([{ type: 'run.stream.closing', reason: 'finished' }]);
    });

    it("keeps how the run's process ended beside the run's end, both in their order", () => {
        const reg = new ExecutionOverlayRegistry();
        reg.emitEvents(URI, [{ type: 'run.started' }]);
        reg.emitEvents(URI, Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT + 5 }, () => ({ type: 'agent.message.delta', instance: 'a', delta: 'x' })));
        reg.emitEvents(URI, [{ type: 'run.finished' }, { type: 'run.process.ended', status: 'failed' }]);

        expect(reg.replayEvents(URI).slice(-2)).toEqual([{ type: 'run.finished' }, { type: 'run.process.ended', status: 'failed' }]);
    });

    it('is as before for a run within the window: every event in its order', () => {
        const reg = new ExecutionOverlayRegistry();
        reg.emitEvents(URI, [{ type: 'run.started' }, { type: 'agent.message.start', instance: 'a' }, { type: 'run.finished' }]);
        expect(reg.replayEvents(URI).map(typeOf)).toEqual(['run.started', 'agent.message.start', 'run.finished']);
    });
});
