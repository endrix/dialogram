// A file that writes a helper unit before the unit calling it opened on the
// helper (the first), while a run of the file takes the entry: the run then
// showed on a diagram of something else. The default is now the unit named as
// the file, else the file's only entry, else the first.
import { describe, expect, it } from 'vitest';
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

    it('is the unit named as the file, before the entry', () => {
        expect(pickDefaultWorkflowName('/w/a_helper.py', ['a_helper', 'support'], ['support'])).toBe('a_helper');
    });

    it('is the first when the file has no entry or several, or none is told', () => {
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b', 'c'], ['b', 'c'])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'], [])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', ['a', 'b'], ['elsewhere'])).toBe('a');
        expect(pickDefaultWorkflowName('/w/demo.py', [], ['a'])).toBeUndefined();
    });
});
