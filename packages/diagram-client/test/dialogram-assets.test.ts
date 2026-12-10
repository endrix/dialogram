/**
 * The asset contract (packages/build/src/dialogram-assets.mjs): the files a product built
 * on Dialogram ships beside its own, and the helper that copies them from a
 * checkout. The Dialogram extension's own build copies through it, and a
 * product that bundles the platform does the same from its build.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    DIALOGRAM_ROOT,
    assertStockClientFresh,
    copyDialogramAssets,
    dialogramAssetSources,
    elkServerJarOf
} from '../../build/src/dialogram-assets.mjs';

const made: string[] = [];
afterEach(() => {
    for (const dir of made.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function tempDir(name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dialogram-assets-${name}-`));
    made.push(dir);
    return dir;
}

/** A checkout with each source file holding its own path, the stock client built unless `unbuilt`. */
function fakeCheckout({ unbuilt = false, jars = ['elk-server-0.3.0-all.jar'] } = {}): string {
    const root = tempDir('root');
    const sources = dialogramAssetSources(root);
    const files = [...sources.libavoidWeb, ...sources.libavoidNode, ...sources.license, ...(unbuilt ? [] : sources.stockClient)].map(copy => copy.from);
    files.push(path.join(root, 'elk-server/LICENSE'));
    files.push(...jars.map(jar => path.join(root, 'packages/diagram-server/resources/elk-server', jar)));
    for (const file of files) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, path.relative(root, file));
    }
    return root;
}

describe('the Dialogram asset contract', () => {
    it('names files a checkout has: libavoid for the webview and the host, the licenses, one ELK server jar', () => {
        const sources = dialogramAssetSources();
        for (const copy of [...sources.libavoidWeb, ...sources.libavoidNode, ...sources.license]) {
            expect(fs.existsSync(copy.from), copy.from).toBe(true);
        }
        const elk = elkServerJarOf();
        expect(elk.name).toMatch(/^elk-server-.*-all\.jar$/);
        expect(fs.existsSync(elk.jar)).toBe(true);
        expect(fs.existsSync(elk.license)).toBe(true);
        expect(DIALOGRAM_ROOT).toBe(path.resolve(__dirname, '../../..'));
    });

    it('puts each file where the platform loads it from, relative to the folder of the product', () => {
        const sources = dialogramAssetSources('/checkout');
        const targets = Object.values(sources).flat().map(copy => copy.to);
        expect(targets).toEqual([
            'dist/webview/diagram-client.js',
            'dist/webview/diagram-client.css',
            'dist/webview/libavoid.mjs',
            'dist/webview/libavoid.wasm',
            'dist/webview/libavoid-LICENSE',
            'dist/libavoid/libavoid-node.mjs',
            'dist/libavoid/libavoid.wasm',
            'dist/libavoid/LICENSE',
            'dist/dialogram-LICENSE'
        ]);
        // The stock client is the one the build writes, with its built stylesheet.
        expect(sources.stockClient.map(copy => path.relative('/checkout', copy.from))).toEqual([
            'packages/diagram-client/dist/diagram-client.js',
            'packages/diagram-client/dist/diagram-client.css'
        ]);
    });
});

