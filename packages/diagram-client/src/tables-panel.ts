/**
 * The tables' panel (`diagram-tables.ts`): along the bottom of the canvas,
 * beside the floating stack, where its button sits under the chat's. Its head
 * has a tab for each table, a filter, the export and the close; under it are
 * the heads of the columns and the rows. It takes the palette's colours, as
 * it is the same kind of thing: a tool over the drawing.
 *
 * It is of the canvas and not of the window: a docked property panel stands
 * beside it, and what keeps the drawing clear of the overlays (Fit, a
 * surface's `freeArea`) counts it as one (`canvas-overlays.ts`).
 *
 * Only the rows in view are in the page, by the arithmetic of the outline
 * panels (`outline-rows.ts`): a table of a hundred thousand rows opens as one
 * of ten does. The rows, their order and the filter are `table-order.ts`.
 */
import { injectable, multiInject, optional } from 'inversify';
import { DiagramTables, type DiagramTable, type DiagramTablesContext } from './diagram-tables';
import { announceFloatingPanelsMoved, raiseFloatingPanel, stackAsFloatingPanel } from './floating-panels';
import { CHAT_TOGGLE_ID, placeInButtonStack, TABLES_TOGGLE_ID } from './hierarchy-outline';
import { OUTLINE_ROW_HEIGHT, rowTop, scrollGeometry, scrollTopFor, visibleRows } from './outline-rows';
import { settingsNamespace } from './profile';
import { diagramName } from './svg-export-command';
import { cellOf, columnWidths, csvOf, nextSort, orderOf, type TableSort } from './table-order';
import { isTypingTarget } from './typing-target';
import { safeStorage } from './view-options-palette';
import { VscodeUi } from './vscode-ui';

export const TABLES_PANEL_ID = 'workflow-tables-panel';
/** A table's rows as CSV, for the extension to save. */
export const TABLE_EXTRACTED = 'dialogram.table.extracted';
/** The key that opens and closes it. */
const SHORTCUT = 't';
/** The heads of the columns, px: they stay above the rows. */
export const TABLE_HEAD_HEIGHT = 26;
/** What is left between the panel and the canvas's edge, and the buttons. */
const GAP = 12;
const BUTTON_GAP = 8;
/** The room of the button stack where it cannot be measured. */
const STACK_ROOM = 60;
const HEIGHT = 292;
const MIN_HEIGHT = 140;
/** Of the canvas: the drawing keeps the rest. */
const MAX_PART = 0.7;
const KEY_STEP = 24;
/** A table longer than this is filtered once the typing pauses. */
const FILTERED_AT_ONCE = 5_000;
const FILTER_PAUSE_MS = 150;

/** Where the panel stands, in the window's pixels. */
export function tablesPlacement(
    canvas: { left: number; right: number; height: number },
    stack: { left: number; width: number } | undefined,
    window: { width: number },
    height: number
): { left: number; right: number; height: number } {
    const buttons = stack && stack.width > 0 ? window.width - stack.left + BUTTON_GAP : window.width - canvas.right + STACK_ROOM;
    const most = Math.max(MIN_HEIGHT, Math.round(canvas.height * MAX_PART));
    return { left: Math.round(canvas.left + GAP), right: Math.round(Math.max(GAP, buttons)), height: Math.round(Math.min(most, Math.max(MIN_HEIGHT, height))) };
}

/** A table as it is shown: its rows in order, and its columns' widths. */
interface View {
    readonly table: DiagramTable;
    readonly rows: Int32Array;
    readonly columns: string;
    readonly width: number;
}
/** What the reader did with a table, kept while another is shown. */
interface Kept {
    /** The order the reader chose, null for the rows as they are given; none yet: the order the product gives, whenever it does. */
    sort?: TableSort | null;
    filter: string;
    scrollTop: number;
    picked?: string;
    /** The widest each column has been: a list that changes as it is read does not jump about. */
    widths: Map<string, number>;
}

@injectable()
export class TablesPanel {
    @multiInject(DiagramTables) @optional()
    protected readonly contributed: readonly DiagramTables[] | undefined;

