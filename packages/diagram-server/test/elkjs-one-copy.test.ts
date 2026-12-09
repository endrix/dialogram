/**
 * One elkjs in the platform: the release the shipped ELK server is built on.
 *
 * GLSP's ELK layout module (`@eclipse-glsp/layout-elk`) asks for elkjs by a
 * range of its own, and npm gave it a copy of its own, a later patch release.
 * The platform's bundle held both (3.4 MB of `platform.cjs`), and a
 * product with no ELK server was laid out by another release than
 * the one `elk-server-parity.test.ts` holds to the jar (the two laid the
 * parity graphs out alike, but nothing held them to it). The `overrides` of
 * the root `package.json` pin the one release for both.
 *
 * Raising elkjs means rebuilding the jar on the same ELK, and raising the pin,
 * the override and this test together.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const ELKJS = '0.10.0';
const here = createRequire(path.join(__dirname, 'elkjs-one-copy.test.ts'));
const root = path.resolve(__dirname, '../../..');

describe('elkjs in the platform', () => {
    it('is one copy, for the platform and for GLSP', () => {
        const platform = here.resolve('elkjs/package.json');
        // GLSP's layout module as the package that declares it finds it.
        const client = createRequire(path.join(root, 'packages/diagram-client/package.json'));
        const glsp = createRequire(client.resolve('@eclipse-glsp/layout-elk/package.json')).resolve('elkjs/package.json');
        expect(glsp).toBe(platform);
    });

    it('is the release the ELK server jar is built on, pinned and overridden alike', () => {
        expect(here('elkjs/package.json').version).toBe(ELKJS);
        const own = JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
        expect(own.dependencies.elkjs).toBe(ELKJS);
        const workspace = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
        expect(workspace.overrides.elkjs).toBe(ELKJS);
    });

    it('has no second copy anywhere in the install', () => {
        const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
        const copies = Object.entries(lock.packages as Record<string, { version?: string }>)
            .filter(([where]) => where === 'node_modules/elkjs' || where.endsWith('/node_modules/elkjs'))
            .map(([where, entry]) => `${where}@${entry.version}`);
        expect(copies).toEqual([`node_modules/elkjs@${ELKJS}`]);
    });
});
