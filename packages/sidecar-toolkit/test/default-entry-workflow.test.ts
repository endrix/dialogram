// A file that writes a helper unit before the unit calling it opened on the
// helper (the first), while a run of the file takes the entry: the run then
// showed on a diagram of something else. The default is now the file's only
// entry, else the unit named as the file, else the first.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { URI } from 'vscode-uri';
import { describe, expect, it } from 'vitest';
import { CliGraphModelSource } from '../src/server/cli-graph-model-source';
import { analyzeWorkflowRelationships, pickDefaultWorkflowName } from '../src/server/source-analysis';

const HELPER_FIRST = [
    '@workflow(inputs={"In": str}, outputs={"Out": str})',
    'def a_helper():',
    '    pass',
    '',
    '@workflow(inputs={"In": str}, outputs={"Out": str})',
    'def support():',
    '    h = a_helper()',
    ''
].join('\n');

describe('the unit a file opens on', () => {
    it('is the only entry, not the helper written first', () => {
        const info = analyzeWorkflowRelationships(HELPER_FIRST);
        expect(info.workflowNames).toEqual(['a_helper', 'support']);
        expect(pickDefaultWorkflowName('/w/demo.py', info.workflowNames, info.entryWorkflowNames)).toBe('support');
    });

    it('is the entry even in a file named as the helper, as a run takes it', () => {
        expect(pickDefaultWorkflowName('/w/a_helper.py', ['a_helper', 'support'], ['support'])).toBe('support');
    });

    it('is the unit named as the file among several entries', () => {
        expect(pickDefaultWorkflowName('/w/b.py', ['a', 'b'], ['a', 'b'])).toBe('b');
    });

    it('is, of several entries, the one named as the file, else the first by name, never a helper', () => {
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'c', 'b'], ['c', 'b'])).toBe('b');
        expect(pickDefaultWorkflowName('/w/a.py', ['a', 'c', 'b'], ['c', 'b'])).toBe('b');
        expect(pickDefaultWorkflowName('/w/c.py', ['a', 'c', 'b'], ['c', 'b'])).toBe('c');
    });

    it('is the first when the file has no entry, or none is told', () => {
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'], [])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'], ['elsewhere'])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', [], ['a'])).toBeUndefined();
    });
});

/** The entries the scan finds, which must be the units a run of the file takes (wfpy's `entry_workflows`). */
const entriesOf = (lines: string[]): string[] => analyzeWorkflowRelationships(lines.join('\n')).entryWorkflowNames;

describe('a unit calls another as the runtime counts it', () => {
    it('by a bare call in its own block, not an attribute call or code after it', () => {
        expect(entriesOf([
            '@workflow',
            'def a():',
            '    obj.b()',
            '',
            'def make():',
            '    return b()',
            '',
            'x = b()',
            '',
            '@workflow',
            'def b():',
            '    pass'
        ])).toEqual(['a', 'b']);
    });

    it('through a plain function of the file it calls, not from the top of the module', () => {
        expect(entriesOf([
            '@workflow',
            'def a_helper():',
            '    pass',
            '',
            'def _go():',
            '    return a_helper()',
            '',
            '@workflow',
            'def support():',
            '    _go()',
            '',
            "if __name__ == '__main__':",
            '    a_helper()'
        ])).toEqual(['support']);
    });

    it('not by a name it binds itself', () => {
        expect(entriesOf([
            '@workflow',
            'def alpha():',
            '    pass',
            '',
            '@workflow',
            'def beta(',
            '    alpha=None,',
            ') -> None:',
            '    alpha()',
            '    [gamma() for gamma in []]',
            '    with open(p) as delta:',
            '        delta()',
            '',
            '@workflow',
            'def gamma():',
            '    pass',
            '',
            '@workflow',
            'def delta():',
            '    pass'
        ])).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    });

    it('by a call written over several lines, past keyword arguments and strings of its names', () => {
        expect(entriesOf([
            '@workflow',
            'def helper():',
            '    pass',
            '',
            '@workflow',
            'def other():',
            '    pass',
            '',
            '@workflow',
            'def main():',
            '    h = helper(',
            '        other=1,',
            '    )',
            "    '''other()'''",
            '    other(',
            '    )'
        ])).toEqual(['main']);
    });
});

