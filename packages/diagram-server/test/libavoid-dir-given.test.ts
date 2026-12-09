/**
 * The server's libavoid from a folder an activation names: a product that
 * bundles the platform ships `dist/libavoid` in its assets folder (the asset
 * contract, scripts/dialogram-assets.mjs), and its bundle may be elsewhere.
 * A file of its own: the module is loaded once per process.
 */
import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { isLibavoidAvailable, libavoidCandidateDirs, useLibavoidFrom } from '../src/routing/libavoid-router';

const vendored = path.resolve(__dirname, '../../../vendor/libavoid');

describe('libavoid from a folder the activation names', () => {
    it('is looked for after the environment\'s folder and before the folder of the bundle, each folder once', () => {
        const before = libavoidCandidateDirs();
        useLibavoidFrom('/product/dist/libavoid');
        useLibavoidFrom('/product/dist/../dist/libavoid');
        const after = libavoidCandidateDirs();
        expect(after.filter(dir => dir === '/product/dist/libavoid')).toHaveLength(1);
        const fromEnv = process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ? 1 : 0;
        expect(after.indexOf('/product/dist/libavoid')).toBe(fromEnv);
        // The bundle's own folders follow, as before.
        expect(after.slice(fromEnv + 1)).toEqual(before.slice(fromEnv));
    });

    it('loads from a named folder that has it', async () => {
        const saved = process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR;
        delete process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR;
        try {
            useLibavoidFrom(vendored);
            expect(libavoidCandidateDirs()).toContain(vendored);
            expect(await isLibavoidAvailable()).toBe(true);
        } finally {
            if (saved !== undefined) {
                process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR = saved;
            }
        }
    });
});
