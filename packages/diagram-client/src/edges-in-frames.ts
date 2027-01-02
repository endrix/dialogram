/**
 * Where the edges of a frame are drawn: in it, over its body and under its nodes.
 *
 * Every edge is a child of the diagram, and the edges are drawn before the
 * nodes, so that a node lies over the edges that pass behind it. A frame is a
 * node too: its body lay over the edges between its own nodes, and took each
 * click meant for one. A selection brings an edge to the front of the diagram,
 * so an edge could be clicked once one of its nodes had been selected.
 *
 * So an edge with both its ends in a block of its producer's source
 * (`GROUP_BLOCK`) is drawn by the frame of the innermost such block. It stays a
 * child of the diagram, with its route in the diagram's own coordinates. Any
 * other group is drawn as before.
 */
import type { RenderingContext } from '@eclipse-glsp/sprotty';
import { svg } from '@eclipse-glsp/sprotty';
import type { VNode } from 'snabbdom';
import { blockOfEdge, isSourceBlock, WorkflowDiagramTypes } from '@dialogram/shared';
import { shapeInView } from './canvas-in-sight';

interface Drawn {
    id: string;
    type?: string;
    cssClasses?: unknown;
    position?: { x: number; y: number };
    sourceId?: string;
    targetId?: string;
    parent?: Drawn;
    children?: readonly Drawn[];
    index?: { getById(id: string): unknown };
}

/** The edges each frame of a diagram draws, as of its last render. */
const framed = new WeakMap<object, Map<unknown, Drawn[]>>();

const holdABlock = (elements: readonly Drawn[]): boolean => elements.some(element =>
    element.type === WorkflowDiagramTypes.NODE_GROUP && (isSourceBlock(element) || holdABlock(element.children ?? [])));

/** Whether `frame`, and each group it is in, is drawn: one out of sight is not. */
function isDrawn(frame: Drawn, context: RenderingContext): boolean {
    return shapeInView(frame, context) && (!frame.parent?.parent || isDrawn(frame.parent, context));
}

/** `context` for drawing the diagram `root`, without the edges that frames in it draw (`edgesOfFrame`). */
export function leavingEdgesToFrames(root: Drawn | undefined, context: RenderingContext): RenderingContext {
    const children = root?.children ?? [];
    const byFrame = new Map<unknown, Drawn[]>();
    const taken = new Set<Drawn>();
    const find = (id: string | undefined): Drawn | undefined => id === undefined ? undefined : root?.index?.getById(id) as Drawn | undefined;
    if (root && holdABlock(children)) {
        for (const edge of children) {
            const frame = edge.sourceId === undefined ? undefined : blockOfEdge(find(edge.sourceId), find(edge.targetId));
            if (frame && isDrawn(frame, context)) {
                byFrame.set(frame, [...(byFrame.get(frame) ?? []), edge]);
                taken.add(edge);
            }
        }
    }
    if (!root) {
        return context;
    }
    framed.set(root, byFrame);
    return taken.size === 0 ? context : Object.create(context, {
        renderChildren: {
            value: (element: Drawn, args?: object) => context.renderChildren(
                (element === root ? { children: children.filter(child => !taken.has(child)) } : element) as never, args)
        }
    }) as RenderingContext;
}

/** The edges `frame` draws, at the diagram's own coordinates. */
export function edgesOfFrame(frame: Drawn, context: RenderingContext): VNode[] {
    let [root, x, y] = [frame, 0, 0];
    for (let at: Drawn | undefined = frame; at; at = at.parent) {
        root = at;
        x += at.position?.x ?? 0;
        y += at.position?.y ?? 0;
    }
    const edges = framed.get(root)?.get(frame) ?? [];
    return edges.length === 0 ? [] : [svg('g', { attrs: { transform: `translate(${-x}, ${-y})` } },
        ...edges.map(edge => context.renderElement(edge as never)).filter((drawn): drawn is VNode => drawn !== undefined))];
}
