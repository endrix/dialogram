/**
 * A node dragged out of its group, while one that stays in it feeds it. The
 * producer writes it, and until the view is drawn from that it has the node
 * in the group still. What the view asks for or saves meanwhile leaves the
 * node where it was dropped.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { boxOf } from './structure-frames-helpers';
import { windowOn } from './drawn-window';

/** Three nodes in a row in a part of a group, or the last of them outside it. */
function documentOf(outside: boolean): PyGraphDocument {
    const inside = outside ? ['mark', 'then'] : ['mark', 'then', 'last'];
    const names = ['start', 'mark', 'then', 'last', 'end'];
    const edges = names.slice(1).map((to, k) => ({ id: `${names[k]}-${to}`, from: `${names[k]}:Out`, to: `${to}:In`, scope: 'root' }));
    return {
        version: '1',
        graph: {
            id: 'g', edges,
            nodes: names.map(id => ({
                id, kind: 'task', label: id, type: 'T', scope: inside.includes(id) ? 'b.then' : 'root',
                ports: [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }]
            })),
            subgraphs: [
                { id: 'root', kind: 'root' }, { id: 'b', kind: 'group', label: 'if x', parent: 'root', nodes: [], editTitle: 'x', column: true },
                { id: 'b.then', kind: 'group', label: 'then', parent: 'b', nodes: inside, accepts: true }
            ]
        }
    } as unknown as PyGraphDocument;
}

describe('a node dropped outside its group, fed by one that stays in it', () => {
    it.each([['the routes are asked for', false], ['another node is dragged too', true]])('is drawn and saved where it was dropped: %s before it is drawn there', async (_what, drags) => {
        const view = await windowOn(documentOf(false));
        const [at, start] = [{ x: 500, y: 700 }, boxOf(view.nodes().find(({ id }) => id === 'start')!)];
        await view.edit(documentOf(true), {}, at, 'last');
        const before = view.drawn();
        await view.routesAfterADrop('last');
        expect(view.drawn(), 'the view as it is until then').toEqual(before);
        if (drags) {
            await view.drag('start', 0, 60);
        }
        for (const _each of ['drawn', 'drawn again']) {
            await view.shown();
            expect(boxOf(view.nodes().find(({ id }) => id === 'last')!)).toMatchObject(at);
            expect(boxOf(view.nodes().find(({ id }) => id === 'start')!)).toEqual({ ...start, y: start.y + (drags ? 60 : 0) });
            expect(view.record.positions.get('last')).toEqual(at);
            expect(view.faults()).toEqual([]);
            // Its edges end at it there, in the middle of its side.
            expect(view.lineFrom('last_port_Out')[0].y).toBe(at.y + 33.5);
            expect(view.lineFrom('then_port_Out').at(-1)!.y).toBe(at.y + 33.5);
        }
    });
});
