/**
 * Find in the diagram: the box the palette's loupe opens.
 *
 * It reads the model, never the drawing. The view draws only what is on
 * screen and legible at the zoom, so a search of the drawing would answer
 * "3 matches" for a query with fifty, and be right about the three it could
 * see. The model holds every element the server built, whatever is drawn.
 *
 * It searches inside the selection. A large diagram has many nodes of one
 * kind, and the useful question is which of them are in the part the reader
 * picked: with one node selected the search starts there, and the chip says
 * so.
 *
 * A node matches by its name (`ENTITY_NAME`, or `GROUP_LABEL` on a frame)
 * and by what the producer adds for find (`SEARCH_TEXT`). A producer that
 * names search fields on the root (`SEARCH_FIELDS`) gets one tab per field,
 * and each tab matches its own text of the node. A hit is selected and
 * centred.
 *
 * A diagram surface may find in what it draws (`DiagramSurface.find`): its
 * hits are listed after the nodes, when it answers.
 *
 * In a palette that lists tools, the same text filters the tools, as GLSP's
 * search field does: one loupe, one box.
 */
import { WorkflowDiagramMetadata, searchFieldsOf, type SearchField } from '@dialogram/shared';
import type { SurfaceFound, SurfaceFoundHit } from './diagram-surface';
import { focusInSight } from './in-sight';

/** What the search reads of an element of the model. */
export interface FindElement {
    id: string;
    type?: string;
    args?: Record<string, unknown>;
    parent?: FindElement;
    children?: readonly FindElement[];
}

export interface FindMatch {
    elementId: string;
    /** The text that matched. */
    primary: string;
    /** The node's `SEARCH_DETAIL`, unless the match already holds it. */
    detail: string;
    /** The name of the nearest named node around it. */
    context: string;
    /** Its zero-based source line, where the node says it (`SOURCE_RANGE`). */
    line?: number;
}

export interface FindScope {
    /** The node the search is confined to, or none for the whole view. */
    elementId?: string;
    /** What the chip reads. */
    label: string;
    /** The name of that node, so that rows drop a context that repeats it. */
    name?: string;
}

export interface FindQuery {
    text: string;
    /** The field matched, or none for the name and every text of a node. */
    field?: string;
    regex?: boolean;
    scope?: FindScope;
    /** At most this many matches are listed; all of them are counted. */
    limit?: number;
}

/** The field that stands for the name of a node. */
export const NAME_FIELD = 'name';
/** What a node's `SEARCH_TEXT` is called when it is one text. */
const TEXT_FIELD = 'text';
/** How many matches are listed, so that a one-letter query on a large model does not build a list nobody reads. */
export const FIND_LIMIT = 200;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Elements worth matching: nodes, not ports, labels or edges. */
function isFindable(element: FindElement): boolean {
    return str(element.type).startsWith('node:');
}

/** The texts a node is found by, by field: its name first. */
export function findTextsOf(element: FindElement): Record<string, string> {
    const args = element.args ?? {};
    const given = args[WorkflowDiagramMetadata.SEARCH_TEXT];
    const texts: Record<string, string> = {
        [NAME_FIELD]: str(args[WorkflowDiagramMetadata.ENTITY_NAME]) || str(args[WorkflowDiagramMetadata.GROUP_LABEL])
    };
    if (typeof given === 'string') {
        texts[TEXT_FIELD] = given;
    } else if (given && typeof given === 'object' && !Array.isArray(given)) {
        for (const [key, value] of Object.entries(given as Record<string, unknown>)) {
            if (typeof value === 'string') {
                texts[key] = value;
            }
        }
    }
    return texts;
}

/** The name of a node for find: its `name` text. */
export function findNameOf(element: FindElement): string {
    return findTextsOf(element)[NAME_FIELD] ?? '';
}

/** The name of the nearest named node around this one. */
function contextOf(element: FindElement): string {
    for (let current = element.parent; current; current = current.parent) {
        const name = isFindable(current) ? findNameOf(current) : '';
        if (name) {
            return name;
        }
    }
    return '';
}

