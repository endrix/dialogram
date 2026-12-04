/**
 * The lines a producer puts in a node's middle (`meta.body`, on the wire the
 * node's `NODE_BODY` argument; shared `NodeBody`): an operation's attributes,
 * one to a line, in a column between its inputs' names and its outputs'
 * (under the inputs' and over the outputs' where the flow runs down).
 *
 * The server sizes the node for them and says where the column is
 * (graph-gmodel-source.ts): the node is wider between its names by the
 * column, or taller when the column has more lines than the node has rows.
 * Each line is centred in the room between the names, in the fixed-width
 * font of a node's lines; a line's kind is the product's to colour
 * (`node-body-<kind>`). The text is detail (zoom-detail.ts): drawn only close
 * in. The lines take the place of the family's mark.
 */
import type { VNode } from 'snabbdom';
import { svg } from '@eclipse-glsp/client';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, type NodeBody, type NodeLine } from '@dialogram/shared';
import { ZOOM_TEXT_CLASSES } from './zoom-detail';

/** The lines in a node's middle and their place; none for a node without. */
export function nodeBodyOf(node: { args?: Record<string, unknown> }): NodeBody | undefined {
    const raw = node.args?.[WorkflowDiagramMetadata.NODE_BODY] as Partial<NodeBody> | undefined;
    if (!raw || !Array.isArray(raw.lines)) {
        return undefined;
    }
    const lines = raw.lines.filter((line): line is NodeLine => !!line && typeof (line as NodeLine).text === 'string');
    const at = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    return lines.length === 0
        ? undefined
        : { lines, top: at(raw.top), left: at(raw.left), right: at(raw.right), width: at(raw.width) };
}

/** The drawing of a node's middle lines, for a node `width` wide. */
export function renderNodeBody(body: NodeBody | undefined, width: number): VNode[] {
    if (!body) {
        return [];
    }
    const lineHeight = WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;
    const centre = body.left + (width - body.left - body.right) / 2;
    return body.lines.map((line, index) => svg('text', {
        class: {
            'node-body-text': true,
            [ZOOM_TEXT_CLASSES.detail]: true,
            ...(line.kind ? { [`node-body-${line.kind}`]: true } : {})
        },
        attrs: {
            x: centre,
            y: body.top + index * lineHeight + lineHeight / 2,
            'text-anchor': 'middle',
            'dominant-baseline': 'central'
        }
    }, line.text));
}
