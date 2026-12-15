/**
 * Puts a local version of the packages (`scripts/pack-local.mjs`) into a
 * product's `node_modules`, in every place the product loads a `@dialogram`
 * package from, and leaves the product's `package.json` and lockfile as they
 * are.
 *
 *     node scripts/use-local.mjs <product folder> [<version>]
 *
 * - The version is the newest in `local-packs/` unless one is named.
 * - The places are found the way Node finds a package: from the product's
 *   folder and from each of its workspaces, then from each package found, for
 *   the `@dialogram` packages it depends on. `npm install --no-save` of the
 *   tarballs does not do: in a product with workspaces it adds the local
 *   version at the top and leaves the release inside the workspace, where its
 *   exact pins send npm, and the product goes on loading the release.
 * - Each place gets the files of the tarball in place of its own, unpacked
 *   beside it first. A `node_modules` inside it stays, and a place that is a
 *   link (to a checkout) is left alone.
 * - A `@dialogram` package the local version depends on and the product has
 *   not installed (one new since the release) goes to the top of the
 *   product's `node_modules`. A package it depends on with no tarball stops
 *   the script before it changes anything.
 * - It names each third-party package the local version depends on that the
 *   replaced one did not, at the same range: the product has to install those
 *   itself.
 * - `npm install` in the product puts the release back.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_PACKS } from './pack-local.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The folders of a product's workspaces: `dir/*` and plain folders, as npm lists them. */
export function workspaceFolders(product, manifest) {
    const patterns = Array.isArray(manifest.workspaces) ? manifest.workspaces : (manifest.workspaces?.packages ?? []);
    const folders = [];
    for (const pattern of patterns) {
        if (pattern.endsWith('/*')) {
            const parent = path.join(product, pattern.slice(0, -2));
            if (fs.existsSync(parent)) {
                folders.push(...fs.readdirSync(parent).map(name => path.join(parent, name)).filter(dir => fs.existsSync(path.join(dir, 'package.json'))));
            }
        } else if (!pattern.includes('*')) {
            folders.push(path.join(product, pattern));
        } else {
            throw new Error(`The workspace pattern ${pattern} is not one this script reads (dir/* or a folder).`);
        }
    }
    return folders;
}

/** The folder Node loads `name` from, starting at `from` and going up, but not above `top`. */
export function packageFolder(from, name, top) {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return candidate;
        }
        if (dir === top || path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

const dialogramDependencies = manifest =>
    Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).filter(name => name.startsWith('@dialogram/'));

/**
 * Every folder from which the product will load one of the `packages` (by
 * name, the manifest of each as packed), by Node's rules: from the product
 * and its workspaces, then from each folder found, for the `@dialogram`
 * packages the local version of it depends on. `missing` holds those it
 * depends on that the product has nowhere.
 *
 * @param {string} product
 * @param {Map<string, { dependencies?: object, peerDependencies?: object }>} packages
 */
export function placesOf(product, packages) {
    const starts = [product, ...workspaceFolders(product, readJson(path.join(product, 'package.json')))];
    const places = new Map();
    const missing = new Set();
    const queue = starts.flatMap(from => [...packages.keys()].map(name => ({ from, name, needed: false })));
    while (queue.length > 0) {
        const { from, name, needed } = queue.shift();
        const folder = packageFolder(from, name, product);
        if (folder === undefined) {
            if (needed) {
                missing.add(name);
            }
            continue;
        }
        if (places.has(folder)) {
            continue;
        }
        places.set(folder, name);
        const manifest = packages.get(name);
        if (manifest !== undefined && !fs.lstatSync(folder).isSymbolicLink()) {
            queue.push(...dialogramDependencies(manifest).map(dependency => ({ from: folder, name: dependency, needed: true })));
        }
    }
    return { places, missing };
}

/** The third-party dependencies and peers `next` has that `previous` has not, at the same range. */
export function newRequirements(previous, next) {
    const named = manifest => ({ ...manifest.dependencies, ...manifest.peerDependencies });
    const before = named(previous);
    return Object.entries(named(next))
        .filter(([name, range]) => !name.startsWith('@dialogram/') && before[name] !== range)
        .map(([name, range]) => `${name}@${range}`);
}

/** The parts of `x.y.z-dev.n` as numbers, or none for another version. */
const devParts = version => /^(\d+)\.(\d+)\.(\d+)-dev\.(\d+)$/.exec(version)?.slice(1).map(Number);

/**
 * The newest of `versions`: by number among `x.y.z-dev.n`, and by `packedAt`
 * (the time each was packed) for one named otherwise, or against one.
 */
