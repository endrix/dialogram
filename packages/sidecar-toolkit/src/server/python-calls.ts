// Who calls whom in a Python file, read from its text as the runtime counts
// it (the runtime's own entry scan): a bare `name(...)` in a
// definition's own block, not `obj.name(...)`, and not a name the definition
// binds itself. The diagram opens on the unit a run of the file takes, so the
// two must agree; `default-entry-workflow.test.ts` holds them to the
// runtime's answers.
//
// Text, not a parse: a tokenizer for comments and strings, then statements
// read by their brackets. What it cannot see (a name bound by `exec`, a call
// through `globals()`) the runtime's AST walk does not see either.

/**
 * The text with its comments and strings blanked, every line kept where it
 * was: an f-string keeps the code of its replacement fields, which the
 * runtime reads as code.
 */
export function blankCommentsAndStrings(text: string): string {
    const out: string[] = [];
    const blank = (ch: string): string => (ch === '\n' || ch === '\r' ? ch : ' ');
    const n = text.length;
    let i = 0;
    while (i < n) {
        const ch = text[i];
        if (ch === '#') {
            while (i < n && text[i] !== '\n') {
                out.push(blank(text[i]));
                i += 1;
            }
            continue;
        }
        // A quote opens a string wherever it is (`return'x'`); a prefix letter only
        // where it starts a word, not as the end of a name.
        const found = /^[rRbBuUfF]{0,2}(?=["'])/.exec(text.slice(i, i + 3));
        const prefix = found && (found[0] === '' || i === 0 || !/\w/.test(text[i - 1])) ? found : null;
        if (!prefix) {
            out.push(ch);
            i += 1;
            continue;
        }
        const start = i + prefix[0].length;
        const quote = text[start];
        const delim = text.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
        const formatted = /f/i.test(prefix[0]);
        out.push(' '.repeat(prefix[0].length + delim.length));
        i = start + delim.length;
        while (i < n) {
            const c = text[i];
            if (delim.length === 1 && c === '\n') {
                break;
            }
            if (text.startsWith(delim, i)) {
                out.push(' '.repeat(delim.length));
                i += delim.length;
                break;
            }
            if (c === '\\') {
                // Raw or not, a backslash keeps the next character from closing the string.
                out.push(' ', i + 1 < n ? blank(text[i + 1]) : '');
                i += 2;
                continue;
            }
            if (formatted && c === '{') {
                if (text[i + 1] === '{') {
                    out.push('  ');
                    i += 2;
                    continue;
                }
                // A replacement field: its expression is code.
                out.push(' ');
                i += 1;
                let depth = 1;
                while (i < n && depth > 0 && !(delim.length === 1 && text[i] === '\n') && !text.startsWith(delim, i)) {
                    const d = text[i];
                    depth += d === '{' ? 1 : d === '}' ? -1 : 0;
                    out.push(depth === 0 ? ' ' : d);
                    i += 1;
                }
                continue;
            }
            out.push(blank(c));
            i += 1;
        }
    }
    return out.join('');
}

const KEYWORDS = new Set([
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class', 'continue', 'def',
    'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda',
    'match', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'
]);

/**
 * Statements whose header ends at a colon, a block or a simple statement after
 * it. `match` and `case` are such only as keywords: `match = ...` assigns.
 */
const COMPOUND = /^(?:(?:async\s+)?(?:if|elif|else|while|for|with|try|except|finally|def|class)\b|(?:match|case)\b(?!\s*[=:.,)\]]|\s*[-+*/%@&|^<>]=))/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The net change in bracket depth over `text`, of `(`, `[` and `{` alike. */
function bracketDelta(text: string): number {
    let delta = 0;
    for (const ch of text) {
        if (ch === '(' || ch === '[' || ch === '{') {
            delta += 1;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            delta -= 1;
        }
    }
    return delta;
}

/** `text` cut at each `separator` outside brackets. */
function splitTopLevel(text: string, separator: (text: string, at: number) => number): string[] {
    const parts: string[] = [];
    let depth = 0;
    let from = 0;
    for (let at = 0; at < text.length; at += 1) {
        const ch = text[at];
        if (ch === '(' || ch === '[' || ch === '{') {
            depth += 1;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            depth -= 1;
        } else if (depth === 0) {
            const width = separator(text, at);
            if (width > 0) {
                parts.push(text.slice(from, at));
                from = at + width;
                at += width - 1;
            }
        }
    }
    parts.push(text.slice(from));
    return parts;
}

const atChar = (ch: string) => (text: string, at: number): number => (text[at] === ch ? 1 : 0);

/** An assignment's `=`: not `==`, `!=`, `<=`, `>=`, `:=`, nor an augmented `+=`. */
const atAssign = (text: string, at: number): number =>
    text[at] === '=' && text[at + 1] !== '=' && !/[=!<>:+\-*/%@&|^]/.test(text[at - 1] ?? '') ? 1 : 0;

