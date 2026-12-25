// Whether a path a run wrote names the file a diagram shows: as written,
// through links (by the real path), and without case where the file system
// has none (Windows, whose editor writes the drive letter in lowercase and
// whose tool does not; macOS). Two names of one node (hard links) are two
// files, each with its own history.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { comparablePath, pathsIgnoreCase, sameFile, sameFileSync } from '../src/server/same-file';

const temps: string[] = [];
afterEach(() => {
    for (const dir of temps.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('sameFile', () => {
    it("takes the tool's C: for the editor's c: on Windows", async () => {
        expect(await sameFile('C:\\proj\\src\\flow.py', 'c:\\proj\\src\\flow.py', 'win32')).toBe(true);
        expect(await sameFile('C:\\Proj\\SRC\\flow.py', 'c:\\proj\\src\\Flow.py', 'win32')).toBe(true);
        expect(await sameFile('C:\\proj\\src\\other.py', 'c:\\proj\\src\\flow.py', 'win32')).toBe(false);
        expect(comparablePath('C:\\proj\\src\\..\\flow.py', 'win32')).toBe('c:\\proj\\flow.py');
    });

    it('compares without case on macOS, and with it on Linux', async () => {
        expect(pathsIgnoreCase('darwin')).toBe(true);
        expect(pathsIgnoreCase('linux')).toBe(false);
        expect(await sameFile('/Proj/flow.py', '/proj/flow.py', 'darwin')).toBe(true);
        expect(await sameFile('/Proj/flow.py', '/proj/flow.py', 'linux')).toBe(false);
    });

    it('follows links, and says no for a path not given', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-file-')));
        temps.push(root);
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src', 'flow.py'), '');
        fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link'));
        expect(await sameFile(path.join(root, 'link', 'flow.py'), path.join(root, 'src', 'flow.py'), 'linux')).toBe(true);
        expect(await sameFile(undefined, path.join(root, 'src', 'flow.py'))).toBe(false);
    });
});

describe('sameFile by the real path', () => {
    it('is one file through a link to its folder by either call, and two files are two', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-file-')));
        temps.push(root);
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src', 'flow.py'), '');
        fs.writeFileSync(path.join(root, 'src', 'other.py'), '');
        fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link'));
        expect(sameFileSync(path.join(root, 'link', 'flow.py'), path.join(root, 'src', 'flow.py'))).toBe(true);
        expect(await sameFile(path.join(root, 'link', 'flow.py'), path.join(root, 'src', 'other.py'))).toBe(false);
        expect(sameFileSync(path.join(root, 'link', 'flow.py'), path.join(root, 'src', 'other.py'))).toBe(false);
    });

    it('is two files under two names of one node (a hard link): two workflow files, two histories', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-file-')));
        temps.push(root);
        fs.writeFileSync(path.join(root, 'flow.py'), '');
        fs.linkSync(path.join(root, 'flow.py'), path.join(root, 'again.py'));
        expect(await sameFile(path.join(root, 'flow.py'), path.join(root, 'again.py'))).toBe(false);
        expect(sameFileSync(path.join(root, 'flow.py'), path.join(root, 'again.py'))).toBe(false);
    });

    it('is told by its path once the file is gone', async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-file-')));
        temps.push(root);
        expect(await sameFile(path.join(root, 'gone.py'), path.join(root, 'x', '..', 'gone.py'))).toBe(true);
        expect(await sameFile(path.join(root, 'gone.py'), path.join(root, 'other.py'))).toBe(false);
        expect(sameFileSync(undefined, path.join(root, 'gone.py'))).toBe(false);
    });
});
