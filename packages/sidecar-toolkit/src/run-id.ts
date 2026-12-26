import { randomBytes } from 'node:crypto';

/**
 * A new id for a run the driver starts, made before the run's process is
 * spawned and given to its command line (`CliRunRequest.runId`), so that the
 * driver knows its run from the start and never takes another run of the same
 * file for it.
 *
 * Its form is `YYYY-MM-DDTHH-MM-SS-mmmZ_<16 hex digits>`: the time the run is
 * started, in UTC, then 64 random bits. The time first sorts the ids, and the
 * folders named by them, in the order the runs started. The random part has
 * 16 hex digits where an id a tool makes for itself in the same form has 8,
 * so that no id a tool makes is ever one the driver made; and two windows that
 * start a run of one file in the same millisecond draw two of 2^64 values.
 * Only letters, digits, `-` and `_` are used, so that a tool that names a
 * folder by its run's id has no character to replace, and the id it writes
 * in its live files and its run log is the id it was given.
 */
export function newRunId(now: Date = new Date(Date.now())): string {
    const time = now.toISOString().replace(/[:.]/g, '-');
    return `${time}_${randomBytes(8).toString('hex')}`;
}
