/**
 * A frame that grows, by an edit or by a drag, lies over nothing beside it,
 * and no edge runs through a frame it has no end in. The edit undone, the
 * drawing is what it was before it, whole: every place, every size, every
 * route, and the record with it; made again, it is what the edit made it,
 * however often. The whole way: the diagram opened from its record, measured
 * and routed after each step, as an editor does it.
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { placeKeyIn } from '../src/server/nodes-of-one-name';
import { windowOn } from './drawn-window';
import { boxOf, index, nodes, type Point } from './structure-frames-helpers';

/** A choice: what its two parts hold, a name or a choice. */
interface Choice { title: string; then: Held[]; else: Held[] }
type Held = string | Choice;

/** `choice`, numbered from the top; an edge from `start` into each node (`beside` the choice too), and from each in it into the diagram's own `result`. */
function documentOf(choice: Choice, block = true, beside = false): PyGraphDocument {
    const subgraphs: object[] = [{ id: 'root', kind: 'root' }];
    const ports = (id: string): object[] => [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }];
    const graphNodes: object[] = [
        { id: 'start', kind: 'task', label: 'start', type: 'T', scope: 'root', ports: ports('start') },
        { id: 'result', kind: 'wf-output', label: 'result', scope: 'root', ports: [{ id: 'result:In', name: 'result', direction: 'in' }] },
        ...(beside ? [{ id: 'beside', kind: 'task', label: 'beside', type: 'T', scope: 'root', ports: ports('beside') }] : [])
    ];
    const edges: object[] = beside ? [{ id: 'start-beside', from: 'start:Out', to: 'beside:In', scope: 'root' }] : [];
    let count = 0;
    const visit = ({ title, ...parts }: Choice, parent: string): void => {
        const id = `block:${++count}`;
        subgraphs.push({ id, kind: 'group', label: title, parent, nodes: [], ...(block && { editTitle: 'x', column: true }) });
        for (const part of ['then', 'else'] as const) {
            const scope = `${id}.${part}`;
            const names = parts[part].filter((held): held is string => typeof held === 'string');
            subgraphs.push({ id: scope, kind: 'group', label: part, parent: id, nodes: names, ...(block && { accepts: true }) });
            for (const name of names) {
                graphNodes.push({ id: name, kind: 'task', label: name, type: 'T', scope, ports: ports(name) });
                edges.push(...[['start', name], [name, 'result']].map(([from, to]) => ({ id: `${from}-${to}`, from: `${from}:Out`, to: `${to}:In`, scope: 'root' })));
            }
            parts[part].filter((held): held is Choice => typeof held !== 'string').forEach(held => visit(held, scope));
        }
    };
    visit(choice, 'root');
    return { version: '1', graph: { id: 'g', meta: { incremental: true }, nodes: graphNodes, edges, subgraphs } } as unknown as PyGraphDocument;
}

const CHOICE: Choice = { title: 'if long', then: ['shorten'], else: ['pad'] };
const INNER: Choice = { title: 'if short', then: [], else: [] };
/** Where a group is made in `then`: right of its node. */
const clickedIn = (view: Awaited<ReturnType<typeof windowOn>>): Point => {
    const node = view.box('shorten');
    return { x: node.x + node.width + 40, y: node.y };
};
const ids = { scope: 'block:2', renamedScopes: {} };
/** The diagram's port, and the node beside the choice, near its frame, as on a diagram a person has arranged. */
const near = (root: any): void => {
    const frame = boxOf(nodes(root).find(node => node.type === 'node:group')!);
    const [port, beside] = ['result', 'beside'].map(id => nodes(root).find(node => node.id === id));
    port!.position = { x: frame.x + frame.width + 60, y: frame.y + 60 };
    if (beside) {
        beside.position = { x: frame.x + 20, y: frame.y + frame.height + 30 };
    }
};

