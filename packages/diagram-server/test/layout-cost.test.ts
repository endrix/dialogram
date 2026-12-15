import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ElkNode } from 'elkjs';
import {
    LAYOUT_RATES,
    costOfPass,
    estimateElkLayout,
    estimatePassMs,
    formatLayoutMs,
    layerSpan,
    passesOfElkGraph,
    presetOfElkGraph,
    unpricedNodesOfElkGraph,
    type LayoutPreset,
    type PassEdge
} from '../src/server/layout-cost';

/**
 * The layout estimate (layout-cost.ts): the layers the edges of a pass span,
 * the passes of an ELK graph, and the milliseconds an engine takes for them.
 * The rates themselves are measured (`layout-rates.measure.test.ts`); these
 * tests hold the arithmetic and the reading of a graph.
 */
const chain = (nodes: number): PassEdge[] => Array.from({ length: nodes - 1 }, (_, at) => ({ from: at, to: at + 1 }));

describe('the layers the edges of a pass span', () => {
    it('is one layer an edge along a chain', () => {
        expect(layerSpan(5, chain(5))).toBe(4);
        expect(layerSpan(1, [])).toBe(0);
        expect(layerSpan(0, [])).toBe(0);
    });

    it('counts every layer an edge skips', () => {
        // a → b → c → d, and a → d over the two layers between.
        expect(layerSpan(4, [...chain(4), { from: 0, to: 3 }])).toBe(3 + 3);
    });

    it('layers by the longest path, not the shortest', () => {
        // d is read by a directly and by c at the end of the chain: it sits after c.
        expect(layerSpan(4, [{ from: 0, to: 3 }, ...chain(4)])).toBe(3 + 3);
    });

    it('leaves the span of an edge that only orders the layers out of the cost', () => {
        const ordering = chain(4).map(edge => ({ ...edge, counted: false }));
        expect(layerSpan(4, ordering)).toBe(0);
        expect(layerSpan(4, [...ordering, { from: 0, to: 3 }])).toBe(3);
        // Without the chain the same edge spans one layer.
        expect(layerSpan(4, [{ from: 0, to: 3 }])).toBe(1);
    });

    it('layers nodes declared against the flow as it layers them declared along it', () => {
        const backwards = chain(6).map(edge => ({ from: 5 - edge.from, to: 5 - edge.to }));
        expect(layerSpan(6, backwards)).toBe(5);
        expect(layerSpan(6, [...backwards, { from: 5, to: 0 }])).toBe(5 + 5);
    });

    it('is the same for a graph whatever order its nodes are declared in', () => {
        // A dataflow graph in the order of its flow, then the same graph renumbered.
        const nodes = 400;
        let state = 7;
        const next = (): number => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
        const edges: PassEdge[] = [];
        for (let to = 1; to < nodes; to++) {
            for (let read = 0; read < 2; read++) {
                edges.push({ from: Math.floor(next() * to), to });
            }
        }
        const renumbered = Array.from({ length: nodes }, (_, at) => at).sort(() => next() - 0.5);
        const moved = edges.map(edge => ({ from: renumbered[edge.from], to: renumbered[edge.to] }));

        expect(layerSpan(nodes, moved)).toBe(layerSpan(nodes, edges));
        expect(layerSpan(nodes, edges)).toBeGreaterThan(nodes);
    });

    it('takes the edge that closes a cycle out of the layering, and still counts what it spans', () => {
        // a → b → c → a: the layers are a, b, c, and c → a runs back over two.
        expect(layerSpan(3, [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }])).toBe(1 + 1 + 2);
        // The same cycle met from a node declared after it.
        expect(layerSpan(4, [{ from: 2, to: 3 }, { from: 3, to: 1 }, { from: 1, to: 2 }, { from: 0, to: 1 }])).toBe(1 + 1 + 2 + 1);
    });

    it('breaks the cycles of a netlist as ELK does, the registers first', () => {
        // Each register is fed by its own logic and feeds it, and the logic of
        // the next register. One enable reaches every register. Declared
        // register by register, a search in the order of the model walks the
        // registers as one chain, and the enable spans all of it.
        const registers = 50;
        const enable = 0;
        const register = (at: number): number => 1 + 2 * at;
        const logic = (at: number): number => 2 + 2 * at;
        const edges: PassEdge[] = [];
        for (let at = 0; at < registers; at++) {
            edges.push({ from: enable, to: register(at) }, { from: register(at), to: logic(at) }, { from: logic(at), to: register(at) });
            if (at + 1 < registers) {
                edges.push({ from: register(at), to: logic(at + 1) });
            }
        }

        // In three layers (the enable, the registers, the logic) every edge spans one.
        // The order found is near it. As one chain the span is over 2,500.
        expect(edges).toHaveLength(199);
        expect(layerSpan(1 + 2 * registers, edges)).toBeLessThan(2 * edges.length);
    });

    it('does not order the layers by an edge the product says runs against the flow', () => {
        expect(layerSpan(2, [{ from: 1, to: 0, orders: false }])).toBe(0);
        // b → a would put a after b; unordered, a and b keep the layers the chain gives them.
        expect(layerSpan(3, [...chain(3), { from: 2, to: 0, orders: false }])).toBe(2 + 2);
    });

    it('ignores an edge of a node on itself and one that names no node of the pass', () => {
        expect(layerSpan(2, [{ from: 0, to: 0 }, { from: 0, to: 7 }, { from: -1, to: 1 }, { from: 0, to: 1 }])).toBe(1);
    });

    it('layers a pass of three hundred thousand nodes without recursion, declared either way', () => {
        const nodes = 300_000;
        expect(layerSpan(nodes, chain(nodes))).toBe(nodes - 1);
        expect(layerSpan(nodes, chain(nodes).map(edge => ({ from: nodes - 1 - edge.from, to: nodes - 1 - edge.to })))).toBe(nodes - 1);
    });
});

