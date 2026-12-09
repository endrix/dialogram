/**
 * The types a product finds in the files of its project are its own.
 *
 * Discovery reads the source with the product's decorator variants, and its
 * cache is kept for every product the module serves. Two products scanning
 * one folder (two Python products in one workspace) each get the types they
 * read there, not the list the other read first.
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler.js';

/** A product that reads `@stage` classes as stages, or one that has no such variant. */
function handlerOf(settingsNamespace: string, variants: Array<{ kind: string; decorator: string }>): any {
    const handler = new CreateNodeOperationHandler() as any;
    handler.sidecar = {
        settingsNamespace: () => settingsNamespace,
        createNodeVariants: () => variants
    };
    return handler;
}

describe('project type discovery, by product', () => {
    let root: string;
    let main: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-by-product-'));
        main = path.join(root, 'main.py');
        await fs.writeFile(main, '');
        await fs.writeFile(path.join(root, 'stages.py'), [
            '@stage()',
            'class Filter:',
            '    class Ports:',
            '        pass',
            ''
        ].join('\n'));
    });

    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    it('gives each product the tasks it reads in one folder, whichever asked first', async () => {
        const withStages = handlerOf('first', [{ kind: 'stage', decorator: 'stage' }]);
        const withoutStages = handlerOf('second', []);
        const uri = `file://${main}`;

        // The first reads `Filter` as a stage, so it has no task there.
        expect(await withStages.discoverProjectTypeNames(uri, 'task', '')).toEqual([]);
        // The second has no stages: `Filter`, with its ports, is a task to it.
        expect(await withoutStages.discoverProjectTypeNames(uri, 'task', '')).toEqual(['Filter']);
        // And each keeps its own answer.
        expect(await withStages.discoverProjectTypeNames(uri, 'stage', '')).toEqual(['Filter']);
        expect(await withStages.discoverProjectTypeNames(uri, 'task', '')).toEqual([]);
    });
});
