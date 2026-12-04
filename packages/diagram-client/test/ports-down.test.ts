/**
 * A node whose flow runs down (a product's node, `stockNode` with
 * `direction: 'DOWN'`) has its ports on its top and bottom edges: a press
 * lands inward from the edge, a name is centred in its column, a frame's pin
 * is named beside its wire, the lines are drawn above the outputs' names,
 * and the type under the node keeps clear of the edges leaving its middle.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { ActorNodeView, GroupBoundaryPortView, WorkflowInputPortView, WorkflowLabelView, WorkflowOutputPortView } from '../src/views';

const classesOf = (vnode: any): Record<string, boolean> => vnode?.data?.class ?? vnode?.props?.class ?? {};
const attrsOf = (vnode: any): Record<string, any> => vnode?.data?.attrs ?? vnode?.props?.attrs ?? {};
const styleOf = (vnode: any): Record<string, any> => vnode?.data?.style ?? vnode?.props?.style ?? {};
const textOf = (vnode: any): string => (vnode?.children ?? []).map((c: any) => (typeof c === 'string' ? c : c?.text ?? '')).join('');

/** Everything under `vnode`, in the order it is drawn. */
function drawn(vnode: any, out: any[] = []): any[] {
    for (const child of vnode?.children ?? []) {
        if (child && typeof child === 'object') {
            out.push(child);
            drawn(child, out);
        }
    }
    return out;
}

const CONTEXT = { renderElement: () => undefined, renderChildren: () => [] } as any;
const PORT = { width: WorkflowDiagramConstants.PORT_WIDTH_PX, height: WorkflowDiagramConstants.PORT_HEIGHT_PX };

function port(side: string | undefined, direction: 'input' | 'output'): any {
    return {
        id: `p_${side}`,
        type: direction === 'output' ? WorkflowDiagramTypes.PORT_OUTPUT : WorkflowDiagramTypes.PORT_INPUT,
        position: { x: 0, y: 0 },
        size: PORT,
        args: { [WorkflowDiagramMetadata.PORT_DIRECTION]: direction, ...(side ? { [WorkflowDiagramMetadata.PORT_SIDE]: side } : {}) },
        children: []
    };
}

const hitOf = (vnode: any): any => attrsOf(drawn(vnode).find(element => classesOf(element)['port-hit-area']));

describe('a port on the top or the bottom edge', () => {
    it('takes a press inward from its edge, centred on its dot', () => {
        const size = Math.max(14, PORT.width, PORT.height);
        const top = hitOf(new (WorkflowInputPortView as any)().render(port('NORTH', 'input'), CONTEXT));
        expect([top.x, top.y]).toEqual([(PORT.width - size) / 2, 0]);
        const bottom = hitOf(new (WorkflowOutputPortView as any)().render(port('SOUTH', 'output'), CONTEXT));
        expect([bottom.x, bottom.y]).toEqual([(PORT.width - size) / 2, PORT.height - size]);
        // On a side, as ever.
        const left = hitOf(new (WorkflowInputPortView as any)().render(port(undefined, 'input'), CONTEXT));
        expect([left.x, left.y]).toEqual([0, (PORT.height - size) / 2]);
        const right = hitOf(new (WorkflowOutputPortView as any)().render(port(undefined, 'output'), CONTEXT));
        expect([right.x, right.y]).toEqual([PORT.width - size, (PORT.height - size) / 2]);
    });

    it('has its name centred in its column', () => {
        const label = (side: string | undefined, direction: 'input' | 'output'): any => {
            const view = new (WorkflowLabelView as any)();
            const text = drawn(view.render({
                id: 'l', type: WorkflowDiagramTypes.LABEL_PORT, text: '%lhs', size: { width: 30, height: 14 }, parent: port(side, direction)
            }, CONTEXT)).find(element => classesOf(element)['port-label']);
            return { x: attrsOf(text).x, anchor: attrsOf(text)['text-anchor'], style: styleOf(text)['text-anchor'], text: textOf(text) };
        };
        expect(label('NORTH', 'input')).toEqual({ x: 15, anchor: 'middle', style: 'middle', text: '%lhs' });
        expect(label('SOUTH', 'output')).toEqual({ x: 15, anchor: 'middle', style: 'middle', text: '%lhs' });
        expect(label(undefined, 'input')).toMatchObject({ x: 0, anchor: 'start' });
        expect(label(undefined, 'output')).toMatchObject({ x: 30, anchor: 'end' });
    });
});

