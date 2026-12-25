/**
 * Whether two paths name one file, as the run driver and the server both ask
 * it of a path a run wrote (`sourcePath` in its records, the tool's own
 * spelling) and the path the editor has (`Uri.fsPath`).
 *
 * The two are one file where they are written alike (resolved, and without
 * case where the file system has none by default: Windows, whose editor
 * writes the drive letter in lowercase and whose tool does not, and macOS);
 * else where the file system says they are one (the same device and node,
 * a link to the file or to a folder of it included); else, for a file that is
 * gone, where their real paths are.
 */
import * as fs from 'node:fs';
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

/** What tells a file from another: its device and node where it exists, and its real path as compared. */
export interface FileIdentity {
    node?: string;
    path: string;
}

function nodeKey(stats: fs.BigIntStats): string | undefined {
    // A file system that gives no node numbers says 0 for each.
    return stats.ino !== 0n ? `${stats.dev}:${stats.ino}` : undefined;
}

/** The identity of the file at `filePath`. */
export async function fileIdentity(filePath: string, platform: NodeJS.Platform = process.platform): Promise<FileIdentity> {
    let real = filePath;
    let node: string | undefined;
    try {
        real = await fs.promises.realpath(filePath);
    } catch {
        // Gone, or out of reach: its path as written.
    }
    try {
        node = nodeKey(await fs.promises.stat(filePath, { bigint: true }));
    } catch {
        // Gone: told by its path alone.
    }
    return { ...(node ? { node } : {}), path: comparablePath(real, platform) };
}

/** {@link fileIdentity} by the file system's synchronous calls, for a moment that has no later one. */
export function fileIdentitySync(filePath: string, platform: NodeJS.Platform = process.platform): FileIdentity {
    let real = filePath;
    let node: string | undefined;
    try {
        real = fs.realpathSync(filePath);
    } catch {
        // Gone, or out of reach: its path as written.
    }
    try {
        node = nodeKey(fs.statSync(filePath, { bigint: true }));
    } catch {
        // Gone: told by its path alone.
    }
    return { ...(node ? { node } : {}), path: comparablePath(real, platform) };
}

/** Whether two identities are one file: by device and node where both have them, by real path otherwise. */
export function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
    return a.node !== undefined && b.node !== undefined ? a.node === b.node : a.path === b.path;
}

/** Whether `a` and `b` name one file. */
export async function sameFile(a: string | undefined, b: string | undefined, platform: NodeJS.Platform = process.platform): Promise<boolean> {
    if (!a || !b) {
        return false;
    }
    if (comparablePath(a, platform) === comparablePath(b, platform)) {
        return true;
    }
    const [x, y] = await Promise.all([fileIdentity(a, platform), fileIdentity(b, platform)]);
    return sameIdentity(x, y);
}

/** {@link sameFile} by the synchronous calls. */
export function sameFileSync(a: string | undefined, b: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
    if (!a || !b) {
        return false;
    }
    if (comparablePath(a, platform) === comparablePath(b, platform)) {
        return true;
    }
    return sameIdentity(fileIdentitySync(a, platform), fileIdentitySync(b, platform));
}
