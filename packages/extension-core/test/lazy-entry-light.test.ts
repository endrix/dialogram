// The light entries stay light: `@dialogram/extension-core/lazy` is what a
// product's first bundle holds of the platform, loaded in every window the
// product activates in, and `@dialogram/extension-core/catalog` is what it adds
// for its tree of definitions. Bundled as a product bundles them, they hold
// none of the platform's weight: no GLSP, no inversify, no layout, no diagram
// server and no chat.
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
// @ts-expect-error - a build module, not a typed one
import { dialogramAlias } from '../../build/src/esbuild-dialogram.mjs';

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

/**
 * An entry, or a module's text, bundled as a product bundles it, with the
 * inputs the bundle was made of.
 */
async function bundled(entry: string | { contents: string }) {
    const result = await esbuild.build({
        ...(typeof entry === 'string'
            ? { entryPoints: [path.join(REPO_ROOT, entry)] }
            : { stdin: { contents: entry.contents, resolveDir: REPO_ROOT, sourcefile: 'product-light-bundle.ts', loader: 'ts' as const } }),
        absWorkingDir: REPO_ROOT,
        alias: dialogramAlias(path.join(REPO_ROOT, 'packages')),
        bundle: true,
        write: false,
        metafile: true,
        outfile: 'light-entry.cjs',
        format: 'cjs',
        platform: 'node',
        target: 'ES2020',
        external: ['vscode'],
        logLevel: 'silent'
    });
    return { result, inputs: Object.keys(result.metafile!.inputs) };
}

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

describe('the catalog\'s entry', () => {
    it('bundles to a few kilobytes, with nothing of the platform\'s weight and not the index of the shared package', async () => {
        const { result, inputs } = await bundled('packages/extension-core/src/catalog.ts');
        expect(result.errors).toEqual([]);
        expect(inputs.filter(input => HEAVY.some(pattern => pattern.test(input)))).toEqual([]);
        // The shared package's index brings GLSP's protocol: the catalog takes its contract by its own path.
        expect(inputs).not.toContain('packages/shared/src/index.ts');
        expect(inputs).toContain('packages/shared/src/definition-catalog.ts');
        expect(inputs).toContain('packages/extension-core/src/extension/catalog/catalog-model.ts');
        // About 46 kB unminified: the catalog's own code. A module of GLSP or the diagram server is far more.
        expect(result.outputFiles![0].contents.byteLength).toBeLessThan(60_000);
    }, 60_000);

    it('bundled with the lazy platform by the packages\' names, still holds nothing of the platform\'s weight', async () => {
        const { result, inputs } = await bundled({
            contents: [
                "export { activateLazyPlatform } from '@dialogram/extension-core/lazy';",
                "export { registerDefinitionCatalog, DEFINITION_CATALOG_CONTRACT } from '@dialogram/extension-core/catalog';"
            ].join('\n')
        });
        expect(result.errors).toEqual([]);
        expect(inputs.filter(input => HEAVY.some(pattern => pattern.test(input)))).toEqual([]);
        expect(result.outputFiles![0].contents.byteLength).toBeLessThan(80_000);
    }, 60_000);
});
