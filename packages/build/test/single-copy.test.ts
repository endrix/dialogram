/**
 * One copy of the packages that hold DI state (src/single-copy.mjs), and a build
 * with no checkout (`dialogramBuild` with no `packagesDir`), as a product that
 * installs the packages builds. The packed packages are checked end to end by
 * `npm run test:consumer`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as esbuild from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { dialogramBuild } from '../src/esbuild-dialogram.mjs';
import { extraCopies, packageOfInput, singleCopy } from '../src/single-copy.mjs';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** A folder with the files given, by path. */
function tree(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dialogram-single-copy-'));
    dirs.push(dir);
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    }
    return dir;
}

const pkg = (name: string, version: string) => JSON.stringify({ name, version, main: 'index.js' });

/**
 * A product whose own copy of inversify is not the one a package it uses
 * brings, as npm nests a second copy when the versions differ.
 */
function productWithTwoCopies(): string {
    return tree({
        'node_modules/inversify/package.json': pkg('inversify', '6.2.2'),
        'node_modules/inversify/index.js': 'export const copy = "top";',
        'node_modules/lib-a/package.json': pkg('lib-a', '1.0.0'),
        'node_modules/lib-a/index.js': 'export { copy } from "inversify";',
        'node_modules/lib-a/node_modules/inversify/package.json': pkg('inversify', '6.0.1'),
        'node_modules/lib-a/node_modules/inversify/index.js': 'export const copy = "nested";',
        'src/entry.js': 'import { copy as mine } from "inversify"; import { copy as theirs } from "lib-a"; console.log(mine, theirs);'
    });
}

async function bundle(dir: string, plugins: esbuild.Plugin[]) {
    return esbuild.build({
        entryPoints: [path.join(dir, 'src/entry.js')],
        absWorkingDir: dir,
        bundle: true,
        write: false,
        metafile: true,
        format: 'esm',
        logLevel: 'silent',
        plugins
    });
}

describe('packageOfInput', () => {
    it('names the package and the folder of its copy, by the last node_modules', () => {
        expect(packageOfInput('node_modules/inversify/lib/index.js')).toEqual({ name: 'inversify', folder: 'node_modules/inversify' });
        expect(packageOfInput('node_modules/@eclipse-glsp/server/lib/index.js'))
            .toEqual({ name: '@eclipse-glsp/server', folder: 'node_modules/@eclipse-glsp/server' });
        expect(packageOfInput('node_modules/a/node_modules/inversify/x.js'))
            .toEqual({ name: 'inversify', folder: 'node_modules/a/node_modules/inversify' });
        expect(packageOfInput('src/entry.ts')).toBeUndefined();
    });
});

describe('singleCopy', () => {
    it('without it, a bundle holds both copies, and extraCopies names them', async () => {
        const result = await bundle(productWithTwoCopies(), []);
        expect(result.outputFiles[0].text).toContain('"nested"');
        expect(extraCopies(result.metafile)).toEqual({
            inversify: ['node_modules/inversify', path.normalize('node_modules/lib-a/node_modules/inversify')]
        });
    });

    it('resolves every import of the package from the folder given: one copy', async () => {
        const dir = productWithTwoCopies();
        const result = await bundle(dir, [singleCopy({ resolveDir: dir })]);
        expect(result.outputFiles[0].text).not.toContain('"nested"');
        expect(extraCopies(result.metafile)).toEqual({});
    });

    it('leaves the other packages alone', async () => {
        const dir = productWithTwoCopies();
        const result = await bundle(dir, [singleCopy({ resolveDir: dir, filter: /^none$/ })]);
        expect(result.outputFiles[0].text).toContain('"nested"');
    });
});

describe('dialogramBuild with no checkout', () => {
    it('refuses a build that names no packages folder, rather than taking what node_modules links to', () => {
        expect(() => dialogramBuild({ bundle: true }, {} as never)).toThrow(/packagesDir/);
    });

    it('maps no @dialogram package and refuses none: they resolve from node_modules', async () => {
        const dir = tree({
            'node_modules/@dialogram/shared/package.json': JSON.stringify({ name: '@dialogram/shared', version: '0.10.0', exports: { '.': './lib/index.js' } }),
            'node_modules/@dialogram/shared/lib/index.js': 'export const from = "installed";',
            'src/entry.js': 'import { from } from "@dialogram/shared"; console.log(from);'
        });
        const options = dialogramBuild({
            entryPoints: [path.join(dir, 'src/entry.js')],
            absWorkingDir: dir,
            bundle: true,
            outdir: path.join(dir, 'out'),
            format: 'esm',
            logLevel: 'silent'
        }, { packagesDir: null, inMemory: true });
        expect(options.alias).toEqual({});
        expect(options.plugins.map(plugin => plugin.name)).not.toContain('dialogram-packages-only');
        const result = await esbuild.build(options);
        expect(result.outputFiles!.find(file => file.path.endsWith('.js'))!.text).toContain('"installed"');
    });
});
