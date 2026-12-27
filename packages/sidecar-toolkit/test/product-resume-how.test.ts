/**
 * `productResumeHow` reads a product's answer to how a run is resumed
 * (`cliResumeHow`): one of four ways, `at-step` with a whole step from 0 to
 * the step asked about, `from-start`, `by-tool` and `none`, each with a line
 * that is text or none. Every read of what the product returned is guarded:
 * no product, nothing, a throw anywhere, a thenable (its rejection handled),
 * a way that is not one of the four, an `at-step` without such a step or for
 * a question with no step, or a line that is not text, is the platform's own
 * rule (`own`): at the step the trace gives, or not at all where it gives
 * none. The line is one line: each line break or other control character is
 * a space, runs of spaces are kept, and a line longer than
 * `PRODUCT_LINE_MAX` characters is cut there with `…`; a line that is then
 * spaces alone is no line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT_LINE_MAX, productResumeHow, type ResumeQuestion } from '../src/resume-at-step';

const ask = (answer: unknown) => () => answer;
const AT_3: ResumeQuestion = { step: 3 };
const NO_STEP: ResumeQuestion = { noStep: 'no-trace' };
const OWN_AT_3 = { resume: 'at-step', step: 3, own: true };
const OWN_NONE = { resume: 'none', own: true };

describe('the four answers', () => {
    it('at a step from 0 to the step asked about, with its line or none', () => {
        expect(productResumeHow('/r', AT_3, ask({ resume: 'at-step', step: 1, line: 'why' }))).toEqual({ resume: 'at-step', step: 1, line: 'why' });
        expect(productResumeHow('/r', AT_3, ask({ resume: 'at-step', step: 3 }))).toEqual({ resume: 'at-step', step: 3 });
        expect(productResumeHow('/r', AT_3, ask({ resume: 'at-step', step: 0 }))).toEqual({ resume: 'at-step', step: 0 });
    });

    it('from its start, by the tool, and none, for a question with a step or without one', () => {
        for (const question of [AT_3, NO_STEP, { noStep: 'no-step' }, { noStep: 'unreadable' }] as ResumeQuestion[]) {
            for (const resume of ['from-start', 'by-tool', 'none']) {
                expect(productResumeHow('/r', question, ask({ resume, line: 'how' }))).toEqual({ resume, line: 'how' });
                expect(productResumeHow('/r', question, ask({ resume }))).toEqual({ resume });
            }
        }
    });

    it('a field the way does not take is not kept: a step of from-start, by-tool or none', () => {
        expect(productResumeHow('/r', AT_3, ask({ resume: 'by-tool', step: 2 }))).toEqual({ resume: 'by-tool' });
        expect(productResumeHow('/r', AT_3, ask({ resume: 'none', step: 2 }))).toEqual({ resume: 'none' });
    });

    it('gives -0 as 0', () => {
        const how = productResumeHow('/r', AT_3, ask({ resume: 'at-step', step: -0 }));
        expect(how.resume === 'at-step' && Object.is(how.step, 0)).toBe(true);
    });

    it('asks with the run’s folder and a question of its own, which the product may change freely', () => {
        const asked: unknown[][] = [];
        const question: ResumeQuestion = { step: 2 };
        productResumeHow('/runs/r1', question, (runDir: string, q: any) => {
            asked.push([runDir, { ...q }]);
            q.step = 9;
            return { resume: 'at-step', step: 2 };
        });
        productResumeHow('/runs/r1', { noStep: 'unreadable' }, (...args: unknown[]) => void asked.push(args));
        expect(asked).toEqual([['/runs/r1', { step: 2 }], ['/runs/r1', { noStep: 'unreadable' }]]);
        expect(question).toEqual({ step: 2 });
    });

    it('says a step the person chose as chosen, on its own copy, and nothing else of the field', () => {
        const asked: unknown[] = [];
        const ask = (_runDir: string, q: unknown) => { asked.push({ ...(q as object) }); return undefined; };
        productResumeHow('/runs/r1', { step: 3, chosen: true }, ask);
        productResumeHow('/runs/r1', { step: 3 }, ask);
        productResumeHow('/runs/r1', { step: 3, chosen: 'yes' } as never, ask);
        expect(asked).toEqual([{ step: 3, chosen: true }, { step: 3 }, { step: 3 }]);
    });
});

describe('what is the platform’s own rule: at the trace’s step, or not at all', () => {
    it('without a product', () => {
        expect(productResumeHow('/r', AT_3, undefined)).toEqual(OWN_AT_3);
        expect(productResumeHow('/r', NO_STEP, undefined)).toEqual(OWN_NONE);
    });

    const refused: Array<[string, unknown]> = [
        ['nothing', undefined], ['null', null], ['true', true], ['a string', 'at-step'], ['a number', 0], ['a list', ['at-step']],
        ['an empty object', {}], ['a way it does not know', { resume: 'later' }], ['a way that is not text', { resume: 1 }],
        ['the old step seam’s answer', { step: 1 }], ['the old start seam’s answer', { fromStart: true }],
        ['at-step without a step', { resume: 'at-step' }], ['at-step past the step asked', { resume: 'at-step', step: 4 }],
        ['at-step below 0', { resume: 'at-step', step: -1 }], ['at-step not whole', { resume: 'at-step', step: 1.5 }],
        ['at-step as text', { resume: 'at-step', step: '1' }], ['at-step NaN', { resume: 'at-step', step: NaN }],
        ['a line that is not text', { resume: 'by-tool', line: 3 }], ['a line that is null', { resume: 'none', line: null }]
    ];
    for (const [what, answer] of refused) {
        it(`for ${what}`, () => {
            expect(productResumeHow('/r', AT_3, ask(answer))).toEqual(OWN_AT_3);
            expect(productResumeHow('/r', NO_STEP, ask(answer))).toEqual(OWN_NONE);
        });
    }

    it('for at-step asked about a run with no step', () => {
        expect(productResumeHow('/r', NO_STEP, ask({ resume: 'at-step', step: 0 }))).toEqual(OWN_NONE);
    });

    it('for any throw in the call or while it reads the answer', () => {
        const answers = [
            { get resume(): string { throw new Error('x'); } },
            { resume: 'at-step', get step(): number { throw new Error('x'); } },
            { resume: 'by-tool', get line(): string { throw new Error('x'); } },
            new Proxy({}, { get() { throw new Error('x'); } }),
            { resume: 'by-tool', get then(): unknown { throw new Error('x'); } }
        ];
        for (const answer of answers) {
            expect(productResumeHow('/r', AT_3, ask(answer))).toEqual(OWN_AT_3);
        }
        expect(productResumeHow('/r', AT_3, () => { throw new Error('x'); })).toEqual(OWN_AT_3);
        expect(productResumeHow('/r', NO_STEP, () => { throw new Error('x'); })).toEqual(OWN_NONE);
    });

    it('reads each field of the answer once', () => {
        let reads = 0;
        const answer = { resume: 'at-step', get step(): number { reads++; return reads === 1 ? 1 : 9; } };
        expect(productResumeHow('/r', AT_3, ask(answer))).toEqual({ resume: 'at-step', step: 1 });
        expect(reads).toBe(1);
        let ways = 0;
        const changing = { get resume(): string { ways++; return ways === 1 ? 'by-tool' : 'none'; } };
        expect(productResumeHow('/r', AT_3, ask(changing))).toEqual({ resume: 'by-tool' });
        expect(ways).toBe(1);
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
        expect(productResumeHow('/r', AT_3, ask(Promise.reject(new Error('later'))))).toEqual(OWN_AT_3);
        expect(productResumeHow('/r', NO_STEP, ask(Promise.reject(new Error('later'))))).toEqual(OWN_NONE);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(unhandled).toEqual([]);
    });

    it('is refused when it resolves, too, and a function with a then is refused', () => {
        expect(productResumeHow('/r', AT_3, ask(Promise.resolve({ resume: 'by-tool' })))).toEqual(OWN_AT_3);
        const fn = Object.assign(() => undefined, { resume: 'by-tool', then: () => undefined });
        expect(productResumeHow('/r', AT_3, ask(fn))).toEqual(OWN_AT_3);
    });

    it('whose then throws when called is refused', () => {
        expect(productResumeHow('/r', AT_3, ask({ resume: 'by-tool', then: () => { throw new Error('x'); } }))).toEqual(OWN_AT_3);
    });
});

describe('the product’s line', () => {
    const lineOf = (line: string) => productResumeHow('/r', AT_3, ask({ resume: 'by-tool', line })).line;

    it('has each line break and other control character as a space, runs of spaces kept', () => {
        expect(lineOf('one\ntwo \u001b[31mred\u0000')).toBe('one two red ');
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
        expect(productResumeHow('/r', AT_3, ask({ resume: 'none', line: '\n' }))).toEqual({ resume: 'none' });
    });
});
