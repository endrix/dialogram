/**
 * What the reader folded and unfolded in the property panel, kept when the
 * panel draws the same element again.
 *
 * The panel is built anew from the model each time. A product's lookup that
 * answers (a list of choices it fetched) or an edit draws it again, and a
 * section the reader had just opened closed under the pointer, with the
 * fields in it. Two things fold: the panel's own
 * sections (`createPropertySection`, folded by `collapsed`) and a product's
 * `<details>`. Each is known by `data-fold` when it has one, else by its
 * title without a count ("Inputs (3)" is "Inputs"), with its place among
 * those of that title: a product gives `data-fold` to folds that repeat a
 * title or come and go. One the new drawing does not have is left out.
 */

/** Open or not, by key. */
export type PanelFolds = ReadonlyMap<string, boolean>;

interface Fold {
    key: string;
    open(): boolean;
    set(open: boolean): void;
}

/** A fold's title without the count it may end in: `Inputs (3)`, or a count drawn apart (`Validators2`). */
function titleOf(element: Element | null | undefined): string {
    return (element?.textContent ?? '').trim().replace(/\s*(\(\d+\)|\d+)$/, '');
}

function foldsIn(content: ParentNode): Fold[] {
    const seen = new Map<string, number>();
    const keyed = (kind: string, element: Element, title: string): string => {
        const base = element.getAttribute('data-fold') ?? `${kind}:${title}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        return `${base}#${n}`;
    };
    const folds: Fold[] = [];
    for (const element of Array.from(content.querySelectorAll('.property-section, details'))) {
        if (element.tagName.toLowerCase() === 'details') {
            const details = element as HTMLDetailsElement;
            const summary = Array.from(details.children).find(child => child.tagName.toLowerCase() === 'summary');
            folds.push({
                key: keyed('details', details, titleOf(summary)),
                open: () => details.open,
                set: open => { details.open = open; }
            });
        } else {
            folds.push({
                key: keyed('section', element, titleOf(element.querySelector(':scope > .property-section-header .section-title'))),
                open: () => !element.classList.contains('collapsed'),
                set: open => { element.classList.toggle('collapsed', !open); }
            });
        }
    }
    return folds;
}

/** What is open and what is folded in `content` now. */
export function readPanelFolds(content: ParentNode): PanelFolds {
    return new Map(foldsIn(content).map(fold => [fold.key, fold.open()]));
}

/** Open and fold again in `content`, drawn anew, what was so in `folds`. */
export function restorePanelFolds(content: ParentNode, folds: PanelFolds): void {
    for (const fold of foldsIn(content)) {
        const open = folds.get(fold.key);
        if (open !== undefined && open !== fold.open()) {
            fold.set(open);
        }
    }
}
