// @vitest-environment happy-dom
/**
 * Find in the diagram: what the palette's loupe finds in the model, inside
 * the selection when there is one, and how the box and the palette answer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchFieldsOf } from '@dialogram/shared';
import {
    DiagramFindPanel,
    FIND_LIMIT,
    findMatches,
    findScopeOf,
    findSummary,
    findTextsOf,
    findTrailing,
    type FindElement
} from '../src/diagram-find';
import { EMPTY_PALETTE_BODY_CLASS, ViewToolPalette } from '../src/view-tool-palette';

/** A model with parents set, as GLSP's index gives them. */
function model(root: FindElement): FindElement {
    const link = (element: FindElement): void => {
        for (const child of element.children ?? []) {
            (child as { parent?: FindElement }).parent = element;
            link(child);
        }
    };
    link(root);
    return root;
}

const node = (id: string, args: Record<string, unknown>, children: FindElement[] = []): FindElement =>
    ({ id, type: 'node:task', args, children });

/** Two agents in a group, a port and a label that must not be found. */
function workflow(): FindElement {
    return model({
        id: 'graph',
        type: 'graph',
        args: {},
        children: [
            node('g', { 'wf:groupLabel': 'review' }, [
                node('a', { 'cal:entityName': 'planner', 'cal:sourceRange': { start: { line: 11, character: 4 } } }),
                node('b', { 'cal:entityName': 'critic' }),
                { id: 'g.port', type: 'port', args: { 'cal:entityName': 'planner_in' } }
            ]),
            node('c', { 'cal:entityName': 'Planner 2' }),
            { id: 'label', type: 'label:name', args: { 'cal:entityName': 'planner' } }
        ]
    });
}

/** Operations with a text per field, as a producer with search fields gives them. */
function module(): FindElement {
    return model({
        id: 'graph',
        type: 'graph',
        args: {
            'wf:searchFields': [
                { key: 'op', label: 'Op', title: 'The operation' },
                { key: 'name', label: 'Symbol' },
                { key: 'ssa', label: 'SSA' }
            ]
        },
        children: [
            node('f', { 'wf:searchText': { op: 'func.func', name: '@f' } }, [
                node('f.0', { 'wf:searchText': { op: 'arith.constant', ssa: '%c0 : i32' }, 'wf:searchDetail': '%c0' }),
                node('f.1', { 'wf:searchText': { op: 'arith.addi', ssa: '%1 : i32 (%c0, %a)' }, 'wf:searchDetail': '%1' })
            ]),
            node('g', { 'wf:searchText': { op: 'func.func', name: '@g' } }, [
                node('g.0', { 'wf:searchText': { op: 'arith.constant', ssa: '%c1 : i32' }, 'wf:searchDetail': '%c1' })
            ])
        ]
    });
}

const ids = (result: { matches: Array<{ elementId: string }> }): string[] => result.matches.map(match => match.elementId);

