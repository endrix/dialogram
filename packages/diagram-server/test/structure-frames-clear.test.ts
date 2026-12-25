/**
 * Nothing lies over the open frame of an `if` or a loop that is not in it.
 * A record that holds a node over a frame (the drop an earlier version took)
 * opens with the node at the nearest free place beside the frame, its edges
 * routed again and the record written with it; a frame that grows on a drop
 * moves the nodes it would cover out of its way, at the root and in an arm,
 * and saves where they went.
 */
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GEdge, GModelIndex, GNode, GPort } from '@eclipse-glsp/server';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { isArm, isControlFrame } from '../src/server/structure-frame-geometry';
import { boxOf, build, index, layOut, load, nodes, openThroughStorage, overlap, type Box, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

const isOpenFrame = (node: any): boolean => isControlFrame(node) && (node.children ?? []).some((child: any) => isArm(child));

/** Every node that lies over an open frame of its own parent. */
function overFrames(root: any): string[] {
    const found: string[] = [];
    for (const parent of [root, ...nodes(root)]) {
        const held = (parent.children ?? []).filter((child: any) => child instanceof GNode) as GNode[];
        for (const frame of held.filter(isOpenFrame)) {
            for (const other of held) {
                if (other !== frame && overlap(boxOf(other), boxOf(frame))) {
                    found.push(`${other.id} over ${frame.id}`);
                }
            }
        }
    }
    return found;
}

/** The distance from `box` to the nearest place beside `frame` on any side. */
const nearestBeside = (box: Box, frame: Box): number => Math.min(
    Math.abs(frame.x + frame.width - box.x), Math.abs(box.x + box.width - frame.x),
    Math.abs(frame.y + frame.height - box.y), Math.abs(box.y + box.height - frame.y));

const portsOf = (node: any): string[] => [...index(node).values()].filter(e => e instanceof GPort).map(e => String(e.id));

describe('a record that holds a node over a frame', () => {
    it('opens with the node beside the frame, its edges routed again and the record written once', async () => {
        const doc = load('branch');
        const laid = build(doc);
        await layOut(laid);
        const frame = nodes(laid).find(isOpenFrame)!;
        const src = nodes(laid).find(n => n.id.includes('src'))!;
        const record = collectNodePositions(laid);
        // The source dropped onto the frame's arms, as a drop was taken before.
        const srcKey = nodeLayoutKeyOf(src)!;
        const frameBox = boxOf(frame);
        record.set(srcKey, { x: frameBox.x + 40, y: frameBox.y + 140 });
        const opened = await openThroughStorage(doc, record, collectEdgeRoutes(laid));
        const meta = opened.storage.modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY);
        expect(meta.hasPersistedLayout).toBe(true);
        expect(overFrames(opened.root)).toEqual([]);
        // The frame where the record has it; the source just beside it, not
        // sent further than the side nearest to where it was dropped.
        const openedFrame = nodes(opened.root).find(isOpenFrame)!;
        expect(boxOf(openedFrame)).toEqual(frameBox);
        const moved = nodes(opened.root).find(n => n.id === src.id)!;
        expect(nearestBeside(boxOf(moved), frameBox)).toBeLessThanOrEqual(40);
        // Its edges routed again once the client has measured, which writes
        // the record with the new place.
        const ports = new Set(portsOf(moved));
        const incident = [...index(opened.root).values()]
            .filter((e): e is GEdge => e instanceof GEdge && (ports.has(e.sourceId) || ports.has(e.targetId))).map(e => String(e.id));
        expect(incident.length).toBeGreaterThan(0);
        expect([...(meta.unroutedEdgeIds ?? [])].sort()).toEqual(incident.sort());
        expect(opened.written).toEqual([]);
    });

    it('writes the record once for a node with no edge, and nothing in a view that shows its fallback\'s layout', async () => {
        const { WorkflowModelSubmissionHandler } = await import('../src/server/diagram-action-handlers');
        const { ServerLayoutKind } = await import('@eclipse-glsp/server');
        const doc = JSON.parse(JSON.stringify(load('branch')));
        doc.graph.nodes.push({ id: 'node:scope:root:lone', kind: 'internal', label: 'lone', type: 'Sink', scope: 'scope:root', ports: [] });
        doc.graph.subgraphs.find((scope: any) => scope.id === 'scope:root').nodes.push('node:scope:root:lone');
        const laid = build(doc);
        await layOut(laid);
        const frameBox = boxOf(nodes(laid).find(isOpenFrame)!);
        const lone = nodes(laid).find(n => n.id.includes('lone'))!;
        const record = collectNodePositions(laid);
        record.set(nodeLayoutKeyOf(lone)!, { x: frameBox.x + 30, y: frameBox.y + 120 });
        for (const view of ['own', 'fallback'] as const) {
            const opened = await openThroughStorage(doc, record, collectEdgeRoutes(laid));
            const state = opened.storage.modelState;
            const meta = state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY);
            expect(overFrames(opened.root), view).toEqual([]);
            expect(meta.placesMoved, view).toBe(true);
            expect(meta.unroutedEdgeIds, view).toBeUndefined();
            meta.hasClientBounds = true;
            if (view === 'fallback') {
                meta.unroutedEdgesUnsaved = true;
            }
            const writes: Array<Map<string, Point>> = [];
            const handler: any = new WorkflowModelSubmissionHandler();
            handler.layoutEngine = { layout: async () => undefined };
            handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
            handler.modelState = state;
            handler.serializer = { createSchema: () => ({}) };
            handler.commandStack = { isDirty: false };
            handler.requestModelAction = { requestId: 'r1' };
            handler.layoutPersistence = { loadLayout: async () => undefined, saveLayoutImmediate: async (_f: string, _n: string, positions: Map<string, Point>) => { writes.push(positions); } };
            handler.rerouteHandler = { runReroute: async () => { throw new Error('nothing to route'); } };
            handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined };
            await handler.submitModelDirectly();
            const moved = nodes(opened.root).find(n => n.id === lone.id)!;
            expect(writes.map(positions => positions.get(nodeLayoutKeyOf(lone)!)), view)
                .toEqual(view === 'own' ? [{ x: boxOf(moved).x, y: boxOf(moved).y }] : []);
            expect(state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).placesMoved, view).toBeUndefined();
        }
    });

    it('opens a record with nothing over a frame as it was saved', async () => {
        const doc = load('branch');
        const laid = build(doc);
        await layOut(laid);
        const opened = await openThroughStorage(doc, collectNodePositions(laid), collectEdgeRoutes(laid));
        expect(collectNodePositions(opened.root)).toEqual(collectNodePositions(laid));
        expect(opened.storage.modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).unroutedEdgeIds).toBeUndefined();
    });
});

