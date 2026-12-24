/**
 * The frames of an `if` and a loop, drawn: the two arms of an `if` have a
 * view (they were drawn as `missing "node:structure:then" view`), a loop's
 * body is drawn as an arm, and a frame's own line (`foreach xs`, `if x`) is
 * drawn only where no header band says it, from the frame's left edge, inside.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { StructureArmNodeView, StructureForeachNodeView, StructureIfNodeView } from '../src/views';

const here = path.dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(path.resolve(here, '../src/diagram-client.css'), 'utf8');
const MODULE = readFileSync(path.resolve(here, '../src/stock-views.module.ts'), 'utf8');

const CHILDREN = [{ tag: 'g', props: { class: { child: true } }, children: [] }];
const CONTEXT = { renderElement: () => undefined, renderChildren: () => CHILDREN } as any;
function all(vnode: any): any[] {
    return [vnode, ...((vnode?.children ?? []) as any[]).filter(child => child && typeof child === 'object').flatMap(all)];
}
const texts = (vnode: any): any[] => all(vnode).filter(v => v.tag === 'text');
const header = { id: 'h', type: WorkflowDiagramTypes.COMPARTMENT_HEADER, children: [] };

const frame = (type: string, args: Record<string, unknown>, children: unknown[] = []): any => ({
    id: 'f', type, position: { x: 30, y: 40 }, size: { width: 260, height: 156 }, args, children
});

describe('the views of the frames of an if and a loop', () => {
    it('registers a view for each arm of an if', () => {
        expect(MODULE).toMatch(/NODE_STRUCTURE_THEN, StructureArmNode, StructureArmNodeView/);
        expect(MODULE).toMatch(/NODE_STRUCTURE_ELSE, StructureArmNode, StructureArmNodeView/);
    });

    it('draws an arm as a dashed frame round its children, at its size', () => {
        for (const type of [WorkflowDiagramTypes.NODE_STRUCTURE_THEN, WorkflowDiagramTypes.NODE_STRUCTURE_ELSE]) {
            const vnode = new (StructureArmNodeView as any)().render(frame(type, { 'wf:scopeId': 'scope:2' }, [header]), CONTEXT);
            const rect = all(vnode).find(v => v.tag === 'rect');
            expect(rect.props.attrs).toMatchObject({ x: 0, y: 0, width: 260, height: 156 });
            expect(rect.props.class['structure-arm-body']).toBe(true);
            expect(vnode.props.attrs.transform).toBe('translate(30, 40)');
            expect(vnode.children).toContain(CHILDREN[0]);
            expect(texts(vnode)).toHaveLength(0);
        }
    });

    it("draws a loop's body as an arm, not as a second loop", () => {
        const vnode = new (StructureForeachNodeView as any)().render(frame(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, { 'wf:scopeId': 'scope:2' }, [header]), CONTEXT);
        expect(vnode.props.class['workflow-node-structure-arm']).toBe(true);
        expect(texts(vnode)).toHaveLength(0);
    });

    it('leaves the label to the header band where the frame has one', () => {
        const loop = new (StructureForeachNodeView as any)().render(
            frame(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, { [WorkflowDiagramMetadata.STRUCTURE_FOREACH]: '[1, 2, 3]' }, [header]), CONTEXT);
        const branch = new (StructureIfNodeView as any)().render(
            frame(WorkflowDiagramTypes.NODE_STRUCTURE_IF, { [WorkflowDiagramMetadata.CONDITION_TEXT]: 'x > 0' }, [header]), CONTEXT);
        expect(texts(loop)).toHaveLength(0);
        expect(texts(branch)).toHaveLength(0);
    });

    it('draws the line of a frame without a header inside it, from its left edge', () => {
        const loop = new (StructureForeachNodeView as any)().render(
            frame(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, { [WorkflowDiagramMetadata.STRUCTURE_FOREACH]: '[1, 2, 3]' }), CONTEXT);
        const [line] = texts(loop);
        expect(line.children).toContain('foreach [1, 2, 3]');
        expect(line.props.class['structure-frame-label']).toBe(true);
        expect(line.props.attrs).toMatchObject({ x: 10, 'text-anchor': 'start' });
        // `.sprotty text` centres every text: a rule keeps this one at its start.
        expect(CSS).toMatch(/\.sprotty text\.structure-frame-label\s*\{\s*text-anchor:\s*start;/);
    });
});
