// @vitest-environment happy-dom
/**
 * A scroller with no bar shows that it holds more, and a pointer scrolls it:
 * the floating button stack (a reversed column) and the one-line strip's row
 * of names. Its classes say which edge holds more; a vertical wheel over a
 * row scrolls it sideways; the stack is watched from the moment it is made.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ensureFloatingButtonStack } from '../src/floating-panels';
import { overflowState, watchOverflow } from '../src/overflow-cues';

function sized(el: HTMLElement, box: { scrollHeight?: number; clientHeight?: number; scrollWidth?: number; clientWidth?: number }): HTMLElement {
    for (const [key, value] of Object.entries(box)) {
        Object.defineProperty(el, key, { value, configurable: true });
    }
    return el;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('what a scroller holds out of sight', () => {
    it('in a reversed column: more past its top until it is scrolled up, more below once it is', () => {
        const column = { scrollTop: 0, scrollLeft: 0, scrollHeight: 196, clientHeight: 40, scrollWidth: 36, clientWidth: 36 };
        expect(overflowState(column, 'y')).toEqual({ scrolls: true, far: true, near: false });
        expect(overflowState({ ...column, scrollTop: -80 }, 'y')).toEqual({ scrolls: true, far: true, near: true });
        expect(overflowState({ ...column, scrollTop: -156 }, 'y')).toEqual({ scrolls: true, far: false, near: true });
        expect(overflowState({ ...column, scrollHeight: 40 }, 'y')).toEqual({ scrolls: false, far: false, near: false });
    });

    it('in a row: more at its right, then at both ends, then at its left', () => {
        const row = { scrollTop: 0, scrollLeft: 0, scrollHeight: 20, clientHeight: 20, scrollWidth: 900, clientWidth: 300 };
        expect(overflowState(row, 'x')).toEqual({ scrolls: true, far: true, near: false });
        expect(overflowState({ ...row, scrollLeft: 300 }, 'x')).toEqual({ scrolls: true, far: true, near: true });
        expect(overflowState({ ...row, scrollLeft: 600 }, 'x')).toEqual({ scrolls: true, far: false, near: true });
    });
});

describe('a row of names wider than the strip', () => {
    it('scrolls sideways under a vertical wheel, and leaves a wheel alone when it holds nothing more', () => {
        const row = sized(document.createElement('div'), { scrollWidth: 900, clientWidth: 300, scrollHeight: 20, clientHeight: 20 });
        document.body.appendChild(row);
        watchOverflow(row, 'x');
        expect(row.classList.contains('wf-more-far')).toBe(true);
        const wheel = new WheelEvent('wheel', { deltaY: 120, cancelable: true });
        row.dispatchEvent(wheel);
        expect(row.scrollLeft).toBe(120);
        expect(wheel.defaultPrevented).toBe(true);
        expect([...row.classList].filter(c => c.startsWith('wf-more'))).toEqual(['wf-more-far', 'wf-more-near']);

        const short = sized(document.createElement('div'), { scrollWidth: 300, clientWidth: 300 });
        document.body.appendChild(short);
        watchOverflow(short, 'x');
        const passing = new WheelEvent('wheel', { deltaY: 120, cancelable: true });
        short.dispatchEvent(passing);
        expect(passing.defaultPrevented).toBe(false);
        expect(short.scrollLeft).toBe(0);
    });
});

describe('the floating button stack', () => {
    it('is watched from the moment it is made: it says it scrolls and which edge holds more', () => {
        const stack = ensureFloatingButtonStack();
        sized(stack, { scrollHeight: 196, clientHeight: 40 });
        stack.dispatchEvent(new Event('scroll'));
        expect(stack.classList.contains('wf-scrolls')).toBe(true);
        expect(stack.classList.contains('wf-more-far')).toBe(true);
        stack.scrollTop = -156;
        stack.dispatchEvent(new Event('scroll'));
        expect(stack.classList.contains('wf-more-far')).toBe(false);
        expect(stack.classList.contains('wf-more-near')).toBe(true);
        sized(stack, { scrollHeight: 196, clientHeight: 196 });
        stack.scrollTop = 0;
        window.dispatchEvent(new Event('resize'));
        expect(stack.classList.contains('wf-scrolls')).toBe(false);
    });
});