    private source: DiagramTables | undefined;
    private started = false;
    private tables: readonly DiagramTable[] = [];
    /** The table shown, or the one that is when the panel opens. */
    private tab: string | undefined;
    /** The one the reader chose last, here or in another diagram: shown whenever it is there. */
    private chosen: string | undefined;
    /** Whether the reader has the panel open. It stands there once there is a table (`stand`). */
    private open = false;
    private height = HEIGHT;
    private readonly kept = new Map<string, Kept>();
    private view: View | undefined;
    /** The tables are to be asked for again, or the rows of the one shown put in order again. */
    private stale = { tables: true, rows: true };
    private reveal = false;
    private queued = false;
    private filterTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly storage = safeStorage();

    private panel!: HTMLElement;
    private toggle!: HTMLButtonElement;
    private tabs!: HTMLElement;
    private note!: HTMLElement;
    private filter!: HTMLInputElement;
    private export!: HTMLButtonElement;
    private body!: HTMLElement;
    private heads!: HTMLElement;
    private spacer!: HTMLElement;
    private empty!: HTMLElement;

    /** The first model starts it; a later one changes nothing in the tables: the product says when they did. */
    modelRootChanged(root: { readonly type?: string }): void {
        // Sprotty's empty placeholder comes before it.
        if (root.type === 'NONE' || typeof document === 'undefined' || !document.body) {
            return;
        }
        if (!this.started) {
            this.start();
        }
        if (this.source) {
            // The stack and the chat's button are put in place by others that hear of the model too.
            requestAnimationFrame(() => {
                placeInButtonStack(this.toggle, document, [CHAT_TOGGLE_ID]);
                this.place();
            });
        }
    }

    private start(): void {
        this.started = true;
        this.source = (this.contributed ?? []).filter(each => typeof each?.tables === 'function').at(-1);
        if (!this.source) {
            return;
        }
        this.build();
        this.height = Number(this.read('height')) || HEIGHT;
        this.chosen = this.read('tab') ?? undefined;
        this.open = this.read('open') === '1';
        this.call('mount', source => source.mount?.(this.context()));
        this.load();
    }

    private context(): DiagramTablesContext {
        return {
            changed: () => {
                this.stale.tables = true;
                this.queue();
            },
            select: (table, row) => {
                this.keptOf(table).picked = row;
                if (table === this.tab) {
                    this.reveal = row !== undefined;
                    this.queue();
                }
            },
            open: table => {
                if (this.stale.tables) {
                    this.load();
                }
                if (table !== undefined) {
                    this.show(table);
                }
                this.setOpen(true);
            },
            shown: () => (this.panel.hidden ? undefined : this.tab)
        };
    }

    // ── The tables ──────────────────────────────────────────────────────

    private has(id: string | undefined): boolean {
        return this.tables.some(table => table.id === id);
    }

    /** Ask for the tables: what they are called and how many there are may have changed with their rows. */
    private load(): void {
        this.stale.tables = false;
        this.stale.rows = true;
        const was = this.tab;
        this.tables = this.call('tables', source => source.tables()) ?? [];
        this.tab = [this.chosen, was].find(id => this.has(id)) ?? this.tables[0]?.id;
        if (this.tab !== was && was !== undefined && this.filterTimer !== undefined) {
            // What is being typed is for the table that goes.
            clearTimeout(this.filterTimer);
            this.filterTimer = undefined;
            this.keptOf(was).filter = this.filter.value.trim();
        }
        this.toggle.hidden = this.tables.length === 0;
        placeInButtonStack(this.toggle, document, [CHAT_TOGGLE_ID]);
        this.drawTabs();
        const stood = !this.panel.hidden;
        this.stand();
        if (stood && this.tab !== undefined && this.tab !== was) {
            this.drawTab(this.tab);
        }
    }

    private keptOf(table: string): Kept {
        let kept = this.kept.get(table);
        if (!kept) {
            kept = { filter: '', scrollTop: 0, widths: new Map() };
            this.kept.set(table, kept);
        }
        return kept;
    }

    private sortOf({ id, sort }: DiagramTable): TableSort | undefined {
        const chosen = this.keptOf(id).sort;
        return chosen === undefined ? sort && { column: sort.column, descending: sort.descending === true } : chosen ?? undefined;
    }

    private show(id: string): void {
        this.chosen = id;
        this.write('tab', id);
        if (id === this.tab || !this.has(id)) {
            return;
        }
        this.settleFilter();
        this.tab = id;
        this.stale.rows = true;
        this.drawTabs();
        if (!this.panel.hidden) {
            this.drawTab(id);
        }
    }