describe('the plan of a file opened with no unit named', () => {
    it('asks the runtime for the entry, not the helper written first', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'default-entry-'));
        try {
            const file = path.join(dir, 'demo.py');
            fs.writeFileSync(file, HELPER_FIRST);
            const plan = path.join(dir, 'plan.cjs');
            fs.writeFileSync(plan, "process.stdout.write(JSON.stringify({ version: '1', graph: { id: 'wf:' + process.argv.slice(2).join(' '), nodes: [], edges: [] } }));");
            const fallback: any = {
                analysis: { pickDefaultWorkflowName, analyzeWorkflowRelationships },
                attachDiagnostics: (d: unknown) => d
            };
            const src: any = new CliGraphModelSource({
                cliCommandDefault: 'runtime',
                cliGraphArgs: () => [],
                cliHierarchyArgs: () => []
            } as any, fallback);
            src.getCliInvocation = () => ({ cmd: process.execPath, argsPrefix: [plan] });
            const loaded = await src.getGraph(URI.file(file).toString(), { requestOptions: {} });
            expect(loaded.graph.id).toBe('wf:--workflow support');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

/**
 * Each case with the entries wfpy's own `entry_workflows` gives for it
 * (huawei-csl/wfpy#108), worked out by running it: the diagram must open on
 * the unit a run takes.
 */
const AS_THE_RUNTIME_COUNTS: Array<[string, string, string[]]> = [
    ["a triple quote in a comment", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    # don't \"\"\"\n    helper()\n    x = \"\"\"doc\"\"\"\n", ["main"]],
    ["a triple quote in a one-line string", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    s = '\"\"\"'\n    helper()\n", ["main"]],
    ["a subscript target", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    d[helper] = 1\n    helper()\n", ["main"]],
    ["an inline block after a colon", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    if helper: y = 1\n    helper()\n", ["main"]],
    ["a call in an f-string", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    print(f\"{helper()}\")\n", ["main"]],
    ["a call in a triple-quoted f-string", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    print(f\"\"\"a {helper()} b\"\"\")\n", ["main"]],
    ["a doubled brace in an f-string", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    print(f\"{{helper()}}\")\n", ["helper", "main"]],
    ["a continuation at column 0", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    x = 1 + \\\nhelper()\n", ["main"]],
    ["a bracket continued at column 0", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    x = (1 +\nhelper())\n", ["main"]],
    ["a lambda parameter", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    g = lambda helper: helper()\n", ["helper", "main"]],
    ["a chained assignment", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    a = helper = None\n    helper()\n", ["helper", "main"]],
    ["an augmented assignment", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    helper += 1\n    helper()\n", ["helper", "main"]],
    ["a multi-line from-import", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    from m import (\n        a,\n        helper,\n    )\n    helper()\n", ["helper", "main"]],
    ["a plain function defined twice", "@workflow\ndef helper():\n    pass\n\ndef _go():\n    pass\n\ndef _go():\n    helper()\n\n@workflow\ndef main():\n    _go()\n", ["main"]],
    ["del of the name", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    del helper\n    helper()\n", ["helper", "main"]],
    ["a dict literal key", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    d = {helper: 1}\n    helper()\n", ["main"]],
    ["an attribute target", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    self.helper = 1\n    helper()\n", ["main"]],
    ["a tuple target", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    (a, helper) = 1, 2\n    helper()\n", ["helper", "main"]],
    ["a keyword argument on its own line", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    x = f(\n        helper=1,\n    )\n    helper()\n", ["main"]],
    ["a comparison is no assignment", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    ok = a == helper\n    helper()\n", ["main"]],
    ["an annotated assignment", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    helper: int = 1\n    helper()\n", ["helper", "main"]],
    ["a raw string ending in backslashes", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    s = r'a\\\\'\n    helper()\n", ["main"]],
    ["an escaped quote in a string", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    s = 'it\\'s'\n    helper()\n", ["main"]],
    ["a nested function's parameter", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    def inner(helper):\n        return helper()\n", ["helper", "main"]],
    ["a method parameter of a class inside", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    class K:\n        def m(self, helper):\n            return helper()\n", ["helper", "main"]],
    ["a string right after a keyword", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    return'x(' if helper() else 1\n", ["main"]],
    ["a name an inner function binds nonlocal", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    def inner():\n        nonlocal helper\n        helper = 1\n    helper()\n", ["main"]],
    ["a name a case pattern captures", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    match x:\n        case helper:\n            helper()\n", ["helper", "main"]],
    ["a class pattern's keyword is no capture", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    match x:\n        case Point(helper=1):\n            helper()\n", ["main"]],
    ["a guard is no capture", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    match x:\n        case [a] if helper():\n            pass\n", ["main"]],
    ["match as a variable", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    match = helper()\n", ["main"]],
    ["a comprehension's own name, beside a call of the module's", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(items=()):\n    helper()\n    names = [helper for helper in items]\n", ["main"]],
    ["a call by a comprehension's own name", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(fs=()):\n    [helper() for helper in fs]\n", ["helper","main"]],
    ["a comprehension's first iterable is read outside it", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    [x for helper in helper() for x in helper]\n", ["main"]],
    ["a lambda's parameter, beside a call of the module's", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(xs=()):\n    helper()\n    sorted(xs, key=lambda helper: helper)\n", ["main"]],
    ["a nested function's parameter, beside a call of the module's", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    helper()\n\n    def inner(helper):\n        helper()\n", ["main"]],
    ["a name bound in the function is bound in a function inside it", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(helper=None):\n    def inner():\n        helper()\n", ["helper","main"]],
    ["global in a nested function", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(helper=None):\n    helper()\n\n    def f():\n        global helper\n", ["helper","main"]],
    ["a class's own name does not reach its method", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    class K:\n        helper = None\n\n        def run(self):\n            helper()\n", ["main"]],
    ["a call in the class body itself", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    class K:\n        helper = None\n        x = helper()\n", ["helper","main"]],
    ["a decorator argument and a default run at import", "def spec_of(x):\n    return {}\n\n@workflow\ndef other():\n    pass\n\n@workflow(inputs=spec_of(other()))\ndef main(cfg=other()):\n    pass\n", ["other","main"]],
    ["a nested function's default is read in the function", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    def inner(x=helper()):\n        pass\n", ["main"]],
    ["a name the module gives a unit", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    short()\n\nshort = helper\n", ["main"]],
    ["a function defined under try", "@workflow\ndef helper():\n    pass\n\ntry:\n    def _go():\n        return helper()\nexcept ImportError:\n    pass\n\n@workflow\ndef support():\n    _go()\n", ["support"]],
    ["a function defined under if", "@workflow\ndef helper():\n    pass\n\nif True:\n    def _go():\n        return helper()\n\n@workflow\ndef support():\n    _go()\n", ["support"]],
    ["a walrus in a comprehension binds in the function", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main(xs=()):\n    [(helper := x) for x in xs]\n    helper()\n", ["helper","main"]],
    ["a lambda's parameter ends at its statement's semicolon", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    f = lambda helper: 1; helper()\n", ["main"]],
    ["a class's own name does not reach a comprehension in its body", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    class K:\n        helper = None\n        xs = [helper() for _ in range(3)]\n", ["main"]],
    ["a class's own name does not reach a lambda in its body", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    class K:\n        helper = None\n        f = lambda: helper()\n", ["main"]],
    ["an alias rebound at the module's top", "@workflow\ndef helper():\n    pass\n\ndef make():\n    return None\n\n@workflow\ndef main():\n    short()\n\nshort = helper\nshort = make()\n", ["helper","main"]],
    ["a walrus in a lambda binds in the lambda", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    f = lambda: (helper := 1)\n    helper()\n", ["main"]],
    ["a function defined in a loop at the module's top", "@workflow\ndef helper():\n    pass\n\nwhile True:\n    def _go():\n        return helper()\n    break\n\n@workflow\ndef support():\n    _go()\n", ["support"]],
    ["a function defined in a loop's else", "@workflow\ndef helper():\n    pass\n\nfor _ in ():\n    pass\nelse:\n    def _go():\n        return helper()\n\n@workflow\ndef support():\n    _go()\n", ["support"]],
    ["a nested function's return annotation with brackets", "@workflow\ndef helper():\n    pass\n\n@workflow\ndef main():\n    def inner(a) -> T(x, helper):\n        return helper()\n", ["main"]]
];

describe('the entries, as the runtime finds them', () => {
    it.each(AS_THE_RUNTIME_COUNTS)('%s', (_case, source, entries) => {
        expect(analyzeWorkflowRelationships(source).entryWorkflowNames).toEqual(entries);
    });
});
