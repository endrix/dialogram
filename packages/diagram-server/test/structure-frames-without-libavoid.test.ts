/**
 * The frames of an `if` and a loop where libavoid is not there, or gives an
 * edge from an inward port a route out of its frame: the edges with an end
 * in a frame or on its ports are still put onto their ports, square, and an
 * edge from an inward port stays in its frame, down its lane
 * (structure-frames.test.ts holds the drawing with libavoid).
 */
import { describe, expect, it, vi } from 'vitest';
import { GEdge } from '@eclipse-glsp/server';
import { frameLayoutOf, INWARD_PORT_ARG, laneX } from '../src/model/structure-frames';
import { collectEdgeRoutes, collectNodePositions } from '../src/server/layout-snapshot';
import { boxOf, build, CASES, drawing, expectWellDrawn, index, inside, layOut, load, reopen } from './structure-frames-helpers';

const router = vi.hoisted(() => ({ answer: 'none' as 'none' | 'out-of-the-frame' }));

vi.mock('../src/routing/libavoid-router', async importOriginal => ({
    ...(await importOriginal<typeof import('../src/routing/libavoid-router')>()),
    // No libavoid, or one whose every route goes 400 to the left first: out
    // of the frame, for an edge that leaves an inward port on its left border.
    routeOrthogonal: async (_obstacles: unknown, connectors: Array<{ id: string; source: { x: number; y: number }; target: { x: number; y: number } }>) =>
        router.answer === 'none' ? undefined : new Map(connectors.map(c => [c.id, [
            c.source, { x: c.source.x - 400, y: c.source.y }, { x: c.source.x - 400, y: c.target.y }, c.target
        ]]))
}));

describe('the frames of an if and a loop without libavoid', () => {
    for (const name of CASES) {
        it(`draws ${name} with its edges on their ports, the same when opened again`, async () => {
            router.answer = 'none';
            const doc = load(name);
            const laid = build(doc);
            await layOut(laid);
            expectWellDrawn(doc, laid);
            const reopened = await reopen(doc, collectNodePositions(laid), collectEdgeRoutes(laid));
            expect(drawing(reopened)).toEqual(drawing(laid));
        });
    }

    it('keeps an edge from an inward port in its frame when a route would leave it', async () => {
        router.answer = 'out-of-the-frame';
        let seen = 0;
        for (const name of ['loop-member-inside', 'loop-in-loop', 'branch-in-loop', 'loop-two-members']) {
            const laid = build(load(name));
            await layOut(laid);
            const ids = index(laid);
            for (const edge of [...ids.values()].filter((e): e is GEdge => e instanceof GEdge)) {
                const port = ids.get(edge.sourceId);
                if (port?.args?.[INWARD_PORT_ARG] !== true) {
                    continue;
                }
                seen++;
                const points = (edge as any).routingPoints as Array<{ x: number; y: number }>;
                for (const point of points) {
                    expect(inside({ ...point, width: 0, height: 0 }, boxOf(port.parent)), `${name} ${edge.id}`).toBe(true);
                }
                for (let k = 1; k < points.length; k++) {
                    expect(points[k - 1].x === points[k].x || points[k - 1].y === points[k].y, `${name} ${edge.id} square`).toBe(true);
                }
                // Down its frame's lane, clear of the arms and right of the names.
                const lane = boxOf(port.parent).x + laneX(0, frameLayoutOf(port.parent)!.padding);
                expect(points.some((point, k) => k > 0 && point.x === lane && points[k - 1].x === lane), `${name} ${edge.id} down the lane`).toBe(true);
            }
        }
        expect(seen).toBeGreaterThanOrEqual(5);
    });
});
