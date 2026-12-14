# @dialogram/build

What a VS Code extension on [Dialogram](https://github.com/endrix/dialogram) builds with: esbuild options with the checks that the
platform needs, one copy of the packages that must not be there twice, and the files that the extension ships beside its bundle.
The author of an extension that bundles the platform installs it, beside `@dialogram/extension-core`. No other package brings it.

## Install

```bash
npm install --save-dev @dialogram/build esbuild@">=0.25.0"
```

esbuild is its only peer dependency, and needs Node 18 or later. The package is ES modules with types; the platform itself comes with
`@dialogram/extension-core`.

## Example

The whole build of an extension that draws with the stock diagram.

`esbuild.mjs`, in the folder of the extension:

```js
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { copyDialogramAssets, dialogramBuild, singleCopy } from '@dialogram/build';

const product = path.dirname(fileURLToPath(import.meta.url));

// The extension's bundle, with the platform in it.
await esbuild.build(dialogramBuild({
    entryPoints: [path.join(product, 'src/extension.ts')],
    outfile: path.join(product, 'out/extension.cjs'),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    external: ['vscode'],
    plugins: [singleCopy({ resolveDir: product })]
}, { packagesDir: null }));

// What the platform loads at run time: the webview's client, the edge router, the licenses.
copyDialogramAssets({ to: product, stockClient: true });
```

`packagesDir: null` says that the packages are installed. A build against a checkout of Dialogram names its `packages` folder there.
A product with a webview client of its own builds it the same way, with the options in
[the README of `@dialogram/diagram-client`](https://github.com/endrix/dialogram/blob/main/packages/diagram-client/README.md#3-the-esbuild-recipe),
and leaves `stockClient` out.

## What it exports

| Use | Exports |
| --- | --- |
| Bundle the platform with its checks | `dialogramBuild(options, { packagesDir, inMemory, onWritten })` |
| Resolve GLSP, Sprotty, inversify, reflect-metadata and elkjs from one folder | `singleCopy({ resolveDir })` |
| Find a package that is in a bundle twice | `extraCopies(metafile)` |
| Copy the files to ship | `copyDialogramAssets({ to, stockClient, libavoid, elkServerJar, license })` |
| Ask where those files come from | `dialogramAssetSources`, `elkServerJarOf` |
| End a build of several bundles with one exit code | `reportBuilds(results)` |
| Map `@dialogram/` imports to a checkout | `dialogramAlias(packagesDir)` |

The modules are paths too: `@dialogram/build/esbuild-dialogram`, `@dialogram/build/single-copy` and
`@dialogram/build/dialogram-assets`.

## What to mind

`copyDialogramAssets` writes these files, and the extension has to ship them: `.vscodeignore` must not name `dist`.

| File | What loads it |
| --- | --- |
| `dist/webview/diagram-client.js`, `.css` | the webview, when the product has no client of its own (`stockClient: true`) |
| `dist/webview/libavoid.mjs`, `libavoid.wasm` | the edge router in the webview, whichever client draws |
| `dist/libavoid/libavoid-node.mjs`, `libavoid.wasm` | the edge router of the diagram server |
| the path given as `elkServerJar` | the Java layout server; the profile names the same path (`elkServer.jar`) |

- Each comes with its license beside it. libavoid is LGPL-2.1 and stays a file of its own, so that it can be replaced.
- Keep `singleCopy`. npm may nest a second copy of a package under another; a bundle with two copies of inversify or GLSP builds, and
  then fails when it runs.
- `dialogramBuild` fails a build in which a class was compiled with standard decorators, which inversify cannot read. Set
  `experimentalDecorators` in the `tsconfig.json` of your sources.
- It writes the bundle itself, and only when the build succeeded: a failed build leaves the last good one. Leave `write` out.

## The six packages

| Package | What it holds |
| --- | --- |
| [`@dialogram/extension-core`](https://www.npmjs.com/package/@dialogram/extension-core) | The runtime in the extension host: it makes a diagram editor from a `DiagramProfile`. It brings the next four. |
| [`@dialogram/sidecar-toolkit`](https://www.npmjs.com/package/@dialogram/sidecar-toolkit) | A profile assembled from a sidecar process or a command-line tool. |
| [`@dialogram/diagram-server`](https://www.npmjs.com/package/@dialogram/diagram-server) | The GLSP server: the model made from a graph, the edits, the layout. |
| [`@dialogram/diagram-client`](https://www.npmjs.com/package/@dialogram/diagram-client) | The client in the webview: the stock diagram, and the parts to compose another. |
| [`@dialogram/shared`](https://www.npmjs.com/package/@dialogram/shared) | Types and constants that the server, the client and a product share. |
| [`@dialogram/build`](https://www.npmjs.com/package/@dialogram/build) | What a product builds with: esbuild options and checks, and the files it ships. Installed by itself. |

The version of all six is the same, and each asks for exactly that version of the others: raise them together.

## More

- [Bundling the platform](https://github.com/endrix/dialogram/blob/main/README.md#2-build-time-library-custom-views-and-model-source)
  and [the bundle boundary](https://github.com/endrix/dialogram/blob/main/README.md#the-bundle-boundary-law).
- [Changelog](https://github.com/endrix/dialogram/blob/main/CHANGELOG.md) and [issues](https://github.com/endrix/dialogram/issues).

License: EPL-2.0, or GPL-2.0 with the Classpath exception ([LICENSE](https://github.com/endrix/dialogram/blob/main/LICENSE)).
