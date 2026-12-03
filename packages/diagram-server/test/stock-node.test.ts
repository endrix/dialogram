/**
 * One node of the stock look for a product's own server (stock-node.ts): the
 * graph source's own node, under the product's ids.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type GModelElement, type PyGraphDocument, type PyGraphNode } from '../src/model/graph-gmodel-source';
import { stockFrame, stockNode } from '../src/model/stock-node';
import { framePin } from '../src/model/group-edges';

const FAMILIES = [{ annotation: 'arith', color: '#4a90d9' }];

const addi: PyGraphNode = {
    id: 'op6',
    kind: 'arith',
    label: 'arith.addi',
    type: '%sum : i32',
    scope: 'anywhere',
    ports: [
        { id: 'op6:in:0', name: '%acc', direction: 'in', type: 'i32' },
        { id: 'op6:out:0', name: '%sum', direction: 'out', type: 'i32' },
        { id: 'op6:in:1', name: '%idx_i32', direction: 'in', type: 'i32' }
    ],
    meta: { definitionAnnotations: [{ name: 'arith' }], lines: ['overflowFlags #arith.overflow<none>'] }
};

const all = (element: GModelElement): GModelElement[] => [element, ...(element.children ?? []).flatMap(all)];

describe('a stock node for a product', () => {
    it("is the graph source's node: its size, header, lines, type under it and family", () => {
        const { node } = stockNode(addi, { nodeFamilies: FAMILIES });
        const doc: PyGraphDocument = { version: '1', graph: { id: 'root', nodes: [{ ...addi, scope: 'root' }], edges: [] } };
        const reference = new GraphGModelSource({ nodeFamilies: FAMILIES }).transform(doc).graph.children!
            .find(child => child.type.startsWith('node:'))!;
        expect(node.type).toBe(WorkflowDiagramTypes.NODE_ACTOR);
        expect(node.size).toEqual((reference as any).size);
        expect(node.cssClasses).toEqual(reference.cssClasses);
        expect(node.cssClasses).toContain('external-actor-arith');
        const header = node.children!.find(child => child.type === WorkflowDiagramTypes.COMPARTMENT_HEADER)!;
        expect(header.children!.find(child => child.type === WorkflowDiagramTypes.LABEL_NAME)!.text).toBe('arith.addi');
        expect(node.args![WorkflowDiagramMetadata.NODE_LINES]).toEqual([{ text: 'overflowFlags #arith.overflow<none>' }]);
        expect(node.args!['wf:footerTypeLabel']).toBe('%sum : i32');
    });

    it("takes the producer's ids: the node's, and each port's with its label", () => {
        const { node, portIds } = stockNode(addi);
        expect(node.id).toBe('op6');
        const ports = node.children!.filter(child => child.type.startsWith('port:'));
        // Inputs on the left in the producer's order, then the output.
        expect(ports.map(port => [port.id, port.type, (port.children![0] as any).text])).toEqual([
            ['op6:in:0', WorkflowDiagramTypes.PORT_INPUT, '%acc'],
            ['op6:in:1', WorkflowDiagramTypes.PORT_INPUT, '%idx_i32'],
            ['op6:out:0', WorkflowDiagramTypes.PORT_OUTPUT, '%sum']
        ]);
        expect(ports.map(port => port.children![0].id)).toEqual(['op6:in:0_label', 'op6:in:1_label', 'op6:out:0_label']);
        expect(ports.map(port => (port.children![0].args as any)[WorkflowDiagramMetadata.PORT_ID])).toEqual(ports.map(port => port.id));
        expect([...portIds.keys()]).toEqual(['op6:in:0', 'op6:in:1', 'op6:out:0']);
        // No element keeps the name the graph source gave it.
        expect(all(node).filter(element => element.id.startsWith('arith.addi'))).toEqual([]);
        expect(node.args![WorkflowDiagramMetadata.AST_PATH]).toBe('op6');
    });

    it('keeps two ports of one name apart', () => {
        const muli: PyGraphNode = {
            id: 'op9', kind: 'arith', label: 'arith.muli', scope: '',
            ports: [
                { id: 'op9:in:0', name: '%x', direction: 'in' },
                { id: 'op9:in:1', name: '%x', direction: 'in' },
                { id: 'op9:out:0', name: '%y', direction: 'out' }
            ]
        };
        const { node } = stockNode(muli);
        expect(node.children!.filter(child => child.type.startsWith('port:')).map(port => port.id)).toEqual(['op9:in:0', 'op9:in:1', 'op9:out:0']);
    });

    it("draws the `+` of a node that opens, its header the toggle's room wider", () => {
        const closed = stockNode({ ...addi, label: 'scf.for' }).node;
        const openable = stockNode({ ...addi, label: 'scf.for' }, { openable: true }).node;
        expect(closed.args![WorkflowDiagramMetadata.NODE_OPENABLE] ?? false).toBe(false);
        expect(openable.args![WorkflowDiagramMetadata.NODE_OPENABLE]).toBe(true);
        expect(openable.size!.width).toBeGreaterThanOrEqual(closed.size!.width);
        // What it holds is never drawn: closed, it is one node.
        expect(all(openable).filter(element => element.id.includes('held'))).toEqual([]);
    });

    it("says what the producer says when the `+` is pointed at, and only on a node that opens", () => {
        const title = 'Open scf.for: 1200 operations inside';
        expect(stockNode(addi, { openable: true, openTitle: title }).node.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBe(title);
        expect(stockNode(addi, { openTitle: title }).node.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBeUndefined();
    });
});

describe('a stock frame for a product', () => {
    it("is an open node's frame, titled as written, closed by its own id", () => {
        const { node } = stockNode({ ...addi, label: 'scf.for' }, { openable: true, openTitle: 'Open it' });
        const frame = stockFrame('op6', 'scf.for %i = %c0 to %c10 step %c1', node.args);
        expect(frame.type).toBe(WorkflowDiagramTypes.NODE_GROUP);
        expect(frame.args![WorkflowDiagramMetadata.GROUP_LABEL]).toBe('scf.for %i = %c0 to %c10 step %c1');
        expect(frame.args![WorkflowDiagramMetadata.OPEN_NODE_KEY]).toBe('op6');
        // What the node said is carried, but not that it opens: it is open.
        expect(frame.args![WorkflowDiagramMetadata.ENTITY_NAME]).toBe('scf.for');
        expect(frame.args![WorkflowDiagramMetadata.NODE_OPENABLE]).toBeUndefined();
        expect(frame.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBeUndefined();
        expect(frame.cssClasses).toContain('workflow-group-titled');
        expect(frame.layoutOptions?.['elk.padding']).toBeDefined();
    });

    it('takes its pins from framePin: inputs on the left, outputs on the right', () => {
        const frame = stockFrame('op6', 'scf.for');
        frame.children!.push(framePin('op6:in:0', { name: '%c0', direction: 'in', type: 'index' }));
        frame.children!.push(framePin('op6:out:0', { name: '%result', direction: 'out', type: 'i32' }));
        expect(frame.children!.map(pin => [pin.type, pin.layoutOptions?.['elk.port.side'], pin.args![WorkflowDiagramMetadata.FRAME_PIN]])).toEqual([
            [WorkflowDiagramTypes.PORT_GROUP_BOUNDARY, 'WEST', true],
            [WorkflowDiagramTypes.PORT_GROUP_BOUNDARY, 'EAST', true]
        ]);
    });
});
