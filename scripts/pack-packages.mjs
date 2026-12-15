/**
 * Packs every published package into `packs/<name>-<version>.tgz`, as it would
 * be published:
 *
 * - `lib` is built first (`scripts/build-lib.mjs`). The stock client must be
 *   built already (`npm run build`), and no older than its sources.
 * - Each package is staged in `packs/stage/<folder>`: the files `npm pack` takes
 *   from its folder (its `files`), and the files it ships from elsewhere in the
 *   checkout (the license; libavoid for `@dialogram/build`; the license of the
 *   ELK server beside its jar).
 * - In the staged `package.json`, `main`, `types`, `typesVersions` and
 *   `exports` are the ones under `publishConfig`, which point at `lib`. npm
 *   does not apply these itself (pnpm and Yarn do); the checkout keeps the ones
 *   that point at the sources, which products built against the checkout
 *   resolve. `typesVersions` is for TypeScript's node10 resolution, which reads
 *   no `exports`.
 * - Every package a file of `lib` imports is declared, and every `@dialogram`
 *   dependency is of this release.
 * - With a version given (`scripts/pack-local.mjs` gives one), the staged
 *   packages carry it in place of the checkout's, and so do their `@dialogram`
 *   pins. The checkout's manifests stay as they are.
 *
 *     node scripts/pack-packages.mjs [--no-build]
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertStockClientFresh } from '../packages/build/src/dialogram-assets.mjs';
import { buildLib } from './build-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = path.join(ROOT, 'packages');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript');
export const PACKS = path.join(ROOT, 'packs');

/** The package folders that are published: every one but the extension, which is the VSIX. */
export const PUBLISHED = ['shared', 'diagram-server', 'diagram-client', 'sidecar-toolkit', 'extension-core', 'build'];

/** What a package ships from outside its folder: [from the checkout root, to the package]. */
const FROM_THE_CHECKOUT = {
    build: [
        ['vendor/libavoid/libavoid-web.mjs', 'assets/libavoid/libavoid-web.mjs'],
        ['vendor/libavoid/libavoid-node.mjs', 'assets/libavoid/libavoid-node.mjs'],
        ['vendor/libavoid/libavoid.wasm', 'assets/libavoid/libavoid.wasm'],
        ['vendor/libavoid/LICENSE', 'assets/libavoid/LICENSE']
    ],
    'diagram-server': [['elk-server/LICENSE', 'resources/elk-server/LICENSE']]
};

/** The fields of `publishConfig` that are the manifest of the published package, not npm settings. */
const MANIFEST_FIELDS = ['main', 'types', 'typesVersions', 'exports'];

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * The manifest as published: `publishConfig.main`, `.types`, `.typesVersions`
 * and `.exports` in place of those of the checkout. What else `publishConfig` holds (`access`)
 * stays there, for npm.
 */
export function publishedManifest(manifest) {
    const { publishConfig = {}, ...rest } = manifest;
    const published = {};
    for (const [key, value] of Object.entries(rest)) {
        published[key] = MANIFEST_FIELDS.includes(key) && key in publishConfig ? publishConfig[key] : value;
    }
    for (const key of MANIFEST_FIELDS.filter(key => key in publishConfig && !(key in rest))) {
        published[key] = publishConfig[key];
    }
    const npmSettings = Object.fromEntries(Object.entries(publishConfig).filter(([key]) => !MANIFEST_FIELDS.includes(key)));
    if (Object.keys(npmSettings).length > 0) {
        published.publishConfig = npmSettings;
    }
    return published;
}

/**
 * The manifest of a package packed as `version` in place of its own: its
 * `version`, and each `@dialogram` dependency or peer pinned to its own
 * version, which every one is (`stagedProblems`).
 */
export function manifestAs(manifest, version) {
    const pinned = deps => deps && Object.fromEntries(
        Object.entries(deps).map(([name, range]) => [name, name.startsWith('@dialogram/') && range === manifest.version ? version : range])
    );
    const renamed = { ...manifest, version };
    for (const field of ['dependencies', 'peerDependencies']) {
        if (manifest[field]) {
            renamed[field] = pinned(manifest[field]);
        }
    }
    return renamed;
}

/** The package a bare import names (`@scope/name` or `name`), or none for a relative one, a built-in or `vscode`. */
export function packageOfImport(spec) {
    if (/^\.{0,2}\//.test(spec) || spec.startsWith('node:') || spec === 'vscode') {
        return undefined;
    }
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    return builtinModules.includes(name) ? undefined : name;
}

/** The packages a script or a declaration file imports, by TypeScript's reading of its imports. */
function importsOf(text) {
    const { importedFiles } = ts.preProcessFile(text, true, true);
    return new Set(importedFiles.map(file => packageOfImport(file.fileName)).filter(name => name !== undefined));
}

