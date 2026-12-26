/**
 * The value of a parameter shown and not edited (`.pp-read-only-value`) is
 * bounded in height by the stylesheet and scrolls inside its row. While it
 * holds more than it shows, it is a region the keyboard reaches, as the
 * tables panel's body is (`tabindex="0"`, a role and a label): Tab focuses
 * it, the arrows and Page keys scroll it, and Ctrl+A (Cmd+A) selects the
 * whole value and nothing else, to copy it. A value that fits is plain text
 * and no stop of the Tab order.
 */

const watching = new WeakSet<Element>();

/** Marks `element` a focusable region while its content overflows it, and not otherwise. */
export function markWhenScrollable(element: HTMLElement, label: string): void {
    const overflows = element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1;
    if (overflows) {
        element.setAttribute('tabindex', '0');
        element.setAttribute('role', 'region');
        element.setAttribute('aria-label', label);
    } else {
        element.removeAttribute('tabindex');
        element.removeAttribute('role');
        element.removeAttribute('aria-label');
    }
}

/** Ctrl+A (Cmd+A) in the value selects the value only. */
export function selectValueOnSelectAll(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
        const element = event.currentTarget as HTMLElement;
        const selection = element.ownerDocument.getSelection();
        if (selection) {
            event.preventDefault();
            event.stopPropagation();
            selection.selectAllChildren(element);
        }
    }
}

/**
 * A lit `ref` callback for a value: marks it now, after the layout, and
 * again at each change of its size (the panel resized, the value changed).
 */
export function boundedValueRef(label: string): (element?: Element) => void {
    return (element?: Element) => {
        if (!(element instanceof HTMLElement)) {
            return;
        }
        // On the element, not in a closure: a later render may give the element another entry.
        element.dataset.regionLabel = label;
        const mark = () => markWhenScrollable(element, element.dataset.regionLabel ?? label);
        mark();
        if (watching.has(element)) {
            return;
        }
        watching.add(element);
        const view = element.ownerDocument.defaultView;
        view?.requestAnimationFrame?.(mark);
        if (view && 'ResizeObserver' in view) {
            const Observer = (view as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver;
            new Observer(mark).observe(element);
        }
    };
}
