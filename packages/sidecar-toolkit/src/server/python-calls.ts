// Who calls whom in a Python file, read from its text as the runtime counts
// it (the runtime's own entry scan): a bare `name(...)` in a
// definition's own block, not `obj.name(...)`, and not a name bound in the
// scope the call is made in or in a function around it. The diagram opens on the unit a run of the file takes, so the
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

/** A statement of a block, as one line however many it spans, at the indent of its first. */
interface Logical {
    indent: number;
    text: string;
}

/**
 * The names a part of a statement binds for itself alone, each over the
 * stretch of text it binds in: a comprehension's targets in its brackets
 * (but for the first iterable, read outside), a lambda's parameters in its
 * body. A call by such a name there calls what it binds, not the module's.
 */
interface ExpressionScope {
    kind: 'comprehension' | 'lambda';
    names: Set<string>;
    from: number;
    to: number;
    /** A comprehension's first iterable, read in the scope around it. */
    except?: [number, number];
}

function expressionScopes(text: string): ExpressionScope[] {
    const scopes: ExpressionScope[] = [];
    const depthAt: number[] = [];
    const closeOf = new Map<number, number>();
    const stack: number[] = [];
    let depth = 0;
    for (let at = 0; at < text.length; at += 1) {
        const ch = text[at];
        if ('([{'.includes(ch)) {
            depthAt.push(depth);
            depth += 1;
            stack.push(at);
        } else if (')]}'.includes(ch)) {
            depth = Math.max(0, depth - 1);
            depthAt.push(depth);
            const open = stack.pop();
            if (open !== undefined) {
                closeOf.set(open, at);
            }
        } else {
            depthAt.push(depth);
        }
    }
    const keywordAt = (at: number, word: string): boolean =>
        text.startsWith(word, at) && !/[\w.]/.test(text[at - 1] ?? ' ') && !/\w/.test(text[at + word.length] ?? ' ');
    // A comprehension: a bracket whose own level holds a `for`.
    for (const [open, close] of closeOf) {
        const level = depthAt[open] + 1;
        const fors: number[] = [];
        const marks: Array<{ at: number; word: string }> = [];
        for (let at = open + 1; at < close; at += 1) {
            if (depthAt[at] !== level) {
                continue;
            }
            for (const word of ['for', 'in', 'if']) {
                if (keywordAt(at, word)) {
                    marks.push({ at, word });
                    if (word === 'for') {
                        fors.push(at);
                    }
                }
            }
        }
        if (fors.length === 0) {
            continue;
        }
        const names = new Set<string>();
        let firstIterable: [number, number] | undefined;
        fors.forEach((at, index) => {
            const inMark = marks.find(mark => mark.word === 'in' && mark.at > at);
            if (!inMark) {
                return;
            }
            targetNames(text.slice(at + 3, inMark.at)).forEach(name => names.add(name));
            if (index === 0) {
                const next = marks.find(mark => mark.at > inMark.at && mark.word !== 'in');
                firstIterable = [inMark.at + 2, next ? next.at : close];
            }
        });
        scopes.push({ kind: 'comprehension', names, from: open, to: close, except: firstIterable });
    }
    // A lambda: its parameters, in its body, which ends at a comma or a
    // closing bracket of its own level, at a comprehension's `for`, or at
    // the `;` ending its statement.
    for (const match of text.matchAll(/(?<![\w.])lambda\b/g)) {
        const at = match.index!;
        const level = depthAt[at] ?? 0;
        let colon = at + 6;
        while (colon < text.length && !(text[colon] === ':' && depthAt[colon] === level)) {
            colon += 1;
        }
        let end = colon + 1;
        while (
            end < text.length &&
            !(depthAt[end] < level) &&
            !(depthAt[end] === level && (text[end] === ',' || ')]}'.includes(text[end]) || keywordAt(end, 'for'))) &&
            text[end] !== ';'
        ) {
            end += 1;
        }
        scopes.push({ kind: 'lambda', names: new Set(parameterNames(text.slice(at + 6, colon))), from: colon, to: end });
    }
    return scopes;
}

/**
 * The module names `text` calls, into `called`: read in a scope where
 * `shadow` is bound, and inside a comprehension or a lambda of it where
 * `inner` is (in a class's body, not the class's own names).
 */
