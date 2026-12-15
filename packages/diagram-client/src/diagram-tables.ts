/**
 * Tables: lists of what a diagram is about, in a panel along the bottom of
 * the canvas, one tab a table.
 *
 * A product binds them in its webview feature module:
 *
 * ```ts
 * bind(DiagramTables).toConstantValue({
 *     id: 'my-tables',
 *     mount(context) { this.context = context; },
 *     tables() { return [rowsTable, firingsTable]; },
 *     picked(table, row) { select(row); }
 * });
 * ```
 *
 * and the platform does the rest: the button in the floating stack, under the
 * chat's, the panel with its tabs, the order by a column, the filter, the
 * rows drawn only where the list is scrolled to, the keys, and the export to
 * a CSV file. The table lists; what one of its rows is, the property panel
 * says, as for anything selected.
 *
 * A table is not its rows but the way to them: how many there are, and what a
 * column says of row `i`. A hundred thousand rows are then no copy of the
 * product's data, and only the rows in view are asked for their cells. Like a
 * surface (`diagram-surface.ts`), which often has the same product behind it,
 * it is plain data, with no Sprotty or GLSP type in it.
 */

/** What a cell shows where its value alone does not do. All of it is text: nothing is read as markup. */
export interface TableCell {
    readonly text: string;
    /** A bar before the text, filled this far: 0 to 1. */
    readonly share?: number;
    /** A mark of this colour before the text, as a row of a drawing has one: a CSS colour. */
    readonly color?: string;
    /** A codicon before the text, without the `codicon-` prefix. */
    readonly icon?: string;
    /** Said in the panel's secondary ink: a nought among figures. */
    readonly dim?: boolean;
}

export interface TableColumn {
    /** The column's own name: what `DiagramTable.sort` gives. */
    readonly id: string;
    readonly title: string;
    /** The tooltip of its head. */
    readonly description?: string;
    /** Figures: to the right, and the largest first at the first click on its head. */
    readonly numeric?: boolean;
    /**
     * What it holds of a row: what the rows are put in order by, what the
     * filter looks in, and what the CSV file has. `undefined` for nothing,
     * which comes last in either order.
     */
    value(row: number): string | number | undefined;
    /** What the cell shows; the value, as text, without it. A number is written with its thousands apart. */
    cell?(row: number): TableCell;
}

export interface DiagramTable {
    /** The table's own name: what `picked` and `context.select` are given. */
    readonly id: string;
    /** The tab's words. */
    readonly title: string;
    /** The tab's tooltip. */
    readonly description?: string;
    readonly columns: readonly TableColumn[];
    /** How many rows there are: 0 to `length - 1`, in the order they have while no column orders them. */
    readonly length: number;
    /** A name for a row that holds while the table changes: the row picked is known by it. */
    idOf(row: number): string;
    /** The row of a name, or -1. Without it the rows are gone through. */
    rowOf?(id: string): number;
    /** A short line beside the filter: what the rows are of. While a filter is on, the panel says how many are left instead. */
    readonly note?: string;
    /** Said in place of rows where there are none: why, or that they are on their way. */
    readonly empty?: string;
    /** The column the rows are in the order of at first. Without it they are as they come. */
    readonly sort?: { readonly column: string; readonly descending?: boolean };
}

/** What the platform gives the tables when it mounts them. */
export interface DiagramTablesContext {
    /**
     * Something of the tables changed: they are asked for again at the next
     * frame, once for several calls.
     * The reader's order, filter and place in the list are kept.
     */
    changed(): void;
    /**
     * Mark a row as the one picked, in its table, and bring it into sight
     * when that table is the one shown; `undefined` marks none. It is not
     * told to `picked`. A row that is not in the table yet is marked once it is.
     */
    select(table: string, row: string | undefined): void;
    /** Open the panel, on this table where it is given; once there is a table, or that one, where there is none yet. */
    open(table?: string): void;
    /** The table shown, or `undefined` while the panel is closed. */
    shown(): string | undefined;
}

/**
 * The contribution point. Bind one in a product's webview feature module:
 * `bind(DiagramTables).toConstantValue(tables)`. With several bound the last
 * one is used.
 */
export const DiagramTables = Symbol.for('dialogram.DiagramTables');

export interface DiagramTables {
    /** Names them in warnings. */
    readonly id: string;
    /** Called once, with the first model. */
    mount?(context: DiagramTablesContext): void;
    /** The tables, in the order of their tabs. None, and there is no button. */
    tables(): readonly DiagramTable[];
    /** A row was picked: clicked, or gone to with the arrow keys. */
    picked?(table: string, row: string): void;
    /** The panel was opened, on this table, or another of its tabs was: what is costly to have can be read now. */
    opened?(table: string): void;
}
