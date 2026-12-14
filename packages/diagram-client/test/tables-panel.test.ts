// @vitest-environment happy-dom
/**
 * The tables' panel: its button under the chat's, where the product binds
 * tables that are there; the tabs; the rows in view of a long table; a row
 * picked by a click, by the keys and by the product; the order, the filter
 * and the CSV; and what of it is kept.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiagramTable, DiagramTables, DiagramTablesContext } from '../src/diagram-tables';
import { OUTLINE_ROW_HEIGHT } from '../src/outline-rows';
import { ensureFloatingButtonStack } from '../src/floating-panels';
import { CHAT_TOGGLE_ID, NODE_LIST_TOGGLE_ID, placeInButtonStack, TABLES_TOGGLE_ID } from '../src/hierarchy-outline';
import { TABLE_HEAD_HEIGHT, TablesPanel, tablesPlacement } from '../src/tables-panel';

const posted = vi.hoisted(() => [] as any[]);
vi.mock('../src/vscode-ui', () => ({ VscodeUi: { instance: { post: (message: unknown) => { posted.push(message); return true; } } } }));

const LONG = 110_941;
const ROWS = ['co0', 'arb', 'lif0'];
const rows: DiagramTable = {
    id: 'rows', title: 'Rows', length: ROWS.length, idOf: row => ROWS[row], note: '3 rows',
    columns: [
        { id: 'row', title: 'Row', value: row => ROWS[row], cell: row => ({ text: ROWS[row], color: 'red' }) },
        { id: 'busy', title: 'Works', numeric: true, value: row => [13, 75.8, 85.3][row], cell: row => ({ text: `${[13, 75.8, 85.3][row]}%`, share: [0.13, 0.758, 0.853][row] }) }
    ]
};
const firings: DiagramTable = {
    id: 'firings', title: 'Firings', length: LONG, idOf: String, rowOf: Number,
    columns: [{ id: 'begins', title: 'Begins', numeric: true, value: row => row * 2 }]
};

let given: DiagramTable[];
let context: DiagramTablesContext;
let panel: TablesPanel;
const picked = vi.fn();
const opened = vi.fn();

const frame = () => vi.advanceTimersByTime(50);
const el = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const shown = () => all('.workflow-tables-row').map(row => [...row.children].map(cell => cell.textContent).join(' | '));
const toggle = () => el<HTMLButtonElement>(`#${TABLES_TOGGLE_ID}`);
const body = () => el('.workflow-tables-body');
const tab = (title: string) => all('[role=tab]').find(each => each.textContent === title)!;
const key = (target: HTMLElement, name: string, more: object = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
const type = (text: string) => {
    const field = el<HTMLInputElement>('.workflow-tables-filter');
    field.value = text;
    field.dispatchEvent(new Event('input'));
};

function start(bound: Array<Partial<DiagramTables>> = [{ id: 'probe', mount: c => { context = c; }, tables: () => given, picked, opened }]): void {
    panel = new TablesPanel();
    Object.assign(panel as any, { contributed: bound });
    panel.modelRootChanged({});
    if (document.querySelector('.workflow-tables-body')) {
        // happy-dom lays nothing out: ten rows are in view, and it scrolls as far as it is told.
        let top = 0;
        Object.defineProperty(body(), 'clientHeight', { value: TABLE_HEAD_HEIGHT + 10 * OUTLINE_ROW_HEIGHT });
        Object.defineProperty(body(), 'scrollTop', { get: () => top, set: value => { top = value; } });
    }
    frame();
}

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    posted.length = 0;
    picked.mockReset();
    opened.mockReset();
    given = [rows, firings];
    const stack = ensureFloatingButtonStack();
    stack.innerHTML = `<button id="${CHAT_TOGGLE_ID}"></button>`;
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the button of the tables', () => {
    it('is not there for a product that binds none, and hidden while there is no table', () => {
        start([]);
        expect(document.getElementById(TABLES_TOGGLE_ID)).toBeNull();
        given = [];
        start();
        expect(toggle().hidden).toBe(true);
        given = [rows];
        context.changed();
        frame();
        expect(toggle().hidden).toBe(false);
    });

    it('sits directly under the chat\'s, the outlines\' under it', () => {
        start();
        const list = document.createElement('button');
        list.id = NODE_LIST_TOGGLE_ID;
        document.body.append(list);
        placeInButtonStack(list, document, [TABLES_TOGGLE_ID, CHAT_TOGGLE_ID]);
        // The stack is a reversed column: what comes last in it is on top.
        expect([...el('.workflow-fab-stack').children].map(each => each.id)).toEqual([NODE_LIST_TOGGLE_ID, TABLES_TOGGLE_ID, CHAT_TOGGLE_ID]);
    });

    it('opens and closes the panel, as T does, but not while the reader types', () => {
        start();
        expect(el('.workflow-tables-panel').hidden).toBe(true);
        toggle().click();
        expect(el('.workflow-tables-panel').hidden).toBe(false);
        expect([toggle().classList.contains('active'), context.shown()]).toEqual([true, 'rows']);
        expect(document.body.style.getPropertyValue('--workflow-tables-room')).not.toBe('');
        key(el('.workflow-tables-filter'), 't');
        expect(context.shown()).toBe('rows');
        key(document.body, 't', { ctrlKey: true });
        expect(context.shown()).toBe('rows');
        key(document.body, 't');
        expect(context.shown()).toBeUndefined();
        expect(document.body.style.getPropertyValue('--workflow-tables-room')).toBe('');
    });
});

describe('the rows of a table', () => {
    it('are drawn with their cells, under their heads', () => {
        start();
        toggle().click();
        expect(shown()).toEqual(['co0 | 13%', 'arb | 75.8%', 'lif0 | 85.3%']);
        expect(all('[role=columnheader]').map(each => each.textContent)).toEqual(['Row', 'Works']);
        expect(el('.workflow-tables-note').textContent).toBe('3 rows');
        expect(el('.workflow-tables-mark').style.background).toBe('red');
        expect(el('.workflow-tables-filled').style.width).toBe('13%');
    });

    it('are in the page only where the list is scrolled to', () => {
        start();
        context.open('firings');
        frame();
        expect(shown().length).toBeLessThan(40);
        expect(el('.workflow-tables-spacer').style.height).toBe(`${LONG * OUTLINE_ROW_HEIGHT}px`);
        body().scrollTop = 50_000 * OUTLINE_ROW_HEIGHT;
        body().dispatchEvent(new Event('scroll'));
        frame();
        expect(shown()).toContain('100,000');
        expect(shown()).not.toContain('0');
        expect(shown().length).toBeLessThan(40);
    });

    it('are written as text, whatever is in them', () => {
        given = [{ ...rows, length: 1, columns: [{ id: 'x', title: '<b>X</b>', value: () => '<img src=x onerror=alert(1)>' }] }];
        start();
        toggle().click();
        expect(document.querySelector('.workflow-tables-panel img, .workflow-tables-panel b')).toBeNull();
        expect(shown()).toEqual(['<img src=x onerror=alert(1)>']);
    });

    it('say why there are none', () => {
        given = [{ ...rows, length: 0, empty: 'The run is being read.' }];
        start();
        toggle().click();
        expect(el('.workflow-tables-empty').textContent).toBe('The run is being read.');
        given = [rows];
        context.changed();
        frame();
        expect([el('.workflow-tables-empty').hidden, shown().length]).toEqual([true, 3]);
    });

    it('are read once for many changes, and not while the panel is closed', () => {
        const value = vi.fn((row: number) => row);
        const tables = vi.fn(() => [{ ...rows, columns: [{ id: 'v', title: 'V', value }] }]);
        start([{ id: 'probe', mount: c => { context = c; }, tables }]);
        const before = tables.mock.calls.length;
        context.changed();
        context.changed();
        frame();
        // What tables there are is asked all the same: none, and the button goes.
        expect([tables.mock.calls.length, value.mock.calls.length]).toEqual([before + 1, 0]);
        toggle().click();
        expect(tables).toHaveBeenCalledTimes(before + 1);
        expect(value).toHaveBeenCalled();
        context.changed();
        context.changed();
        frame();
        expect(tables).toHaveBeenCalledTimes(before + 2);
    });

    it('stay away, with a word in the console, where the product fails', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        start([{ id: 'probe', tables: () => { throw new Error('no'); } }]);
        expect(toggle().hidden).toBe(true);
        expect(warn.mock.calls[0][0]).toContain('"probe" failed in tables');
    });
});

describe('a row picked', () => {
    it('is marked and told, by a click and by the arrow keys', () => {
        start();
        toggle().click();
        all('.workflow-tables-row')[1].click();
        expect(picked.mock.calls).toEqual([['rows', 'arb']]);
        expect(el('.workflow-tables-row.picked').textContent).toContain('arb');
        key(body(), 'ArrowDown');
        key(body(), 'ArrowDown');
        key(body(), 'Home');
        expect(picked.mock.calls.slice(1)).toEqual([['rows', 'lif0'], ['rows', 'co0']]);
        expect(body().getAttribute('aria-activedescendant')).toBe(el('.workflow-tables-row.picked').id);
    });

    it('by the product is brought into sight and not told back', () => {
        start();
        context.open('firings');
        frame();
        context.select('firings', '90000');
        frame();
        expect(el('.workflow-tables-row.picked').textContent).toBe('180,000');
        expect(body().scrollTop).toBeGreaterThan(80_000 * OUTLINE_ROW_HEIGHT);
        expect(picked).not.toHaveBeenCalled();
        context.select('firings', undefined);
        frame();
        expect(document.querySelector('.workflow-tables-row.picked')).toBeNull();
    });

    it('in a table not shown is there when its tab is opened', () => {
        start();
        toggle().click();
        context.select('firings', '70000');
        frame();
        expect(document.querySelector('.workflow-tables-row.picked')).toBeNull();
        tab('Firings').click();
        expect(el('.workflow-tables-row.picked').textContent).toBe('140,000');
    });

    it('stays marked when the rows change their places', () => {
        start();
        toggle().click();
        all('.workflow-tables-row')[0].click();
        given = [{ ...rows, idOf: row => ['new', 'arb', 'co0'][row] }];
        context.changed();
        frame();
        expect(all('.workflow-tables-row').map(row => row.classList.contains('picked'))).toEqual([false, false, true]);
    });
});

describe('the order and the filter', () => {
    it('follow a click on a head, the largest figure first', () => {
        start();
        toggle().click();
        const head = () => el('[data-column="busy"]');
        head().click();
        expect([shown()[0], head().getAttribute('aria-sort')]).toEqual(['lif0 | 85.3%', 'descending']);
        expect(document.activeElement).toBe(head());
        head().click();
        expect([shown()[0], head().getAttribute('aria-sort')]).toEqual(['co0 | 13%', 'ascending']);
        head().click();
        expect(head().getAttribute('aria-sort')).toBe('none');
    });

    it('begin as the table says', () => {
        given = [{ ...rows, sort: { column: 'busy', descending: true } }];
        start();
        toggle().click();
        expect(shown()[0]).toBe('lif0 | 85.3%');
    });

    it('begin as the table says where it says so later, until the reader chooses', () => {
        start();
        toggle().click();
        context.select('rows', 'arb');
        frame();
        expect(shown()[0]).toBe('co0 | 13%');
        given = [{ ...rows, sort: { column: 'busy', descending: true } }];
        context.changed();
        frame();
        expect(shown()[0]).toBe('lif0 | 85.3%');
        // The third turn of a head: the rows as they are given, which holds too.
        el('[data-column="busy"]').click();
        el('[data-column="busy"]').click();
        expect([shown()[0], el('[data-column="busy"]').getAttribute('aria-sort')]).toEqual(['co0 | 13%', 'none']);
        context.changed();
        frame();
        expect(el('[data-column="busy"]').getAttribute('aria-sort')).toBe('none');
    });

    it('keep to the words typed, and say how many rows are left', () => {
        start();
        toggle().click();
        type('lif');
        expect([shown(), el('.workflow-tables-note').textContent]).toEqual([['lif0 | 85.3%'], '1 of 3']);
        type('nothing like it');
        expect(el('.workflow-tables-empty').textContent).toBe('Nothing here has these words.');
        key(el('.workflow-tables-filter'), 'Escape');
        expect(shown()).toHaveLength(3);
    });

    it('wait for a pause over a long table, and hold for the table they were typed over', () => {
        start();
        context.open('firings');
        frame();
        type('180000');
        expect(shown().length).toBeGreaterThan(1);
        tab('Rows').click();
        expect([shown().length, el<HTMLInputElement>('.workflow-tables-filter').value]).toEqual([3, '']);
        tab('Firings').click();
        expect([shown(), el<HTMLInputElement>('.workflow-tables-filter').value]).toEqual([['180,000'], '180000']);
    });

    it('are those of the CSV file', () => {
        start();
        toggle().click();
        el('[data-column="busy"]').click();
        type('0');
        el('[title="Export the rows as CSV"]').click();
        expect(posted).toEqual([{ type: 'dialogram.table.extracted', payload: { csv: 'Row,Works\r\nlif0,85.3\r\nco0,13\r\n', name: 'rows', rows: 2 } }]);
    });
});

describe('what is kept', () => {
    it('is the tab and that it was open, for the next diagram', () => {
        start();
        context.open('firings');
        expect(opened.mock.calls).toEqual([['firings']]);
        document.body.replaceChildren();
        ensureFloatingButtonStack();
        start();
        expect(context.shown()).toBe('firings');
        expect(tab('Firings').getAttribute('aria-selected')).toBe('true');
    });

    it('waits for the tables where the product has them later, and for the one that was shown', () => {
        localStorage.setItem('dialogram.tables.open', '1');
        localStorage.setItem('dialogram.tables.tab', 'firings');
        given = [];
        start();
        expect([toggle().hidden, context.shown()]).toEqual([true, undefined]);
        given = [rows];
        context.changed();
        frame();
        expect([toggle().hidden, context.shown()]).toEqual([false, 'rows']);
        given = [rows, firings];
        context.changed();
        frame();
        expect([context.shown(), opened.mock.calls]).toEqual(['firings', [['rows'], ['firings']]]);
    });
});

describe('tables that come and go', () => {
    const room = () => document.body.style.getPropertyValue('--workflow-tables-room');
    it('take the panel, its button and its room with them, and bring them back', () => {
        start();
        toggle().click();
        expect(room()).not.toBe('');
        given = [];
        context.changed();
        frame();
        expect([toggle().hidden, context.shown(), room()]).toEqual([true, undefined, '']);
        given = [rows];
        context.changed();
        frame();
        expect([toggle().hidden, context.shown(), room() !== '']).toEqual([false, 'rows', true]);
    });

    it('take the button with them while the panel is closed', () => {
        start();
        given = [];
        context.changed();
        frame();
        expect(toggle().hidden).toBe(true);
    });

    it('are opened by name as soon as they are there, and before that once they are', () => {
        given = [rows];
        start();
        given = [rows, firings];
        context.changed();
        context.open('firings');
        expect([context.shown(), opened.mock.calls]).toEqual(['firings', [['firings']]]);
        given = [];
        context.changed();
        frame();
        context.open('rows');
        expect(context.shown()).toBeUndefined();
        given = [rows, firings];
        context.changed();
        frame();
        expect(context.shown()).toBe('rows');
    });

    it('keep the words typed over them to themselves', () => {
        start();
        context.open('firings');
        type('180000');
        given = [rows];
        context.changed();
        frame();
        expect([context.shown(), shown().length, el<HTMLInputElement>('.workflow-tables-filter').value]).toEqual(['rows', 3, '']);
        given = [rows, firings];
        context.changed();
        frame();
        expect([shown(), el<HTMLInputElement>('.workflow-tables-filter').value]).toEqual([['180,000'], '180000']);
    });
});

describe('its start', () => {
    it('is the diagram, and not the empty placeholder before it', () => {
        panel = new TablesPanel();
        Object.assign(panel as any, { contributed: [{ id: 'probe', tables: () => given }] });
        panel.modelRootChanged({ type: 'NONE' });
        expect(toggle()).toBeNull();
        panel.modelRootChanged({ type: 'graph' });
        expect(toggle().hidden).toBe(false);
    });

    it('puts the button into a stack that is made after it', () => {
        document.body.replaceChildren();
        start();
        expect(toggle().parentElement).toBe(document.body);
        document.body.replaceChildren(toggle(), el(`#workflow-tables-panel`));
        ensureFloatingButtonStack().innerHTML = `<button id="${CHAT_TOGGLE_ID}"></button>`;
        panel.modelRootChanged({ type: 'graph' });
        frame();
        expect(toggle().parentElement!.className).toContain('workflow-fab-stack');
    });
});

describe('where the panel stands', () => {
    const canvas = { left: 360, right: 1342, height: 877 };
    it('is on the canvas, beside the property panel and the buttons', () => {
        expect(tablesPlacement(canvas, { left: 1296, width: 32 }, { width: 1342 }, 292)).toEqual({ left: 372, right: 54, height: 292 });
        expect(tablesPlacement(canvas, undefined, { width: 1342 }, 292).right).toBe(60);
    });
    it('leaves the drawing its part, and is never too low to read', () => {
        expect(tablesPlacement(canvas, undefined, { width: 1342 }, 2000).height).toBe(614);
        expect(tablesPlacement(canvas, undefined, { width: 1342 }, 10).height).toBe(140);
        expect(tablesPlacement({ ...canvas, height: 100 }, undefined, { width: 1342 }, 292).height).toBe(140);
    });
});
