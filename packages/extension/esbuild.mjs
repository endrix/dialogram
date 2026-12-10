//@ts-check
import * as esbuild from 'esbuild';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dialogramBuild, reportBuilds } from '../build/src/esbuild-dialogram.mjs';
import { copyDialogramAssets } from '../build/src/dialogram-assets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');
const minify = process.argv.includes('--minify');

// Build stamp: every bundle logs its build identity on load so a running
// Extension Development Host (and its webviews) can always be checked
// against the working tree. Guards against stale-bundle confusion.
import { execSync } from 'node:child_process';
const gitSha = (() => {
    try {
        return execSync('git rev-parse --short HEAD', { cwd: path.resolve('../..') }).toString().trim();
    } catch {
        return 'unknown';
    }
})();
const buildStamp = `${new Date().toISOString()} ${gitSha}`;
const stampBanner = (name) => ({ js: `console.log("[dialogram build] ${name} ${buildStamp}");` });


const success = watch ? 'Watch build succeeded' : 'Build succeeded';

function getTime() {
    const date = new Date();
    return `[${`${padZeroes(date.getHours())}:${padZeroes(date.getMinutes())}:${padZeroes(date.getSeconds())}`}] `;
}

function padZeroes(i) {
    return i.toString().padStart(2, '0');
}


// @dialogram/* imports (subpaths too, such as @dialogram/extension-core/api) resolve to the
// packages' source .ts files through an alias, and a bundle is written only when it keeps the
// legacy decorators the packages' tsconfigs ask for: see packages/build/src/esbuild-dialogram.mjs.
// The success line comes once the bundle is on disk.
const platform = {
    packagesDir: path.resolve(__dirname, '..'),
    relativeTo: __dirname,
    onWritten: () => console.log(getTime() + success)
};

// Host entry: returns the DialogramApi from activate().
const hostCtx = await esbuild.context(dialogramBuild({
    banner: stampBanner('host main.cjs'),
    entryPoints: ['src/main.ts'],
    outdir: 'out',
    bundle: true,
    target: 'ES2019',
    format: 'cjs',
    outExtension: { '.js': '.cjs' },
    loader: { '.ts': 'ts' },
    external: ['vscode'],
    platform: 'node',
    sourcemap: !minify,
    minify,
}, platform));

// libavoid (WASM), vendored at vendor/libavoid — see its README for why it is
// built from source rather than taken from npm (the published package generates
// its bindings with `new Function`, which the webview CSP forbids).
//
// Neither wrapper is bundled: emscripten reads `import.meta.url` to locate
// itself and esbuild rewrites `import.meta` to `{}` in CJS/IIFE output, so an
// inlined module aborts during init. Both are loaded at runtime from a file.
//
// Copied as the asset contract has them (packages/build/src/dialogram-assets.mjs), as a
// product that bundles the platform copies them: the server's into
// dist/libavoid, next to dist/platform.cjs, and the webview's into
// dist/webview, served to the iframe over asWebviewUri.
const libavoidVendor = path.resolve(__dirname, '../../vendor/libavoid');
if (fs.existsSync(libavoidVendor)) {
    copyDialogramAssets({ to: __dirname, libavoid: true, license: false });
} else {
    console.warn('[esbuild] vendor/libavoid missing; edge routing falls back to the built-in router');
}

// Platform bundle: the whole extension-core runtime (GLSP server + chat
// backend) PLUS the sidecar-toolkit's profile assembly, compiled into ONE realm
// (see src/platform-entry.ts — DI-decorated classes cannot cross bundles).
// Loaded by the host once per process. Profile isolation is provided by
// per-profile ChatProfileRuntime, ChatBackend, and GlspIntegrationHandle instances.
const platformCtx = await esbuild.context(dialogramBuild({
    banner: stampBanner('platform.cjs'),
    entryPoints: ['src/platform-entry.ts'],
    outfile: 'dist/platform.cjs',
    bundle: true,
    target: 'ES2019',
    format: 'cjs',
    loader: { '.ts': 'ts' },
    external: ['vscode'],
    platform: 'node',
    sourcemap: !minify,
    minify,
}, platform));

// GLSP diagram client bundle (runs in consumer webviews, browser IIFE). Built
// into packages/diagram-client/dist, where a product that bundles the platform
// copies it from (packages/build/src/dialogram-assets.mjs), and copied from there into
// dist/webview, which this extension serves to the webviews of its products.
const glspClientCtx = await esbuild.context(dialogramBuild({
    // libavoid must NOT be inlined here. esbuild rewrites `import.meta` to `{}`
    // in an IIFE, and emscripten's browser build derives its script directory
    // from `import.meta.url` — undefined, so the module aborts at init and every
    // later error reads "program has already aborted!". It is loaded at runtime
    // as a real ES module instead; see libavoid-loader.ts.
    banner: stampBanner('webview diagram-client.js'),
    entryPoints: [path.resolve(__dirname, '../diagram-client/src/diagram-client.ts')],
    outdir: path.resolve(__dirname, '../diagram-client/dist'),
    bundle: true,
    target: 'ES2017',
    format: 'iife',
    platform: 'browser',
    sourcemap: false,
    minify,
    loader: {
        '.css': 'css',
        '.ttf': 'dataurl',
        '.woff': 'dataurl',
        '.woff2': 'dataurl',
        '.eot': 'dataurl',
        '.svg': 'dataurl'
    },
    define: {
        'process.env.NODE_ENV': '"production"',
        'global': 'window'
    }
}, {
    ...platform,
    onWritten: () => {
        try {
            copyDialogramAssets({ to: __dirname, stockClient: true, libavoid: false, license: false });
        } catch (error) {
            // dist/webview would keep the client of an earlier build: the build fails.
            process.exitCode = 1;
            console.error(`${getTime()}The stock client was built but not copied into dist/webview: ${error instanceof Error ? error.message : error}`);
            return;
        }
        platform.onWritten();
    }
}));

const contexts = [hostCtx, platformCtx, glspClientCtx];
if (watch) {
    await Promise.all(contexts.map(ctx => ctx.watch()));
} else {
    // Every context finishes (and writes what passes) before any is disposed: disposing one
    // cancels a build still running.
    const results = await Promise.allSettled(contexts.map(ctx => ctx.rebuild()));
    await Promise.all(contexts.map(ctx => ctx.dispose()));
    reportBuilds(results);
}
