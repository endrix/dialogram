// @vitest-environment happy-dom
/**
 * The title of a frame in the property panel: a field where its producer says
 * that the title can be edited, in the place of the product's row for it. What
 * is typed is the edit on the frame, sent once, and stays for the frame it was
 * typed for until it is written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplyLabelEditOperation } from '@eclipse-glsp/protocol';
import { EDIT_CHANGED_SINCE, WorkflowDiagramMetadata as M, WorkflowDiagramTypes as T } from '@dialogram/shared';
import type { NodeInfoRow } from '../src/node-section';
import { installPage } from './panel-harness/harness';
import { TestPanel, resetPanel, tick } from './panel-harness/panel';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());

const FRAME = 'scope:block:1';
type Said = { id?: string; title?: string; holds?: string[]; label?: string };

/** A drawing of the version `word`, with the frames given; one without a `title` has none to edit. */
function drawing(word: string, frames: Said[], args: Record<string, unknown> = {}): any {
    const root: any = { id: 'root', type: 'graph', args: { 'wf:sourceRevisions': { '/w/flow.src': word }, ...args } };
    root.children = frames.map(({ id = FRAME, title, holds = ['a'], label = `when ${title}` }) => {
        const frame: any = { id, type: T.NODE_GROUP, root, args: { [M.GROUP_LABEL]: label, ...(title === undefined ? {} : { [M.GROUP_EDIT_TITLE]: title }) } };
        frame.children = holds.map(name => ({ id: `n:${name}`, type: T.NODE_ACTOR, root, parent: frame, args: { [M.ENTITY_NAME]: name } }));
        return frame;
    });
    root.index = { getById: (id: string) => root.children.find((frame: any) => frame.id === id) };
    return root;
}

const ROWS: NodeInfoRow[] = [{ label: 'Rule', value: 'fast', editsTitle: true }, { label: 'Kind', value: 'a block' }];

/** A panel on the first frame of `root`, for a product that gives `rows`. */
function panelOn(root: any, rows: NodeInfoRow[] = ROWS): TestPanel {
    const panel = new TestPanel();
    (panel as any).initializeEditTracking();
    (panel as any).contributedNodeSections = [{ id: 'product', infoRows: () => rows }];
    panel.show(root.children[0], root);
    return panel;
}

const field = () => document.querySelector('#property-content textarea') as HTMLTextAreaElement;
const rows = () => [...document.querySelectorAll('#property-content .pp-arow')].map(row => {
    const edited = row.querySelector('textarea');
    return [row.querySelector('.pp-akey')!.textContent!.trim(), edited ? `[${edited.value}]` : row.querySelector('.pp-aval')!.textContent!.trim()].join(': ');
});
const type = (text: string) => {
    field().focus();
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (key: string) => field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
/** What was sent since: the frame, the text and the version it was begun on. */
const sent = (panel: TestPanel) => panel.dispatched.map(({ kind, labelId, text, sourceRevisions }) => {
    expect(kind).toBe(ApplyLabelEditOperation.KIND);
    return [labelId, text, sourceRevisions['/w/flow.src']];
});
/** The server answers the last edit, and sends what it shows once more where the producer was asked. */
const answer = (panel: TestPanel, outcome: { ok: boolean; code?: string }, again?: any) => {
    panel.editOutcomeArrived(panel.dispatched.at(-1).outcomeId, { warnings: [], ...outcome });
    if (again) {
        panel.modelRootChanged(again);
    }
};

beforeEach(() => {
    resetPanel();
    installPage();
});

afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as any).diagramIdentifier;
});

