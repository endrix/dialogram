/**
 * Building a product on Dialogram: bundling the platform with the checks it
 * needs, one copy of the packages that hold DI state, and the files the
 * product ships beside its bundles.
 */
export * from './esbuild-dialogram.mjs';
export * from './single-copy.mjs';
export * from './dialogram-assets.mjs';
