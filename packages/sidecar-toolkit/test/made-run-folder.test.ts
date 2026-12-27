// Which new folder of a run root is a run's: the one of the id its command
// line gave, where it gave one; else the one new folder, where there is one;
// else none known, and said so (`unsure`), so that nothing is recorded or
// drawn as the run's and a resume is not said refused for it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { madeRunFolder } from '../src/cli-run-driver';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
function root(...names: string[]): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'made-run-folder-'));
    dirs.push(dir);
    for (const name of names) {
        fs.mkdirSync(path.join(dir, name));
    }
    return dir;
}

describe('the folder a run made', () => {
    it('is the folder of its given id, whatever else appeared beside it', async () => {
        const dir = root('old');
        const before = new Set(['old']);
        fs.mkdirSync(path.join(dir, 'mine'));
        fs.mkdirSync(path.join(dir, 'theirs'));
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(path.join(dir, 'theirs'), later, later);
        expect(await madeRunFolder(dir, before, 'mine')).toEqual({ knowable: true, folder: path.join(dir, 'mine') });
    });

    it('is none where its given id has no new folder, and that is known, not unsure', async () => {
        const dir = root('old');
        fs.mkdirSync(path.join(dir, 'theirs'));
        expect(await madeRunFolder(dir, new Set(['old']), 'mine')).toEqual({ knowable: true });
        // A folder of that id that was there before is not one the run made.
        expect(await madeRunFolder(dir, new Set(['old', 'mine']), 'mine')).toEqual({ knowable: true });
    });

    it('without a given id, is the one new folder, and none of two, said unsure', async () => {
        const dir = root('old');
        fs.mkdirSync(path.join(dir, 'a'));
        expect(await madeRunFolder(dir, new Set(['old']))).toEqual({ knowable: true, folder: path.join(dir, 'a') });
        fs.mkdirSync(path.join(dir, 'b'));
        expect(await madeRunFolder(dir, new Set(['old']))).toEqual({ knowable: true, unsure: true });
        expect(await madeRunFolder(dir, new Set(['old', 'a', 'b']))).toEqual({ knowable: true });
    });
});
