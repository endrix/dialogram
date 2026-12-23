/**
 * Bringing something in the page into sight, by the lists of the page alone.
 *
 * `scrollIntoView`, and the scroll a plain `focus()` makes, do not end at the
 * page: they go on to every frame around the webview. VS Code's holder of a
 * webview has a few pixels to scroll, and the whole page then stood that much
 * higher until the next press. So nothing here calls the first, and every
 * `focus()` of the client says `preventScroll` (`test/in-sight.test.ts`).
 */

const SCROLLS = /^(auto|scroll)$/;

/** Bring `element` into sight in each scroller it is in, by the least move, as `block: 'nearest'` does; the page itself stays. */
export function bringIntoSight(element: HTMLElement): void {
    for (let scroller = element.parentElement; scroller && scroller !== document.body; scroller = scroller.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(scroller);
        const box = element.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        if (SCROLLS.test(overflowY)) {
            scroller.scrollTop += leastMove(box.top, box.bottom, view.top + scroller.clientTop, scroller.clientHeight);
        }
        if (SCROLLS.test(overflowX)) {
            scroller.scrollLeft += leastMove(box.left, box.right, view.left + scroller.clientLeft, scroller.clientWidth);
        }
    }
}

/** Give `element` the focus, and bring it into sight the same way. */
export function focusInSight(element: HTMLElement | null | undefined): void {
    element?.focus({ preventScroll: true });
    if (element) {
        bringIntoSight(element);
    }
}

/** How far a view from `top` on, `height` high, moves to show `from` to `to`; to the nearer edge of what is larger than it. */
function leastMove(from: number, to: number, top: number, height: number): number {
    const [before, after] = [from - top, to - (top + height)];
    if ((before >= 0 && after <= 0) || (before <= 0 && after >= 0)) {
        return 0;
    }
    return Math.abs(before) < Math.abs(after) ? before : after;
}
