/**
 * Python static-analysis free functions
 *
 * Lightweight, dependency-free (no libcst/sidecar) text-based helpers used to answer
 * workflow-definition and cross-file-caller questions directly from Python source text.
 * Extracted verbatim from diagram-glsp-module.ts.
 */

import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import { URI } from 'vscode-uri';
import { unqualifiedName, WorkflowDiagramMetadata, type WorkflowRelationshipInfo, type WorkflowCallerReference } from '@dialogram/shared';
import { countParenDelta, escapeRegExp, stripPythonCommentsAndStrings } from './python-text';
import { collectPythonFilesUnderRoots, fileExists, findPackageRootForFile } from './source-files';

export type { WorkflowRelationshipInfo, WorkflowCallerReference };

/**
 * Directories a caller-reference scan never descends into: they never hold
 * first-party source and can be enormous. Dot-directories (`.git`, `.venv`,
 * `.tox`) are skipped as well; the directory ceiling backs up anything heavy
 * that is not named here.
 */
const CALLER_SCAN_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
    'node_modules', 'venv', '__pycache__', 'wf-out', 'dist', 'out', 'build',
    'third_party', 'external', 'vendor'
]);

/** The `.py` files a caller-reference scan reads, bounded by the two ceilings. */
export function callerScanSourceFiles(
    scanRoots: string[],
    excludeFilePath: string,
    maxFiles: number = MAX_SOURCE_FILES_PER_SCAN,
    maxDirs: number = MAX_DIRS_PER_SCAN
): Promise<string[]> {
    return collectPythonFilesUnderRoots(scanRoots, excludeFilePath, {
        excludedDirs: CALLER_SCAN_EXCLUDED_DIRS,
        maxFiles,
        maxDirs,
        scanLabel: 'caller-reference scan',
        ceilingHint: 'cross-file "Used By" references may be incomplete for this project'
    });
}

export function hasWorkflowDecorator(decorators: string[]): boolean {
    return decorators.some(line => /^@\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*\.)*workflow\b/.test(line.trim()));
}

type WorkflowDefinition = {
    name: string;
    defLine: number;
    bodyText: string;
};

type PythonImportBinding =
    | {
        kind: 'name';
        sourceModule: string;
        importedName: string;
        localName: string;
    }
    | {
        kind: 'module';
        sourceModule: string;
        callPrefix: string;
    };

export function extractWorkflowDefinitions(sourceText: string): WorkflowDefinition[] {
    const lines = sourceText.split(/\r?\n/);
    const definitions: Array<{ name: string; defLine: number }> = [];
    const workflowNames = new Set<string>();

    let pendingDecorators: string[] = [];
    let decoratorParenDepth = 0;

    const clearPendingDecorators = (): void => {
        pendingDecorators = [];
        decoratorParenDepth = 0;
    };

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const trimmed = line.trim();

        if (pendingDecorators.length > 0 && decoratorParenDepth > 0) {
            decoratorParenDepth = Math.max(0, decoratorParenDepth + countParenDelta(line));
            continue;
        }

        if (trimmed.startsWith('@')) {
            pendingDecorators.push(trimmed);
            decoratorParenDepth = Math.max(0, countParenDelta(line));
            continue;
        }

        const defMatch = /^\s*def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
        if (defMatch) {
            const name = defMatch[1];
            if (pendingDecorators.length > 0 && hasWorkflowDecorator(pendingDecorators) && !workflowNames.has(name)) {
                definitions.push({ name, defLine: index });
                workflowNames.add(name);
            }
            clearPendingDecorators();
            continue;
        }

        if (trimmed === '' || trimmed.startsWith('#')) {
            if (trimmed === '') {
                clearPendingDecorators();
            }
            continue;
        }

        clearPendingDecorators();
    }

    return definitions.map((definition, index) => {
        const bodyEnd = index + 1 < definitions.length ? definitions[index + 1].defLine : lines.length;
        return {
            ...definition,
            bodyText: stripPythonCommentsAndStrings(lines.slice(definition.defLine + 1, bodyEnd).join('\n'))
        };
    });
}