function collectCalls(text: string, shadow: ReadonlySet<string>, inner: ReadonlySet<string>, called: Set<string>): void {
    const local = expressionScopes(text);
    for (const match of text.matchAll(/(?<![\w.])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
        const name = match[1];
        const at = match.index!;
        if (KEYWORDS.has(name)) {
            continue;
        }
        const around = local.filter(scope =>
            at > scope.from && at < scope.to && !(scope.except && at >= scope.except[0] && at < scope.except[1]));
        const hidden = around.length === 0
            ? shadow.has(name)
            : inner.has(name) || around.some(scope => scope.names.has(name));
        if (!hidden) {
            called.add(name);
        }
    }
}

/** The index of the bracket closing the one at `open`, or -1. */
function closingBracket(text: string, open: number): number {
    let depth = 0;
    for (let at = open; at < text.length; at += 1) {
        if ('([{'.includes(text[at])) {
            depth += 1;
        } else if (')]}'.includes(text[at])) {
            depth -= 1;
            if (depth === 0) {
                return at;
            }
        }
    }
    return -1;
}

/**
 * The calls of one scope, a function's (`params` bound) or a class's body,
 * of its `statements`, and of the scopes in it. A name bound in a scope hides
 * a module name there and in the functions inside it, not around it; a
 * class's own names do not reach its methods; `global` makes a name the
 * module's in its scope. A nested definition's decorators, defaults and bases
 * are read in the scope it is defined in, its block in its own.
 */
function scanScope(
    kind: 'function' | 'class',
    params: string[],
    statements: Logical[],
    inherited: ReadonlySet<string>,
    called: Set<string>
): void {
    const own: string[] = [];
    const readHere: string[] = [];
    const nested: Array<{ kind: 'function' | 'class'; params: string[]; block: Logical[] }> = [];
    const bound = new Set<string>(params);
    for (let index = 0; index < statements.length; index += 1) {
        const { indent, text } = statements[index];
        const trimmed = text.trim();
        if (trimmed.startsWith('@')) {
            readHere.push(trimmed.slice(1));
            continue;
        }
        const definition = /^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
        if (!definition) {
            own.push(trimmed);
            continue;
        }
        bound.add(definition[2]);
        const colon = headerColon(trimmed);
        const header = colon >= 0 ? trimmed.slice(0, colon) : trimmed;
        const open = header.indexOf('(');
        const close = open >= 0 ? closingBracket(header, open) : -1;
        const inParens = close > open ? header.slice(open + 1, close) : '';
        // Defaults, annotations and bases are read where the definition is.
        readHere.push(inParens, close >= 0 ? header.slice(close + 1) : '');
        const block: Logical[] = [];
        const inline = colon >= 0 ? trimmed.slice(colon + 1) : '';
        if (inline.trim() !== '') {
            block.push({ indent: indent + 1, text: inline });
        }
        let next = index + 1;
        for (; next < statements.length && statements[next].indent > indent; next += 1) {
            block.push(statements[next]);
        }
        index = next - 1;
        const isClass = definition[1] === 'class';
        nested.push({ kind: isClass ? 'class' : 'function', params: isClass ? [] : parameterNames(inParens), block });
    }

    const declaredGlobal = new Set<string>();
    for (const text of own) {
        bindStatement(text, bound);
        const loop = /^(?:async\s+)?for\s+(.+?)\s+in\b/s.exec(text);
        if (loop) {
            targetNames(loop[1]).forEach(name => bound.add(name));
        }
        for (const match of text.matchAll(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
            bound.add(match[1]);
        }
        // `:=` binds in the function around a comprehension, so here; not
        // in a lambda, which is a function of its own.
        const lambdas = expressionScopes(text).filter(scope => scope.kind === 'lambda');
        for (const match of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:=/g)) {
            if (!lambdas.some(scope => match.index! > scope.from && match.index! < scope.to)) {
                bound.add(match[1]);
            }
        }
        for (const match of text.matchAll(/(?:^|;)\s*import\s+([^;]+)/g)) {
            match[1].split(',').forEach(each => bound.add(each.trim().split(/\s+as\s+/).pop()!.split('.')[0]));
        }
        for (const match of text.matchAll(/(?:^|;)\s*from\s+\S+\s+import\s+(\([^)]*\)|[^;]+)/g)) {
            match[1].replace(/[()]/g, ' ').split(',').map(each => each.trim().split(/\s+/).pop() ?? '')
                .filter(Boolean).forEach(name => bound.add(name));
        }
        // `global` makes a name the module's; `nonlocal` an enclosing function's, still bound.
        for (const match of text.matchAll(/(?:^|;)\s*global\s+([^;]+)/g)) {
            match[1].split(',').forEach(name => declaredGlobal.add(name.trim()));
        }
        for (const match of text.matchAll(/(?:^|;)\s*nonlocal\s+([^;]+)/g)) {
            match[1].split(',').forEach(name => bound.add(name.trim()));
        }
    }
    const shadow = new Set<string>([...inherited, ...bound]);
    declaredGlobal.forEach(name => shadow.delete(name));
    // A comprehension or a lambda in a class's body is a scope of its own,
    // which the class's names do not reach, as they do not reach a method.
    const inner = kind === 'class' ? inherited : shadow;
    for (const text of [...own, ...readHere]) {
        collectCalls(text, shadow, inner, called);
    }
    const forNested = kind === 'class' ? inherited : shadow;
    for (const scope of nested) {
        scanScope(scope.kind, scope.params, scope.block, forNested, called);
    }
}

