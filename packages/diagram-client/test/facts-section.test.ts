/**
 * The Facts section shows what the producer said, in the order it said it.
 *
 * A fact is a labelled value the platform does not understand, so the only
 * things it can get wrong are the ones pinned here: the count in the header,
 * the order, a Markdown value rendered as markup instead of shown as its
 * source, and a section appearing when there is nothing to put in it.
 *
 * The vitest env is `node`, and this package has no DOM. Like the collapse
 * test, this installs a minimal fake `document` — a little richer, since the
 * section fills its body and the assertions read it back.
 *
 * The Markdown renderer is the real one; only its sanitizer is stood in for.
 * DOMPurify's node build is a bare factory with no `sanitize` (it needs a
 * window to work on), so without a stand-in the Markdown case could not run
 * at all, and mocking the whole renderer instead would prove nothing about
 * `**bold**` becoming `<strong>`. What the stand-in does not prove is the
 * sanitizing itself, which is DOMPurify's job in the webview.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FactLineEditOperation, WorkflowDiagramMetadata } from '@dialogram/shared';
import { PropertyPanel } from '../src/property-panel';

vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));

// ── Minimal fake DOM ────────────────────────────────────────────────────────

class FakeClassList {
    private set = new Set<string>();
    add(...cs: string[]) { cs.forEach(c => c && this.set.add(c)); }
    contains(c: string) { return this.set.has(c); }
    toggle(c: string) {
        const want = !this.set.has(c);
        if (want) { this.set.add(c); } else { this.set.delete(c); }
        return want;
    }
    replaceAll(value: string) { this.set = new Set(value.split(/\s+/).filter(Boolean)); }
    toString() { return [...this.set].join(' '); }
}

class FakeElement {
    classList = new FakeClassList();
    children: FakeElement[] = [];
    textContent = '';
    innerHTML = '';
    onclick: ((e: any) => void) | null = null;
    attributes: Record<string, string> = {};
    constructor(public tagName: string) {}
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    get className(): string { return this.classList.toString(); }
    set className(value: string) { this.classList.replaceAll(value); }
    appendChild(child: FakeElement) { this.children.push(child); return child; }
    /** Just enough of a selector engine for `.one-class`, depth first. */
    querySelector(selector: string): FakeElement | null {
        const cls = selector.replace(/^\./, '');
        for (const child of this.children) {
            if (child.classList.contains(cls)) return child;
            const deeper = child.querySelector(selector);
            if (deeper) return deeper;
        }
        return null;
    }
}

const original = { document: (globalThis as any).document, window: (globalThis as any).window };

beforeEach(() => {
    (globalThis as any).document = { createElement: (tag: string) => new FakeElement(tag) };
    (globalThis as any).window = { addEventListener: () => undefined };
});

afterEach(() => {
    (globalThis as any).document = original.document;
    (globalThis as any).window = original.window;
});

/** The panel with its chrome/window wiring skipped; only the section is exercised. */
class TestPanel extends PropertyPanel {
    protected override initialize(): void {
        // no chrome, no global listeners
    }
    readonly dispatched: unknown[] = [];
    constructor() {
        super();
        (this as any).actionDispatcher = { dispatch: async (action: unknown) => { this.dispatched.push(action); } };
    }
    facts(args: Record<string, unknown> | undefined, elementId?: string): any {
        return this.buildFactsSection(args, elementId);
    }
    freeText(parameters: unknown): string[] {
        return this.normalizeEditableEntityParameters(parameters).map(parameter => parameter.name);
    }
}

const sectionFor = (facts: unknown): any =>
    new TestPanel().facts({ [WorkflowDiagramMetadata.FACTS]: facts });

const titleOf = (section: any): string => section.children[0].querySelector('.section-title').textContent;
const rowsOf = (section: any): any[] => section.querySelector('.property-section-content').children;
const keyOf = (row: any): string => row.querySelector('.pp-akey').textContent;

