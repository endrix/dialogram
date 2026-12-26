/**
 * The frames of an `if` and a loop, drawn as a container is (GroupNodeView,
 * with its classes): a tinted body, a band with the title as written, a
 * border over both. An `if`'s arms are titled frames inside it; a loop's body
 * is the loop's frame's own inside, its members alone. An `if` or a loop that
 * holds nothing is drawn closed, as a node. Their ports are the container's
 * pins, and an edge crossing one of these frames has the container's dot
 * where it crosses.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants, WorkflowDiagramCss, WorkflowDiagramTypes } from '@dialogram/shared';
import { frameCrossings, StructureArmNodeView, StructureForeachNodeView, StructureIfNodeView, WorkflowInputPortView, WorkflowOutputPortView } from '../src/views';

const here = path.dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(path.resolve(here, '../src/diagram-client.css'), 'utf8');
const VIEWS = readFileSync(path.resolve(here, '../src/views.ts'), 'utf8');
const MODULE = readFileSync(path.resolve(here, '../src/stock-views.module.ts'), 'utf8');

const CHILD = { tag: 'g', props: { class: { child: true } }, children: [] };
const CONTEXT = { renderElement: () => CHILD, renderChildren: () => [CHILD] } as any;
function all(vnode: any): any[] {
    return [vnode, ...((vnode?.children ?? []) as any[]).filter(child => child && typeof child === 'object').flatMap(all)];
}
const classOf = (vnode: any): Record<string, boolean> => vnode?.props?.class ?? vnode?.data?.class ?? {};
const attrsOf = (vnode: any): Record<string, unknown> => vnode?.props?.attrs ?? vnode?.data?.attrs ?? {};
const textOf = (vnode: any): string => [...(vnode.children ?? []), vnode.text].filter(t => typeof t === 'string').join('');
const texts = (vnode: any): any[] => all(vnode).filter(v => v.tag === 'text');
const classed = (vnode: any, name: string): any[] => all(vnode).filter(v => classOf(v)[name] === true);
const header = (name: string, line?: string): any => ({
    id: 'h', type: WorkflowDiagramTypes.COMPARTMENT_HEADER, children: [
        { type: WorkflowDiagramTypes.LABEL_NAME, text: name },
        ...(line ? [{ type: WorkflowDiagramTypes.LABEL_TYPE, text: line }] : [])
    ]
});
const member = { id: 'm', type: 'member', children: [] };
const arm = (type: string, titled: boolean): any => ({
    id: 'a', type, position: { x: 10, y: 60 }, size: { width: 240, height: 80 }, args: { 'wf:scopeId': 'scope:2' },
    children: [...(titled ? [header(type === WorkflowDiagramTypes.NODE_STRUCTURE_ELSE ? 'else' : 'then')] : []), member]
});
const frame = (type: string, children: unknown[]): any => ({
    id: 'f', type, position: { x: 30, y: 40 }, size: { width: 260, height: 156 }, args: {}, children
});

describe('the views of the frames of an if and a loop', () => {
    it('registers a view for each arm of an if', () => {
        expect(MODULE).toMatch(/NODE_STRUCTURE_THEN, StructureArmNode, StructureArmNodeView/);
        expect(MODULE).toMatch(/NODE_STRUCTURE_ELSE, StructureArmNode, StructureArmNodeView/);
    });

    it("draws an if's frame as a container's: body, band, border, the title as written, then what it holds", () => {
        const vnode = new (StructureIfNodeView as any)().render(
            frame(WorkflowDiagramTypes.NODE_STRUCTURE_IF, [header('check', 'x > 0'), arm(WorkflowDiagramTypes.NODE_STRUCTURE_THEN, true)]), CONTEXT);
        const classes = classOf(vnode);
        expect(classes[WorkflowDiagramCss.NODE_GROUP]).toBe(true);
        expect(classes[WorkflowDiagramCss.GROUP_TITLED]).toBe(true);
        expect(classes[WorkflowDiagramCss.NODE_STRUCTURE_IF]).toBe(true);
        const order = ['group-body', 'group-header', 'group-frame', 'group-label'].map(name => vnode.children.indexOf(classed(vnode, name)[0]));
        expect(order.every(at => at >= 0), JSON.stringify(order)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(vnode.children.indexOf(CHILD)).toBeGreaterThan(order[3]);
        const [title] = texts(vnode);
        expect(textOf(title)).toBe('check: x > 0');
        expect(attrsOf(title)).toMatchObject({ x: 10, y: WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX / 2 });
        // Its header's words are the title, not drawn again as a node's header.
        expect(vnode.children.filter((child: any) => child === CHILD)).toHaveLength(1);
        expect(attrsOf(vnode).transform).toBe('translate(30, 40)');
    });

    it("draws an if's arm as a titled container inside it", () => {
        for (const type of [WorkflowDiagramTypes.NODE_STRUCTURE_THEN, WorkflowDiagramTypes.NODE_STRUCTURE_ELSE]) {
            const vnode = new (StructureArmNodeView as any)().render(arm(type, true), CONTEXT);
            expect(classOf(vnode)[WorkflowDiagramCss.NODE_GROUP], type).toBe(true);
            expect(classed(vnode, 'group-frame'), type).toHaveLength(1);
            expect(texts(vnode).map(textOf), type).toEqual([type === WorkflowDiagramTypes.NODE_STRUCTURE_ELSE ? 'else' : 'then']);
            expect(vnode.children, type).toContain(CHILD);
        }
    });

    it("draws a loop's body as its members alone: the loop's frame is its body", () => {
        const vnode = new (StructureForeachNodeView as any)().render(arm(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, false), CONTEXT);
        expect(classOf(vnode)['workflow-node-structure-arm']).toBe(true);
        expect(all(vnode).filter(v => v.tag === 'rect' || v.tag === 'path')).toHaveLength(0);
        expect(texts(vnode)).toHaveLength(0);
        expect(vnode.children).toContain(CHILD);
    });

    it('draws a loop holding nothing closed, as a node is', () => {
        const vnode = new (StructureForeachNodeView as any)().render(frame(WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, [header('loop', '[]')]), CONTEXT);
        expect(classOf(vnode)[WorkflowDiagramCss.NODE_GROUP]).toBeUndefined();
        expect(classOf(vnode)[WorkflowDiagramCss.NODE_STRUCTURE_FOREACH]).toBe(true);
        expect(classed(vnode, 'group-frame')).toHaveLength(0);
        expect(classed(vnode, 'node-body').length).toBeGreaterThan(0);
    });

    it("draws a frame's port as a container's pin: its dot, at its size, and its classes", () => {
        const port = (cssClasses: string[]): any => ({ id: 'p', type: WorkflowDiagramTypes.PORT_INPUT, position: { x: -4.5, y: 50 }, size: { width: 9, height: 7 }, args: {}, cssClasses, children: [] });
        for (const View of [WorkflowInputPortView, WorkflowOutputPortView]) {
            const pin = new (View as any)().render(port([WorkflowDiagramCss.GROUP_FRAME_PIN]), CONTEXT);
            expect(classOf(pin)[WorkflowDiagramCss.GROUP_FRAME_PIN]).toBe(true);
            expect(classOf(pin)[WorkflowDiagramCss.GROUP_BOUNDARY_PORT]).toBe(true);
            const [dot] = classed(pin, 'group-boundary-dot');
            expect(attrsOf(dot).r).toBe(WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX / 2 - 1);
            // Any other port is drawn as it was.
            const plain = new (View as any)().render(port([]), CONTEXT);
            expect(classOf(plain)[WorkflowDiagramCss.GROUP_FRAME_PIN]).toBeUndefined();
            expect(classed(plain, 'group-boundary-dot')).toHaveLength(0);
        }
    });

    it("dots an edge where it crosses a frame or an arm, not at its ends, and none in a model without frames", () => {
        const link = (element: any, parent?: any): any => {
            element.parent = parent;
            for (const child of element.children ?? []) {
                link(child, element);
            }
            return element;
        };
        const then = { id: 'then', type: WorkflowDiagramTypes.NODE_STRUCTURE_THEN, position: { x: 10, y: 60 }, size: { width: 200, height: 80 }, args: { 'wf:scopeId': 's' }, children: [] };
        const ifFrame = { id: 'if', type: WorkflowDiagramTypes.NODE_STRUCTURE_IF, position: { x: 100, y: 0 }, size: { width: 220, height: 150 }, args: {}, children: [then] };
        const edge = { id: 'e', type: 'edge', children: [] };
        const root = link({ id: 'root', type: 'graph', children: [ifFrame, edge] });
        // From x 0, in through the frame's left border (x 100) and the arm's (x 110), to x 150.
        const dots = frameCrossings(root.children[1], [{ x: 0, y: 100 }, { x: 150, y: 100 }]);
        expect(dots.map(dot => attrsOf(classed(dot, 'group-boundary-dot')[0]))).toEqual([
            { cx: 100, cy: 100, r: WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX / 2 - 1 },
            { cx: 110, cy: 100, r: WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX / 2 - 1 }
        ]);
        // An edge that ends on the frame's border (a pin) has no dot there.
        expect(frameCrossings(root.children[1], [{ x: 0, y: 30 }, { x: 100, y: 30 }])).toHaveLength(0);
        // A loop's body is not a frame of its own; a model without frames gets none.
        const plain = link({ id: 'root', type: 'graph', children: [{ id: 'n', type: 'node:actor', position: { x: 100, y: 0 }, size: { width: 100, height: 100 }, children: [] }, { id: 'e', type: 'edge', children: [] }] });
        expect(frameCrossings(plain.children[1], [{ x: 0, y: 50 }, { x: 300, y: 50 }])).toEqual([]);
    });

    it("styles the frames with the container's rules alone, none of their own", () => {
        expect(CSS).not.toMatch(/structure-(if|foreach|arm)-body|structure-(if|foreach)-header|structure-frame-label/);
        expect(CSS).toMatch(/\.workflow-group-frame-pin \.frame-pin-label\s*\{/);
        expect(CSS).toMatch(/\.workflow-group-boundary-port \.group-boundary-dot\s*\{/);
        // An edge crossing a frame of an `if` or a loop gets the container's dot there.
        expect(VIEWS).toMatch(/\.\.\.frameCrossings\(edge, trimmedSegments\)/);
    });
});
