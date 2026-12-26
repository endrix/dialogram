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
import { execFileSync } from 'node:child_process';
import { closeSync, constants as fsConstants, openSync } from 'node:fs';
import { openWorkspaceFolders, resetWorkspace } from './vscode-mock';
import { RUN_RECORD_BYTES_AT_MOST, recordedRunFolder, runPictureBase } from '../src/picture-base';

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

/** A FIFO at `file`, made by `mkfifo`; false where the platform has none. */
function madeFifo(file: string): boolean {
    try {
        execFileSync('mkfifo', [file], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/**
 * `work`'s answer, or a failure after `ms`. Either way every reader left
 * blocked on the FIFO at `fifo` is let go (a writer opened and closed at
 * once, again while `work` has not settled, for at most two seconds), so
 * that a regression fails the test and holds no thread of the pool.
 */
async function boundedOnFifo<T>(fifo: string, work: Promise<T>, ms = 2000): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const settling = work.then(() => { settled = true; }, () => { settled = true; });
    try {
        return await Promise.race([work, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting on the FIFO after ${ms} ms`)), ms); })]);
    } finally {
        clearTimeout(timer);
        for (const until = Date.now() + 2000; !settled && Date.now() < until; await new Promise(resolve => setTimeout(resolve, 25))) {
            try {
                closeSync(openSync(fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK));
            } catch {
                // ENXIO: no reader is waiting on it now.
            }
        }
        await Promise.race([settling, new Promise(resolve => setTimeout(resolve, 100))]);
    }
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

describe('the run record, read with bounds', () => {
    it('says no folder for a record over the bound, read no further than its size', async () => {
        const { root, file, runFolder } = project();
        const record = JSON.stringify({ cwd: '/elsewhere' });
        fs.writeFileSync(path.join(runFolder, 'run.wf-run.json'), record + ' '.repeat(RUN_RECORD_BYTES_AT_MOST + 1 - record.length));
        expect(await recordedRunFolder(runFolder)).toBeUndefined();
        expect(await runPictureBase({ file, runFolder })).toBe(root);
        // At the bound exactly, it is read.
        fs.writeFileSync(path.join(runFolder, 'run.wf-run.json'), record + ' '.repeat(RUN_RECORD_BYTES_AT_MOST - record.length));
        expect(await recordedRunFolder(runFolder)).toBe('/elsewhere');
    });

    it('says no folder for a FIFO of that name, at once', async () => {
        const { root, file, runFolder } = project();
        const fifo = path.join(runFolder, 'run.wf-run.json');
        if (!madeFifo(fifo)) {
            return; // no mkfifo here (Windows): nothing to check
        }
        expect(await boundedOnFifo(fifo, recordedRunFolder(runFolder))).toBeUndefined();
        expect(await boundedOnFifo(fifo, runPictureBase({ file, runFolder }))).toBe(root);
    });

    it('says no folder for a folder of that name', async () => {
        const { root, file, runFolder } = project();
        fs.mkdirSync(path.join(runFolder, 'run.wf-run.json'));
        expect(await recordedRunFolder(runFolder)).toBeUndefined();
        expect(await runPictureBase({ file, runFolder })).toBe(root);
    });

    it('is not read again while its time and size stay the same', async () => {
        const { runFolder } = project({ cwd: '/first/folder' });
        const record = path.join(runFolder, 'run.wf-run.json');
        // A time of whole seconds, which a file can be given back exactly.
        const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
        fs.utimesSync(record, mtime, mtime);
        expect(await recordedRunFolder(runFolder)).toBe('/first/folder');
        // Other bytes of the same size, at the same time: the kept answer.
        fs.writeFileSync(record, JSON.stringify({ cwd: '/other/folder' }));
        fs.utimesSync(record, mtime, mtime);
        expect(await recordedRunFolder(runFolder)).toBe('/first/folder');
        // Written again by a run: read again.
        fs.utimesSync(record, mtime, new Date(mtime.getTime() + 2000));
        expect(await recordedRunFolder(runFolder)).toBe('/other/folder');
    });
});
