import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LayoutPersistenceService } from '../src/services/layout-persistence-service';
import { routeKeyWithNodeRenamed } from '../src/routing/persisted-edge-routes';

/**
 * A renamed node keeps the routes of its edges. They are kept under the
 * names of the edge's two ends, so with only the position moved the edges
 * of a renamed node were drawn straight on the next load.
 */
const tempDirs: string[] = [];

afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

async function workflowFile(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-rename-routes-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'wf.py');
    await fs.writeFile(file, '# workflow stub\n', 'utf-8');
    return file;
}

const route = (y: number) => [{ x: 0, y }, { x: 50, y }, { x: 50, y: y + 40 }, { x: 100, y: y + 40 }];

describe('renaming a node in the layout', () => {
    it('moves its position and the routes of its edges, at either end, and leaves the rest', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(0);
        await svc.saveLayoutImmediate(
            file,
            'wf',
            new Map([['draft', { x: 10, y: 20 }], ['review', { x: 300, y: 20 }]]),
            new Map([
                ['draft|Out|review|In', route(0)],
                ['boundary|Brief|draft|In', route(100)],
                ['review|Notes|draft|Feedback|/namespaces@0/workflows@0/body@4', route(200)],
                ['review|Out|boundary|Final', route(300)],
                ['/namespaces@0/workflows@0/body@7', route(400)]
            ])
        );

        await svc.renameNode(file, 'wf', 'draft', 'write');
        await svc.flush();

        const reopened = new LayoutPersistenceService(0);
        const positions = await reopened.loadLayout(file, 'wf');
        expect(positions?.get('write')).toEqual({ x: 10, y: 20 });
        expect(positions?.has('draft')).toBe(false);
        const routes = await reopened.loadEdgeRoutes(file, 'wf');
        expect([...(routes?.keys() ?? [])].sort()).toEqual([
            '/namespaces@0/workflows@0/body@7',
            'boundary|Brief|write|In',
            'review|Notes|write|Feedback|/namespaces@0/workflows@0/body@4',
            'review|Out|boundary|Final',
            'write|Out|review|In'
        ]);
        expect(routes?.get('write|Out|review|In')?.[0]).toEqual({ x: 0, y: 0 });
        expect(routes?.get('review|Out|boundary|Final')?.[0]).toEqual({ x: 0, y: 300 });
    });

    it('renames the routes of a node that has no saved position', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(0);
        await svc.saveLayoutImmediate(file, 'wf', new Map([['review', { x: 300, y: 20 }]]), new Map([['draft|Out|review|In', route(0)]]));

        await svc.renameNode(file, 'wf', 'draft', 'write');
        await svc.flush();

        const reopened = new LayoutPersistenceService(0);
        expect([...((await reopened.loadEdgeRoutes(file, 'wf'))?.keys() ?? [])]).toEqual(['write|Out|review|In']);
        expect((await reopened.loadLayout(file, 'wf'))?.get('review')).toEqual({ x: 300, y: 20 });
    });

    it('writes a save still waiting on its debounce first, and renames in it too', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(60_000);
        await svc.saveLayoutImmediate(file, 'wf', new Map([['draft', { x: 1, y: 2 }]]), new Map([['draft|Out|review|In', route(0)]]));
        svc.saveLayout(
            file,
            'wf',
            new Map([['draft', { x: 5, y: 6 }], ['review', { x: 300, y: 20 }]]),
            new Map([['draft|Out|review|In', route(0)], ['draft|Out|check|In', route(100)]])
        );

        await svc.renameNode(file, 'wf', 'draft', 'write');

        const reopened = new LayoutPersistenceService(0);
        expect((await reopened.loadLayout(file, 'wf'))?.get('write')).toEqual({ x: 5, y: 6 });
        expect([...((await reopened.loadEdgeRoutes(file, 'wf'))?.keys() ?? [])].sort()).toEqual(['write|Out|check|In', 'write|Out|review|In']);
        await svc.flush();
    });

    it('keeps the save of another network of the same file that was waiting', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(60_000);
        await svc.saveLayoutImmediate(file, 'wf', new Map([['draft', { x: 1, y: 2 }]]), new Map([['draft|Out|review|In', route(0)]]));
        svc.saveLayout(file, 'child', new Map([['inner', { x: 7, y: 8 }]]));

        await svc.renameNode(file, 'wf', 'draft', 'write');
        await svc.flush();

        const reopened = new LayoutPersistenceService(0);
        expect((await reopened.loadLayout(file, 'child'))?.get('inner')).toEqual({ x: 7, y: 8 });
        expect((await reopened.loadLayout(file, 'wf'))?.get('write')).toEqual({ x: 1, y: 2 });
    });

    it('moves its open bundles', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(0);
        await svc.saveLayoutImmediate(file, 'wf', new Map([['draft', { x: 1, y: 2 }], ['review', { x: 300, y: 20 }]]));
        await svc.savePortBuses(file, 'wf', new Map([['draft', new Set(['data'])], ['review', new Set(['ctrl'])]]));

        await svc.renameNode(file, 'wf', 'draft', 'write');

        const buses = await new LayoutPersistenceService(0).loadPortBuses(file, 'wf');
        expect(buses?.get('write')).toEqual(new Set(['data']));
        expect(buses?.has('draft')).toBe(false);
        expect(buses?.get('review')).toEqual(new Set(['ctrl']));
    });

    it('leaves the routes alone when a name is the spelling of a boundary end', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(0);
        await svc.saveLayoutImmediate(
            file,
            'wf',
            new Map([['boundary', { x: 1, y: 2 }]]),
            new Map([['boundary|Brief|draft|In', route(0)], ['boundary|Out|draft|Extra', route(100)]])
        );

        await svc.renameNode(file, 'wf', 'boundary', 'source');

        const reopened = new LayoutPersistenceService(0);
        expect((await reopened.loadLayout(file, 'wf'))?.get('source')).toEqual({ x: 1, y: 2 });
        expect([...((await reopened.loadEdgeRoutes(file, 'wf'))?.keys() ?? [])].sort()).toEqual(['boundary|Brief|draft|In', 'boundary|Out|draft|Extra']);
    });

    it('writes nothing when the node is in neither the positions nor the routes', async () => {
        const file = await workflowFile();
        const svc = new LayoutPersistenceService(0);
        await svc.saveLayoutImmediate(file, 'wf', new Map([['review', { x: 300, y: 20 }]]), new Map([['review|Out|boundary|Final', route(0)]]));
        const layoutPath = svc.getLayoutFilePath(file);
        const before = await fs.readFile(layoutPath, 'utf-8');

        await svc.renameNode(file, 'wf', 'draft', 'write');
        await svc.flush();

        expect(await fs.readFile(layoutPath, 'utf-8')).toBe(before);
    });
});

describe('routeKeyWithNodeRenamed', () => {
    it('renames the from and to ends only, and never an AST path alone', () => {
        expect(routeKeyWithNodeRenamed('a|a|b|a', 'a', 'z')).toBe('z|a|b|a');
        expect(routeKeyWithNodeRenamed('a|Out|a|In', 'a', 'z')).toBe('z|Out|z|In');
        expect(routeKeyWithNodeRenamed('/namespaces@0/a', 'a', 'z')).toBe('/namespaces@0/a');
        expect(routeKeyWithNodeRenamed('ab|Out|b|In', 'a', 'z')).toBe('ab|Out|b|In');
        expect(routeKeyWithNodeRenamed('boundary|In|a|In', 'boundary', 'z')).toBe('boundary|In|a|In');
        expect(routeKeyWithNodeRenamed('a|Out|b|In', 'a', 'boundary')).toBe('a|Out|b|In');
    });
});
