/**
 * The files a product built on Dialogram ships beside its own: what its
 * webviews and its host load at run time from the folder of the product.
 *
 * Today the Dialogram extension holds these for every product on it, and its
 * own build copies them with this helper. A product that bundles the platform
 * (library mode) copies them into its own folder, from its build:
 *
 *     const { copyDialogramAssets } =
 *         await import(pathToFileURL(path.join(dialogramRoot, 'scripts/dialogram-assets.mjs')).href);
 *     copyDialogramAssets({ to: __dirname, stockClient: true, elkServerJar: 'resources/elk-server/elk-server-0.3.0-all.jar' });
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
 * The stock client is built by Dialogram's `npm run build` into
 * `packages/diagram-client/dist`; the other files are in the checkout as it
 * is. The CSS copied is the built stylesheet, not the source
 * `diagram-client.css`, which imports files beside it and lacks the styles of
 * GLSP and the codicons.
 *
 * Two checks keep a product from shipping files that do not match. The stock
 * client is refused when it is older than a source it is built from
 * ({@link assertStockClientFresh}): a product's host bundle is compiled from
 * the sources as they are, and the client is copied as it was last built. And
 * a jar name with a version (`elk-server-<version>-all.jar`) must name the
 * version of the checkout: the profile names the jar by the same path, so a
 * checkout that moved to another server would otherwise be shipped under the
 * old name. A name with no version (`elk-server.jar`) takes whichever the
 * checkout ships.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Dialogram checkout this script is in. */
export const DIALOGRAM_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where each asset comes from in a Dialogram checkout, and where it goes in
 * the folder of a product. `to` paths are relative to that folder.
 */
export function dialogramAssetSources(dialogramRoot = DIALOGRAM_ROOT) {
    const libavoid = path.join(dialogramRoot, 'vendor/libavoid');
    const client = path.join(dialogramRoot, 'packages/diagram-client/dist');
    return {
        stockClient: [
            { from: path.join(client, 'diagram-client.js'), to: 'dist/webview/diagram-client.js' },
            { from: path.join(client, 'diagram-client.css'), to: 'dist/webview/diagram-client.css' }
        ],
        libavoidWeb: [
            { from: path.join(libavoid, 'libavoid-web.mjs'), to: 'dist/webview/libavoid.mjs' },
            { from: path.join(libavoid, 'libavoid.wasm'), to: 'dist/webview/libavoid.wasm' },
            { from: path.join(libavoid, 'LICENSE'), to: 'dist/webview/libavoid-LICENSE' }
        ],
        libavoidNode: [
            { from: path.join(libavoid, 'libavoid-node.mjs'), to: 'dist/libavoid/libavoid-node.mjs' },
            { from: path.join(libavoid, 'libavoid.wasm'), to: 'dist/libavoid/libavoid.wasm' },
            { from: path.join(libavoid, 'LICENSE'), to: 'dist/libavoid/LICENSE' }
        ],
        license: [{ from: path.join(dialogramRoot, 'LICENSE'), to: 'dist/dialogram-LICENSE' }]
    };
}

/**
 * The ELK server jar of a Dialogram checkout: the one
 * `packages/diagram-server/resources/elk-server/elk-server-*-all.jar`, and its
 * license. Throws when the checkout has none, or several.
 */
export function elkServerJarOf(dialogramRoot = DIALOGRAM_ROOT) {
    const dir = path.join(dialogramRoot, 'packages/diagram-server/resources/elk-server');
    const jars = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^elk-server-.*-all\.jar$/.test(name)) : [];
    if (jars.length !== 1) {
        throw new Error(
            `The Dialogram checkout at ${dialogramRoot} should have one ELK server jar in `
                + `packages/diagram-server/resources/elk-server, and has ${jars.length ? jars.join(', ') : 'none'}.`
        );
    }
    return { jar: path.join(dir, jars[0]), name: jars[0], license: path.join(dialogramRoot, 'elk-server/LICENSE') };
}

/**
 * The newest file under the folders given, by the time it was last written.
 *
 * @param {string[]} folders
 * @returns {{ file: string, mtimeMs: number } | undefined}
 */
