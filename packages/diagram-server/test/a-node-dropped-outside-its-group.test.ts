/**
 * A node dragged out of its group, while one that stays in it feeds it. The
 * producer writes it, and until the view is drawn from that it has the node
 * in the group still. What the view asks for, moves or saves meanwhile leaves
 * the node where it was dropped.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { recordPlace } from '../src/server/recorded-place';
import { boxOf } from './structure-frames-helpers';
import { windowOn } from './drawn-window';

const NAMES = ['start', 'mark', 'then', 'last', 'end'];

/** Three nodes in a row in a part of a group, but for those `outside` it. */
function documentOf(...outside: string[]): PyGraphDocument {
    const inside = ['mark', 'then', 'last'].filter(name => !outside.includes(name));
    const edges = NAMES.slice(1).map((to, k) => ({ id: `${NAMES[k]}-${to}`, from: `${NAMES[k]}:Out`, to: `${to}:In`, scope: 'root' }));
    return {
        version: '1',
        graph: {
            id: 'g', edges,
            nodes: NAMES.map(id => ({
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

type Window = Awaited<ReturnType<typeof windowOn>>;
type Point = { x: number; y: number };
const AT = { x: 500, y: 700 };
const THERE = { x: 200, y: 900 };
const corner = (view: Window, name: string): Point => {
    const { x, y } = boxOf(view.nodes().find(({ id }) => id === name)!);
    return { x, y };
};

describe('a node dropped outside its group, fed by one that stays in it', () => {
    /** Each of `places` is so when the view is drawn from what was written, in the record too, and stays so. */
    const expectDrawn = async (view: Window, places: Record<string, Point>): Promise<void> => {
        for (const _each of ['drawn', 'drawn again']) {
            await view.shown();
            expect(Object.fromEntries(Object.keys(places).map(name => [name, corner(view, name)]))).toEqual(places);
            expect(Object.fromEntries(Object.keys(places).map(name => [name, view.record.positions.get(name)])), 'in the record').toEqual(places);
            expect(view.faults()).toEqual([]);
            // The edges end at their nodes, in the middle of a side.
            NAMES.slice(1).forEach((to, k) => {
                const line = view.lineFrom(`${NAMES[k]}_port_Out`);
                expect([line[0].y, line.at(-1)!.y], `${NAMES[k]} to ${to}`).toEqual([corner(view, NAMES[k]).y + 33.5, corner(view, to).y + 33.5]);
            });
        }
    };

    it('is drawn and saved where it was dropped, the routes asked for before it is drawn there', async () => {
        const view = await windowOn(documentOf());
        await view.edit(documentOf('last'), {}, AT, 'last');
        const before = view.drawn();
        await view.routesAfterADrop('last');
        expect(view.drawn(), 'the view as it is until then').toEqual(before);
        await expectDrawn(view, { start: corner(view, 'start'), last: AT });
    });

    it.each(['start', 'mark', 'then', 'scope:b'])('is where it was dropped when %s is dragged, twice, before it is drawn there', async dragged => {
        const view = await windowOn(documentOf());
        await view.edit(documentOf('last'), {}, AT, 'last');
        await view.routesAfterADrop('last');
        for (const by of [20, 30]) {
            await view.drag(dragged, 0, by);
            if (dragged !== 'scope:b') {
                await view.routesAfterADrop(dragged);
            }
            expect(view.record.positions.get('last'), 'in the record meanwhile').toEqual(AT);
        }
        await expectDrawn(view, { ...(dragged !== 'scope:b' && { [dragged]: corner(view, dragged) }), last: AT });
    });

    it.each([['only when both are written', false], ['as it was after the first of them too', true]])('is so with another dropped after it, the view drawn %s', async (_when, between) => {
        const view = await windowOn(documentOf());
        const start = corner(view, 'start');
        await view.edit(documentOf('last'), {}, AT, 'last');
        await view.drag('start', 0, 20);
        await view.edit(documentOf('last', 'then'), {}, THERE, 'then');
        await view.drag('start', 0, 20);
        if (between) {
            // A drawing asked for before the second was written.
            view.write(documentOf('last'));
            await view.shown();
            await view.drag('start', 0, 20);
            await view.drag('start', 0, -20);
            view.write(documentOf('last', 'then'));
        }
        await expectDrawn(view, { start: { ...start, y: start.y + 40 }, last: AT, then: THERE });
    });

    it('is dragged on once it is drawn there, and before', async () => {
        for (const drawn of [true, false]) {
            const view = await windowOn(documentOf());
            await view.edit(documentOf('last'), {}, AT, 'last');
            if (drawn) {
                await view.shown();
            }
            const to = { x: corner(view, 'last').x + 300, y: corner(view, 'last').y + 400 };
            await view.drag('last', 300, 400);
            await view.drag('start', 0, 20);
            await expectDrawn(view, { last: to });
        }
    });

    it('stays where it was dropped when a second drop of it is refused', async () => {
        const view = await windowOn(documentOf());
        await view.edit(documentOf('last'), {}, AT, 'last');
        await (await recordPlace(view.storage.modelState, view.storage.layoutPersistence, 'last', THERE))!.undo();
        await view.drag('start', 0, 20);
        await expectDrawn(view, { start: corner(view, 'start'), last: AT });
    });

    it.each([['drawn', true], ['not drawn yet', false]])('goes back with an undo of the edit, %s, and another node dragged at once', async (_when, drawn) => {
        const view = await windowOn(documentOf());
        const was = corner(view, 'last');
        await view.edit(documentOf('last'), {}, AT, 'last');
        if (drawn) {
            await view.shown();
        }
        await view.stack.undo();
        await view.drag('start', 0, 20);
        await expectDrawn(view, { start: corner(view, 'start'), last: was });
    });
});
