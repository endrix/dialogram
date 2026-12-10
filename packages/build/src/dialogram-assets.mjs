/**
 * The files a product built on Dialogram ships beside its own: what its
 * webviews and its host load at run time from the folder of the product.
 *
 * Today the Dialogram extension holds these for every product on it, and its
 * own build copies them with this helper. A product that bundles the platform
 * (library mode) copies them into its own folder, from its build. Built
 * against a Dialogram checkout, it takes them from there (`scripts/`
 * re-exports this package):
 *
 *     const { copyDialogramAssets } =
 *         await import(pathToFileURL(path.join(dialogramRoot, 'scripts/dialogram-assets.mjs')).href);
 *     copyDialogramAssets({ to: __dirname, dialogramRoot, stockClient: true, elkServerJar: 'resources/elk-server/elk-server-0.3.0-all.jar' });
 *
 * A product that installs the packages calls it with no `dialogramRoot`, from
 * `@dialogram/build`, and the files come from the installed packages:
 * the stock client from `@dialogram/diagram-client` (`dist`), the jar and its
 * license from `@dialogram/diagram-server` (`resources/elk-server`), libavoid
 * and the license of the platform from `@dialogram/build` (`assets`), each
 * resolved from the folder of the product.
 *
 * The contract, relative to the folder the product hands the platform as its
 * assets (its own folder, `context.extensionUri`, unless it names another):
 *
 * | File | What loads it |
 * |---|---|
 * | `dist/webview/diagram-client.js`, `.css` | the webview of a product with no client of its own (no `clientAssets`) |
 * | `dist/webview/libavoid.mjs`, `libavoid.wasm` | the edge router in every diagram webview, stock client or own |
 * | `dist/libavoid/libavoid-node.mjs`, `libavoid.wasm` | the edge router of the diagram server, in the host |
 * | the ELK server jar, where the profile names it (`elkServer.jar`) | large layouts, when the product ships the server |
 *
 * Each file comes with its license: `dist/webview/libavoid-LICENSE` and
 * `dist/libavoid/LICENSE` (LGPL-2.1, libavoid is kept as a file of its own, so
 * it can be replaced), `dist/dialogram-LICENSE` (the platform, EPL-2.0 or
 * GPL-2.0 with the Classpath exception) and, beside the jar,
 * `elk-server-LICENSE` (EPL-2.0).
 *
 * In a checkout, the stock client is built by Dialogram's `npm run build` into
 * `packages/diagram-client/dist`; the other files are in the checkout as it
 * is. The CSS copied is the built stylesheet, not the source
 * `diagram-client.css`, which imports files beside it and lacks the styles of
 * GLSP and the codicons.
 *
 * Two checks keep a product from shipping files that do not match. In a
 * checkout, the stock client is refused when it is older than a source it is
 * built from ({@link assertStockClientFresh}): a product's host bundle is
 * compiled from the sources as they are, and the client is copied as it was
 * last built. And a jar name with a version (`elk-server-<version>-all.jar`,
 * or any `elk-server-<version>….jar`) must be the name of the jar there: the
 * profile names the jar by the same path, so a checkout (or a release) that
 * moved to another server would otherwise be shipped under the old name. A
 * name with no version (`elk-server.jar`) takes whichever jar is there.
 */
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder of this package: `packages/build` in a checkout. */
const BUILD_PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The Dialogram checkout this file is in, or undefined when it is installed
 * from the `@dialogram/build` package.
 *
 * @type {string | undefined}
 */
export const DIALOGRAM_ROOT = (() => {
    const root = path.resolve(BUILD_PACKAGE, '../..');
    return fs.existsSync(path.join(root, 'packages/diagram-client/package.json')) ? root : undefined;
})();

/**
 * Where the assets are: in a Dialogram checkout, or, with no checkout, in the
 * `@dialogram` packages installed for the folder `from` (resolved as `from`
 * would resolve them, when first asked for).
 *
 * @param {string | undefined} dialogramRoot
 * @param {string} from
 */