describe('a frame that grows on a drop', () => {
    /** A drop of `node` by (dx, dy), as the server takes it; what the drop saved. */
    async function drop(root: any, node: any, dx: number, dy: number): Promise<{ saved: Map<string, Point>[]; settledPorts: Set<string> }> {
        const { WorkflowChangeBoundsOperationHandler } = await import('../src/operations/change-bounds-handler');
        const { WorkflowDiagramConfiguration } = await import('../src/server/diagram-configuration');
        const saved: Map<string, Point>[] = [];
        const handler = new WorkflowChangeBoundsOperationHandler() as any;
        const ids = (): GModelIndex => { const at = new GModelIndex(); at.indexRoot(root); return at; };
        handler.modelState = {
            root,
            index: { findByClass: (id: string, cls: any) => { const e = ids().find(id); return e instanceof cls ? e : undefined; }, find: (id: string) => ids().find(id) },
            get: () => ({ documentUri: 'file:///w/flow.src', workflowName: 'root' })
        };
        handler.diagramConfiguration = new WorkflowDiagramConfiguration();
        const record = collectNodePositions(root);
        handler.layoutPersistence = {
            loadLayout: async () => new Map([...record].map(([k, v]) => [k, { ...v }])),
            saveLayout: (_file: string, _network: string, positions: Map<string, Point>) => { saved.push(positions); }
        };
        handler.applyMove({ kind: 'changeBounds', newBounds: [{ elementId: node.id, newSize: { ...node.size }, newPosition: { x: node.position.x + dx, y: node.position.y + dy } }] });
        await new Promise(resolve => setTimeout(resolve, 0));
        return { saved, settledPorts: handler.settledPorts };
    }

    it('moves a node at the root it would cover out of its way, and saves and reroutes it', async () => {
        const doc = load('branch');
        const laid = build(doc);
        await layOut(laid);
        const frame = nodes(laid).find(isOpenFrame)!;
        const src = nodes(laid).find(n => n.id.includes('src'))!;
        const yes = nodes(laid).find(n => n.id.includes('yes'))!;
        // The source put just under the frame, as a person may place it.
        const frameBox = boxOf(frame);
        src.position = { x: frameBox.x + 20, y: frameBox.y + frameBox.height + 30 };
        expect(overFrames(laid)).toEqual([]);
        // A member dragged down grows its arm and its frame over the source.
        const { saved, settledPorts } = await drop(laid, yes, 0, 300);
        expect(boxOf(frame).height).toBeGreaterThan(frameBox.height + 200);
        expect(overFrames(laid)).toEqual([]);
        // Saved where it went, and its edges routed again.
        expect(saved).toHaveLength(1);
        expect(saved[0].get(nodeLayoutKeyOf(src)!)).toEqual({ x: boxOf(src).x, y: boxOf(src).y });
        expect(portsOf(src).some(port => settledPorts.has(port))).toBe(true);
    });

    it('moves a member of an arm out of the way of a frame in the same arm that grows', async () => {
        // The loop's body holds an `if` and, beside it, a node of its own.
        const doc = JSON.parse(JSON.stringify(load('branch-in-loop')));
        doc.graph.nodes.push({
            id: 'node:scope:2:beside', kind: 'internal', label: 'beside', type: 'Sink', scope: 'scope:2',
            ports: [{ id: 'port:node:scope:2:beside:In', name: 'In', direction: 'in', type: 'int', role: 'data' }]
        });
        doc.graph.subgraphs.find((scope: any) => scope.id === 'scope:2').nodes.push('node:scope:2:beside');
        const laid = build(doc);
        await layOut(laid);
        const inner = nodes(laid).find(n => isOpenFrame(n) && isArm(n.parent))!;
        expect(inner, 'an if in the loop\'s body').toBeDefined();
        const body = inner.parent as GNode;
        const member = nodes(inner).find(n => !isArm(n) && !isOpenFrame(n) && isArm(n.parent))!;
        // A node of the body put just under the if.
        const neighbour = (body.children ?? []).find((c: any) => c instanceof GNode && c !== inner) as GNode | undefined;
        expect(neighbour, 'a member of the body beside the if').toBeDefined();
        neighbour!.position = { x: inner.position.x, y: inner.position.y + inner.size.height + 30 };
        expect(overFrames(laid)).toEqual([]);
        await drop(laid, member, 0, 300);
        expect(overFrames(laid)).toEqual([]);
    });
});