export function resolveWorkflowDefinitionRange(sourceText: string, workflowName: string): { start: { line: number; character: number }; end: { line: number; character: number } } | undefined {
    const normalizedWorkflowName = workflowName.trim();
    if (normalizedWorkflowName === '') {
        return undefined;
    }

    const definition = extractWorkflowDefinitions(sourceText)
        .find(entry => entry.name === normalizedWorkflowName);
    if (!definition) {
        return undefined;
    }

    return {
        start: { line: definition.defLine, character: 0 },
        end: { line: definition.defLine, character: 0 }
    };
}

export function getPythonModuleNames(filePath: string, packageRoot?: string): string[] {
    const normalizedFilePath = path.resolve(filePath);
    const names = new Set<string>();
    const baseName = path.basename(normalizedFilePath, path.extname(normalizedFilePath));
    if (baseName !== '' && baseName !== '__init__') {
        names.add(baseName);
    }
    if (!packageRoot) {
        return [...names];
    }
    const relativePath = path.relative(packageRoot, normalizedFilePath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        return [...names];
    }
    const withoutExt = relativePath.replace(/\.py$/i, '');
    const parts = withoutExt.split(path.sep).filter(Boolean);
    if (parts[parts.length - 1] === '__init__') {
        parts.pop();
    }
    if (parts.length > 0) {
        names.add(parts.join('.'));
    }
    return [...names];
}

export function getPythonPackageName(filePath: string, packageRoot?: string): string | undefined {
    if (!packageRoot) {
        return undefined;
    }
    const normalizedFilePath = path.resolve(filePath);
    const relativePath = path.relative(packageRoot, normalizedFilePath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        return undefined;
    }
    const withoutExt = relativePath.replace(/\.py$/i, '');
    const parts = withoutExt.split(path.sep).filter(Boolean);
    if (parts.length === 0) {
        return undefined;
    }
    if (parts[parts.length - 1] === '__init__') {
        parts.pop();
        return parts.length > 0 ? parts.join('.') : undefined;
    }
    parts.pop();
    return parts.length > 0 ? parts.join('.') : undefined;
}

export function resolvePythonImportModule(rawModule: string, packageName?: string): string | undefined {
    const trimmed = rawModule.trim();
    if (trimmed === '') {
        return undefined;
    }
    if (!trimmed.startsWith('.')) {
        return trimmed;
    }
    if (!packageName) {
        return undefined;
    }
    const leadingDots = /^\.+/.exec(trimmed)?.[0].length ?? 0;
    const suffix = trimmed.slice(leadingDots).trim();
    const packageParts = packageName.split('.').filter(Boolean);
    const levelsUp = Math.max(0, leadingDots - 1);
    if (levelsUp > packageParts.length) {
        return undefined;
    }
    const resolvedParts = packageParts.slice(0, packageParts.length - levelsUp);
    if (suffix !== '') {
        resolvedParts.push(...suffix.split('.').filter(Boolean));
    }
    return resolvedParts.length > 0 ? resolvedParts.join('.') : undefined;
}

export function collectLogicalImportStatements(sourceText: string): string[] {
    const statements: string[] = [];
    const lines = stripPythonCommentsAndStrings(sourceText).split(/\r?\n/);
    let buffer = '';
    let parenDepth = 0;
    for (const line of lines) {
        const trimmed = line.trim();
        if (buffer === '') {
            if (!/^(?:from|import)\b/.test(trimmed)) {
                continue;
            }
            buffer = trimmed;
            parenDepth = countParenDelta(line);
        } else {
            buffer += ` ${trimmed}`;
            parenDepth += countParenDelta(line);
        }

        const continues = /\\\s*$/.test(trimmed);
        if (continues) {
            buffer = buffer.replace(/\\\s*$/, '');
            continue;
        }
        if (parenDepth > 0) {
            continue;
        }

        statements.push(buffer.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim());
        buffer = '';
        parenDepth = 0;
    }
    if (buffer !== '') {
        statements.push(buffer.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim());
    }
    return statements;
}

