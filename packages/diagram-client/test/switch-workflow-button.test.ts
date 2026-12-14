// @vitest-environment happy-dom
/** The button that switches between the workflows of a file: there where another one can be picked. */
import { afterEach, expect, it } from 'vitest';
import { WorkflowNavigationUi } from '../src/navigation-ui';

afterEach(() => document.body.replaceChildren());

function hidden(available: string[], selected?: string): boolean {
    const ui: any = Object.create(WorkflowNavigationUi.prototype);
    ui.renderFabs('file:///w/top.py', [], { available, selected, parentWorkflows: [], availableRuns: [] });
    return ui.workflowsFabEl.hidden;
}

it('is there where the file has another one, or the one on screen is not of it', () => {
    expect([hidden(['top', 'leaf'], 'top'), hidden(['top'], undefined), hidden(['top'], 'gone')]).toEqual([false, false, false]);
});

it('is not there where the one on screen is all there is, or there is none', () => {
    expect([hidden(['top'], 'top'), hidden([], undefined)]).toEqual([true, true]);
});