    /** Draw the tab just opened, or the panel on it: where the reader left its list, as far as the row picked is in sight there. */
    private drawTab(id: string): void {
        const kept = this.keptOf(id);
        const { scrollTop } = kept;
        this.filter.value = kept.filter;
        this.draw();
        this.body.scrollTop = scrollTop;
        this.reveal = kept.picked !== undefined;
        this.drawRows();
        this.call('opened', source => source.opened?.(id));
    }

    private arrange(): View | undefined {
        const table = this.tables.find(each => each.id === this.tab);
        if (!table) {
            return undefined;
        }
        const kept = this.keptOf(table.id);
        const least = columnWidths(table, (text, head) => this.measure(text, head));
        const widths = table.columns.map((column, i) => Math.max(least[i], kept.widths.get(column.id) ?? 0));
        table.columns.forEach((column, i) => kept.widths.set(column.id, widths[i]));
        return {
            table,
            rows: orderOf(table, kept.filter, this.sortOf(table)),
            // What the panel is wider than all of them goes to the columns by their widths.
            columns: widths.map(width => `minmax(${width}px, ${width}fr)`).join(' '),
            width: widths.reduce((sum, width) => sum + width, 0)
        };
    }

    private brush: CanvasRenderingContext2D | null | undefined;
    /** How wide a text is drawn; by its length where the page cannot say. */
    private measure(text: string, head: boolean): number {
        if (this.brush === undefined) {
            this.brush = document.createElement('canvas').getContext?.('2d') ?? null;
        }
        if (!this.brush) {
            return text.length * 7;
        }
        const family = getComputedStyle(this.panel).fontFamily || 'sans-serif';
        this.brush.font = head ? `600 11px ${family}` : `12px ${family}`;
        return this.brush.measureText(text).width;
    }

    // ── Drawing ─────────────────────────────────────────────────────────

    private queue(): void {
        if (this.queued) {
            return;
        }
        this.queued = true;
        requestAnimationFrame(() => {
            this.queued = false;
            this.draw();
        });
    }

    private draw(): void {
        if (this.stale.tables) {
            this.load();
        }
        if (this.panel.hidden) {
            return;
        }
        if (this.stale.rows) {
            this.stale.rows = false;
            this.view = this.arrange();
            this.drawHeads();
        }
        this.drawNote();
        this.drawRows();
    }

    private drawTabs(): void {
        const had = this.tabs.contains(document.activeElement);
        this.tabs.replaceChildren(...this.tables.map(table => {
            const tab = element('button', 'workflow-tables-tab', table.title);
            tab.type = 'button';
            tab.dataset.table = table.id;
            tab.id = `${TABLES_PANEL_ID}-tab-${table.id}`;
            tab.title = table.description ?? '';
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-controls', this.body.id);
            const on = table.id === this.tab;
            tab.setAttribute('aria-selected', String(on));
            tab.tabIndex = on ? 0 : -1;
            return tab;
        }));
        if (had) {
            this.tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
        }
        if (this.tab !== undefined) {
            this.body.setAttribute('aria-labelledby', `${TABLES_PANEL_ID}-tab-${this.tab}`);
        }
    }

    private drawHeads(): void {
        const { view } = this;
        const sort = view && this.sortOf(view.table);
        this.heads.replaceChildren(...(view?.table.columns ?? []).map(column => {
            const head = element('button', `workflow-tables-head${column.numeric ? ' numeric' : ''}`);
            head.type = 'button';
            head.dataset.column = column.id;
            head.title = column.description ?? '';
            head.setAttribute('role', 'columnheader');
            const on = sort?.column === column.id;
            head.setAttribute('aria-sort', on ? (sort.descending ? 'descending' : 'ascending') : 'none');
            head.append(element('span', 'workflow-tables-words', column.title));
            if (on) {
                head.append(element('span', `codicon codicon-${sort.descending ? 'arrow-down' : 'arrow-up'}`));
            }
            return head;
        }));
        for (const part of [this.heads, this.spacer]) {
            part.style.minWidth = `${view?.width ?? 0}px`;
        }
        this.heads.style.gridTemplateColumns = view?.columns ?? '';
        this.body.setAttribute('aria-rowcount', String((view?.rows.length ?? 0) + 1));
        this.body.setAttribute('aria-colcount', String(view?.table.columns.length ?? 0));
        this.export.disabled = !view?.rows.length;
    }

