/**
 * One copy of each package that holds state a bundle must not split: the
 * container metadata of inversify, the store of reflect-metadata, the DI
 * symbols of GLSP and of sprotty (`Symbol(...)`, not `Symbol.for`), and elkjs.
 * Two copies in one bundle make two realms: a class decorated against one
 * container is unknown to the other, and its injected fields stay undefined.
 *
 * A product bundles its own code and the platform together. Built against a
 * Dialogram checkout, the platform sources import these packages from the
 * checkout, and the product from its own `node_modules`. Installed, npm puts
 * one copy at the top of the product when every range agrees, and nests a
 * second one when they do not. Either way, {@link singleCopy} resolves every
 * import of these packages from one folder.
 */
import * as path from 'node:path';

/** The packages a bundle must hold once. */
export const SINGLE_COPY = /^(@eclipse-glsp\/|inversify(\/|$)|reflect-metadata(\/|$)|sprotty(-protocol)?(\/|$)|elkjs(\/|$))/;

/** The mark of a resolution this plugin asked for itself. */
const PINNED = 'dialogramSingleCopy';

/**
 * An esbuild plugin that resolves every import of a {@link SINGLE_COPY} package
 * as if it came from `resolveDir`, with esbuild's own resolver, which reads
 * `exports` maps and subpaths. `resolveDir` is the Dialogram checkout a product
 * builds against, or the folder of the product when it installs the packages.
 *
 * @param {{ resolveDir: string, filter?: RegExp }} options
 * @returns {import('esbuild').Plugin}
 */
export function singleCopy({ resolveDir, filter = SINGLE_COPY }) {
    if (!resolveDir) {
        throw new Error('singleCopy: `resolveDir`, the folder to resolve these packages from, is required.');
    }
    return {
        name: 'dialogram-single-copy',
        setup(build) {
            build.onResolve({ filter }, async args => {
                if (args.pluginData?.[PINNED]) {
                    return undefined; // This plugin's own resolution: esbuild's resolver finishes it.
                }
                const resolved = await build.resolve(args.path, {
                    kind: args.kind,
                    resolveDir,
                    pluginData: { [PINNED]: true }
                });
                if (resolved.errors.length > 0) {
                    return { errors: resolved.errors };
                }
                // `sideEffects` too, or esbuild keeps every module of a package that declares none.
                return {
                    path: resolved.path,
                    external: resolved.external,
                    namespace: resolved.namespace,
                    sideEffects: resolved.sideEffects,
                    suffix: resolved.suffix
                };
            });
        }
    };
}

/**
 * The package an input of a bundle belongs to, by the last `node_modules` in
 * its path: its name, and its folder (the copy). None for a file outside
 * `node_modules`.
 *
 * @param {string} input a key of `metafile.inputs`
 * @returns {{ name: string, folder: string } | undefined}
 */
export function packageOfInput(input) {
    const parts = input.split(/[\\/]/);
    const at = parts.lastIndexOf('node_modules');
    if (at < 0 || at + 1 >= parts.length) {
        return undefined;
    }
    const scoped = parts[at + 1].startsWith('@');
    const name = scoped ? parts.slice(at + 1, at + 3).join('/') : parts[at + 1];
    return { name, folder: parts.slice(0, at + 1 + (scoped ? 2 : 1)).join('/') };
}

/**
 * The packages of {@link SINGLE_COPY} (or `filter`) a bundle holds more than
 * one copy of, each with the folders of its copies, from the metafile of the
 * build (`metafile: true`). Empty when each is there once, or not at all.
 *
 * @param {import('esbuild').Metafile} metafile
 * @param {RegExp} [filter]
 * @returns {Record<string, string[]>}
 */
export function extraCopies(metafile, filter = SINGLE_COPY) {
    const copies = new Map();
    for (const input of Object.keys(metafile.inputs)) {
        const owner = packageOfInput(input);
        if (owner && filter.test(owner.name)) {
            const folders = copies.get(owner.name) ?? new Set();
            folders.add(path.normalize(owner.folder));
            copies.set(owner.name, folders);
        }
    }
    return Object.fromEntries([...copies].filter(([, folders]) => folders.size > 1).map(([name, folders]) => [name, [...folders]]));
}
