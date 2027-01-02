/**
 * The source of an open diagram edited as a text: the groups put in another
 * order, one taken out, one put in the place of another. Each group is known
 * again by its title and what it holds, whatever id its producer gives it now,
 * so that none moves and nothing in one does. What is new in the text, or put
 * back into it, goes beside the rest, which is never laid out again for it.
 * And an edit of the diagram whose source does not build at once. The whole
 * way: the diagram opened from its record, measured and routed after each
 * change of the text.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { versioned, windowOn } from './drawn-window';
import { boxOf, nodes, type Box } from './structure-frames-helpers';

/** A choice of the source, what its two parts hold, and whether each node in one feeds the next. One without a title is none: its nodes are on the diagram itself. */
interface Choice { title: string; then?: string[]; else?: string[]; chain?: boolean }
type Window = Awaited<ReturnType<typeof windowOn>>;

/** The document of `choices`; their ids are numbered from the top, or each choice has one of its own. A name after a dot is the node's, and its id the whole. */
function documentOf(choices: readonly Choice[], numbered: boolean, grows = true): PyGraphDocument {
    const ports = (id: string): object[] => [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }];
    const list: object[] = ['start', 'end'].map(id => ({ id, kind: 'task', label: id, type: 'T', scope: 'root', ports: ports(id) }));
    const edges: object[] = [];
    const subgraphs: object[] = [{ id: 'root', kind: 'root' }];
    choices.forEach(choice => {
        const id = numbered ? `block:${subgraphs.filter(({ editTitle }: any) => editTitle).length + 1}` : `of ${choice.title}`;
        if (choice.title) {
            subgraphs.push({ id, kind: 'group', label: choice.title, parent: 'root', nodes: [], editTitle: 'x', column: true });
        }
        for (const part of ['then', 'else'] as const) {
            const names = choice[part] ?? [];
            if (choice.title) {
                subgraphs.push({ id: `${id}.${part}`, kind: 'group', label: part, parent: id, nodes: names, accepts: true });
            }
            for (const [n, name] of names.entries()) {
                list.push({ id: name, kind: 'task', label: name.split('.').pop(), type: 'T', scope: choice.title ? `${id}.${part}` : 'root', ports: ports(name) });
                const [from, to] = choice.chain ? [names[n - 1] ?? 'start', names[n + 1] ?? 'end'] : ['start', 'end'];
                edges.push(...(choice.chain && to !== 'end' ? [[from, name]] : [[from, name], [name, to]]).map(([from, to]) => ({ id: `${from}-${to}`, from: `${from}:Out`, to: `${to}:In`, scope: 'root' })));
            }
        }
    });
    return { version: '1', graph: { id: 'g', meta: { incremental: grows }, nodes: list, edges, subgraphs } } as unknown as PyGraphDocument;
}

/** The frames of `view` by their titles, a part's after its choice's, and its nodes by their names: where each is drawn, and how large. */
function places(view: Window): Record<string, Box> {
    const titleOf = (node: any): string => [
        ...(node.parent?.args?.[WorkflowDiagramMetadata.GROUP_LABEL] ? [titleOf(node.parent)] : []),
        node.args?.[WorkflowDiagramMetadata.GROUP_LABEL] ?? node.id
    ].join(': ');
    return Object.fromEntries(nodes(view.root()).map(node => [node.type === 'node:group' ? titleOf(node) : node.id, boxOf(node)]));
}

/** What is in both, as `one` has it. */
const alsoIn = <T>(one: Record<string, T>, other: Record<string, unknown>): Record<string, T> =>
    Object.fromEntries(Object.entries(one).filter(([name]) => name in other));

const A: Choice = { title: 'if a', then: ['a1', 'a2'], else: ['a3'] };
const B: Choice = { title: 'if b', then: ['b1'] };
const C: Choice = { title: 'if c', else: ['c1', 'c2', 'c3'] };
const D: Choice = { title: 'if d', then: ['d1'] };
/** One with nothing in it. */
const E: Choice = { title: 'if e' };

