/**
 * The consumer smoke test: a product built on the packed packages, as one
 * would be built on the published ones, with no Dialogram checkout.
 *
 * 1. Packs every package (`scripts/pack-packages.mjs`).
 * 2. Installs the fixture product (`fixture/`) in a fresh folder, with the
 *    tarballs as its `@dialogram` dependencies. GLSP, inversify and
 *    reflect-metadata come in as the peers of the packages: the fixture names
 *    none of them.
 * 3. Type-checks the fixture against the declarations of the packages, under
 *    bundler resolution and under node10 (`module: commonjs`).
 * 4. Bundles its host (Node, CommonJS) and its webview (browser, IIFE) with
 *    `dialogramBuild` and `singleCopy` of the installed `@dialogram/build`, and
 *    checks each bundle: the packages come from their `lib`, every package of
 *    the realm is there once, and the decorators are legacy ones.
 * 5. Loads the host bundle in Node with a stub for `vscode`, which runs every
 *    module of the platform (and its decorators), assembles a profile, and
 *    loads its server modules into an inversify container.
 * 6. Copies the assets of the platform into the fixture from the installed
 *    packages (`copyDialogramAssets` with no checkout).
 *
 *     node scripts/consumer-smoke/run.mjs [--no-build] [--dir <parent folder>] [--keep]
 *
 * It needs the stock client built (`npm run build`) and the npm registry, for
 * the packages the packages depend on.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packPackages } from '../pack-packages.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

/** The packages that must be in a bundle once, and are: by the name of the package. */
const ONCE = {
    host: ['inversify', 'reflect-metadata', '@eclipse-glsp/server', '@eclipse-glsp/protocol', '@eclipse-glsp/graph', 'elkjs'],
    webview: ['inversify', 'reflect-metadata', '@eclipse-glsp/client', '@eclipse-glsp/sprotty', '@eclipse-glsp/protocol', 'sprotty', 'sprotty-protocol']
};

const argument = name => {
    const at = process.argv.indexOf(name);
    return at >= 0 ? process.argv[at + 1] : undefined;
};

function step(text) {
    console.log(`\n== ${text}`);
}

