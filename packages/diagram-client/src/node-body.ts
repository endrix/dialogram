/**
 * The lines a producer puts in a node's middle (`meta.body`, on the wire the
 * node's `NODE_BODY` argument; shared `NodeBody`): an operation's attributes,
 * one to a line, in a column between its inputs' names and its outputs'
 * (under the inputs' and over the outputs' where the flow runs down).
 *
 * The server sizes the node for them and says where the column is
 * (graph-gmodel-source.ts): the node is wider between its names by the
 * column, or taller when the column has more lines than the node has rows.
 * The column is centred in the room between the names, its lines starting
 * at its left edge (a value broken onto several reads as one), in the
 * fixed-width font of a node's lines; a line's kind is the product's to colour
 * (`text.node-body-text.node-body-<kind>`). The text is detail (zoom-detail.ts): drawn only close
 * in. The lines take the place of the family's mark.
 */
import type { VNode } from 'snabbdom';
import { svg } from '@eclipse-glsp/client';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, type NodeBody, type NodeLine } from '@dialogram/shared';
import { ZOOM_TEXT_CLASSES } from './zoom-detail';

/** What a line's kind must be to be a class (`node-body-<kind>`), as the server checks it. */
const CLASS_NAME = /^[a-z][a-z0-9-]*$/;

/** The lines in a node's middle and their place; none for a node without. */
export function nodeBodyOf(node: { args?: Record<string, unknown> }): NodeBody | undefined {
    const raw = node.args?.[WorkflowDiagramMetadata.NODE_BODY] as Partial<NodeBody> | undefined;
    if (!raw || !Array.isArray(raw.lines)) {
        return undefined;
    }
    // A kind is a class of the line's text: none that is no class name.
    const lines = raw.lines
        .filter((line): line is NodeLine => !!line && typeof (line as NodeLine).text === 'string')
        .map(line => (line.kind === undefined || CLASS_NAME.test(line.kind) ? line : { text: line.text }));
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
    // The column centred in the room between the names, its lines from its left edge.
    const start = body.left + (width - body.left - body.right - body.width) / 2;
    return body.lines.map((line, index) => svg('text', {
        class: {
            'node-body-text': true,
            [ZOOM_TEXT_CLASSES.detail]: true,
            ...(line.kind ? { [`node-body-${line.kind}`]: true } : {})
        },
        attrs: {
            x: start,
            y: body.top + index * lineHeight + lineHeight / 2,
            'text-anchor': 'start',
            'dominant-baseline': 'central'
        }
    }, line.text));
}