export function parsePythonImportBindings(sourceText: string, filePath: string, packageRoot?: string): PythonImportBinding[] {
    const bindings: PythonImportBinding[] = [];
    const packageName = getPythonPackageName(filePath, packageRoot);
    for (const statement of collectLogicalImportStatements(sourceText)) {
        const fromMatch = /^from\s+([^\s]+)\s+import\s+(.+)$/.exec(statement);
        if (fromMatch) {
            const sourceModule = resolvePythonImportModule(fromMatch[1], packageName);
            if (!sourceModule) {
                continue;
            }
            const specifiers = fromMatch[2].split(',').map(part => part.trim()).filter(Boolean);
            for (const specifier of specifiers) {
                if (specifier === '*' || specifier === '') {
                    continue;
                }
                const aliasMatch = /^(\S+)\s+as\s+(\S+)$/.exec(specifier);
                const importedName = aliasMatch?.[1]?.trim() ?? specifier;
                const localName = aliasMatch?.[2]?.trim() ?? importedName;
                if (importedName === '' || localName === '') {
                    continue;
                }
                bindings.push({
                    kind: 'name',
                    sourceModule,
                    importedName,
                    localName
                });
                bindings.push({
                    kind: 'module',
                    sourceModule: `${sourceModule}.${importedName}`,
                    callPrefix: localName
                });
            }
            continue;
        }

        const importMatch = /^import\s+(.+)$/.exec(statement);
        if (!importMatch) {
            continue;
        }
        const specifiers = importMatch[1].split(',').map(part => part.trim()).filter(Boolean);
        for (const specifier of specifiers) {
            const aliasMatch = /^(\S+)\s+as\s+(\S+)$/.exec(specifier);
            const sourceModule = aliasMatch?.[1]?.trim() ?? specifier;
            const callPrefix = aliasMatch?.[2]?.trim() ?? sourceModule;
            if (sourceModule === '' || callPrefix === '') {
                continue;
            }
            bindings.push({
                kind: 'module',
                sourceModule,
                callPrefix
            });
        }
    }
    return bindings;
}

/**
 * Hard ceiling on the number of `.py` files a single caller-reference scan will collect. In a
 * large monorepo the scan roots can span tens of thousands of files; walking them all synchronously
 * blocked the first diagram render. The ceiling caps that cost — a partial candidate set only ever
 * means a cross-file *caller* reference (the cosmetic "Used By" breadcrumb) might be missed for
 * projects past the ceiling, never node/edge geometry. When it trips we log a one-line warning
 * naming the root so the truncation is visible in the host log.
 */
export const MAX_SOURCE_FILES_PER_SCAN = 2000;

/**
 * Hard ceiling on the number of DIRECTORIES a single caller-reference scan will read. The
 * {@link MAX_SOURCE_FILES_PER_SCAN} ceiling only caps `.py` files *collected* — it never trips in a
 * repo with sparse Python (an MLIR/LLVM-scale monorepo whose scan root, the workspace folder, holds
 * hundreds of thousands of build/vendor directories but very few `.py` files), so the walk recursed
 * into the entire tree. That unbounded traversal — running in the background as deferred caller
 * discovery after the first open — took ~24s on a real MLIR workspace, long enough to starve a
 * concurrent `refresh-queue-visibility` build's overlay phase (its `overlaysRest` bucket absorbed
 * the wait). This ceiling bounds the traversal by directory count regardless of `.py` density; a
 * truncated scan only ever means the cosmetic "Used By" breadcrumb may be incomplete, never
 * node/edge geometry. When it trips we log a one-line warning naming the root.
 */
export const MAX_DIRS_PER_SCAN = 20_000;