function newestFileIn(folders) {
    let newest;
    for (const folder of folders) {
        for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) {
                continue;
            }
            const file = path.join(entry.parentPath ?? entry.path, entry.name);
            const { mtimeMs } = fs.statSync(file);
            if (!newest || mtimeMs > newest.mtimeMs) {
                newest = { file, mtimeMs };
            }
        }
    }
    return newest;
}

/**
 * Throws when the stock client built in a Dialogram checkout is older than a
 * source it is built from: those of `@dialogram/diagram-client` and of the
 * `@dialogram` packages it depends on. A product compiles its host bundle from
 * the sources as they are and copies the client as it was last built, so a
 * checkout updated and not built again would give it a client that does not
 * match its host. A client not built at all is left to `copyDialogramAssets`,
 * which says what to do.
 *
 * @param {string} [dialogramRoot] the Dialogram checkout; this script's, by default
 */
export function assertStockClientFresh(dialogramRoot = DIALOGRAM_ROOT) {
    const packagesDir = path.join(dialogramRoot, 'packages');
    const client = path.join(packagesDir, 'diagram-client');
    const built = path.join(client, 'dist/diagram-client.js');
    if (!fs.existsSync(built)) {
        return;
    }
    const manifestFile = path.join(client, 'package.json');
    const dependencies = fs.existsSync(manifestFile)
        ? Object.keys(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).dependencies ?? {})
        : [];
    const sources = [
        path.join(client, 'src'),
        ...dependencies
            .filter(name => name.startsWith('@dialogram/'))
            .map(name => path.join(packagesDir, name.slice('@dialogram/'.length), 'src'))
    ].filter(folder => fs.existsSync(folder));
    const newest = newestFileIn(sources);
    if (newest && newest.mtimeMs > fs.statSync(built).mtimeMs) {
        throw new Error(
            `The stock client of the Dialogram checkout (${built}) is older than ${newest.file}: `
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
 * @param {string} [options.dialogramRoot] the Dialogram checkout; this script's, by default
 * @param {boolean} [options.stockClient] the stock webview client: for a product with no client of its own.
 *   Refused when it is older than its sources ({@link assertStockClientFresh}).
 * @param {boolean} [options.libavoid] the edge router, for the webview and the host; true by default
 * @param {string | false} [options.elkServerJar] where the ELK server jar goes, relative to `to`, as the
 *   profile names it (`elkServer.jar`); none by default. Its license goes beside it. A name with a
 *   version (`elk-server-<version>-all.jar`) must be the checkout's jar's; a name with none takes it.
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
    const sources = dialogramAssetSources(dialogramRoot);
    const copies = [
        ...(stockClient ? sources.stockClient : []),
        ...(libavoid ? [...sources.libavoidWeb, ...sources.libavoidNode] : []),
        ...(license ? sources.license : [])
    ];
    if (elkServerJar) {
        const { jar, name, license: jarLicense } = elkServerJarOf(dialogramRoot);
        const target = path.basename(elkServerJar);
        if (/^elk-server-.+-all\.jar$/.test(target) && target !== name) {
            throw new Error(
                `The ELK server jar is to be copied to ${elkServerJar}, the name of another version than the `
                    + `jar of the Dialogram checkout at ${dialogramRoot} (${name}). Name that one, in the build and `
                    + 'in the profile (`elkServer.jar`), or a name with no version, such as `elk-server.jar`.'
            );
        }
        copies.push({ from: jar, to: elkServerJar });
        copies.push({ from: jarLicense, to: path.join(path.dirname(elkServerJar), 'elk-server-LICENSE') });
    }
    const missing = copies.filter(copy => !fs.existsSync(copy.from)).map(copy => copy.from);
    if (missing.length > 0) {
        const unbuilt = missing.some(file => file.startsWith(path.join(dialogramRoot, 'packages/diagram-client/dist')));
        throw new Error(
            `Dialogram assets missing in ${dialogramRoot}: ${missing.map(file => path.relative(dialogramRoot, file)).join(', ')}`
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
