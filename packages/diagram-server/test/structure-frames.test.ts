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
import { armPadding, controlsHolding, frameLayoutOf, INWARD_PORT_ARG, laneX, StructureFrameRule } from '../src/model/structure-frames';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { isArm, isControlFrame, obstaclesOf, settleStructureFrames } from '../src/server/structure-frame-geometry';
import { absolute, boxOf, build, CASES, drawing, expectWellDrawn, headerWordsOf, index, layOut, load, nodes, openThroughStorage, pinNamesOf, takeClientBounds, type Box, type Point } from './structure-frames-helpers';

/** The drawing without the ports' names, whose sizes the client measures: the nodes, the ports and the routes. */
const shapes = (root: any): Record<string, unknown> => Object.fromEntries(Object.entries(drawing(root))
    .filter(([id]) => index(root).get(id) instanceof GNode || index(root).get(id) instanceof GPort || !(index(root).get(id)?.parent instanceof GPort)));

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
            // One with nothing inside is drawn closed: no frame.
            expect(built.size > 0, name).toBe(controlsHolding(load(name)).size > 0);
            for (const [id, size] of built) {
                expect(elkNodes.get(id)?.layoutOptions?.['elk.nodeSize.minimum'], `${name} ${id}`).toBe(`(${size.width},${size.height})`);
            }
        }
        // Closed, it keeps the size it is built at, as a node does.
        for (const name of ['empty-loop', 'loop-member-outside'] as const) {
            const root = build(load(name));
            const loop = nodes(root).find(n => n.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH)!;
            const before = { ...loop.size };
            await layOut(root);
            expect(loop.size, name).toEqual(before);
        }
    });

    it('draws an if or a loop with nothing inside closed, as a node: its condition under its name, its ports on its sides', () => {
        for (const name of ['empty-loop', 'loop-member-outside'] as const) {
            const root = build(load(name));
            const loop = nodes(root).find(n => n.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH)!;
            expect(isControlFrame(loop), name).toBe(false);
            expect(loop.layoutOptions?.['elk.padding'], name).toBeUndefined();
            expect((loop.children ?? []).some(c => c instanceof GNode), name).toBe(false);
            expect(headerWordsOf(loop), name).toEqual(['loop', load(name).graph.nodes.find(n => n.kind === 'loop')!.meta!['iterable']]);
            const ports = (loop.children ?? []).filter((c): c is GPort => c instanceof GPort);
            expect(ports.map(p => (p.args as Record<string, unknown>)[WorkflowDiagramMetadata.PORT_NAME]).sort(), name).toEqual(['item', 'iter', 'out']);
            for (const port of ports) {
                expect(port.cssClasses, `${name} ${port.id}`).not.toContain('workflow-group-frame-pin');
                const east = (port.args as Record<string, unknown>)[WorkflowDiagramMetadata.PORT_DIRECTION] === 'output';
                expect(port.position.x, `${name} ${port.id}`).toBe(east ? loop.size.width - port.size.width / 2 : -port.size.width / 2);
            }
        }
    });

    it('draws the first opening, a Layout Diagram after the window has measured it, and a second the same', async () => {
        for (const name of CASES) {
            const doc = load(name);
            const root = build(doc);
            await layOut(root);
            const first = shapes(root);
            // The window draws it and sends what it measured back.
            takeClientBounds(root);
            await layOut(root);
            expectWellDrawn(doc, root);
            expect(shapes(root), `${name}: a layout after the window's measures`).toEqual(first);
            await layOut(root);
            expect(shapes(root), `${name}: a second layout`).toEqual(first);
        }
    });

    it('gives an arm the padding of its header band, and a control frame its arms under its ports', () => {
        const root = build(load('branch'));
        const frame = nodes(root).find(isControlFrame)!;
        const { padding } = frameLayoutOf(frame as any)!;
        const lowest = Math.max(...(frame.children ?? []).filter((c): c is GPort => c instanceof GPort).map(p => p.position.y + p.size.height));
        expect(padding.top).toBeGreaterThanOrEqual(lowest);
        expect(frameLayoutOf(nodes(root).find(isArm)! as any)!.padding).toEqual(armPadding());
        // A loop's body has no band: its members under its padding alone.
        const body = nodes(build(load('loop-member-inside'))).find(isArm)!;
        expect(frameLayoutOf(body as any)!.padding).toEqual(armPadding(false));
        expect((body.children ?? []).some((c: any) => c.type === WorkflowDiagramTypes.COMPARTMENT_HEADER)).toBe(false);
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
            // 30 and not 60: a drag of 60 puts `first` over the inner loop's
            // frame, a place the editor refuses and an opening corrects.
            ['loop-in-loop', 0, 30, 0],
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
                // Out of the band and the padding, and no further; a pixel on
                // past another member's very place, which two nodes at one
                // point would make a record never placed.
                const edge = { x: Math.max(put.x, armAt.x + padding.left), y: Math.max(put.y, armAt.y + padding.top) };
                const places = new Set(members(laid).filter(n => n.parent === arm && n !== node).map(n => `${absolute(n).x},${absolute(n).y}`));
                while (places.has(`${edge.x},${edge.y}`)) {
                    edge.x += 1;
                    edge.y += 1;
                }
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

        /**
         * A drop, as the server takes it (`WorkflowChangeBoundsOperationHandler`):
         * the node where it was dropped, then its frames settled as an opening
         * settles them. What it draws and what it saves are what the next
         * opening draws: a member dropped in the padding is at the arm's edge
         * at once, and a member dragged right or down grows its arm and its
         * frame at once, its right-hand pins on the new edge.
         */
        const drops: Array<[string, string, number, number]> = [
            ['loop-member-inside', 'double', 62, 0],
            ['loop-member-inside', 'double', 0, 90],
            ['loop-member-inside', 'double', -6, -6],
            ['loop-two-members', 'double', -400, 0],
            ['branch', 'yes', 40, 120],
            ['loop-in-loop', 'first', 80, 40]
        ];
        for (const [name, label, dx, dy] of drops) {
            it(`draws and saves ${label} of ${name} dropped (${dx}, ${dy}) as the next opening draws it`, async () => {
                const { WorkflowChangeBoundsOperationHandler } = await import('../src/operations/change-bounds-handler');
                const { WorkflowDiagramConfiguration } = await import('../src/server/diagram-configuration');
                const doc = load(name);
                const laid = build(doc);
                await layOut(laid);
                const routes = collectEdgeRoutes(laid);
                const node = members(laid).find(n => headerOf(n) === label)!;
                expect(node, label).toBeDefined();
                const saved: Array<Map<string, Point>> = [];
                const handler = new WorkflowChangeBoundsOperationHandler() as any;
                const ids = (): GModelIndex => { const at = new GModelIndex(); at.indexRoot(laid); return at; };
                handler.modelState = {
                    root: laid,
                    index: { findByClass: (id: string, cls: any) => { const e = ids().find(id); return e instanceof cls ? e : undefined; }, find: (id: string) => ids().find(id) },
                    get: () => ({ documentUri: 'file:///w/flow.src', workflowName: 'root' })
                };
                handler.diagramConfiguration = new WorkflowDiagramConfiguration();
                const record = collectNodePositions(laid);
                handler.layoutPersistence = {
                    loadLayout: async () => new Map([...record].map(([k, v]) => [k, { ...v }])),
                    saveLayout: (_file: string, _network: string, positions: Map<string, Point>) => { saved.push(positions); }
                };
                handler.applyMove({ kind: 'changeBounds', newBounds: [{ elementId: node.id, newSize: { ...node.size }, newPosition: { x: node.position.x + dx, y: node.position.y + dy } }] });
                await new Promise(resolve => setTimeout(resolve, 0));
                expect(saved).toHaveLength(1);

                // Every member inside its arm, clear of its band and padding.
                for (const member of members(laid)) {
                    const arm = member.parent as GNode;
                    const { padding } = frameLayoutOf(arm as any)!;
                    expect(member.position.x, `${member.id} x`).toBeGreaterThanOrEqual(padding.left);
                    expect(member.position.y, `${member.id} y`).toBeGreaterThanOrEqual(padding.top);
                    expect(member.position.x + member.size.width, `${member.id} right`).toBeLessThanOrEqual(arm.size.width - padding.right + 1e-6);
                    expect(member.position.y + member.size.height, `${member.id} bottom`).toBeLessThanOrEqual(arm.size.height - padding.bottom + 1e-6);
                }
                // The drop's drawing, nodes and ports, is the next opening's.
                const boxes = (root: any): Record<string, unknown> => Object.fromEntries([...index(root)]
                    .filter(([, e]) => e instanceof GNode || e instanceof GPort).map(([id, e]) => [id, boxOf(e)]));
                const opened = await openThroughStorage(doc, saved[0], routes);
                expect(boxes(opened.root)).toEqual(boxes(laid));
                expect(opened.written).toEqual([]);
            });
        }
    });

    it('puts a saved route back onto a port that moved, in a frame, without a stair', async () => {
        // Two members side by side in a loop's body: the next one's port
        // moves (its picture turned off, a drag), nearer than two stubs to
        // the first, and the saved route between them is put onto it again.
        const doc = load('loop-chain');
        const laid = build(doc);
        await layOut(laid);
        const poster = nodes(laid).find(n => (n.args as Record<string, unknown> | undefined)?.['wf:graphNodeId'] === 'node:scope:2:poster')!;
        const painter = nodes(laid).find(n => (n.args as Record<string, unknown> | undefined)?.['wf:graphNodeId'] === 'node:scope:2:poster'.replace('poster', 'painter'))!;
        const record = new Map(collectNodePositions(laid));
        const key = nodeLayoutKeyOf(poster)!;
        for (const dy of [80, -40]) {
            const moved = new Map(record).set(key, { x: record.get(key)!.x - 10, y: record.get(key)!.y + dy });
            const opened = await openThroughStorage(doc, moved, collectEdgeRoutes(laid));
            const near = nodes(opened.root).filter(n => n.id === poster.id || n.id === painter.id).map(boxOf);
            expect(near[1].x - (near[0].x + near[0].width), 'nearer than two stubs').toBeLessThan(32);
            expectWellDrawn(doc, opened.root);
            const edge = [...index(opened.root).values()].find(e => e.id === 'edge:port:node:scope:2:painter:Out->port:node:scope:2:poster:In') as any;
            const points = edge.routingPoints as Point[];
            for (let k = 1; k < points.length; k++) {
                expect(points[k].x - points[k - 1].x, `${dy}: segment ${k} of ${JSON.stringify(points)} goes back`).toBeGreaterThanOrEqual(-0.01);
            }
        }
    });

    it('opens a route saved by hand on an edge of a frame, whose ports did not move, as it was saved: its stair included', async () => {
        const doc = load('loop-chain');
        const laid = build(doc);
        await layOut(laid);
        const id = 'edge:port:node:scope:2:painter:Out->port:node:scope:2:poster:In';
        const laidEdge = index(laid).get(id) as any;
        const routes = new Map(collectEdgeRoutes(laid));
        const same = (a: Point[], b: Point[]): boolean => a.length === b.length && a.every((p, k) => Math.abs(p.x - b[k].x) < 1e-6 && Math.abs(p.y - b[k].y) < 1e-6);
        const key = [...routes].find(([, points]) => same(points, laidEdge.routingPoints))![0];
        const [s, t] = [laidEdge.routingPoints[0], laidEdge.routingPoints.at(-1)] as Point[];
        expect(t.x - s.x, 'room for a stair between the two members').toBeGreaterThan(20);
        // Out to the right, down, back left, down again, on to the right and
        // up into the port: the stair an unstairing would make one run.
        for (const step of [10, 40]) {
            const hand: Point[] = [s, { x: s.x + 12, y: s.y }, { x: s.x + 12, y: s.y + step }, { x: s.x + 6, y: s.y + step },
                { x: s.x + 6, y: s.y + 2 * step }, { x: t.x - 6, y: s.y + 2 * step }, { x: t.x - 6, y: t.y }, t];
            const opened = await openThroughStorage(doc, collectNodePositions(laid), new Map(routes).set(key, hand.map(p => ({ ...p }))));
            expect((index(opened.root).get(id) as any).routingPoints, `a stair of ${step}`).toEqual(hand);
        }
    });

    it('keeps the ports of a closed loop on their sides, an output its body would take included', () => {
        // The body lists no node, so the loop is drawn closed; the node that
        // takes its `item` names the body as its scope all the same.
        const doc = load('loop-member-outside');
        const named = { ...doc, graph: { ...doc.graph, nodes: doc.graph.nodes.map(n => (n.id === 'node:scope:root:double' ? { ...n, scope: 'scope:2' } : n)) } };
        const root = build(named);
        const loop = nodes(root).find(n => n.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH)!;
        expect(isControlFrame(loop)).toBe(false);
        const item = (loop.children ?? []).find((c): c is GPort => c instanceof GPort && (c.args as Record<string, unknown>)[WorkflowDiagramMetadata.PORT_NAME] === 'item')!;
        expect((item.args as Record<string, unknown>)[INWARD_PORT_ARG]).toBeUndefined();
        expect(item.cssClasses).not.toContain('structure-port-inward');
        expect(item.position.x).toBe(loop.size.width - item.size.width / 2);
        // The same node listed in the body opens the loop, and `item` faces in.
        const listed = { ...named, graph: { ...named.graph, subgraphs: named.graph.subgraphs!.map(sc => (sc.id === 'scope:2' ? { ...sc, nodes: ['node:scope:root:double'] } : sc)) } };
        const framed = build(listed);
        const port = [...index(framed).values()].find((c): c is GPort => c instanceof GPort && c.id === item.id)!;
        expect((port.args as Record<string, unknown>)[INWARD_PORT_ARG]).toBe(true);
    });

    it('routes again, on a drop, the edges on the pins the settling moved: a grown frame\'s right-hand pins', async () => {
        const { WorkflowChangeBoundsOperationHandler } = await import('../src/operations/change-bounds-handler');
        const { WorkflowDiagramConfiguration } = await import('../src/server/diagram-configuration');
        // The loop's `out` taken beside the loop: its edge starts on the frame's right edge.
        const doc = JSON.parse(JSON.stringify(load('loop-member-inside')));
        const onPin = 'edge:port:control:1:out->port:node:scope:root:keep:In';
        doc.graph.edges.push({ id: onPin, from: 'port:control:1:out', to: 'port:node:scope:root:keep:In', scope: 'scope:root' });
        const laid = build(doc);
        await layOut(laid);
        const edge = index(laid).get(onPin) as any;
        expect(edge?.sourceId).toBe('loop_port_out');
        const double = nodes(laid).find(n => n.id.includes('double'))!;
        const handler = new WorkflowChangeBoundsOperationHandler() as any;
        const ids = (): GModelIndex => { const at = new GModelIndex(); at.indexRoot(laid); return at; };
        handler.modelState = {
            root: laid,
            index: { findByClass: (id: string, cls: any) => { const e = ids().find(id); return e instanceof cls ? e : undefined; }, find: (id: string) => ids().find(id) },
            get: () => undefined
        };
        handler.diagramConfiguration = new WorkflowDiagramConfiguration();
        const loop = nodes(laid).find(n => isControlFrame(n))!;
        const width = loop.size.width;
        const operation = { kind: 'changeBounds', newBounds: [{ elementId: double.id, newSize: { ...double.size }, newPosition: { x: double.position.x + 62, y: double.position.y } }] };
        handler.applyMove(operation);
        expect(loop.size.width).toBeGreaterThan(width);
        // Routed again whether or not the client has just routed the dragged node's edges.
        for (const recent of [false, true]) {
            expect(handler.collectIncidentEdgeIds(operation, recent), String(recent)).toContain(edge.id);
        }
    });

    it('declares no frame of an if or a loop resizable, so a click inside one asks the client to measure nothing', async () => {
        const { WorkflowDiagramConfiguration } = await import('../src/server/diagram-configuration');
        const hints = new WorkflowDiagramConfiguration().shapeTypeHints;
        for (const type of [WorkflowDiagramTypes.NODE_STRUCTURE_IF, WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH, WorkflowDiagramTypes.NODE_STRUCTURE_THEN, WorkflowDiagramTypes.NODE_STRUCTURE_ELSE]) {
            expect(hints.find(h => h.elementTypeId === type)?.resizable, type).toBe(false);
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
        // Taken by its body alone: on the left border, its edge leaving to the right, its name inside over its wire.
        for (const name of ['loop-member-inside', 'loop-in-loop', 'branch-in-loop', 'loop-two-members']) {
            const inward = port(name);
            expect(inward.args[INWARD_PORT_ARG], name).toBe(true);
            expect(inward.layoutOptions['elk.port.side'], name).toBe('WEST');
            expect(inward.args[WorkflowDiagramMetadata.PORT_SIDE], name).toBe('EAST');
            expect(inward.position.x, name).toBe(-inward.size.width / 2);
            expect(inward.children[0].position.x, name).toBeGreaterThanOrEqual(inward.size.width);
            expect(inward.children[0].position.y + inward.children[0].size.height, name).toBeLessThanOrEqual(inward.size.height / 2);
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

    it('routes round the pins\' names after a layout, and runs an inward port\'s lane right of them', async () => {
        for (const name of ['loop-member-inside', 'loop-in-loop', 'branch', 'branch-in-loop', 'loop-two-members'] as const) {
            const root = build(load(name));
            await layOut(root);
            const obstacles = obstaclesOf(root);
            for (const frame of nodes(root).filter(isControlFrame)) {
                for (const { port, box } of pinNamesOf(frame)) {
                    expect(obstacles.some(o => o.x <= box.x + 0.01 && o.y <= box.y + 0.01
                        && o.x + o.width >= box.x + box.width - 0.01 && o.y + o.height >= box.y + box.height - 0.01), `${name} ${port.id}`).toBe(true);
                    if ((port.args as Record<string, unknown>)[INWARD_PORT_ARG] === true) {
                        expect(boxOf(frame).x + laneX(0, frameLayoutOf(frame as any)!.padding), `${name} ${port.id}`).toBeGreaterThan(box.x + box.width);
                    }
                }
            }
        }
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
