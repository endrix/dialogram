/**
 * A part its producer adds to a block of the source, or takes out of it, by an
 * edit of the frame's own menu: no one has clicked where it goes, and the
 * answer names it and the new id of each part below it. The new one is drawn
 * in its turn, the others keep what they hold, and undo gives back the drawing
 * there was. The whole way, as an editor does it; a diagram laid out again
 * whole fails here.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramConstants } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { placeForPart } from '../src/server/group-geometry';
import { windowOn } from './drawn-window';
import { nodes } from './structure-frames-helpers';

/** A block whose parts hold the nodes named, its parts numbered from the top; `start` feeds each node. */
function documentOf(...parts: string[][]): PyGraphDocument {
    const node = (id: string, scope: string): object => ({
        id, kind: 'task', label: id, type: 'T', scope,
        ports: [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }]
    });
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: [node('start', 'root'), ...parts.flatMap((names, k) => names.map(name => node(name, `block:1.${k}`)))],
            edges: parts.flat().map(name => ({ id: `start-${name}`, from: 'start:Out', to: `${name}:In`, scope: 'root' })),
            subgraphs: [
                { id: 'root', kind: 'root' },
                { id: 'block:1', kind: 'group', label: 'when a', parent: 'root', nodes: [], column: true, edits: [{ id: 'add-side', label: 'Add a side' }] },
                ...parts.map((names, k) => ({ id: `block:1.${k}`, kind: 'group', label: names.join(' ') || 'new', parent: 'block:1', nodes: names, accepts: true }))
            ]
        }
    } as unknown as PyGraphDocument;
}

describe('an edit of a block’s own menu', () => {
    it.each([
        ['adds a part between two', [['a', 'b'], ['c']], [['a', 'b'], [], ['c']], { scope: 'block:1.1', renamedScopes: { 'block:1.1': 'block:1.2' } }],
        ['adds a part after the others', [['a', 'b'], ['c']], [['a', 'b'], ['c'], []], { scope: 'block:1.2' }],
        ['adds a part under an empty one', [[]], [[], []], { scope: 'block:1.1' }],
        ['takes the last part out', [['a', 'b'], ['c']], [['a', 'b']], {}]
    ])('%s, and the rest stays as it is', async (_name, was, written, answer) => {
        const view = await windowOn(documentOf(...was));
        const before = await view.shown();
        /** Where a node is in its part. */
        const inPart = (name: string): object => ({ ...nodes(view.root()).find(node => node.id === name)!.position });
        const held = was.flat().filter(name => written.flat().includes(name));
        const places = held.map(inPart);
        const [first, block] = [view.box('block:1.0'), view.box('block:1')];
        const frame = nodes(view.root()).find(node => node.id === 'block:1' || (node.args as any)?.['wf:scopeId'] === 'block:1')!;

        await view.edit(documentOf(...written), answer, placeForPart(frame));
        const after = await view.shown();

        expect(view.faults()).toEqual([]);
        expect([view.box('block:1').x, view.box('block:1').y]).toEqual([block.x, block.y]);
        const parts = written.map((_names, k) => view.box(`block:1.${k}`));
        expect(parts[0]).toMatchObject({ x: first.x, y: first.y, height: first.height });
        parts.slice(1).forEach((part, k) => {
            expect(part).toMatchObject({ x: first.x, width: first.width });
            // (On a whole pixel.)
            expect(part.y).toBe(Math.ceil(parts[k].y + parts[k].height + WorkflowDiagramConstants.GROUP_PARTS_GAP_PX));
        });
        expect(held.map(inPart)).toEqual(places);
        expect(view.record.positions.has(NEW_GROUP_PLACE_KEY), 'no place is left for the next group').toBe(false);

        await view.stack.undo();
        expect(await view.shown()).toEqual(before);
        await view.stack.redo();
        expect(await view.shown()).toEqual(after);
    });
});