describe.each([['numbered from the top', true], ['of their own', false]])('the groups of a text edited by hand, their ids %s', (_name, numbered) => {
    /** The choices far apart, as a person has put them: no frame is round its members and no more. */
    const open = async (choices: readonly Choice[]): Promise<Window> => {
        const view = await windowOn(documentOf(choices, numbered));
        for (const [name, by] of [['a1', 60], ['b1', 90], ['c2', 120]] as const) {
            await view.drag(name, by, 0);
        }
        await view.shown();
        return view;
    };

    it.each([
        ['the first put last', [B, C, A]], ['turned round', [C, B, A]], ['two changed about', [B, A, C]],
        ['one taken out', [B, C]], ['two taken out', [C]]
    ])('stay, and come back with the text: %s', async (_edit, written) => {
        const view = await open([A, B, C]);
        const [before, drawn] = [places(view), view.drawn()];
        view.write(documentOf(written, numbered));
        const after = await view.shown();
        const left = places(view);
        expect(left).toEqual(alsoIn(before, left));
        expect(await view.shown(), 'drawn again').toEqual(after);
        for (const node of nodes(view.root())) {
            expect(view.record.positions.get(nodeLayoutKeyOf(node)!), `${node.id}, in the record`).toEqual({ x: boxOf(node).x, y: boxOf(node).y });
        }
        view.write(documentOf([A, B, C], numbered));
        const back = await view.shown();
        if (written.length === 3) {
            expect(places(view)).toEqual(before);
            expect(back, 'the edges too').toEqual(drawn);
        } else {
            expect(alsoIn(places(view), left)).toEqual(left);
        }
    });

    /** `written` with the node `a1` in it, which was in the first. */
    const into = (written: Choice): Choice[] => [{ ...A, then: ['a2'] }, B, ...(written.title ? [] : [C]), written];
    it.each([
        ['into another of them', into({ ...C, else: [...C.else!, 'a1'] }), 'if c: else'],
        ['out of them', into({ title: '', then: ['a1'] }), undefined]
    ])('stay where a line is moved %s, whose node is put beside its new neighbours, at once and by way of a text without it', async (_where, written, part) => {
        for (const between of [false, true]) {
            const view = await open([A, B, C]);
            const before = places(view);
            if (between) {
                view.write(documentOf([{ ...A, then: ['a2'] }, B, C], numbered));
                await view.shown();
            }
            view.write(documentOf(written, numbered));
            const after = await view.shown();
            const now = places(view);
            const at = ({ x, y }: Box): object => ({ x, y });
            const others = Object.keys(before).filter(name => name !== 'a1');
            expect(Object.fromEntries(others.map(name => [name, at(now[name])]))).toEqual(Object.fromEntries(others.map(name => [name, at(before[name])])));
            if (part) {
                // Under the last of them.
                expect(now[part].height).toBeLessThan(before[part].height + 100);
                expect(now.a1.y).toBeGreaterThan(now.c3.y);
            }
            expect(view.faults()).toEqual([]);
            expect(view.record.positions.get('a1'), 'in the record').toEqual(at(now.a1));
            expect(await view.shown(), 'drawn again').toEqual(after);
        }
    });

    it('stay where a node is dropped into one of them and the text then has it in another: the drop is no place there', async () => {
        const write = (...choices: Choice[]): PyGraphDocument => versioned(documentOf(choices, numbered));
        const view = await windowOn(write(A, B, C));
        const before = places(view);
        const without = { ...A, then: ['a2'] };
        await view.edit(write(without, { ...B, then: ['b1', 'a1'] }, C), {}, { x: before.b1.x, y: before.b1.y + 100 }, 'a1');
        view.write(write(without, B, { ...C, else: [...C.else!, 'a1'] }));
        await view.shown();
        const now = places(view);
        expect(['a2', 'a3', 'b1', 'c1', 'c2', 'c3'].map(name => now[name])).toEqual(['a2', 'a3', 'b1', 'c1', 'c2', 'c3'].map(name => before[name]));
        expect(now.a1.y).toBeGreaterThan(now.c3.y);
        expect(view.faults()).toEqual([]);
    });

    it('stay where one is made between them and the file is put back by hand before it is drawn', async () => {
        const write = (...choices: Choice[]): PyGraphDocument => versioned(documentOf(choices, numbered));
        const view = await windowOn(write(A, B, C));
        const [before, was] = [await view.shown(), places(view)];
        const id = (k: number): string => `block:${k}`;
        const renamedScopes = Object.fromEntries([3, 2].flatMap(k => ['', '.then', '.else'].map(part => [id(k) + part, id(k + 1) + part])));
        await view.edit(write(A, E, B, C), numbered ? { scope: id(2), renamedScopes } : { scope: 'of if e' }, { x: 900, y: 700 });
        view.write(write(A, B, C));
        expect(await view.shown()).toEqual(before);
        expect(view.record.positions.has(NEW_GROUP_PLACE_KEY), 'no place is left for the next').toBe(false);
        // And one made now goes where it is asked for.
        await view.edit(write(A, E, B, C), numbered ? { scope: id(2), renamedScopes } : { scope: 'of if e' }, { x: 900, y: 700 });
        await view.shown();
        expect(places(view)['if e']).toMatchObject({ x: 900, y: 700 });
        expect(alsoIn(places(view), was)).toEqual(was);
    });

    it('go round nodes where these are, and leave them there when they are gone', async () => {
        const view = await open([A, B, C]);
        const before = places(view);
        for (const written of [[{ ...A, title: '' }, B, C], [A, B, C]]) {
            view.write(documentOf(written, numbered));
            await view.shown();
            const held = { start: 0, a1: 0, a2: 0, a3: 0, b1: 0, c1: 0 };
            expect(alsoIn(places(view), held)).toEqual(alsoIn(before, held));
        }
    });

    it('stay where one is put in for another, in one go', async () => {
        const view = await open([A, B, C]);
        const before = places(view);
        view.write(documentOf([B, C, D], numbered));
        await view.shown();
        expect(Object.keys(places(view))).toContain('if d: then');
        expect(alsoIn(places(view), before)).toEqual(alsoIn(before, places(view)));
        view.write(documentOf([A, B, C], numbered));
        await view.shown();
        const kept = ['start', 'end', 'if b', 'if b: then', 'b1', 'if c', 'if c: else', 'c1', 'c2', 'c3'];
        expect(kept.map(name => ({ name, x: places(view)[name].x, y: places(view)[name].y })))
            .toEqual(kept.map(name => ({ name, x: before[name].x, y: before[name].y })));
    });

    it.each([['after them', [A, B, C, D]], ['before them', [D, A, B, C]]])('stay where one is put in %s, which is drawn clear of them', async (_where, written) => {
        const view = await open([A, B, C]);
        const before = places(view);
        view.write(documentOf(written, numbered));
        await view.shown();
        expect(alsoIn(places(view), before)).toEqual(before);
        expect(Object.keys(places(view))).toContain('if d: then');
        expect(view.faults()).toEqual([]);
    });

    it('stay where the text says something else of one of them too: another title, another node', async () => {
        for (const changed of [{ ...B, title: 'if b > 0' }, { ...B, then: [] }, { ...C, else: ['c1', 'c2'] }]) {
            const view = await open([A, B, C]);
            const before = places(view);
            view.write(documentOf([changed.title === 'if c' ? B : C, changed, A], numbered));
            await view.shown();
            const now = places(view);
            const rest = alsoIn(before, now);
            expect(Object.fromEntries(Object.entries(now).filter(([name]) => name in rest && !name.startsWith(changed.title))))
                .toEqual(Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith(changed.title))));
        }
    });
});

