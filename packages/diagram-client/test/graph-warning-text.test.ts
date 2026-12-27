/**
 * What the warning chip claims, and what it must not.
 *
 * A graph that is incomplete and a graph that faithfully draws something faulty
 * are opposite situations, and the chip used to describe both as "Partial
 * graph". The wrong one sends a reader hunting for missing nodes rather than
 * reading the problem being reported — and that is the likelier case, since a
 * producer able to describe a fault precisely usually had no trouble drawing
 * it.
 */

import { describe, expect, it } from 'vitest';
import { graphWarningText } from '../src/navigation-ui';
import { graphErrorText } from '../src/graph-load-issue-overlay';

describe('the graph warning chip', () => {
    it('says "partial" when the graph really is', () => {
        expect(graphWarningText(['half the nodes are missing'], true)).toBe(
            'Partial graph: half the nodes are missing'
        );
    });

    it('does not, when the graph is whole and the subject has a fault', () => {
        // The message already says what is wrong and the chip already looks
        // like a warning, so a prefix claiming the picture is incomplete only
        // adds something untrue.
        expect(graphWarningText(['detected a cycle'], false)).toBe('detected a cycle');
    });

    it('counts the rest either way', () => {
        expect(graphWarningText(['one', 'two', 'three'], false)).toBe('one (+2 more)');
        expect(graphWarningText(['one', 'two'], true)).toBe('Partial graph: one (+1 more)');
    });

    it('still says something when there is no message to show', () => {
        // Reached when the producer reports an error it cannot describe. A
        // blank chip would be worse than a vague one.
        expect(graphWarningText([], false)).toBe(
            'Graph export completed with recoverable errors.'
        );
    });

    it('says where the fault is, as the producer gives it: the line in the file shown, the file and line in another', () => {
        const shown = 'file:///w/src/broken2.py';
        const fault = { message: 'SyntaxError: invalid syntax', file: '/w/src/broken2.py', line: 5, column: 5 };
        expect(graphWarningText([graphErrorText(fault, shown)], true)).toBe('Partial graph: SyntaxError: invalid syntax (line 5)');
        expect(graphErrorText({ message: 'SyntaxError: invalid syntax', line: 5 }, shown)).toBe('SyntaxError: invalid syntax (line 5)');
        expect(graphErrorText({ ...fault, file: '/w/src/pkg/a.py', line: 3 }, shown)).toBe('SyntaxError: invalid syntax (a.py, line 3)');
        expect(graphErrorText({ ...fault, file: 'file:///w/src/broken2.py' }, shown)).toBe('SyntaxError: invalid syntax (line 5)');
        // A Windows path and the URI VS Code makes of it are one file.
        expect(graphErrorText({ ...fault, file: 'C:\\w\\broken2.py' }, 'file:///c%3A/w/broken2.py')).toBe('SyntaxError: invalid syntax (line 5)');
        // No line, the message alone, as before.
        expect(graphErrorText({ message: 'detected a cycle', file: '/w/src/broken2.py' }, shown)).toBe('detected a cycle');
    });

    it('says the place once where the message already ends with it, as a syntax error\'s own text does', () => {
        const shown = 'file:///w/src/flow.py';
        // The file and the line, as Python words a SyntaxError raised at an import.
        expect(graphErrorText({ message: 'SyntaxError: invalid syntax (flow.py, line 5)', file: '/w/src/flow.py', line: 5 }, shown))
            .toBe('SyntaxError: invalid syntax (flow.py, line 5)');
        expect(graphErrorText({ message: 'SyntaxError: invalid syntax (a.py, line 3)', file: '/w/src/pkg/a.py', line: 3 }, shown))
            .toBe('SyntaxError: invalid syntax (a.py, line 3)');
        // The line alone.
        expect(graphErrorText({ message: 'bad indent (line 7)', file: '/w/src/flow.py', line: 7 }, shown)).toBe('bad indent (line 7)');
        // Neither: the place is added.
        expect(graphErrorText({ message: 'SyntaxError: invalid syntax', file: '/w/src/flow.py', line: 5 }, shown))
            .toBe('SyntaxError: invalid syntax (line 5)');
        // Another line in the message, or a line number inside a longer one, is no place of this fault.
        expect(graphErrorText({ message: 'unexpected indent (flow.py, line 4)', file: '/w/src/flow.py', line: 5 }, shown))
            .toBe('unexpected indent (flow.py, line 4) (line 5)');
        expect(graphErrorText({ message: 'invalid syntax (flow.py, line 15)', file: '/w/src/flow.py', line: 5 }, shown))
            .toBe('invalid syntax (flow.py, line 15) (line 5)');
    });

    it('says a line only where it is a line number, 1 or more', () => {
        const fault = { message: 'SyntaxError: invalid syntax', file: '/w/src/flow.py' };
        expect(graphErrorText({ ...fault, line: 0 }, 'file:///w/src/flow.py')).toBe('SyntaxError: invalid syntax');
        expect(graphErrorText({ ...fault, line: -1 }, 'file:///w/src/flow.py')).toBe('SyntaxError: invalid syntax');
        expect(graphErrorText({ ...fault, line: 2.5 }, 'file:///w/src/flow.py')).toBe('SyntaxError: invalid syntax');
        expect(graphErrorText({ ...fault, line: Number.NaN }, 'file:///w/src/flow.py')).toBe('SyntaxError: invalid syntax');
        expect(graphErrorText({ ...fault, line: 1 }, 'file:///w/src/flow.py')).toBe('SyntaxError: invalid syntax (line 1)');
    });
});
