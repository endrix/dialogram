/**
 * The drawing of the lines in a node's middle: one text a line, centred in
 * the room between the inputs' names and the outputs', at the place the
 * server gave, carrying its kind for a product to colour; detail, so drawn
 * only close in; and in the place of the family's mark.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata } from '@dialogram/shared';
import { nodeBodyOf, renderNodeBody } from '../src/node-body';
import { ZOOM_TEXT_CLASSES } from '../src/zoom-detail';

const here = path.dirname(fileURLToPath(import.meta.url));
const VIEWS = readFileSync(path.resolve(here, '../src/views.ts'), 'utf8');
const CSS = readFileSync(path.resolve(here, '../src/diagram-client.css'), 'utf8');

const classesOf = (vnode: any): Record<string, boolean> => vnode?.data?.class ?? vnode?.props?.class ?? {};
const attrsOf = (vnode: any): Record<string, any> => vnode?.data?.attrs ?? vnode?.props?.attrs ?? {};
const textOf = (vnode: any): string => (vnode?.children ?? []).map((c: any) => typeof c === 'string' ? c : c?.text ?? '').join('') || vnode?.text || '';

const LINE = WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;

describe('the lines in the middle of a node', () => {
    it('are read from its argument, and nothing else is taken for them', () => {
        const body = { lines: [{ text: 'predicate ult', kind: 'attr' }], top: 40, left: 30, right: 20, width: 78 };
        expect(nodeBodyOf({ args: { [WorkflowDiagramMetadata.NODE_BODY]: body } })).toEqual(body);
        expect(nodeBodyOf({ args: { [WorkflowDiagramMetadata.NODE_BODY]: { lines: [null, { text: 'kept' }], top: 'x' } } }))
            .toEqual({ lines: [{ text: 'kept' }], top: 0, left: 0, right: 0, width: 0 });
        expect(nodeBodyOf({ args: { [WorkflowDiagramMetadata.NODE_BODY]: { lines: [] } } })).toBeUndefined();
        // A kind that is no class name is dropped, the line kept.
        expect(nodeBodyOf({ args: { [WorkflowDiagramMetadata.NODE_BODY]: { lines: [{ text: 'x', kind: 'attr changed' }] } } })!.lines)
            .toEqual([{ text: 'x' }]);
        expect(nodeBodyOf({ args: { [WorkflowDiagramMetadata.NODE_BODY]: 'value 0' } })).toBeUndefined();
        expect(nodeBodyOf({})).toBeUndefined();
    });

    it('are a text each, from the left of a column centred between the names, a line apart from the top the server gave', () => {
        const drawn = renderNodeBody({ lines: [{ text: 'predicate ult', kind: 'attr' }, { text: 'value 0' }], top: 40, left: 30, right: 20, width: 78 }, 210);

        expect(drawn).toHaveLength(2);
        const [first, second] = drawn;
        expect(classesOf(first)).toMatchObject({ 'node-body-text': true, 'node-body-attr': true, [ZOOM_TEXT_CLASSES.detail]: true });
        expect(classesOf(second)['node-body-attr']).toBeUndefined();
        // A column 78 px wide centred in the 160 px between 30 px from the
        // left and 20 from the right, every line from its left edge.
        expect(attrsOf(first).x).toBe(30 + (160 - 78) / 2);
        expect(attrsOf(second).x).toBe(attrsOf(first).x);
        expect(attrsOf(first)['text-anchor']).toBe('start');
        expect(attrsOf(first).y).toBe(40 + LINE / 2);
        expect(attrsOf(second).y).toBe(40 + LINE + LINE / 2);
        expect(textOf(first)).toBe('predicate ult');
        expect(renderNodeBody(undefined, 210)).toEqual([]);
    });

    it('are drawn by the node view, in the place of the family’s mark', () => {
        expect(VIEWS).toContain('renderNodeBody(middle, width)');
        expect(VIEWS).toMatch(/const marked = summary\.length === 0 && !middle;/);
    });

    it('are styled from the left in the fixed-width font, with no pointer of their own', () => {
        const rule = CSS.match(/\.sprotty text\.node-body-text \{[^}]*\}/)?.[0] ?? '';
        expect(rule).toContain('text-anchor: start');
        expect(rule).toContain('--vscode-editor-font-family');
        expect(rule).toContain('pointer-events: none');
    });
});
