// The files a sidecar product draws and the extensions of its sources, from
// its profile input alone: what its light entry keeps `<key>.diagramSources`
// with before the toolkit loads, and what the profile is assembled with.
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { openabilityPredicateOf, sidecarMarkedSources, sourceExtensionsOf } from '../src/sidecar-source-marker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('the marked sources of a profile input', () => {
    it('are the key, the Python marker and the one source extension', () => {
        const marked = sidecarMarkedSources({
            key: 'prod',
            sourceExtension: '.py',
            openability: { python: { packages: ['steps'], decorators: ['task'] } }
        });
        expect(marked.key).toBe('prod');
        expect(marked.sourceExtensions).toEqual(['.py']);
        expect(marked.sourceMarker?.('from steps import task\n\n@task\ndef t(): ...\n', '/w/f.py')).toBe(true);
        expect(marked.sourceMarker?.('import os\n', '/w/f.py')).toBe(false);
    });

    it('take the product\'s own predicate over the Python one, and no marker without either', () => {
        const predicate = (text: string) => text.startsWith('#!prod');
        expect(openabilityPredicateOf({ predicate, python: { packages: ['steps'], decorators: ['task'] } })).toBe(predicate);
        expect(openabilityPredicateOf({ probeOp: 'probe' })).toBeUndefined();
        expect(openabilityPredicateOf(undefined)).toBeUndefined();
    });

    it('take the listed source extensions over the one', () => {
        expect(sourceExtensionsOf({ sourceExtension: '.a', sourceExtensions: [' .b ', '', '.c'] })).toEqual(['.b', '.c']);
        expect(sourceExtensionsOf({ sourceExtension: '.a', sourceExtensions: [] })).toEqual(['.a']);
    });

    it('come from a module a light bundle can import: no other module of the toolkit runs', async () => {
        const result = await esbuild.build({
            entryPoints: [path.resolve(__dirname, '../src/sidecar-source-marker.ts')],
            bundle: true,
            write: false,
            metafile: true,
            format: 'cjs',
            platform: 'node',
            logLevel: 'silent'
        });
        const inputs = Object.keys(result.metafile!.inputs).map(input => path.basename(input));
        expect(inputs.sort()).toEqual(['python-source-marker.ts', 'sidecar-source-marker.ts']);
    }, 60_000);
});
