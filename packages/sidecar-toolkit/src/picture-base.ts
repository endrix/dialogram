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
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { resolveRunRoot } from './run-root.js';

/** The folder a run ran in, from the record in its folder, or undefined when the record says none. */
export async function recordedRunFolder(runFolder: string): Promise<string | undefined> {
    try {
        const record = JSON.parse(await fs.readFile(path.join(runFolder, 'run.wf-run.json'), 'utf8')) as { cwd?: unknown };
        return typeof record?.cwd === 'string' && path.isAbsolute(record.cwd) ? record.cwd : undefined;
    } catch {
        return undefined;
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