    private drawNote(): void {
        const { view } = this;
        if (!view) {
            return;
        }
        const filtered = this.keptOf(view.table.id).filter !== '';
        const note = filtered ? `${view.rows.length.toLocaleString('en-US')} of ${view.table.length.toLocaleString('en-US')}` : view.table.note ?? '';
        if (this.note.textContent !== note) {
            this.note.textContent = note;
            this.note.title = note;
        }
        this.empty.textContent = view.rows.length ? '' : filtered && view.table.length ? 'Nothing here has these words.' : view.table.empty ?? 'Nothing to list.';
        this.empty.hidden = view.rows.length > 0;
    }

    /** The rows in view, each placed on the spacer. */
    private drawRows(): void {
        const { view, body } = this;
        if (!view || this.panel.hidden) {
            return;
        }
        const picked = this.keptOf(view.table.id).picked;
        const seen = Math.max(0, body.clientHeight - TABLE_HEAD_HEIGHT);
        const total = view.rows.length;
        this.spacer.style.height = `${scrollGeometry(total, OUTLINE_ROW_HEIGHT, seen).height}px`;
        if (this.reveal) {
            this.reveal = false;
            const place = picked === undefined ? -1 : this.placeOf(view, picked);
            if (place >= 0) {
                const top = scrollTopFor(place, body.scrollTop, seen, OUTLINE_ROW_HEIGHT, total);
                if (top !== body.scrollTop) {
                    body.scrollTop = top;
                }
            }
        }
        const { first, last, offset } = visibleRows(body.scrollTop, seen, OUTLINE_ROW_HEIGHT, total);
        const rows: HTMLElement[] = [];
        for (let place = first; place <= last; place += 1) {
            const row = view.rows[place];
            const id = view.table.idOf(row);
            const line = element('div', `workflow-tables-row${id === picked ? ' picked' : ''}`);
            line.dataset.place = String(place);
            line.setAttribute('role', 'row');
            line.setAttribute('aria-rowindex', String(place + 2));
            line.setAttribute('aria-selected', String(id === picked));
            line.id = `${TABLES_PANEL_ID}-row-${place}`;
            line.style.top = `${TABLE_HEAD_HEIGHT + rowTop(place, body.scrollTop, offset, OUTLINE_ROW_HEIGHT)}px`;
            line.style.minWidth = `${view.width}px`;
            line.style.gridTemplateColumns = view.columns;
            line.append(...view.table.columns.map(column => cellElement(cellOf(column, row), column.numeric === true)));
            rows.push(line);
        }
        body.querySelectorAll('.workflow-tables-row').forEach(line => line.remove());
        body.append(...rows);
        const marked = rows.find(line => line.classList.contains('picked'));
        if (marked) {
            body.setAttribute('aria-activedescendant', marked.id);
        } else {
            body.removeAttribute('aria-activedescendant');
        }
    }

    /** The place in the list of the row with this id, or -1 where the filter left it out. */
    private placeOf({ table, rows }: View, id: string): number {
        let row = table.rowOf?.(id) ?? -1;
        for (let i = 0; !table.rowOf && i < table.length && row < 0; i += 1) {
            row = table.idOf(i) === id ? i : -1;
        }
        return row < 0 ? -1 : rows.indexOf(row);
    }

    // ── The reader ──────────────────────────────────────────────────────

    private pick(place: number): void {
        const { view } = this;
        if (!view || place < 0 || place >= view.rows.length) {
            return;
        }
        const id = view.table.idOf(view.rows[place]);
        this.keptOf(view.table.id).picked = id;
        this.reveal = true;
        this.drawRows();
        this.call('picked', source => source.picked?.(view.table.id, id));
    }

    private onKey(event: KeyboardEvent): void {
        const { view } = this;
        if (!view?.rows.length || event.ctrlKey || event.metaKey || event.altKey || event.target !== this.body) {
            return;
        }
        const picked = this.keptOf(view.table.id).picked;
        const at = picked === undefined ? -1 : this.placeOf(view, picked);
        const page = Math.max(1, Math.floor((this.body.clientHeight - TABLE_HEAD_HEIGHT) / OUTLINE_ROW_HEIGHT) - 1);
        const last = view.rows.length - 1;
        const next: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at < 0 ? last : at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: last };
        if (!(event.key in next)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const place = Math.max(0, Math.min(last, next[event.key]));
        if (place !== at) {
            this.pick(place);
        }
    }

