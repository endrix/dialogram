/**
 * The folder the runs of a file go to, as the run-output setting names it:
 * one rule for the run driver, which starts a run there and watches its live
 * records there (the toolkit's `CliRunDriver`), and for the server,
 * which reads the runs back from there: the viewer overlay, the agent
 * context and the run history (`source-model-storage.ts`).
 *
 * An absolute setting is the folder. A relative one is read from the folder
 * the product names for the file (`runOutputBase`, a profile option), and
 * from the file's own folder when the product names none, or names one that
 * is not an absolute path, or fails.
 */
import * as path from 'node:path';

/**
 * The folder a relative run-output setting is read from, for a file named by
 * its absolute path: an absolute path. Synchronous, since the run driver asks
 * for it on paths that cannot wait.
 *
 * It is called often: on every poll of every open diagram's live records
 * (about once a second each) and for each file of every model load. It must be
 * cheap and pure: the same folder for the same file until the product's own
 * state changes (a product that searches the disk keeps its answers, and drops
 * them when what it searched for changes). The file is the path as each side
 * names it: the editor's (`Uri.fsPath`, on Windows with a lowercase drive
 * letter) on the driver's side and on the server's, and on the server also the
 * paths the product's graph names (its tool's spelling, `C:\…` on Windows).
 */
export type RunOutputBase = (file: string) => string;

/** The setting's value when it has none. */
export const DEFAULT_RUN_OUTPUT_DIR = 'wf-out';

/** The setting key a product that names none reads. */
export const DEFAULT_RUN_OUTPUT_DIR_SETTING_KEY = 'runOutputDir';

/** The bases already warned of: a base that fails is said once, not at every poll. */
const warned = new WeakSet<RunOutputBase>();

function warnOnce(runOutputBase: RunOutputBase, ...what: unknown[]): void {
    if (!warned.has(runOutputBase)) {
        warned.add(runOutputBase);
        console.warn('[dialogram] the folder of the run output could not be found:', ...what, '(the file\'s own folder is used; said once)');
    }
}

/** The folder `runOutputBase` gives for `file`, or `undefined` when it gives no absolute one. */
function productBase(file: string, runOutputBase: RunOutputBase | undefined): string | undefined {
    if (typeof runOutputBase !== 'function') {
        return undefined;
    }
    try {
        const base = runOutputBase(file);
        if (typeof base === 'string' && path.isAbsolute(base)) {
            return base;
        }
        warnOnce(runOutputBase, `${JSON.stringify(base)} is not an absolute path`);
        return undefined;
    } catch (error) {
        warnOnce(runOutputBase, error);
        return undefined;
    }
}

/**
 * The run-output folder of `file` (an absolute path) for the setting's value
 * `setting`: `wf-out` when it is not a string.
 */
export function runOutputFolder(file: string, setting: unknown, runOutputBase?: RunOutputBase): string {
    return runOutputFolders(file, setting, runOutputBase).current;
}

/**
 * The run-output folder of `file` (`current`, where its runs go), and, when
 * the product's base moved it away from the file's own folder, that folder
 * (`former`): the one the runs went to before the product named a base. Past
 * runs are read from both, the current folder first; new runs go to the
 * current one only.
 */
export function runOutputFolders(file: string, setting: unknown, runOutputBase?: RunOutputBase): { current: string; former?: string } {
    const value = typeof setting === 'string' ? setting : DEFAULT_RUN_OUTPUT_DIR;
    if (path.isAbsolute(value)) {
        return { current: value };
    }
    const own = path.resolve(path.dirname(file), value);
    const base = productBase(file, runOutputBase);
    const current = base === undefined ? own : path.resolve(base, value);
    return current === own ? { current } : { current, former: own };
}
