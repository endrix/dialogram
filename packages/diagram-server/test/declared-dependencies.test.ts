/**
 * Every package the server imports is declared in its own package.json:
 * those its sources import in `dependencies`, those its tests import in
 * `devDependencies` too.
 *
 * An undeclared one resolves only because npm hoists it out of the install
 * of another package (GLSP's ELK layout module out of the client's, zod out
 * of the MCP SDK's), and it goes, or changes release, when that package
 * stops needing it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const packageRoot = path.resolve(__dirname, '..');

/** Given by the editor that runs the extension, not installed. */
const HOST_MODULES = new Set(['vscode']);

/** The TypeScript files under `folder`, through the folders it links to too. */
function sourcesUnder(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const at = path.join(folder, entry.name);
        if (entry.isDirectory() || (entry.isSymbolicLink() && statIsDirectory(at))) {
            return entry.name === 'node_modules' ? [] : sourcesUnder(at);
        }
        return /\.(c|m)?tsx?$/.test(entry.name) ? [at] : [];
    });
}

function statIsDirectory(at: string): boolean {
    try {
        return statSync(at).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The packages `source` imports, `@scope/name` or `name` without a subpath,
 * as TypeScript reads its imports: comments and strings are not imports.
 */
function packagesImported(source: string): string[] {
    const { importedFiles } = ts.preProcessFile(source, true, true);
    const names = importedFiles
        .map(file => file.fileName)
        .filter(specifier => !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
        .map(specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'))
        .filter(name => !builtinModules.includes(name) && !HOST_MODULES.has(name));
    return [...new Set(names)];
}

function undeclared(folder: string, declared: ReadonlySet<string>): string[] {
    const imported = new Set(sourcesUnder(path.join(packageRoot, folder)).flatMap(file => packagesImported(readFileSync(file, 'utf8'))));
    return [...imported].filter(name => !declared.has(name)).sort();
}

const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const forSources = new Set(Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }));
const forTests = new Set([...forSources, ...Object.keys({ ...manifest.devDependencies })]);

describe('the packages the server imports', () => {
    it('are read from a source as the package names, not the subpaths, and not from comments or strings', () => {
        expect(packagesImported([
            "import { a } from '@eclipse-glsp/layout-elk';",
            "import * as z from 'zod/v4';",
            "import 'reflect-metadata';",
            "import * as os from 'os';",
            "import { readFileSync } from 'node:fs';",
            "import * as vscode from 'vscode';",
            "import { b } from './local';",
            "type T = import('@eclipse-glsp/graph').GModelElement;",
            "// the value comes from 'GZ10'",
            "const message = \"read from 'settings'\";"
        ].join('\n')).sort()).toEqual(['@eclipse-glsp/graph', '@eclipse-glsp/layout-elk', 'reflect-metadata', 'zod']);
    });

    it('in its sources are each declared in its dependencies', () => {
        expect(undeclared('src', forSources)).toEqual([]);
    });

    it('in its tests are each declared, among its dev dependencies too', () => {
        expect(undeclared('test', forTests)).toEqual([]);
    });
});
