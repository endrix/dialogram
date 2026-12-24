/**
 * The folder a relative picture path is read from, as the toolkit's profile
 * gives it by default (`picture-base.ts`): the run root of the file for a
 * path the graph names, the folder a run ran in, as its record says it, for
 * a token it left.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openWorkspaceFolders, resetWorkspace } from './vscode-mock';
import { recordedRunFolder, runPictureBase } from '../src/picture-base';

const temps: string[] = [];
afterEach(() => {
    resetWorkspace();
    for (const dir of temps.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** A project: a workspace folder with the diagram's file under `src/` and a run's folder. */
function project(record?: unknown): { root: string; file: string; runFolder: string } {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'picture-base-')));
    temps.push(root);
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'flow.src'), '');
    const runFolder = path.join(root, 'runs', 'r1');
    fs.mkdirSync(runFolder, { recursive: true });
    if (record !== undefined) {
        fs.writeFileSync(path.join(runFolder, 'run.wf-run.json'), typeof record === 'string' ? record : JSON.stringify(record));
    }
    openWorkspaceFolders(root);
    return { root, file: path.join(root, 'src', 'flow.src'), runFolder };
}

describe('the folder of a relative picture path, by default', () => {
    it('is the run root for a path the graph names: a file under src/ reads a path from the project\'s root', async () => {
        const { root, file } = project();
        expect(await runPictureBase({ file })).toBe(root);
    });

    it('is the folder the run ran in for a token, as its record says it', async () => {
        const { root, file, runFolder } = project({ cwd: '/elsewhere/the/run/ran' });
        expect(await recordedRunFolder(runFolder)).toBe('/elsewhere/the/run/ran');
        expect(await runPictureBase({ file, runFolder })).toBe('/elsewhere/the/run/ran');
        expect(root).not.toBe('/elsewhere/the/run/ran');
    });

    it('is the run root for a token of a run whose record says no folder, a relative one, or is not there', async () => {
        for (const record of [undefined, {}, { cwd: 'relative' }, { cwd: 7 }, 'not json']) {
            resetWorkspace();
            const { root, file, runFolder } = project(record);
            expect(await runPictureBase({ file, runFolder }), JSON.stringify(record)).toBe(root);
        }
    });
});
