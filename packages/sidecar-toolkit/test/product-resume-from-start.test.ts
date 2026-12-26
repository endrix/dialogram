/**
 * `productResumeFromStart` reads a product's answer to whether a run whose
 * queue trace gives no step is resumed from its start. The yes is
 * `fromStart: true`, with a line that is text or none: step 0, and the line
 * made one line as the step's line is. Anything else, a thenable (its
 * rejection handled) and a throw anywhere included, is no (undefined).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT_LINE_MAX, productResumeFromStart } from '../src/resume-at-step';

const ask = (answer: unknown) => () => answer;

describe('reading a product’s answer to a resume from the start', () => {
    it('takes the yes, with its line or none, as step 0', () => {
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, line: 'why' }))).toEqual({ step: 0, line: 'why' });
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true }))).toEqual({ step: 0 });
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, line: undefined }))).toEqual({ step: 0 });
    });

    it('asks with the run’s folder and why its trace gives no step', () => {
        const asked: unknown[][] = [];
        for (const reason of ['no-trace', 'no-step', 'unreadable'] as const) {
            productResumeFromStart('/runs/r1', reason, (...args: unknown[]) => void asked.push(args));
        }
        expect(asked).toEqual([['/runs/r1', 'no-trace'], ['/runs/r1', 'no-step'], ['/runs/r1', 'unreadable']]);
    });

    it('makes the line one line, cut, and no line where it is spaces alone', () => {
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, line: 'a\nb\u0000c' }))).toEqual({ step: 0, line: 'a b c' });
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, line: 'x'.repeat(PRODUCT_LINE_MAX + 1) })))
            .toEqual({ step: 0, line: 'x'.repeat(PRODUCT_LINE_MAX) + '…' });
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, line: ' \n\t' }))).toEqual({ step: 0 });
    });

    it('is no without a product', () => {
        expect(productResumeFromStart('/r', 'no-trace', undefined)).toBeUndefined();
    });

    const refused: Array<[string, unknown]> = [
        ['nothing', undefined], ['null', null], ['true', true], ['a string', 'fromStart'], ['a number', 0],
        ['fromStart false', { fromStart: false }], ['fromStart 1', { fromStart: 1 }], ['fromStart "true"', { fromStart: 'true' }],
        ['the step seam’s answer', { step: 0 }], ['an empty object', {}], ['a list', [true]],
        ['a line that is not text', { fromStart: true, line: 1 }], ['a line of null', { fromStart: true, line: null }]
    ];
    for (const [what, answer] of refused) {
        it(`is no for ${what}`, () => {
            expect(productResumeFromStart('/r', 'no-trace', ask(answer))).toBeUndefined();
        });
    }

    it('is no for a throw in the call or in the reading', () => {
        expect(productResumeFromStart('/r', 'no-trace', () => { throw new Error('x'); })).toBeUndefined();
        expect(productResumeFromStart('/r', 'no-trace', ask({ get fromStart(): boolean { throw new Error('x'); } }))).toBeUndefined();
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, get line(): string { throw new Error('x'); } }))).toBeUndefined();
        expect(productResumeFromStart('/r', 'no-trace', ask(new Proxy({}, { get() { throw new Error('x'); } })))).toBeUndefined();
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, get then(): unknown { throw new Error('x'); } }))).toBeUndefined();
    });
});

describe('a thenable', () => {
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    beforeEach(() => {
        unhandled = [];
        process.on('unhandledRejection', onUnhandled);
    });
    afterEach(() => {
        process.off('unhandledRejection', onUnhandled);
    });

    it('is no, a promise’s rejection handled', async () => {
        expect(productResumeFromStart('/r', 'no-trace', ask(Promise.reject(new Error('later'))))).toBeUndefined();
        expect(productResumeFromStart('/r', 'no-trace', ask(Promise.resolve({ fromStart: true })))).toBeUndefined();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(unhandled).toEqual([]);
    });

    it('is no, whatever it holds, its then called once to handle a rejection', () => {
        let called = 0;
        expect(productResumeFromStart('/r', 'no-trace', ask({ fromStart: true, then: () => void called++ }))).toBeUndefined();
        expect(called).toBe(1);
        const fn = Object.assign(() => undefined, { fromStart: true });
        expect(productResumeFromStart('/r', 'no-trace', ask(fn))).toBeUndefined();
    });
});
