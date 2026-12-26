/**
 * A layout record an earlier version saved for the frames of an `if` or a
 * loop is laid out again whole when it is opened, as a record that misses a
 * node is: put back, it drew a source inside an arm, a loop over a node, an
 * edge back through two loops, until Layout Diagram was run. The records
 * (`fixtures/structure-frames/earlier-records/`) are the ones such diagrams
 * had, with the graphs they were saved for. A record this version saves, and
 * any record of a diagram with no `if` or loop, opens as it was saved.
 */
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { isArm, savedForOtherFrames } from '../src/server/structure-frame-geometry';
import { absolute, build, CASES, expectWellDrawn, layOut, load, nodes, openThroughStorage, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

function earlier(name: string): { doc: PyGraphDocument; positions: Map<string, Point>; routes: Map<string, Point[]> } {
    const file = JSON.parse(readFileSync(path.resolve(__dirname, 'fixtures/structure-frames/earlier-records', `${name}.json`), 'utf8'));
    return { doc: file.graph, positions: new Map(Object.entries(file.record.nodes)), routes: new Map(Object.entries(file.record.edges)) };
}

const usable = (opened: { storage: any }): boolean => opened.storage.modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasPersistedLayout;

describe('a record saved for the frames as an earlier version drew them', () => {
    for (const name of ['two-closed-loops', 'if-with-arms', 'closed-loop-feeding-a-node']) {
        it(`lays ${name} out again whole, nothing over anything, and writes nothing to decide it`, async () => {
            const { doc, positions, routes } = earlier(name);
            const opened = await openThroughStorage(doc, positions, routes);
            expect(usable(opened)).toBe(false);
            expect(opened.written).toEqual([]);
            // The layout an opening without a usable record runs.
            await layOut(opened.root);
            expectWellDrawn(doc, opened.root);
            // And what that layout saves opens as it was saved.
            const again = await openThroughStorage(doc, collectNodePositions(opened.root), collectEdgeRoutes(opened.root));
            expect(usable(again)).toBe(true);
        });
    }

    it('opens a record this version laid out as saved (a drop\'s record opens as saved in structure-frames.test.ts)', async () => {
        for (const name of CASES) {
            const doc = load(name);
            const laid = build(doc);
            await layOut(laid);
            const opened = await openThroughStorage(doc, collectNodePositions(laid), collectEdgeRoutes(laid));
            expect(usable(opened), name).toBe(true);
        }
    });

    /**
     * Edits that add no node, each opened with the record saved before it,
     * as the reload after an edit opens it: the arrangement is kept.
     */
    describe('a record of this version, opened after an edit that adds no node', () => {
        const edited = (doc: PyGraphDocument, change: (graph: any) => void): PyGraphDocument => {
            const copy = JSON.parse(JSON.stringify(doc));
            change(copy.graph);
            return copy;
        };
        const ITEM = 'port:control:1:item';
        const inside = load('loop-member-inside');
        // `item` not taken: it faces right, and the frame's left padding is narrower.
        const unwired = edited(inside, g => { g.edges = g.edges.filter((e: any) => e.from !== ITEM); });
        // `item` taken outside too: it faces right.
        const mixed = edited(inside, g => {
            g.edges.push({ id: 'edge:item->keep', from: ITEM, to: 'port:node:scope:root:keep:In', scope: 'scope:root' });
        });
        // The body's last node deleted: the loop is drawn closed.
        const emptied = edited(inside, g => {
            g.nodes = g.nodes.filter((n: any) => n.id !== 'node:scope:2:double');
            g.edges = g.edges.filter((e: any) => !String(e.from).includes(':double:') && !String(e.to).includes(':double:'));
            g.subgraphs.find((sc: any) => sc.id === 'scope:2').nodes = [];
        });
        const branch = load('branch');
        const dropArm = (doc: PyGraphDocument, id: string, scope: string): PyGraphDocument => edited(doc, g => {
            g.nodes = g.nodes.filter((n: any) => n.id !== id);
            g.edges = g.edges.filter((e: any) => !String(e.to).includes(id) && !String(e.from).includes(id));
            g.subgraphs.find((sc: any) => sc.id === scope).nodes = [];
        });
        // An `if` with a node in one arm, then with none: drawn closed.
        const half = dropArm(branch, 'node:scope:3:no', 'scope:3');
        const closedIf = dropArm(half, 'node:scope:2:yes', 'scope:2');
        const edits: Array<[string, PyGraphDocument, PyGraphDocument]> = [
            ['`item` wired to the body, then not', inside, unwired],
            ['`item` not wired, then wired to the body', unwired, inside],
            ['`item` given a consumer outside the loop', inside, mixed],
            ['`item`\'s consumer outside the loop removed', mixed, inside],
            ['the last node of a loop\'s body deleted', inside, emptied],
            ['the last node of an if\'s arm deleted', half, closedIf]
        ];
        for (const [label, before, after] of edits) {
            it(`keeps the arrangement: ${label}`, async () => {
                const laid = build(before);
                await layOut(laid);
                const record = collectNodePositions(laid);
                const opened = await openThroughStorage(after, record, collectEdgeRoutes(laid));
                expect(usable(opened)).toBe(true);
                // Every node the edit kept where the record has it; in an arm,
                // where the record has it from its arm (an arm moves with its
                // frame's left padding, which an output facing in widens).
                for (const node of nodes(opened.root)) {
                    const key = nodeLayoutKeyOf(node);
                    if (!key || !record.has(key) || isArm(node)) {
                        continue;
                    }
                    const arm = isArm(node.parent) ? node.parent as any : undefined;
                    const armKey = arm ? nodeLayoutKeyOf(arm) : undefined;
                    const saved = record.get(key)!;
                    const wanted = arm && armKey && record.has(armKey)
                        ? { x: saved.x - record.get(armKey)!.x + absolute(arm).x, y: saved.y - record.get(armKey)!.y + absolute(arm).y }
                        : saved;
                    expect(absolute(node), key).toEqual(wanted);
                }
                expect(opened.written).toEqual([]);
            });
        }
    });

    it('opens the record of a diagram with no if or loop as saved, wherever it puts the nodes', async () => {
        const port = (id: string, name: string, direction: 'in' | 'out') => ({ id, name, direction, type: 'int' });
        const node = (id: string) => ({ id, kind: 'internal', label: id, type: id, scope: 'scope:root', ports: [port(`port:${id}:In`, 'In', 'in'), port(`port:${id}:Out`, 'Out', 'out')] });
        const doc: PyGraphDocument = {
            version: '1',
            graph: {
                id: 'plain', nodes: [node('src'), node('dst')],
                edges: [{ id: 'e', from: 'port:src:Out', to: 'port:dst:In', scope: 'scope:root' }],
                // Even with a scope named as an arm's would be.
                subgraphs: [{ id: 'scope:root', kind: 'root', parent: null, nodes: ['src', 'dst'] } as any]
            }
        };
        const positions = new Map<string, Point>([['src', { x: 70, y: 12 }], ['dst', { x: 80, y: 40 }], ['scope:scope:2', { x: 90, y: 300 }]]);
        expect(savedForOtherFrames(build(doc), doc, positions)).toBe(false);
        const opened = await openThroughStorage(doc, positions, new Map());
        expect(usable(opened)).toBe(true);
    });
});
