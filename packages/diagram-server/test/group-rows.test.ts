/**
 * A group laid out in rows.
 *
 * A producer may put the members of a group in rows (`meta.row`, the first
 * row on top): the actions of a state by the order they are tried in, say.
 * The members of a row sit side by side in the order the producer gave them,
 * the rows one under another. These tests pin what the transform hands the
 * layout, then run the real ELK and check where the members end up.
 */
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { GGraph, GNode } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { ToggleNodeOpenOperation, WorkflowDiagramConstants, WorkflowDiagramMetadata } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { openNodes } from '../src/model/open-nodes';
import { portBusStateOf } from '../src/model/port-bundles';
import { stableNodeIds } from '../src/model/stable-ids';
import { applyBoundaryFlowLayerConstraints } from '../src/operations/boundary-flow-layout';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { windowOn } from './drawn-window';
import { boxOf, nodes } from './structure-frames-helpers';

type Element = { id: string; type: string; args?: Record<string, any>; layoutOptions?: Record<string, string>; children?: Element[] };

/** A member with one output, as an action that leads somewhere has. */
function member(name: string, scope: string, row?: unknown) {
    return {
        id: `node:${name}`,
        kind: 'actor',
        label: name,
        scope,
        ports: [{ id: `port:node:${name}:out`, name: 'out', direction: 'out' as const }],
        ...(row !== undefined ? { meta: { row } } : {})
    };
}

/** Group S: first (row 0), then left and right (row 1), then last (row 2); group T beside it, with no rows. */
function document(extra: ReturnType<typeof member>[] = []): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'root',
            nodes: [
                // Not in row order: the rows are the producer's word, not the order of the nodes.
                member('left', 'scope:S', 1),
                member('last', 'scope:S', 2),
                member('first', 'scope:S', 0),
                member('right', 'scope:S', 1),
                member('t1', 'scope:T'),
                member('t2', 'scope:T'),
                ...extra
            ] as any,
            edges: [
                { id: 'e:first->T', from: 'port:node:first:out', to: 'scope:T', scope: 'scope:root' },
                { id: 'e:left->T', from: 'port:node:left:out', to: 'scope:T', scope: 'scope:root' },
                { id: 'e:right->T', from: 'port:node:right:out', to: 'scope:T', scope: 'scope:root' },
                { id: 'e:last->S', from: 'port:node:last:out', to: 'scope:S', scope: 'scope:root' }
            ],
            subgraphs: [
                { id: 'scope:S', kind: 'group', label: 'S' },
                { id: 'scope:T', kind: 'group', label: 'T' }
            ]
        }
    };
}

const find = (elements: Element[] | undefined, id: string): Element | undefined => {
    for (const element of elements ?? []) {
        if (element.id === id) {
            return element;
        }
        const hit = find(element.children, id);
        if (hit) {
            return hit;
        }
    }
    return undefined;
};
const transform = (doc: PyGraphDocument): Element[] =>
    new GraphGModelSource().transform(doc).graph.children as unknown as Element[];

