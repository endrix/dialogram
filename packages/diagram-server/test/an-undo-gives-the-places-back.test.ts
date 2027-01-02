/**
 * An undo gives back the places as they were before that one edit, and a redo
 * those after it, whatever was drawn in between: a redraw between two edits,
 * or between an edit and its undo, changes the layout of itself (a group gets
 * narrower, a node beside it moves), and that is no reason to keep what it
 * did, nor to refuse the undo. Each row runs the real handlers, in its order.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { boxOf, nodes } from './structure-frames-helpers';
import { versioned, windowOn } from './drawn-window';

const NAMES = ['start', 'mark', 'then', 'last', 'end'];

/** Three nodes in a row in a part of a group, but for those `outside` it. */
function documentOf(outside: readonly string[]): PyGraphDocument {
    const inside = ['mark', 'then', 'last'].filter(name => !outside.includes(name));
    return versioned({
        version: '1',
        graph: {
            id: 'g',
            edges: NAMES.slice(1).map((to, k) => ({ id: `${NAMES[k]}-${to}`, from: `${NAMES[k]}:Out`, to: `${to}:In`, scope: 'root' })),
            nodes: NAMES.map(id => ({
                id, kind: 'task', label: id, type: 'T', scope: inside.includes(id) ? 'b.then' : 'root',
                ports: [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }]
            })),
            subgraphs: [
                { id: 'root', kind: 'root' }, { id: 'b', kind: 'group', label: 'if x', parent: 'root', nodes: [], editTitle: 'x', column: true },
                { id: 'b.then', kind: 'group', label: 'then', parent: 'b', nodes: inside, accepts: true }
            ]
        }
    } as unknown as PyGraphDocument);
}

type Window = Awaited<ReturnType<typeof windowOn>>;
type Places = Record<string, { x: number; y: number }>;
const placesIn = (view: Window): Places => Object.fromEntries(nodes(view.root()).filter(({ id }) => NAMES.includes(id)).map(node => {
    const { x, y } = boxOf(node);
    return [node.id, { x, y }];
}));

describe('an undo and a redo', () => {
    it.each([
        // Two edits with no drawing between them.
        'drop mark, drop last, draw, undo',
        'drop mark, drop last, draw, undo, undo',
        'drop mark, draw, undo, drop last, undo',
        'drop mark, draw, undo, drop last, undo, drag start',
        'drop mark, drop last, draw, undo, drag start',
        'drop mark, undo, draw, redo, drop then, draw, undo',
        'drop then, drop last, undo, draw, undo, redo, redo',
        // A move made before the drawing of an edit, undone after it.
        'drop last, drag start, draw, undo',
        'drop last, drag start, draw, undo, undo',
        'drop last, drag start, draw, undo, undo, redo, redo',
        'drop last, drag last, draw, undo, draw, undo',
        'drop last, draw, drag last, undo, undo, redo, redo',
        'drag start, drop last, draw, undo, undo, redo'
    ])('give back the places of each edit: %s', async row => {
        const view = await windowOn(documentOf([]));
        const [block, routes] = [view.box('b'), JSON.stringify([...view.record.routes])];
        let now = { outside: [] as string[], places: placesIn(view) };
        const first = now;
        const [done, undone]: Array<typeof now>[] = [[], []];
        for (const step of row.split(', ')) {
            const [what, name] = step.split(' ');
            if (what === 'draw') {
                await view.shown();
            } else if (what === 'undo' || what === 'redo') {
                await view.stack[what]();
                expect(view.stack.takeRefusal(), step).toBeUndefined();
                const [from, to] = what === 'undo' ? [done, undone] : [undone, done];
                to.push(now);
                now = from.pop()!;
            } else {
                done.push(now);
                const at = what === 'drop' ? { x: 600 + 260 * now.outside.length, y: 1500 + 300 * now.outside.length } : { x: now.places[name].x + 10, y: now.places[name].y + 10 };
                now = { outside: what === 'drop' ? [...now.outside, name] : now.outside, places: { ...now.places, [name]: at } };
                if (what === 'drop') {
                    await view.edit(documentOf(now.outside), {}, at, name);
                } else {
                    // (By as much as it takes from where the view has it.)
                    const shown = placesIn(view)[name];
                    await view.drag(name, at.x - shown.x, at.y - shown.y);
                }
            }
        }
        for (const _each of ['drawn', 'drawn again']) {
            await view.shown();
            expect(placesIn(view)).toEqual(now.places);
            expect(Object.fromEntries(NAMES.map(name => [name, view.record.positions.get(name)])), 'in the record').toEqual(now.places);
            expect(view.faults()).toEqual([]);
        }
        if (now === first) {
            // All undone: the group and the routes are as they were too.
            expect(view.box('b')).toEqual(block);
            expect(JSON.stringify([...view.record.routes])).toEqual(routes);
        }
    });

    it.each(['undo', 'undo, undo', 'undo, redo'])('of a group moved after another was made before it, and took its id, move that group: %s', async row => {
        /** The groups are numbered by their order, as some producers do. */
        const numbered = (...titles: string[]): PyGraphDocument => versioned({
            version: '1',
            graph: {
                id: 'g', edges: [],
                nodes: [{ id: 'inside', kind: 'task', label: 'inside', type: 'T', scope: `b${titles.indexOf('old')}.then`, ports: [] }],
                subgraphs: [{ id: 'root', kind: 'root' }, ...titles.flatMap((title, k) => [
                    { id: `b${k}`, kind: 'group', label: `if ${title}`, parent: 'root', nodes: [], editTitle: title, column: true },
                    { id: `b${k}.then`, kind: 'group', label: 'then', parent: `b${k}`, nodes: title === 'old' ? ['inside'] : [], accepts: true }
                ])]
            }
        } as unknown as PyGraphDocument);
        const view = await windowOn(numbered('old'));
        const was = view.box('b0');
        await view.edit(numbered('new', 'old'), { scope: 'b0', renamedScopes: { b0: 'b1', 'b0.then': 'b1.then' } }, { x: 900, y: 900 });
        const block = nodes(view.root()).find(node => node.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === 'b0')!;
        await view.drag(block.id, 40, 30);
        await view.shown();
        for (const step of row.split(', ') as Array<'undo' | 'redo'>) {
            await view.stack[step]();
            expect(view.stack.takeRefusal()).toBeUndefined();
        }
        await view.shown();
        const moved = row.endsWith('redo') ? { x: was.x + 40, y: was.y + 30 } : { x: was.x, y: was.y };
        if (row === 'undo, undo') {
            expect(view.box('b0')).toEqual(was);
        } else {
            expect(view.box('b0')).toMatchObject({ x: 900, y: 900 });
            expect(view.box('b1')).toMatchObject(moved);
        }
        expect(view.faults()).toEqual([]);
    });

    it('say nothing of a moved node that is not there any more, and go on to the edit before', async () => {
        const view = await windowOn(documentOf([]));
        const was = placesIn(view);
        await view.edit(documentOf(['last']), {}, { x: 600, y: 1500 }, 'last');
        await view.drag('last', 30, 30);
        await view.drag('mark', 0, 40);
        // Taken out by hand, and written again.
        const without = documentOf(['last']);
        view.write(versioned({ ...without, graph: { ...without.graph, nodes: without.graph.nodes.filter(({ id }) => id !== 'mark'), edges: [] } }));
        await view.shown();
        view.write(documentOf(['last']));
        for (const _each of ['mark', 'last', 'the drop']) {
            await view.stack.undo();
            expect(view.stack.takeRefusal()).toBeUndefined();
        }
        await view.shown();
        expect(placesIn(view)).toEqual(was);
    });
});
