/**
 * The frames of an `if` and a loop where libavoid is not there: the edges
 * with an end in a frame or on its ports are put onto their ports as a saved
 * route is, squared at both ends, and the drawing is held to the same
 * conditions (structure-frames.test.ts holds it with libavoid).
 */
import { describe, expect, it, vi } from 'vitest';
import { collectEdgeRoutes, collectNodePositions } from '../src/server/layout-snapshot';
import { build, CASES, drawing, expectWellDrawn, layOut, load, reopen } from './structure-frames-helpers';

vi.mock('../src/routing/libavoid-router', async importOriginal => ({
    ...(await importOriginal<typeof import('../src/routing/libavoid-router')>()),
    routeOrthogonal: async () => undefined
}));

describe('the frames of an if and a loop without libavoid', () => {
    for (const name of CASES) {
        it(`draws ${name} with its edges on their ports, the same when opened again`, async () => {
            const doc = load(name);
            const laid = build(doc);
            await layOut(laid);
            expectWellDrawn(doc, laid);
            const reopened = reopen(doc, collectNodePositions(laid), collectEdgeRoutes(laid));
            expect(drawing(reopened)).toEqual(drawing(laid));
        });
    }
});