describe('findMatches', () => {
    it('finds nodes by name, whatever the case, and never a port or a label', () => {
        expect(ids(findMatches(workflow(), { text: 'PLANNER' }))).toEqual(['a', 'c']);
    });

    it('finds a frame by its group label', () => {
        expect(ids(findMatches(workflow(), { text: 'review' }))).toEqual(['g']);
    });

    it('finds nothing for an empty query or an unfinished expression', () => {
        expect(findMatches(workflow(), { text: '  ' })).toEqual({ matches: [], total: 0 });
        expect(findMatches(workflow(), { text: 'plan(', regex: true })).toEqual({ matches: [], total: 0 });
        expect(findMatches(undefined, { text: 'planner' })).toEqual({ matches: [], total: 0 });
    });

    it('reads the query as an expression when asked', () => {
        expect(ids(findMatches(workflow(), { text: '^(planner|critic)$', regex: true }))).toEqual(['a', 'b']);
    });

    it('matches the field chosen, and the name a producer gives for find', () => {
        expect(ids(findMatches(module(), { text: 'constant', field: 'op' }))).toEqual(['f.0', 'g.0']);
        expect(ids(findMatches(module(), { text: '@g', field: 'name' }))).toEqual(['g']);
        // `%c0` is an operand of the addi, and its own value is not.
        expect(ids(findMatches(module(), { text: '%c0', field: 'ssa' }))).toEqual(['f.0', 'f.1']);
        expect(ids(findMatches(module(), { text: 'constant', field: 'ssa' }))).toEqual([]);
    });

    it('matches every text of a node when no field is chosen, a single text with the name', () => {
        expect(ids(findMatches(module(), { text: '@f' }))).toEqual(['f']);
        const root = model({ id: 'graph', type: 'graph', children: [node('x', { 'cal:entityName': 'x', 'wf:searchText': 'retries on timeout' })] });
        expect(findMatches(root, { text: 'timeout' }).matches[0]).toMatchObject({ elementId: 'x', primary: 'retries on timeout' });
    });

    it('searches inside the scope, and in the whole view when its node is gone', () => {
        const scope = { elementId: 'g', label: 'in @g', name: '@g' };
        expect(ids(findMatches(module(), { text: 'constant', field: 'op', scope }))).toEqual(['g.0']);
        expect(ids(findMatches(module(), { text: 'constant', field: 'op', scope: { ...scope, elementId: 'gone' } }))).toEqual(['f.0', 'g.0']);
    });

    it('searches what the scope holds, not the node of the scope itself', () => {
        const scope = { elementId: 'g', label: 'in @g', name: '@g' };
        expect(ids(findMatches(module(), { text: 'func', field: 'op' }))).toEqual(['f', 'g']);
        expect(ids(findMatches(module(), { text: 'func', field: 'op', scope }))).toEqual([]);
        expect(ids(findMatches(workflow(), { text: 'review', scope: { elementId: 'g', label: 'in review' } }))).toEqual([]);
    });

    it('takes the scope from the index when it is given one', () => {
        const root = module();
        const byId = vi.fn(() => root.children![1]);
        expect(ids(findMatches(root, { text: 'constant', field: 'op', scope: { elementId: 'g', label: 'in @g' } }, byId))).toEqual(['g.0']);
        expect(byId).toHaveBeenCalledWith('g');
    });

    it('says where a match is: the nearest named node, its line, and its detail unless the match holds it', () => {
        const [planner] = findMatches(workflow(), { text: 'planner' }).matches;
        expect(planner).toEqual({ elementId: 'a', primary: 'planner', detail: '', context: 'review', line: 11 });
        const [constant] = findMatches(module(), { text: 'arith.constant', field: 'op' }).matches;
        expect(constant).toMatchObject({ primary: 'arith.constant', detail: '%c0', context: '@f' });
        const [value] = findMatches(module(), { text: '%c0 :', field: 'ssa' }).matches;
        expect(value.detail).toBe('');
    });

    it('lists the first matches and counts them all', () => {
        const children = Array.from({ length: FIND_LIMIT + 5 }, (_, i) => node(`n${i}`, { 'cal:entityName': `step ${i}` }));
        const found = findMatches(model({ id: 'graph', type: 'graph', children }), { text: 'step' });
        expect(found.total).toBe(FIND_LIMIT + 5);
        expect(found.matches).toHaveLength(FIND_LIMIT);
        expect(findMatches(model({ id: 'graph', type: 'graph', children }), { text: 'step', limit: 3 }).matches).toHaveLength(3);
    });
});