describe('a source that does not build at first, after an edit of the diagram', () => {
    const E: Choice = { title: 'if x' };
    const edits: Array<[string, Choice[], Choice[], object, { x: number; y: number }?]> = [
        // Of two drawn the same, only the answer says which is gone.
        ['one of two drawn the same taken out', [E, E, B], [E, B], { renamedScopes: { 'block:2': 'block:1', 'block:2.then': 'block:1.then', 'block:2.else': 'block:1.else', 'block:3': 'block:2', 'block:3.then': 'block:2.then', 'block:3.else': 'block:2.else' } }],
        ['a title and what it holds written anew', [A, B], [D, A, B], { scope: 'block:1', renamedScopes: { 'block:1': 'block:2', 'block:1.then': 'block:2.then', 'block:1.else': 'block:2.else', 'block:2': 'block:3', 'block:2.then': 'block:3.then', 'block:2.else': 'block:3.else' } }],
        ['a group made where the palette was clicked', [A, B], [E, A, B], { scope: 'block:1' }, { x: 900, y: 700 }]
    ];
    it.each(edits)('is drawn as if it had built: %s', async (_edit, before, after, answer, at) => {
        const drawings = async (fails: boolean): Promise<unknown[]> => {
            const view = await windowOn(documentOf(before, true));
            const first = nodes(view.root()).find(node => node.type === 'node:group')!;
            await view.drag(first.id, 700, 500);
            const all: unknown[] = [await view.shown()];
            for (const step of [() => view.edit(documentOf(after, true), answer, at), () => view.stack.undo(), () => view.stack.redo()]) {
                await step();
                if (fails) {
                    const [was, saved] = [all[all.length - 1], JSON.stringify([[...view.record.positions], [...view.record.routes]])];
                    expect(await view.failed(), 'the one before is kept').toEqual(was);
                    expect(await view.failed(), 'and at the next failure').toEqual(was);
                    expect(JSON.stringify([[...view.record.positions], [...view.record.routes]]), 'nothing is saved').toBe(saved);
                }
                all.push(await view.shown());
            }
            return all;
        };
        expect(await drawings(true)).toEqual(await drawings(false));
    });

    it('keeps a frame where it is dragged meanwhile', async () => {
        const [, before, after, answer] = edits[1];
        const view = await windowOn(documentOf(before, true));
        await view.edit(documentOf(after, true), answer);
        await view.failed();
        await view.drag(nodes(view.root()).find(node => node.type === 'node:group')!.id, 700, 500);
        const dragged = places(view);
        await view.shown();
        expect(alsoIn(places(view), dragged)).toEqual(dragged);
    });
});