function lineOf(element: FindElement): number | undefined {
    const range = element.args?.[WorkflowDiagramMetadata.SOURCE_RANGE] as { start?: { line?: unknown } } | undefined;
    const line = range?.start?.line;
    return typeof line === 'number' && Number.isInteger(line) && line >= 0 ? line : undefined;
}

/** The test a query makes, or none for an empty query or an unfinished expression. */
function testOf(text: string, regex: boolean): ((value: string) => boolean) | undefined {
    const trimmed = text.trim();
    if (trimmed === '') {
        return undefined;
    }
    if (regex) {
        try {
            const expression = new RegExp(trimmed, 'i');
            return value => expression.test(value);
        } catch {
            // An unfinished expression is the normal state while typing, not an error.
            return undefined;
        }
    }
    const needle = trimmed.toLowerCase();
    return value => value.toLowerCase().includes(needle);
}

/** The node of a scope, while the model holds it. */
function scopeNodeOf(root: FindElement, scope: FindScope | undefined, byId: ((id: string) => FindElement | undefined) | undefined): FindElement | undefined {
    return scope?.elementId ? byId?.(scope.elementId) ?? findById(root, scope.elementId) : undefined;
}

/**
 * The elements to start from: what the scope's node holds, while it is
 * there, else the root. The node itself is not searched: the reader has it
 * selected, and asked for what is inside it.
 */
function startOf(root: FindElement, scope: FindScope | undefined, byId: ((id: string) => FindElement | undefined) | undefined): readonly FindElement[] {
    const node = scopeNodeOf(root, scope, byId);
    return node ? node.children ?? [] : [root];
}

function findById(root: FindElement, id: string): FindElement | undefined {
    const stack: FindElement[] = [root];
    while (stack.length > 0) {
        const element = stack.pop()!;
        if (element.id === id) {
            return element;
        }
        stack.push(...(element.children ?? []));
    }
    return undefined;
}

/**
 * The matches of a query, in the order the model holds them, the first
 * `limit` listed and all counted.
 */
export function findMatches(
    root: FindElement | undefined,
    query: FindQuery,
    byId?: (id: string) => FindElement | undefined
): { matches: FindMatch[]; total: number } {
    const test = root ? testOf(query.text, query.regex === true) : undefined;
    if (!root || !test) {
        return { matches: [], total: 0 };
    }
    const limit = query.limit ?? FIND_LIMIT;
    const matches: FindMatch[] = [];
    let total = 0;
    const stack: FindElement[] = [...startOf(root, query.scope, byId)].reverse();
    while (stack.length > 0) {
        const element = stack.pop()!;
        if (isFindable(element)) {
            const texts = findTextsOf(element);
            const candidates = query.field !== undefined ? [texts[query.field] ?? ''] : Object.values(texts);
            const primary = candidates.find(text => text !== '' && test(text));
            if (primary !== undefined) {
                total++;
                if (matches.length < limit) {
                    const detail = str(element.args?.[WorkflowDiagramMetadata.SEARCH_DETAIL]);
                    matches.push({
                        elementId: element.id,
                        primary,
                        detail: detail !== '' && !primary.includes(detail) ? detail : '',
                        context: contextOf(element),
                        line: lineOf(element)
                    });
                }
            }
        }
        const children = element.children ?? [];
        for (let i = children.length - 1; i >= 0; i--) {
            stack.push(children[i]);
        }
    }
    return { matches, total };
}

/** Whether a node holds other nodes, so that a search inside it can find any. */
function holdsNodes(element: FindElement): boolean {
    const stack: FindElement[] = [...(element.children ?? [])];
    while (stack.length > 0) {
        const child = stack.pop()!;
        if (isFindable(child)) {
            return true;
        }
        stack.push(...(child.children ?? []));
    }
    return false;
}

/**
 * The scope of the selection: the node selected, when exactly one is and it
 * holds other nodes. A node that holds none is no place to search in: the
 * search stays in the whole view.
 */
export function findScopeOf(selected: readonly FindElement[]): FindScope | undefined {
    const nodes = selected.filter(isFindable);
    if (nodes.length !== 1 || !holdsNodes(nodes[0])) {
        return undefined;
    }
    const node = nodes[0];
    const texts = findTextsOf(node);
    const name = texts[NAME_FIELD] ?? '';
    // A node with no name reads as the first text it is found by (what kind
    // of step it is), rather than as its id.
    const shown = name || Object.values(texts).find(text => text !== '') || node.id;
    return { elementId: node.id, label: `in ${shown}`, name: name || undefined };
}

