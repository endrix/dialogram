/**
 * Whether two paths name one file, as the run driver and the server both ask
 * it of a path a run wrote (`sourcePath` in its records, the tool's own
 * spelling) and the path the editor has (`Uri.fsPath`).
 *
 * The two are one file where they are written alike, or where their real
 * paths are (a link to the file or to a folder of it resolved; a file that is
 * gone, or out of reach, by its path as written): each resolved, and without
 * case where the file system has none by default (Windows, whose editor
 * writes the drive letter in lowercase and whose tool does not, and macOS).
 * That is what the rule is for: a folder opened through a link, and case.
 * The file system's device and node are not asked: two names of one node
 * (hard links) are two files, each with its own runs, as two copies are.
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

/** What tells a file from another: its real path, as compared. */
export interface FileIdentity {
    path: string;
}

/** The identity of the file at `filePath`. */
export async function fileIdentity(filePath: string, platform: NodeJS.Platform = process.platform): Promise<FileIdentity> {
    let real = filePath;
    try {
        real = await fs.promises.realpath(filePath);
    } catch {
        // Gone, or out of reach: its path as written.
    }
    return { path: comparablePath(real, platform) };
}

/** {@link fileIdentity} by the file system's synchronous calls, for a moment that has no later one. */
export function fileIdentitySync(filePath: string, platform: NodeJS.Platform = process.platform): FileIdentity {
    let real = filePath;
    try {
        real = fs.realpathSync(filePath);
    } catch {
        // Gone, or out of reach: its path as written.
    }
    return { path: comparablePath(real, platform) };
}

/** Whether two identities are one file: by their real paths. */
export function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
    return a.path === b.path;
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