export async function discoverCrossFileWorkflowCallers(
    targetFilePath: string,
    targetWorkflowName: string,
    candidateFilePaths: string[]
): Promise<WorkflowCallerReference[]> {
    const normalizedTargetFilePath = path.resolve(targetFilePath);
    const targetPackageRoot = await findPackageRootForFile(normalizedTargetFilePath);
    const targetModuleNames = new Set(getPythonModuleNames(normalizedTargetFilePath, targetPackageRoot));
    if (targetModuleNames.size === 0 || targetWorkflowName.trim() === '') {
        return [];
    }

    const directCallPatterns = new Map<string, RegExp>();
    const qualifiedCallPatterns = new Map<string, RegExp>();
    const discovered: WorkflowCallerReference[] = [];
    const seen = new Set<string>();

    for (const candidateFilePath of candidateFilePaths) {
        const normalizedCandidatePath = path.resolve(candidateFilePath);
        if (normalizedCandidatePath === normalizedTargetFilePath) {
            continue;
        }
        let sourceText: string;
        try {
            sourceText = await fs.readFile(normalizedCandidatePath, 'utf-8');
        } catch {
            continue;
        }
        const definitions = extractWorkflowDefinitions(sourceText);
        if (definitions.length === 0) {
            continue;
        }
        const candidatePackageRoot = await findPackageRootForFile(normalizedCandidatePath);
        const bindings = parsePythonImportBindings(sourceText, normalizedCandidatePath, candidatePackageRoot);
        const directAliases = new Set<string>();
        const qualifiedPrefixes = new Set<string>();
        for (const binding of bindings) {
            if (binding.kind === 'name') {
                if (binding.importedName === targetWorkflowName
                    && (
                        // `from <target-file-module> import <workflow>`
                        targetModuleNames.has(binding.sourceModule)
                        // `from <package> import <submodule>` where the submodule is
                        // the target file and re-exports a same-named workflow (so it
                        // is called directly, e.g. `from src.workflows import foo; foo()`).
                        || targetModuleNames.has(`${binding.sourceModule}.${binding.importedName}`)
                    )) {
                    directAliases.add(binding.localName);
                }
                continue;
            }
            for (const targetModuleName of targetModuleNames) {
                if (binding.sourceModule === targetModuleName || targetModuleName.startsWith(`${binding.sourceModule}.`)) {
                    qualifiedPrefixes.add(`${binding.callPrefix}${targetModuleName.slice(binding.sourceModule.length)}`);
                }
            }
        }
        if (directAliases.size === 0 && qualifiedPrefixes.size === 0) {
            continue;
        }

        for (const definition of definitions) {
            const usesDirectAlias = [...directAliases].some(alias => {
                if (!directCallPatterns.has(alias)) {
                    directCallPatterns.set(alias, new RegExp(`\\b${escapeRegExp(alias)}\\s*\\(`));
                }
                return directCallPatterns.get(alias)!.test(definition.bodyText);
            });
            const usesQualifiedAlias = !usesDirectAlias && [...qualifiedPrefixes].some(prefix => {
                const patternKey = `${prefix}::${targetWorkflowName}`;
                if (!qualifiedCallPatterns.has(patternKey)) {
                    qualifiedCallPatterns.set(
                        patternKey,
                        new RegExp(`\\b${escapeRegExp(prefix)}\\s*\\.\\s*${escapeRegExp(targetWorkflowName)}\\s*\\(`)
                    );
                }
                return qualifiedCallPatterns.get(patternKey)!.test(definition.bodyText);
            });
            if (!usesDirectAlias && !usesQualifiedAlias) {
                continue;
            }
            const sourceUri = URI.file(normalizedCandidatePath).toString();
            const dedupeKey = `${sourceUri}::${definition.name}`;
            if (seen.has(dedupeKey)) {
                continue;
            }
            seen.add(dedupeKey);
            discovered.push({ sourceUri, workflowName: definition.name });
        }
    }

    return discovered;
}

export function extractWorkflowDefinitionNames(sourceText: string): string[] {
    const lines = sourceText.split(/\r?\n/);
    const names: string[] = [];
    const seen = new Set<string>();

    let pendingDecorators: string[] = [];
    let decoratorParenDepth = 0;

    const clearPendingDecorators = (): void => {
        pendingDecorators = [];
        decoratorParenDepth = 0;
    };

    for (const line of lines) {
        const trimmed = line.trim();

        if (pendingDecorators.length > 0 && decoratorParenDepth > 0) {
            decoratorParenDepth = Math.max(0, decoratorParenDepth + countParenDelta(line));
            continue;
        }

        if (trimmed.startsWith('@')) {
            pendingDecorators.push(trimmed);
            decoratorParenDepth = Math.max(0, countParenDelta(line));
            continue;
        }

        const defMatch = /^\s*def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
        if (defMatch) {
            const name = defMatch[1];
            if (pendingDecorators.length > 0 && hasWorkflowDecorator(pendingDecorators) && !seen.has(name)) {
                names.push(name);
                seen.add(name);
            }
            clearPendingDecorators();
            continue;
        }

        if (trimmed === '' || trimmed.startsWith('#')) {
            if (trimmed === '') {
                clearPendingDecorators();
            }
            continue;
        }

        if (pendingDecorators.length > 0) {
            clearPendingDecorators();
        }
    }

    return names;
}