describe('what the box says', () => {
    it('counts the matches', () => {
        expect(findSummary(0, 0)).toBe('no matches');
        expect(findSummary(1, 1)).toBe('1 match');
        expect(findSummary(7, 7)).toBe('7 matches');
        expect(findSummary(900, 200)).toBe('900 matches, the first 200 listed');
    });

    it('ends a row with its context, or with its line inside a scope of that name', () => {
        const match = { elementId: 'a', primary: 'planner', detail: '', context: 'review', line: 11 };
        expect(findTrailing(match, undefined)).toBe('review');
        expect(findTrailing(match, { elementId: 'g', label: 'in review', name: 'review' })).toBe(':12');
        expect(findTrailing({ ...match, line: undefined }, { elementId: 'g', label: 'in review', name: 'review' })).toBe('');
    });

    it('scopes to the one node selected that holds other nodes', () => {
        const root = workflow();
        const group = root.children![0];
        expect(findScopeOf([group])).toEqual({ elementId: 'g', label: 'in review', name: 'review' });
        expect(findScopeOf([group, root.children![1]])).toBeUndefined();
        expect(findScopeOf([{ id: 'e', type: 'edge' }])).toBeUndefined();
        // A node that holds none is no place to search in.
        expect(findScopeOf([group.children![0]])).toBeUndefined();
        expect(findScopeOf([node('x', {}, [node('y', {})])])).toEqual({ elementId: 'x', label: 'in x', name: undefined });
        expect(findScopeOf([node('loop', { 'wf:searchText': { op: 'scf.for', ssa: '%i' } }, [node('body', {})])]))
            .toEqual({ elementId: 'loop', label: 'in scf.for', name: undefined });
    });

    it('reads a node name before its group label, and a field named name over both', () => {
        expect(findTextsOf(node('x', { 'cal:entityName': 'a', 'wf:groupLabel': 'b' })).name).toBe('a');
        expect(findTextsOf(node('x', { 'cal:entityName': 'a', 'wf:searchText': { name: '@a', op: 'func.func' } }))).toEqual({ name: '@a', op: 'func.func' });
    });

    it('takes the fields a root names that are well formed, once each', () => {
        expect(searchFieldsOf({ 'wf:searchFields': [{ key: 'op', label: 'Op', title: '' }, { key: 'op', label: 'Again' }, { key: '', label: 'x' }, { key: 'ssa' }, null, { key: 'name', label: 'Symbol', title: 'The symbol' }] }))
            .toEqual([{ key: 'op', label: 'Op' }, { key: 'name', label: 'Symbol', title: 'The symbol' }]);
        expect(searchFieldsOf({ 'wf:searchFields': 'op' })).toEqual([]);
        expect(searchFieldsOf(undefined)).toEqual([]);
    });
});

