/**
 * Publishes the `@dialogram` packages to npm, from the tarballs
 * `scripts/pack-packages.mjs` makes (never from the package folders, whose
 * manifests point at the sources).
 *
 *     node scripts/publish-packages.mjs [--dry-run] [--no-build] [--expect-tag <tag>]
 *     node scripts/publish-packages.mjs --trust [--dry-run]
 *
 * - The packages go out in the order they depend on each other (`PUBLISHED`),
 *   so a product installing during a release never finds a dependency missing.
 * - A version already on the registry is skipped: a release that stopped half
 *   way finishes when it is run again.
 * - In GitHub Actions (`.github/workflows/publish.yml`) npm publishes by
 *   trusted publishing, with a token GitHub gives the workflow, and with
 *   provenance. No npm token is stored anywhere.
 * - `--expect-tag` refuses to publish unless the tag is `packages-<version>`.
 * - `--trust` publishes nothing: it names the publish workflow as the trusted
 *   publisher of every package, which npm allows only once a package exists.
 *   Run it once, logged in, after the first release is published by hand.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKS, PUBLISHED, packPackages } from './pack-packages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY = 'endrix/dialogram';
const WORKFLOW = 'publish.yml';

/** The tag that releases a version of the packages. */
export const releaseTag = version => `packages-${version}`;

/** Whether `name@version` is on the registry (a package npm does not know is not). */
function isPublished(name, version) {
    try {
        const out = execFileSync('npm', ['view', `${name}@${version}`, 'version', '--json'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        }).trim();
        return out !== '' && JSON.parse(out) === version;
    } catch (error) {
        if (/E404/.test(String(error.stderr ?? ''))) {
            return false;
        }
        throw error;
    }
}

const npm = (args, dryRun) => {
    console.log(`npm ${args.join(' ')}${dryRun ? ' --dry-run' : ''}`);
    execFileSync('npm', dryRun ? [...args, '--dry-run'] : args, { stdio: 'inherit', cwd: ROOT });
};

const manifestOf = folder => JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', folder, 'package.json'), 'utf8'));

function trust(dryRun) {
    for (const folder of PUBLISHED) {
        const { name } = manifestOf(folder);
        npm(['trust', 'github', name, '--file', WORKFLOW, '--repository', REPOSITORY, '--yes'], dryRun);
    }
}

async function publish({ dryRun, build, expectTag }) {
    const version = manifestOf(PUBLISHED[0]).version;
    if (expectTag !== undefined && expectTag !== releaseTag(version)) {
        throw new Error(`The tag is ${expectTag}, and the packages are at ${version}: tag the release ${releaseTag(version)}.`);
    }
    const packed = await packPackages({ build });
    const inActions = process.env.GITHUB_ACTIONS === 'true';
    for (const tarball of packed) {
        if (isPublished(tarball.name, version)) {
            console.log(`${tarball.name}@${version} is already published: skipped`);
            continue;
        }
        // `./`: npm reads `packs/<file>` as a GitHub repository (`owner/repo`).
        npm(['publish', `./${path.relative(ROOT, tarball.file)}`, '--access', 'public', ...(inActions ? ['--provenance'] : [])], dryRun);
    }
    console.log(`${dryRun ? 'Dry run of' : 'Published'} ${version} from ${path.relative(ROOT, PACKS)}/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');
    const tagAt = args.indexOf('--expect-tag');
    try {
        if (tagAt >= 0 && !args[tagAt + 1]) {
            throw new Error('--expect-tag needs the tag, as in --expect-tag packages-0.10.0.');
        }
        if (args.includes('--trust')) {
            trust(dryRun);
        } else {
            await publish({ dryRun, build: !args.includes('--no-build'), expectTag: tagAt >= 0 ? args[tagAt + 1] : undefined });
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