describe('the passes of an ELK graph', () => {
    const graph: ElkNode = {
        id: 'root',
        children: [
            { id: 'a', ports: [{ id: 'a.out' }] },
            {
                id: 'group',
                ports: [{ id: 'group.in' }],
                children: [{ id: 'x', ports: [{ id: 'x.in' }, { id: 'x.out' }] }, { id: 'y', ports: [{ id: 'y.in' }] }, { id: 'z' }]
            },
            { id: 'b', ports: [{ id: 'b.in' }] }
        ],
        edges: [
            { id: 'a-b', sources: ['a.out'], targets: ['b.in'] },
            { id: 'a-group', sources: ['a.out'], targets: ['group.in'] },
            // Declared at the root, between two nodes of the group.
            { id: 'x-y', sources: ['x.out'], targets: ['y.in'] },
            { id: 'x-z', sources: ['x'], targets: ['z'] },
            // Into the group from outside: bridged by the group's own port.
            { id: 'a-x', sources: ['a.out'], targets: ['x.in'] },
            { id: 'nowhere', sources: ['a.out'], targets: ['gone'] }
        ]
    };

    it('is one pass a container, with the edges between two of its nodes', () => {
        const [root, group] = passesOfElkGraph(graph);

        expect(root.nodes).toBe(3);
        expect(root.edges).toEqual([{ from: 0, to: 2 }, { from: 0, to: 1 }]);
        expect(group.nodes).toBe(3);
        expect(group.edges).toEqual([{ from: 0, to: 1 }, { from: 0, to: 2 }]);
        expect(passesOfElkGraph(graph)).toHaveLength(2);
    });

    it('stands a node at the edge of a pass for each port of the container an edge of the inside ends on', () => {
        const open: ElkNode = {
            id: 'root',
            children: [
                { id: 'a', ports: [{ id: 'a.out' }] },
                {
                    id: 'unit',
                    ports: [{ id: 'unit.in' }, { id: 'unit.spare' }, { id: 'unit.out' }],
                    children: [{ id: 'x', ports: [{ id: 'x.in' }, { id: 'x.out' }] }, { id: 'y', ports: [{ id: 'y.in' }, { id: 'y.out' }] }],
                    edges: [
                        { id: 'in-x', sources: ['unit.in'], targets: ['x.in'] },
                        { id: 'in-y', sources: ['unit.in'], targets: ['y.in'] },
                        { id: 'x-y', sources: ['x.out'], targets: ['y.in'] },
                        { id: 'y-out', sources: ['y.out'], targets: ['unit.out'] }
                    ]
                },
                { id: 'b', ports: [{ id: 'b.in' }] }
            ],
            edges: [
                { id: 'a-unit', sources: ['a.out'], targets: ['unit.in'] },
                { id: 'unit-b', sources: ['unit.out'], targets: ['b.in'] }
            ]
        };
        const [root, unit] = passesOfElkGraph(open);

        // Outside, the unit is one node, whichever of its ports an edge ends on.
        expect(root).toEqual({ nodes: 3, edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }] });
        // Inside, x and y, then the two ports in use. The spare one is no node.
        expect(unit.nodes).toBe(4);
        expect(unit.edges).toEqual([{ from: 2, to: 0 }, { from: 2, to: 1 }, { from: 0, to: 1 }, { from: 1, to: 3 }]);
        expect(layerSpan(unit.nodes, unit.edges)).toBe(1 + 2 + 1 + 1);
    });

    it('reads an edge of one source and one target as elkjs still accepts it, and every pair of a hyperedge', () => {
        const flat: ElkNode = {
            id: 'root',
            children: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
            edges: [{ id: 'old', source: 'a', target: 'b' } as any, { id: 'hyper', sources: ['a', 'b'], targets: ['c'] }]
        };
        expect(passesOfElkGraph(flat)[0].edges).toEqual([{ from: 0, to: 1 }, { from: 0, to: 2 }, { from: 1, to: 2 }]);
    });

    it('is none for a container that is not laid out in layers', () => {
        const mixed: ElkNode = {
            id: 'root',
            layoutOptions: { 'elk.algorithm': 'org.eclipse.elk.layered' },
            children: [
                { id: 'a' },
                { id: 'rows', layoutOptions: { 'elk.algorithm': 'box' }, children: [{ id: 'r1' }, { id: 'r2' }], edges: [{ id: 'r', sources: ['r1'], targets: ['r2'] }] },
                { id: 'kept', layoutOptions: { 'org.eclipse.elk.algorithm': 'fixed' }, children: [{ id: 'k1', children: [{ id: 'deep1' }, { id: 'deep2' }] }] }
            ],
            edges: [{ id: 'e', sources: ['a'], targets: ['rows'] }]
        };
        // The root, and the layered container inside the fixed one.
        expect(passesOfElkGraph(mixed).map(pass => [pass.nodes, pass.edges.length])).toEqual([[3, 1], [2, 0]]);
    });

    it('counts the nodes another algorithm lays out, which the estimate has no time for', () => {
        const nodes = (count: number, prefix: string): ElkNode[] => Array.from({ length: count }, (_, at) => ({ id: `${prefix}${at}` }));
        const forced: ElkNode = { id: 'root', layoutOptions: { 'elk.algorithm': 'force' }, children: nodes(200, 'n') };
        expect(unpricedNodesOfElkGraph(forced)).toBe(200);
        expect(estimateElkLayout(forced)).toMatchObject({ nodes: 0, elkjsMs: 0, serverMs: 0, unpriced: 200 });

        // Nodes kept where they are take no layout, and a layered container is costed.
        const mixed: ElkNode = {
            id: 'root',
            children: [
                { id: 'tree', layoutOptions: { 'org.eclipse.elk.algorithm': 'org.eclipse.elk.mrtree' }, children: nodes(7, 't') },
                { id: 'kept', layoutOptions: { 'elk.algorithm': 'fixed' }, children: nodes(5, 'k') }
            ]
        };
        expect(unpricedNodesOfElkGraph(mixed)).toBe(7);
        expect(estimateElkLayout(mixed)).toMatchObject({ nodes: 2, unpriced: 7 });
    });

    it('is none for a graph with no nodes', () => {
        expect(passesOfElkGraph({ id: 'root' })).toEqual([]);
        expect(estimateElkLayout({ id: 'root' })).toMatchObject({ nodes: 0, cost: 0, elkjsMs: 0, serverMs: 0, unpriced: 0 });
    });
});

