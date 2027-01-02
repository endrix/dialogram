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
import { nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { placeKeyIn } from '../src/server/nodes-of-one-name';
import { boxOf, index, nodes } from './structure-frames-helpers';
import { versioned, windowOn } from './drawn-window';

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

    it.each([['last', 'mark'], ['mark', 'last'], ['last', 'then'], ['then', 'mark']])('leaves a frame as large as if it was drawn in between, with another dropped after it: %s, then %s', async (first, second) => {
        const sizes: unknown[] = [];
        for (const between of [true, false]) {
            const view = await windowOn(versioned(documentOf()));
            const was = view.box('b');
            await view.edit(versioned(documentOf(first)), {}, AT, first);
            if (between) {
                await view.shown();
            }
            await view.edit(versioned(documentOf(first, second)), {}, THERE, second);
            for (const _each of ['drawn', 'opened again']) {
                await view.shown();
                sizes.push([view.box('b.then'), view.box('b')]);
            }
            // It ends beside the node that is left, and not as far from it as that is from its left line.
            const left = view.box(['mark', 'then', 'last'].find(name => name !== first && name !== second)!);
            const room = view.box('b').x + view.box('b').width - left.x - left.width;
            expect(room).toBeGreaterThan(0);
            expect(room).toBeLessThan(60);
            expect(view.box('b').x).toBe(was.x);
        }
        expect(sizes).toEqual(sizes.map(() => sizes[0]));
    });

    /** What the view is sent shows each of `places`, the edges at it ending there, and everything else as the model has it. */
    const expectSent = async (view: Window, places: Record<string, Point>): Promise<void> => {
        const was = JSON.stringify(view.drawn());
        const sent = await view.sent();
        const shown = (root: any): Record<string, unknown> => Object.fromEntries(nodes(root).map(node => [node.id, boxOf(node)]));
        const size = { width: 140, height: 74 };
        expect(shown(sent)).toEqual({ ...shown(view.root()), ...Object.fromEntries(Object.entries(places).map(([name, at]) => [name, { ...at, ...size }])) });
        for (const edge of [...index(sent).values()].filter(element => element.sourceId)) {
            const [from, to] = [edge.sourceId, edge.targetId].map(port => places[/^(.+)_port_/.exec(port)?.[1] ?? '']);
            const [first, last] = [edge.routingPoints[0], edge.routingPoints.at(-1)];
            if (from) {
                expect(first.y, edge.id).toBe(from.y + 33.5);
                expect(Math.abs(first.x - from.x - size.width), edge.id).toBeLessThan(6);
            }
            if (to) {
                expect(last.y, edge.id).toBe(to.y + 33.5);
                expect(Math.abs(last.x - to.x), edge.id).toBeLessThan(6);
            }
            if (from || to) {
                edge.routingPoints.slice(1).forEach((point: Point, k: number) => {
                    const before = edge.routingPoints[k];
                    expect(Math.min(Math.abs(point.x - before.x), Math.abs(point.y - before.y)), `${edge.id} is square`).toBeLessThanOrEqual(0.5);
                });
            }
        }
        expect(JSON.stringify(view.drawn()), 'the model itself').toBe(was);
    };

    it.each([['last', 'then'], ['then', 'last']])('is shown where it was dropped in every model sent before it is drawn there: %s, then %s', async (first, second) => {
        const view = await windowOn(documentOf());
        await view.edit(documentOf(first), {}, AT, first);
        await view.drag('mark', 0, 20);
        await expectSent(view, { [first]: AT });
        await view.routesAfterADrop('mark');
        await expectSent(view, { [first]: AT });
        await view.edit(documentOf('last', 'then'), {}, THERE, second);
        await view.drag('start', 0, 20);
        await expectSent(view, { [first]: AT, [second]: THERE });
        await view.routesAfterADrop('start');
        await expectSent(view, { [first]: AT, [second]: THERE });
        // Drawn as it was after the first of them, and the second waits still.
        view.write(documentOf(first));
        await view.shown();
        await expectSent(view, { [second]: THERE });
        view.write(documentOf('last', 'then'));
        await expectDrawn(view, { [first]: AT, [second]: THERE });
        await expectSent(view, {});
    });

    it('is shown there when it has the name of another, which stays', async () => {
        /** With a node named as `last` is in the other part, or outside. */
        const withTwin = (outside: boolean): PyGraphDocument => {
            const document: any = documentOf();
            document.graph.nodes.push({ id: 'twin', kind: 'task', label: 'last', type: 'T', scope: outside ? 'root' : 'b.else', ports: [] });
            document.graph.subgraphs.push({ id: 'b.else', kind: 'group', label: 'else', parent: 'b', nodes: outside ? [] : ['twin'], accepts: true });
            return document;
        };
        const view = await windowOn(withTwin(false));
        const key = nodeLayoutKeyOf(view.nodes().find(({ id }) => id === 'twin')!)!;
        const last = corner(view, 'last');
        await view.edit(withTwin(true), {}, AT, placeKeyIn(view.root(), '', 'last', key), key);
        await view.drag('start', 0, 20);
        await expectSent(view, { twin: AT });
        await expectDrawn(view, { last });
        expect(corner(view, 'twin')).toEqual(AT);
        await expectSent(view, {});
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

    it.each([
        ['near its group', { x: 500, y: 260 }], ['right of it, past the next node', { x: 1100, y: 500 }], ['under it', { x: 600, y: 900 }]
    ])('is moved a little before it is drawn there, and nothing else with it: dropped %s', async (_where, at) => {
        const view = await windowOn(documentOf());
        const was = Object.fromEntries(NAMES.map(name => [name, corner(view, name)]));
        const further = { x: at.x + 10, y: at.y + 10 };
        await view.edit(documentOf('last'), {}, at, 'last');
        await view.drag('last', further.x - was.last.x, further.y - was.last.y);
        await expectSent(view, { last: further });
        expect(view.record.positions.get('last'), 'in the record').toEqual(further);
        // Undone, it is where it was dropped, and made again, where it was moved to.
        await view.stack.undo();
        await expectSent(view, { last: at });
        expect(view.record.positions.get('last'), 'in the record, undone').toEqual(at);
        await view.stack.redo();
        await expectDrawn(view, { ...was, last: further });
    });

    it.each([
        ['at once', false, false], ['after a text that does not build', true, false], ['with a drawing of the text before the drop in between', false, true]
    ])('is in its group again when the file is put back by hand before it is drawn outside: %s', async (_when, failed, late) => {
        const view = await windowOn(versioned(documentOf()));
        const was = Object.fromEntries(NAMES.map(name => [name, corner(view, name)]));
        // A drawing asked for before the drop is written, and drawn after it.
        let answer = (): void => undefined;
        const answered = new Promise<void>(resolve => { answer = resolve; });
        const source = view.storage.injectedModelSource;
        const { getGraph } = source;
        source.getGraph = async () => { const read = await getGraph(); await answered; return read; };
        const drawn = late ? view.shown() : undefined;
        source.getGraph = getGraph;
        await view.edit(versioned(documentOf('last')), {}, AT, 'last');
        answer();
        await drawn;
        await expectSent(view, { last: AT });
        if (failed) {
            await view.failed();
            await expectSent(view, { last: AT });
        }
        view.write(versioned(documentOf()));
        await expectDrawn(view, was);
        await expectSent(view, {});
        // Nothing of the drop is left: a node of the name outside is put beside its neighbours, as any new one.
        view.write(versioned(documentOf('last')));
        await view.shown();
        expect(corner(view, 'last')).not.toEqual(AT);
        expect(view.faults()).toEqual([]);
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
