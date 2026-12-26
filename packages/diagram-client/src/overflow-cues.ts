/**
 * A scroller that shows it holds more than it shows, and that a pointer can
 * scroll: the floating button stack, in a canvas shorter than its buttons,
 * and the one-line Running agents strip's row of names, wider than the
 * strip. Neither shows a scrollbar (a bar takes room from what it scrolls
 * and moves it).
 *
 * The element gets `wf-scrolls` while it holds more than it shows, and
 * `wf-more-far` / `wf-more-near` while something is out of sight past its
 * far end or back towards where it starts (for a reversed column, the
 * stack, the far end is its top; for a row, its right): the stylesheet fades
 * that edge. A vertical wheel over a row scrolls it sideways.
 */

const watched = new WeakSet<HTMLElement>();

/** The classes `el` should carry now, by what it holds and where it is scrolled. */
export function overflowState(el: Pick<HTMLElement, 'scrollTop' | 'scrollLeft' | 'scrollHeight' | 'scrollWidth' | 'clientHeight' | 'clientWidth'>, axis: 'x' | 'y'): {
    scrolls: boolean;
    far: boolean;
    near: boolean;
} {
    const hidden = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
    // A reversed column scrolls from 0 to negative values: the distance from where it starts.
    const moved = Math.abs(axis === 'y' ? el.scrollTop : el.scrollLeft);
    const scrolls = hidden > 1;
    return { scrolls, far: scrolls && hidden - moved > 1, near: scrolls && moved > 1 };
}

/** Set `el`'s classes from {@link overflowState}. */
export function markOverflow(el: HTMLElement, axis: 'x' | 'y'): void {
    const state = overflowState(el, axis);
    // Only a class that changes is written: an observer of the element's subtree sees no write that changes nothing.
    for (const [name, on] of [['wf-scrolls', state.scrolls], ['wf-more-far', state.far], ['wf-more-near', state.near]] as const) {
        if (el.classList.contains(name) !== on) {
            el.classList.toggle(name, on);
        }
    }
}

/**
 * Keep `el`'s classes as it scrolls, resizes and changes, once per element;
 * a call for one already watched marks it again (after a render that
 * changed what it holds).
 */
export function watchOverflow(el: HTMLElement, axis: 'x' | 'y'): void {
    markOverflow(el, axis);
    if (watched.has(el)) {
        return;
    }
    watched.add(el);
    const mark = (): void => markOverflow(el, axis);
    el.addEventListener('scroll', mark, { passive: true });
    if (axis === 'x') {
        el.addEventListener('wheel', event => {
            if (!el.classList.contains('wf-scrolls') || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
                return;
            }
            event.preventDefault();
            el.scrollLeft += event.deltaY;
            mark();
        }, { passive: false });
    }
    const view = el.ownerDocument.defaultView;
    view?.addEventListener('resize', mark);
    if (view && typeof view.ResizeObserver === 'function') {
        new view.ResizeObserver(mark).observe(el);
    }
    if (view && typeof view.MutationObserver === 'function') {
        // A button that comes or goes, or is hidden, changes what the stack holds.
        new view.MutationObserver(mark).observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
    }
}