describe('the preset an ELK graph is laid out with', () => {
    it('is read off the options that carry the cost, under either spelling', () => {
        expect(presetOfElkGraph({ id: 'r', layoutOptions: { 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' } })).toBe('default');
        expect(presetOfElkGraph({ id: 'r', layoutOptions: { 'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF' } })).toBe('middle');
        expect(presetOfElkGraph({ id: 'r', layoutOptions: { 'org.eclipse.elk.layered.crossingMinimization.strategy': 'NONE', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' } })).toBe('fast');
        expect(presetOfElkGraph({ id: 'r' })).toBe('middle');
    });

    it('is the untangled one for a graph that keeps the order of its model without network-simplex placement', () => {
        // The default preset with the options of Untangled and Free Ports over it.
        const untangled = { 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES', 'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF' };
        expect(presetOfElkGraph({ id: 'r', layoutOptions: untangled })).toBe('untangled');
        // The middle preset gives the order of the model up.
        expect(presetOfElkGraph({ id: 'r', layoutOptions: { ...untangled, 'elk.layered.considerModelOrder.strategy': 'NONE' } })).toBe('middle');
        expect(presetOfElkGraph({ id: 'r', layoutOptions: { ...untangled, 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' } })).toBe('default');
    });

    it('prices an untangled layout above the middle preset and, for long edges, far under the default one', () => {
        const pass = { cost: 1260, nodes: 150 };
        const ms = (preset: LayoutPreset): number => estimatePassMs(pass, LAYOUT_RATES[preset].elkjs);
        expect(ms('untangled')).toBeGreaterThan(2 * ms('middle'));
        expect(ms('untangled')).toBeLessThan(ms('default') / 4);
    });
});

describe('the milliseconds of a pass', () => {
    it('is the span, the nodes and their square at the rates of the engine', () => {
        const rates = { msPerSpanUnit: 2, msPerSpanUnitSquared: 0.01, msPerNode: 3, msPerNodeSquared: 0.5 };
        expect(estimatePassMs({ cost: 1000, nodes: 100 }, rates)).toBe(2000 + 10_000 + 300 + 5000);
        expect(estimatePassMs({ cost: 0, nodes: 0 }, rates)).toBe(0);
        // A product's own rates, with the arithmetic it had before it used the platform's.
        expect(estimatePassMs({ cost: 13_108, nodes: 2164 }, { msPerSpanUnit: 1.4, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0.02 }))
            .toBe(Math.round(13_108 * 1.4 + 0.02 * 2164 * 2164));
        expect(costOfPass({ nodes: 4, edges: [...chain(4), { from: 0, to: 3 }] })).toEqual({ cost: 6, nodes: 4 });
    });

    it('counts the nodes of a pass that no edge ends on', () => {
        expect(costOfPass({ nodes: 6, edges: [{ from: 1, to: 3 }, { from: 3, to: 3 }, { from: 5, to: 5 }, { from: 0, to: 9 }] })).toEqual({
            cost: 1,
            nodes: 6,
            unconnected: 4
        });
    });

    it('does not take a node for one without an edge whose edge runs to another container', () => {
        const passes = passesOfElkGraph({
            id: 'root',
            children: [
                { id: 'a', children: [{ id: 'a0' }, { id: 'a1' }] },
                { id: 'b', children: [{ id: 'b0' }, { id: 'b1' }, { id: 'b2' }] },
                { id: 'c' }
            ],
            edges: [{ id: 'e', sources: ['a0'], targets: ['b2'] }]
        });
        // The edge orders the two containers as well: only `c` of the root has none.
        expect(passes.map(pass => costOfPass(pass))).toEqual([
            { cost: 0, nodes: 3, unconnected: 1 },
            { cost: 0, nodes: 2, unconnected: 1 },
            { cost: 0, nodes: 3, unconnected: 2 }
        ]);
    });

    it('prices the nodes without an edge on their own, up to as many as were measured', () => {
        const rates = { msPerSpanUnit: 1, msPerSpanUnitSquared: 0, msPerNode: 2, msPerNodeSquared: 0.5, msPerNodeCubed: 0.1, unconnected: { msPerNode: 3, upTo: 50 } };
        const connected = (nodes: number): number => 2 * nodes + 0.5 * nodes ** 2 + 0.1 * nodes ** 3;
        expect(estimatePassMs({ cost: 7, nodes: 10 }, rates)).toBe(7 + connected(10));
        expect(estimatePassMs({ cost: 7, nodes: 60, unconnected: 50 }, rates)).toBe(7 + connected(10) + 150);
        expect(estimatePassMs({ cost: 7, nodes: 60, unconnected: 51 }, rates)).toBe(7 + connected(60));
        expect(estimatePassMs({ cost: 0, nodes: 9000, unconnected: 9000 }, { ...rates, unconnected: { msPerNode: 3 } })).toBe(27_000);
        // Rates that price no node apart price every node alike.
        expect(estimatePassMs({ cost: 7, nodes: 60, unconnected: 50 }, { ...rates, unconnected: undefined })).toBe(7 + connected(60));
    });

    it('sums the passes of a graph, at the rates of its preset or at the ones given', () => {
        const nested: ElkNode = {
            id: 'root',
            children: [{ id: 'a' }, { id: 'g', children: [{ id: 'x' }, { id: 'y' }, { id: 'z' }], edges: [{ id: 'e1', sources: ['x'], targets: ['y'] }, { id: 'e2', sources: ['y'], targets: ['z'] }] }],
            edges: [{ id: 'e0', sources: ['a'], targets: ['g'] }]
        };
        const rates = {
            elkjs: { msPerSpanUnit: 10, msPerSpanUnitSquared: 0, msPerNode: 1, msPerNodeSquared: 0 },
            'elk-server': { msPerSpanUnit: 1, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0 }
        };

        expect(estimateElkLayout(nested, rates)).toEqual({ nodes: 5, cost: 3, preset: 'middle', elkjsMs: 10 + 2 + 20 + 3, serverMs: 3, unpriced: 0 });
        const byPreset = estimateElkLayout(nested);
        expect(byPreset.elkjsMs).toBe(
            estimatePassMs({ cost: 1, nodes: 2 }, LAYOUT_RATES.middle.elkjs) + estimatePassMs({ cost: 2, nodes: 3 }, LAYOUT_RATES.middle.elkjs)
        );
    });

    it('holds every graph of the measurement within a factor of two, on both engines', () => {
        // What `layout-rates.measure.test.ts` wrote on the engines the platform ships, a line a
        // graph (ELK 0.12.2; the rates were fitted to the same graphs on ELK 0.10).
        const measured = readFileSync(path.join(__dirname, 'fixtures/layout-rates/measured.jsonl'), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => JSON.parse(line) as { family: string; nodes: number; preset: LayoutPreset; passNodes: number; cost: number; elkjsMs?: number; serverMs?: number });
        expect(measured).toHaveLength(84 + 24);
        expect(new Set(measured.map(line => line.preset))).toEqual(new Set(['default', 'middle', 'fast', 'untangled']));
        const off: string[] = [];
        let held = 0;
        for (const line of measured) {
            for (const [engine, ms] of [['elkjs', line.elkjsMs], ['elk-server', line.serverMs]] as const) {
                // Under 20 ms is the cost of asking; no time is an engine that gave up.
                if (typeof ms !== 'number' || ms < 20) {
                    continue;
                }
                const estimate = estimatePassMs({ cost: line.cost, nodes: line.passNodes }, LAYOUT_RATES[line.preset][engine]);
                if (estimate > ms * 2 || estimate * 2 < ms) {
                    off.push(`${line.family} ${line.nodes} on ${engine}: ${ms} ms, estimated ${estimate} ms`);
                } else {
                    held++;
                }
            }
        }
        // The smallest graph, laid out first, took both engines over twice its estimate.
        expect(off).toEqual(['local 30 on elkjs: 354 ms, estimated 98 ms', 'local 30 on elk-server: 73 ms, estimated 32 ms']);
        expect(held).toBeGreaterThan(190);
    });

    it('holds the graphs of a real design, which the rates were not fitted to, within a factor of three', () => {
        const checked = readFileSync(path.join(__dirname, 'fixtures/layout-rates/checked.jsonl'), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => JSON.parse(line) as { file: string; preset: LayoutPreset; passNodes: number; cost: number; elkjsMs: number; serverMs: number });
        expect(checked).toHaveLength(7);
        for (const line of checked) {
            for (const [engine, ms] of [['elkjs', line.elkjsMs], ['elk-server', line.serverMs]] as const) {
                const estimate = estimatePassMs({ cost: line.cost, nodes: line.passNodes }, LAYOUT_RATES[line.preset][engine]);
                expect(estimate / ms, `${line.file} on ${engine}`).toBeGreaterThan(1 / 3);
                expect(estimate / ms, `${line.file} on ${engine}`).toBeLessThan(3);
            }
        }
    });

    it('has a rate for every preset on both engines, and prices the server under elkjs for a large pass', () => {
        const large = { cost: 20_000, nodes: 3_000 };
        for (const preset of ['default', 'middle', 'fast'] as const) {
            const { elkjs, 'elk-server': server } = LAYOUT_RATES[preset];
            for (const rates of [elkjs, server]) {
                expect(Object.values(rates).every(rate => rate >= 0)).toBe(true);
                expect(estimatePassMs(large, rates)).toBeGreaterThan(0);
            }
            expect(estimatePassMs(large, server)).toBeLessThan(estimatePassMs(large, elkjs));
        }
    });

    it('is told in the unit a reader waits in', () => {
        expect(formatLayoutMs(850)).toBe('850 ms');
        expect(formatLayoutMs(12_400)).toBe('12 s');
        expect(formatLayoutMs(89_000)).toBe('89 s');
        expect(formatLayoutMs(7 * 60_000)).toBe('7 min');
        expect(formatLayoutMs(3 * 3_600_000)).toBe('3 h');
    });
});