function assetPlaces(dialogramRoot, from) {
    if (dialogramRoot !== undefined) {
        return {
            where: `the Dialogram checkout at ${dialogramRoot}`,
            checkout: dialogramRoot,
            client: () => path.join(dialogramRoot, 'packages/diagram-client/dist'),
            libavoid: () => path.join(dialogramRoot, 'vendor/libavoid'),
            license: () => path.join(dialogramRoot, 'LICENSE'),
            elkServer: () => path.join(dialogramRoot, 'packages/diagram-server/resources/elk-server'),
            elkServerLicense: () => path.join(dialogramRoot, 'elk-server/LICENSE')
        };
    }
    // From the product, or, for a package it does not depend on itself (pnpm
    // keeps those out of its reach), through extension-core, which depends on
    // the others.
    const fromProduct = createRequire(path.join(path.resolve(from), 'package.json'));
    const folderOf = (require, name) => path.dirname(require.resolve(`${name}/package.json`));
    const installed = name => {
        try {
            return folderOf(fromProduct, name);
        } catch {
            try {
                const core = folderOf(fromProduct, '@dialogram/extension-core');
                return folderOf(createRequire(path.join(core, 'package.json')), name);
            } catch {
                throw new Error(`${name} is not installed for ${from}, and no Dialogram checkout was named (\`dialogramRoot\`).`);
            }
        }
    };
    return {
        where: `the @dialogram packages installed for ${from}`,
        checkout: undefined,
        client: () => path.join(installed('@dialogram/diagram-client'), 'dist'),
        libavoid: () => path.join(BUILD_PACKAGE, 'assets/libavoid'),
        license: () => path.join(BUILD_PACKAGE, 'LICENSE'),
        elkServer: () => path.join(installed('@dialogram/diagram-server'), 'resources/elk-server'),
        elkServerLicense: () => path.join(installed('@dialogram/diagram-server'), 'resources/elk-server/LICENSE')
    };
}

/**
 * Where each asset comes from, and where it goes in the folder of a product.
 * `to` paths are relative to that folder. From a Dialogram checkout, or, with
 * none, from the packages installed for the folder `from`.
 *
 * @param {string} [dialogramRoot] the checkout; this file's, by default
 * @param {string} [from] where the packages are resolved from, with no checkout
 */
export function dialogramAssetSources(dialogramRoot = DIALOGRAM_ROOT, from = process.cwd()) {
    const places = assetPlaces(dialogramRoot, from);
    // Each group is looked up when read: with no checkout, a product with a
    // client of its own needs no `@dialogram/diagram-client` in reach.
    return {
        get stockClient() {
            const client = places.client();
            return [
                { from: path.join(client, 'diagram-client.js'), to: 'dist/webview/diagram-client.js' },
                { from: path.join(client, 'diagram-client.css'), to: 'dist/webview/diagram-client.css' }
            ];
        },
        get libavoidWeb() {
            const libavoid = places.libavoid();
            return [
                { from: path.join(libavoid, 'libavoid-web.mjs'), to: 'dist/webview/libavoid.mjs' },
                { from: path.join(libavoid, 'libavoid.wasm'), to: 'dist/webview/libavoid.wasm' },
                { from: path.join(libavoid, 'LICENSE'), to: 'dist/webview/libavoid-LICENSE' }
            ];
        },
        get libavoidNode() {
            const libavoid = places.libavoid();
            return [
                { from: path.join(libavoid, 'libavoid-node.mjs'), to: 'dist/libavoid/libavoid-node.mjs' },
                { from: path.join(libavoid, 'libavoid.wasm'), to: 'dist/libavoid/libavoid.wasm' },
                { from: path.join(libavoid, 'LICENSE'), to: 'dist/libavoid/LICENSE' }
            ];
        },
        get license() {
            return [{ from: places.license(), to: 'dist/dialogram-LICENSE' }];
        }
    };
}

/**
 * The ELK server jar: the one `elk-server-*-all.jar` in
 * `packages/diagram-server/resources/elk-server` of a Dialogram checkout, or of
 * the installed `@dialogram/diagram-server` with no checkout, and its license.
 * Throws when there is none, or several.
 *
 * @param {string} [dialogramRoot] the checkout; this file's, by default
 * @param {string} [from] where the packages are resolved from, with no checkout
 */