describe('copyDialogramAssets', () => {
    it('copies libavoid and the license by default, the stock client and the jar when asked', () => {
        const root = fakeCheckout();
        const product = tempDir('product');
        expect(copyDialogramAssets({ to: product, dialogramRoot: root })).toEqual([
            'dist/webview/libavoid.mjs',
            'dist/webview/libavoid.wasm',
            'dist/webview/libavoid-LICENSE',
            'dist/libavoid/libavoid-node.mjs',
            'dist/libavoid/libavoid.wasm',
            'dist/libavoid/LICENSE',
            'dist/dialogram-LICENSE'
        ]);
        expect(fs.readFileSync(path.join(product, 'dist/webview/libavoid.mjs'), 'utf8')).toBe('vendor/libavoid/libavoid-web.mjs');
        expect(fs.existsSync(path.join(product, 'dist/webview/diagram-client.js'))).toBe(false);

        const written = copyDialogramAssets({
            to: product,
            dialogramRoot: root,
            stockClient: true,
            libavoid: false,
            license: false,
            elkServerJar: 'resources/elk/elk-server.jar'
        });
        expect(written).toEqual([
            'dist/webview/diagram-client.js',
            'dist/webview/diagram-client.css',
            'resources/elk/elk-server.jar',
            'resources/elk/elk-server-LICENSE'
        ]);
        expect(fs.readFileSync(path.join(product, 'resources/elk/elk-server.jar'), 'utf8'))
            .toBe('packages/diagram-server/resources/elk-server/elk-server-0.3.0-all.jar');
        expect(fs.readFileSync(path.join(product, 'resources/elk/elk-server-LICENSE'), 'utf8')).toBe('elk-server/LICENSE');
    });

    it('writes only a file whose bytes changed', () => {
        const root = fakeCheckout();
        const product = tempDir('product');
        copyDialogramAssets({ to: product, dialogramRoot: root });
        const kept = path.join(product, 'dist/libavoid/libavoid.wasm');
        const changed = path.join(product, 'dist/libavoid/libavoid-node.mjs');
        const old = new Date(2000, 0, 1);
        fs.utimesSync(kept, old, old);
        fs.utimesSync(changed, old, old);
        fs.writeFileSync(path.join(root, 'vendor/libavoid/libavoid-node.mjs'), 'a newer build');
        copyDialogramAssets({ to: product, dialogramRoot: root });
        expect(fs.statSync(kept).mtime.getTime()).toBe(old.getTime());
        expect(fs.readFileSync(changed, 'utf8')).toBe('a newer build');
    });

    it('says to build the checkout when the stock client is not built, and writes nothing', () => {
        const root = fakeCheckout({ unbuilt: true });
        const product = tempDir('product');
        expect(() => copyDialogramAssets({ to: product, dialogramRoot: root, stockClient: true }))
            .toThrow(/packages\/diagram-client\/dist\/diagram-client\.js.*Build the checkout first/);
        expect(fs.readdirSync(product)).toEqual([]);
    });

    it('refuses a checkout with no ELK server jar, or several, when the jar is asked for', () => {
        const product = tempDir('product');
        expect(() => copyDialogramAssets({ to: product, dialogramRoot: fakeCheckout({ jars: [] }), elkServerJar: 'elk.jar' }))
            .toThrow(/one ELK server jar.*and has none\. Update the checkout, or build the jar there/);
        expect(() => elkServerJarOf(fakeCheckout({ jars: ['elk-server-0.2.0-all.jar', 'elk-server-0.3.0-all.jar'] })))
            .toThrow(/has elk-server-0\.2\.0-all\.jar, elk-server-0\.3\.0-all\.jar/);
    });

    it('refuses a stock client older than a source it is built from, and writes nothing', () => {
        const root = fakeCheckout();
        const manifest = (folder: string, content: object): void => {
            fs.mkdirSync(path.join(root, 'packages', folder), { recursive: true });
            fs.writeFileSync(path.join(root, 'packages', folder, 'package.json'), JSON.stringify(content));
        };
        // The client depends on shared, which depends on base through its dev
        // dependencies; base is in a folder of another name.
        manifest('diagram-client', { name: '@dialogram/diagram-client', dependencies: { '@dialogram/shared': '*', other: '*' } });
        manifest('shared', { name: '@dialogram/shared', devDependencies: { '@dialogram/base': '*' } });
        manifest('base-folder', { name: '@dialogram/base' });
        manifest('diagram-server', { name: '@dialogram/diagram-server' });
        const built = new Date(2020, 0, 1);
        const before = new Date(2019, 0, 1);
        const after = new Date(2021, 0, 1);
        const source = (file: string, time: Date): void => {
            fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
            fs.writeFileSync(path.join(root, file), 'source');
            fs.utimesSync(path.join(root, file), time, time);
        };
        for (const copy of dialogramAssetSources(root).stockClient) {
            fs.utimesSync(copy.from, built, built);
        }
        source('packages/diagram-client/src/view.ts', before);
        source('packages/shared/src/deep/model.ts', before);
        source('packages/base-folder/src/base.ts', before);
        // A package the client does not depend on is not its source.
        source('packages/diagram-server/src/server.ts', after);
        // Nor is the swap file or the backup of an editor.
        source('packages/shared/src/deep/.model.ts.swp', after);
        source('packages/shared/src/deep/model.ts~', after);
        const product = tempDir('product');
        expect(copyDialogramAssets({ to: product, dialogramRoot: root, stockClient: true })).toContain('dist/webview/diagram-client.js');

        // A source of a package it depends on through another, written after the build.
        source('packages/base-folder/src/base.ts', after);
        const stale = tempDir('stale');
        expect(() => copyDialogramAssets({ to: stale, dialogramRoot: root, stockClient: true }))
            .toThrow(/is older than .*packages[\\/]base-folder[\\/]src[\\/]base\.ts: build the checkout first/);
        expect(fs.readdirSync(stale)).toEqual([]);
        expect(() => assertStockClientFresh(root)).toThrow(/older than/);
        // Without the stock client, nothing of it is checked.
        expect(copyDialogramAssets({ to: stale, dialogramRoot: root })).not.toContain('dist/webview/diagram-client.js');
        // A client not built at all is the copy's to report.
        expect(() => assertStockClientFresh(fakeCheckout({ unbuilt: true }))).not.toThrow();
    });

    it('says so when a package lists an @dialogram package the checkout does not have', () => {
        const root = fakeCheckout();
        fs.writeFileSync(path.join(root, 'packages/diagram-client/package.json'),
            JSON.stringify({ name: '@dialogram/diagram-client', peerDependencies: { '@dialogram/gone': '*' } }));
        expect(() => assertStockClientFresh(root)).toThrow(/lists @dialogram\/gone, and the Dialogram checkout .* has no package of that name/);
    });

    it('refuses a jar name of another version than the checkout ships, and takes a name with none', () => {
        const root = fakeCheckout();
        const product = tempDir('product');
        expect(() => copyDialogramAssets({ to: product, dialogramRoot: root, elkServerJar: 'resources/elk-server/elk-server-0.2.0-all.jar' }))
            .toThrow(/another version than the jar .*\(elk-server-0\.3\.0-all\.jar\)/);
        expect(fs.readdirSync(product)).toEqual([]);
        expect(() => copyDialogramAssets({ to: product, dialogramRoot: root, elkServerJar: 'resources/elk-server/elk-server-0.2.0.jar' }))
            .toThrow(/another version than the jar/);
        expect(copyDialogramAssets({ to: product, dialogramRoot: root, libavoid: false, license: false, elkServerJar: 'resources/elk-server/elk-server-0.3.0-all.jar' }))
            .toEqual(['resources/elk-server/elk-server-0.3.0-all.jar', 'resources/elk-server/elk-server-LICENSE']);
        expect(copyDialogramAssets({ to: product, dialogramRoot: root, libavoid: false, license: false, elkServerJar: 'resources/elk-server/elk-server.jar' }))
            .toEqual(['resources/elk-server/elk-server.jar', 'resources/elk-server/elk-server-LICENSE']);
    });

    it('needs the folder of the product', () => {
        expect(() => copyDialogramAssets({ to: '' })).toThrow(/`to`, the folder of the product, is required/);
    });
});