/** What the count above the list says. */
export function findSummary(total: number, listed: number): string {
    if (total === 0) {
        return 'no matches';
    }
    if (total > listed) {
        return `${total} matches, the first ${listed} listed`;
    }
    return `${total} match${total === 1 ? '' : 'es'}`;
}

/**
 * What a row says after the match: the context, or, inside a scope whose
 * name is that context already, the line.
 */
export function findTrailing(match: FindMatch, scope: FindScope | undefined): string {
    const inScope = scope?.name !== undefined && match.context === scope.name;
    if (!inScope) {
        return match.context;
    }
    return match.line !== undefined ? `:${match.line + 1}` : '';
}

/** A diagram surface's part of the search: what it finds, and showing it. `find` never rejects. */
export interface FindSurface {
    find(text: string, limit: number): Promise<SurfaceFound>;
    show(id: string): void;
}

/** The surface asked for a text. */
interface Asked {
    readonly text: string;
    /** What it finds: for a text asked again (a new model), what it found before until it answers. */
    found?: SurfaceFound;
    waiting: boolean;
    /** Enter was pressed with nothing listed yet: go to the first hit. */
    goToFirst?: boolean;
}

export interface FindPanelOptions {
    /** The model: read for every query, since it is replaced on every update. */
    getRoot: () => FindElement | undefined;
    /** An element of the model by its id. */
    getById?: (id: string) => FindElement | undefined;
    /** The elements selected, read for every query: the scope is taken from them (`findScopeOf`). */
    getSelected: () => readonly FindElement[];
    /** Select and centre a match. */
    onReveal: (elementId: string) => void;
    /** Clear the selection, so that the whole view is searched. */
    onClearScope: () => void;
    /** The surface to ask beside the model, where there is one that finds. */
    surface?: () => FindSurface | undefined;
    /** The text, each time it changes, and empty when the box closes: a palette filters its tools by it. */
    onQuery?: (text: string) => void;
}

/** The class of the box, at the top of the palette's body. */
export const FIND_PANEL_CLASS = 'diagram-find';

/**
 * The box: the scope's chip, the query, a tab per field, the expression
 * toggle and the list of matches. It is a block of the palette's body, not
 * a window over it, so it extends the palette downwards and the palette
 * stays one thing. It owns its DOM and nothing else.
 */