describe('a group whose members carry a row', () => {
    it('is laid out downward, each row a partition, and says so', () => {
        const root = transform(document());
        const group = find(root, 'scope:scope:S')!;
        expect(group.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBe(true);
        expect(group.layoutOptions).toMatchObject({
            'elk.direction': 'DOWN',
            'elk.partitioning.activate': 'true',
            'elk.separateConnectedComponents': 'false',
            // Still a group: laid out on its own, under its header.
            'elk.hierarchyHandling': 'SEPARATE_CHILDREN'
        });
        for (const [name, row] of [['first', 0], ['left', 1], ['right', 1], ['last', 2]] as const) {
            const node = find(root, name)!;
            expect(node.args?.[WorkflowDiagramMetadata.GROUP_ROW], name).toBe(row);
            expect(node.layoutOptions?.['elk.partitioning.partition'], name).toBe(String(row));
        }
    });

    it('leaves a group with no rows as it was', () => {
        const root = transform(document());
        const group = find(root, 'scope:scope:T')!;
        expect(group.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBeUndefined();
        expect(group.layoutOptions?.['elk.direction']).toBe('RIGHT');
        expect(group.layoutOptions?.['elk.partitioning.activate']).toBeUndefined();
        expect(find(root, 't1')!.layoutOptions?.['elk.partitioning.partition']).toBeUndefined();
    });

    it('puts a member with no row after the last row, and takes only a whole number from zero as a row', () => {
        const root = transform(document([
            member('none', 'scope:S'),
            member('negative', 'scope:S', -1),
            member('half', 'scope:S', 1.5),
            member('text', 'scope:S', '1'),
            // More rows than a layout can count: no row at all.
            member('absurd', 'scope:S', 3000000000)
        ]));
        for (const name of ['none', 'negative', 'half', 'text', 'absurd']) {
            const node = find(root, name)!;
            expect(node.args?.[WorkflowDiagramMetadata.GROUP_ROW], name).toBeUndefined();
            expect(node.layoutOptions?.['elk.partitioning.partition'], name).toBe('3');
        }
    });

    it('keeps the plain layout when two of its members have an edge between them', () => {
        // Rows are for members that relate only to the outside: an edge
        // between two of them would split a row, or run through the members
        // between its ends.
        const doc = document();
        doc.graph.edges.push({ id: 'e:left->right', from: 'port:node:left:out', to: 'port:node:right:in', scope: 'scope:root' } as any);
        (doc.graph.nodes.find(n => n.id === 'node:right') as any).ports.push({ id: 'port:node:right:in', name: 'in', direction: 'in' });
        const root = transform(doc);
        const group = find(root, 'scope:scope:S')!;
        expect(group.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBeUndefined();
        expect(group.layoutOptions?.['elk.direction']).toBe('RIGHT');
        expect(group.layoutOptions?.['elk.partitioning.activate']).toBeUndefined();
        for (const name of ['first', 'left', 'right', 'last']) {
            expect(find(root, name)!.layoutOptions?.['elk.partitioning.partition'], name).toBeUndefined();
            // What the producer said stays on the member.
            expect(typeof find(root, name)!.args?.[WorkflowDiagramMetadata.GROUP_ROW], name).toBe('number');
        }
        // An edge from a member out of the group, or to the group itself, is no such edge: T's neighbour S above had four.
    });

    it('gives a group nested in it a row as it gives a node one: its own, or after the last', () => {
        const doc = document();
        doc.graph.nodes.push(member('in1', 'scope:N1') as any, member('in2', 'scope:N2') as any);
        doc.graph.subgraphs!.push(
            { id: 'scope:N1', kind: 'group', label: 'N1', parent: 'scope:S', row: 1 },
            { id: 'scope:N2', kind: 'group', label: 'N2', parent: 'scope:S' });
        const root = transform(doc);
        expect(find(root, 'scope:scope:S')!.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBe(true);
        const nested = find(root, 'scope:scope:N1')!;
        expect(nested.args?.[WorkflowDiagramMetadata.GROUP_ROW]).toBe(1);
        expect(nested.layoutOptions?.['elk.partitioning.partition']).toBe('1');
        // Still a group of its own inside: laid out as groups are, not in rows.
        expect(nested.layoutOptions?.['elk.hierarchyHandling']).toBe('SEPARATE_CHILDREN');
        expect(nested.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBeUndefined();
        expect(find(root, 'scope:scope:N2')!.layoutOptions?.['elk.partitioning.partition']).toBe('3');
    });

    it('keeps the row of a member opened in place on the frame it becomes', () => {
        const doc = document();
        const last = doc.graph.nodes.find(n => n.id === 'node:last') as any;
        last.meta = { row: 2, inner: { nodes: [{ id: 'node:last/cell', kind: 'actor', label: 'cell', ports: [] }], edges: [] } };
        const ids = stableNodeIds(doc.graph.nodes);
        const opened = openNodes(doc, portBusStateOf(new Map([['last', new Set([ToggleNodeOpenOperation.OPEN])]])), ids);
        const frame = opened.graph.subgraphs!.find(scope => scope.openNodeKey === 'last');
        expect(frame?.row).toBe(2);
        expect(frame?.parent).toBe('scope:S');
    });

    it('is not given a layer by the pass that pins sources and sinks, and neither is a node with no port', () => {
        const doc = document([{ id: 'node:bare', kind: 'actor', label: 'bare', scope: 'scope:T', ports: [] } as any]);
        const root = convertToGModelRoot(new GraphGModelSource().transform(doc) as any) as unknown as GGraph;
        const changed = applyBoundaryFlowLayerConstraints(root, new Set(), false);
        // t1 and t2 have an output only: sources, pinned as before.
        expect([...changed.keys()].sort()).toEqual(['t1', 't2']);
    });
});

// ── The layout ──────────────────────────────────────────────────────────────

function index(element: any, map = new Map<string, any>()): Map<string, any> {
    map.set(element.id, element);
    for (const child of element.children ?? []) {
        index(child, map);
    }
    return map;
}

async function laidOut(doc: PyGraphDocument): Promise<Map<string, any>> {
    const root = convertToGModelRoot(new GraphGModelSource().transform(doc) as any) as unknown as GGraph;
    const byId = index(root);
    const modelState: any = { root, index: { get: (id: string) => byId.get(id), findByClass: (id: string) => byId.get(id) } };
    // As on opening a diagram: sources and sinks are pinned first.
    applyBoundaryFlowLayerConstraints(root, new Set(), false);
    await new WorkflowElkLayoutEngine(
        () => new (ELK as any)({ algorithms: ['layered'] }),
        new DefaultElementFilter(),
        new WorkflowLayoutConfigurator(),
        modelState
    ).layout();
    return byId;
}

describe('the layout of a group in rows', () => {
    it('puts the members of a row side by side in the producer’s order, and the rows one under another', async () => {
        const byId = await laidOut(document());
        const at = (name: string): GNode => byId.get(name) as GNode;
        const bottom = (name: string): number => at(name).position.y + at(name).size.height;
        // One row: the same height on the page, left before right as the document has them.
        expect(Math.abs(at('left').position.y - at('right').position.y)).toBeLessThanOrEqual(1);
        expect(at('left').position.x + at('left').size.width).toBeLessThanOrEqual(at('right').position.x);
        // The rows in order, none overlapping the next.
        expect(bottom('first')).toBeLessThanOrEqual(at('left').position.y);
        expect(bottom('left')).toBeLessThanOrEqual(at('last').position.y);
        expect(bottom('right')).toBeLessThanOrEqual(at('last').position.y);
        // All inside the frame.
        const group = byId.get('scope:scope:S') as GNode;
        for (const name of ['first', 'left', 'right', 'last']) {
            expect(at(name).position.x, name).toBeGreaterThanOrEqual(0);
            expect(at(name).position.x + at(name).size.width, name).toBeLessThanOrEqual(group.size.width);
            expect(bottom(name), name).toBeLessThanOrEqual(group.size.height);
        }
    });

    it('stands the members of a row on one line along their tops, whatever their heights', async () => {
        const doc = document();
        // `left` and `right` share a row; `left` is taller by two lines of text.
        const left = (doc.graph.nodes as any[]).find(node => node.id === 'node:left');
        left.meta = { ...left.meta, lines: ['x > 3', 'In → Out'] };
        const byId = await laidOut(doc);
        const at = (name: string): GNode => byId.get(name) as GNode;
        expect(at('left').size.height).toBeGreaterThan(at('right').size.height);
        expect(at('left').position.y).toBe(at('right').position.y);
        // The next row is under the taller of the two.
        expect(at('left').position.y + at('left').size.height).toBeLessThanOrEqual(at('last').position.y);
        expect(byId.get('left').layoutOptions['elk.alignment']).toBe('TOP');
    });

    it('keeps a row together when its members have nothing between them and nothing leaving', async () => {
        const doc = document();
        doc.graph.edges = [];
        const byId = await laidOut(doc);
        const at = (name: string): GNode => byId.get(name) as GNode;
        expect(Math.abs(at('left').position.y - at('right').position.y)).toBeLessThanOrEqual(1);
        expect(at('first').position.y).toBeLessThan(at('left').position.y);
        expect(at('left').position.y).toBeLessThan(at('last').position.y);
    });
});

// ── Frames in a column ──────────────────────────────────────────────────────

/**
 * An always block as a producer of designs draws it with its statement inside
 * (`if (start) ... else if (stop || count == 0) ... else if (busy) ...`): the
 * block, open with its pins, holds the `if` and two registers; the `if`, open,
 * holds a branch per condition, a row each; each branch, open with its pins,
 * holds its assignments. The registers are read back by the branches.
 */
function ifBlock(): PyGraphDocument {
    const RUN = 'node:run';
    const IF = `${RUN}/if`;
    const port = (node: string, name: string, direction: 'in' | 'out') => ({ id: `${node}:${direction}:${name}`, name, direction });
    const branch = (k: number, title: string, ins: string[], body: Array<[string, string[], string]>) => {
        const id = `${IF}/b${k}`;
        const outs = [...new Set(body.map(([, , wrote]) => wrote))];
        return {
            id, kind: 'logic', label: title, scope: 'root',
            ports: [...ins.map(n => port(id, n, 'in')), ...outs.map(n => port(id, n, 'out'))],
            meta: {
                row: k,
                inner: {
                    open: true, pins: true, column: true,
                    nodes: body.map(([label, reads, wrote], j) => ({
                        id: `${id}/a${j}`, kind: 'logic', label, scope: 'root',
                        ports: [...reads.map(n => port(`${id}/a${j}`, n, 'in')), port(`${id}/a${j}`, wrote, 'out')]
                    })),
                    edges: body.flatMap(([, reads, wrote], j) => [
                        ...reads.map(n => ({ from: `${id}:in:${n}`, to: `${id}/a${j}:in:${n}` })),
                        { from: `${id}/a${j}:out:${wrote}`, to: `${id}:out:${wrote}` }
                    ])
                }
            }
        };
    };
    const branches = [
        // As written: a statement that reads nothing (`busy <= 1`) between two that read.
        branch(0, 'if (start)', ['start', 'load'], [['busy <= 1', [], 'busy'], ['count <= load', ['load'], 'count'], ['busy <= 0', [], 'busy'], ['count <= load + 1', ['load'], 'count']]),
        branch(1, 'else if (stop || count == 0)', ['stop', 'count'], [['busy <= 0', [], 'busy']]),
        branch(2, 'else if (busy)', ['busy', 'count'], [['count <= count - 1', ['count'], 'count']])
    ];
    const theIf = {
        id: IF, kind: 'logic', label: 'if', scope: 'root',
        ports: [...['start', 'load', 'stop', 'count', 'busy'].map(n => port(IF, n, 'in')), ...['busy', 'count'].map(n => port(IF, n, 'out'))],
        meta: {
            inner: {
                open: true, column: true, nodes: branches,
                edges: branches.flatMap(b => b.ports.map(p => (p.direction === 'in'
                    ? { from: `${IF}:in:${p.name}`, to: p.id }
                    : { from: p.id, to: `${IF}:out:${p.name}` })))
            }
        }
    };
    const regs = ['busy', 'count'].map(r => ({ id: `${RUN}/${r}`, kind: 'logic', label: r, scope: 'root', ports: [port(`${RUN}/${r}`, 'd', 'in'), port(`${RUN}/${r}`, 'q', 'out')] }));
    const run = {
        id: RUN, kind: 'logic', label: 'run', scope: 'scope:root',
        ports: [...['start', 'load', 'stop'].map(n => port(RUN, n, 'in')), ...['busy', 'count'].map(n => port(RUN, n, 'out'))],
        meta: {
            inner: {
                open: true, pins: true, nodes: [theIf, ...regs],
                edges: [
                    ...['start', 'load', 'stop'].map(n => ({ from: `${RUN}:in:${n}`, to: `${IF}:in:${n}` })),
                    ...['busy', 'count'].flatMap(r => [
                        { from: `${RUN}/${r}:out:q`, to: `${IF}:in:${r}` },
                        { from: `${IF}:out:${r}`, to: `${RUN}/${r}:in:d` },
                        { from: `${RUN}/${r}:out:q`, to: `${RUN}:out:${r}` }
                    ])
                ]
            }
        }
    };
    const io = (name: string, kind: 'wf-input' | 'wf-output') =>
        ({ id: `io:${name}`, kind, label: name, scope: 'scope:root', ports: [port(`io:${name}`, name, kind === 'wf-input' ? 'out' : 'in')] });
    return {
        version: '1',
        graph: {
            id: 'root',
            nodes: [...['start', 'load', 'stop'].map(n => io(n, 'wf-input')), ...['busy', 'count'].map(n => io(n, 'wf-output')), run] as any,
            edges: [
                ...['start', 'load', 'stop'].map(n => ({ id: `e:${n}`, from: `io:${n}:out:${n}`, to: `${RUN}:in:${n}`, scope: 'scope:root' })),
                ...['busy', 'count'].map(n => ({ id: `e:${n}`, from: `${RUN}:out:${n}`, to: `io:${n}:in:${n}`, scope: 'scope:root' }))
            ],
            subgraphs: [{ id: 'scope:root', kind: 'root', parent: null, controlNodeId: null }]
        }
    };
}

/**
 * A column of members (`[label, what it reads from outside, what it writes]`) in a group `C`, read
 * from the inputs and written to the outputs; `wires` between members (`[from, name, to]`).
 */
function statements(members: Array<[string, string[], string]>, wires: Array<[string, string, string]> = []): PyGraphDocument {
    const port = (node: string, name: string, direction: 'in' | 'out') => ({ id: `${node}:${direction}:${name}`, name, direction });
    const reads = [...new Set(members.flatMap(([, r]) => r))];
    const nodes: any[] = members.map(([label, r, w], k) => ({
        id: `n:${k}`, kind: 'logic', label, scope: 'scope:C',
        ports: [...r.map(n => port(`n:${k}`, n, 'in')), ...wires.filter(([, , to]) => to === `n:${k}`).map(([, n]) => port(`n:${k}`, n, 'in')), port(`n:${k}`, w, 'out')]
    }));
    const io = (name: string, kind: 'wf-input' | 'wf-output') =>
        ({ id: `io:${name}`, kind, label: name, scope: 'scope:root', ports: [port(`io:${name}`, name, kind === 'wf-input' ? 'out' : 'in')] });
    return {
        version: '1',
        graph: {
            id: 'root',
            nodes: [...reads.map(n => io(n, 'wf-input')), ...nodes, ...members.map(([, , w]) => io(w, 'wf-output'))] as any,
            edges: [
                ...members.flatMap(([, r], k) => r.map(n => ({ id: `e:${n}:${k}`, from: `io:${n}:out:${n}`, to: `n:${k}:in:${n}`, scope: 'scope:root' }))),
                ...members.map(([, , w], k) => ({ id: `e:${w}`, from: `n:${k}:out:${w}`, to: `io:${w}:in:${w}`, scope: 'scope:root' })),
                ...wires.map(([from, n, to]) => ({ id: `w:${from}:${to}`, from: `${from}:out:${n}`, to: `${to}:in:${n}`, scope: 'scope:C' }))
            ],
            subgraphs: [{ id: 'scope:root', kind: 'root', parent: null }, { id: 'scope:C', kind: 'group', label: 'C', column: true, parent: 'scope:root' }]
        }
    } as any;
}

describe('a column', () => {
    it('is laid out to the right, its members in their rows’ order', () => {
        const root = transform(ifBlock());
        const frames = (find(root, 'scope:open:scope:open:node:run/node:run/if')?.children ?? [])
            .filter(child => child.type === 'node:group');
        const theIf = find(root, 'scope:open:scope:open:node:run/node:run/if')!;
        expect(theIf.layoutOptions?.['elk.direction']).toBe('RIGHT');
        expect(theIf.layoutOptions?.['elk.partitioning.activate']).toBeUndefined();
        expect(theIf.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBe(true);
        expect(frames.map(frame => frame.args?.[WorkflowDiagramMetadata.GROUP_ROW])).toEqual([0, 1, 2]);
        expect(frames.every(frame => frame.layoutOptions?.['elk.alignment'] === 'LEFT')).toBe(true);
        expect(theIf.args?.[WorkflowDiagramMetadata.GROUP_COLUMN]).toBe(true);
    });

    it('takes no column it is not asked for: frames a row each are rows, as before', () => {
        const doc = ifBlock();
        const run: any = doc.graph.nodes.find(n => n.id === 'node:run');
        delete run.meta.inner.nodes[0].meta.inner.column;
        const theIf = find(transform(doc), 'scope:open:scope:open:node:run/node:run/if')!;
        expect(theIf.layoutOptions?.['elk.direction']).toBe('DOWN');
        expect(theIf.args?.[WorkflowDiagramMetadata.GROUP_COLUMN]).toBeUndefined();
    });

    it('keeps the order the members are given in where they have no row: statements as written', () => {
        const doc = ifBlock();
        const run: any = doc.graph.nodes.find(n => n.id === 'node:run');
        const branches = run.meta.inner.nodes[0].meta.inner.nodes;
        for (const branch of branches) {
            delete branch.meta.row;
        }
        branches.reverse();
        const theIf = find(transform(doc), 'scope:open:scope:open:node:run/node:run/if')!;
        const labels = (theIf.children ?? []).filter(child => child.type === 'node:group')
            .map(frame => frame.args?.[WorkflowDiagramMetadata.GROUP_LABEL]);
        expect(labels).toEqual(['else if (busy)', 'else if (stop || count == 0)', 'if (start)']);
    });

    it('stands its members one under another, their left edges on one line, every pin on its side', async () => {
        const byId = await laidOut(ifBlock());
        const frames = [...byId.values()]
            .filter(e => e.type === 'node:group' && typeof e.args?.[WorkflowDiagramMetadata.GROUP_ROW] === 'number')
            .sort((a, b) => a.args[WorkflowDiagramMetadata.GROUP_ROW] - b.args[WorkflowDiagramMetadata.GROUP_ROW]);
        expect(frames).toHaveLength(3);
        for (let k = 1; k < frames.length; k++) {
            expect(frames[k - 1].position.y + frames[k - 1].size.height).toBeLessThanOrEqual(frames[k].position.y);
            expect(Math.abs(frames[k].position.x - frames[0].position.x)).toBeLessThanOrEqual(1);
        }
        for (const frame of frames) {
            const pins = (frame.children ?? []).filter((c: any) => c.args?.[WorkflowDiagramMetadata.FRAME_PIN] === true);
            expect(pins.length).toBeGreaterThan(0);
            for (const pin of pins) {
                const left = pin.position.x < frame.size.width / 2;
                const name = `${frame.args[WorkflowDiagramMetadata.GROUP_LABEL]}: ${pin.args[WorkflowDiagramMetadata.PORT_NAME]}`;
                expect(left, name).toBe(pin.args[WorkflowDiagramMetadata.PORT_DIRECTION] === 'input');
            }
        }
    });

    it('stands its members’ left edges on one line, the widest of them taking nothing in', async () => {
        // The layout places a member by how far its ports stick out on the left: the wide one, with no
        // input, stood further left than the one with.
        const byId = await laidOut(statements([['q <= d', ['d'], 'q'], ['a_rather_long_register_name <= 0', [], 'r']]));
        // (A node is named in the model by its label, where no other has it.)
        const [narrow, wide] = ['q <= d', 'a_rather_long_register_name <= 0'].map(label => byId.get(label));
        expect(wide.size.width).toBeGreaterThan(narrow.size.width);
        expect(wide.position.x).toBe(narrow.position.x);
        expect(narrow.position.y + narrow.size.height).toBeLessThanOrEqual(wide.position.y);
        // The wires follow: into a member from the left, out of it to the right.
        const edges = [...byId.values()].filter(e => typeof e.sourceId === 'string' && Array.isArray(e.routingPoints));
        for (const edge of edges) {
            const pts = edge.routingPoints;
            expect(pts.length).toBeGreaterThanOrEqual(2);
            expect(pts[1].x, edge.id).toBeGreaterThanOrEqual(pts[0].x);
            expect(pts[pts.length - 1].x, edge.id).toBeGreaterThanOrEqual(pts[pts.length - 2].x);
        }
    });

    it('whose members have a wire between them, is laid out as any group: what flows puts them', async () => {
        // `t = a` then `y = t`: the layout will not hold the reader in the first layer with a wire into it.
        const doc = statements([['t = a', ['a'], 't'], ['y = t', [], 'y'], ['z = 0', [], 'z']], [['n:0', 't', 'n:1']]);
        const root: any = new GraphGModelSource().transform(doc);
        const group = root.graph.children.find((c: any) => c.id === 'scope:scope:C');
        expect(group.args?.[WorkflowDiagramMetadata.GROUP_COLUMN]).toBe(true);
        expect(group.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBeUndefined();
        // Not a column's member, a source among them is pinned first as anywhere.
        const changed = applyBoundaryFlowLayerConstraints(convertToGModelRoot(root) as any, new Set(), false);
        expect([...changed.keys()]).toContain('z = 0');
        const byId = await laidOut(doc);
        expect(byId.get('y = t').position.x).toBeGreaterThan(byId.get('t = a').position.x);
    });

    it('keeps its members in the order given, in one layer, those that read nothing too', async () => {
        const byId = await laidOut(ifBlock());
        const first = [...byId.values()].find(e => e.type === 'node:group' && e.args?.[WorkflowDiagramMetadata.GROUP_LABEL] === 'if (start)')!;
        const members = (first.children ?? []).filter((c: any) => c.size && typeof c.sourceId !== 'string' && c.type !== 'port:group-boundary');
        expect(members.map((m: any) => m.id.split('/').pop())).toEqual(['a0', 'a1', 'a2', 'a3']);
        for (let k = 1; k < members.length; k++) {
            expect(members[k - 1].position.y + members[k - 1].size.height, `a${k}`).toBeLessThanOrEqual(members[k].position.y);
            expect(Math.abs(members[k].position.x - members[0].position.x), `a${k}`).toBeLessThanOrEqual(1);
        }
    });
});

// ── A column whose rows are fed ─────────────────────────────────────────────

/**
 * The block of {@link ifBlock} with its second condition computed beside the
 * branch, as a producer draws `else if (stop || count == 0)` in operators:
 * `||`, `==` and the value `0` in the `if`'s frame, no row of their own, into
 * the branch's one pin `cond`.
 */
function ifBlockWithOperators(): PyGraphDocument {
    const doc = ifBlock();
    const run: any = doc.graph.nodes.find(n => n.id === 'node:run');
    const theIf = run.meta.inner.nodes[0];
    const second = theIf.meta.inner.nodes[1];
    const op = (name: string, glyph: string, ins: string[]) => ({
        id: `${theIf.id}/c/${name}`, kind: 'logic', label: glyph, scope: 'root',
        ports: [...ins.map(pin => ({ id: `${theIf.id}/c/${name}:${pin}`, name: pin, direction: 'in', pins: [pin] })),
            { id: `${theIf.id}/c/${name}:y`, name: 'y', direction: 'out', pins: ['y'] }],
        meta: { symbol: 'operator', operator: glyph }
    });
    const [or, eq, zero] = [op('or', '||', ['a', 'b']), op('eq', '==', ['a', 'b']), op('zero', '0', [])];
    second.ports = [{ id: `${second.id}:cond`, name: 'cond', direction: 'in', role: 'condition' }, ...second.ports.filter((p: any) => p.direction === 'out')];
    theIf.meta.inner.nodes = [or, eq, zero, ...theIf.meta.inner.nodes];
    theIf.meta.inner.edges = [
        ...theIf.meta.inner.edges.filter((e: any) => !e.to.startsWith(`${second.id}:in:`)),
        { from: `${theIf.id}:in:stop`, to: `${or.id}:a` },
        { from: `${theIf.id}:in:count`, to: `${eq.id}:a` },
        { from: `${zero.id}:y`, to: `${eq.id}:b` },
        { from: `${eq.id}:y`, to: `${or.id}:b` },
        { from: `${or.id}:y`, to: `${second.id}:cond` }
    ];
    return doc;
}

describe('a column whose rows are fed by members of no row', () => {
    const IF = 'scope:open:scope:open:node:run/node:run/if';

    it('lays the feeders out in a partition before the rows’, the rows in theirs in order', () => {
        const theIf = find(transform(ifBlockWithOperators()), IF)!;
        expect(theIf.layoutOptions?.['elk.partitioning.activate']).toBe('true');
        expect(theIf.args?.[WorkflowDiagramMetadata.GROUP_COLUMN]).toBe(true);
        expect(theIf.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBe(true);
        const members = (theIf.children ?? []).filter(child => child.type?.startsWith('node'));
        // The feeders first, as given; then the rows by row.
        expect(members.map(m => m.args?.[WorkflowDiagramMetadata.GROUP_ROW] ?? m.args?.[WorkflowDiagramMetadata.SYMBOL_OPERATOR]))
            .toEqual(['||', '==', '0', 0, 1, 2]);
        expect(members.map(m => m.layoutOptions?.['elk.partitioning.partition'])).toEqual(['0', '0', '0', '1', '1', '1']);
        // None held in a layer of its own, nor left for the layout to hold: it refuses a wire into one.
        expect(members.map(m => m.layoutOptions?.['elk.layered.layering.layerConstraint'])).toEqual(Array(6).fill('NONE'));
    });

    it('stands as one column where none of its members with no row feeds one with a row', () => {
        const doc = ifBlockWithOperators();
        const theIf: any = (doc.graph.nodes.find(n => n.id === 'node:run') as any).meta.inner.nodes[0];
        // The operators read what comes into the column, and feed nothing in it.
        theIf.meta.inner.edges = theIf.meta.inner.edges.filter((e: any) => !String(e.from).startsWith(`${theIf.id}/c/`));
        const laid = find(transform(doc), IF)!;
        expect(laid.layoutOptions?.['elk.partitioning.activate']).toBeUndefined();
        const members = (laid.children ?? []).filter(child => child.type?.startsWith('node'));
        expect(members.map(m => m.args?.[WorkflowDiagramMetadata.GROUP_ROW] ?? m.args?.[WorkflowDiagramMetadata.SYMBOL_OPERATOR]))
            .toEqual([0, 1, 2, '||', '==', '0']);
    });

    it('lays out a row that only takes what comes into the column, and a feeder that only gives what leaves it', async () => {
        // An `else if (load) $display(load);`, and a value wired straight out: alone, each is what the
        // layout holds to the first layer or the last, against the partitions, and refused the whole diagram.
        const doc = ifBlockWithOperators();
        const theIf: any = (doc.graph.nodes.find(n => n.id === 'node:run') as any).meta.inner.nodes[0];
        const b3 = `${theIf.id}/b3`;
        const quiet = {
            id: b3, kind: 'logic', label: 'else if (load)', scope: 'root',
            ports: [{ id: `${b3}:in:load`, name: 'load', direction: 'in', role: 'condition' }],
            meta: {
                row: 3,
                inner: {
                    open: true, pins: true, column: true,
                    nodes: [{ id: `${b3}/a0`, kind: 'logic', label: '$display(load)', scope: 'root', ports: [{ id: `${b3}/a0:in:load`, name: 'load', direction: 'in' }] }],
                    edges: [{ from: `${b3}:in:load`, to: `${b3}/a0:in:load` }]
                }
            }
        };
        const k = `${theIf.id}/c/k`;
        const value = { id: k, kind: 'logic', label: "8'hFF", scope: 'root', ports: [{ id: `${k}:y`, name: 'y', direction: 'out', pins: ['y'] }],
            meta: { symbol: 'operator', operator: "8'hFF" } };
        theIf.meta.inner.nodes.push(quiet, value);
        theIf.meta.inner.edges.push({ from: `${theIf.id}:in:load`, to: `${b3}:in:load` }, { from: `${k}:y`, to: `${theIf.id}:out:busy` });
        const byId = await laidOut(doc);
        const rows = [...byId.values()]
            .filter(e => e.type === 'node:group' && typeof e.args?.[WorkflowDiagramMetadata.GROUP_ROW] === 'number')
            .sort((a, b) => a.args[WorkflowDiagramMetadata.GROUP_ROW] - b.args[WorkflowDiagramMetadata.GROUP_ROW]);
        expect(rows).toHaveLength(4);
        for (let k = 1; k < rows.length; k++) {
            expect(rows[k - 1].position.y + rows[k - 1].size.height).toBeLessThanOrEqual(rows[k].position.y);
            expect(Math.abs(rows[k].position.x - rows[0].position.x)).toBeLessThanOrEqual(1);
        }
    });

    it('keeps the plain layout where a row feeds another member', () => {
        const doc = ifBlockWithOperators();
        const theIf: any = (doc.graph.nodes.find(n => n.id === 'node:run') as any).meta.inner.nodes[0];
        theIf.meta.inner.edges.push({ from: `${theIf.id}/b0:out:busy`, to: `${theIf.id}/c/or:a` });
        const laid = find(transform(doc), IF)!;
        expect(laid.layoutOptions?.['elk.partitioning.activate']).toBeUndefined();
        expect(laid.args?.[WorkflowDiagramMetadata.GROUP_ROWS]).toBeUndefined();
    });

    it('stands the rows one under another, left edges on one line, the feeders left of them', async () => {
        const byId = await laidOut(ifBlockWithOperators());
        const rows = [...byId.values()]
            .filter(e => e.type === 'node:group' && typeof e.args?.[WorkflowDiagramMetadata.GROUP_ROW] === 'number')
            .sort((a, b) => a.args[WorkflowDiagramMetadata.GROUP_ROW] - b.args[WorkflowDiagramMetadata.GROUP_ROW]);
        expect(rows.map(r => r.args[WorkflowDiagramMetadata.GROUP_LABEL])).toEqual(['if (start)', 'else if (stop || count == 0)', 'else if (busy)']);
        for (let k = 1; k < rows.length; k++) {
            expect(rows[k - 1].position.y + rows[k - 1].size.height).toBeLessThanOrEqual(rows[k].position.y);
            expect(Math.abs(rows[k].position.x - rows[0].position.x)).toBeLessThanOrEqual(1);
        }
        const feeders = [...byId.values()].filter(e => typeof e.args?.[WorkflowDiagramMetadata.SYMBOL_OPERATOR] === 'string');
        expect(feeders).toHaveLength(3);
        for (const feeder of feeders) {
            expect(feeder.position.x + feeder.size.width, feeder.id).toBeLessThanOrEqual(rows[0].position.x);
        }
    });
});

/**
 * A column is stacked anew, as it grows and as it is opened, where its group is
 * a block of its producer's source. One that says nothing of that is drawn as
 * it was laid out and left, whatever stands beside whatever in it.
 */
describe('a column that is no block of a source', () => {
    /** Where each node is: what a record keeps of it. */
    const places = (root: any): Record<string, unknown> => Object.fromEntries(nodes(root).map(node => [node.id, { x: boxOf(node).x, y: boxOf(node).y }]));
    const three: Parameters<typeof statements>[0] = [['s0', ['a'], 'x'], ['s1', ['b'], 'y'], ['s2', ['c'], 'z']];

    it.each([
        ['whose rows are fed by members of no row', ifBlockWithOperators()],
        ['whose first member feeds the next', statements(three, [['n:0', 'x', 'n:1']])]
    ])('opens as it was laid out, and its record is left as it is: %s', async (_name, doc) => {
        let laid = {};
        const view = await windowOn(doc, root => { laid = places(root); });
        const saved = JSON.stringify([...view.record.positions]);
        expect(places(view.root())).toEqual(laid);
        await view.shown();
        expect(places(view.root())).toEqual(laid);
        expect(JSON.stringify([...view.record.positions])).toBe(saved);
    });

    it('keeps two members a person put side by side, in the record of an earlier version, and as another is dragged', async () => {
        const view = await windowOn(statements(three), root => {
            const [s0, s1] = ['s0', 's1'].map(id => nodes(root).find(node => node.id === id)!);
            s1.position = { x: s0.position.x + 220, y: s0.position.y };
        });
        const [s0, s1, s2] = ['s0', 's1', 's2'].map(view.box);
        expect([s1.x - s0.x, s1.y - s0.y]).toEqual([220, 0]);
        await view.drag('s2', 0, 30);
        await view.shown();
        expect(['s0', 's1', 's2'].map(view.box)).toEqual([s0, s1, { ...s2, y: s2.y + 30 }]);
        expect(view.record.positions.get('s1')).toEqual({ x: s1.x, y: s1.y });
    });
});

describe('a wire across a frame', () => {
    it('runs inside the frame in a pinned group too', async () => {
        const port = (node: string, name: string, direction: 'in' | 'out') => ({ id: `${node}:${direction}:${name}`, name, direction });
        const frame = (id: string, scope: string) => ({
            id, kind: 'logic', label: id, scope,
            ports: [port(id, 'a', 'in'), port(id, 'b', 'in'), port(id, 'y', 'out'), port(id, 'z', 'out')],
            meta: {
                inner: {
                    open: true, pins: true,
                    nodes: [{ id: `${id}/m`, kind: 'logic', label: 'm', scope: 'root', ports: [{ id: `${id}/m:a`, name: 'a', direction: 'in' }, { id: `${id}/m:y`, name: 'y', direction: 'out' }] }],
                    edges: [{ from: `${id}:in:a`, to: `${id}/m:a` }, { from: `${id}/m:y`, to: `${id}:out:y` }, { from: `${id}:in:b`, to: `${id}:out:z` }]
                }
            }
        });
        const doc: PyGraphDocument = {
            version: '1',
            graph: {
                id: 'root',
                nodes: [{ id: 'src', kind: 'actor', label: 'src', scope: 'scope:root', ports: [{ id: 'src:o', name: 'o', direction: 'out' }] },
                    frame('node:F', 'scope:root'), frame('node:G', 'scope:P')] as any,
                edges: [{ id: 'e1', from: 'src:o', to: 'node:F:in:a', scope: 'scope:root' }, { id: 'e2', from: 'src:o', to: 'node:F:in:b', scope: 'scope:root' }],
                subgraphs: [{ id: 'scope:root', kind: 'root', parent: null } as any, { id: 'scope:P', kind: 'group', label: 'P', pin: 'top', parent: 'scope:root' } as any]
            }
        };
        const byId = await laidOut(doc);
        const absolute = (e: any) => {
            const at = { x: 0, y: 0 };
            for (let p: any = e; p && p.position; p = p.parent) {
                at.x += p.position.x;
                at.y += p.position.y;
            }
            return at;
        };
        const g = [...byId.values()].find(e => e.type === 'node:group' && String(e.id).endsWith('node:G'))!;
        expect(g).toBeDefined();
        const across = [...byId.values()].find(e => e.type?.startsWith('edge') && e.sourceId === 'node:G:in:b' || (e.type?.startsWith('edge') && String(e.sourceId).endsWith('node:G:in:b')))!;
        expect(across).toBeDefined();
        const at = absolute(g);
        const holder = across.parent ? absolute(across.parent) : { x: 0, y: 0 };
        const rim = WorkflowDiagramConstants.PORT_WIDTH_PX;
        for (const point of across.routingPoints as Array<{ x: number; y: number }>) {
            expect(point.x + holder.x).toBeGreaterThanOrEqual(at.x - rim);
            expect(point.x + holder.x).toBeLessThanOrEqual(at.x + g.size.width + rim);
            expect(point.y + holder.y).toBeGreaterThanOrEqual(at.y);
            expect(point.y + holder.y).toBeLessThanOrEqual(at.y + g.size.height);
        }
    });
});

describe('a wire across a frame in a column', () => {
    it('runs inside the frame, from its pin to its pin', async () => {
        // `count <= load` drawn as it is: no node, the branch's `load` wired straight to its `count`.
        const doc = ifBlock();
        const theIf: any = (doc.graph.nodes.find(n => n.id === 'node:run') as any).meta.inner.nodes[0];
        const first = theIf.meta.inner.nodes[0];
        const kept = first.meta.inner.nodes.filter((n: any) => !n.label.startsWith('count <='));
        const ids = new Set(kept.flatMap((n: any) => n.ports.map((p: any) => p.id)));
        first.meta.inner.nodes = kept;
        first.meta.inner.edges = [
            ...first.meta.inner.edges.filter((e: any) => ids.has(e.from) || ids.has(e.to)),
            { from: `${first.id}:in:load`, to: `${first.id}:out:count` }
        ];
        const byId = await laidOut(doc);
        const frame = [...byId.values()].find(e => e.type === 'node:group' && e.args?.[WorkflowDiagramMetadata.GROUP_LABEL] === 'if (start)')!;
        const across = [...byId.values()].find(e => typeof e.id === 'string' && e.id.includes('/through:'))!;
        expect(across).toBeDefined();
        // Where the frame is on the page, as the edge's points are: every parent's position added.
        const at = { x: 0, y: 0 };
        for (let e: any = frame; e && e.position; e = e.parent) {
            at.x += e.position.x;
            at.y += e.position.y;
        }
        const holder = { x: 0, y: 0 };
        for (let e: any = across.parent; e && e.position; e = e.parent) {
            holder.x += e.position.x;
            holder.y += e.position.y;
        }
        const points = (across.routingPoints as Array<{ x: number; y: number }>).map(p => ({ x: p.x + holder.x, y: p.y + holder.y }));
        expect(points.length).toBeGreaterThanOrEqual(2);
        // (A pin sits centred on the frame's border: the wire ends on its outer rim, a pin's width out.)
        const rim = WorkflowDiagramConstants.PORT_WIDTH_PX;
        for (const point of points) {
            expect(point.x, JSON.stringify(points)).toBeGreaterThanOrEqual(at.x - rim);
            expect(point.x, JSON.stringify(points)).toBeLessThanOrEqual(at.x + frame.size.width + rim);
            expect(point.y, JSON.stringify(points)).toBeGreaterThanOrEqual(at.y);
            expect(point.y, JSON.stringify(points)).toBeLessThanOrEqual(at.y + frame.size.height);
        }
    });
});
