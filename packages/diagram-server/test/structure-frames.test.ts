/**
 * The frames an `if` and a loop are drawn as: their members inside them,
 * nothing over anything else, and the same drawing however it is reached.
 *
 * The graphs (`fixtures/structure-frames/`) are the smallest that told the
 * faults apart: a loop whose body node is made outside it (its body is empty),
 * one whose node is made inside it and listed after the loop, an `if` with a
 * node in each arm, a loop in a loop (an inner member listed before its loop,
 * an outer one after), a loop whose body holds an `if`, and a loop with
 * nothing at all in it. Each is laid out with the real ELK, as a first opening
 * and Layout Diagram lay it out (`runBoundaryFlowLayout`), saved as every
 * handler saves it, and opened again as the loader opens it; a rebuild (a view
 * option changed, a run's live refresh) puts places back the same way, from
 * the places the diagram has now (`collectNodePositions`).
 */
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { GModelIndex, GNode, GPort } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { armPadding, frameLayoutOf, INWARD_PORT_ARG, StructureFrameRule } from '../src/model/structure-frames';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { isArm, isControlFrame, obstaclesOf, settleStructureFrames } from '../src/server/structure-frame-geometry';
import { absolute, boxOf, build, CASES, drawing, expectWellDrawn, index, layOut, load, nodes, openThroughStorage, type Box, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

describe('the frames of an if and a loop', () => {
    it('puts a member in its arm whatever the order the producer lists it in', () => {
        for (const name of ['loop-member-inside', 'branch', 'loop-in-loop', 'branch-in-loop'] as const) {
            const doc = load(name);
            const reversed: PyGraphDocument = { ...doc, graph: { ...doc.graph, nodes: [...doc.graph.nodes].reverse() } };
            for (const variant of [doc, reversed]) {
                const ids = index(build(variant));
                for (const scope of variant.graph.subgraphs ?? []) {
                    if (!scope.controlNodeId) {
                        continue;
                    }
                    const arm = ids.get(`scope:${scope.id}`);
                    const held = (arm.children ?? []).filter((c: any) => c instanceof GNode).length;
                    expect(held, `${name} ${scope.id}`).toBe(scope.nodes.length);
                }
            }
        }
    });

    it('tells ELK the size each frame is drawn at, and an empty one keeps it', async () => {
        for (const name of CASES) {
            const root = build(load(name));
            const built = new Map(nodes(root).filter(n => isArm(n) || isControlFrame(n)).map(frame => [frame.id, { ...frame.size }]));
            // What ELK is given, as the engine gives it.
            const given: any[] = [];
            const ids = index(root);
            const modelState: any = { root, index: { get: (id: string) => ids.get(id), find: (id: string) => ids.get(id), findByClass: (id: string) => ids.get(id) } };
            const elkjs = new (ELK as any)({ algorithms: ['layered'] });
            const capturing = { ...elkjs, layout: (graph: any, args?: unknown) => { given.push(JSON.parse(JSON.stringify(graph))); return elkjs.layout(graph, args); }, terminateWorker: () => undefined };
            await new WorkflowElkLayoutEngine(() => capturing as any, new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState).layout();
            const elkNodes = new Map<string, any>();
            const walk = (node: any): void => { elkNodes.set(node.id, node); (node.children ?? []).forEach(walk); };
            walk(given[given.length - 1]);
            expect(built.size, name).toBeGreaterThan(0);
            for (const [id, size] of built) {
                expect(elkNodes.get(id)?.layoutOptions?.['elk.nodeSize.minimum'], `${name} ${id}`).toBe(`(${size.width},${size.height})`);
            }
        }
        const root = build(load('empty-loop'));
        const before = drawing(root);
        await layOut(root);
        for (const frame of nodes(root).filter(n => isArm(n) || isControlFrame(n))) {
            expect(frame.size, frame.id).toEqual((before[frame.id] as Box) && { width: (before[frame.id] as Box).width, height: (before[frame.id] as Box).height });
        }
    });

    it('gives an arm the padding of its header band, and a control frame its arms under its ports', () => {
        const root = build(load('branch'));
        const frame = nodes(root).find(isControlFrame)!;
        const { padding } = frameLayoutOf(frame as any)!;
        const lowest = Math.max(...(frame.children ?? []).filter((c): c is GPort => c instanceof GPort).map(p => p.position.y + p.size.height));
        expect(padding.top).toBeGreaterThanOrEqual(lowest);
        expect(frameLayoutOf(nodes(root).find(isArm)! as any)!.padding).toEqual(armPadding());
    });

    for (const name of CASES) {
        it(`draws ${name} with its members inside and nothing over anything, the same however it is opened`, async () => {
            const doc = load(name);
            const laid = build(doc);
            await layOut(laid);
            expectWellDrawn(doc, laid);
            const first = drawing(laid);

            // Opened again from the layout the first opening saved.
            const saved = collectNodePositions(laid);
            const routes = collectEdgeRoutes(laid);
            const opened = await openThroughStorage(doc, saved, routes);
            const reopened = opened.root;
            expect(drawing(reopened)).toEqual(first);
            expect(opened.written.filter(name => /^(save|write|persist)/i.test(name)), 'an opening writes nothing').toEqual([]);

            // Rebuilt from the diagram as it stands (a view option, a run's refresh).
            await opened.storage.rebuildFromLastDocument({ positions: collectNodePositions(opened.root), routes: collectEdgeRoutes(opened.root) });
            expect(drawing(opened.root)).toEqual(first);

            // Layout Diagram on the drawing as it stands.
            await layOut(reopened);
            expectWellDrawn(doc, reopened);
            expect(drawing(reopened)).toEqual(first);
        });
    }

    describe('a node dragged inside its arm', () => {
        /** Each member of an arm, by the key its place is saved under, with what it holds. */
        const members = (root: any): GNode[] => nodes(root).filter(node => isArm(node.parent));
        /** A node's header text: its name, and a frame's second line after it. */
        const headerOf = (node: GNode): string => {
            const header = (node.children ?? []).find((c: any) => c.type === WorkflowDiagramTypes.COMPARTMENT_HEADER) as any;
            return (header?.children ?? []).map((c: any) => c.text).filter((t: unknown) => typeof t === 'string' && t !== '').join(' ');
        };
        const keyed = (root: any): Map<string, { x: number; y: number }> =>
            new Map(nodes(root).filter(node => nodeLayoutKeyOf(node)).map(node => [nodeLayoutKeyOf(node)!, absolute(node)]));
        /** The record after a drag, as the editor saves one: the node and every node in it, moved. */
        const dragged = (saved: Map<string, Point>, node: GNode, dx: number, dy: number): Map<string, Point> => {
            const out = new Map(saved);
            for (const moved of [node, ...nodes(node).filter(n => n !== node)]) {
                const key = nodeLayoutKeyOf(moved)!;
                out.set(key, { x: saved.get(key)!.x + dx, y: saved.get(key)!.y + dy });
            }
            return out;
        };
        const drags: Array<[string, number, number, number]> = [
            ['loop-member-inside', 0, 60, 0],
            ['loop-member-inside', 0, 30, 20],
            ['branch', 1, 40, 10],
            ['loop-in-loop', 0, 60, 0],
            ['branch-in-loop', 0, 30, 20],
            ['loop-two-members', 1, 0, 10],
            ['loop-two-members', 0, 60, 0]
        ];
        for (const [name, which, dx, dy] of drags) {
            it(`keeps member ${which} of ${name} moved (${dx}, ${dy}), and every other node where it was`, async () => {
                const doc = load(name);
                const laid = build(doc);
                await layOut(laid);
                const node = members(laid)[which];
                const record = dragged(collectNodePositions(laid), node, dx, dy);
                const opened = await openThroughStorage(doc, record, collectEdgeRoutes(laid));
                const wanted = new Map([...keyed(laid)].map(([key, at]) => [key, record.get(key) ?? at]));
                expect(keyed(opened.root), 'opened again').toEqual(wanted);
                await opened.storage.rebuildFromLastDocument({ positions: collectNodePositions(opened.root), routes: collectEdgeRoutes(opened.root) });
                expect(keyed(opened.root), 'rebuilt').toEqual(wanted);
            });
        }

        /**
         * A drag of a node of `name` out of its arm on the left or the top:
         * the node goes to the arm's edge alone, every other node, frame and
         * arm stays where it was, through an opening and a rebuild; and a
         * second drag saved on that drawing is kept as it was made.
         */
        const outOfTheArm: Array<[string, string, number, number]> = [
            ['loop-two-members', 'double', -400, 0],
            ['loop-two-members', 'double', 0, -300],
            ['loop-two-members', 'twice', -400, 0],
            ['loop-in-loop', 'first', -400, 0],
            ['loop-in-loop', 'loop rows', 0, -300],
            ['loop-member-inside', 'double', -6, -6]
        ];
        for (const [name, label, dx, dy] of outOfTheArm) {
            it(`moves ${label} of ${name} dragged (${dx}, ${dy}) to its arm's edge, and no other node`, async () => {
                const doc = load(name);
                const laid = build(doc);
                await layOut(laid);
                const node = members(laid).find(n => headerOf(n) === label)!;
                expect(node, label).toBeDefined();
                const arm = node.parent;
                const { padding } = frameLayoutOf(arm as any)!;
                const armAt = absolute(arm);
                const record = dragged(collectNodePositions(laid), node, dx, dy);
                const key = nodeLayoutKeyOf(node)!;
                const put = record.get(key)!;
                // Out of the band and the padding, and no further.
                const edge = { x: Math.max(put.x, armAt.x + padding.left), y: Math.max(put.y, armAt.y + padding.top) };
                const wanted = new Map([...keyed(laid)].map(([k, at]) => [k, at]));
                for (const moved of [node, ...nodes(node).filter(n => n !== node)]) {
                    const k = nodeLayoutKeyOf(moved)!;
                    const was = wanted.get(k)!;
                    wanted.set(k, { x: was.x + (edge.x - absolute(node).x), y: was.y + (edge.y - absolute(node).y) });
                }
                const opened = await openThroughStorage(doc, record, collectEdgeRoutes(laid));
                expect(keyed(opened.root), 'opened again').toEqual(wanted);
                await opened.storage.rebuildFromLastDocument({ positions: collectNodePositions(opened.root), routes: collectEdgeRoutes(opened.root) });
                expect(keyed(opened.root), 'rebuilt').toEqual(wanted);

                // The next drag, saved on that drawing, is kept as made.
                const shown = nodes(opened.root).find(n => n.id === node.id)!;
                const second = dragged(collectNodePositions(opened.root), shown, 30, 20);
                const again = await openThroughStorage(doc, second, collectEdgeRoutes(opened.root));
                const secondWanted = new Map([...keyed(opened.root)].map(([k, at]) => [k, second.get(k) ?? at]));
                expect(keyed(again.root), 'second drag').toEqual(secondWanted);
            });
        }
    });

    it('opens a node two scopes list, in the first arm alone', () => {
        const doc = load('member-in-two-loops');
        const root = build(doc);
        const at = new GModelIndex();
        expect(() => at.indexRoot(root)).not.toThrow();
        const held = nodes(root).filter(node => (node.args as Record<string, unknown> | undefined)?.['wf:graphNodeId'] === 'n:y');
        expect(held).toHaveLength(1);
        expect(held[0].parent.id).toBe('scope:s:2');
    });

    it('puts an output that only the frame\'s own members take on its left, facing in', () => {
        const port = (name: string): any => [...index(build(load(name))).values()]
            .find(e => e instanceof GPort && (e.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.PORT_NAME] === 'item' && isControlFrame(e.parent));
        // Taken by the node beside the loop: on the right, as an output is.
        expect(port('loop-member-outside').args[INWARD_PORT_ARG]).toBeUndefined();
        expect(port('loop-member-outside').layoutOptions['elk.port.side']).toBe('EAST');
        // Taken by its body alone: on the left border, its edge leaving to the right, its name outside.
        for (const name of ['loop-member-inside', 'loop-in-loop', 'branch-in-loop', 'loop-two-members']) {
            const inward = port(name);
            expect(inward.args[INWARD_PORT_ARG], name).toBe(true);
            expect(inward.layoutOptions['elk.port.side'], name).toBe('WEST');
            expect(inward.args[WorkflowDiagramMetadata.PORT_SIDE], name).toBe('EAST');
            expect(inward.position.x, name).toBe(-inward.size.width / 2);
            expect(inward.children[0].position.x + inward.children[0].size.width, name).toBeLessThan(0);
        }
    });

    it('keeps an output that a node outside the frame takes too on the right', () => {
        const ids = index(build(load('loop-item-in-and-out')));
        const item = [...ids.values()].find(e => e instanceof GPort && (e.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.PORT_NAME] === 'item' && isControlFrame(e.parent)) as any;
        expect(item.args[INWARD_PORT_ARG]).toBeUndefined();
        expect(item.layoutOptions['elk.port.side']).toBe('EAST');
        expect(item.position.x).toBe(item.parent.size.width - item.size.width / 2);
        // And the frame keeps no lane for it.
        expect(frameLayoutOf(item.parent)!.padding.left).toBe(StructureFrameRule.PAD_PX);
    });

    it('routes round an inward port\'s name after a layout', async () => {
        const root = build(load('loop-member-inside'));
        await layOut(root);
        const port = [...index(root).values()].find(e => e instanceof GPort && (e.args as Record<string, unknown> | undefined)?.[INWARD_PORT_ARG] === true) as any;
        const name = boxOf(port.children[0]);
        expect(obstaclesOf(root).some(o => Math.abs(o.x - name.x) < 0.01 && Math.abs(o.y - name.y) < 0.01
            && Math.abs(o.width - name.width) < 0.01 && Math.abs(o.height - name.height) < 0.01)).toBe(true);
    });

    it('keeps an arm then over else, and both as wide', async () => {
        for (const name of ['branch', 'branch-in-loop'] as const) {
            const laid = build(load(name));
            await layOut(laid);
            const ifFrame = nodes(laid).find(n => isControlFrame(n) && n.type === WorkflowDiagramTypes.NODE_STRUCTURE_IF)!;
            const [then, otherwise] = (ifFrame.children ?? []).filter(isArm);
            expect(then.type).toBe(WorkflowDiagramTypes.NODE_STRUCTURE_THEN);
            expect(otherwise.type).toBe(WorkflowDiagramTypes.NODE_STRUCTURE_ELSE);
            expect(then.position.y + then.size.height).toBeLessThan(otherwise.position.y);
            expect(then.size.width).toBe(otherwise.size.width);
        }
    });

    it('draws a diagram without frames as before', async () => {
        // Nothing of a frame in it: the settling finds none and touches nothing.
        const doc: PyGraphDocument = {
            version: '1',
            graph: {
                id: 'plain',
                nodes: ['a', 'b'].map(n => ({ id: `node:${n}`, kind: 'actor', label: n, scope: 'scope:root',
                    ports: [{ id: `port:node:${n}:in`, name: 'in', direction: 'in' as const }, { id: `port:node:${n}:out`, name: 'out', direction: 'out' as const }] })),
                edges: [{ id: 'e', from: 'port:node:a:out', to: 'port:node:b:in', scope: 'scope:root' }]
            }
        };
        const root = build(doc);
        const before = JSON.stringify(drawing(root));
        expect(settleStructureFrames(root)).toBe(false);
        expect(JSON.stringify(drawing(root))).toBe(before);
    });
});