export function elkServerJarOf(dialogramRoot = DIALOGRAM_ROOT, from = process.cwd()) {
    const places = assetPlaces(dialogramRoot, from);
    const dir = places.elkServer();
    const jars = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^elk-server-.*-all\.jar$/.test(name)) : [];
    const found = jars.length ? jars.join(', ') : 'none';
    if (jars.length !== 1 && places.checkout === undefined) {
        throw new Error(`The installed @dialogram/diagram-server should have one ELK server jar in ${dir}, and has ${found}.`);
    }
    if (jars.length !== 1) {
        throw new Error(
            `The Dialogram checkout at ${places.checkout} should have one ELK server jar in `
                + `packages/diagram-server/resources/elk-server, and has ${found}. `
                + (jars.length
                    ? 'Remove all but the one its package.json names.'
                    : 'Update the checkout, or build the jar there (elk-server/README.md, "Building") and copy it in.')
        );
    }
    return { jar: path.join(dir, jars[0]), name: jars[0], license: places.elkServerLicense() };
}

/** Whether a file is an editor's rather than a source: a dotfile (a swap file), `#name#` or `name~`. */
function isEditorFile(name) {
    return name.startsWith('.') || name.startsWith('#') || name.endsWith('~');
}

/**
 * A file under the folders given written after `time`, or none: the walk stops
 * at the first. Editor files are not sources, and are passed over.
 *
 * @param {string[]} folders
 * @param {number} time
 * @returns {string | undefined}
 */
function fileWrittenAfter(folders, time) {
    const pending = [...folders];
    while (pending.length > 0) {
        const folder = pending.pop();
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            if (isEditorFile(entry.name)) {
                continue;
            }
            const file = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                pending.push(file);
            } else if (entry.isFile() && fs.statSync(file).mtimeMs > time) {
                return file;
            }
        }
    }
    return undefined;
}

/** The `@dialogram` packages a package lists, in any of its dependency fields. */
function dialogramDependenciesOf(manifest) {
    const fields = [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies];
    return fields.flatMap(field => Object.keys(field ?? {})).filter(name => name.startsWith('@dialogram/'));
}

/**
 * Throws when the stock client built in a Dialogram checkout is older than a
 * source it is built from: a file under `src` of `@dialogram/diagram-client`,
 * or of an `@dialogram` package it depends on, directly or through another.
 * A product compiles its host bundle from the sources as they are and copies
 * the client as it was last built, so a checkout updated and not built again
 * would give it a client that does not match its host. A client not built at
 * all is left to `copyDialogramAssets`, which says what to do.
 *
 * Only the sources are compared, by the time each was last written: a library
 * upgraded in `node_modules`, or a build script changed, with no source
 * changed, is not seen. With no checkout (this package installed, and none
 * named), there is nothing to compare: a released client is built with its
 * release.
 *
 * @param {string} [dialogramRoot] the Dialogram checkout; this file's, by default
 */
export function assertStockClientFresh(dialogramRoot = DIALOGRAM_ROOT) {
    if (dialogramRoot === undefined) {
        return;
    }
    const packagesDir = path.join(dialogramRoot, 'packages');
    const client = path.join(packagesDir, 'diagram-client');
    const built = path.join(client, 'dist/diagram-client.js');
    if (!fs.existsSync(built)) {
        return;
    }
    // Each package of the checkout by its name, which its folder need not be.
    const folderOf = new Map();
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
        const manifest = path.join(packagesDir, entry.name, 'package.json');
        if (entry.isDirectory() && fs.existsSync(manifest)) {
            folderOf.set(JSON.parse(fs.readFileSync(manifest, 'utf8')).name, path.join(packagesDir, entry.name));
        }
    }
    const folders = [];
    const pending = [client];
    while (pending.length > 0) {
        const folder = pending.pop();
        if (folders.includes(folder)) {
            continue;
        }
        folders.push(folder);
        const manifest = path.join(folder, 'package.json');
        if (!fs.existsSync(manifest)) {
            continue;
        }
        for (const name of dialogramDependenciesOf(JSON.parse(fs.readFileSync(manifest, 'utf8')))) {
            const dependency = folderOf.get(name);
            if (!dependency) {
                throw new Error(
                    `${path.relative(dialogramRoot, manifest)} lists ${name}, and the Dialogram checkout at `
                        + `${dialogramRoot} has no package of that name: the stock client cannot be checked against its sources.`
                );
            }
            pending.push(dependency);
        }
    }
    const sources = folders.map(folder => path.join(folder, 'src')).filter(folder => fs.existsSync(folder));
    const newer = fileWrittenAfter(sources, fs.statSync(built).mtimeMs);
    if (newer) {
        throw new Error(
            `The stock client of the Dialogram checkout (${built}) is older than ${newer}: `
                + 'build the checkout first (`npm run build` there).'
        );
    }
}

