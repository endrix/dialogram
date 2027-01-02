// @vitest-environment happy-dom
/**
 * The title of a frame in the property panel: a field where its producer says
 * that the title can be edited, in the place of the product's row for it. What
 * is typed is the edit on the frame, sent once, and stays for the frame it was
 * typed for until it is written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplyLabelEditOperation, SelectAction } from '@eclipse-glsp/protocol';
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
const sent = (panel: TestPanel) => panel.dispatched.filter(({ kind }) => kind !== SelectAction.KIND).map(({ kind, labelId, text, sourceRevisions }) => {
    expect(kind).toBe(ApplyLabelEditOperation.KIND);
    return [labelId, text, sourceRevisions['/w/flow.src']];
});
/** What the panel selected last. */
const selected = (panel: TestPanel) => panel.last(SelectAction.KIND)?.selectedElementsIDs;
/** The server answers the last edit, and sends what it shows once more where the producer was asked. */
const answer = (panel: TestPanel, outcome: { ok: boolean; code?: string }, again?: any) => {
    panel.editOutcomeArrived(panel.last(ApplyLabelEditOperation.KIND).outcomeId, { warnings: [], ...outcome });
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
        const before = () => drawing('v1', [{ title: 'fast', label }]);
        const after = () => drawing('v2', [{ title: 'not fast', label, holds: ['a', 'b'] }]);
        const panel = panelOn(before());
        type('not  fast');
        press('Enter');
        answer(panel, { ok: true }, before());
        expect(field().value).toBe('not  fast');
        for (const [root, text] of [[after, 'not fast'], [before, 'fast'], [after, 'not fast']] as const) {
            panel.modelRootChanged(root());
            expect(field().value).toBe(text);
        }
        // Undone before it was drawn.
        type('slow');
        press('Enter');
        answer(panel, { ok: true }, after());
        panel.modelRootChanged(after());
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

    it.each([['elsewhere', ['a']], ['in the frame', ['a', 'b']]])('is written at once after the file changed %s while it was typed', (_where, holds) => {
        // (Around the frame is another, with the same nodes.)
        const around = (word: string, held: string[]) => drawing(word, [{ title: 'fast', holds: held }, { id: 'scope:block:0', title: 'each', holds: held }]);
        const panel = panelOn(around('v1', ['a']));
        type('slow');
        panel.modelRootChanged(around('v2', holds));
        press('Enter');
        expect(sent(panel)).toEqual([[FRAME, 'slow', 'v2']]);
    });

    it('can be sent again after the file changed in the title', async () => {
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('slow');
        panel.modelRootChanged(drawing('v2', [{ title: 'quick' }]));
        press('Enter');
        answer(panel, { ok: false, code: EDIT_CHANGED_SINCE });
        await tick();
        expect(field().value).toBe('slow');
        press('Enter');
        expect(sent(panel)).toEqual([[FRAME, 'slow', 'v1'], [FRAME, 'slow', 'v2']]);
    });

    const SECOND = 'scope:block:2';
    it.each(['before', 'after'])('goes to its frame under the id it has in a new drawing that comes %s Enter', async when => {
        const above = (word: string, title: string) => drawing(word, [{ title: 'new', holds: ['z'] }, { id: SECOND, title }]);
        const panel = panelOn(drawing('v1', [{ title: 'fast' }]));
        type('slow');
        if (when === 'after') {
            press('Enter');
            answer(panel, { ok: false, code: EDIT_CHANGED_SINCE });
        }
        panel.modelRootChanged(above('v2', 'fast'));
        if (when === 'before') {
            expect([field().value, document.activeElement === field()]).toEqual(['slow', true]);
        }
        press('Enter');
        await tick();
        expect(sent(panel).at(-1)).toEqual([SECOND, 'slow', 'v2']);
        expect([field().value, selected(panel)]).toEqual(['slow', [SECOND]]);
        answer(panel, { ok: true }, above('v2', 'fast'));
        expect(field().value).toBe('slow');
        for (const title of ['slow', 'fast']) {
            panel.modelRootChanged(above(title, title));
            expect(field().value).toBe(title);
        }
    });

    const [ONE, ALIKE] = [{ title: 'fast' }, { id: SECOND, title: 'fast' }];
    it.each<[string, Said[], Said[], string]>([
        ['none is it', [ONE], [{ title: 'new', holds: ['z'] }, { id: SECOND, title: 'quick' }], 'new'],
        ['two may be it', [ONE], [ONE, ALIKE], 'fast'],
        ['one has its title and another its nodes', [ONE], [{ title: 'fast', holds: ['z'] }, { id: SECOND, title: 'quick' }], 'fast'],
        ['one of two alike is gone', [ONE, ALIKE], [ONE], 'fast'],
        ['one of two with its title is gone', [ONE, { ...ALIKE, holds: ['b'] }], [{ title: 'fast', holds: ['b', 'c'] }], 'fast'],
        ['it is gone and another has its title now', [ONE, { id: SECOND, title: 'late', holds: ['b'] }], [{ title: 'fast', holds: ['b'] }], 'fast']
    ])('is written nowhere and stays in the field where %s', async (_why, before, after, shown) => {
        const panel = panelOn(drawing('v1', before));
        type('slow');
        panel.modelRootChanged(drawing('v2', after));
        for (const _ of [1, 2]) {
            press('Enter');
            await tick();
            answer(panel, { ok: false, code: EDIT_CHANGED_SINCE });
            (panel as any).redrawIfShowing(FRAME);
            panel.modelRootChanged(drawing('v2', after));
            expect(field().value).toBe('slow');
        }
        expect([sent(panel), selected(panel)]).toEqual([[[FRAME, 'slow', 'v1'], [FRAME, 'slow', 'v1']], []]);
        // (For a product that shows the view's facts while nothing is selected.)
        vi.spyOn(panel as any, 'showsViewFacts').mockReturnValue(true);
        field().dispatchEvent(new Event('change', { bubbles: true }));
        panel.selectionChanged((panel as any).lastRoot, [], [FRAME]);
        expect(field().value).toBe('slow');
        field().focus();
        press('Escape');
        await tick();
        expect([field().value, sent(panel).length]).toEqual([shown, 2]);
    });

    it('gives way to the newest drawing once the server wrote it where the frame is not told', async () => {
        const panel = panelOn(drawing('v1', [ONE]));
        type('slow');
        press('Enter');
        panel.modelRootChanged(drawing('v2', [{ title: 'new', holds: ['z'] }, { id: SECOND, title: 'slow' }]));
        await tick();
        expect(field().value).toBe('slow');
        answer(panel, { ok: true });
        expect(field().value).toBe('new');
    });

    it('is not kept over another view', () => {
        const panel = panelOn(drawing('v1', [ONE], { 'wf:workflowName': 'one' }));
        type('slow');
        press('Enter');
        answer(panel, { ok: false });
        panel.modelRootChanged(drawing('v2', [{ title: 'late' }, { id: SECOND, title: 'fast' }], { 'wf:workflowName': 'two' }));
        expect([field().value, sent(panel).length]).toEqual(['late', 1]);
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
        expect(sent(panel)).toEqual([[FRAME, 'fast or slow', 'v2']]);
    });

    it('is sent for the frame it was typed for where another is shown', () => {
        const panel = panelOn(drawing('v1', [ONE, { id: SECOND, title: 'late', holds: ['z'] }]));
        type('slow');
        (panel as any).updateContent((panel as any).lastRoot.children[1]);
        expect([field().value, sent(panel)]).toEqual(['late', [[FRAME, 'slow', 'v1']]]);
    });
});