    private onTabKey(event: KeyboardEvent): void {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        const at = this.tables.findIndex(table => table.id === this.tab);
        if (step === undefined || at < 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.show(this.tables[(at + step + this.tables.length) % this.tables.length].id);
    }

    private sortBy(id: string | undefined): void {
        const { view } = this;
        const column = view?.table.columns.find(each => each.id === id);
        if (!view || !column) {
            return;
        }
        const kept = this.keptOf(view.table.id);
        kept.sort = nextSort(column, this.sortOf(view.table)) ?? null;
        this.stale.rows = true;
        this.reveal = kept.picked !== undefined;
        this.body.scrollTop = 0;
        this.draw();
        // The heads are drawn anew: the focus stays on the one pressed.
        this.heads.querySelector<HTMLElement>(`[data-column="${cssString(column.id)}"]`)?.focus({ preventScroll: true });
    }

    private typed(): void {
        clearTimeout(this.filterTimer);
        this.filterTimer = undefined;
        if ((this.view?.table.length ?? 0) > FILTERED_AT_ONCE) {
            this.filterTimer = setTimeout(() => this.settleFilter(), FILTER_PAUSE_MS);
        } else {
            this.applyFilter();
        }
    }

    /** What is typed holds for the table it was typed over. */
    private settleFilter(): void {
        if (this.filterTimer !== undefined) {
            clearTimeout(this.filterTimer);
            this.filterTimer = undefined;
            this.applyFilter();
        }
    }

    private applyFilter(): void {
        if (this.tab === undefined) {
            return;
        }
        const kept = this.keptOf(this.tab);
        const filter = this.filter.value.trim();
        if (filter === kept.filter) {
            return;
        }
        kept.filter = filter;
        this.stale.rows = true;
        this.reveal = kept.picked !== undefined;
        this.body.scrollTop = 0;
        this.draw();
    }

    private save(): void {
        this.settleFilter();
        const { view } = this;
        if (!view?.rows.length) {
            return;
        }
        const name = [diagramName(), view.table.id].filter(Boolean).join('-');
        VscodeUi.instance.post({ type: TABLE_EXTRACTED, payload: { csv: csvOf(view.table, view.rows), name, rows: view.rows.length } });
    }

    // ── The panel ───────────────────────────────────────────────────────

    private setOpen(open: boolean): void {
        this.open = open;
        this.write('open', open ? '1' : '0');
        if (open && this.stale.tables) {
            this.load();
        }
        this.stand();
        if (!this.panel.hidden) {
            raiseFloatingPanel(this.panel);
        }
    }

    /** The panel is there while the reader has it open and there is a table to show. */
    private stand(): void {
        const there = this.open && this.tables.length > 0;
        this.toggle.classList.toggle('active', there);
        this.toggle.setAttribute('aria-expanded', String(there));
        if (there === !this.panel.hidden) {
            return;
        }
        const focused = this.panel.contains(document.activeElement);
        this.panel.hidden = !there;
        if (there) {
            raiseFloatingPanel(this.panel);
            this.place();
            this.drawTab(this.tab!);
        } else {
            document.body.style.removeProperty('--workflow-tables-room');
            if (focused) {
                this.toggle.focus({ preventScroll: true });
            }
            announceFloatingPanelsMoved();
        }
    }

    /** Stand the panel on the canvas, as high as the reader made it. */
    private place(): void {
        if (this.panel.hidden) {
            return;
        }
        const canvas = document.querySelector<HTMLElement>('.sprotty-container, .sprotty')?.getBoundingClientRect();
        const area = canvas && canvas.width > 0 ? canvas : { left: 0, right: window.innerWidth, height: window.innerHeight };
        const stack = this.toggle.parentElement?.classList.contains('workflow-fab-stack') ? this.toggle.parentElement.getBoundingClientRect() : undefined;
        const at = tablesPlacement(area, stack, { width: window.innerWidth }, this.height);
        Object.assign(this.panel.style, { left: `${at.left}px`, right: `${at.right}px`, height: `${at.height}px` });
        // What else stands at the bottom of the canvas (the crumbs, the status line) stands above it.
        document.body.style.setProperty('--workflow-tables-room', `${at.height + BUTTON_GAP}px`);
        this.handle.setAttribute('aria-valuenow', String(at.height));
        announceFloatingPanelsMoved();
    }

    private handle!: HTMLElement;

    /** The top edge follows the pointer. A release outside the webview is not heard, so a move with no button down ends it too. */
    private startResize(down: PointerEvent): void {
        if (down.button !== 0) {
            return;
        }
        down.preventDefault();
        const from = this.panel.getBoundingClientRect().height;
        const move = (event: PointerEvent): void => {
            if ((event.buttons & 1) === 0) {
                return end();
            }
            this.height = from + down.clientY - event.clientY;
            this.place();
        };
        const end = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            window.removeEventListener('blur', end);
            this.panel.classList.remove('resizing');
            this.keepHeight();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        window.addEventListener('blur', end);
        this.panel.classList.add('resizing');
    }

    /** The height it has is the one kept: not how far the pointer went past the limits. */
    private keepHeight(): void {
        this.height = Math.round(this.panel.getBoundingClientRect().height) || this.height;
        this.write('height', String(this.height));
    }

    private build(): void {
        const panel = element('section', 'workflow-tables-panel');
        panel.id = TABLES_PANEL_ID;
        panel.hidden = true;
        panel.setAttribute('aria-label', 'Tables');

        this.handle = element('div', 'workflow-tables-resize');
        Object.entries({ role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Height of the tables', tabindex: '0' }).forEach(([name, value]) => this.handle.setAttribute(name, value));
        this.handle.addEventListener('pointerdown', event => this.startResize(event));
        this.handle.addEventListener('keydown', event => {
            const step = { ArrowUp: KEY_STEP, ArrowDown: -KEY_STEP }[event.key];
            if (step !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                this.height = this.panel.getBoundingClientRect().height + step;
                this.place();
                this.keepHeight();
            }
        });

        const header = element('div', 'workflow-tables-header');
        this.tabs = element('div', 'workflow-tables-tabs');
        this.tabs.setAttribute('role', 'tablist');
        this.tabs.setAttribute('aria-label', 'Tables');
        this.tabs.addEventListener('click', event => {
            const table = (event.target as HTMLElement).closest<HTMLElement>('[data-table]')?.dataset.table;
            if (table !== undefined) {
                this.show(table);
            }
        });
        this.tabs.addEventListener('keydown', event => this.onTabKey(event));
        this.note = element('span', 'workflow-tables-note');
        this.note.setAttribute('role', 'status');
        this.filter = element('input', 'workflow-tables-filter');
        Object.assign(this.filter, { type: 'text', placeholder: 'Filter', spellcheck: false });
        this.filter.setAttribute('aria-label', 'Filter the rows');
        this.filter.addEventListener('input', () => this.typed());
        this.filter.addEventListener('keydown', event => {
            if (event.key === 'Escape' && this.filter.value !== '') {
                event.stopPropagation();
                this.filter.value = '';
                this.applyFilter();
            } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                this.settleFilter();
                this.body.focus({ preventScroll: true });
            }
        });
        this.export = button('export', 'Export the rows as CSV', () => this.save());
        header.append(this.tabs, this.note, this.filter, element('span', 'workflow-tables-separator'), this.export, button('close', 'Close', () => this.setOpen(false)));

        this.body = element('div', 'workflow-tables-body');
        this.body.id = `${TABLES_PANEL_ID}-body`;
        this.body.tabIndex = 0;
        this.body.setAttribute('role', 'grid');
        this.heads = element('div', 'workflow-tables-heads');
        this.heads.setAttribute('role', 'row');
        this.heads.addEventListener('click', event => this.sortBy((event.target as HTMLElement).closest<HTMLElement>('[data-column]')?.dataset.column));
        this.spacer = element('div', 'workflow-tables-spacer');
        this.empty = element('div', 'workflow-tables-empty');
        this.body.append(this.heads, this.spacer, this.empty);
        this.body.addEventListener('click', event => {
            const place = (event.target as HTMLElement).closest<HTMLElement>('.workflow-tables-row')?.dataset.place;
            if (place !== undefined) {
                this.pick(Number(place));
            }
        });
        this.body.addEventListener('keydown', event => this.onKey(event));
        this.body.addEventListener('scroll', () => {
            if (this.tab !== undefined) {
                this.keptOf(this.tab).scrollTop = this.body.scrollTop;
            }
            this.queueRows();
        }, { passive: true });

        panel.append(this.handle, header, this.body);
        this.panel = panel;

        this.toggle = button('table', `Tables (${SHORTCUT.toUpperCase()})`, () => this.setOpen(!this.open));
        this.toggle.id = TABLES_TOGGLE_ID;
        this.toggle.className = 'workflow-fab-btn workflow-hierarchy-outline-toggle workflow-tables-toggle floating';
        this.toggle.hidden = true;
        this.toggle.setAttribute('aria-controls', TABLES_PANEL_ID);
        this.toggle.setAttribute('aria-expanded', 'false');
        document.body.append(panel, this.toggle);
        stackAsFloatingPanel(panel);

        document.addEventListener('keydown', event => {
            if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === SHORTCUT && !isTypingTarget(event.target) && !this.toggle.hidden) {
                event.preventDefault();
                this.setOpen(!this.open);
            }
        });
        window.addEventListener('resize', () => this.place());
        if (typeof ResizeObserver === 'function') {
            // The canvas grows and shrinks beside the docked property panel, with no resize of the window.
            const canvas = document.querySelector('.sprotty-container, .sprotty');
            if (canvas) {
                new ResizeObserver(() => this.place()).observe(canvas);
            }
            new ResizeObserver(() => this.queueRows()).observe(this.body);
        }
    }

    private rowsQueued = false;
    private queueRows(): void {
        if (this.rowsQueued) {
            return;
        }
        this.rowsQueued = true;
        requestAnimationFrame(() => {
            this.rowsQueued = false;
            this.drawRows();
        });
    }

    // ── What is kept, and the product's calls ───────────────────────────

    private read(name: string): string | null {
        try {
            return this.storage?.getItem(`${settingsNamespace()}.tables.${name}`) ?? null;
        } catch {
            return null;
        }
    }

    private write(name: string, value: string): void {
        try {
            this.storage?.setItem(`${settingsNamespace()}.tables.${name}`, value);
        } catch {
            // Kept while the webview lives.
        }
    }

    private call<T>(hook: string, ask: (source: DiagramTables) => T): T | undefined {
        if (!this.source) {
            return undefined;
        }
        try {
            return ask(this.source);
        } catch (error) {
            // eslint-disable-next-line no-console
            console.warn(`[dialogram] the tables "${this.source.id}" failed in ${hook}`, error);
            return undefined;
        }
    }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag);
    made.className = className;
    if (text !== undefined) {
        made.textContent = text;
    }
    return made;
}

