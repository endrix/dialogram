/**
 * A frame that grows, by an edit or by a drag, lies over nothing beside it,
 * and no edge runs through a frame it has no end in. The edit undone, the
 * drawing is what it was before it, whole: every place, every size, every
 * route, and the record with it; made again, it is what the edit made it,
 * however often. The whole way: the diagram opened from its record, measured
 * and routed after each step, as an editor does it.
 */
import 'reflect-metadata';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GModelIndex, GNode, ServerLayoutKind, type GModelElement } from '@eclipse-glsp/server';
import { groupIdsOf, WORKFLOW_LAYOUT_PERSISTENCE_KEY, WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { WorkflowChangeBoundsOperationHandler } from '../src/operations/change-bounds-handler';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../src/operations/reroute-edges-avoid-overlaps-handler';
import { WorkflowCommandStack } from '../src/server/command-stack';
import { WorkflowDiagramConfiguration } from '../src/server/diagram-configuration';
import { NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { edgesThroughFrames } from '../src/server/frames-beside';
import { groupsBeforeAnEdit } from '../src/server/group-ids';
import { collectEdgeRoutes, collectNodePositions } from '../src/server/layout-snapshot';
import { placeKeyIn } from '../src/server/nodes-of-one-name';
import { recordPlace, type RecordedPlace } from '../src/server/recorded-place';
import { boxOf, build, drawing, index, layOut, nodes, overlap, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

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

/** `root` as it is seen: every box, and every route without the points that turn nothing. */
function seen(root: any): Record<string, unknown> {
    const turns = (route: Point[]): Point[] => route.reduce<Point[]>((points, point) => {
        const [before, last] = points.slice(-2);
        if (last && last.x === point.x && last.y === point.y) {
            return points;
        }
        const straight = last && ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y));
        return [...(straight ? points.slice(0, -1) : points), point];
    }, []);
    return Object.fromEntries(Object.entries(drawing(root)).map(([id, at]) => [id, Array.isArray(at) ? turns(at) : at]));
}

/** The diagram of `first`, laid out and then opened; each `shown` is a drawing of what its source is by then, measured and routed. */
async function windowOn(first: PyGraphDocument, change: (root: any) => void = () => undefined) {
    const { WorkflowSourceModelStorage, WorkflowModelSubmissionHandler } = await import('../src/server/diagram-glsp-module');
    const laid = build(first);
    await layOut(laid);
    change(laid);
    const record = { positions: collectNodePositions(laid), routes: collectEdgeRoutes(laid) };
    const copy = <T>(saved: ReadonlyMap<string, T>): Map<string, T> => new Map(JSON.parse(JSON.stringify([...saved])));
    const save = (_file: string, _id: string, positions: Map<string, Point>, routes?: Map<string, Point[]>): void => {
        Object.assign(record, { positions: copy(positions), ...(routes && { routes: copy(routes) }) });
    };
    const layoutPersistence: any = new Proxy({
        loadLayout: async () => copy(record.positions), loadEdgeRoutes: async () => copy(record.routes),
        saveLayout: save, saveLayoutImmediate: async (...args: Parameters<typeof save>) => save(...args)
    } as Record<string, unknown>, { get: (target, name: string) => name in target ? target[name] : async () => undefined });
    const state = new Map<unknown, any>();
    let root: any;
    const ids = (): GModelIndex => { const all = new GModelIndex(); all.indexRoot(root); return all; };
    const find = (id: string): GModelElement | undefined => ids().find(id);
    const modelState: any = {
        set: (key: unknown, value: unknown) => state.set(key, value), get: (key: unknown) => state.get(key),
        updateRoot: (drawn: unknown) => { root = drawn; }, get root() { return root; },
        index: { get: find, find, findByClass: (id: string, type: any) => find(id) instanceof type ? find(id) : undefined }
    };
    let source = first;
    const storage: any = Object.assign(new (WorkflowSourceModelStorage as any)(), {
        injectedModelSource: { getGraph: async () => JSON.parse(JSON.stringify(source)) },
        storageOptions: { settingsNamespace: 'x', operationPrefix: 'x' }, modelState, layoutPersistence, getWorkflowCallerReferences: async () => []
    });
    for (const nothing of ['publishGraphDiagnostics', 'applyViewerOverlayToEdges', 'applyAgentContextToNodes', 'attachWorkflowRunHistory']) {
        storage[nothing] = async () => undefined;
    }
    const rerouteHandler = Object.assign(new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)(), { modelState, layoutPersistence });
    const submission: any = Object.assign(new (WorkflowModelSubmissionHandler as any)(), {
        modelState, layoutPersistence, rerouteHandler, layoutEngine: { layout: async () => { throw new Error('laid out again whole'); } },
        diagramConfiguration: { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false },
        serializer: { createSchema: () => ({}) }, commandStack: { isDirty: false }, requestModelAction: { requestId: 'r' },
        agentEditSignal: { isPending: () => false, consumePending: () => false, markPending: () => undefined, noteSourceReloaded: () => undefined }
    });
    const shown = async (): Promise<Record<string, unknown>> => {
        await storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');
        expect(state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasPersistedLayout, 'the saved places are used').toBe(true);
        state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasClientBounds = true;
        await submission.submitModelDirectly();
        return seen(root);
    };
    await shown();
    const stack = Object.assign(new WorkflowCommandStack(), { modelState, layoutPersistence });
    return {
        shown, stack, record, root: () => root, nodes: () => nodes(root), drawn: () => seen(root),
        box: (id: string) => boxOf(nodes(root).find(node => node.id === id || (node.args as any)?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === id)),
        routeFrom: (port: string): Point[] => [...index(root).values()].find(element => element.sourceId === port).routingPoints,
        /** The edge out of `port` as one line, through every frame it crosses. */
        lineFrom: (port: string): Point[] => {
            const line: Point[] = [];
            for (let at = port, piece; (piece = [...index(root).values()].find(element => element.sourceId === at)); at = piece.targetId) {
                line.push(...piece.routingPoints);
            }
            return line;
        },
        /** What lies over what in the drawing, and which edges run through a frame they have no end in. */
        faults: (): string[] => [
            ...nodes(root).flatMap((node, k) => nodes(root).slice(k + 1)
                .filter(other => other.parent === node.parent && overlap(boxOf(node), boxOf(other))).map(other => `${node.id} over ${other.id}`)),
            ...edgesThroughFrames(root).map(edge => `${edge.id} through a frame`)
        ],
        /** An edit whose producer writes `written` and answers `diagnostic`, with a place saved before it: of a group it makes, or under `key`. */
        edit: async (written: PyGraphDocument, diagnostic: object = {}, at?: Point, key = NEW_GROUP_PLACE_KEY): Promise<void> => {
            const was = source;
            let placed: RecordedPlace | undefined;
            await stack.execute({
                execute: async () => {
                    placed = at && await recordPlace(modelState, layoutPersistence, key, at);
                    const answered = groupsBeforeAnEdit(modelState);
                    source = written;
                    answered({ status: 'ok', diagnostic });
                    placed?.written!(groupIdsOf({ diagnostic }).made);
                },
                undo: async () => { await placed?.undo(); source = was; },
                redo: async () => { await placed?.redo(); source = written; }
            });
        },
        drag: async (id: string, dx: number, dy: number): Promise<void> => {
            const handler: any = Object.assign(new (WorkflowChangeBoundsOperationHandler as any)(), {
                modelState, layoutPersistence, rerouteHandler, diagramConfiguration: new WorkflowDiagramConfiguration(),
                serializer: { createSchema: () => ({}), createRoot: () => root }
            });
            const node = find(id) as GNode;
            await handler.createCommand({
                kind: 'changeBounds', newBounds: [{ elementId: id, newSize: { ...node.size }, newPosition: { x: node.position.x + dx, y: node.position.y + dy } }]
            }).execute();
        }
    };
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

describe('any other group', () => {
    it('is drawn as before, over what it grew onto', async () => {
        const view = await windowOn(documentOf(CHOICE, false));
        const port = view.box('result');
        await view.edit(documentOf({ ...CHOICE, then: ['shorten', 'shorten_2', 'shorten_3', 'shorten_4'] }, false));
        await view.shown();
        expect(view.box('result')).toEqual(port);
    });
});
