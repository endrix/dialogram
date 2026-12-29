/**
 * Where each agent is, for a webview that opens late in a run: the replay
 * window keeps a run's oldest events, so past its cap it is given, after the
 * window, the last events that say how each agent stands.
 */
import { describe, expect, it } from 'vitest';
import { EXECUTION_EVENT_REPLAY_LIMIT, ExecutionOverlayRegistry } from '../src/extension/diagram/execution-overlay';

const URI = 'file:///w/a.flow';
type Said = { type: string; instance?: string; [key: string]: unknown };
const page = (instance: string, n: number): Said => ({ type: 'print.page', instance, n });
const start = (instance: string, fire = 0): Said => ({ type: 'agent.message.start', instance, fire });
const end = (instance: string, fire = 0): Said => ({ type: 'agent.message.end', instance, fire, outcome: 'ended' });
/** A run at the cap: its start, `a`'s start, and pages of `a`. */
const full = (): ExecutionOverlayRegistry => {
    const reg = new ExecutionOverlayRegistry();
    reg.emitEvents(URI, [{ type: 'run.started' }, start('a'), ...Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT - 2 }, (_, i) => page('a', i))]);
    return reg;
};
const past = (reg: ExecutionOverlayRegistry): unknown[] => reg.replayEvents(URI).slice(EXECUTION_EVENT_REPLAY_LIMIT);

describe('how each agent stands, past the cap of the replay window', () => {
    it('is its last event of each kind, in the order they came', () => {
        const reg = full();
        for (let i = 0; i < 1000; i += 1) {
            reg.emitEvents(URI, [page('a', 1000 + i), { type: 'agent.message.delta', instance: 'a', delta: 'x' }, { type: 'agent.tool_call', instance: 'a', name: 't' }]);
        }
        reg.emitEvents(URI, [end('a'), start('b'), { type: 'print.warming', instance: 'b' }]);
        expect(past(reg)).toEqual([page('a', 1999), end('a'), start('b'), { type: 'print.warming', instance: 'b' }]);
    });

    it('is of its last firing alone, and of no other agent', () => {
        const reg = full();
        reg.emitEvents(URI, [end('a'), start('b'), page('b', 1), start('a', 1), page('a', 7)]);
        expect(past(reg)).toEqual([start('b'), page('b', 1), start('a', 1), page('a', 7)]);
    });

    it('comes before the end of the run, and goes with the next run', () => {
        const reg = full();
        reg.emitEvents(URI, [end('a'), { type: 'run.finished' }, { type: 'run.process.ended', status: 'succeeded' }]);
        expect(past(reg)).toEqual([end('a'), { type: 'run.finished' }, { type: 'run.process.ended', status: 'succeeded' }]);
        reg.emitEvents(URI, [{ type: 'run.started' }]);
        expect(reg.replayEvents(URI)).toEqual([{ type: 'run.started' }]);
    });

    it('is forgotten when the source is cleared', () => {
        const reg = full();
        reg.emitEvents(URI, [end('a'), { type: 'run.finished' }]);
        reg.clear(URI);
        expect(reg.replayEvents(URI)).toEqual([]);
    });
});
