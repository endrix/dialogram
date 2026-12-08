// A file that writes a helper unit before the unit calling it opened on the
// helper (the first), while a run of the file takes the entry: the run then
// showed on a diagram of something else. The default is now the unit named as
// the file, else the file's only entry, else the first.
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

    it('is the first when the file has no entry or several, or none is told', () => {
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b', 'c'], ['b', 'c'])).toBe('a');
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