/** The text with its comments and strings blanked, every line kept where it was. */
function blankCommentsAndStrings(sourceText: string): string {
    const blank = (match: string): string => match.replace(/[^\n]/g, ' ');
    return sourceText
        .replace(/"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'/g, blank)
        .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, blank)
        .replace(/#.*$/gm, '');
}

const PYTHON_KEYWORDS = new Set([
    'and', 'as', 'assert', 'async', 'await', 'class', 'def', 'del', 'elif', 'else', 'except', 'for', 'from',
    'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
    'while', 'with', 'yield'
]);

/** The identifiers in `text`, keywords left out. */
const identifiersIn = (text: string): string[] =>
    (text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter(name => !PYTHON_KEYWORDS.has(name));

/** The net change in bracket depth over `line`, of `(`, `[` and `{` alike. */
function bracketDelta(line: string): number {
    let delta = 0;
    for (const ch of line) {
        if (ch === '(' || ch === '[' || ch === '{') {
            delta += 1;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            delta -= 1;
        }
    }
    return delta;
}

/** The names a parameter list binds: the name at the start of each of its parts. */
function parameterNames(list: string): string[] {
    const names: string[] = [];
    let level = 0;
    let part = '';
    const take = (): void => {
        const name = /^\s*\**\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(part);
        if (name) {
            names.push(name[1]);
        }
        part = '';
    };
    for (const ch of list) {
        if ('([{'.includes(ch)) {
            level += 1;
        } else if (')]}'.includes(ch)) {
            if (level === 0) {
                break;
            }
            level -= 1;
        }
        if (ch === ',' && level === 0) {
            take();
        } else {
            part += ch;
        }
    }
    take();
    return names;
}

/**
 * The module names called in the definition whose header is at `headerLine`
 * of the blanked `lines`: `name(...)` in its parameters' defaults or its
 * block, not `obj.name(...)`, and not a name it binds itself (a parameter,
 * an assignment, a loop or comprehension target, an `as` name, a nested
 * definition, an import), unless declared `global`.
 */
function namesCalledIn(lines: string[], headerLine: number): Set<string> {
    const header = lines[headerLine];
    const indent = header.length - header.trimStart().length;
    // The header runs to the line its brackets close on.
    let depth = 0;
    let last = headerLine;
    for (; last < lines.length - 1; last += 1) {
        depth += bracketDelta(lines[last]);
        if (depth <= 0) {
            break;
        }
    }
    let end = last + 1;
    while (end < lines.length) {
        const line = lines[end];
        if (line.trim() !== '' && line.length - line.trimStart().length <= indent) {
            break;
        }
        end += 1;
    }
    const headerText = lines.slice(headerLine, last + 1).join('\n');
    const bodyLines = lines.slice(last + 1, end);
    const open = headerText.indexOf('(');
    const isClass = /^\s*class\b/.test(header);
    const signature = !isClass && open >= 0 ? headerText.slice(open + 1) : '';
    // A one-line definition has its block after the header's colon.
    const colon = headerText.lastIndexOf(':');
    const inline = colon >= 0 ? headerText.slice(colon + 1) : '';
    const body = [inline, ...bodyLines].join('\n');

    const bound = new Set<string>(parameterNames(signature));
    const declaredGlobal = new Set<string>();
    const collect = (pattern: RegExp): void => {
        for (const match of body.matchAll(pattern)) {
            identifiersIn(match[1]).forEach(name => bound.add(name));
        }
    };
    collect(/\b(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/g);
    collect(/\bfor\s+([^\n]+?)\s+in\b/g);
    collect(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)/g);
    collect(/([A-Za-z_][A-Za-z0-9_]*)\s*:=/g);
    for (const match of body.matchAll(/^\s*import\s+([^\n]+)/gm)) {
        for (const each of match[1].split(',')) {
            const name = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(each.replace(/^.*\bas\s+/, ''));
            if (name) {
                bound.add(name[1]);
            }
        }
    }
    for (const match of body.matchAll(/^\s*from\s+\S+\s+import\s+\(?([^\n)]+)/gm)) {
        for (const each of match[1].split(',')) {
            const name = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(each.trim());
            if (name) {
                bound.add(name[1]);
            }
        }
    }
    for (const match of body.matchAll(/^\s*(?:global|nonlocal)\s+([^\n]+)/gm)) {
        identifiersIn(match[1]).forEach(name => declaredGlobal.add(name));
    }
    // An assignment starts a statement: a line outside any open bracket. A
    // keyword argument on a line of its own is inside one.
    let level = 0;
    for (const line of bodyLines) {
        if (level === 0) {
            const target = /^\s*([A-Za-z_][A-Za-z0-9_\s,*[\]]*?)\s*(?::[^=\n]+)?=(?!=)/.exec(line);
            if (target) {
                identifiersIn(target[1]).forEach(name => bound.add(name));
            }
        }
        level = Math.max(0, level + bracketDelta(line));
    }

    const called = new Set<string>();
    for (const match of `${signature}\n${body}`.matchAll(/(?<![\w.])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
        const name = match[1];
        if (!PYTHON_KEYWORDS.has(name) && (!bound.has(name) || declaredGlobal.has(name))) {
            called.add(name);
        }
    }
    return called;
}

export function analyzeWorkflowRelationships(sourceText: string): WorkflowRelationshipInfo {
    const workflowNames = extractWorkflowDefinitionNames(sourceText);
    const callersByWorkflow: Record<string, string[]> = Object.fromEntries(
        workflowNames.map(name => [name, [] as string[]])
    );
    if (workflowNames.length === 0) {
        return {
            workflowNames,
            entryWorkflowNames: [],
            callersByWorkflow
        };
    }

    const lines = sourceText.split(/\r?\n/);
    const definitions: Array<{ name: string; defLine: number }> = [];
    let pendingDecorators: string[] = [];
    let decoratorParenDepth = 0;

    const clearPendingDecorators = (): void => {
        pendingDecorators = [];
        decoratorParenDepth = 0;
    };

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const trimmed = line.trim();

        if (pendingDecorators.length > 0 && decoratorParenDepth > 0) {
            decoratorParenDepth = Math.max(0, decoratorParenDepth + countParenDelta(line));
            continue;
        }

        if (trimmed.startsWith('@')) {
            pendingDecorators.push(trimmed);
            decoratorParenDepth = Math.max(0, countParenDelta(line));
            continue;
        }

        const defMatch = /^\s*def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
        if (defMatch) {
            const name = defMatch[1];
            if (pendingDecorators.length > 0 && hasWorkflowDecorator(pendingDecorators) && workflowNames.includes(name)) {
                definitions.push({ name, defLine: index });
            }
            clearPendingDecorators();
            continue;
        }

        if (trimmed === '' || trimmed.startsWith('#')) {
            if (trimmed === '') {
                clearPendingDecorators();
            }
            continue;
        }

        clearPendingDecorators();
    }

    // Who calls whom, as the runtime counts it: a bare `name(...)` in the
    // unit's own block (not `obj.name(...)`, not a name the unit binds
    // itself), or in a plain function of the file the unit calls, followed as
    // far as it goes. A call at the top of the module makes no caller.
    const blanked = blankCommentsAndStrings(sourceText).split(/\r?\n/);
    const wanted = new Set(workflowNames);
    const plain = new Map<string, number>();
    blanked.forEach((line, index) => {
        const match = /^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
        if (match && !wanted.has(match[1]) && !plain.has(match[1])) {
            plain.set(match[1], index);
        }
    });
    const callsMemo = new Map<string, Set<string>>();
    const callsOf = (name: string): Set<string> => {
        let calls = callsMemo.get(name);
        if (!calls) {
            const line = plain.get(name);
            calls = line === undefined ? new Set() : namesCalledIn(blanked, line);
            callsMemo.set(name, calls);
        }
        return calls;
    };
    for (const caller of definitions) {
        const seen = new Set<string>();
        const pending = [...namesCalledIn(blanked, caller.defLine)];
        while (pending.length > 0) {
            const callee = pending.pop()!;
            if (seen.has(callee)) {
                continue;
            }
            seen.add(callee);
            if (wanted.has(callee)) {
                if (callee !== caller.name && !callersByWorkflow[callee].includes(caller.name)) {
                    callersByWorkflow[callee].push(caller.name);
                }
            } else {
                pending.push(...callsOf(callee));
            }
        }
    }

    return {
        workflowNames,
        entryWorkflowNames: workflowNames.filter(name => (callersByWorkflow[name] ?? []).length === 0),
        callersByWorkflow
    };
}

/**
 * The unit a file opens on when none is asked for: its only entry
 * (`entryWorkflowNames`, the units no other of the file's calls), as a run of
 * the file takes it, else the one named as the file, else the first. A file
 * that writes a helper unit before the unit calling it opened on the helper,
 * and the run showed on a diagram of something else. With several entries a
 * run asks which: the diagram opens on the first in the file.
 */
export function pickDefaultWorkflowName(
    filePath: string,
    workflowNames: string[],
    entryWorkflowNames?: string[]
): string | undefined {
    if (workflowNames.length === 0) {
        return undefined;
    }

    const entries = (entryWorkflowNames ?? []).filter(name => workflowNames.includes(name));
    if (entries.length === 1) {
        return entries[0];
    }

    const baseName = path.basename(filePath, path.extname(filePath));
    const baseNameMatch = workflowNames.find(name => name === baseName);
    if (baseNameMatch) {
        return baseNameMatch;
    }

    return workflowNames[0];
}

export function buildViewerOverlayAstPathCandidates(args: Record<string, unknown> | undefined): string[] {
    if (!args) {
        return [];
    }
    const astPath = typeof args[WorkflowDiagramMetadata.AST_PATH] === 'string'
        ? (args[WorkflowDiagramMetadata.AST_PATH] as string)
        : undefined;
    if (!astPath) {
        return [];
    }

    const candidates: string[] = [];
    const sourcePathRaw = typeof args['wf:sourcePath'] === 'string'
        ? String(args['wf:sourcePath']).trim()
        : '';
    if (sourcePathRaw !== '') {
        candidates.push(`${sourcePathRaw}::${astPath}`);
        const resolved = path.resolve(sourcePathRaw);
        if (resolved !== sourcePathRaw) {
            candidates.push(`${resolved}::${astPath}`);
        }
    }
    candidates.push(astPath);
    return candidates;
}

export function buildViewerOverlaySignatureCandidates(entry: {
    fromEntity?: unknown;
    outPort?: unknown;
    toEntity?: unknown;
    inPort?: unknown;
}): string[] {
    const normalizeEndpoint = (value: unknown): string => {
        if (typeof value === 'string' && value.trim() !== '') {
            return value.trim();
        }
        return 'boundary';
    };

    const endpointAliases = (value: unknown): string[] => {
        const normalized = normalizeEndpoint(value);
        const aliases = new Set<string>([normalized]);
        if (normalized === 'WF') {
            aliases.add('boundary');
        }
        if (normalized === 'boundary') {
            aliases.add('WF');
        }
        return [...aliases];
    };

    const outPort = typeof entry.outPort === 'string' ? entry.outPort : undefined;
    const inPort = typeof entry.inPort === 'string' ? entry.inPort : undefined;
    if (!outPort || !inPort) {
        return [];
    }

    const candidates: string[] = [];
    for (const fromEntity of endpointAliases(entry.fromEntity)) {
        for (const toEntity of endpointAliases(entry.toEntity)) {
            candidates.push(`${fromEntity}|${outPort}|${toEntity}|${inPort}`);
            // Older run overlays encode source-boundary edges as
            // `${boundaryPort}.Out --> target.inPort` instead of `WF.${boundaryPort}`.
            // We have to accept that legacy shape here because the persisted overlay
            // format does not carry a stronger boundary discriminator.
            if ((fromEntity === 'WF' || fromEntity === 'boundary') && outPort !== 'Out') {
                candidates.push(`${outPort}|Out|${toEntity}|${inPort}`);
            }
        }
    }
    return candidates;
}

export function buildViewerOverlayNodeIdentityCandidates(args: Record<string, unknown> | undefined): string[] {
    if (!args) {
        return [];
    }

    const candidates: string[] = [];
    const seen = new Set<string>();
    const add = (value: unknown): void => {
        if (typeof value !== 'string') {
            return;
        }
        const normalized = value.trim();
        if (normalized === '' || seen.has(normalized)) {
            return;
        }
        seen.add(normalized);
        candidates.push(normalized);
    };

    add(args['wf:entityInstanceName']);
    add(args[WorkflowDiagramMetadata.ENTITY_TYPE]);
    add(args[WorkflowDiagramMetadata.ENTITY_NAME]);
    return candidates;
}

export function resolveViewerOverlayActiveEntityName(
    active: Array<{ entityInstanceName?: string; entityInstancePath?: string[] }> | { entityInstanceName?: string; entityInstancePath?: string[] } | undefined,
    workflowName: string,
    navigationTrail: Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string }> = []
): string | undefined {
    if (Array.isArray(active)) {
        for (const entry of active) {
            const resolved = resolveSingleActiveEntity(entry, workflowName, navigationTrail);
            if (resolved) {
                return resolved;
            }
        }
        return undefined;
    }
    return resolveSingleActiveEntity(active, workflowName, navigationTrail);
}

export function resolveSingleActiveEntity(
    active: { entityInstanceName?: string; entityInstancePath?: string[] } | undefined,
    workflowName: string,
    navigationTrail: Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string }> = []
): string | undefined {
    const fallback = typeof active?.entityInstanceName === 'string'
        ? active.entityInstanceName.trim()
        : undefined;
    const activePath = Array.isArray(active?.entityInstancePath)
        ? active.entityInstancePath
            .map(part => typeof part === 'string' ? part.trim() : '')
            .filter((part): part is string => part !== '')
        : [];
    if (activePath.length === 0) {
        return fallback;
    }

    const resolveByInstancePath = (currentInstancePath: string[]): string | undefined => {
        if (currentInstancePath.length === 0 || currentInstancePath.length > activePath.length) {
            return undefined;
        }
        if (!currentInstancePath.every((part, index) => part === activePath[index])) {
            return undefined;
        }
        if (currentInstancePath.length < activePath.length) {
            return activePath[currentInstancePath.length];
        }
        return activePath[activePath.length - 1] ?? fallback;
    };

    const currentInstancePath = navigationTrail
        .map(entry => typeof entry.workflowInstanceName === 'string' ? entry.workflowInstanceName.trim() : '')
        .filter((name): name is string => name !== '');
    const instanceResolved = resolveByInstancePath(currentInstancePath);
    if (instanceResolved) {
        return instanceResolved;
    }

    const currentWorkflowPath = navigationTrail
        .map(entry => entry.workflowName.trim())
        .filter(name => name !== '');
    if (workflowName.trim() !== '' && currentWorkflowPath[currentWorkflowPath.length - 1] !== workflowName.trim()) {
        currentWorkflowPath.push(workflowName.trim());
    }

    let matchedPrefixLength = 0;
    for (let start = 0; start < currentWorkflowPath.length; start++) {
        const suffix = currentWorkflowPath.slice(start);
        if (suffix.length === 0 || suffix.length > activePath.length) {
            continue;
        }
        if (suffix.every((part, index) => part === activePath[index])) {
            matchedPrefixLength = suffix.length;
            break;
        }
    }

    if (matchedPrefixLength < activePath.length) {
        return activePath[matchedPrefixLength];
    }
    return activePath[activePath.length - 1] ?? fallback;
}

export function normalizeWorkflowReferenceName(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed === '') {
        return undefined;
    }
    return unqualifiedName(trimmed).trim() || undefined;
}
