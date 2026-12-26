/**
 * A product's line, in each of the four answers of `cliResumeHow`, is written as one line of the run's output: an escape sequence of a
 * terminal goes whole (a CSI, `ESC [` or U+009B, its parameter and
 * intermediate bytes and its final byte; an OSC, `ESC ]` or U+009D, up to its
 * BEL, `ESC \` or U+009C), and every other control character, the
 * bidirectional controls among them (U+061C, U+200E, U+200F, U+202A to
 * U+202E, U+2066 to U+2069), is a space. Of a sequence that is not whole (a
 * CSI with no final byte, an OSC with no end) only its introducer goes, as a
 * space, and what follows it is kept as text.
 */
import { describe, expect, it } from 'vitest';
import { productResumeHow } from '../src/resume-at-step';

const SEAMS: Array<[string, (line: string) => string | undefined]> = [
    ['an answer at a step', line => productResumeHow('/r', { step: 3 }, () => ({ resume: 'at-step', step: 1, line })).line],
    ['an answer from the start', line => productResumeHow('/r', { noStep: 'no-trace' }, () => ({ resume: 'from-start', line })).line],
    ['an answer by the tool', line => productResumeHow('/r', { step: 3 }, () => ({ resume: 'by-tool', line })).line],
    ['an answer of none', line => productResumeHow('/r', { noStep: 'no-step' }, () => ({ resume: 'none', line })).line]
];

for (const [seam, lineOf] of SEAMS) {
    describe(`the line of ${seam}`, () => {
        it('takes a terminal’s colour sequence whole, and the other controls as spaces', () => {
            expect(lineOf('one\ntwo\u001b[31m\u0000x\u202Ey')).toBe('one two x y');
            expect(lineOf('\u001b[1;31mred\u001b[0m text')).toBe('red text');
        });

        it('takes each form of a CSI whole: parameters, intermediates, the 8-bit introducer', () => {
            expect(lineOf('a\u001b[?25lb')).toBe('ab');
            expect(lineOf('a\u001b[2 qb')).toBe('ab');
            expect(lineOf('a\u009b31mb')).toBe('ab');
            expect(lineOf('a\u001b[Kb')).toBe('ab');
        });

        it('takes an OSC whole, ended by BEL, by ESC \\ or by U+009C', () => {
            expect(lineOf('a\u001b]0;title\u0007b')).toBe('ab');
            expect(lineOf('a\u001b]8;;http://x\u001b\\link\u001b]8;;\u001b\\b')).toBe('alinkb');
            expect(lineOf('a\u009d0;title\u009cb')).toBe('ab');
        });

        it('of a sequence that is not whole, takes only the introducer, as a space', () => {
            expect(lineOf('a\u001b[31')).toBe('a [31');
            expect(lineOf('a\u001b]0;title')).toBe('a ]0;title');
            expect(lineOf('a\u001bb')).toBe('a b');
        });

        it('ends an OSC at its first control: one with a line break before its end is not whole, and the text after it is kept', () => {
            expect(lineOf('a\u001b]0;ti\ntle\u0007b')).toBe('a ]0;ti tle b');
            expect(lineOf('a\u001b]0;x\u001b[31mred\u0007b')).toBe('a ]0;xred b');
        });

        it('has each bidirectional control as a space', () => {
            const bidi = ['\u061C', '\u200E', '\u200F', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069'];
            for (const control of bidi) {
                expect(lineOf(`a${control}b`), control.codePointAt(0)!.toString(16)).toBe('a b');
            }
        });

        it('keeps the characters that are not controls, right-to-left text among them', () => {
            expect(lineOf('שלום world 😀')).toBe('שלום world 😀');
            expect(lineOf('a\u200Db')).toBe('a\u200Db');
        });
    });
}
