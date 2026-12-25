/**
 * The runs the platform stopped, as it records them in a run output folder:
 * one JSON line a record, in {@link RUN_STOPS_FILE}, beside the tool's own
 * run log. A run's history reads them to tell a run that was stopped from
 * one that failed, since a tool records a run it was asked to stop as it
 * records any run that ended on an error. The record is the platform's own:
 * nothing of it is read from the tool, and the tool reads none of it.
 *
 * A record is written by the run driver once a press of Stop (or the
 * window's close) has sent a stop by stages its signal; it names the run by
 * its file and the time the driver started it, and by the run's id where the
 * run had said it. When the run ends while the driver still hears it, and
 * the driver finds it was not stopped (it finished, or failed by itself), a
 * second record for the same run says so, and the last record of a run is
 * the one that counts.
 */

/** The file, in a run output folder, that holds the platform's records of the runs it stopped. */
export const RUN_STOPS_FILE = 'dialogram-run-stops.jsonl';

/** One record of {@link RUN_STOPS_FILE}. */
export interface RunStopRecord {
    /** The run's file, as the driver started it. */
    sourcePath: string;
    /** When the driver started the run (ms since the epoch): with `sourcePath`, the run's key. */
    startedAtMs: number;
    /** When the stop's signal was sent (ms since the epoch). */
    stoppedAtMs: number;
    /** The run's id, where the run had said it before the stop. */
    runId?: string;
    /** The workflow the driver ran, where it named one. */
    workflowName?: string;
    /** False in a later record of a run the driver found was not stopped after all. */
    stopped: boolean;
}

/** The records of a {@link RUN_STOPS_FILE}'s text: a line that is not one is passed over. */
export function parseRunStops(text: string): RunStopRecord[] {
    const records: RunStopRecord[] = [];
    for (const line of text.split('\n')) {
        if (line.trim() === '') {
            continue;
        }
        try {
            const value = JSON.parse(line) as Partial<RunStopRecord>;
            if (value && typeof value.sourcePath === 'string' && typeof value.startedAtMs === 'number'
                && typeof value.stoppedAtMs === 'number' && typeof value.stopped === 'boolean') {
                records.push({
                    sourcePath: value.sourcePath,
                    startedAtMs: value.startedAtMs,
                    stoppedAtMs: value.stoppedAtMs,
                    stopped: value.stopped,
                    ...(typeof value.runId === 'string' && value.runId !== '' ? { runId: value.runId } : {}),
                    ...(typeof value.workflowName === 'string' && value.workflowName !== '' ? { workflowName: value.workflowName } : {})
                });
            }
        } catch {
            // A line cut short, or not ours: passed over.
        }
    }
    return records;
}

/** A record as a line of {@link RUN_STOPS_FILE}. */
export function runStopLine(record: RunStopRecord): string {
    return JSON.stringify(record) + '\n';
}

/** How long before the driver's start of a run the run's own start may say it began (clocks read apart). */
const START_SLACK_MS = 5_000;

/**
 * Whether the platform stopped the run of a history entry: the last record of
 * the run that matches it says stopped. A record matches by the run's id
 * where it has one; otherwise by the run's file (`samePath`) and by the run's
 * own start (`entry.startedAt`), which falls between the driver's start of it
 * and the stop.
 */
export function stoppedByThePlatform(
    entry: { runId?: string; sourcePath?: string; startedAt?: string },
    records: readonly RunStopRecord[],
    samePath: (a: string, b: string) => boolean
): boolean {
    const runs = new Map<string, { last: RunStopRecord; runId?: string }>();
    for (const record of records) {
        const key = `${record.startedAtMs}|${record.sourcePath}`;
        const known = runs.get(key);
        runs.set(key, { last: record, runId: record.runId ?? known?.runId });
    }
    const started = typeof entry.startedAt === 'string' ? Date.parse(entry.startedAt) : NaN;
    for (const { last, runId } of runs.values()) {
        const matches = runId !== undefined
            ? runId === entry.runId
            : typeof entry.sourcePath === 'string' && samePath(last.sourcePath, entry.sourcePath)
                && Number.isFinite(started) && started >= last.startedAtMs - START_SLACK_MS && started <= last.stoppedAtMs;
        if (matches) {
            return last.stopped;
        }
    }
    return false;
}

/**
 * The runs the platform stopped by their records alone, the last record of
 * each run first seen: those whose last record says stopped and that have an
 * id. The history lists such a run as stopped though the tool wrote no entry
 * for it, as a tool killed, or ended by a signal it does not catch, writes
 * none. A run with no id is not listed: the tool had shown nothing of it.
 */
export function stoppedRunsOfRecords(records: readonly RunStopRecord[]): Array<RunStopRecord & { runId: string }> {
    const runs = new Map<string, { last: RunStopRecord; runId?: string; workflowName?: string }>();
    for (const record of records) {
        const key = `${record.startedAtMs}|${record.sourcePath}`;
        const known = runs.get(key);
        runs.set(key, { last: record, runId: record.runId ?? known?.runId, workflowName: record.workflowName ?? known?.workflowName });
    }
    const stopped: Array<RunStopRecord & { runId: string }> = [];
    for (const { last, runId, workflowName } of runs.values()) {
        if (last.stopped && runId !== undefined) {
            stopped.push({ ...last, runId, ...(workflowName ? { workflowName } : {}) });
        }
    }
    return stopped;
}
