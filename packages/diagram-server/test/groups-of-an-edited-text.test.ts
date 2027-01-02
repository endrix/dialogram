/**
 * The source of an open diagram edited as a text: the groups put in another
 * order, one taken out, one put in the place of another. Each group is known
 * again by its title and what it holds, whatever id its producer gives it now,
 * so that none moves and nothing in one does; and the text put back, the
 * drawing is what it was. And an edit of the diagram whose source does not
 * build at once. The whole way: the diagram opened from its record, measured
 * and routed after each change of the text.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { windowOn } from './drawn-window';
import { boxOf, nodes, type Box } from './structure-frames-helpers';

/** A choice of the source, and what its two parts hold. */
interface Choice { title: string; then?: string[]; else?: string[] }
type Window = Awaited<ReturnType<typeof windowOn>>;

/** The document of `choices`; their ids are numbered from the top, or each choice has one of its own. */
function documentOf(choices: readonly Choice[], numbered: boolean): PyGraphDocument {
    const ports = (id: string): object[] => [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }];
    const list: object[] = ['start', 'end'].map(id => ({ id, kind: 'task', label: id, type: 'T', scope: 'root', ports: ports(id) }));
    const edges: object[] = [];
    const subgraphs: object[] = [{ id: 'root', kind: 'root' }];
    choices.forEach((choice, k) => {
        const id = numbered ? `block:${k + 1}` : `of ${choice.title}`;
        subgraphs.push({ id, kind: 'group', label: choice.title, parent: 'root', nodes: [], editTitle: 'x', column: true });
        for (const part of ['then', 'else'] as const) {
            const names = choice[part] ?? [];
            subgraphs.push({ id: `${id}.${part}`, kind: 'group', label: part, parent: id, nodes: names, accepts: true });
            for (const name of names) {
                list.push({ id: name, kind: 'task', label: name, type: 'T', scope: `${id}.${part}`, ports: ports(name) });
                edges.push(...[['start', name], [name, 'end']].map(([from, to]) => ({ id: `${from}-${to}`, from: `${from}:Out`, to: `${to}:In`, scope: 'root' })));
            }
        }
    });
    return { version: '1', graph: { id: 'g', meta: { incremental: true }, nodes: list, edges, subgraphs } } as unknown as PyGraphDocument;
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
        expect(places(view)).toEqual(alsoIn(before, places(view)));
        expect(await view.shown(), 'drawn again').toEqual(after);
        for (const node of nodes(view.root())) {
            expect(view.record.positions.get(nodeLayoutKeyOf(node)!), `${node.id}, in the record`).toEqual({ x: boxOf(node).x, y: boxOf(node).y });
        }
        view.write(documentOf([A, B, C], numbered));
        const back = await view.shown();
        expect(places(view)).toEqual(before);
        if (written.length === 3) {
            expect(back, 'the edges too').toEqual(drawn);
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
        const kept = ['start', 'end', 'if b', 'if b: then', 'b1', 'if c', 'if c: else', 'c1', 'c2', 'c3', 'if a'];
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
            [[B, E], [b, last]], [[E, B, E], [first, b, last]]
        ] as const) {
            view.write(documentOf(written, true));
            await view.shown();
            expect(placesOf(view)).toEqual(expected);
        }
    });
});
