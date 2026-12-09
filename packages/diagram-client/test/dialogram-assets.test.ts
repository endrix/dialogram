/**
 * The asset contract (scripts/dialogram-assets.mjs): the files a product built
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
    copyDialogramAssets,
    dialogramAssetSources,
    elkServerJarOf
} from '../../../scripts/dialogram-assets.mjs';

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
            .toThrow(/one ELK server jar.*and has none/);
        expect(() => elkServerJarOf(fakeCheckout({ jars: ['elk-server-0.2.0-all.jar', 'elk-server-0.3.0-all.jar'] })))
            .toThrow(/has elk-server-0\.2\.0-all\.jar, elk-server-0\.3\.0-all\.jar/);
    });

    it('needs the folder of the product', () => {
        expect(() => copyDialogramAssets({ to: '' })).toThrow(/`to`, the folder of the product, is required/);
    });
});
