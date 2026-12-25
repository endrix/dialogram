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
 */
export type RunOutputBase = (file: string) => string;

/** The setting's value when it has none. */
export const DEFAULT_RUN_OUTPUT_DIR = 'wf-out';

/** The setting key a product that names none reads. */
export const DEFAULT_RUN_OUTPUT_DIR_SETTING_KEY = 'runOutputDir';

/** The folder `runOutputBase` gives for `file`, or `undefined` when it gives no absolute one. */
function productBase(file: string, runOutputBase: RunOutputBase | undefined): string | undefined {
    if (typeof runOutputBase !== 'function') {
        return undefined;
    }
    try {
        const base = runOutputBase(file);
        return typeof base === 'string' && path.isAbsolute(base) ? base : undefined;
    } catch (error) {
        console.warn('[dialogram] the folder of the run output could not be found:', error);
        return undefined;
    }
}

/**
 * The run-output folder of `file` (an absolute path) for the setting's value
 * `setting`: `wf-out` when it is not a string.
 */
export function runOutputFolder(file: string, setting: unknown, runOutputBase?: RunOutputBase): string {
    const value = typeof setting === 'string' ? setting : DEFAULT_RUN_OUTPUT_DIR;
    if (path.isAbsolute(value)) {
        return value;
    }
    return path.resolve(productBase(file, runOutputBase) ?? path.dirname(file), value);
}
