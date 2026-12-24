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
import { GNode, GPort } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { WorkflowDiagramTypes } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { armPadding, frameLayoutOf } from '../src/model/structure-frames';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes, collectNodePositions } from '../src/server/layout-snapshot';
import { isArm, isControlFrame, settleStructureFrames } from '../src/server/structure-frame-geometry';
import { build, CASES, drawing, expectWellDrawn, index, layOut, load, nodes, reopen, type Box } from './structure-frames-helpers';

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
            const reopened = reopen(doc, saved, routes);
            expect(drawing(reopened)).toEqual(first);

            // Layout Diagram on the drawing as it stands.
            await layOut(reopened);
            expectWellDrawn(doc, reopened);
            expect(drawing(reopened)).toEqual(first);
        });
    }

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