describe('groups drawn the same', () => {
    const E: Choice = { title: 'if x' };
    const placesOf = (view: Window): Array<[string, number, number]> => nodes(view.root())
        .filter(node => node.type === 'node:group' && (node.parent as any)?.type !== 'node:group')
        .map(node => [String((node.args as any)[WorkflowDiagramMetadata.GROUP_LABEL]), boxOf(node).x, boxOf(node).y]);

    it('keep the places they have, in their order, and one of fewer is not taken for another', async () => {
        const view = await windowOn(documentOf([E, B, E], true));
        const [first, b, last] = placesOf(view);
        for (const [written, expected] of [
            [[B, E, E], [b, first, last]], [[E, B, E], [first, b, last]],
            // The one after `b`.
            [[B, E], [b, last]]
        ] as const) {
            view.write(documentOf(written, true));
            await view.shown();
            expect(placesOf(view)).toEqual(expected);
        }
        view.write(documentOf([E, B, E], true));
        await view.shown();
        expect(placesOf(view).slice(1)).toEqual([b, last]);
        expect(view.faults()).toEqual([]);
    });
});

const titlesOf = (choices: readonly Choice[]): string => choices.map(({ title }) => title.slice(3)).join('');

/** Every order of `all`. */
function ordersOf<T>(all: readonly T[]): T[][] {
    return all.length < 2 ? [[...all]] : all.flatMap(one => ordersOf(all.filter(other => other !== one)).map(rest => [one, ...rest]));
}

/** What `view` has of what `before` had is where it was, and nothing lies over anything. */
function expectStill(view: Window, before: Record<string, Box>, said: string): void {
    const corners = (boxes: Record<string, Box>): unknown => Object.fromEntries(Object.entries(boxes).map(([name, { x, y }]) => [name, [x, y]]));
    const now = places(view);
    expect(corners(alsoIn(now, before)), said).toEqual(corners(alsoIn(before, now)));
    expect(view.faults().filter(fault => fault.includes(' over ')), said).toEqual([]);
}

/** The record as a save of the whole layout leaves it: with what is drawn, and no more. */
function save(view: Window): void {
    const drawn = new Set(nodes(view.root()).map(node => nodeLayoutKeyOf(node)));
    [...view.record.positions.keys()].filter(key => !drawn.has(key)).forEach(key => view.record.positions.delete(key));
}