/** Where a package keeps the code it ships: not the bundles (`dist`) nor the vendored files (`assets`). */
const isShippedCode = file => /\.(m?js|d\.m?ts)$/.test(file) && !/^(dist|assets)[\\/]/.test(file);

/** The problems of a staged package: an import it does not declare, a `@dialogram` dependency of another release. */
function stagedProblems(stage, manifest) {
    const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
    const problems = [];
    const code = fs.readdirSync(stage, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.join(entry.parentPath, entry.name))
        .filter(file => isShippedCode(path.relative(stage, file)));
    const undeclared = new Map();
    for (const file of code) {
        for (const name of importsOf(fs.readFileSync(file, 'utf8'))) {
            if (!declared.has(name) && name !== manifest.name && !undeclared.has(name)) {
                undeclared.set(name, path.relative(stage, file));
            }
        }
    }
    for (const [name, file] of undeclared) {
        problems.push(`${manifest.name} imports ${name} (${file}) and does not declare it`);
    }
    for (const field of ['dependencies', 'peerDependencies']) {
        for (const [name, range] of Object.entries(manifest[field] ?? {})) {
            if (name.startsWith('@dialogram/') && range !== manifest.version) {
                problems.push(`${manifest.name} asks for ${name}@${range}, not this release (${manifest.version})`);
            }
        }
    }
    return problems;
}

/**
 * Stages and packs every published package. Returns each tarball with its
 * sizes, as `npm pack --json` gives them.
 *
 * @param {{ build?: boolean, version?: string }} [options] whether to build
 *   `lib` first (default true); the version to pack as, in place of the
 *   checkout's (default: the checkout's)
 * @returns {Promise<{ name: string, folder: string, file: string, size: number, unpackedSize: number, entryCount: number }[]>}
 */
export async function packPackages({ build = true, version } = {}) {
    const client = path.join(PACKAGES, 'diagram-client/dist/diagram-client.js');
    if (!fs.existsSync(client)) {
        throw new Error('The stock client is not built: run `npm run build` first.');
    }
    assertStockClientFresh(ROOT);
    if (build) {
        await buildLib();
    }
    fs.rmSync(PACKS, { recursive: true, force: true });
    const versions = new Set();
    const problems = [];
    const stages = [];
    for (const folder of PUBLISHED) {
        const source = path.join(PACKAGES, folder);
        const manifest = readJson(path.join(source, 'package.json'));
        versions.add(manifest.version);
        if (manifest.private) {
            problems.push(`${manifest.name} is private`);
        }
        const entry = manifest.publishConfig?.main;
        if (entry && !fs.existsSync(path.join(source, entry))) {
            problems.push(`${manifest.name} has no ${entry}: build lib first (npm run build:lib)`);
        }
        // The files npm takes from the folder, by its `files`, as npm lists them.
        const [listed] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: source, encoding: 'utf8' }));
        const stage = path.join(PACKS, 'stage', folder);
        for (const { path: file } of listed.files) {
            fs.mkdirSync(path.dirname(path.join(stage, file)), { recursive: true });
            fs.copyFileSync(path.join(source, file), path.join(stage, file));
        }
        const extra = [...(fs.existsSync(path.join(source, 'LICENSE')) ? [] : [['LICENSE', 'LICENSE']]), ...(FROM_THE_CHECKOUT[folder] ?? [])];
        for (const [from, to] of extra) {
            fs.mkdirSync(path.dirname(path.join(stage, to)), { recursive: true });
            fs.copyFileSync(path.join(ROOT, from), path.join(stage, to));
        }
        const published = version === undefined ? publishedManifest(manifest) : manifestAs(publishedManifest(manifest), version);
        fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(published, null, 4)}\n`);
        problems.push(...stagedProblems(stage, published));
        stages.push({ folder, stage, name: manifest.name });
    }
    if (versions.size !== 1) {
        problems.push(`the packages are not of one version: ${[...versions].join(', ')}`);
    }
    if (problems.length > 0) {
        throw new Error(`Not packed:\n  ${problems.join('\n  ')}`);
    }
    return stages.map(({ folder, stage, name }) => {
        const [packed] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', PACKS], { cwd: stage, encoding: 'utf8' }));
        return {
            name,
            folder,
            file: path.join(PACKS, packed.filename),
            size: packed.size,
            unpackedSize: packed.unpackedSize,
            entryCount: packed.entryCount
        };
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const packed = await packPackages({ build: !process.argv.includes('--no-build') });
        const mb = bytes => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
        for (const tarball of packed) {
            console.log(`${path.relative(ROOT, tarball.file)}  ${mb(tarball.size)} packed, ${mb(tarball.unpackedSize)} unpacked, ${tarball.entryCount} files`);
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
