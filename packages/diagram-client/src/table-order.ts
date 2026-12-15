/**
 * The rows of a table (`diagram-tables.ts`) as the panel has them: those the
 * filter keeps, in the order of a column; how wide the columns are; and the
 * CSV file of them. Pure: no DOM.
 */
import type { DiagramTable, TableCell, TableColumn } from './diagram-tables';

/** The order the reader chose, or the table came with. */
export interface TableSort {
    readonly column: string;
    readonly descending: boolean;
}

/** Rows looked at for the width of the columns: as many again in a long table say nothing new. */
const MEASURED_ROWS = 200;
/** What is added to the widest text of a column: the space either side of it. */
const CELL_ROOM = 24;
/** The bar of a cell with a `share`, and its gap; the mark of a colour or an icon, and its gap. */
const BAR_ROOM = 98;
const MARK_ROOM = 22;
const MIN_COLUMN = 48;
const MAX_COLUMN = 340;

// One for all: `toLocaleString` makes a new one each time, which a long table would wait seconds for.
const figures = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

/** A value as text: a number with its thousands apart, and no more than three places. */
export function valueText(value: string | number | undefined): string {
    if (value === undefined || value === null) {
        return '';
    }
    return typeof value === 'number' ? figures.format(value) : String(value);
}

/** What a cell shows. */
export function cellOf(column: TableColumn, row: number): TableCell {
    return column.cell?.(row) ?? { text: valueText(column.value(row)) };
}

/**
 * The rows the filter keeps, in order. Every word typed has to be in the row,
 * in whichever column: `lif0 update` finds the updates of `lif0`.
 */
export function orderOf(table: DiagramTable, filter: string, sort: TableSort | undefined): Int32Array {
    // A figure is found as it is read and as it is typed: 10,069 and 10069.
    const words = filter.toLowerCase().split(/\s+/).filter(word => word !== '')
        .map(word => [word, /^[\d.,]+$/.test(word) ? word.replace(/,/g, '') : word]);
    let kept = 0;
    const rows = new Int32Array(Math.max(0, table.length));
    for (let row = 0; row < table.length; row += 1) {
        if (words.length) {
            const text = table.columns.map(column => searched(column.value(row))).join('\n').toLowerCase();
            if (!words.every(([typed, plain]) => text.includes(typed) || (plain !== '' && text.includes(plain)))) {
                continue;
            }
        }
        rows[kept] = row;
        kept += 1;
    }
    const found = rows.subarray(0, kept);
    const column = sort && table.columns.find(each => each.id === sort.column);
    if (!column) {
        return found;
    }
    // Asked for once a row: a column may have to work its value out.
    const values = new Map<number, string | number | undefined>();
    found.forEach(row => values.set(row, column.value(row)));
    const way = sort!.descending ? -1 : 1;
    return found.sort((a, b) => {
        const [x, y] = [values.get(a), values.get(b)];
        const [noX, noY] = [isNothing(x), isNothing(y)];
        if (noX || noY) {
            return noX && noY ? a - b : noX ? 1 : -1;
        }
        const by = typeof x === 'number' && typeof y === 'number' ? x - y : compareText(String(x), String(y));
        return by === 0 ? a - b : by * way;
    });
}

/** A value as the filter reads it: a figure of many places also by the three that are shown. */
function searched(value: string | number | undefined): string {
    return typeof value === 'number' && !Number.isInteger(value) ? `${value}\n${Math.round(value * 1000) / 1000}` : String(value ?? '');
}

const isNothing = (value: unknown): boolean => value === undefined || value === null || value === '' || Number.isNaN(value);

/** `lif2` before `lif10`. */
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const compareText = (a: string, b: string): number => collator.compare(a, b);

/** The order after a click on a column's head: its first way, the other, and as the rows come. */
export function nextSort(column: TableColumn, now: TableSort | undefined): TableSort | undefined {
    const first = column.numeric === true;
    if (now?.column !== column.id) {
        return { column: column.id, descending: first };
    }
    return now.descending === first ? { column: column.id, descending: !first } : undefined;
}

/** How wide each column is at least, px, by its head and by rows from all over the table. */
export function columnWidths(table: DiagramTable, measure: (text: string, head: boolean) => number): number[] {
    const step = Math.max(1, Math.floor(table.length / MEASURED_ROWS));
    return table.columns.map(column => {
        // The arrow of the order stands beside the head's words.
        let widest = measure(column.title, true) + 14;
        for (let row = 0; row < table.length; row += step) {
            const cell = cellOf(column, row);
            const room = (cell.share !== undefined ? BAR_ROOM : 0) + (cell.color !== undefined || cell.icon !== undefined ? MARK_ROOM : 0);
            widest = Math.max(widest, measure(cell.text, false) + room);
        }
        return Math.round(Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, widest + CELL_ROOM)));
    });
}

/** The rows in their order as a CSV file (RFC 4180): the heads, then the values, numbers plain. */
export function csvOf(table: DiagramTable, rows: ArrayLike<number>): string {
    const field = (value: string | number | undefined): string => {
        const text = value === undefined || value === null ? '' : String(value);
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [table.columns.map(column => field(column.title)).join(',')];
    for (let i = 0; i < rows.length; i += 1) {
        lines.push(table.columns.map(column => field(column.value(rows[i]))).join(','));
    }
    return `${lines.join('\r\n')}\r\n`;
}
