/**
 * An activation that ends writes its own pending layout saves, not those of
 * another product on the same copy of the platform: theirs still wait on
 * their debounce, as a product that keeps running expects.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LayoutPersistenceService, flushLayoutPersistence } from '../src/services/layout-persistence-service';

const tempDirs: string[] = [];
const services: LayoutPersistenceService[] = [];

afterEach(async () => {
    // Nothing left on a timer once the test is over.
    await Promise.all(services.splice(0).map(service => service.flush()));
    for (const dir of tempDirs.splice(0)) {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

async function file(name: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'layout-flush-'));
    tempDirs.push(dir);
    const source = path.join(dir, name);
    await fs.writeFile(source, '', 'utf-8');
    return source;
}

/** A service whose saves wait an hour: only a flush writes them. */
function serviceOf(owner?: object): LayoutPersistenceService {
    const service = new LayoutPersistenceService(3_600_000, { owner });
    services.push(service);
    return service;
}

const written = async (service: LayoutPersistenceService, source: string): Promise<boolean> =>
    fs.access(service.getLayoutFilePath(source)).then(() => true, () => false);

describe('the layout saves an ending activation writes', () => {
    it('are its own and those of no owner, and every one without an owner named', async () => {
        const first = {};
        const second = {};
        const mine = serviceOf(first);
        const theirs = serviceOf(second);
        const nobodys = serviceOf();
        const a = await file('a.py');
        const b = await file('b.py');
        const c = await file('c.py');
        mine.saveLayout(a, 'main', new Map([['n', { x: 1, y: 2 }]]));
        theirs.saveLayout(b, 'main', new Map([['n', { x: 3, y: 4 }]]));
        nobodys.saveLayout(c, 'main', new Map([['n', { x: 5, y: 6 }]]));

        await flushLayoutPersistence(first);
        expect(await written(mine, a)).toBe(true);
        // A service made without an owner may be the ending activation's own.
        expect(await written(nobodys, c)).toBe(true);
        expect(await written(theirs, b)).toBe(false);
        expect((await mine.loadLayout(a, 'main'))?.get('n')).toEqual({ x: 1, y: 2 });

        await flushLayoutPersistence();
        expect(await written(theirs, b)).toBe(true);
    });
});