describe("a frame's pin on the top or the bottom", () => {
    const size = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
    const pin = (side: string, direction: 'input' | 'output', role?: string): any[] => drawn(new (GroupBoundaryPortView as any)().render({
        id: 'pin', position: { x: 0, y: 0 }, size: { width: size, height: size },
        args: {
            [WorkflowDiagramMetadata.FRAME_PIN]: true,
            [WorkflowDiagramMetadata.PORT_NAME]: '%lhs',
            [WorkflowDiagramMetadata.PORT_DIRECTION]: direction,
            [WorkflowDiagramMetadata.PORT_SIDE]: side,
            ...(role ? { [WorkflowDiagramMetadata.PORT_ROLE]: role } : {})
        }
    }, CONTEXT));
    const nameOf = (elements: any[]): any => elements.find(element => classesOf(element)['frame-pin-label']);

    it("is named to the right of its wire: an input's under the frame's band, an output's over its bottom line", () => {
        const top = nameOf(pin('NORTH', 'input'));
        expect(attrsOf(top)).toEqual({ x: size / 2 + 5, y: size / 2 + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + 12 });
        expect(classesOf(top)['frame-pin-label-output']).toBeFalsy();
        const bottom = nameOf(pin('SOUTH', 'output'));
        expect(attrsOf(bottom)).toEqual({ x: size / 2 + 5, y: size / 2 - 6 });
        expect(classesOf(bottom)['frame-pin-label-output']).toBeFalsy();
        // On a side, above the wire, as ever.
        expect(attrsOf(nameOf(pin('WEST', 'input')))).toEqual({ x: size + 5, y: size / 2 - 7 });
    });

    it("draws no clock's wedge, which points across a side", () => {
        expect(pin('NORTH', 'input', 'clock').some(element => classesOf(element)['frame-pin-clock'])).toBe(false);
        expect(pin('WEST', 'input', 'clock').some(element => classesOf(element)['frame-pin-clock'])).toBe(true);
    });
});

describe('a node whose ports are on its top and bottom', () => {
    const LINE = WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;
    const FOOTER = WorkflowDiagramConstants.NODE_FOOTER_LABEL_HEIGHT_PX;
    const render = (rows?: { top: number; bottom: number }): any[] => {
        const view: any = Object.assign(new (ActorNodeView as any)(), { isVisible: () => true });
        return drawn(view.render({
            id: 'n', type: WorkflowDiagramTypes.NODE_ACTOR, position: { x: 0, y: 0 }, size: { width: 200, height: 120 }, children: [],
            args: {
                [WorkflowDiagramMetadata.NODE_LINES]: [{ text: 'overflowFlags none' }],
                'wf:footerTypeLabel': '%0 : i32',
                ...(rows ? { [WorkflowDiagramMetadata.NODE_PORT_ROWS]: rows } : {})
            }
        }, CONTEXT));
    };
    const band = (elements: any[]): string => attrsOf(elements.find(element => classesOf(element)['node-line'])).d;
    const footer = (elements: any[]): any => elements.find(element => classesOf(element)['type-footer-label']);

    it("draws its lines above the outputs' names, the band square at the bottom", () => {
        const body = 120 - FOOTER;
        expect(band(render({ top: 26, bottom: 26 })).startsWith(`M1,${body - 26 - LINE} `)).toBe(true);
        expect(band(render({ top: 26, bottom: 26 }))).not.toContain('A');
        // A node without them: the lines at the bottom, its corners rounded.
        expect(band(render()).startsWith(`M1,${body - LINE} `)).toBe(true);
        expect(band(render())).toContain('A');
    });

    it('puts its type at its end, clear of the edges that leave from its middle', () => {
        const end = footer(render({ top: 26, bottom: 26 }));
        expect(attrsOf(end)).toMatchObject({ x: 200 - WorkflowDiagramConstants.NODE_LINE_PADDING_PX, 'text-anchor': 'end' });
        expect(styleOf(end)['text-anchor']).toBe('end');
        expect(textOf(end)).toBe('%0 : i32');
        // With no output on its bottom edge, under its middle as ever.
        expect(attrsOf(footer(render({ top: 26, bottom: 0 })))).toMatchObject({ x: 100, 'text-anchor': 'middle' });
        expect(attrsOf(footer(render()))).toMatchObject({ x: 100, 'text-anchor': 'middle' });
    });
});
