/**
 * The runs the platform stopped, as it records them in a run output folder:
 * one JSON line a record, in {@link RUN_STOPS_FILE}, beside the tool's own
 * run log. A run's history reads them to tell a run that was stopped from
 * one that failed, since a tool records a run it was asked to stop as it
 * records any run that ended on an error. The record is the platform's own:
 * nothing of it is read from the tool, and the tool reads none of it.
 *
 * A record is written by the run driver once a press of Stop (or the
 * window's close) has sent a stop its signal; it names the run by its file
 * and the time the driver started it, and by the run's id and workflow where
 * the run had said them. A record that names no id is followed by one that
 * does once the driver learns it. When the run ends while the driver still hears it, and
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
    /** The run's id, where a file of the run (its live file, or its entry in the run log) had carried it. */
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

/** A run of the records: the last of its records, and the id and workflow any of them named. */
interface RecordedRun {
    last: RunStopRecord;
    runId?: string;
    workflowName?: string;
}

/** The records grouped by run (its file and the driver's start of it), in the order each run was first recorded. */
function recordedRuns(records: readonly RunStopRecord[]): RecordedRun[] {
    const runs = new Map<string, RecordedRun>();
    for (const record of records) {
        const key = `${record.startedAtMs}|${record.sourcePath}`;
        const known = runs.get(key);
        runs.set(key, {
            last: record,
            runId: record.runId ?? known?.runId,
            workflowName: record.workflowName ?? known?.workflowName
        });
    }
    return [...runs.values()];
}

/** The records of one {@link RUN_STOPS_FILE}, read once for the history of a read. */
export interface RunStopsIndex {
    /**
     * Whether the platform stopped the run of a history entry: the last record
     * of the run says stopped. A run whose records named an id is matched by
     * that id alone. Only a run none of whose records ever named one is matched
     * otherwise: by its file (`samePath`) and by the entry's own start, which
     * falls between the driver's start of the run and the stop.
     */
    stopped(entry: { runId?: string; sourcePath?: string; startedAt?: string }, samePath: (a: string, b: string) => boolean): boolean;
    /**
     * The runs the history can list by their records alone, where the tool
     * wrote no entry of its own: the records named the run's id and its
     * workflow, and the last says whether the platform stopped it. A tool
     * killed, or ended by a signal it does not catch, writes no entry; a run
     * whose last record says it was not stopped after all (a stop pressed,
     * then the run killed from outside) is one that failed. A run whose
     * workflow no record named is not listed: its file may hold several
     * workflows. A record names an id only once a file of the run carried it.
     */
    readonly listedByRecord: ReadonlyArray<RunStopRecord & { runId: string; workflowName: string }>;
}

/** The index of the records of a {@link RUN_STOPS_FILE}, built once for a read of the history. */
export function indexRunStops(records: readonly RunStopRecord[]): RunStopsIndex {
    const runs = recordedRuns(records);
    const byId = new Map<string, boolean>();
    const withoutId: RunStopRecord[] = [];
    const listedByRecord: Array<RunStopRecord & { runId: string; workflowName: string }> = [];
    for (const { last, runId, workflowName } of runs) {
        if (runId === undefined) {
            withoutId.push(last);
            continue;
        }
        byId.set(runId, last.stopped);
        if (workflowName !== undefined) {
            listedByRecord.push({ ...last, runId, workflowName });
        }
    }
    return {
        listedByRecord,
        stopped(entry, samePath) {
            if (typeof entry.runId === 'string' && byId.has(entry.runId)) {
                return byId.get(entry.runId)!;
            }
            const started = typeof entry.startedAt === 'string' ? Date.parse(entry.startedAt) : NaN;
            if (!Number.isFinite(started) || typeof entry.sourcePath !== 'string') {
                return false;
            }
            for (const last of withoutId) {
                if (started >= last.startedAtMs && started <= last.stoppedAtMs && samePath(last.sourcePath, entry.sourcePath)) {
                    return last.stopped;
                }
            }
            return false;
        }
    };
}

/** How large a {@link RUN_STOPS_FILE} may grow before it is made small again ({@link compactRunStops}). */
export const RUN_STOPS_MAX_BYTES = 512 * 1024;

/** How many runs {@link compactRunStops} keeps: the latest. */
export const RUN_STOPS_KEPT_RUNS = 1000;

/**
 * The records of a {@link RUN_STOPS_FILE} made small again: one record a run
 * (its last, with the id and workflow any of its records named), for the
 * {@link RUN_STOPS_KEPT_RUNS} runs recorded last. Each run of a history reads
 * the same from them as from the records they replace. A run older than those
 * is told by the tool's own record alone again.
 */
export function compactRunStops(records: readonly RunStopRecord[]): RunStopRecord[] {
    return recordedRuns(records)
        .sort((a, b) => a.last.stoppedAtMs - b.last.stoppedAtMs)
        .slice(-RUN_STOPS_KEPT_RUNS)
        .map(({ last, runId, workflowName }) => ({
            ...last,
            ...(runId !== undefined ? { runId } : {}),
            ...(workflowName !== undefined ? { workflowName } : {})
        }));
}
