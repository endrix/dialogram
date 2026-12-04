// @vitest-environment happy-dom
/**
 * The property panel drawn again for the same element keeps what the reader
 * opened and folded (panel-folds.ts): a product's Advanced, opened by hand,
 * closed again when a lookup answered and drew the card anew.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readPanelFolds, restorePanelFolds } from '../src/panel-folds';
import { createPropertySection } from '../src/property-section';

/** The panel as it is drawn from the model: everything at its default. */
function drawn(inputs: number): HTMLElement {
    const content = document.createElement('div');
    content.appendChild(createPropertySection('Basic Information'));
    content.appendChild(createPropertySection(`Inputs (${inputs})`, { collapsed: inputs === 0 }));
    for (const title of ['Output checks', 'Advanced', 'Advanced']) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = title;
        details.appendChild(summary);
        content.appendChild(details);
    }
    const named = document.createElement('details');
    named.setAttribute('data-fold', 'tools');
    named.innerHTML = '<summary>Tools (2)</summary>';
    content.appendChild(named);
    return content;
}

const state = (content: HTMLElement) => [
    ...Array.from(content.querySelectorAll('.property-section')).map(section => !section.classList.contains('collapsed')),
    ...Array.from(content.querySelectorAll('details')).map(details => details.open)
];

describe('the folds of the property panel', () => {
    it('come back as the reader left them when the same element is drawn again', () => {
        const before = drawn(0);
        // The reader folds Basic Information, opens the empty Inputs, and
        // opens the second Advanced and the tools.
        before.querySelector('.property-section')!.classList.add('collapsed');
        before.querySelectorAll('.property-section')[1].classList.remove('collapsed');
        before.querySelectorAll('details')[2].open = true;
        before.querySelectorAll('details')[3].open = true;
        const folds = readPanelFolds(before);

        // Drawn again: a port was added, so the count in the title changed.
        const after = drawn(1);
        restorePanelFolds(after, folds);
        expect(state(after)).toEqual(state(before));
        expect(state(after)).toEqual([false, true, false, false, true, true]);
    });

    it('leaves alone what the drawing before did not have', () => {
        const after = drawn(0);
        restorePanelFolds(after, new Map([['details:Something else#0', true]]));
        expect(state(after)).toEqual([true, false, false, false, false, false]);
    });

    it('is kept by both ways the panel draws the element it shows again', () => {
        const here = path.dirname(fileURLToPath(import.meta.url));
        const panel = readFileSync(path.resolve(here, '../src/property-panel.ts'), 'utf8');
        const redraws = ['protected redrawIfShowing(', 'protected redrawIfChanged('].map(head => {
            const start = panel.indexOf(head);
            return panel.slice(start, panel.indexOf('\n    }\n', start));
        });
        for (const body of redraws) {
            expect(body).toMatch(/readPanelFolds\(content\)[\s\S]*this\.updateContent\([\s\S]*restorePanelFolds\(content, folds\)/);
        }
    });
});
