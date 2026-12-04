/**
 * One node of the stock look for a product's own server (stock-node.ts): the
 * graph source's own node, under the product's ids.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type GModelElement, type PyGraphDocument, type PyGraphNode } from '../src/model/graph-gmodel-source';
import { stockFrame, stockNode } from '../src/model/stock-node';
import { framePin, settleFrames } from '../src/model/group-edges';
import { isUnwiredPin, placeUnwiredPins } from '../src/server/group-geometry';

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
    it("is drawn as the graph source draws it without the graph's passes: a node alone has no edge and no group", () => {
        const opens: PyGraphNode = { ...addi, id: 'op7', meta: { ...addi.meta, inner: { nodes: [{ id: 'held', kind: 'held', label: '', scope: '', ports: [] }], edges: [] } } };
        for (const given of [addi, opens]) {
            const doc: PyGraphDocument = { version: '1', graph: { id: 'root', nodes: [{ ...given, scope: 'root' }], edges: [], subgraphs: [{ id: 'root', kind: 'root', parent: null, controlNodeId: null }] } };
            const source = new GraphGModelSource({ nodeFamilies: FAMILIES });
            expect(source.transform(doc, { oneNode: true }).graph).toEqual(source.transform(doc).graph);
        }
    });

    it('is not taken for a document of more than one node, whose edges are marked and cut as ever', () => {
        const back: PyGraphNode = { ...addi, id: 'op8', label: 'arith.subi', ports: addi.ports.map(port => ({ ...port, id: port.id.replace('op6', 'op8') })) };
        const doc: PyGraphDocument = {
            version: '1',
            graph: {
                id: 'root',
                nodes: [{ ...addi, scope: 'root' }, { ...back, scope: 'root' }],
                edges: [
                    { id: 'e1', from: 'op6', fromPort: 'op6:out:0', to: 'op8', toPort: 'op8:in:0' },
                    { id: 'e2', from: 'op8', fromPort: 'op8:out:0', to: 'op6', toPort: 'op6:in:0' }
                ],
                subgraphs: [{ id: 'root', kind: 'root', parent: null, controlNodeId: null }]
            }
        };
        const source = new GraphGModelSource({ nodeFamilies: FAMILIES });
        expect(source.transform(doc, { oneNode: true }).graph).toEqual(source.transform(doc).graph);
    });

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
        // In the producer's order.
        expect([...portIds.keys()]).toEqual(['op6:in:0', 'op6:out:0', 'op6:in:1']);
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
        // Nor is it said: the node's meta is the one it was given.
        expect(openable.args![WorkflowDiagramMetadata.NODE_META]).toEqual(addi.meta);
        expect(stockNode({ ...addi, meta: undefined }, { openable: true }).node.args![WorkflowDiagramMetadata.NODE_META]).toBeUndefined();
        expect(openable.args!['wf:scope']).toBeUndefined();
    });

    it("says what the producer says when the `+` is pointed at, and only on a node that opens", () => {
        const title = 'Open scf.for: 1200 operations inside';
        expect(stockNode(addi, { openable: true, openTitle: title }).node.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBe(title);
        expect(stockNode(addi, { openTitle: title }).node.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBeUndefined();
    });
});

describe('what the producer gives a stock node', () => {
    it("puts each port's id on that port whatever order the node draws them in", () => {
        // A mux draws its select first, whatever order its ports are listed in.
        const mux: PyGraphNode = {
            id: 'm1', kind: 'mux', label: 'mux', scope: '',
            ports: [
                { id: 'm1:d0', name: 'd0', direction: 'in', pins: ['d0'] },
                { id: 'm1:d1', name: 'd1', direction: 'in', pins: ['d1'] },
                { id: 'm1:s', name: 's', direction: 'in', pins: ['s'] },
                { id: 'm1:y', name: 'y', direction: 'out', pins: ['y'] }
            ],
            meta: { symbol: 'mux' }
        };
        const ports = stockNode(mux).node.children!.filter(child => child.type.startsWith('port:'));
        expect(ports.map(port => [port.id, port.args![WorkflowDiagramMetadata.PORT_NAME]])).toEqual(
            expect.arrayContaining([['m1:d0', 'd0'], ['m1:d1', 'd1'], ['m1:s', 's'], ['m1:y', 'y']]));
        expect(ports).toHaveLength(4);
    });

    it('is drawn closed and opens only when asked, whatever its meta holds', () => {
        const held = { ...addi, meta: { ...addi.meta, inner: { nodes: [{ id: 'x', kind: 'k', label: 'x', scope: '', ports: [] }], edges: [], open: true } } };
        const plain = stockNode(held, { openTitle: 'Open it' }).node;
        expect(plain.type).toBe(WorkflowDiagramTypes.NODE_ACTOR);
        expect(plain.id).toBe('op6');
        expect(plain.args![WorkflowDiagramMetadata.NODE_OPENABLE] ?? false).toBe(false);
        expect(plain.args![WorkflowDiagramMetadata.NODE_OPEN_TITLE]).toBeUndefined();
        expect((plain.args![WorkflowDiagramMetadata.NODE_META] as any).inner).toBeUndefined();
        const opens = stockNode(held, { openable: true }).node;
        expect(opens.type).toBe(WorkflowDiagramTypes.NODE_ACTOR);
        expect(opens.args![WorkflowDiagramMetadata.NODE_OPENABLE]).toBe(true);
    });

    it('draws each port on the side of its direction, whatever side it says, as a frame puts its pins', () => {
        const { node, portIds } = stockNode({ ...addi, ports: [
            { id: 'p:n', name: 'n', direction: 'in', side: 'NORTH' },
            { id: 'p:s', name: 's', direction: 'out', side: 'SOUTH' },
            { id: 'p:w', name: 'w', direction: 'out', side: 'WEST' }
        ] });
        expect(node.children!.filter(child => child.type.startsWith('port:')).map(port => [port.id, port.layoutOptions!['elk.port.side']]))
            .toEqual([['p:n', 'WEST'], ['p:s', 'EAST'], ['p:w', 'EAST']]);
        expect([...portIds.keys()]).toEqual(['p:n', 'p:s', 'p:w']);
    });

    it('draws a bus and its members as ports of their own, each with its id', () => {
        const { node, portIds } = stockNode({ ...addi, ports: [
            { id: 'p:bus', name: 'd', direction: 'in', bus: { members: ['d0', 'd1'] } },
            { id: 'p:d', name: 'd', direction: 'in', busMember: 'd' },
            { id: 'p:q', name: 'q', direction: 'out' }
        ] } as PyGraphNode);
        const ports = node.children!.filter(child => child.type.startsWith('port:'));
        expect(ports.map(port => port.id).sort()).toEqual(['p:bus', 'p:d', 'p:q']);
        expect([...portIds.keys()]).toEqual(['p:bus', 'p:d', 'p:q']);
        expect(all(node).filter(element => element.id.includes('_bus_'))).toEqual([]);
    });

    it("gives a port's label its port's id, never that of a port of a name like it", () => {
        const { node } = stockNode({ ...addi, ports: [
            { id: 'p:x', name: 'x', direction: 'in' },
            { id: 'p:xl', name: 'x_label', direction: 'in' }
        ] });
        const ports = node.children!.filter(child => child.type.startsWith('port:'));
        expect(ports.map(port => [port.id, port.children![0].id])).toEqual([['p:x', 'p:x_label'], ['p:xl', 'p:xl_label']]);
    });

    it('refuses a kind the graph source draws as something other than a node', () => {
        for (const kind of ['wf-input', 'wf-output', 'state', 'group', 'if', 'loop']) {
            expect(() => stockNode({ ...addi, kind }), kind).toThrow(/is not drawn as a node/);
        }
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

    it("keeps room for its pins' names, and places those no edge ends on itself, for a layout engine of the product's", () => {
        const frame = stockFrame('op6', 'scf.for');
        frame.children!.push(framePin('op6:in:0', { name: '%c0', direction: 'in', type: 'index' }));
        frame.children!.push(framePin('op6:in:1', { name: '%unused_long_name', direction: 'in', type: 'index' }));
        frame.children!.push(framePin('op6:out:0', { name: '%result', direction: 'out', type: 'i32' }));
        const edge = { id: 'e', type: 'edge', sourceId: 'op6:in:0', targetId: 'op6:out:0' } as unknown as GModelElement;
        settleFrames([frame, edge]);
        const [wired, unwired, out] = frame.children!;
        expect([wired, unwired, out].map(isUnwiredPin)).toEqual([false, true, false]);
        // The padding holds the longest name on each side, and room under
        // the members for the pin no edge ends on.
        const padding = frame.layoutOptions!['elk.padding'];
        expect(padding).toMatch(/left=\d+/);
        expect(Number(/left=(\d+)/.exec(padding)![1])).toBeGreaterThan(Number(/right=(\d+)/.exec(padding)![1]));
        expect(Number(/bottom=(\d+)/.exec(padding)![1])).toBeGreaterThan(Number(/top=\d+,left=\d+,bottom=(\d+)/.exec(stockFrame('x', 'x').layoutOptions!['elk.padding'])![1]));
        (frame as any).size = { width: 300, height: 200 };
        placeUnwiredPins(frame as any);
        expect((unwired as any).position.x).toBeLessThan(0);
        expect((unwired as any).position.y).toBeGreaterThan(100);
    });

    it('settles again a frame whose pins an edge has reached since', () => {
        const frame = stockFrame('op6', 'scf.for');
        frame.children!.push(framePin('op6:in:0', { name: '%c0', direction: 'in', type: 'index' }));
        settleFrames([frame]);
        expect(isUnwiredPin(frame.children![0])).toBe(true);
        settleFrames([frame, { id: 'e', type: 'edge', sourceId: 'x', targetId: 'op6:in:0' } as unknown as GModelElement]);
        expect(isUnwiredPin(frame.children![0])).toBe(false);
        expect(() => placeUnwiredPins({ id: 'f', type: 'node:group', size: { width: 10, height: 10 } } as any)).not.toThrow();
    });

    it('is exported with those helpers from the package', () => {
        const here = path.dirname(fileURLToPath(import.meta.url));
        const barrel = readFileSync(path.resolve(here, '../src/index.ts'), 'utf8');
        expect(barrel).toContain("export { framePin, settleFrames } from './model/group-edges';");
        expect(barrel).toContain("export { isUnwiredPin, placeUnwiredPins } from './server/group-geometry';");
    });
});
