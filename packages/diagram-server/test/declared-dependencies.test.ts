/**
 * Every package the server imports is declared in its own package.json.
 *
 * An undeclared one resolves only because npm hoists it out of the install
 * of another package (GLSP's ELK layout module out of the client's, zod out
 * of the MCP SDK's), and it goes, or changes release, when that package
 * stops needing it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const packageRoot = path.resolve(__dirname, '..');

/** Given by the editor that runs the extension, not installed. */
const HOST_MODULES = new Set(['vscode']);

function sourcesUnder(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const at = path.join(folder, entry.name);
        return entry.isDirectory() ? sourcesUnder(at) : /\.(c|m)?ts$/.test(entry.name) ? [at] : [];
    });
}

/** The packages `source` imports: `@scope/name` or `name`, without a subpath. */
function packagesImported(source: string): string[] {
    const specifiers = [
        ...source.matchAll(/\bfrom\s+['"]([^'"\s]+)['"]/g),
        ...source.matchAll(/^\s*import\s+['"]([^'"\s]+)['"]/gm),
        ...source.matchAll(/\b(?:import|require)\(\s*['"]([^'"\s]+)['"]\s*\)/g)
    ].map(match => match[1]);
    const names = specifiers
        .filter(specifier => !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
        .map(specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'))
        .filter(name => !builtinModules.includes(name) && !HOST_MODULES.has(name));
    return [...new Set(names)];
}

describe('the packages the server imports', () => {
    it('are read from a source as the package names, not the subpaths', () => {
        expect(packagesImported([
            "import { a } from '@eclipse-glsp/layout-elk';",
            "import * as z from 'zod/v4';",
            "import 'reflect-metadata';",
            "import * as os from 'os';",
            "import { readFileSync } from 'node:fs';",
            "import * as vscode from 'vscode';",
            "import { b } from './local';",
            "type T = import('@eclipse-glsp/graph').GModelElement;"
        ].join('\n'))).toEqual(['@eclipse-glsp/layout-elk', 'zod', 'reflect-metadata', '@eclipse-glsp/graph']);
    });

    it('are each declared in its package.json', () => {
        const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
        const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }));
        const imported = new Set(sourcesUnder(path.join(packageRoot, 'src')).flatMap(file => packagesImported(readFileSync(file, 'utf8'))));
        expect([...imported].filter(name => !declared.has(name)).sort()).toEqual([]);
    });
});
