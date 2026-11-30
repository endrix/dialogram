/**
 * A Python file that is a product's own: it imports one of the product's
 * packages and decorates something with one of its decorators.
 *
 * Both halves are needed. The decorator names alone are common words that
 * several libraries use (a `task`, a `module`, an `action`), and the import
 * alone also takes the files of token types, benches and scripts, which draw
 * nothing.
 *
 * The forms taken are `import pkg`, `import pkg.sub`, `import pkg as p`,
 * `from pkg import name`, `from pkg.sub import (a, b)` across lines, and
 * `from parent import pkg` for a dotted package. A decorator is taken bare
 * (`@name`, `@name(...)`), through a module (`@p.name`, `@pkg.sub.name`), or
 * under the name it was imported as (`from pkg import name as other`, then
 * `@other`).
 *
 * It is a pattern over the text, not a parse: an import or a decorator written
 * at the start of a line inside a string counts too. That costs a button on a
 * file that draws nothing, and nothing more. A relative import (`from .x
 * import name`) is not taken: it names a module of the file's own package,
 * which the pattern cannot tell from another's, and a product's own sources
 * import it by its name.
 */
import type { DiagramOpenabilityPredicate } from './diagram-openability.js';

export interface PythonSourceMarkerSpec {
    /** The packages whose import makes a file a candidate: `pkg`, or `pkg.sub`. */
    packages: readonly string[];
    /** The decorators that make a candidate the product's: `network`, `actor`. */
    decorators: readonly string[];
}

const IMPORT_STATEMENT = /^[ \t]*import[ \t]+([^\n#;]+)/gm;
const FROM_STATEMENT = /^[ \t]*from[ \t]+([A-Za-z_][\w.]*)[ \t]+import[ \t]*(?:\(([^)]*)\)|([^\n#;]*))/gm;
const DECORATOR = /^[ \t]*@[ \t]*(?:[A-Za-z_]\w*[ \t]*\.[ \t]*)*([A-Za-z_]\w*)(?=[ \t]*(?:\(|#|\r?$))/gm;

/** The names of an import list, each with what it is bound to: `a`, `b as c`. */
function importedNames(list: string): Array<{ name: string; boundTo: string }> {
    return list
        .replace(/#[^\n]*/g, '')
        .split(',')
        .map(part => part.trim().split(/\s+as\s+/))
        .filter(([name]) => name !== undefined && name !== '')
        .map(([name, alias]) => ({ name: name.trim(), boundTo: (alias ?? name).trim() }));
}

function isWithin(module: string, pkg: string): boolean {
    return module === pkg || module.startsWith(`${pkg}.`);
}

/** The predicate for files that import one of `packages` and use one of `decorators`. */
export function pythonDecoratorMarker(spec: PythonSourceMarkerSpec): DiagramOpenabilityPredicate {
    const packages = spec.packages.map(pkg => pkg.trim()).filter(pkg => pkg !== '');
    const decorators = new Set(spec.decorators.map(name => name.trim()).filter(name => name !== ''));
    return (text: string): boolean => {
        let imported = false;
        const names = new Set(decorators);

        for (const match of text.matchAll(IMPORT_STATEMENT)) {
            if (importedNames(match[1]).some(({ name }) => packages.some(pkg => isWithin(name, pkg)))) {
                imported = true;
            }
        }
        for (const match of text.matchAll(FROM_STATEMENT)) {
            const module = match[1];
            const list = importedNames(match[2] ?? match[3] ?? '');
            if (packages.some(pkg => isWithin(module, pkg))) {
                imported = true;
                // A decorator imported under another name is used under that one.
                for (const { name, boundTo } of list) {
                    if (decorators.has(name)) {
                        names.add(boundTo);
                    }
                }
                continue;
            }
            // `from parent import pkg`, for a package one level below `parent`.
            const below = packages
                .filter(pkg => pkg.startsWith(`${module}.`))
                .map(pkg => pkg.slice(module.length + 1))
                .filter(rest => !rest.includes('.'));
            if (below.length > 0 && list.some(({ name }) => below.includes(name))) {
                imported = true;
            }
        }
        if (!imported) {
            return false;
        }
        for (const match of text.matchAll(DECORATOR)) {
            if (names.has(match[1])) {
                return true;
            }
        }
        return false;
    };
}
