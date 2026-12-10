/**
 * Builds the published form of each package that has a `tsconfig.lib.json`:
 *
 * - `lib/**\/*.js`: ESM, one file per source file, compiled by esbuild with the
 *   tsconfig of the package, as a product's build compiles the sources today
 *   (legacy decorators, which inversify needs, and the class fields of its
 *   target). Relative imports get the `.js` of the file they name, and must
 *   be the ones esbuild found.
 * - `lib/**\/*.d.ts`: from `tsc -b` over the `tsconfig.lib.json` files, which
 *   reference each other, so a package is declared against the declarations of
 *   the packages it imports. Relative imports get `.js` here too.
 * - `lib/**\/*.css`: the stylesheets of the sources, as they are.
 *
 * The packages in the checkout still resolve to their sources (`exports` in
 * each package.json), so nothing in the checkout reads `lib`: only
 * `scripts/pack-packages.mjs` does, which runs this first.
 *
 *     node scripts/build-lib.mjs
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { standardDecoratorsIn } from '../packages/build/src/esbuild-dialogram.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = path.join(ROOT, 'packages');
// The esbuild the platform builds its bundles with.
const esbuild = createRequire(path.join(PACKAGES, 'extension/package.json'))('esbuild');
const ts = createRequire(path.join(ROOT, 'package.json'))('typescript');

/** The package folders with a published form: those with a `tsconfig.lib.json`. */
export function libPackages() {
    return fs.readdirSync(PACKAGES).filter(folder => fs.existsSync(path.join(PACKAGES, folder, 'tsconfig.lib.json')));
}

/** The files under `dir` whose names pass `keep`, as paths relative to `dir`. */
function filesUnder(dir, keep) {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && keep(entry.name))
        .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

/**
 * The relative import of a source file, `spec` from `fromDir` in `src`, as it is
 * written in `lib`: the `.js` of the `.ts` it names (or of its `index.ts`). A
 * specifier with an extension stays, when the file is there.
 *
 * @returns {string | undefined} undefined when no source file answers it
 */
function libSpecifier(srcDir, fromDir, spec) {
    const target = path.resolve(srcDir, fromDir, spec);
    if (!target.startsWith(`${srcDir}${path.sep}`)) {
        return undefined; // Outside the package: not in its lib either.
    }
    if (/\.js$/.test(spec) && fs.existsSync(target.replace(/\.js$/, '.ts'))) {
        return spec;
    }
    if (/\.(css|js|mjs|cjs|json)$/.test(spec)) {
        return fs.existsSync(target) ? spec : undefined;
    }
    if (fs.existsSync(`${target}.ts`)) {
        return `${spec}.js`;
    }
    if (fs.existsSync(path.join(target, 'index.ts'))) {
        return `${spec.replace(/\/$/, '')}/index.js`;
    }
    return undefined;
}

/**
 * Every relative import in the text of a `.js` or `.d.ts` file of `lib`, made
 * explicit by `rewrite`. The imports are TypeScript's reading of the file
 * (`preProcessFile`), so a specifier in a comment or a string is left alone.
 *
 * @param {string} text
 * @param {(spec: string) => string | undefined} rewrite
 * @returns {{ text: string, found: Set<string>, unresolved: string[] }}
 */
export function rewriteRelativeImports(text, rewrite) {
    const found = new Set();
    const unresolved = [];
    const { importedFiles } = ts.preProcessFile(text, true, true);
    let out = '';
    let last = 0;
    for (const { fileName, pos } of [...importedFiles].sort((a, b) => a.pos - b.pos)) {
        if (!/^\.\.?\//.test(fileName)) {
            continue;
        }
        // `pos` is the quote that opens the specifier.
        const start = pos + 1;
        if (text.slice(start, start + fileName.length) !== fileName) {
            throw new Error(`'${fileName}' is not at ${start}, where TypeScript places it.`);
        }
        found.add(fileName);
        const written = rewrite(fileName);
        if (written === undefined) {
            unresolved.push(fileName);
            continue;
        }
        out += text.slice(last, start) + written;
        last = start + fileName.length;
    }
    return { text: out + text.slice(last), found, unresolved };
}

/** The `.d.ts` files: tsc, over every `tsconfig.lib.json` at once (they reference each other). */
function buildDeclarations(folders) {
    const tsc = createRequire(path.join(ROOT, 'package.json')).resolve('typescript/bin/tsc');
    const configs = folders.map(folder => path.join(PACKAGES, folder, 'tsconfig.lib.json'));
    const result = spawnSync(process.execPath, [tsc, '-b', ...configs], { cwd: ROOT, stdio: 'inherit' });
    if (result.status !== 0) {
        throw new Error(`tsc -b over the tsconfig.lib.json files failed (exit ${result.status ?? result.signal}).`);
    }
}