/** The header's colon of a compound statement: not a slice's, a dict's or a lambda's. */
function headerColon(statement: string): number {
    let depth = 0;
    let lambdas = 0;
    for (let at = 0; at < statement.length; at += 1) {
        const ch = statement[at];
        if (ch === '(' || ch === '[' || ch === '{') {
            depth += 1;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            depth -= 1;
        } else if (depth === 0 && /^lambda\b/.test(statement.slice(at)) && !/\w/.test(statement[at - 1] ?? '')) {
            lambdas += 1;
        } else if (depth === 0 && ch === ':' && statement[at + 1] !== '=') {
            if (lambdas > 0) {
                lambdas -= 1;
            } else {
                return at;
            }
        }
    }
    return -1;
}

/**
 * The names an assignment target binds: a bare name, or the names of a tuple
 * or list it unpacks; not `obj.name`, not `d[key]` (nor `key`).
 */
function targetNames(target: string): string[] {
    let text = target;
    // A subscript, `d[...]`, binds nothing: mark it, innermost first.
    for (let before = ''; before !== text;) {
        before = text;
        text = text.replace(/([\w)\]§])\s*\[[^[\]]*\]/g, '$1§');
    }
    const names: string[] = [];
    for (const match of text.matchAll(/(?<![\w.§])([A-Za-z_][A-Za-z0-9_]*)(?!\s*[.(§\w])/g)) {
        if (!KEYWORDS.has(match[1])) {
            names.push(match[1]);
        }
    }
    return names;
}

/** The names a parameter list binds: the name at the start of each of its parts. */
function parameterNames(list: string): string[] {
    const names: string[] = [];
    for (const part of splitTopLevel(list, atChar(','))) {
        const name = /^\s*\**\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(part);
        if (name) {
            names.push(name[1]);
        }
    }
    return names;
}

/** What one simple statement binds, into `bound`. */
function bindSimple(statement: string, bound: Set<string>): void {
    const text = statement.trim();
    const del = /^del\s+(.*)$/s.exec(text);
    if (del) {
        targetNames(del[1]).forEach(name => bound.add(name));
        return;
    }
    if (/^(?:return|yield|raise|assert|pass|break|continue|import|from|global|nonlocal|await)\b/.test(text)) {
        return;
    }
    const augmented = /^(.+?)\s*(?:\*\*|\/\/|>>|<<|[+\-*/%@&|^])=(?!=)/s.exec(text);
    if (augmented && !/[=]/.test(augmented[1])) {
        targetNames(augmented[1]).forEach(name => bound.add(name));
        return;
    }
    const parts = splitTopLevel(text, atAssign);
    const targets = parts.slice(0, -1);
    if (targets.length === 0) {
        // An annotation alone, `name: int`, binds the name.
        const annotated = /^([A-Za-z_][A-Za-z0-9_]*)\s*:(?!=)/.exec(text);
        if (annotated) {
            bound.add(annotated[1]);
        }
        return;
    }
    targets.forEach((target, index) => {
        const annotation = index === 0 && targets.length === 1 ? splitTopLevel(target, atChar(':')) : [target];
        targetNames(annotation[0]).forEach(name => bound.add(name));
    });
}

