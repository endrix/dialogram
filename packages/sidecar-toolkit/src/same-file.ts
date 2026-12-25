/**
 * Whether a path a run wrote (`sourcePath` in its records, the tool's own
 * spelling) names the file a diagram shows (the editor's `Uri.fsPath`).
 *
 * The two are compared as written, then with every link followed; and without
 * case where the file system has none by default (Windows, and macOS), so that
 * the editor's `c:\proj\flow.py` (VS Code writes the drive letter in lowercase)
 * and the tool's `C:\proj\flow.py` are one file.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/** Whether paths on `platform` are compared without case. */
export function pathsIgnoreCase(platform: NodeJS.Platform = process.platform): boolean {
    return platform === 'win32' || platform === 'darwin';
}

/** `p` as compared on `platform`: resolved, and in lowercase where case does not count. */
export function comparablePath(p: string, platform: NodeJS.Platform = process.platform): string {
    const resolved = (platform === 'win32' ? path.win32 : path.posix).resolve(p);
    return pathsIgnoreCase(platform) ? resolved.toLowerCase() : resolved;
}

/** Whether `sourcePath` and `fsPath` name one file (a link to a file or a folder included). */
export async function sameFile(sourcePath: string | undefined, fsPath: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
    if (!sourcePath) {
        return false;
    }
    if (comparablePath(sourcePath, platform) === comparablePath(fsPath, platform)) {
        return true;
    }
    const real = async (p: string): Promise<string> => {
        try {
            return await fs.realpath(p);
        } catch {
            return p;
        }
    };
    const [a, b] = await Promise.all([real(sourcePath), real(fsPath)]);
    return comparablePath(a, platform) === comparablePath(b, platform);
}