describe('the Facts section', () => {
    it('shows one row per fact, in the producer’s order, under a header that counts them', () => {
        const section = sectionFor([
            { label: 'Clock', value: '200 MHz' },
            { label: 'Area', value: '12 LUT' },
            { label: 'Revision', value: 'r7' }
        ]);

        expect(titleOf(section)).toBe('Facts (3)');
        const rows = rowsOf(section);
        expect(rows).toHaveLength(3);
        expect(rows.map(keyOf)).toEqual(['Clock', 'Area', 'Revision']);
        expect(rows.map(row => row.querySelector('.pp-aval').textContent)).toEqual(['200 MHz', '12 LUT', 'r7']);
    });

    it('shows a plain value as text, not as markup', () => {
        // The control for the Markdown case: a producer that did not ask for
        // Markdown gets its asterisks back exactly as written.
        const [row] = rowsOf(sectionFor([{ label: 'Note', value: 'not **bold**' }]));

        expect(row.querySelector('.pp-aval').textContent).toBe('not **bold**');
        expect(row.querySelector('.pp-fact-markdown')).toBeNull();
    });

    it('renders a Markdown value as HTML, as a block under its label', () => {
        const [row] = rowsOf(sectionFor([{ label: 'Note', value: 'a **bold** claim', markdown: true }]));

        const block = row.querySelector('.pp-fact-markdown');
        expect(block.innerHTML).toContain('<strong>bold</strong>');
        expect(block.innerHTML).not.toContain('**');
        expect(row.classList.contains('pp-fact-block')).toBe(true);
    });

    it('is a collapsible section like the others', () => {
        const section = sectionFor([{ label: 'Clock', value: '200 MHz' }]);

        expect(section.classList.contains('property-section')).toBe(true);
        expect(section.classList.contains('collapsed')).toBe(false);
        section.children[0].onclick?.({ target: { closest: () => null } });
        expect(section.classList.contains('collapsed')).toBe(true);
    });

    it('is not built at all when there are no facts', () => {
        expect(sectionFor(undefined)).toBeUndefined();
        expect(sectionFor([])).toBeUndefined();
        expect(new TestPanel().facts(undefined)).toBeUndefined();
        expect(new TestPanel().facts({})).toBeUndefined();
    });

    it('skips an entry the server would have dropped, should one arrive anyway', () => {
        const section = sectionFor([
            { label: 'Clock', value: '200 MHz' },
            { label: 'Area' },
            { value: 'orphaned' },
            null
        ]);

        expect(titleOf(section)).toBe('Facts (1)');
        expect(rowsOf(section).map(keyOf)).toEqual(['Clock']);
    });
});


describe('a fact that lists its lines, with what can be done to each', () => {
    const up = (action: string) => ({ icon: 'arrow-up', title: `Try ${action} earlier`, edit: { kind: 'priority', action, direction: 'up' } });
    const down = (action: string) => ({ icon: 'arrow-down', title: `Try ${action} later`, edit: { kind: 'priority', action, direction: 'down' } });
    const tries = {
        label: 'Tries, in order',
        value: '1. a: stays\n2. b: to s\n3. c: stays',
        markdown: true,
        lines: [
            { text: '1. a: stays', edits: [down('a')] },
            { text: '2. b: to s', edits: [up('b'), down('b')] },
            { text: '3. c: stays', edits: [up('c')] }
        ]
    };

    it('shows the lines, each with a button per edit, in a column per icon', () => {
        const panel = new TestPanel();
        const [row] = rowsOf(panel.facts({ [WorkflowDiagramMetadata.FACTS]: [tries] }, 'state:s'));

        expect(row.classList.contains('pp-fact-block')).toBe(true);
        expect(row.querySelector('.pp-fact-markdown')).toBeNull();
        const lines = row.querySelector('.pp-fact-lines').children;
        expect(lines.map((line: any) => line.children[0].textContent)).toEqual(['1. a: stays', '2. b: to s', '3. c: stays']);
        // Up first, the icon met first; a line without one keeps its slot.
        const columns = lines.map((line: any) => line.children.slice(1).map((cell: any) => cell.title || cell.className));
        expect(columns).toEqual([
            ['pp-fact-line-slot', 'Try a later'],
            ['Try b earlier', 'Try b later'],
            ['Try c earlier', 'pp-fact-line-slot']
        ]);
        const button = lines[1].children[1];
        expect(button.attributes['aria-label']).toBe('Try b earlier');
        expect(button.innerHTML).toBe('<span class="codicon codicon-arrow-up"></span>');
    });

    it('has the producer make a line’s edit when its button is pressed, named for the undo by its title', () => {
        const panel = new TestPanel();
        const [row] = rowsOf(panel.facts({ [WorkflowDiagramMetadata.FACTS]: [tries] }, 'state:s'));

        row.querySelector('.pp-fact-lines').children[2].children[1].onclick?.({});

        expect(panel.dispatched).toEqual([
            FactLineEditOperation.create({ elementId: 'state:s', edit: up('c').edit, label: 'Try c earlier' })
        ]);
    });

    it('shows the value as before when the element is not known', () => {
        const [row] = rowsOf(new TestPanel().facts({ [WorkflowDiagramMetadata.FACTS]: [tries] }));

        expect(row.querySelector('.pp-fact-lines')).toBeNull();
        expect(row.querySelector('.pp-fact-markdown').innerHTML).toContain('a: stays');
    });
});

describe('a parameter its producer marked editable', () => {
    it('is a field of the Fields section, and is not listed again as free text among the instance parameters', () => {
        const panel = new TestPanel();
        // All of them fields: no instance parameter is left, so no section of them.
        expect(panel.freeText([{ name: 'kind', value: 'always_ff', editable: true, choices: ['always', 'always_ff'] }, { name: 'activation', value: 'posedge clk', editable: true }])).toEqual([]);
        // Beside ones that are not: those are the instance parameters.
        expect(panel.freeText([{ name: 'WIDTH', value: '8' }, { name: 'kind', value: 'always_ff', editable: true }])).toEqual(['WIDTH']);
        // `editable: false`, or nothing said, is as before.
        expect(panel.freeText([{ name: 'DEPTH', value: '16', editable: false }, { name: 'WIDTH', value: '8' }])).toEqual(['DEPTH', 'WIDTH']);
    });
});