// `shown` fails where the whole diagram is laid out again.
describe.each([['numbered from the top', true], ['of their own', false]])('groups cut out and put in again, their ids %s', (_name, numbered) => {
    const all = [A, E, B, C];
    const open = async (): Promise<Window> => {
        const view = await windowOn(documentOf(all, numbered, false));
        // (As a person has put it: a diagram laid out again has it elsewhere.)
        await view.drag('start', -300, 0);
        await view.shown();
        return view;
    };
    const draw = async (view: Window, choices: readonly Choice[], said: string): Promise<void> => {
        const before = places(view);
        view.write(documentOf(choices, numbered, false));
        await view.shown();
        expectStill(view, before, said);
    };

    const cuts = [[A], [E], [B], [C], [A, E], [A, B], [E, B], [E, C], [B, C], all];
    it.each(cuts.map((cut, k) => [titlesOf(cut), cut, k] as const))('leave the rest where it is: %s, put in again in another order, at once and one after another', async (_cut, cut, k) => {
        const view = await open();
        const first = places(view);
        const left = all.filter(one => !cut.includes(one));
        for (const order of ordersOf(all).filter((_order, n) => n % 3 === k % 3)) {
            const said = `${titlesOf(all)} > ${titlesOf(left)} > ${titlesOf(order)}`;
            await draw(view, left, said);
            await draw(view, order, said);
            await draw(view, left, said);
            await draw(view, order.filter(one => left.includes(one) || one === cut[0]), `${said}, the first of them`);
            await draw(view, order, `${said}, the rest`);
            if (!numbered) {
                // Its id says which it was: it is where it was.
                expectStill(view, first, said);
            }
        }
    });

    it('leave the rest where it is where the record was saved meanwhile, and lost what was in them', async () => {
        for (const cut of [A, E, B, C]) {
            const view = await open();
            await draw(view, all.filter(one => one !== cut), `without ${cut.title}`);
            save(view);
            await draw(view, all, `with ${cut.title}`);
        }
    });
});

describe('a node without a place, where groups are edited', () => {
    const turns: Choice = { title: 'for x', then: ['mark', 'mark_1'] };

    it.each([['beside the one that feeds it', true], ['under the others of its frame', false]])('goes %s, and nothing that has a place moves: a turn of a loop that a fault in the source took', async (_where, chain) => {
        const loop = { ...turns, chain };
        const view = await windowOn(documentOf([A, loop, C], true, false));
        await view.drag('start', -300, 0);
        await view.shown();
        const first = places(view);
        for (const written of [{ ...loop, then: ['mark'] }, loop]) {
            const before = places(view);
            view.write(documentOf([A, written, C], true, false));
            await view.shown();
            save(view);
            expectStill(view, before, written.then.join());
        }
        if (chain) {
            expectStill(view, first, 'as it was');
        } else {
            expect(places(view).mark_1.y).toBeGreaterThan(places(view).mark.y);
        }
    });

    it('goes under the others of its frame: a node made in a loop that is drawn twice', async () => {
        const view = await windowOn(documentOf([A, { ...turns, then: [] }, C], true, false));
        await view.drag('start', -300, 0);
        await view.shown();
        const before = places(view);
        const at = { x: before['for x: then'].x + 30, y: before['for x: then'].y + 50 };
        await view.edit(documentOf([A, turns, C], true, false), {}, at, 'mark');
        await view.shown();
        // (The other part of its own frame makes room for it.)
        expectStill(view, { ...before, 'for x: else': places(view)['for x: else'] }, 'made');
        expect(places(view).mark).toMatchObject(at);
        expect(places(view).mark_1.y).toBeGreaterThan(places(view).mark.y);
    });

    it.each([['with nodes', C], ['with nothing in it', E]])('waits for its place through a drawing that is not measured yet, and a group too: one %s', async (_what, made) => {
        const view = await windowOn(documentOf([A, B], true, false));
        await view.drag('start', -300, 0);
        await view.shown();
        const before = places(view);
        view.write(documentOf([made, A, B], true, false));
        await view.storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');
        await view.shown();
        expectStill(view, before, 'drawn twice');
        const { x, y, width, height } = places(view)[made.title];
        expect(Object.values(before).filter(each => each.x < x + width && x < each.x + each.width && each.y < y + height && y < each.y + each.height), 'under it').toEqual([]);
    });

    it('beside one of its name keeps its own place, whatever group is gone', async () => {
        const [P, Q, R]: Choice[] = [{ title: 'if p', then: ['p.same', 'p1'] }, { title: 'if q', then: ['q1'], else: ['q.same'] }, { title: 'if r', then: ['r.same'] }];
        const view = await windowOn(documentOf([P, Q, R], true));
        for (const written of [[P, R], [R], [Q, R], [R, Q, P]]) {
            const { 'if r': { x, y, height }, 'if r: then': { height: part } } = places(view);
            view.write(documentOf(written, true));
            await view.shown();
            expect(places(view), titlesOf(written)).toMatchObject({ 'if r': { x, y, height }, 'if r: then': { height: part } });
        }
    });
});