/** The `.js` files of one package, and its stylesheets. */
async function buildScripts(folder) {
    const packageDir = path.join(PACKAGES, folder);
    const srcDir = path.join(packageDir, 'src');
    const libDir = path.join(packageDir, 'lib');
    const sources = filesUnder(srcDir, name => name.endsWith('.ts') && !name.endsWith('.d.ts'));
    const result = await esbuild.build({
        entryPoints: sources.map(file => path.join(srcDir, file)),
        outbase: srcDir,
        outdir: libDir,
        bundle: false,
        format: 'esm',
        target: 'es2020',
        tsconfig: path.join(packageDir, 'tsconfig.json'),
        sourcemap: false,
        metafile: true,
        write: false,
        logLevel: 'warning',
        // A `require` stays a `require`: the product bundles it, as it bundles the sources today.
        logOverride: { 'unsupported-require-call': 'silent' }
    });
    const problems = [];
    for (const output of result.outputFiles) {
        const relative = path.relative(libDir, output.path);
        const fromDir = path.dirname(relative);
        // What esbuild found to import, to hold the rewrite to: each relative import is rewritten, and no other.
        const key = path.relative(process.cwd(), output.path).split(path.sep).join('/');
        const imports = result.metafile.outputs[key]?.imports ?? [];
        const expected = new Set(imports.map(entry => entry.path).filter(spec => /^\.\.?\//.test(spec)));
        const { text, found, unresolved } = rewriteRelativeImports(output.text, spec => libSpecifier(srcDir, fromDir, spec));
        for (const spec of unresolved) {
            problems.push(`${folder}/lib/${relative}: '${spec}' names no source file`);
        }
        const missed = [...expected].filter(spec => !found.has(spec));
        const extra = [...found].filter(spec => !expected.has(spec));
        if (missed.length > 0 || extra.length > 0) {
            problems.push(`${folder}/lib/${relative}: the imports rewritten (${[...found].join(', ')}) are not esbuild's (${[...expected].join(', ')})`);
        }
        for (const module of standardDecoratorsIn(text)) {
            problems.push(`${folder}/lib/${relative}: ${module} has standard decorators`);
        }
        fs.mkdirSync(path.dirname(output.path), { recursive: true });
        fs.writeFileSync(output.path, text);
    }
    for (const file of filesUnder(srcDir, name => name.endsWith('.css'))) {
        fs.mkdirSync(path.dirname(path.join(libDir, file)), { recursive: true });
        fs.copyFileSync(path.join(srcDir, file), path.join(libDir, file));
    }
    return problems;
}

/** The relative imports of the `.d.ts` files of one package, made explicit as in its `.js` files. */
function rewriteDeclarations(folder) {
    const srcDir = path.join(PACKAGES, folder, 'src');
    const libDir = path.join(PACKAGES, folder, 'lib');
    const problems = [];
    for (const file of filesUnder(libDir, name => name.endsWith('.d.ts'))) {
        const full = path.join(libDir, file);
        const { text, unresolved } = rewriteRelativeImports(
            fs.readFileSync(full, 'utf8'),
            spec => libSpecifier(srcDir, path.dirname(file), spec)
        );
        for (const spec of unresolved) {
            problems.push(`${folder}/lib/${file}: '${spec}' names no source file`);
        }
        fs.writeFileSync(full, text);
    }
    return problems;
}

/** Builds `lib` in every package that has a `tsconfig.lib.json`, from scratch. */
export async function buildLib() {
    const folders = libPackages();
    for (const folder of folders) {
        // From scratch: a source removed leaves no file behind, and tsc -b, told
        // by its build info that nothing is out of date, would emit nothing.
        fs.rmSync(path.join(PACKAGES, folder, 'lib'), { recursive: true, force: true });
        fs.rmSync(path.join(PACKAGES, folder, 'lib.tsbuildinfo'), { force: true });
    }
    buildDeclarations(folders);
    const problems = [];
    for (const folder of folders) {
        problems.push(...rewriteDeclarations(folder));
        problems.push(...await buildScripts(folder));
    }
    if (problems.length > 0) {
        throw new Error(`The lib build has ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
    }
    return folders;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const started = Date.now();
    try {
        const folders = await buildLib();
        console.log(`lib built for ${folders.join(', ')} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
