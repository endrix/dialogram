/**
 * One node of the stock look for a product's own server (stock-node.ts): the
 * graph source's own node, under the product's ids.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes, nodePortRowsOf, portColumnCentres, portColumnsWidth, verticalPortSide } from '@dialogram/shared';
import { GraphGModelSource, type GModelElement, type PyGraphDocument, type PyGraphNode } from '../src/model/graph-gmodel-source';
import { stockFrame, stockNode } from '../src/model/stock-node';
import { framePin, groupLayoutOptions, settleFrames } from '../src/model/group-edges';
import { growGroupsToFit, isUnwiredPin, placeUnwiredPins, restoreGroupGeometry } from '../src/server/group-geometry';
import { placePortLabel } from '../src/server/port-labels';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { convertToGModelRoot } from '../src/server/gmodel-convert';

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

/** How far apart a frame's pins are on a side, as a group lays out. */
const groupPortSpacing = (): string => groupLayoutOptions()['elk.spacing.portPort'];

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

describe('a stock node where the flow runs down', () => {
    const down = stockNode(addi, { nodeFamilies: FAMILIES, direction: 'DOWN' }).node;
    const ports = (down.children ?? []).filter(child => child.type.startsWith('port:')) as any[];
    const byId = (id: string): any => ports.find(port => port.id === id);
    const pad = WorkflowDiagramConstants.PORT_AREA_PADDING_PX;
    const portH = WorkflowDiagramConstants.PORT_HEIGHT_PX;
    // The type is under the body, in the band the node's height keeps for it.
    const bodyBottom = down.size!.height - WorkflowDiagramConstants.NODE_FOOTER_LABEL_HEIGHT_PX;

    it('has its inputs on its top edge and its outputs on the bottom edge of its body, in its order', () => {
        for (const id of ['op6:in:0', 'op6:in:1']) {
            expect(byId(id).layoutOptions['elk.port.side']).toBe('NORTH');
            expect(byId(id).args[WorkflowDiagramMetadata.PORT_SIDE]).toBe('NORTH');
            expect(byId(id).position.y).toBe(-portH / 2);
        }
        const out = byId('op6:out:0');
        expect(out.layoutOptions['elk.port.side']).toBe('SOUTH');
        expect(out.args[WorkflowDiagramMetadata.PORT_SIDE]).toBe('SOUTH');
        expect(out.position.y).toBe(bodyBottom - portH / 2);
        expect(byId('op6:in:0').position.x).toBeLessThan(byId('op6:in:1').position.x);
    });

    it('names each port in its column, the inputs under the header and the outputs over the bottom edge', () => {
        const label = (port: any): any => port.children[0];
        const header = WorkflowDiagramConstants.HEADER_HEIGHT_PX;
        const boxes = ['op6:in:0', 'op6:in:1'].map(id => {
            const port = byId(id);
            const name = label(port);
            // Centred on its dot, in the row under the header.
            expect(name.position.x + name.size.width / 2).toBe(port.size.width / 2);
            expect(port.position.y + name.position.y).toBe(header + pad);
            return { left: port.position.x + name.position.x, right: port.position.x + name.position.x + name.size.width };
        });
        expect(boxes[0].right).toBeLessThan(boxes[1].left);
        const out = byId('op6:out:0');
        expect(out.position.y + label(out).position.y + label(out).size.height).toBe(bodyBottom - pad);
        expect(nodePortRowsOf(down.args)).toEqual({ top: 2 * pad + label(byId('op6:in:0')).size.height, bottom: 2 * pad + label(out).size.height });
    });

    it('keeps its names where they are when the server places the labels again, and its sides for the layout', () => {
        for (const port of ports) {
            const name = port.children[0];
            const again = { ...name, position: { ...name.position } };
            placePortLabel(again, port, WorkflowDiagramConstants.PORT_LABEL_GAP_PX);
            expect(again.position, port.id).toEqual(name.position);
        }
        const elkSide = (port: any): string => (new WorkflowLayoutConfigurator() as any).portOptions(port)['elk.port.side'];
        expect(Object.fromEntries(ports.map(port => [port.id, elkSide(port)]))).toEqual({ 'op6:in:0': 'NORTH', 'op6:in:1': 'NORTH', 'op6:out:0': 'SOUTH' });
    });

    it('keeps no row at its bottom when it has no output, its lines and type where any node has them', () => {
        const sink: PyGraphNode = { ...addi, id: 'op9', ports: addi.ports!.filter(port => port.direction === 'in') };
        const drawn = stockNode(sink, { nodeFamilies: FAMILIES, direction: 'DOWN' }).node;
        expect(nodePortRowsOf(drawn.args).bottom).toBe(0);
        expect(nodePortRowsOf(drawn.args).top).toBeGreaterThan(0);
    });

    it('is as wide as the names of an edge need, the columns centred on it', () => {
        const widths = (ids: string[]): number[] => ids.map(id => Math.max(byId(id).size.width, byId(id).children[0].size.width));
        expect(down.size!.width).toBeGreaterThanOrEqual(portColumnsWidth(widths(['op6:in:0', 'op6:in:1'])));
        const centres = portColumnCentres(widths(['op6:in:0', 'op6:in:1']), down.size!.width);
        expect(['op6:in:0', 'op6:in:1'].map(id => byId(id).position.x + byId(id).size.width / 2)).toEqual(centres);
        // Longer names, a wider node: the inputs' row holds both.
        const wide = stockNode({ ...addi, ports: addi.ports.map(port => ({ ...port, name: `${port.name}_with_a_long_name` })) }, { direction: 'DOWN' }).node;
        const names = (wide.children ?? []).filter(child => child.type === WorkflowDiagramTypes.PORT_INPUT).map(port => port.children![0].size!.width);
        expect(wide.size!.width).toBeGreaterThan(down.size!.width);
        expect(wide.size!.width).toBeGreaterThanOrEqual(portColumnsWidth(names));
    });

    it('is drawn across as ever by default, and when it has no port', () => {
        expect(stockNode(addi, { nodeFamilies: FAMILIES, direction: 'RIGHT' })).toEqual(stockNode(addi, { nodeFamilies: FAMILIES }));
        expect(stockNode(addi, { nodeFamilies: FAMILIES }).node.args?.[WorkflowDiagramMetadata.NODE_PORT_ROWS]).toBeUndefined();
        const portless = { ...addi, ports: [] };
        expect(stockNode(portless, { direction: 'DOWN' })).toEqual(stockNode(portless));
    });

    it('is not drawn so by a whole graph, whatever it is asked', () => {
        const doc: PyGraphDocument = { version: '1', graph: { id: 'root', nodes: [{ ...addi, scope: 'root' }, { ...addi, id: 'op9', label: 'other', scope: 'root' }], edges: [], subgraphs: [{ id: 'root', kind: 'root', parent: null, controlNodeId: null }] } };
        const source = new GraphGModelSource({ nodeFamilies: FAMILIES });
        expect(source.transform(doc, { oneNode: true, flowDown: true }).graph).toEqual(source.transform(doc).graph);
    });

    it('reads a top or a bottom side in either case, and nothing else', () => {
        expect(['NORTH', 'south', 'WEST', 'EAST', 3, undefined].map(verticalPortSide)).toEqual(['NORTH', 'SOUTH', undefined, undefined, undefined, undefined]);
        expect(nodePortRowsOf(undefined)).toEqual({ top: 0, bottom: 0 });
        expect(nodePortRowsOf({ [WorkflowDiagramMetadata.NODE_PORT_ROWS]: { top: 'x', bottom: 12 } })).toEqual({ top: 0, bottom: 12 });
        expect(portColumnsWidth([])).toBe(0);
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

    it('puts its pins on the top and the bottom where the flow runs down, names beside their wires, all placed by the layout', () => {
        const frame = stockFrame('op6', 'func.func @f');
        frame.children!.push(framePin('op6:in:0', { name: '%lhs', direction: 'in', type: 'i32' }, 'DOWN'));
        frame.children!.push(framePin('op6:in:1', { name: '%unused_long_name', direction: 'in', type: 'i32' }, 'DOWN'));
        frame.children!.push(framePin('op6:out:0', { name: 'ret0', direction: 'out', type: 'i32' }, 'DOWN'));
        const across = stockFrame('op7', 'func.func @f');
        across.children!.push(framePin('op7:in:0', { name: '%lhs', direction: 'in', type: 'i32' }));
        across.children!.push(framePin('op7:out:0', { name: 'ret0', direction: 'out', type: 'i32' }));
        const edges = ['op6:in:0', 'op6:out:0', 'op7:in:0', 'op7:out:0'].map((end, k) => ({ id: `e${k}`, type: 'edge', sourceId: end, targetId: 'x' }) as unknown as GModelElement);
        settleFrames([frame, across, ...edges]);
        const [lhs, unused, ret] = frame.children! as any[];
        expect([lhs, unused, ret].map(pin => [pin.layoutOptions['elk.port.side'], pin.args[WorkflowDiagramMetadata.PORT_SIDE]])).toEqual([['NORTH', 'NORTH'], ['NORTH', 'NORTH'], ['SOUTH', 'SOUTH']]);
        // The layout places a pin no edge ends on with the others, on its edge.
        expect(isUnwiredPin(unused)).toBe(false);
        // A row for the names under the band and one over the bottom line,
        // none beside the members, and the pins of an edge as far apart as
        // the widest name.
        const inset = (frame: GModelElement, side: string): number => Number(new RegExp(`${side}=(\\d+)`).exec(frame.layoutOptions!['elk.padding'])![1]);
        expect(inset(frame, 'top')).toBeGreaterThan(inset(across, 'top'));
        expect(inset(frame, 'bottom')).toBeGreaterThan(inset(across, 'bottom'));
        expect(inset(frame, 'left')).toBeLessThan(inset(across, 'left'));
        expect(inset(frame, 'right')).toBeLessThan(inset(across, 'right'));
        expect(Number(frame.layoutOptions!['elk.spacing.portPort'])).toBeGreaterThan(Number(groupPortSpacing()));
        expect(across.layoutOptions!['elk.spacing.portPort']).toBe(groupPortSpacing());
    });

    it('keeps a pin on the top on the top line and one on the bottom on the bottom line, as the frame grows or is opened again', () => {
        const frame = stockFrame('op6', 'func.func @f');
        frame.children!.push(framePin('op6:in:0', { name: '%lhs', direction: 'in', type: 'i32' }, 'DOWN'));
        frame.children!.push(framePin('op6:out:0', { name: 'ret0', direction: 'out', type: 'i32' }, 'DOWN'));
        const member = { id: 'm', type: WorkflowDiagramTypes.NODE_ACTOR, position: { x: 20, y: 40 }, size: { width: 80, height: 40 }, children: [] } as unknown as GModelElement;
        frame.children!.push(member);
        const edges = [
            { id: 'e_in', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'op6:in:0', targetId: 'm' },
            { id: 'e_out', type: WorkflowDiagramTypes.EDGE_CONNECTION, sourceId: 'm', targetId: 'op6:out:0' }
        ] as unknown as GModelElement[];
        settleFrames([frame, ...edges]);
        const root = convertToGModelRoot({ graph: { id: 'root', type: 'graph', children: [{ ...frame, position: { x: 100, y: 50 }, size: { width: 200, height: 120 } }, ...edges] } } as any);
        const byId = new Map(all(root as any).map(element => [element.id, element as any]));
        const [group, lhs, ret] = ['op6', 'op6:in:0', 'op6:out:0'].map(id => byId.get(id));
        const size = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
        lhs.position = { x: 60, y: -size / 2 };
        ret.position = { x: 60, y: 120 - size / 2 };

        // A member moved lower grows the frame: the bottom pin goes with its line.
        byId.get('m').position = { x: 20, y: 140 };
        expect(growGroupsToFit(byId.get('m'))).toEqual([group]);
        expect(ret.position.y).toBe(group.size.height - size / 2);
        expect(lhs.position.y).toBe(-size / 2);

        // Opened again: each pin on its line, where its route crossed it.
        byId.get('m').position = { x: 20, y: 40 };
        restoreGroupGeometry(root as any, new Map([
            ['e_in', [{ x: 170, y: 50 }, { x: 170, y: 90 }]],
            ['e_out', [{ x: 150, y: 130 }, { x: 150, y: 170 }]]
        ]));
        expect(lhs.position).toEqual({ x: 70 - size / 2, y: -size / 2 });
        expect(ret.position).toEqual({ x: 50 - size / 2, y: group.size.height - size / 2 });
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
