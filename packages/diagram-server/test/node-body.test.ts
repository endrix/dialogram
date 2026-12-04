/**
 * The lines a producer puts in a node's middle (`meta.body`): a column
 * between its inputs' names and its outputs'.
 *
 * They reach the client as the node's `NODE_BODY` argument with the place
 * the server gave them. The node is wider between its names by the column,
 * and taller when the column has more lines than the node has rows; the
 * column is centred in the height of the rows. A node without ports is its
 * header and its column; where the flow runs down the column is between the
 * inputs' names and the outputs'. A symbol, a frame and a state take none.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, textColumns, type NodeBody } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument, type PyGraphPort } from '../src/model/graph-gmodel-source';

type Element = { id: string; args?: Record<string, unknown>; size?: { width: number; height: number } };

const LINE = WorkflowDiagramConstants.NODE_LINE_HEIGHT_PX;
const PAD = WorkflowDiagramConstants.NODE_LINE_PADDING_PX;
const COLUMN = 6;

const io = (inputs: number, outputs: number): PyGraphPort[] => [
    ...Array.from({ length: inputs }, (_, k) => ({ id: `node:a:in${k}`, name: `in${k}`, direction: 'in' as const })),
    ...Array.from({ length: outputs }, (_, k) => ({ id: `node:a:out${k}`, name: `out${k}`, direction: 'out' as const }))
];

function docWith(meta: Record<string, unknown> | undefined, ports: PyGraphPort[], kind = 'actor'): PyGraphDocument {
    return { version: '1', graph: { id: 'root', nodes: [{ id: 'node:a', kind, label: 'a', scope: 'scope:root', meta, ports }], edges: [] } };
}

const nodeFor = (meta?: Record<string, unknown>, ports: PyGraphPort[] = io(1, 1), kind?: string): Element =>
    (new GraphGModelSource().transform(docWith(meta, ports, kind)).graph.children as unknown as Element[]).find(e => e.id === 'a')!;

const bodyOf = (node: Element): NodeBody | undefined => node.args?.[WorkflowDiagramMetadata.NODE_BODY] as NodeBody | undefined;

describe('lines in the middle of a node', () => {
    it('reach the client in order, each with its kind, and where they are', () => {
        const node = nodeFor({ body: [{ text: 'predicate ult', kind: 'attr' }, 'value 0'] });
        const body = bodyOf(node)!;

        expect(body.lines).toEqual([{ text: 'predicate ult', kind: 'attr' }, { text: 'value 0' }]);
        expect(body.width).toBe(COLUMN * textColumns('predicate ult'));
        expect(body.left).toBeGreaterThan(0);
        expect(body.right).toBeGreaterThan(0);
        expect(node.args?.[WorkflowDiagramMetadata.NODE_LINES]).toBeUndefined();
    });

    it('widen the node between its names by the column, as tall while the rows hold it', () => {
        const plain = nodeFor(undefined, io(2, 2));
        const text = 'overflowFlags #arith.overflow<none>';
        const one = nodeFor({ body: [text] }, io(2, 2));
        const body = bodyOf(one)!;

        // As tall as the same node without, the least a node is included.
        expect(one.size!.height).toBe(plain.size!.height);
        expect(nodeFor({ body: ['x'] }, io(1, 1)).size!.height).toBe(nodeFor(undefined, io(1, 1)).size!.height);
        // The room between the names holds the column and its padding.
        expect(one.size!.width - body.left - body.right).toBeGreaterThanOrEqual(COLUMN * text.length + 2 * PAD);
        expect(one.size!.width).toBeGreaterThan(plain.size!.width);
    });

    it('centre the column in the height of the rows, under the header', () => {
        const node = nodeFor({ body: ['value 0'] }, io(3, 1));
        const body = bodyOf(node)!;
        const header = WorkflowDiagramConstants.HEADER_HEIGHT_PX;

        expect(body.top + LINE / 2).toBeCloseTo(header + (node.size!.height - header) / 2, 5);
    });

    it('break a line too long for a node onto the next, and stop at the most a node draws', () => {
        const long = 'dense<[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]> : tensor<18xi32>';
        const lines = bodyOf(nodeFor({ body: [{ text: `value ${long}`, kind: 'attr' }] }))!.lines;

        expect(lines.length).toBeGreaterThan(1);
        expect(lines.every(line => textColumns(line.text) <= WorkflowDiagramConstants.NODE_LINE_MAX_CHARS)).toBe(true);
        expect(lines.every(line => line.kind === 'attr')).toBe(true);
        // Broken after a comma or a space, nothing lost.
        expect(lines.map(line => line.text).join(' ').replace(/ +/g, ' ')).toBe(`value ${long}`.replace(/ +/g, ' '));
        // A word longer than a line is broken at the column.
        const word = 'x'.repeat(100);
        expect(bodyOf(nodeFor({ body: [word] }))!.lines.map(line => line.text).join('')).toBe(word);

        const many = Array.from({ length: 20 }, (_, k) => `attr${k} ${k}`);
        const cut = bodyOf(nodeFor({ body: many }))!.lines;
        expect(cut).toHaveLength(WorkflowDiagramConstants.NODE_BODY_MAX_LINES);
        expect(cut[cut.length - 1].text).toBe(`attr${WorkflowDiagramConstants.NODE_BODY_MAX_LINES - 1} ${WorkflowDiagramConstants.NODE_BODY_MAX_LINES - 1}…`);
        // Twelve lines and nothing more to say: no ellipsis for blank padding.
        const twelve = Array.from({ length: WorkflowDiagramConstants.NODE_BODY_MAX_LINES }, (_, k) => `a${k}`);
        const padded = bodyOf(nodeFor({ body: [...twelve, '', null, '   '] }))!.lines;
        expect(padded.map(line => line.text)).toEqual(twelve);
        // Read up to a bound that would split a character: not through it.
        const split = bodyOf(nodeFor({ body: [`${'x'.repeat(4 * 12 * 48 - 1)}😀 tail`] }))!.lines;
        expect(split.map(line => line.text).join('')).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
        // A value of a million characters is read no further than drawn.
        const huge = bodyOf(nodeFor({ body: [`value dense<[${'1, '.repeat(400_000)}1]>`] }))!.lines;
        expect(huge).toHaveLength(WorkflowDiagramConstants.NODE_BODY_MAX_LINES);
        expect(huge[huge.length - 1].text.endsWith('…')).toBe(true);
        expect(huge.every(line => textColumns(line.text) <= WorkflowDiagramConstants.NODE_LINE_MAX_CHARS)).toBe(true);
    });

    it('make the node taller when the column has more lines than it has rows', () => {
        const lines = Array.from({ length: 8 }, (_, k) => `attr${k} ${k}`);
        const node = nodeFor({ body: lines }, io(1, 1));
        const body = bodyOf(node)!;

        expect(node.size!.height).toBe(WorkflowDiagramConstants.HEADER_HEIGHT_PX + 8 * LINE + 2 * WorkflowDiagramConstants.PORT_AREA_PADDING_PX);
        expect(body.top).toBe(WorkflowDiagramConstants.HEADER_HEIGHT_PX + WorkflowDiagramConstants.PORT_AREA_PADDING_PX);
    });

    it('leave a node without ports its header and its column, the column across it', () => {
        const node = nodeFor({ body: ['value 0', 'width 32'] }, []);
        const body = bodyOf(node)!;

        expect(body.left).toBe(0);
        expect(body.right).toBe(0);
        expect(node.size!.height).toBe(WorkflowDiagramConstants.HEADER_HEIGHT_PX + 2 * LINE + 2 * WorkflowDiagramConstants.PORT_AREA_PADDING_PX);
    });

    it('sit between the inputs’ names and the outputs’ where the flow runs down', () => {
        const doc = docWith({ body: ['predicate ult', 'x 1'] }, io(2, 1));
        const plainDoc = docWith(undefined, io(2, 1));
        const one = (d: PyGraphDocument): Element =>
            (new GraphGModelSource().transform(d, { oneNode: true, flowDown: true }).graph.children as unknown as Element[]).find(e => e.id === 'a')!;
        const node = one(doc);
        const plain = one(plainDoc);
        const body = bodyOf(node)!;
        const rows = node.args?.[WorkflowDiagramMetadata.NODE_PORT_ROWS] as { top: number; bottom: number };

        expect(body.left).toBe(0);
        expect(body.right).toBe(0);
        expect(body.top).toBe(WorkflowDiagramConstants.HEADER_HEIGHT_PX + rows.top);
        expect(node.size!.height).toBeGreaterThanOrEqual(plain.size!.height + 2 * LINE);
    });

    it('are kept with the node’s own lines, under them at the bottom', () => {
        const node = nodeFor({ body: ['value 0'], lines: ['handshake.func'] });

        expect(bodyOf(node)!.lines).toEqual([{ text: 'value 0' }]);
        expect(node.args?.[WorkflowDiagramMetadata.NODE_LINES]).toEqual([{ text: 'handshake.func' }]);
    });

    it('are not taken by a state, and an empty or malformed list is none', () => {
        expect(bodyOf(nodeFor({ body: ['x'] }, [], 'state'))).toBeUndefined();
        expect(bodyOf(nodeFor({ body: [] }))).toBeUndefined();
        expect(bodyOf(nodeFor({ body: 'value 0' }))).toBeUndefined();
        expect(bodyOf(nodeFor({ body: [null, { kind: 'x' }] }))).toBeUndefined();
    });
});