describe('the box', () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    function box(root: FindElement, selected: FindElement[] = []) {
        const revealed: string[] = [];
        const queries: string[] = [];
        let cleared = 0;
        // The selection is cleared by an action, handled after the click
        // returns: `land` is that moment.
        const panel = new DiagramFindPanel({
            getRoot: () => root,
            getSelected: () => selected,
            onReveal: id => revealed.push(id),
            onClearScope: () => cleared++,
            onQuery: text => queries.push(text)
        });
        const select = (...elements: FindElement[]): void => {
            selected.splice(0, selected.length, ...elements);
            panel.refresh();
        };
        const chip = (): string => panel.element.querySelector('.diagram-find-scope-chip')?.textContent ?? '';
        document.body.appendChild(panel.element);
        const input = panel.element.querySelector<HTMLInputElement>('.diagram-find-input')!;
        const type = (text: string): void => {
            input.value = text;
            input.dispatchEvent(new Event('input'));
            vi.advanceTimersByTime(200);
        };
        const rows = (): string[] => Array.from(panel.element.querySelectorAll('.diagram-find-result')).map(row => row.textContent ?? '');
        return { panel, input, type, rows, revealed, queries, select, chip, cleared: () => cleared };
    }

    it('opens on the query, lists what it finds and goes to the first on Enter', () => {
        vi.useFakeTimers();
        const { panel, input, type, rows, revealed, queries } = box(workflow());
        expect(panel.isOpen).toBe(false);
        panel.show();
        expect(panel.isOpen).toBe(true);
        expect(document.activeElement).toBe(input);
        type('planner');
        expect(queries).toEqual(['', 'planner']);
        expect(panel.element.querySelector('.diagram-find-summary')?.textContent).toBe('2 matches');
        expect(rows()).toEqual(['plannerreview', 'Planner 2']);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(revealed).toEqual(['a']);
    });

    it('closes on Escape and tells the palette its text is gone', () => {
        vi.useFakeTimers();
        const { panel, input, type, queries } = box(workflow());
        panel.show();
        type('critic');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(panel.isOpen).toBe(false);
        expect(queries.at(-1)).toBe('');
    });

    it('offers a tab per field, the first chosen, and searches the one clicked', () => {
        vi.useFakeTimers();
        const { panel, type, rows } = box(module());
        panel.show();
        const tabs = Array.from(panel.element.querySelectorAll<HTMLButtonElement>('.diagram-find-field[data-field]'));
        expect(tabs.map(tab => [tab.textContent, tab.classList.contains('active')])).toEqual([['Op', true], ['Symbol', false], ['SSA', false]]);
        expect(tabs[0].title).toBe('The operation');
        type('%c');
        expect(rows()).toEqual([]);
        tabs[2].click();
        // The detail of the addi (`%1`) is dropped: its match holds it already.
        expect(rows()).toEqual(['%c0 : i32@f', '%1 : i32 (%c0, %a)@f', '%c1 : i32@g']);
        expect(tabs[2].getAttribute('aria-pressed')).toBe('true');
    });

    it('offers no tab where the root names no field, and keeps the expression toggle', () => {
        const { panel } = box(workflow());
        panel.show();
        expect(panel.element.querySelectorAll('.diagram-find-field[data-field]')).toHaveLength(0);
        expect(panel.element.querySelector('.diagram-find-regex')).not.toBeNull();
    });

    it('goes on Enter to the first match of the text as it is, not as it was a moment ago', () => {
        vi.useFakeTimers();
        const { panel, input, type, revealed, queries } = box(workflow());
        panel.show();
        type('planner');
        // Typed and entered within the pause the search waits for.
        input.value = 'critic';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(revealed).toEqual(['b']);
        expect(queries).toEqual(['', 'planner', 'critic']);
    });

    it('tells the palette its text with the search, not at every key', () => {
        vi.useFakeTimers();
        const { panel, input, queries } = box(workflow());
        panel.show();
        for (const text of ['p', 'pl', 'pla']) {
            input.value = text;
            input.dispatchEvent(new Event('input'));
            vi.advanceTimersByTime(50);
        }
        expect(queries).toEqual(['']);
        vi.advanceTimersByTime(200);
        expect(queries).toEqual(['', 'pla']);
    });

    it('matches every text where the root names one field, which gets no tab', () => {
        vi.useFakeTimers();
        const root = model({
            id: 'graph',
            type: 'graph',
            args: { 'wf:searchFields': [{ key: 'op', label: 'Op' }] },
            children: [node('x', { 'cal:entityName': 'decode', 'wf:searchText': { op: 'func.func' } })]
        });
        const { panel, type, rows } = box(root);
        panel.show();
        expect(panel.element.querySelectorAll('.diagram-find-field[data-field]')).toHaveLength(0);
        type('decode');
        expect(rows()).toEqual(['decode']);
        type('func');
        expect(rows()).toEqual(['func.func']);
    });

    it('searches inside the selection, and in the whole view once the chip is cleared', () => {
        vi.useFakeTimers();
        const root = module();
        const { panel, type, rows, cleared, select, chip } = box(root, [root.children![1]]);
        panel.show();
        expect(chip()).toBe('in @g');
        type('constant');
        // The context repeats the scope: the row ends with nothing, having no line.
        expect(rows()).toEqual(['arith.constant%c1']);
        // The node stays selected until the action that deselects it is handled.
        panel.element.querySelector<HTMLButtonElement>('.diagram-find-scope-clear')!.click();
        expect(cleared()).toBe(1);
        expect(chip()).toBe('in view');
        expect(rows()).toHaveLength(2);
        type('constan');
        expect(chip()).toBe('in view');
        select();
        expect(chip()).toBe('in view');
        // Selected again by the reader, it is a scope again.
        select(root.children![1]);
        expect(chip()).toBe('in @g');
        expect(rows()).toHaveLength(1);
    });

    it('keeps its scope when it selects a hit itself, and follows the reader\'s next selection', () => {
        vi.useFakeTimers();
        const root = module();
        const [f, g] = root.children!;
        const { panel, type, rows, select, chip } = box(root, [f]);
        const row = (index: number): HTMLButtonElement => panel.element.querySelectorAll<HTMLButtonElement>('.diagram-find-result')[index];
        panel.show();
        type('arith');
        expect(rows()).toHaveLength(2);
        // The reveal selects the hit, as the palette's does, by an action.
        row(0).click();
        select(f.children![0]);
        expect(chip()).toBe('in @f');
        expect(rows()).toHaveLength(2);
        // The next hit, and a model update before its action is handled.
        row(1).click();
        panel.refresh();
        expect(chip()).toBe('in @f');
        select(f.children![1]);
        expect(chip()).toBe('in @f');
        // The reader selects another function: the search follows.
        select(g);
        expect(chip()).toBe('in @g');
        expect(rows()).toHaveLength(1);
    });

    it('takes a node it revealed as the scope once the reader selects it again', () => {
        vi.useFakeTimers();
        const root = module();
        const g = root.children![1];
        const { panel, type, select, chip } = box(root);
        panel.show();
        panel.element.querySelector<HTMLButtonElement>('.diagram-find-field[data-field="name"]')!.click();
        type('@g');
        panel.element.querySelector<HTMLButtonElement>('.diagram-find-result')!.click();
        select(g);
        expect(chip()).toBe('in view');
        select();
        select(g);
        expect(chip()).toBe('in @g');
    });

    it('leaves its rows alone when a search gives the same answer, so that a row keeps the focus', () => {
        vi.useFakeTimers();
        const root = workflow();
        const { panel, type, select } = box(root);
        panel.show();
        type('planner');
        const first = panel.element.querySelector<HTMLButtonElement>('.diagram-find-result')!;
        first.focus();
        first.click();
        select(root.children![0].children![0]);
        expect(panel.element.querySelector('.diagram-find-result')).toBe(first);
        expect(document.activeElement).toBe(first);
        type('critic');
        expect(panel.element.querySelector('.diagram-find-result')).not.toBe(first);
    });

    it('goes to the top of a body, once', () => {
        const { panel } = box(workflow());
        const body = document.createElement('div');
        body.appendChild(document.createElement('span'));
        panel.mount(body);
        panel.mount(body);
        expect(body.firstChild).toBe(panel.element);
        expect(body.childElementCount).toBe(2);
    });
});

