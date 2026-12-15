/**
 * Packs the checkout as a local version of the packages, for the products to
 * build on between two releases. A local version never goes to npm.
 *
 *     node scripts/pack-local.mjs [--no-build] [--version <version>]
 *
 * - The version is the next minor release with `-dev.<n>` after it, `n` one
 *   more than the highest already packed: `0.13.0-dev.1`, then
 *   `0.13.0-dev.2`, while the checkout is at 0.12.0. `--version` names
 *   another, which must be a prerelease (`x.y.z-<label>`), so that no local
 *   version can pass for a release.
 * - The tarballs go to `local-packs/<version>/` (`scripts/pack-packages.mjs`
 *   packs them, with the version stamped on each package and on its
 *   `@dialogram` pins), beside `SOURCE`, which names the commit, the branch,
 *   and the files that differed from it when they were packed. They are
 *   packed in `packs/` and moved out, so `packs/` holds no tarball after.
 * - A product takes a local version with `scripts/use-local.mjs`, which
 *   leaves its `package.json` and its lockfile on the release they name. A
 *   plain `npm install` in the product puts the release back.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKS, packPackages } from './pack-packages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_PACKS = path.join(ROOT, 'local-packs');

/** The next minor release after `version` (`0.12.0` → `0.13.0`). */
export function nextMinor(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) {
        throw new Error(`The checkout is at ${version}, not a release (x.y.z).`);
    }
    return `${match[1]}.${Number(match[2]) + 1}.0`;
}

/**
 * The next local version of `release`: `<release>-dev.<n>`, `n` one more than
 * the highest among `packed` (the names of the folders in `local-packs`).
 */
export function nextLocalVersion(release, packed) {
    const prefix = `${release}-dev.`;
    const taken = packed
        .filter(name => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
        .map(name => Number(name.slice(prefix.length)));
    return `${prefix}${Math.max(0, ...taken) + 1}`;
}

const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** What `SOURCE` says of the checkout: the commit, the branch, the files that differ from the commit. */
function source(version) {
    const changed = git(['status', '--porcelain', '--untracked-files=no']);
    return [
        `version ${version}`,
        `commit ${git(['rev-parse', 'HEAD'])}`,
        `branch ${git(['rev-parse', '--abbrev-ref', 'HEAD'])}`,
        `packed ${new Date().toISOString()}`,
        ...(changed ? ['changed since the commit:', ...changed.split('\n').map(line => `  ${line.trim()}`)] : ['no change since the commit'])
    ].join('\n');
}

async function packLocal({ build, version: asked }) {
    const checkout = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/shared/package.json'), 'utf8')).version;
    const packed = fs.existsSync(LOCAL_PACKS) ? fs.readdirSync(LOCAL_PACKS) : [];
    const version = asked ?? nextLocalVersion(nextMinor(checkout), packed);
    if (!/^\d+\.\d+\.\d+-[0-9A-Za-z.-]+$/.test(version)) {
        throw new Error(`${version} is not a prerelease: a local version is x.y.z-<label> (for example ${nextMinor(checkout)}-dev.1).`);
    }
    const folder = path.join(LOCAL_PACKS, version);
    if (fs.existsSync(folder)) {
        throw new Error(`${path.relative(ROOT, folder)} is there already: a local version is packed once.`);
    }
    const tarballs = await packPackages({ build, version });
    fs.mkdirSync(folder, { recursive: true });
    for (const tarball of tarballs) {
        fs.renameSync(tarball.file, path.join(folder, path.basename(tarball.file)));
    }
    fs.writeFileSync(path.join(folder, 'SOURCE'), `${source(version)}\n`);
    console.log(`Packed ${version} into ${path.relative(ROOT, folder)}/ (${tarballs.length} packages, moved there from ${path.relative(ROOT, PACKS)}/).`);
    console.log(`For a product:\n  npm run use:local -- <product folder> ${version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const at = process.argv.indexOf('--version');
    try {
        if (at >= 0 && (process.argv[at + 1] === undefined || process.argv[at + 1].startsWith('--'))) {
            throw new Error('--version needs a version (for example 0.13.0-dev.1).');
        }
        await packLocal({ build: !process.argv.includes('--no-build'), version: at >= 0 ? process.argv[at + 1] : undefined });
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