/** What a logical line binds by its statements (`;`-separated, a block after a header's colon). */
function bindStatement(line: string, bound: Set<string>): void {
    for (const statement of splitTopLevel(line, atChar(';'))) {
        const text = statement.trim();
        if (COMPOUND.test(text)) {
            const colon = headerColon(text);
            // A case pattern binds the names it captures: not a class's or a
            // value's (`Point(x=px)` binds px, `Color.RED` nothing), and not its guard.
            const pattern = /^case\b(.*)$/s.exec(colon >= 0 ? text.slice(0, colon) : text);
            if (pattern) {
                targetNames(pattern[1].replace(/\bif\b.*$/s, '').replace(/[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/g, ' '))
                    .forEach(name => bound.add(name));
            }
            if (colon >= 0 && text.slice(colon + 1).trim() !== '') {
                bindStatement(text.slice(colon + 1), bound);
            }
        } else if (text !== '') {
            bindSimple(text, bound);
        }
    }
}

/**
 * The module names called in the definition whose header is at `headerLine`
 * of the blanked `lines`: `name(...)` in its parameters' defaults or its
 * block, not `obj.name(...)`, and not a name it binds itself (a parameter, a
 * lambda's, a nested function's, an assignment or `del` target, a loop,
 * comprehension, `with`, `except` or `case` name, a nested definition, an
 * import), unless declared `global`.
 */
export function namesCalledIn(lines: string[], headerLine: number): Set<string> {
    const header = lines[headerLine];
    const indent = indentOf(header);
    // The header runs to the line its brackets close on.
    let depth = 0;
    let last = headerLine;
    for (; last < lines.length - 1; last += 1) {
        depth += bracketDelta(lines[last]);
        if (depth <= 0 && !/\\\s*$/.test(lines[last])) {
            break;
        }
    }
    // The block runs to the first statement no deeper than the header; a line
    // inside brackets, or after a backslash, continues the one before it.
    const logical: string[] = [];
    depth = 0;
    let continued = false;
    let end = last + 1;
    for (; end < lines.length; end += 1) {
        const line = lines[end];
        const startsStatement = depth === 0 && !continued;
        if (startsStatement && line.trim() !== '' && indentOf(line) <= indent) {
            break;
        }
        const text = line.replace(/\\\s*$/, ' ');
        if (startsStatement) {
            logical.push(text);
        } else {
            logical[logical.length - 1] = `${logical[logical.length - 1] ?? ''} ${text}`;
        }
        depth = Math.max(0, depth + bracketDelta(line));
        continued = /\\\s*$/.test(line);
    }
    const headerText = lines.slice(headerLine, last + 1).join(' ').replace(/\\\s*/g, ' ');
    const isClass = /^\s*class\b/.test(header);
    const open = headerText.indexOf('(');
    const colon = headerColon(headerText.trim());
    const trimmedHeader = headerText.trim();
    // A function's parameters bind; a class's bases are only called in.
    const afterOpen = open >= 0 ? headerText.slice(open + 1) : '';
    const signature = isClass ? '' : afterOpen;
    // A one-line definition has its block after the header's colon.
    const inline = colon >= 0 ? trimmedHeader.slice(colon + 1) : '';
    if (inline.trim() !== '') {
        logical.unshift(inline);
    }
    const body = logical.join('\n');

    const bound = new Set<string>(parameterNames(signature.slice(0, Math.max(0, signature.lastIndexOf(')')))));
    const declaredGlobal = new Set<string>();
    const add = (pattern: RegExp, read: (group: string) => string[]): void => {
        for (const match of body.matchAll(pattern)) {
            read(match[1]).forEach(name => bound.add(name));
        }
    };
    add(/\b(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/g, name => [name]);
    add(/\bfor\s+(.+?)\s+in\b/g, targetNames);
    add(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)/g, name => [name]);
    add(/([A-Za-z_][A-Za-z0-9_]*)\s*:=/g, name => [name]);
    add(/\blambda\b([^:]*):/g, parameterNames);
    // A nested function's or method's parameters, as the runtime walks the whole definition.
    for (const nested of body.matchAll(/\bdef\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/g)) {
        const from = nested.index! + nested[0].length;
        let level = 1;
        let to = from;
        while (to < body.length && level > 0) {
            level += '([{'.includes(body[to]) ? 1 : ')]}'.includes(body[to]) ? -1 : 0;
            to += 1;
        }
        parameterNames(body.slice(from, to - 1)).forEach(name => bound.add(name));
    }
    add(/(?:^|;)\s*import\s+([^;\n]+)/gm, names => names.split(',').map(each => each.trim().split(/\s+as\s+/).pop()!.split('.')[0]));
    add(/(?:^|;)\s*from\s+\S+\s+import\s+(\([^)]*\)|[^;\n]+)/gm, names =>
        names.replace(/[()]/g, ' ').split(',').map(each => each.trim().split(/\s+/).pop() ?? '').filter(Boolean));
    // `global` makes a name the module's; `nonlocal` an enclosing function's, still bound.
    for (const match of body.matchAll(/(?:^|;)\s*global\s+([^;\n]+)/gm)) {
        match[1].split(',').forEach(name => declaredGlobal.add(name.trim()));
    }
    logical.forEach(line => bindStatement(line, bound));

    const called = new Set<string>();
    for (const match of `${afterOpen}\n${body}`.matchAll(/(?<![\w.])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
        const name = match[1];
        if (!KEYWORDS.has(name) && (!bound.has(name) || declaredGlobal.has(name))) {
            called.add(name);
        }
    }
    return called;
}

/**
 * The file's top-level definitions by name, the last of a name winning as at
 * runtime, each with its header line, and whether a `@workflow`-like
 * decorator (`isUnit`) marks it.
 */
export function topLevelDefinitions(
    lines: string[],
    isUnit: (decorators: string[]) => boolean
): Map<string, { line: number; unit: boolean }> {
    const found = new Map<string, { line: number; unit: boolean }>();
    lines.forEach((line, index) => {
        const match = /^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
        if (!match) {
            return;
        }
        // Its decorators: the lines above it back to the first that is no decorator's.
        const decorators: string[] = [];
        for (let above = index - 1; above >= 0; above -= 1) {
            const text = lines[above];
            if (text.startsWith('@')) {
                decorators.unshift(text.trim());
            } else if (text.trim() === '' || !/^[\s)\]}]/.test(text)) {
                break;
            }
        }
        found.set(match[1], { line: index, unit: decorators.length > 0 && isUnit(decorators) });
    });
    return found;
}