function button(codicon: string, title: string, press: () => void): HTMLButtonElement {
    const made = element('button', 'workflow-tables-btn');
    made.type = 'button';
    made.title = title;
    made.setAttribute('aria-label', title);
    made.append(element('span', `codicon codicon-${codicon}`));
    made.addEventListener('click', press);
    return made;
}

/** A value inside a quoted attribute selector. */
const cssString = (value: string): string => value.replace(/["\\]/g, '\\$&');

function cellElement(cell: { text: string; share?: number; color?: string; icon?: string; dim?: boolean }, numeric: boolean): HTMLElement {
    const made = element('span', `workflow-tables-cell${numeric ? ' numeric' : ''}${cell.dim ? ' dim' : ''}`);
    made.setAttribute('role', 'gridcell');
    if (cell.color !== undefined) {
        const mark = element('span', 'workflow-tables-mark');
        mark.style.background = cell.color;
        made.append(mark);
    }
    if (cell.icon !== undefined && /^[a-z0-9-]+$/.test(cell.icon)) {
        made.append(element('span', `codicon codicon-${cell.icon}`));
    }
    if (cell.share !== undefined) {
        const bar = element('span', 'workflow-tables-bar');
        const filled = element('span', 'workflow-tables-filled');
        filled.style.width = `${Math.round(Math.max(0, Math.min(1, cell.share || 0)) * 1000) / 10}%`;
        bar.append(filled);
        made.append(bar);
    }
    const words = element('span', 'workflow-tables-words', cell.text);
    words.title = cell.text;
    made.append(words);
    return made;
}