describe('the field of a frame\'s title', () => {
    it('has the text to edit, in the place and by the name of the product\'s row, or is named Title', () => {
        panelOn(drawing('v1', [{ title: 'fast and n > 3' }]));
        expect(rows()).toEqual(['Rule: [fast and n > 3]', 'Kind: a block']);
        panelOn(drawing('v1', [{ title: 'fast' }]), [{ label: 'Kind', value: 'a block' }]);
        expect(rows()).toEqual(['Title: [fast]', 'Kind: a block']);
    });

    it('is the row\'s text in a read-only view, and nothing on a frame whose title is not edited', () => {
        panelOn(drawing('v1', [{ title: 'fast' }], { [M.READ_ONLY_VIEW]: true }));
        expect(rows()).toEqual(['Rule: fast', 'Kind: a block']);
        const panel = panelOn(drawing('v1', [{ label: 'otherwise' }]), []);
        expect(rows()).toEqual(['Name: otherwise']);
        panel.modelRootChanged(drawing('v2', [{ label: 'otherwise', title: 'late' }]));
        expect(rows()).toEqual(['Name: otherwise', 'Title: [late]']);
    });

    it('sends what is typed once, by Enter or by leaving it', () => {
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('  slow ');
        press('Enter');
        field().focus();
        press('Enter');
        field().blur();
        expect(sent(panel)).toEqual([[FRAME, 'slow', 'v1']]);
        type('slower');
        field().blur();
        expect(sent(panel).slice(1)).toEqual([[FRAME, 'slower', 'v1']]);
    });

    it('sends nothing on Escape, which puts the old text back, for no text, for the same, or as the window is left', () => {
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('slow');
        press('Escape');
        expect(field().value).toBe('fast');
        for (const text of ['  ', ' fast ']) {
            type(text);
            field().blur();
            expect(field().value).toBe('fast');
        }
        type('slo');
        vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        field().dispatchEvent(new FocusEvent('blur'));
        expect([field().value, sent(panel)]).toEqual(['slo', []]);
    });

    it('shows what the source has after the edit, its undo and its redo', () => {
        // (The title drawn is cut before what differs.)
        const label = 'when …';
        const [before, after] = [drawing('v1', [{ title: 'fast', label }]), drawing('v2', [{ title: 'not fast', label, holds: ['a', 'b'] }])];
        const panel = panelOn(before);
        type('not  fast');
        press('Enter');
        answer(panel, { ok: true }, before);
        expect(field().value).toBe('not  fast');
        for (const [root, text] of [[after, 'not fast'], [before, 'fast'], [after, 'not fast']] as const) {
            panel.modelRootChanged(root);
            expect(field().value).toBe(text);
        }
        // Undone before it was drawn.
        type('slow');
        press('Enter');
        answer(panel, { ok: true }, after);
        panel.modelRootChanged(after);
        expect(field().value).toBe('not fast');
    });

    it('keeps what was refused, until it is corrected or the title is another', () => {
        const root = drawing('v1', [{ title: 'fast' }]);
        const panel = panelOn(root);
        type('fast and');
        press('Enter');
        answer(panel, { ok: false }, root);
        field().focus();
        field().blur();
        expect([field().value, sent(panel)]).toEqual(['fast and', [[FRAME, 'fast and', 'v1']]]);
        type('fast and n');
        press('Enter');
        expect(sent(panel)[1]).toEqual([FRAME, 'fast and n', 'v1']);
        answer(panel, { ok: false }, root);
        panel.modelRootChanged(drawing('v2', [{ title: 'n' }]));
        expect(field().value).toBe('n');
    });

    it.each([['elsewhere', 'fast'], ['in the title', 'quick']])('can be sent again after the file changed %s', async (_where, title) => {
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('slow');
        panel.modelRootChanged(drawing('v2', [{ title }]));
        press('Enter');
        answer(panel, { ok: false, code: EDIT_CHANGED_SINCE });
        await tick();
        expect(field().value).toBe('slow');
        press('Enter');
        expect(sent(panel)).toEqual([[FRAME, 'slow', 'v1'], [FRAME, 'slow', 'v2']]);
    });

    it('keeps what is being typed, and the caret, while the panel is drawn again', () => {
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('fast or slow');
        field().setSelectionRange(4, 4);
        const next = drawing('v2', [{ title: 'fast', holds: ['a', 'b'] }]);
        panel.modelRootChanged(next);
        (panel as any).redrawIfShowing(FRAME);
        expect([field().value, document.activeElement === field(), field().selectionStart]).toEqual(['fast or slow', true, 4]);
        press('Enter');
        expect(sent(panel)).toEqual([[FRAME, 'fast or slow', 'v1']]);
    });

    it('is sent for the frame it was typed for where another is shown, or has its id', () => {
        const both = [{ title: 'fast' }, { id: 'scope:block:2', title: 'late', holds: ['z'] }];
        const panel = panelOn(drawing('v1', both));
        type('slow');
        (panel as any).updateContent((panel as any).lastRoot.children[1]);
        expect([field().value, sent(panel)]).toEqual(['late', [[FRAME, 'slow', 'v1']]]);

        const other = panelOn(drawing('v1', both));
        type('slow');
        const renumbered = drawing('v2', [{ title: 'new', holds: ['z'] }, { id: 'scope:block:2', title: 'fast' }]);
        other.modelRootChanged(renumbered);
        (other as any).redrawIfShowing(FRAME);
        expect([field().value, sent(other)]).toEqual(['new', [[FRAME, 'slow', 'v1']]]);
    });
});
