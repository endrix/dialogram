// @vitest-environment happy-dom
/**
 * The parameters a product shows and keeps out of the edits
 * (`READ_ONLY_PARAMETERS`, shared `read-only-parameters.ts`) are listed in
 * the node's Instance Parameters after the editable ones: name, type, the
 * value as text and the product's reason, with no field to type in and no
 * button; the editable ones still write. A node with only such parameters
 * gets the section too, and a change of them redraws the panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { elementPanelSignature } from '../src/panel-signature';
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

const REASON = 'Written in the call in the source: change it there.';
const SHOWN_ONLY = [
    { name: 'first', type: 'tuple', value: '2, 3', reason: REASON },
    { name: 'second', type: 'dict', value: 'z=9' }
];

const rows = (scope: Element) => [...scope.querySelectorAll('.pp-arow')] as HTMLElement[];

describe('a parameter the product marks read-only', () => {
    const node = () => taskNode('c', [], {
        [WorkflowDiagramMetadata.ENTITY_PARAMETERS]: [{ name: 'tag', kind: 'value', type: 'str', value: "'t'", expression: "'t'" }],
        [WorkflowDiagramMetadata.ENTITY_DEFINITION_PARAMETERS]: [{ name: 'tag', type: 'str' }],
        [WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]: SHOWN_ONLY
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
            ['first', 'tuple', '2, 3', REASON],
            ['second', 'dict', 'z=9', 'Not editable here.']
        ]);
        for (const row of readOnly) {
            expect(row.querySelectorAll('input, textarea, select, button, [contenteditable]')).toHaveLength(0);
        }
        // After the editable one, which keeps its field.
        const all = rows(params);
        expect(all.indexOf(readOnly[0] as HTMLElement)).toBeGreaterThan(all.findIndex(row => row.querySelector('.pp-input')));
        // Not offered for adding either.
        expect([...params.querySelectorAll('select option')].map(o => o.textContent)).not.toContain('first');
    });

    it('leaves the editable ones writing', async () => {
        const panel = new TestPanel();
        panel.show(node());
        const field = section('Instance Parameters')!.querySelector('input.pp-input') as HTMLInputElement;
        field.value = "'u'";
        (field.closest('.pp-arow')!.querySelector('button[title="Update"]') as HTMLButtonElement).click();
        await tick();
        expect(panel.last('dialogram.updateEntityParameter')).toMatchObject({ parameterName: 'tag', newValue: "'u'" });
    });

    it('gives a node with no other parameter its Instance Parameters', () => {
        new TestPanel().show(taskNode('c', [], { [WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]: SHOWN_ONLY }));
        const params = section('Instance Parameters');
        expect(params).toBeTruthy();
        expect(params!.querySelectorAll('.pp-arow-read-only')).toHaveLength(2);
        expect(params!.querySelectorAll('input, textarea')).toHaveLength(0);
    });

    it('is ignored where it is not a list of named entries', () => {
        new TestPanel().show(taskNode('c', [], { [WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]: [{ value: 'x' }, 'y'] as any }));
        expect(section('Instance Parameters')).toBeFalsy();
    });

    it('redraws the panel when it changes', () => {
        const signature = (list: unknown) => elementPanelSignature({
            id: 'n', type: 'node:task', args: { [WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]: list }
        } as any);
        expect(signature(SHOWN_ONLY)).not.toBe(signature([{ ...SHOWN_ONLY[0], value: '2' }]));
    });
});
