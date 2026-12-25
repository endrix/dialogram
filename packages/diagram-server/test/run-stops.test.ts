/**
 * The platform's records of the runs it stopped (`run-stops.ts` of
 * `@dialogram/shared`), as the run history reads them: which entry of a run
 * log a record is about, and which record of a run counts.
 */
import { describe, expect, it } from 'vitest';
import { compactRunStops, indexRunStops, parseRunStops, RUN_STOPS_KEPT_RUNS, runStopLine, type RunStopRecord } from '@dialogram/shared';

const same = (a: string, b: string) => a === b;
/** Whether the platform stopped the run of `entry`, by the index of `records`. */
const stoppedByThePlatform = (entry: { runId?: string; sourcePath?: string; startedAt?: string }, records: RunStopRecord[], samePath = same) =>
    indexRunStops(records).stopped(entry, samePath);
const at = (ms: number) => new Date(ms).toISOString();
const T = Date.parse('2026-12-25T10:00:00Z');
const stop = (more: Partial<RunStopRecord> = {}): RunStopRecord =>
    ({ sourcePath: '/p/top.py', startedAtMs: T, stoppedAtMs: T + 9_000, stopped: true, ...more });

describe('the records of the runs the platform stopped', () => {
    it('read back what was written, and pass over a line that is not one', () => {
        const text = runStopLine(stop({ runId: 'r1' })) + '{"cut short\n' + 'null\n' + runStopLine(stop({ stopped: false }));
        expect(parseRunStops(text)).toEqual([stop({ runId: 'r1' }), stop({ stopped: false })]);
    });

    it('match an entry by the run\'s id where the record has it, and by nothing else then', () => {
        const records = [stop({ runId: 'r1' })];
        expect(stoppedByThePlatform({ runId: 'r1', sourcePath: '/other.py' }, records)).toBe(true);
        expect(stoppedByThePlatform({ runId: 'r2', sourcePath: '/p/top.py', startedAt: at(T + 100) }, records)).toBe(false);
    });

    it('match an entry with no id by its file and a start between the driver\'s start and the stop', () => {
        const records = [stop()];
        expect(stoppedByThePlatform({ runId: 'x', sourcePath: '/p/top.py', startedAt: at(T + 400) }, records)).toBe(true);
        // A run of the same file started after the stop is another run.
        expect(stoppedByThePlatform({ runId: 'y', sourcePath: '/p/top.py', startedAt: at(T + 20_000) }, records)).toBe(false);
        expect(stoppedByThePlatform({ runId: 'x', sourcePath: '/p/other.py', startedAt: at(T + 400) }, records)).toBe(false);
        expect(stoppedByThePlatform({ runId: 'x', sourcePath: '/p/top.py' }, records)).toBe(false);
    });

    it('match by the time only a run none of whose records named an id, and only from the driver\'s own start of it', () => {
        // A run of the file that started just before the driver started its own is another run.
        expect(stoppedByThePlatform({ runId: 'x', sourcePath: '/p/top.py', startedAt: at(T - 2_000) }, [stop()])).toBe(false);
        // A record that named an id matches that run alone, whatever the time of another.
        const named = [stop(), stop({ runId: 'r1' })];
        expect(stoppedByThePlatform({ runId: 'x', sourcePath: '/p/top.py', startedAt: at(T + 400) }, named)).toBe(false);
        expect(stoppedByThePlatform({ runId: 'r1', sourcePath: '/p/top.py', startedAt: at(T + 400) }, named)).toBe(true);
    });

    it('take the last record of a run: one that says it was not stopped after all wins, its id kept', () => {
        const records = [stop({ runId: 'r1' }), stop({ stopped: false })];
        expect(stoppedByThePlatform({ runId: 'r1' }, records)).toBe(false);
        expect(stoppedByThePlatform({ runId: 'r1' }, [stop({ runId: 'r1' })])).toBe(true);
    });
});

describe('the runs known by the records alone', () => {
    it('are the runs whose records have an id, with the workflow a record named', () => {
        const records = [
            stop({ runId: 'r1', workflowName: 'top' }),
            stop({ startedAtMs: T + 1, runId: 'r2' }), stop({ startedAtMs: T + 1, stopped: false }),
            stop({ startedAtMs: T + 2 })
        ];
        expect(indexRunStops(records).listedByRecord).toEqual([stop({ runId: 'r1', workflowName: 'top' })]);
    });

    it('are a run whose last record says it was not stopped after all too, as not stopped: one killed from outside after a press', () => {
        const records = [stop({ runId: 'r1', workflowName: 'top' }), stop({ runId: 'r1', workflowName: 'top', stopped: false })];
        expect(indexRunStops(records).listedByRecord).toEqual([stop({ runId: 'r1', workflowName: 'top', stopped: false })]);
    });

    it('are not a run whose workflow no record named: its file may hold several', () => {
        expect(indexRunStops([stop({ runId: 'r1' })]).listedByRecord).toEqual([]);
    });
});

describe('the records made small again', () => {
    it('keep one record a run, the last, with the id and workflow any of its records named, for the runs recorded last', () => {
        const records = [
            stop({ startedAtMs: 1, stoppedAtMs: 1 }), stop({ startedAtMs: 1, stoppedAtMs: 1, runId: 'r1', workflowName: 'top' }),
            stop({ startedAtMs: 1, stoppedAtMs: 1, stopped: false }),
            stop({ startedAtMs: 2, stoppedAtMs: 2, runId: 'r2' })
        ];
        const kept = compactRunStops(records);
        expect(kept).toEqual([
            stop({ startedAtMs: 1, stoppedAtMs: 1, stopped: false, runId: 'r1', workflowName: 'top' }),
            stop({ startedAtMs: 2, stoppedAtMs: 2, runId: 'r2' })
        ]);
        for (const entry of [{ runId: 'r1' }, { runId: 'r2' }]) {
            expect(indexRunStops(kept).stopped(entry, same)).toBe(indexRunStops(records).stopped(entry, same));
        }
        const many = Array.from({ length: RUN_STOPS_KEPT_RUNS + 5 }, (_, i) => stop({ startedAtMs: i, stoppedAtMs: i, runId: `r${i}` }));
        expect(compactRunStops(many).map(record => record.runId)).toEqual(many.slice(5).map(record => record.runId));
    });
});
