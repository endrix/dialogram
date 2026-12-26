/**
 * `productResumeStep` reads a product's answer to the step a resume starts
 * at. Every read of what the product returned is guarded: a throw anywhere
 * gives the step picked and no line. A thenable is refused, its rejection
 * handled. The line is one line: each line break or other control character
 * is a space, runs of spaces are kept, and a line longer than
 * `PRODUCT_LINE_MAX` characters is cut there with `…`; a line that is then
 * spaces alone is no line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT_LINE_MAX, productResumeStep } from '../src/resume-at-step';

const ask = (answer: unknown) => () => answer;

describe('reading a product’s answer', () => {
    it('takes a step from 0 to the step picked, and the line', () => {
        expect(productResumeStep('/r', 3, ask({ step: 1, line: 'why' }))).toEqual({ step: 1, line: 'why' });
        expect(productResumeStep('/r', 3, ask({ step: 3 }))).toEqual({ step: 3 });
    });

    it('gives -0 as 0', () => {
        expect(Object.is(productResumeStep('/r', 3, ask({ step: -0 })).step, 0)).toBe(true);
    });

    it('gives the step picked for any throw while it reads the answer', () => {
        const answers = [
            { get step(): number { throw new Error('x'); } },
            { step: 1, get line(): string { throw new Error('x'); } },
            new Proxy({}, { get() { throw new Error('x'); } }),
            new Proxy({}, { has() { throw new Error('x'); }, ownKeys() { throw new Error('x'); }, get(_t, key) { if (key === 'line') { throw new Error('x'); } return key === 'step' ? 1 : undefined; } }),
            { step: 1, get then(): unknown { throw new Error('x'); } }
        ];
        for (const answer of answers) {
            expect(productResumeStep('/r', 3, ask(answer))).toEqual({ step: 3 });
        }
        expect(productResumeStep('/r', 3, () => { throw new Error('x'); })).toEqual({ step: 3 });
    });

    it('reads each field of the answer once', () => {
        let reads = 0;
        const answer = { get step(): number { reads++; return reads === 1 ? 1 : 9; } };
        expect(productResumeStep('/r', 3, ask(answer))).toEqual({ step: 1 });
        expect(reads).toBe(1);
    });
});

describe('a thenable answer', () => {
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    beforeEach(() => {
        unhandled = [];
        process.on('unhandledRejection', onUnhandled);
    });
    afterEach(() => {
        process.off('unhandledRejection', onUnhandled);
    });

    it('is refused, and a rejection of it is handled', async () => {
        expect(productResumeStep('/r', 3, ask(Promise.reject(new Error('later'))))).toEqual({ step: 3 });
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(unhandled).toEqual([]);
    });

    it('is refused when it resolves, too, and a function with a then is refused', () => {
        expect(productResumeStep('/r', 3, ask(Promise.resolve({ step: 1 })))).toEqual({ step: 3 });
        const fn = Object.assign(() => undefined, { step: 1, then: () => undefined });
        expect(productResumeStep('/r', 3, ask(fn))).toEqual({ step: 3 });
    });

    it('whose then throws when called is refused', () => {
        expect(productResumeStep('/r', 3, ask({ step: 1, then: () => { throw new Error('x'); } }))).toEqual({ step: 3 });
    });
});

describe('the product’s line', () => {
    const lineOf = (line: string) => productResumeStep('/r', 3, ask({ step: 1, line })).line;

    it('has each line break and other control character as a space, runs of spaces kept', () => {
        expect(lineOf('one\ntwo \u001b[31mred\u0000')).toBe('one two  [31mred ');
        expect(lineOf('a\r\nb\tc\u007fd\u0085e\u2028f\u2029g\u009fh')).toBe('a  b c d e f g h');
        expect(lineOf('  kept  as  is  ')).toBe('  kept  as  is  ');
    });

    it(`is cut at ${PRODUCT_LINE_MAX} characters with a mark, never inside a character`, () => {
        expect(PRODUCT_LINE_MAX).toBe(500);
        expect(lineOf('x'.repeat(500))).toBe('x'.repeat(500));
        expect(lineOf('x'.repeat(501))).toBe('x'.repeat(500) + '…');
        expect(lineOf('x'.repeat(100_000))).toBe('x'.repeat(500) + '…');
        expect(lineOf('x'.repeat(499) + '😀😀')).toBe('x'.repeat(499) + '😀…');
    });

    it('is no line when it is spaces alone after that', () => {
        expect(lineOf('\n\t\u0000 ')).toBeUndefined();
        expect(lineOf('')).toBeUndefined();
        expect(productResumeStep('/r', 3, ask({ step: 1, line: '\n' }))).toEqual({ step: 1 });
    });
});