describe('a frame that an edit makes larger', () => {
    it.each([
        ['a node, which its producer put in the part', { ...CHOICE, then: ['shorten', 'shorten_2'] }, {}, undefined],
        ['a group made in the part', { ...CHOICE, then: ['shorten', INNER] }, ids, NEW_GROUP_PLACE_KEY],
        ['a node moved there from the other part', { ...CHOICE, then: ['shorten', 'pad'], else: [] }, {}, 'pad']
    ] as const)('goes back with the edit, and comes again with it: %s', async (_name, written, answer, placed) => {
        const view = await windowOn(documentOf(CHOICE), near);
        expect(view.faults()).toEqual([]);
        const before = await view.shown();
        const saved = JSON.stringify([...view.record.positions]);
        const at = clickedIn(view);
        await view.edit(documentOf(written as unknown as Choice), answer, placed && at, placed);
        const after = await view.shown();
        expect(view.faults()).toEqual([]);
        expect(after).not.toEqual(before);
        // Out of the larger frame an edge does not turn back into it.
        const line = view.lineFrom('shorten_port_Out');
        expect(line.every((point, k) => k === 0 || point.x >= line[k - 1].x), JSON.stringify(line)).toBe(true);
        expect(await view.shown(), 'drawn again').toEqual(after);
        for (let turn = 0; turn < 3; turn++) {
            await view.stack.undo();
            expect(await view.shown(), `undone ${turn}`).toEqual(before);
            expect(Object.fromEntries(view.record.positions)).toEqual(Object.fromEntries(JSON.parse(saved)));
            await view.stack.redo();
            expect(await view.shown(), `made again ${turn}`).toEqual(after);
        }
    });

    it('goes back where the edits follow each other faster than the drawings', async () => {
        const view = await windowOn(documentOf(CHOICE));
        const before = await view.shown();
        const one = documentOf({ ...CHOICE, then: ['shorten', 'shorten_2'] });
        await view.edit(one);
        const after = await view.shown();
        await view.edit(documentOf({ ...CHOICE, then: ['shorten', 'shorten_2', 'shorten_3'] }));
        await view.shown();
        // Two undos, a redo and an undo with no drawing between them.
        await view.stack.undo();
        await view.stack.undo();
        await view.stack.redo();
        expect(await view.shown()).toEqual(after);
        await view.stack.undo();
        expect(await view.shown()).toEqual(before);
    });

    it('puts aside what it comes over, a port of the diagram and a node, and no edge runs through another frame', async () => {
        const view = await windowOn(documentOf(CHOICE, true, true), near);
        await view.edit(documentOf({ ...CHOICE, then: ['shorten', INNER] }, true, true), ids, clickedIn(view));
        await view.shown();
        expect(view.faults()).toEqual([]);
        // By what the frame grew, and no more.
        const frame = view.box('block:1');
        expect(view.box('result').x - frame.x - frame.width).toBe(60);
        expect(view.box('beside').y - frame.y - frame.height).toBe(30);
        // From the node out of the part, round the frame made between them.
        const [inner, route] = [view.box('block:2'), view.routeFrom('shorten_port_Out')];
        expect(route[0].x < inner.x && route.at(-1)!.x > inner.x + inner.width).toBe(true);
    });
});

describe('two nodes of one name, in the two parts of a frame', () => {
    /** The document whose parts hold what they say; of two nodes of a name the second has an id of its own. */
    const twins = (then: string[], otherwise: string[]): PyGraphDocument => {
        const parts = documentOf({ ...CHOICE, then, else: otherwise.map(name => `${name}#2`) });
        for (const node of (parts as any).graph.nodes) {
            node.label = node.label.replace('#2', '');
        }
        return parts;
    };
    /** Where each node of `name` is, by the part it is in. */
    const placed = (view: Awaited<ReturnType<typeof windowOn>>, name: string): Record<string, Point> => Object.fromEntries(
        view.nodes().filter(node => (node.args as any)[WorkflowDiagramMetadata.ENTITY_NAME] === name)
            .map(node => [(node.parent as any).args[WorkflowDiagramMetadata.GROUP_LABEL], { x: boxOf(node).x, y: boxOf(node).y }]));
    /** The key the place of a node to be made in `part` is saved under, as a handler does. */
    const keyIn = (view: Awaited<ReturnType<typeof windowOn>>, part: string, name: string): string => placeKeyIn(view.root(), `scope:block:1.${part}`, name);

    it.each([
        ['first in the document', 'then', twins([], ['pad']), twins(['pad'], ['pad'])],
        ['second in it', 'else', twins(['pad'], []), twins(['pad'], ['pad'])]
    ] as const)('each has its own place, the new one %s', async (_name, part, first, written) => {
        const view = await windowOn(first);
        const [was] = Object.entries(placed(view, 'pad'));
        const before = view.drawn();
        const empty = view.box(`block:1.${part}`);
        const at = { x: empty.x + 60, y: empty.y + 50 };
        await view.edit(written, {}, at, keyIn(view, part, 'pad'));
        await view.shown();
        const moved = (view.box('block:1.else').y - (before['scope:block:1.else'] as Point).y);
        const old = was[0] === 'else' ? { x: was[1].x, y: was[1].y + moved } : was[1];
        const fresh = part === 'else' ? { x: at.x, y: at.y + moved } : at;
        expect(placed(view, 'pad')).toEqual({ [was[0]]: old, [part]: fresh });
        const after = view.drawn();
        expect(await view.shown(), 'drawn again').toEqual(after);
        await view.stack.undo();
        expect(await view.shown()).toEqual(before);
        await view.stack.redo();
        expect(await view.shown()).toEqual(after);
    });

    it.each([['then', 'the one whose place is kept under the name'], ['else', 'the other']])('one renamed, each stays where it was: the one of `%s`, %s', async part => {
        const view = await windowOn(twins(['pad'], ['pad']));
        const was = placed(view, 'pad');
        const other = part === 'then' ? 'else' : 'then';
        await view.edit(part === 'then' ? twins(['cut'], ['pad']) : twins(['pad'], ['cut']));
        // What is kept under the name goes to the new one, as the edit of a name has it.
        view.record.positions.set('cut', view.record.positions.get('pad')!);
        view.record.positions.delete('pad');
        await view.shown();
        expect({ ...placed(view, 'cut'), ...placed(view, 'pad') }).toEqual({ [part]: was[part], [other]: was[other] });
        const after = view.drawn();
        expect(await view.shown(), 'drawn again').toEqual(after);
    });
});

