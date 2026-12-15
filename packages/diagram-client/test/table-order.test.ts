/**
 * A table's rows as the panel has them (table-order.ts): what the filter
 * keeps, the order of a column, the columns' widths and the CSV file.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DiagramTable } from '../src/diagram-tables';
import { cellOf, columnWidths, csvOf, nextSort, orderOf, valueText } from '../src/table-order';

const NAMES = ['lif10.update', 'lif2.emit', 'arb.hi_ext', 'lif2.update', 'mon, the "last"'];
const TIMES: Array<number | undefined> = [10069, 4, undefined, 4, 0.5];
const table: DiagramTable = {
    id: 'actions', title: 'Actions', length: NAMES.length, idOf: row => `a${row}`,
    columns: [
        { id: 'name', title: 'Action', value: row => NAMES[row] },
        { id: 'time', title: 'Time, all', numeric: true, value: row => TIMES[row], cell: row => ({ text: `${valueText(TIMES[row])} cycles`, share: 0.5 }) }
    ]
};
const order = (filter: string, column?: string, descending = false) => [...orderOf(table, filter, column ? { column, descending } : undefined)];

describe('the order of a table\'s rows', () => {
    it('is the table\'s own until a column orders them', () => {
        expect(order('')).toEqual([0, 1, 2, 3, 4]);
        expect(order('', 'no such column')).toEqual([0, 1, 2, 3, 4]);
    });

    it('puts lif2 before lif10, keeps equals as they came, and has what holds nothing last either way', () => {
        expect(order('', 'name')).toEqual([2, 1, 3, 0, 4]);
        expect(order('', 'time')).toEqual([4, 1, 3, 0, 2]);
        expect(order('', 'time', true)).toEqual([0, 1, 3, 4, 2]);
    });

    it('finds a figure of many places by the three that are shown', () => {
        const one: DiagramTable = { id: 'o', title: 'O', length: 1, idOf: String, columns: [{ id: 'v', title: 'V', value: () => 1234.5678 }] };
        expect(['1,234.568', '1234.568', '1234.5678', '1234.57'].map(words => orderOf(one, words, undefined).length)).toEqual([1, 1, 1, 0]);
    });

    it('asks a column once a row, however long the table', () => {
        const value = vi.fn((row: number) => -row);
        const long: DiagramTable = { id: 'l', title: 'L', length: 20_000, idOf: String, columns: [{ id: 'v', title: 'V', value }] };
        expect(orderOf(long, '', { column: 'v', descending: false })[0]).toBe(19_999);
        expect(value).toHaveBeenCalledTimes(20_000);
    });

    it('turns at each click: figures the largest first, words from A, then as they come', () => {
        const [name, time] = table.columns;
        const turns = (column: typeof name) => {
            const seen = [];
            let sort = nextSort(column, { column: 'another', descending: true });
            for (let i = 0; i < 3; i += 1) {
                seen.push(sort?.descending);
                sort = nextSort(column, sort);
            }
            return seen;
        };
        expect(turns(name)).toEqual([false, true, undefined]);
        expect(turns(time)).toEqual([true, false, undefined]);
    });
});

describe('the filter', () => {
    it('keeps the rows with every word typed, in any column, whatever the case', () => {
        expect(order('UPDATE')).toEqual([0, 3]);
        expect(order(' lif2  update ')).toEqual([3]);
        expect(order('nothing')).toEqual([]);
    });

    it('finds a figure as it is read and as it is typed', () => {
        expect(order('10,069')).toEqual([0]);
        expect(order('10069')).toEqual([0]);
    });
});

describe('what a table shows', () => {
    it('writes a value as text where the column has no cell of its own', () => {
        expect(cellOf(table.columns[0], 1)).toEqual({ text: 'lif2.emit' });
        expect([valueText(1234.5678), valueText(undefined), valueText('x')]).toEqual(['1,234.568', '', 'x']);
    });

    it('is as wide as its widest text, its head\'s or a cell\'s with its bar, between limits', () => {
        const widths = columnWidths(table, text => text.length * 10);
        // The name's widest is 15 letters; the bar of a share is 98 wide beside 13.
        expect(widths).toEqual([174, 252]);
        expect(columnWidths({ ...table, length: 0 }, text => text.length)).toEqual([48, 48]);
        expect(columnWidths(table, () => 10_000)).toEqual([340, 340]);
    });

    it('looks at no more than a few hundred rows for it', () => {
        const value = vi.fn(String);
        columnWidths({ id: 'l', title: 'L', length: 100_000, idOf: String, columns: [{ id: 'v', title: 'V', value }] }, () => 1);
        expect(value.mock.calls.length).toBeLessThan(400);
        expect(value.mock.calls.at(-1)![0]).toBeGreaterThan(99_000);
    });
});

describe('the CSV file', () => {
    it('has the values in the order shown, numbers plain, and quotes what needs it', () => {
        expect(csvOf(table, [4, 2, 0])).toBe('Action,"Time, all"\r\n"mon, the ""last""",0.5\r\narb.hi_ext,\r\nlif10.update,10069\r\n');
    });
});
