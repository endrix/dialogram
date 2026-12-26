/**
 * A route the record holds is never changed by the routing of an edge it
 * does not hold. A load routes the edges its record has no route for (a
 * connection an edit added) once the client has measured; no node moved,
 * so no other edge is routed again, not even one through a frame or a group
 * at an end of the new edge.
 */
import 'reflect-metadata';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ServerLayoutKind } from '@eclipse-glsp/server';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';
import { collectEdgeRoutes, collectNodePositions } from '../src/server/layout-snapshot';
import { CASES, boxOf, build, crosses, layOut, load, nodes, openThroughStorage, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

/** Open `doc` with the record, and run the submit that follows the client's measuring, with the real router. */
async function openedAndMeasured(doc: any, positions: Map<string, Point>, routes: Map<string, Point[]>) {
    const { WorkflowModelSubmissionHandler } = await import('../src/server/diagram-action-handlers');
    const { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } = await import('../src/operations/reroute-edges-avoid-overlaps-handler');
    const opened = await openThroughStorage(doc, positions, routes);
    const modelState = opened.storage.modelState;
    const meta = modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY);
    meta.hasClientBounds = true;
    const router: any = new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)();
    router.modelState = modelState;
    router.layoutPersistence = opened.storage.layoutPersistence;
    const handler: any = new WorkflowModelSubmissionHandler();
    handler.layoutEngine = { layout: async () => undefined };
    handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
    handler.modelState = modelState;
    handler.serializer = { createSchema: () => ({}) };
    handler.commandStack = { isDirty: false };
    handler.requestModelAction = { requestId: 'r1' };
    handler.layoutPersistence = opened.storage.layoutPersistence;
    handler.rerouteHandler = router;
    handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined, noteSourceReloaded: () => undefined };
    await handler.submitModelDirectly();
    return { routes: collectEdgeRoutes(opened.root), listed: meta, root: opened.root };
}

/** A route bent by hand: out of its start, down or up a channel at `x`, into its end. */
function bent(route: Point[], x: number): Point[] {
    const start = route[0];
    const end = route[route.length - 1];
    return [{ ...start }, { x, y: start.y }, { x, y: end.y }, { ...end }];
}

describe('the routing of an edge a record has no route for', () => {
    it('keeps the hand bends of the edges beside a loop the new edge enters', async () => {
        const doc = load('left-neighbours');
        const laid = build(doc);
        await layOut(laid);
        const routes = collectEdgeRoutes(laid);
        const near = routes.get('l2|Out|b2|In')!;
        const far = routes.get('b2|Out|after|In')!;
        routes.set('l2|Out|b2|In', bent(near, near[0].x + 34.5));
        routes.set('b2|Out|after|In', bent(far, far[0].x + 83));
        const handBent = new Map([...routes].filter(([key]) => key !== 'l1|Out|loop|iter'));
        // The connection an edit added: no route in the record.
        expect(routes.has('l1|Out|loop|iter')).toBe(true);
        const opened = await openedAndMeasured(doc, collectNodePositions(laid), handBent);
        expect(opened.routes.get('l1|Out|loop|iter')?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(opened.routes.get('l2|Out|b2|In')).toEqual(handBent.get('l2|Out|b2|In'));
        expect(opened.routes.get('b2|Out|after|In')).toEqual(handBent.get('b2|Out|after|In'));
    });

    it('changes no route the record holds, over every frame fixture with every third route taken out', async () => {
        const changed: string[] = [];
        let kept = 0;
        for (const name of [...CASES, 'left-neighbours', 'group-pin-loop', 'group-if-block', 'group-geometry']) {
            const doc = load(name);
            const laid = build(doc);
            await layOut(laid);
            const all = [...collectEdgeRoutes(laid)];
            const record = new Map(all.filter((_, n) => n % 3 !== 0));
            const opened = await openedAndMeasured(doc, collectNodePositions(laid), record);
            for (const [key, route] of record) {
                kept++;
                if (JSON.stringify(opened.routes.get(key)) !== JSON.stringify(route)) {
                    changed.push(`${name}: ${key}`);
                }
            }
        }
        expect(kept).toBeGreaterThan(10);
        expect(changed).toEqual([]);
    });

    it('routes again the edges a node the load moved out of a frame\'s way now covers, and forgets which it moved', async () => {
        const doc = load('left-neighbours');
        const laid = build(doc);
        await layOut(laid);
        const loop = nodes(laid).find(node => node.id === 'loop')!;
        const l2 = nodes(laid).find(node => node.id === 'l2')!;
        const frame = boxOf(loop);
        const positions = collectNodePositions(laid);
        // The record has `l2` across the loop's left edge (a drop an earlier version took).
        positions.set('l2', { x: frame.x - l2.size.width / 2, y: frame.y + frame.height / 2 });
        const opened = await openedAndMeasured(doc, positions, collectEdgeRoutes(laid));
        const moved = boxOf(nodes(opened.root).find(node => node.id === 'l2')!);
        const through: string[] = [];
        for (const [key, route] of opened.routes) {
            const ends = key.split('|');
            if (ends[0] === 'l2' || ends[2] === 'l2') {
                continue;
            }
            if (route.some((point, k) => k > 0 && crosses(route[k - 1], point, moved))) {
                through.push(key);
            }
        }
        expect(through).toEqual([]);
        expect(opened.listed.movedNodeIds).toBeUndefined();
    });
});

