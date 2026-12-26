// @vitest-environment happy-dom
/**
 * The parameters a product shows and keeps out of the edits
 * (`READ_ONLY_PARAMETERS`, shared `read-only-parameters.ts`) are listed in
 * the node's Instance Parameters after the editable ones: name, type, the
 * value as text and the product's reason, with no field to type in and no
 * button; the editable ones still write. A node with only such parameters
 * gets the section too, and a change of them redraws the panel.
 *
 * The title gives the editable count (given / defined) and the header the
 * read-only one beside it. A name shown read-only is not editable here: no field is
 * drawn for it and it is not offered to add. A row is a group labelled
 * read-only whatever the product's reason says; a long value is bounded,
 * scrolls in its row, and is then a region the keyboard reaches, whose
 * Ctrl+A selects the value only.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { elementPanelSignature } from '../src/panel-signature';
import { markWhenScrollable, selectValueOnSelectAll } from '../src/read-only-value';
import { installPage, taskNode } from './panel-harness/harness';
import { TestPanel, resetPanel, section, tick } from './panel-harness/panel';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());
vi.mock('../src/libavoid-loader', async (original) => ({
    ...(await original<typeof import('../src/libavoid-loader')>()),
    preloadLibavoid: async () => undefined
}));

beforeEach(() => {
    resetPanel();
    installPage();
});

afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
});

const REASON = 'Set where the node is declared.';
const SHOWN_ONLY = [
    { name: 'first', type: 'list', value: '[2, 3]', reason: REASON },
    { name: 'second', type: 'map', value: 'k: 9' }
];

const M = WorkflowDiagramMetadata;
const rows = (scope: Element) => [...scope.querySelectorAll('.pp-arow')] as HTMLElement[];
const title = () => section('Instance Parameters')?.querySelector('.section-title')?.textContent?.trim();
const besideTitle = () => section('Instance Parameters')?.querySelector('.section-actions .pp-read-only-count')?.textContent?.trim();
const header = () => [title(), besideTitle()];
const addOptions = () => [...section('Instance Parameters')!.querySelectorAll('select option')].map(o => o.textContent);
const fieldNames = () => [...section('Instance Parameters')!.querySelectorAll('.pp-arow:not(.pp-arow-read-only) .pp-akey-name')].map(n => n.textContent);
const readOnlyNames = () => [...section('Instance Parameters')!.querySelectorAll('.pp-arow-read-only')].map(r => (r as HTMLElement).dataset.parameter);

describe('a parameter the product marks read-only', () => {
    const node = () => taskNode('c', [], {
        [M.ENTITY_PARAMETERS]: [{ name: 'size', kind: 'value', type: 'number', value: '1', expression: '1' }],
        [M.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'size', type: 'number' }],
        [M.READ_ONLY_PARAMETERS]: SHOWN_ONLY
    });

    it('is listed after the editable ones with its value and reason, and has nothing to type in', () => {
        new TestPanel().show(node());
        const params = section('Instance Parameters')!;
        const readOnly = params.querySelectorAll('.pp-arow-read-only');
        expect([...readOnly].map(row => [
            row.querySelector('.pp-akey-name')?.textContent,
            row.querySelector('.pp-akey-type')?.textContent,
            row.querySelector('.pp-read-only-value')?.textContent,
            row.querySelector('.pp-read-only-reason')?.textContent
        ])).toEqual([
            ['first', 'list', '[2, 3]', REASON],
            ['second', 'map', 'k: 9', 'Not editable here.']
        ]);
        for (const row of readOnly) {
            expect(row.querySelectorAll('input, textarea, select, button, a, [contenteditable], [tabindex]')).toHaveLength(0);
        }
        // After the editable one, which keeps its field.
        const all = rows(params);
        expect(all.indexOf(readOnly[0] as HTMLElement)).toBeGreaterThan(all.findIndex(row => row.querySelector('.pp-input')));
        expect(addOptions()).not.toContain('first');
    });

    it('leaves the editable ones writing', async () => {
        const panel = new TestPanel();
        panel.show(node());
        const field = section('Instance Parameters')!.querySelector('input.pp-input') as HTMLInputElement;
        field.value = '2';
        (field.closest('.pp-arow')!.querySelector('button[title="Update"]') as HTMLButtonElement).click();
        await tick();
        expect(panel.last('dialogram.updateEntityParameter')).toMatchObject({ parameterName: 'size', newValue: '2' });
    });

    it('gives a node with no other parameter its Instance Parameters', () => {
        new TestPanel().show(taskNode('c', [], { [M.READ_ONLY_PARAMETERS]: SHOWN_ONLY }));
        const params = section('Instance Parameters');
        expect(params).toBeTruthy();
        expect(params!.querySelectorAll('.pp-arow-read-only')).toHaveLength(2);
        expect(params!.querySelectorAll('input, textarea')).toHaveLength(0);
    });

    it('is ignored where it is not a list of named entries', () => {
        new TestPanel().show(taskNode('c', [], { [M.READ_ONLY_PARAMETERS]: [{ value: 'x' }, 'y'] as any }));
        expect(section('Instance Parameters')).toBeFalsy();
    });

    it('redraws the panel when it changes', () => {
        const signature = (list: unknown) => elementPanelSignature({
            id: 'n', type: 'node:task', args: { [M.READ_ONLY_PARAMETERS]: list }
        } as any);
        expect(signature(SHOWN_ONLY)).not.toBe(signature([{ ...SHOWN_ONLY[0], value: '2' }]));
    });
});

describe('the header of Instance Parameters', () => {
    it('gives the editable count and the read-only one beside it', () => {
        new TestPanel().show(taskNode('c', [], {
            [M.ENTITY_PARAMETERS]: [{ name: 'size', kind: 'value', value: '1' }],
            [M.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'size' }, { name: 'depth' }],
            [M.READ_ONLY_PARAMETERS]: SHOWN_ONLY
        }));
        expect(header()).toEqual(['Instance Parameters (1/2)', '2 read-only']);
    });

    it('gives the read-only count alone where nothing is editable', () => {
        new TestPanel().show(taskNode('c', [], { [M.READ_ONLY_PARAMETERS]: SHOWN_ONLY }));
        expect(header()).toEqual(['Instance Parameters', '2 read-only']);
    });

    it('is as it was without read-only parameters', () => {
        new TestPanel().show(taskNode('c', [], {
            [M.ENTITY_PARAMETERS]: [{ name: 'size', kind: 'value', value: '1' }],
            [M.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'size' }, { name: 'depth' }]
        }));
        expect(header()).toEqual(['Instance Parameters (1/2)', undefined]);
    });
});

describe('a name shown read-only that the node also defines', () => {
    it('is not offered to add when it is not given', () => {
        new TestPanel().show(taskNode('c', [], {
            [M.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'first' }, { name: 'depth' }],
            [M.READ_ONLY_PARAMETERS]: [SHOWN_ONLY[0]]
        }));
        expect(addOptions()).toEqual(['depth']);
        expect(header()).toEqual(['Instance Parameters (0/1)', '1 read-only']);
    });

    it('is drawn once, read-only, when it is given: the field is not drawn', () => {
        new TestPanel().show(taskNode('c', [], {
            [M.ENTITY_PARAMETERS]: [{ name: 'first', kind: 'value', value: 'given' }, { name: 'size', kind: 'value', value: '1' }],
            [M.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'first' }, { name: 'size' }],
            [M.READ_ONLY_PARAMETERS]: [SHOWN_ONLY[0]]
        }));
        expect(fieldNames()).toEqual(['size']);
        expect(readOnlyNames()).toEqual(['first']);
        expect(header()).toEqual(['Instance Parameters (1/1)', '1 read-only']);
    });

    it('given twice read-only is one row, the first', () => {
        new TestPanel().show(taskNode('c', [], {
            [M.READ_ONLY_PARAMETERS]: [{ name: 'dup', value: '1' }, { name: 'dup', value: '2' }]
        }));
        expect(readOnlyNames()).toEqual(['dup']);
        expect(section('Instance Parameters')!.querySelector('.pp-read-only-value')?.textContent).toBe('1');
    });
});

describe('a read-only row, for a screen reader', () => {
    it('is a group labelled read-only whatever the reason says', () => {
        new TestPanel().show(taskNode('c', [], { [M.READ_ONLY_PARAMETERS]: SHOWN_ONLY }));
        const rowsShown = [...section('Instance Parameters')!.querySelectorAll('.pp-arow-read-only')];
        expect(rowsShown.map(row => [row.getAttribute('role'), row.getAttribute('aria-label')]))
            .toEqual([['group', 'first, read-only'], ['group', 'second, read-only']]);
    });
});

describe('a long value', () => {
    const value = () => {
        const element = document.createElement('code');
        document.body.append(element);
        return element;
    };
    const sized = (element: HTMLElement, scrollHeight: number, clientHeight: number) => {
        Object.defineProperty(element, 'scrollHeight', { configurable: true, value: scrollHeight });
        Object.defineProperty(element, 'clientHeight', { configurable: true, value: clientHeight });
    };

    it('is a region the keyboard reaches while it scrolls, and plain text when it fits', () => {
        const element = value();
        sized(element, 900, 180);
        markWhenScrollable(element, 'Value of first');
        expect([element.getAttribute('tabindex'), element.getAttribute('role'), element.getAttribute('aria-label')])
            .toEqual(['0', 'region', 'Value of first']);
        sized(element, 40, 40);
        markWhenScrollable(element, 'Value of first');
        expect([element.getAttribute('tabindex'), element.getAttribute('role'), element.getAttribute('aria-label')])
            .toEqual([null, null, null]);
    });

    it('is selected whole, and alone, by Ctrl+A', () => {
        const element = value();
        element.textContent = 'line one\nline two';
        document.body.append(document.createTextNode('text outside'));
        element.addEventListener('keydown', selectValueOnSelectAll);
        const event = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(document.getSelection()?.toString()).toBe('line one\nline two');
    });

    it('is bounded in height and scrolls in its row, wrapped, kept as written and selectable', () => {
        const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/property-panel.css'), 'utf8');
        const rule = css.match(/\.property-panel \.pp-read-only-value \{([^}]*)\}/)?.[1] ?? '';
        const declarations = Object.fromEntries(rule.replace(/\/\*[\s\S]*?\*\//g, '').split(';')
            .map(part => part.split(':').map(side => side.trim())).filter(([name]) => name));
        expect(declarations).toMatchObject({
            'white-space': 'pre-wrap',
            'overflow-wrap': 'anywhere',
            'user-select': 'text',
            'max-height': '12em',
            overflow: 'auto'
        });
    });
});
