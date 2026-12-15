/**
 * One GLSP release for the platform: the one every package declares, and the
 * one installed.
 *
 * A product installs the GLSP peers of the packages beside its own pins of
 * them, and npm refuses two releases of one, so the packages ask for one
 * release and a product pins the same. 2.9.0 is the first release whose
 * install brings neither advisory 2.7.0 brought: lodash 4.17.21, which
 * `@eclipse-glsp/server` pinned exactly until 2.8.0, and `@hono/node-server`
 * 1.x, which `@eclipse-glsp/server-mcp` asked for until 2.9.0.
 *
 * Raising GLSP means raising every peer, the pins a product is told of in the
 * READMEs, and this test together.
 */
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const GLSP = '2.9.0';
const root = path.resolve(__dirname, '../../..');

type Manifest = Record<'dependencies' | 'peerDependencies' | 'devDependencies', Record<string, string> | undefined>;
type Lock = { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> };

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const lock = (): Lock => readJson<Lock>(path.join(root, 'package-lock.json'));

/** Whether release `version` (x.y.z) is `floor` or later. */
function atLeast(version: string, floor: string): boolean {
    const [a, b] = [version, floor].map(each => each.split(/[.-]/).slice(0, 3).map(Number));
    const at = a.findIndex((part, i) => part !== b[i]);
    return at < 0 || a[at] > b[at];
}

describe('the GLSP release of the platform', () => {
    it('is the one every package asks for', () => {
        const asked = readdirSync(path.join(root, 'packages')).flatMap(folder => {
            const manifest = readJson<Manifest>(path.join(root, 'packages', folder, 'package.json'));
            return (['dependencies', 'peerDependencies', 'devDependencies'] as const).flatMap(field =>
                Object.entries(manifest[field] ?? {})
                    .filter(([name]) => name.startsWith('@eclipse-glsp/'))
                    .map(([name, range]) => `${folder} ${name}@${range}`));
        });
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.filter(each => !each.endsWith(`@${GLSP}`))).toEqual([]);
    });

    it('is the one installed, once', () => {
        const installed = Object.entries(lock().packages)
            .filter(([where]) => /(^|\/)node_modules\/@eclipse-glsp\/[^/]+$/.test(where))
            .filter(([where, entry]) => where.split('node_modules/').length > 2 || entry.version !== GLSP)
            .map(([where, entry]) => `${where}@${entry.version}`);
        expect(installed).toEqual([]);
    });

    it('brings no lodash, and no @hono/node-server older than 2.1.11', () => {
        const packages = lock().packages;
        const glspLodash = Object.entries(packages)
            .filter(([where, entry]) => /node_modules\/@eclipse-glsp\/[^/]+$/.test(where) && entry.dependencies?.lodash)
            .map(([where]) => where);
        expect(glspLodash).toEqual([]);
        const hono = Object.entries(packages).filter(([where]) => /(^|\/)node_modules\/@hono\/node-server$/.test(where));
        expect(hono.length).toBeGreaterThan(0);
        const older = hono.filter(([, entry]) => !atLeast(entry.version ?? '0.0.0', '2.1.11'));
        expect(older.map(([where, entry]) => `${where}@${entry.version}`)).toEqual([]);
    });
});
