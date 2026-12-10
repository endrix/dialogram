import type { Metafile, Plugin } from 'esbuild';

/** The packages a bundle must hold once: GLSP, inversify, reflect-metadata, sprotty, sprotty-protocol and elkjs. */
export const SINGLE_COPY: RegExp;

/**
 * Resolves every import of a {@link SINGLE_COPY} package (or of `filter`) as if it came from
 * `resolveDir`: the Dialogram checkout a product builds against, or the folder of the product.
 */
export function singleCopy(options: { resolveDir: string; filter?: RegExp }): Plugin;

/** The package an input of a bundle belongs to, by the last `node_modules` in its path. */
export function packageOfInput(input: string): { name: string; folder: string } | undefined;

/** The packages of {@link SINGLE_COPY} (or `filter`) a bundle holds more than one copy of, with the folders of the copies. */
export function extraCopies(metafile: Metafile, filter?: RegExp): Record<string, string[]>;