function run(command, args, cwd) {
    return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function fail(text) {
    throw new Error(text);
}

async function main() {
    step('pack');
    const packed = await packPackages({ build: !process.argv.includes('--no-build') });
    for (const tarball of packed) {
        console.log(`${path.basename(tarball.file)}  ${(tarball.size / 1024 / 1024).toFixed(2)} MB`);
    }

    // A folder of its own, in the one given or the temporary one.
    const dir = fs.mkdtempSync(path.join(path.resolve(argument('--dir') ?? os.tmpdir()), 'dialogram-consumer-'));
    fs.cpSync(path.join(HERE, 'fixture'), dir, { recursive: true });
    try {
        step(`install the fixture in ${dir}`);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        manifest.dependencies = Object.fromEntries(packed.map(tarball => [tarball.name, `file:${tarball.file}`]));
        fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 4)}\n`);
        run('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline', '--ignore-scripts'], dir);
        const require = createRequire(path.join(dir, 'package.json'));
        for (const tarball of packed) {
            const installed = path.dirname(require.resolve(`${tarball.name}/package.json`));
            if (fs.existsSync(path.join(installed, 'src')) && tarball.name !== '@dialogram/build') {
                fail(`${tarball.name} is installed with its sources (${installed}): the tarball should hold lib only.`);
            }
        }

        step('type-check the fixture against the declarations');
        typeCheck(dir, 'tsconfig.json');
        typeCheck(dir, 'tsconfig.node10.json');

        step('bundle the host and the webview');
        const build = await import(pathToFileURL(require.resolve('@dialogram/build')).href);
        const esbuild = require('esbuild');
        const host = await bundle(esbuild, build, dir, {
            entryPoints: [path.join(dir, 'src/extension.ts')],
            outfile: path.join(dir, 'out/main.cjs'),
            format: 'cjs',
            platform: 'node',
            target: 'ES2019',
            external: ['vscode']
        });
        check('host', host, build, dir);
        const webview = await bundle(esbuild, build, dir, {
            entryPoints: [path.join(dir, 'src/webview.ts')],
            outdir: path.join(dir, 'dist/webview'),
            format: 'iife',
            platform: 'browser',
            target: 'ES2017',
            loader: { '.css': 'css', '.ttf': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.eot': 'dataurl', '.svg': 'dataurl' },
            define: { 'process.env.NODE_ENV': '"production"', global: 'window' }
        });
        check('webview', webview, build, dir);
        if (!fs.existsSync(path.join(dir, 'dist/webview/webview.css'))) {
            fail('The webview bundle has no stylesheet: the CSS of @dialogram/diagram-client did not come with it.');
        }

        step('load the host bundle in Node, with a stub for vscode');
        const report = JSON.parse(run(process.execPath, [path.join(dir, 'load.cjs'), path.join(dir, 'out/main.cjs')], dir));
        console.log(JSON.stringify(report));
        const expected = {
            activateProfileRuntime: 'function',
            activateLazyPlatform: 'function',
            graphPayloadToDoc: 'function',
            graphGModelSource: 'function',
            hierarchyRootAt: 'function',
            sourceExtensions: ['.fx'],
            serverModules: 1
        };
        for (const [key, value] of Object.entries(expected)) {
            if (JSON.stringify(report[key]) !== JSON.stringify(value)) {
                fail(`The loaded bundle says ${key} = ${JSON.stringify(report[key])}, not ${JSON.stringify(value)}.`);
            }
        }
        if (!(report.operationModules > 0) || typeof report.apiVersion !== 'string') {
            fail('The loaded bundle has no operation modules, or no API version.');
        }

        step('copy the assets from the installed packages');
        const copied = build.copyDialogramAssets({ to: dir, stockClient: true, elkServerJar: 'resources/elk-server/elk-server.jar' });
        const missing = copied.filter(file => !fs.existsSync(path.join(dir, file)));
        if (missing.length > 0 || copied.length < 10) {
            fail(`The assets were not all copied: ${missing.join(', ') || copied.join(', ')}.`);
        }
        console.log(copied.join('\n'));
        step('the packed packages work in a product');
    } finally {
        if (!process.argv.includes('--keep')) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}

/**
 * `tsc` over the fixture, with the declarations of every package checked
 * (`skipLibCheck: false`): an error in the fixture or in a `@dialogram`
 * declaration fails, one in another package is not ours to fix.
 */
function typeCheck(dir, config) {
    const tsc = createRequire(path.join(dir, 'package.json')).resolve('typescript/bin/tsc');
    let output = '';
    try {
        output = run(process.execPath, [tsc, '-p', config, '--pretty', 'false'], dir);
    } catch (error) {
        output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    }
    const ours = output.split('\n').filter(line => /^(src\/|node_modules\/@dialogram\/)/.test(line) && /error TS/.test(line));
    if (ours.length > 0) {
        fail(`The fixture does not type-check against the packages (${config}):\n  ${ours.join('\n  ')}`);
    }
    const others = output.split('\n').filter(line => /error TS/.test(line)).length;
    console.log(`${config}: ${others > 0 ? `no error in the fixture or the packages (${others} in other packages)` : 'no error'}`);
}

/** One bundle of the fixture, built as a product builds against installed packages. */
async function bundle(esbuild, build, dir, options) {
    const result = await esbuild.build(build.dialogramBuild({
        ...options,
        absWorkingDir: dir,
        bundle: true,
        metafile: true,
        logLevel: 'warning',
        plugins: [build.singleCopy({ resolveDir: dir })]
    }, { packagesDir: null, relativeTo: dir }));
    if (result.errors.length > 0) {
        fail(`The bundle did not build: ${result.errors.map(error => error.text).join('; ')}`);
    }
    return result;
}

/** The checks of one bundle: the packages from `lib`, one copy of each package of the realm, legacy decorators. */
function check(name, result, build, dir) {
    const inputs = Object.keys(result.metafile.inputs);
    const platform = inputs.filter(input => /node_modules[\\/]@dialogram[\\/]/.test(input));
    if (platform.length === 0) {
        fail(`The ${name} bundle has nothing of the @dialogram packages.`);
    }
    const notLib = platform.filter(input => !/node_modules[\\/]@dialogram[\\/][^\\/]+[\\/]lib[\\/]/.test(input));
    if (notLib.length > 0) {
        fail(`The ${name} bundle takes files of the @dialogram packages from outside lib: ${notLib.slice(0, 5).join(', ')}`);
    }
    const realm = new RegExp(`^(${ONCE[name].map(id => id.replace(/[/.]/g, '\\$&')).join('|')})$`);
    const extra = { ...build.extraCopies(result.metafile), ...build.extraCopies(result.metafile, realm) };
    if (Object.keys(extra).length > 0) {
        fail(`The ${name} bundle holds more than one copy of ${JSON.stringify(extra, null, 2)}`);
    }
    const present = new Set(inputs.map(input => build.packageOfInput(input)?.name).filter(Boolean));
    const absent = ONCE[name].filter(id => !present.has(id));
    if (absent.length > 0) {
        fail(`The ${name} bundle lacks ${absent.join(', ')}: the check of one copy proves nothing for them.`);
    }
    const code = fs.readFileSync(path.join(dir, Object.keys(result.metafile.outputs).find(file => file.endsWith('.js') || file.endsWith('.cjs'))), 'utf8');
    const standard = build.standardDecoratorsIn(code);
    if (standard.length > 0 || !code.includes('__decorateClass(')) {
        fail(`The ${name} bundle should have legacy decorators only: ${standard.join(', ') || 'it has none'}.`);
    }
    console.log(`${name}: ${platform.length} files of the packages, all from lib; ${ONCE[name].join(', ')} once each; legacy decorators`);
}

try {
    await main();
} catch (error) {
    console.error(`\n${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
}