describe('a frame that a drag makes larger', () => {
    it('puts aside what it comes over, and opens as it was left', async () => {
        const view = await windowOn(documentOf(CHOICE));
        const far = view.box('result').x - view.box('block:1').x - view.box('block:1').width;
        await view.drag('shorten', far + 20, 0);
        expect(view.faults()).toEqual([]);
        expect(view.box('result').x).toBeGreaterThan(view.box('block:1').x + view.box('block:1').width);
        const dragged = view.drawn();
        expect(await view.shown()).toEqual(dragged);
    });
});

describe('an edge of the diagram', () => {
    it('goes round a frame between its two ends, which its record had it run through', async () => {
        const view = await windowOn(documentOf(CHOICE, true, true), root => {
            const [start, port, beside] = ['start', 'result', 'beside'].map(id => nodes(root).find(node => node.id === id)!);
            port.position = { x: port.position.x, y: port.position.y - 200 };
            beside.position = { x: port.position.x, y: start.position.y };
            const edge = [...index(root).values()].find(element => element.id === 'start-beside');
            const [from, to] = [boxOf(start), boxOf(beside)];
            edge.routingPoints = [{ x: from.x + from.width, y: from.y + 33 }, { x: to.x, y: from.y + 33 }];
        });
        expect(view.faults()).toEqual([]);
        expect(view.routeFrom('start_port_Out').length).toBeGreaterThan(2);
    });
});

describe('a picture that reaches a node in a group, where a node that opens makes room', () => {
    it.each([['a block', true], ['any other group', false]])('leaves the node under it in its frame, as the next drawing does: %s', async (_group, block) => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'picture-in-a-group-'));
        const file = path.join(dir, 'made.png');
        // A PNG's first bytes, of 512 by 512.
        await fs.writeFile(file, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 2, 0, 8, 6, 0, 0, 0]));
        const doc = documentOf({ ...CHOICE, then: ['shorten', 'under'] }, block);
        const shown = (doc.graph.nodes as any[]).find(node => node.id === 'shorten');
        shown.meta = { definitionAnnotations: [{ name: 'display' }] };
        const view = await windowOn(doc);
        const families = [{ annotation: 'display', color: '#49a6b8' }];
        Object.assign(view.storage.storageOptions, {
            nodeFamilies: families, clientNodeFamilies: families, toggleLayout: 'make-room',
            nodePictures: [{ family: 'display', from: 'inputs', portTypes: ['.none'] }]
        });
        view.storage.actionDispatcher = { dispatch: async () => undefined };
        // The run has left the picture on the edges.
        view.storage.applyViewerOverlayToEdges = async (root: any): Promise<object> => {
            index(root).forEach((element: any) => { element.args = { ...element.args, ...(element.sourceId && { 'cal:viewerLastToken': file }) }; });
            return { outDir: dir };
        };
        // Found in one drawing, which asks for the next.
        await view.shown();
        await view.shown();
        expect(view.box('shorten').height).toBeGreaterThan(200);
        const [part, under] = [view.box('block:1.then'), view.box('under')];
        expect(under.y).toBeGreaterThanOrEqual(view.box('shorten').y + view.box('shorten').height);
        expect(under.y + under.height).toBeLessThan(part.y + part.height);
        const grown = view.drawn();
        if (block) {
            expect(view.faults()).toEqual([]);
        }
        expect(await view.shown()).toEqual(grown);
    });
});

describe('any other group', () => {
    it('is drawn as before, over what it grew onto', async () => {
        const view = await windowOn(documentOf(CHOICE, false));
        const port = view.box('result');
        await view.edit(documentOf({ ...CHOICE, then: ['shorten', 'shorten_2', 'shorten_3', 'shorten_4'] }, false));
        await view.shown();
        expect(view.box('result')).toEqual(port);
    });
});
