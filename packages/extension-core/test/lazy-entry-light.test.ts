// The light entry stays light: `@dialogram/extension-core/lazy` is what a
// product's first bundle holds of the platform, loaded in every window the
// product activates in. Bundled as a product bundles it, it holds none of the
// platform's weight: no GLSP, no inversify, no layout, no diagram server and
// no chat.
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - a build module, not a typed one
import { dialogramAlias } from '../../../scripts/esbuild-dialogram.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

const HEAVY = [
    /node_modules\/@eclipse-glsp\//,
    /node_modules\/inversify\//,
    /node_modules\/reflect-metadata\//,
    /node_modules\/elkjs\//,
    /node_modules\/@agentclientprotocol\//,
    /node_modules\/@modelcontextprotocol\//,
    /node_modules\/zod\//,
    /packages\/diagram-server\//,
    /packages\/diagram-client\//,
    /packages\/sidecar-toolkit\//,
    /packages\/extension-core\/src\/extension\/chat\//,
    /packages\/extension-core\/src\/extension\/diagram\/glsp-activation/,
    /packages\/extension-core\/src\/extension\/diagram\/diagram-editor-provider/
];

describe('the light entry', () => {
    it('bundles to a few kilobytes, with nothing of the platform\'s weight', async () => {
        const result = await esbuild.build({
            entryPoints: [path.join(REPO_ROOT, 'packages/extension-core/src/lazy.ts')],
            absWorkingDir: REPO_ROOT,
            alias: dialogramAlias(path.join(REPO_ROOT, 'packages')),
            bundle: true,
            write: false,
            metafile: true,
            outfile: 'lazy-entry.cjs',
            format: 'cjs',
            platform: 'node',
            target: 'ES2020',
            external: ['vscode'],
            logLevel: 'silent'
        });
        expect(result.errors).toEqual([]);
        const inputs = Object.keys(result.metafile!.inputs);
        expect(inputs.filter(input => HEAVY.some(pattern => pattern.test(input)))).toEqual([]);
        expect(inputs).toContain('packages/extension-core/src/extension/lazy/lazy-platform.ts');
        expect(result.outputFiles![0].contents.byteLength).toBeLessThan(40_000);
    }, 60_000);
});