/**
 * Copy the assets a product ships into its folder `to`. Only a file whose
 * bytes changed is written, so a watch build does not touch the rest.
 *
 * @param {object} options
 * @param {string} options.to the folder of the product (its `extensionUri`)
 * @param {string} [options.dialogramRoot] the Dialogram checkout; this file's, by default. With none
 *   (this package installed), the packages installed for `to`
 * @param {boolean} [options.stockClient] the stock webview client: for a product with no client of its own.
 *   Refused when it is older than its sources ({@link assertStockClientFresh}).
 * @param {boolean} [options.libavoid] the edge router, for the webview and the host; true by default
 * @param {string | false} [options.elkServerJar] where the ELK server jar goes, relative to `to`, as the
 *   profile names it (`elkServer.jar`); none by default. Its license goes beside it. A name with a
 *   version (`elk-server-<version>….jar`) must be the checkout's jar's; a name with none takes it.
 * @param {boolean} [options.license] the platform's license; true by default
 * @returns {string[]} the files of the product the call wrote or found as they were, relative to `to`
 */
export function copyDialogramAssets({
    to,
    dialogramRoot = DIALOGRAM_ROOT,
    stockClient = false,
    libavoid = true,
    elkServerJar = false,
    license = true
}) {
    if (!to) {
        throw new Error('copyDialogramAssets: `to`, the folder of the product, is required.');
    }
    const places = assetPlaces(dialogramRoot, to);
    const sources = dialogramAssetSources(dialogramRoot, to);
    const copies = [
        ...(stockClient ? sources.stockClient : []),
        ...(libavoid ? [...sources.libavoidWeb, ...sources.libavoidNode] : []),
        ...(license ? sources.license : [])
    ];
    if (elkServerJar) {
        const { jar, name, license: jarLicense } = elkServerJarOf(dialogramRoot, to);
        const target = path.basename(elkServerJar);
        if (/^elk-server-\d.*\.jar$/.test(target) && target !== name) {
            throw new Error(
                `The ELK server jar is to be copied to ${elkServerJar}, the name of another version than the `
                    + `jar of ${places.where} (${name}). Name that one, in the build and `
                    + 'in the profile (`elkServer.jar`), or a name with no version, such as `elk-server.jar`.'
            );
        }
        copies.push({ from: jar, to: elkServerJar });
        copies.push({ from: jarLicense, to: path.join(path.dirname(elkServerJar), 'elk-server-LICENSE') });
    }
    const missing = copies.filter(copy => !fs.existsSync(copy.from)).map(copy => copy.from);
    if (missing.length > 0) {
        if (places.checkout === undefined) {
            throw new Error(`Dialogram assets missing in ${places.where}: ${missing.join(', ')}.`);
        }
        const unbuilt = missing.some(file => file.startsWith(places.client()));
        throw new Error(
            `Dialogram assets missing in ${places.checkout}: ${missing.map(file => path.relative(places.checkout, file)).join(', ')}`
                + (unbuilt ? '. Build the checkout first (`npm run build` there).' : '.')
        );
    }
    if (stockClient) {
        assertStockClientFresh(dialogramRoot);
    }
    for (const copy of copies) {
        const target = path.resolve(to, copy.to);
        const bytes = fs.readFileSync(copy.from);
        if (fs.existsSync(target) && fs.readFileSync(target).equals(bytes)) {
            continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
    }
    return copies.map(copy => copy.to);
}