/**
 * The module names called when the definition whose header is at
 * `headerLine` of the blanked `lines` runs: `name(...)` in its block (its own
 * decorators, defaults and bases run once, as the module is read), not
 * `obj.name(...)`, and not a name bound in the scope the call is made in or
 * in a function around it (a parameter, a local, an import, a loop, `with`,
 * `except` or `case` name, a nested definition; a comprehension's or a
 * lambda's own name inside it), unless declared `global` there.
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
    const block: Logical[] = [];
    depth = 0;
    let continued = false;
    for (let end = last + 1; end < lines.length; end += 1) {
        const line = lines[end];
        const startsStatement = depth === 0 && !continued;
        if (startsStatement && line.trim() !== '' && indentOf(line) <= indent) {
            break;
        }
        const text = line.replace(/\\\s*$/, ' ');
        if (startsStatement) {
            if (line.trim() !== '') {
                block.push({ indent: indentOf(line), text });
            }
        } else if (block.length > 0) {
            block[block.length - 1].text += ` ${text}`;
        }
        depth = Math.max(0, depth + bracketDelta(line));
        continued = /\\\s*$/.test(line);
    }
    const headerText = lines.slice(headerLine, last + 1).join(' ').replace(/\\\s*/g, ' ').trim();
    const isClass = /^class\b/.test(headerText);
    const colon = headerColon(headerText);
    const signature = colon >= 0 ? headerText.slice(0, colon) : headerText;
    const open = signature.indexOf('(');
    const close = open >= 0 ? closingBracket(signature, open) : -1;
    const params = !isClass && close > open ? parameterNames(signature.slice(open + 1, close)) : [];
    // A one-line definition has its block after the header's colon.
    const inline = colon >= 0 ? headerText.slice(colon + 1) : '';
    if (inline.trim() !== '') {
        block.unshift({ indent: indent + 1, text: inline });
    }
    const called = new Set<string>();
    scanScope(isClass ? 'class' : 'function', params, block, new Set(), called);
    return called;
}

/**
 * The statements run at the module's top, by their first line: its own, and
 * those in the blocks of an `if`, `try`, `with` or loop there (a definition
 * guarded by a version or an import check is still the module's), not in a
 * definition's.
 */
function moduleStatements(lines: string[]): Array<{ line: number; indent: number }> {
    const found: Array<{ line: number; indent: number }> = [];
    const blocks: Array<{ indent: number; guard: boolean }> = [];
    let depth = 0;
    let continued = false;
    lines.forEach((line, index) => {
        const startsStatement = depth === 0 && !continued;
        depth = Math.max(0, depth + bracketDelta(line));
        continued = /\\\s*$/.test(line);
        if (!startsStatement || line.trim() === '') {
            return;
        }
        const indent = indentOf(line);
        while (blocks.length > 0 && blocks[blocks.length - 1].indent >= indent) {
            blocks.pop();
        }
        const text = line.trim();
        if (blocks.every(block => block.guard)) {
            found.push({ line: index, indent });
        }
        if (COMPOUND.test(text)) {
            blocks.push({ indent, guard: !/^(?:async\s+)?(?:def|class)\b/.test(text) });
        }
    });
    return found;
}

/**
 * The file's top-level definitions by name, the last of a name winning as at
 * runtime, each with its header line, and whether a `@workflow`-like
 * decorator (`isUnit`) marks it. A definition under an `if`, `try` or `with`
 * at the module's top is the module's too.
 */
export function topLevelDefinitions(
    lines: string[],
    isUnit: (decorators: string[]) => boolean
): Map<string, { line: number; unit: boolean }> {
    const found = new Map<string, { line: number; unit: boolean }>();
    for (const { line: index, indent } of moduleStatements(lines)) {
        const match = /^(?:async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(lines[index].trim());
        if (!match) {
            continue;
        }
        // Its decorators: the lines above it, at its indent, back to the first
        // that is no decorator's (a decorator's own lines run deeper, or close a bracket).
        const decorators: string[] = [];
        for (let above = index - 1; above >= 0; above -= 1) {
            const text = lines[above];
            if (text.trim().startsWith('@') && indentOf(text) === indent) {
                decorators.unshift(text.trim());
            } else if (text.trim() === '' || !(indentOf(text) > indent || /^\s*[)\]}]/.test(text))) {
                break;
            }
        }
        found.set(match[1], { line: index, unit: decorators.length > 0 && isUnit(decorators) });
    }
    return found;
}

/**
 * The names the module gives another name at its top (`short = helper`), as
 * written: a call to `short` calls `helper`, until `short` is bound again.
 */
export function moduleAliases(lines: string[]): Map<string, string> {
    const aliases = new Map<string, string>();
    for (const { line } of moduleStatements(lines)) {
        const text = lines[line].trim();
        const rebound = new Set<string>();
        const definition = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
        if (definition) {
            rebound.add(definition[1]);
        } else if (/^(?:import|from)\b/.test(text)) {
            for (const match of text.matchAll(/(?:\bimport\s+|,\s*)([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?/g)) {
                rebound.add(match[2] ?? match[1].split('.')[0]);
            }
        } else {
            bindStatement(text, rebound);
            const loop = /^(?:async\s+)?for\s+(.+?)\s+in\b/.exec(text);
            if (loop) {
                targetNames(loop[1]).forEach(name => rebound.add(name));
            }
        }
        rebound.forEach(name => aliases.delete(name));
        const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(text);
        if (match && !KEYWORDS.has(match[2])) {
            aliases.set(match[1], match[2]);
        }
    }
    return aliases;
}