export class DiagramFindPanel {
    readonly element: HTMLDivElement;
    private readonly input: HTMLInputElement;
    private readonly scopeRow: HTMLDivElement;
    private readonly fieldRow: HTMLDivElement;
    private readonly summary: HTMLDivElement;
    private readonly results: HTMLDivElement;
    private readonly regexButton: HTMLButtonElement;
    private fields: SearchField[] = [];
    private field: string | undefined;
    private regex = false;
    private scope: FindScope | undefined;
    /**
     * A node whose selection is no scope: the hit find selected last, or the
     * scope the reader left with its ×. Both are selected or deselected by
     * an action, which is handled after the click returns: `before` is the
     * selection at the click, and `seen` says the selection has been that
     * node since.
     */
    private passed: { id: string; seen: boolean; before: string } | undefined;
    /** The text the palette was last told (`onQuery`). */
    private told = '';
    /** What the list shows, so that a search with the same answer leaves its rows, and the focus on one, alone. */
    private listed = '';
    /** How many nodes match, and how many of them are listed. */
    private counted = { total: 0, listed: 0 };
    /** The surface as it was asked last, its hits as they are listed, and their rows. */
    private asked: Asked | undefined;
    private listedHits = '';
    private hitRows: HTMLElement[] = [];
    private debounce: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly options: FindPanelOptions) {
        this.element = document.createElement('div');
        this.element.className = FIND_PANEL_CLASS;
        this.element.hidden = true;
        // A click inside must not reach the diagram, which would clear the
        // selection the scope is read from.
        this.element.addEventListener('mousedown', event => event.stopPropagation());

        const heading = document.createElement('div');
        heading.className = 'diagram-find-heading';
        heading.textContent = 'Find';
        this.element.appendChild(heading);

        this.scopeRow = document.createElement('div');
        this.scopeRow.className = 'diagram-find-scope';
        this.element.appendChild(this.scopeRow);

        const inputRow = document.createElement('div');
        inputRow.className = 'diagram-find-query';
        this.input = document.createElement('input');
        this.input.type = 'text';
        this.input.className = 'diagram-find-input';
        this.input.placeholder = 'find in the diagram…';
        this.input.setAttribute('aria-label', 'Find in the diagram');
        this.input.addEventListener('input', () => this.schedule());
        this.input.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                this.hide();
            } else if (event.key === 'Enter') {
                // The list may still be that of the text before the last
                // keys: the search waits for a pause in the typing.
                this.search();
                if (!this.goToFirst() && this.asked?.waiting) {
                    this.asked.goToFirst = true;
                }
            }
        });
        inputRow.appendChild(this.input);

        this.regexButton = document.createElement('button');
        this.regexButton.className = 'diagram-find-field diagram-find-regex';
        this.regexButton.textContent = '.*';
        this.regexButton.title = 'Read the query as a regular expression';
        this.regexButton.setAttribute('aria-pressed', 'false');
        this.regexButton.addEventListener('click', () => {
            this.regex = !this.regex;
            this.regexButton.classList.toggle('active', this.regex);
            this.regexButton.setAttribute('aria-pressed', String(this.regex));
            this.search();
        });
        inputRow.appendChild(this.regexButton);
        this.element.appendChild(inputRow);

        this.fieldRow = document.createElement('div');
        this.fieldRow.className = 'diagram-find-fields';
        this.element.appendChild(this.fieldRow);

        this.summary = document.createElement('div');
        this.summary.className = 'diagram-find-summary';
        this.summary.setAttribute('aria-live', 'polite');
        this.element.appendChild(this.summary);

        this.results = document.createElement('div');
        this.results.className = 'diagram-find-results';
        this.element.appendChild(this.results);
        this.drawFields([]);
    }

    get isOpen(): boolean {
        return !this.element.hidden;
    }

    /** Put the box at the top of a body. */
    mount(host: HTMLElement): void {
        if (this.element.parentElement !== host || host.firstChild !== this.element) {
            host.insertBefore(this.element, host.firstChild);
        }
    }

    /**
     * What the box has of the focus, to be put back once its palette has
     * drawn its body anew. GLSP replaces the whole body, which takes the box
     * out of the page for a moment, and an element out of the page loses the
     * focus for good: the next key would go to the page, not the query.
     */
    keepFocus(): () => void {
        if (typeof document === 'undefined' || document.activeElement !== this.input) {
            return () => undefined;
        }
        const start = this.input.selectionStart;
        const end = this.input.selectionEnd;
        return () => {
            if (this.element.isConnected && document.activeElement !== this.input) {
                this.input.focus({ preventScroll: true });
                this.input.setSelectionRange(start, end);
            }
        };
    }

    show(): void {
        this.element.hidden = false;
        this.told = this.input.value;
        this.options.onQuery?.(this.told);
        focusInSight(this.input);
        this.input.select();
        this.search(true);
    }

    hide(): void {
        this.element.hidden = true;
        if (this.debounce) {
            clearTimeout(this.debounce);
            this.debounce = undefined;
        }
        this.told = '';
        this.asked = undefined;
        this.options.onQuery?.('');
    }

    /** Go to the first hit listed; false when there is none. */
    private goToFirst(): boolean {
        const first = this.results.querySelector<HTMLElement>('.diagram-find-result');
        first?.click();
        return !!first;
    }

    toggle(): void {
        if (this.isOpen) {
            this.hide();
        } else {
            this.show();
        }
    }

    /** Search again, the model (`newModel`) or the selection having changed. */
    refresh(newModel = false): void {
        if (this.isOpen) {
            this.search(newModel);
        }
    }

    private schedule(): void {
        if (this.debounce) {
            clearTimeout(this.debounce);
        }
        if (this.asked) {
            this.asked.goToFirst = false;
        }
        this.debounce = setTimeout(() => this.search(), 150);
    }

    /** One tab per field the root names, none when it names fewer than two. */
    private drawFields(fields: SearchField[]): void {
        this.fields = fields;
        if (this.field === undefined || !fields.some(field => field.key === this.field)) {
            this.field = fields[0]?.key;
        }
        const tabs = fields.length > 1 ? fields.map(field => {
            const tab = document.createElement('button');
            tab.className = 'diagram-find-field';
            tab.textContent = field.label;
            if (field.title) {
                tab.title = field.title;
            }
            tab.dataset.field = field.key;
            const chosen = field.key === this.field;
            tab.classList.toggle('active', chosen);
            tab.setAttribute('aria-pressed', String(chosen));
            tab.addEventListener('click', () => {
                this.field = field.key;
                for (const other of Array.from(this.fieldRow.querySelectorAll<HTMLElement>('[data-field]'))) {
                    const on = other.dataset.field === field.key;
                    other.classList.toggle('active', on);
                    other.setAttribute('aria-pressed', String(on));
                }
                this.search();
            });
            return tab;
        }) : [];
        this.fieldRow.replaceChildren(...tabs);
        this.fieldRow.hidden = tabs.length === 0;
    }

    private drawScope(): void {
        const chip = document.createElement('span');
        chip.className = 'diagram-find-scope-chip';
        chip.textContent = this.scope?.label ?? 'in view';
        const parts: HTMLElement[] = [chip];
        if (this.scope?.elementId) {
            const clear = document.createElement('button');
            clear.className = 'diagram-find-scope-clear';
            clear.textContent = '×';
            clear.title = 'Find in the whole view instead';
            clear.setAttribute('aria-label', clear.title);
            clear.addEventListener('click', () => {
                // The node stays selected until the action that deselects it
                // is handled: until then its selection is no scope.
                this.passed = this.scope?.elementId ? { id: this.scope.elementId, seen: true, before: '' } : undefined;
                this.scope = undefined;
                this.options.onClearScope();
                this.drawScope();
                this.search();
            });
            parts.push(clear);
        }
        this.scopeRow.replaceChildren(...parts);
    }

    /** @param anew whether what the surface found for this text before may be out of date */
    private search(anew = false): void {
        if (this.debounce) {
            clearTimeout(this.debounce);
            this.debounce = undefined;
        }
        const root = this.options.getRoot();
        const fields = searchFieldsOf(root?.args);
        if (JSON.stringify(fields) !== JSON.stringify(this.fields)) {
            this.drawFields(fields);
        }
        // The palette filters its tools by the text searched: told here and
        // not at every key, since it draws its whole body again for it.
        if (this.input.value !== this.told) {
            this.told = this.input.value;
            this.options.onQuery?.(this.told);
        }
        const scope = this.scopeNow(root);
        if (scope?.elementId !== this.scope?.elementId || this.scopeRow.childElementCount === 0) {
            this.scope = scope;
            this.drawScope();
        }
        if (this.input.value.trim() === '') {
            this.listed = '';
            this.listedHits = '';
            this.hitRows = [];
            this.asked = undefined;
            this.summary.textContent = '';
            this.results.replaceChildren();
            return;
        }
        // Tabs are drawn for two fields or more. A root that names one gets
        // none, and a search of that one field alone would be a filter the
        // reader cannot see: every text of a node is matched instead.
        const { matches, total } = findMatches(root, {
            text: this.input.value,
            field: this.fields.length > 1 ? this.field : undefined,
            regex: this.regex,
            scope: this.scope
        }, this.options.getById);
        const listed = JSON.stringify([total, this.scope?.name, matches]);
        if (listed !== this.listed) {
            this.listed = listed;
            this.listedHits = '';
            this.hitRows = [];
            this.results.replaceChildren(...matches.map(match => this.drawMatch(match)));
        }
        this.counted = { total, listed: matches.length };
        this.askSurface(anew);
        this.listHits();
    }

    /**
     * Ask the surface, where the search is one it can answer: in the whole
     * view, and for a text. A field's tab says which text of a node is read,
     * and nothing of the surface.
     */
    private askSurface(anew: boolean): void {
        const surface = this.options.surface?.();
        if (!surface || this.regex || this.scope) {
            this.asked = undefined;
            return;
        }
        const text = this.input.value.trim();
        const before = this.asked?.text === text ? this.asked : undefined;
        if (before && !anew) {
            return;
        }
        const asked: Asked = { text, found: before?.found, waiting: true, goToFirst: before?.goToFirst };
        this.asked = asked;
        void surface.find(text, FIND_LIMIT).then(found => {
            // Another text was asked since, or the box closed.
            if (this.asked !== asked) {
                return;
            }
            asked.found = found;
            asked.waiting = false;
            this.listHits();
            if (asked.goToFirst) {
                asked.goToFirst = false;
                this.goToFirst();
            }
        });
    }

    /** The surface's hits after the nodes found, and the count of both. */
    private listHits(): void {
        const found = this.asked?.found ?? { hits: [], total: 0 };
        const key = JSON.stringify(found.hits);
        if (key !== this.listedHits) {
            this.listedHits = key;
            this.hitRows.forEach(row => row.remove());
            this.hitRows = found.hits.map(hit => this.drawHit(hit));
            this.results.append(...this.hitRows);
        }
        const total = this.counted.total + found.total;
        const waiting = this.asked?.waiting === true;
        // Said, since nothing found would read as nothing there.
        const nodesOnly = this.regex && !this.scope && this.options.surface?.() !== undefined;
        const summary = waiting && total === 0
            ? 'searching…'
            : `${findSummary(total, this.counted.listed + found.hits.length)}${waiting ? ', searching…' : ''}${
                nodesOnly ? ' (an expression is searched in nodes only)' : ''}`;
        if (summary !== this.summary.textContent) {
            this.summary.textContent = summary;
        }
    }

    /**
     * Where to search now. Read before every query, not only when the box
     * opens: the reader picks what to search in by clicking the diagram, and
     * the box stays open through it. A node find selected itself, or one the
     * reader left with the ×, is not where the reader asked to search: the
     * scope stays what it was until something else is selected.
     */
    private scopeNow(root: FindElement | undefined): FindScope | undefined {
        const selected = this.options.getSelected().filter(isFindable);
        const passed = this.passed;
        if (passed) {
            const isPassed = selected.length === 1 && selected[0].id === passed.id;
            passed.seen = passed.seen || isPassed;
            // Its action not handled yet, the selection is still that of the click.
            if (isPassed || (!passed.seen && this.selectedIds() === passed.before)) {
                // Kept while the model holds its node: a chip naming a node
                // that is gone would say a search of the whole view is inside it.
                return root && this.scope && !scopeNodeOf(root, this.scope, this.options.getById) ? undefined : this.scope;
            }
            // The reader selected something else: a later selection of that
            // node is theirs, and a scope again.
            this.passed = undefined;
        }
        return findScopeOf(selected);
    }

    private selectedIds(): string {
        return this.options.getSelected().filter(isFindable).map(element => element.id).join('\n');
    }

    private drawHit(hit: SurfaceFoundHit): HTMLElement {
        return this.drawRow(hit.text, hit.detail, () => this.options.surface?.()?.show(hit.id));
    }

    private drawRow(text: string, said: string | undefined, go: () => void): HTMLElement {
        const row = document.createElement('button');
        row.className = 'diagram-find-result';
        row.addEventListener('click', go);
        const primary = document.createElement('span');
        primary.className = 'diagram-find-result-primary';
        primary.textContent = text;
        row.appendChild(primary);
        if (said) {
            const detail = document.createElement('span');
            detail.className = 'diagram-find-result-detail';
            detail.textContent = said;
            row.appendChild(detail);
        }
        return row;
    }

    private drawMatch(match: FindMatch): HTMLElement {
        const row = this.drawRow(match.primary, match.detail, () => {
            this.passed = { id: match.elementId, seen: false, before: this.selectedIds() };
            this.options.onReveal(match.elementId);
        });
        const trailing = findTrailing(match, this.scope);
        if (trailing) {
            const context = document.createElement('span');
            context.className = 'diagram-find-result-context';
            context.textContent = trailing;
            row.appendChild(context);
        }
        return row;
    }
}