export function newestOf(versions, packedAt) {
    const newer = (a, b) => {
        const [pa, pb] = [devParts(a), devParts(b)];
        if (pa && pb) {
            const at = pa.findIndex((part, i) => part !== pb[i]);
            return at >= 0 && pa[at] > pb[at];
        }
        return packedAt(a) > packedAt(b);
    };
    return versions.reduce((best, version) => (best === undefined || newer(version, best) ? version : best), undefined);
}

function newestLocalVersion() {
    const versions = fs.existsSync(LOCAL_PACKS) ? fs.readdirSync(LOCAL_PACKS).filter(name => fs.existsSync(path.join(LOCAL_PACKS, name, 'SOURCE'))) : [];
    if (versions.length === 0) {
        throw new Error('No local version is packed: run `npm run pack:local` first.');
    }
    return newestOf(versions, version => fs.statSync(path.join(LOCAL_PACKS, version, 'SOURCE')).mtimeMs);
}

/** Puts the files of `tarball` in `place`: unpacked beside it, then moved in, keeping its `node_modules`. */
function replaceWith(place, tarball) {
    const unpacked = path.join(path.dirname(place), `.${path.basename(place)}.use-local`);
    fs.rmSync(unpacked, { recursive: true, force: true });
    fs.mkdirSync(unpacked, { recursive: true });
    try {
        execFileSync('tar', ['-xzf', tarball, '-C', unpacked, '--strip-components=1']);
        fs.mkdirSync(place, { recursive: true });
        for (const entry of fs.readdirSync(place)) {
            if (entry !== 'node_modules') {
                fs.rmSync(path.join(place, entry), { recursive: true, force: true });
            }
        }
        for (const entry of fs.readdirSync(unpacked)) {
            if (entry !== 'node_modules') {
                fs.renameSync(path.join(unpacked, entry), path.join(place, entry));
            }
        }
    } finally {
        fs.rmSync(unpacked, { recursive: true, force: true });
    }
}

function useLocal(product, version) {
    const folder = path.join(LOCAL_PACKS, version);
    if (!fs.existsSync(folder)) {
        throw new Error(`There is no local version ${version} in ${LOCAL_PACKS}.`);
    }
    if (!fs.existsSync(path.join(product, 'package.json'))) {
        throw new Error(`${product} has no package.json.`);
    }
    const tarballs = new Map();
    for (const file of fs.readdirSync(folder).filter(name => name.endsWith('.tgz'))) {
        const tarball = path.join(folder, file);
        const manifest = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }));
        tarballs.set(manifest.name, { tarball, manifest });
    }
    if (tarballs.size === 0) {
        throw new Error(`${path.relative(ROOT, folder)} holds no tarball: pack it again with \`npm run pack:local\`.`);
    }
    const { places, missing } = placesOf(product, new Map([...tarballs].map(([name, { manifest }]) => [name, manifest])));
    if (places.size === 0) {
        throw new Error(`${product} has no @dialogram package installed: run \`npm install\` there first.`);
    }
    const unpacked = [...missing].filter(name => !tarballs.has(name));
    if (unpacked.length > 0) {
        throw new Error(`${version} depends on ${unpacked.join(', ')}, which it has no tarball of and the product has not installed. Nothing was changed.`);
    }
    for (const name of missing) {
        places.set(path.join(product, 'node_modules', name), name);
    }
    const toInstall = new Set();
    for (const [place, name] of places) {
        const where = path.relative(product, place);
        if (fs.existsSync(place) && fs.lstatSync(place).isSymbolicLink()) {
            console.log(`${where}: a link, left alone`);
            continue;
        }
        const { tarball, manifest } = tarballs.get(name);
        const previous = missing.has(name) ? { version: 'not installed' } : readJson(path.join(place, 'package.json'));
        replaceWith(place, tarball);
        newRequirements(previous, manifest).forEach(requirement => toInstall.add(requirement));
        console.log(`${where}: ${previous.version} → ${manifest.version}`);
    }
    if (toInstall.size > 0) {
        console.log(`The local version asks for what the product may lack: ${[...toInstall].join(', ')}`);
    }
    console.log(`${path.basename(product)} now loads ${version}. \`npm install\` there puts the release back.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [product, version] = process.argv.slice(2);
        if (product === undefined) {
            throw new Error('Usage: node scripts/use-local.mjs <product folder> [<version>]');
        }
        useLocal(path.resolve(product), version ?? newestLocalVersion());
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