describe('the palette', () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    function palette(items: unknown[] = [], zoom = 1) {
        const dispatched: Array<{ kind: string } & Record<string, unknown>> = [];
        const root = workflow();
        (root as { zoom?: number }).zoom = zoom;
        const tools: any = new ViewToolPalette();
        tools.containerElement = document.createElement('div');
        document.body.appendChild(tools.containerElement);
        tools.paletteItems = items;
        tools.searchField = document.createElement('input');
        tools.actionDispatcher = { dispatch: (action: any) => dispatched.push(action) };
        const selectionListeners: Array<() => void> = [];
        const rootListeners: Array<() => void> = [];
        tools.editorContext = {
            modelRoot: root,
            selectedElements: [] as FindElement[],
            onSelectionChanged: (listener: () => void) => selectionListeners.push(listener),
            onModelRootChanged: (listener: () => void) => rootListeners.push(listener)
        };
        tools.createBody();
        const select = (...elements: FindElement[]): void => {
            tools.editorContext.selectedElements = elements;
            selectionListeners.forEach(listener => listener());
        };
        // A model arrives as GLSP brings it: the action is handled while the
        // root it replaces is still the one shown, and the root changes after.
        const update = (newRoot: FindElement): void => {
            tools.handle({ kind: 'updateModel', newRoot });
            tools.editorContext.modelRoot = newRoot;
            rootListeners.forEach(listener => listener());
        };
        return { tools, dispatched, root, select, update, body: (): HTMLElement => tools.bodyDiv as HTMLElement };
    }

    it('opens find with its loupe, at the top of the body, which is then not hidden as empty', () => {
        const { tools, body } = palette();
        expect(body().classList.contains(EMPTY_PALETTE_BODY_CLASS)).toBe(true);
        const loupe = tools.createSearchButton() as HTMLElement;
        expect(loupe.title).toBe('Find in the diagram');
        loupe.click();
        expect(body().firstElementChild?.classList.contains('diagram-find')).toBe(true);
        expect(body().classList.contains(EMPTY_PALETTE_BODY_CLASS)).toBe(false);
        loupe.click();
        expect(body().classList.contains(EMPTY_PALETTE_BODY_CLASS)).toBe(true);
    });

    it('filters its tools by the text of find, and keeps find at the top of the body drawn again', () => {
        vi.useFakeTimers();
        const { tools, body } = palette([{ label: 'Nodes', children: [{ label: 'Agent' }, { label: 'Tool call' }] }]);
        const find = tools.find();
        find.show();
        const input = find.element.querySelector('.diagram-find-input') as HTMLInputElement;
        input.value = 'agent';
        input.dispatchEvent(new Event('input'));
        // The body is drawn again with the search, not at every key.
        expect(body().querySelectorAll('.tool-button')).toHaveLength(2);
        vi.advanceTimersByTime(200);
        expect(Array.from(body().querySelectorAll('.tool-button')).map(button => button.textContent)).toEqual(['Agent']);
        expect(body().firstElementChild).toBe(find.element);
        // GLSP drew a new body: the next key still goes to the query, where the caret was.
        expect(document.activeElement).toBe(input);
        expect(input.selectionStart).toBe(5);
        expect(tools.searchField.value).toBe('agent');
        find.hide();
        expect(Array.from(body().querySelectorAll('.tool-button')).map(button => button.textContent)).toEqual(['Agent', 'Tool call']);
    });

    it('follows the selection while find is open: the chip and the matches are those of the node clicked', () => {
        vi.useFakeTimers();
        const { tools, root, select } = palette();
        const find = tools.find();
        find.show();
        const input = find.element.querySelector('.diagram-find-input') as HTMLInputElement;
        input.value = 'planner';
        input.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(200);
        const chip = (): string => find.element.querySelector('.diagram-find-scope-chip')?.textContent ?? '';
        expect(chip()).toBe('in view');
        expect(find.element.querySelectorAll('.diagram-find-result')).toHaveLength(2);
        select(root.children![0]);
        expect(chip()).toBe('in review');
        expect(find.element.querySelectorAll('.diagram-find-result')).toHaveLength(1);
    });

    it('follows the model while find is open: the matches are those of the model now shown', () => {
        vi.useFakeTimers();
        const { tools, root, update } = palette();
        const find = tools.find();
        find.show();
        const input = find.element.querySelector('.diagram-find-input') as HTMLInputElement;
        input.value = 'planner';
        input.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(200);
        const rows = (): string[] => Array.from(find.element.querySelectorAll('.diagram-find-result')).map(row => row.textContent ?? '');
        expect(rows()).toHaveLength(2);
        const next = workflow();
        (next as { zoom?: number }).zoom = (root as { zoom?: number }).zoom;
        next.children![0].children!.push({ id: 'd', type: 'node:task', args: { 'cal:entityName': 'planner 3' }, parent: next.children![0] });
        update(next);
        expect(rows()).toEqual(['plannerreview', 'planner 3review', 'Planner 2']);
    });

    it('selects a hit and centres it where names are drawn, or fits it where they are not', () => {
        const near = palette([], 0.8);
        near.tools.revealFound('a');
        expect(near.dispatched.map(action => action.kind)).toEqual(['elementSelected', 'center']);
        expect(near.dispatched[0]).toMatchObject({ selectedElementsIDs: ['a'], deselectAll: true });
        expect(near.dispatched[1]).toMatchObject({ elementIds: ['a'], retainZoom: true });
        const far = palette([], 0.2);
        far.tools.revealFound('a');
        expect(far.dispatched[1]).toMatchObject({ kind: 'fit', elementIds: ['a'], maxZoom: 1, padding: 40 });
    });

    it('fits a hit below the zoom a product reads its matches at', () => {
        const { tools, dispatched } = palette([], 0.6);
        tools.findReadableZoom = (): number => 0.8;
        tools.revealFound('a');
        expect(dispatched[1]).toMatchObject({ kind: 'fit', elementIds: ['a'] });
    });
});

describe('the stylesheet', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(path.join(dir, '../src/diagram-find.css'), 'utf8');

    it('is imported with the client styles', () => {
        expect(readFileSync(path.join(dir, '../src/diagram-client.css'), 'utf8')).toContain("@import './diagram-find.css';");
    });

    it('hides the box while it is closed', () => {
        expect(css).toMatch(/\.diagram-find\[hidden\]\s*\{\s*display:\s*none;/);
    });
});
