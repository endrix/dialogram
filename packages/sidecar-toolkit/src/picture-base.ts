/**
 * The folder a relative picture path of a diagram is read from, as the
 * toolkit's profile gives it by default (shared `NodePictureBase`): where the
 * product's CLI works, not the folder of the file shown.
 *
 * - A path the graph names is read from the run root of the file
 *   (`resolveRunRoot`), where the plan that drew the graph and every run of
 *   the file start.
 * - A token a run left is read from the folder that run ran in, as its
 *   record says it (`run.wf-run.json`, `cwd`, an absolute path), and from
 *   the run root when the record says none.
 */
import { constants, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { resolveRunRoot } from './run-root.js';

/** The most of a run record read (a real one holds tens of kilobytes): a larger file says no folder. */
export const RUN_RECORD_BYTES_AT_MOST = 1024 * 1024;

/** Read-only and without waiting, where the system has the flag: a FIFO of the record's name opens at once and is refused. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/** The folder each record said, by its path, while its modification time and size stay the same. */
const recorded = new Map<string, { mtimeMs: number; size: number; folder: string | undefined }>();

/**
 * The folder a run ran in, from the record in its folder, or undefined when
 * the record says none: a record that is not a regular file, is larger than
 * `RUN_RECORD_BYTES_AT_MOST`, or is not JSON naming an absolute `cwd`.
 */
export async function recordedRunFolder(runFolder: string): Promise<string | undefined> {
    const file = path.join(runFolder, 'run.wf-run.json');
    let handle: fs.FileHandle | undefined;
    try {
        handle = await fs.open(file, OPEN_FLAGS);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > RUN_RECORD_BYTES_AT_MOST) {
            return undefined;
        }
        const kept = recorded.get(file);
        if (kept && kept.mtimeMs === stat.mtimeMs && kept.size === stat.size) {
            return kept.folder;
        }
        // One byte past its size tells a record that grew since its stat
        // (a run writing it): it says no folder this time, and is read again.
        const buffer = new Uint8Array(stat.size + 1);
        let total = 0;
        for (let read = -1; read !== 0 && total < buffer.length; total += read) {
            ({ bytesRead: read } = await handle.read(buffer, total, buffer.length - total, total));
        }
        if (total > stat.size) {
            return undefined;
        }
        const record = JSON.parse(new TextDecoder().decode(buffer.subarray(0, total))) as { cwd?: unknown };
        const folder = typeof record?.cwd === 'string' && path.isAbsolute(record.cwd) ? record.cwd : undefined;
        if (recorded.size >= 64) {
            recorded.clear();
        }
        recorded.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, folder });
        return folder;
    } catch {
        return undefined;
    } finally {
        await handle?.close().catch(() => undefined);
    }
}

/** The toolkit's `NodePictureBase`: the run's folder for a token, the run root of the file otherwise. */
export async function runPictureBase(of: { file: string; runFolder?: string }): Promise<string> {
    if (of.runFolder) {
        const recorded = await recordedRunFolder(of.runFolder);
        if (recorded) {
            return recorded;
        }
    }
    return resolveRunRoot(of.file);
}
