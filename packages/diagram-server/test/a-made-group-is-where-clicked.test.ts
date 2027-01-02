/**
 * A group made in the diagram is where the palette was clicked, and no other
 * group moves for it, whatever ids the producer has given them since: a
 * producer that numbers its groups from the top gives a new one the id of
 * another. The whole way: the place saved as the edit starts, the diagram
 * drawn again before the producer's answer and after it, the edit undone and
 * made again, the record opened anew. And a producer that says in its answer
 * which ids it has changed is taken at its word.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GNode, type GModelElement } from '@eclipse-glsp/server';
import { groupIdsOf, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { WorkflowCommandStack } from '../src/server/command-stack';
import { NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { NAV_TRAIL_ARG } from '../src/server/graph-load-request-options';
import { groupsBeforeAnEdit, renameGroupsIn } from '../src/server/group-ids';
import { absolutePosition } from '../src/server/group-geometry';
import { recordPlace, type RecordedPlace } from '../src/server/recorded-place';

type Point = { x: number; y: number };
/** A choice of its producer's source: its title, and what its two parts hold. */
type Choice = { title: string; then?: string[]; else?: string[] };

const LAYOUT = { filePath: '/w/flow.src', networkId: 'g' };

/** The document of `choices`, numbered from the top; `b` is on the diagram itself. */
function documentOf(choices: Choice[]): PyGraphDocument {
    const scopes: object[] = [{ id: 'root', kind: 'workflow' }];
    const nodes: object[] = [{ id: 'n:b', kind: 'task', label: 'b', type: 'T', scope: 'root', ports: [] }];
    choices.forEach((choice, k) => {
        const id = `block:${k + 1}`;
        scopes.push({ id, kind: 'group', label: choice.title, parent: 'root', nodes: [], editTitle: 'condition', column: true });
        for (const part of ['then', 'else'] as const) {
            const names = choice[part] ?? [];
            scopes.push({ id: `${id}.${part}`, kind: 'group', label: part, parent: id, nodes: names.map(name => `n:${name}`), accepts: true });
            nodes.push(...names.map(name => ({ id: `n:${name}`, kind: 'task', label: name, type: 'T', scope: `${id}.${part}`, ports: [] })));
        }
    });
    return { version: '1', graph: { id: 'g', nodes, edges: [], subgraphs: scopes } } as unknown as PyGraphDocument;
}

/** Of a drawing shown in place, as `i` of the drawing `top`. */
const IN_PLACE = { [NAV_TRAIL_ARG]: JSON.stringify([
    { sourceUri: 'file:///w/top.src', workflowName: 'top' }, { sourceUri: 'file:///w/flow.src', workflowName: 'g', workflowInstanceName: 'i' }
]) };

/** One view of a file, its layout file with it; shown in place, where the layout it has on its own (`alone`) is given. */
async function viewOf(choices: Choice[], file: Map<string, Point>, routes = new Map<string, Point[]>(), alone?: Map<string, Point>) {
    const { WorkflowSourceModelStorage, WORKFLOW_LAYOUT_PERSISTENCE_KEY } = await import('../src/server/diagram-glsp-module');
    const storage: any = new (WorkflowSourceModelStorage as any)();
    let source = choices;
    storage.injectedModelSource = { getGraph: async () => documentOf(source) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', ...(alone && { nestedNavigation: 'in-place' }) };
    const state = new Map<unknown, any>();
    let root: any;
    const modelState: any = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
    const placesIn = (id: string): Map<string, Point> => alone && id === LAYOUT.networkId ? alone : file;
    const layout: any = new Proxy({
        loadLayout: async (_file: string, id: string) => new Map(placesIn(id)),
        loadEdgeRoutes: async () => routes.size > 0 ? new Map(routes) : undefined,
        saveLayoutImmediate: async (_file: string, id: string, positions: Map<string, Point>, edges?: Map<string, Point[]>) => {
            placesIn(id).clear();
            positions.forEach((at, key) => placesIn(id).set(key, at));
            routes.clear();
            edges?.forEach((route, key) => routes.set(key, route));
        }
    } as Record<string, unknown>, { get: (target, name: string) => name in target ? target[name] : () => undefined });
    Object.assign(storage, { modelState, layoutPersistence: layout });
    for (const nothing of ['publishGraphDiagnostics', 'applyViewerOverlayToEdges', 'applyAgentContextToNodes', 'attachWorkflowRunHistory']) {
        storage[nothing] = async () => undefined;
    }
    storage.getWorkflowCallerReferences = async () => [];
    const drawn = async (written?: Choice[]): Promise<Record<string, Point>> => {
        source = written ?? source;
        await storage.loadSourceModelDocument({ options: alone ? IN_PLACE : {} }, 'file:///w/flow.src');
        expect(state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasPersistedLayout, 'the saved places are used').toBe(true);
        const places: Record<string, Point> = {};
        const visit = (element: GModelElement): void => {
            if (element instanceof GNode && element.type === WorkflowDiagramTypes.NODE_GROUP) {
                places[String((element.args as any)[WorkflowDiagramMetadata.GROUP_SCOPE_ID])] = absolutePosition(element);
            }
            (element.children ?? []).forEach(visit);
        };
        visit(root);
        return places;
    };
    await drawn();
    const click = async (at: Point): Promise<RecordedPlace> => (await recordPlace(modelState, layout, NEW_GROUP_PLACE_KEY, at))!;
    const stack = Object.assign(new WorkflowCommandStack(), { modelState, layoutPersistence: layout });
    /** An edit whose producer writes `written` and answers `diagnostic`, drawn once before the answer where `early`. */
    const edit = async (written: Choice[], diagnostic: object, { at, early = true }: { at?: Point; early?: boolean } = {}): Promise<void> => {
        const was = source;
        let placed: RecordedPlace | undefined;
        await stack.execute({
            execute: async () => {
                placed = at && await click(at);
                const answered = groupsBeforeAnEdit(modelState);
                source = written;
                if (early) {
                    await drawn();
                }
                answered({ status: 'ok', diagnostic });
                placed?.written!(groupIdsOf({ diagnostic }).made);
            },
            undo: async () => { await placed?.undo(); source = was; },
            redo: async () => { await placed?.redo(); source = written; }
        });
    };
    return { drawn, click, edit, stack, layout };
}

/** The places of a choice's frame and parts, as a layout saves them. */
const placesOf = (id: string, at: Point): Record<string, Point> => ({
    [`scope:${id}`]: at, [`scope:${id}.then`]: { x: at.x + 14, y: at.y + 38 }, [`scope:${id}.else`]: { x: at.x + 14, y: at.y + 120 }
});
const LONG: Choice = { title: 'if long', then: ['shorten'] };
const LONG_AT = { x: 236, y: 12 };
const file = (): Map<string, Point> => new Map(Object.entries({
    b: { x: 700, y: 12 }, shorten: { x: 264, y: 88 }, ...placesOf('block:1', LONG_AT)
}));
const CLICKED = { x: 300, y: 600 };

describe('a group made in the diagram', () => {
    it('is where the palette was clicked when it takes the id of another, which stays where it was', async () => {
        const record = file();
        const view = await viewOf([LONG], record);
        const before = await view.drawn();
        const edit = await view.click(CLICKED);
        const written: Choice[] = [{ title: 'if short' }, LONG];
        // The file changed on disk, and the producer has not answered yet.
        const early = await view.drawn(written);
        expect(early['block:1']).toEqual(CLICKED);
        edit.written!('block:1');
        const after = await view.drawn();
        expect(after['block:1']).toEqual(CLICKED);
        // Its parts are in it, one under the other.
        expect(after['block:1.then']).toEqual({ x: 314, y: 638 });
        expect(after['block:1.else'].x).toBe(314);
        expect(after['block:1.else'].y).toBeGreaterThan(638 + 66);
        for (const part of ['', '.then', '.else']) {
            expect(after[`block:2${part}`], `the other's ${part}`).toEqual(before[`block:1${part}`]);
        }
        // Drawn again, and opened anew, the same.
        expect(await view.drawn()).toEqual(after);
        expect(await (await viewOf(written, new Map(record))).drawn()).toEqual(after);
        // Undone, and made again.
        await edit.undo();
        expect(await view.drawn([LONG])).toEqual(before);
        expect(await (await viewOf([LONG], new Map(record))).drawn()).toEqual(before);
        await edit.redo();
        expect(await view.drawn(written)).toEqual(after);
    });

    it('is the one its producer answers with, where another is drawn the same', async () => {
        const empty: Choice = { title: 'if short' };
        const view = await viewOf([LONG, empty], new Map([...file(), ...Object.entries(placesOf('block:2', { x: 236, y: 300 }))]));
        const edit = await view.click(CLICKED);
        await view.drawn([LONG, empty, empty]);
        edit.written!('block:3');
        const after = await view.drawn();
        expect(after['block:3']).toEqual(CLICKED);
        expect(after['block:2']).toEqual({ x: 236, y: 300 });
        expect(after['block:1']).toEqual(LONG_AT);
    });

    it('leaves each of the others its place when one is taken out of the source', async () => {
        const record = new Map([...file(), ...Object.entries(placesOf('block:2', { x: 236, y: 300 }))]);
        const view = await viewOf([LONG, { title: 'if short' }], record);
        const after = await view.drawn([{ title: 'if short' }]);
        expect(after['block:1']).toEqual({ x: 236, y: 300 });
        expect((await (await viewOf([{ title: 'if short' }], new Map(record))).drawn())['block:1']).toEqual({ x: 236, y: 300 });
    });
});

describe('the groups an edit gives other ids', () => {
    const EMPTY: Choice = { title: 'if short' };
    const [FIRST, SECOND, THIRD] = [{ x: 236, y: 12 }, { x: 900, y: 40 }, { x: 236, y: 400 }];
    /** Choices drawn the same, so that only the producer can say which is which. */
    const places = (...at: Point[]): Map<string, Point> =>
        new Map(Object.entries(Object.assign({ b: { x: 700, y: 700 } }, ...at.map((each, k) => placesOf(`block:${k + 1}`, each)))));
    /** `block:<from>` is now `block:<to>`, with its parts. */
    const renamed = (...pairs: [number, number][]): Record<string, string> => Object.fromEntries(pairs.flatMap(([from, to]) =>
        ['', '.then', '.else'].map(part => [`block:${from}${part}`, `block:${to}${part}`])));
    const frames = (drawn: Record<string, Point>): Point[] => Object.keys(drawn).filter(id => !id.includes('.')).sort().map(id => drawn[id]);

    it('keep their places when one is made before them, which is where it was clicked', async () => {
        for (const early of [true, false]) {
            const record = places(FIRST, SECOND, THIRD);
            const routes = new Map([['scope:block:2.then::in|a|b|c', [CLICKED]], ['scope:block:3::in|a|b|c', [FIRST]]]);
            const view = await viewOf([EMPTY, EMPTY, EMPTY], record, routes);
            const before = await view.drawn();
            const written = [EMPTY, EMPTY, EMPTY, EMPTY];
            await view.edit(written, { scope: 'block:2', renamedScopes: renamed([2, 3], [3, 4]) }, { at: CLICKED, early });
            const after = await view.drawn();
            expect(frames(after)).toEqual([FIRST, CLICKED, SECOND, THIRD]);
            expect(after['block:3.else']).toEqual(before['block:2.else']);
            expect([...routes]).toEqual([['scope:block:3.then::in|a|b|c', [CLICKED]], ['scope:block:4::in|a|b|c', [FIRST]]]);
            expect(await view.drawn()).toEqual(after);
            expect(await (await viewOf(written, new Map(record))).drawn()).toEqual(after);
            await view.stack.undo();
            expect(await view.drawn()).toEqual(before);
            expect([...routes.keys()]).toEqual(['scope:block:2.then::in|a|b|c', 'scope:block:3::in|a|b|c']);
            await view.stack.redo();
            expect(await view.drawn()).toEqual(after);
        }
    });

    it('keep their places when they change theirs in the source, which only its producer can tell', async () => {
        const view = await viewOf([EMPTY, EMPTY, EMPTY], places(FIRST, SECOND, THIRD));
        await view.edit([EMPTY, EMPTY, EMPTY], { renamedScopes: renamed([1, 3], [3, 1]) });
        expect(frames(await view.drawn())).toEqual([THIRD, SECOND, FIRST]);
        // Two edits before the diagram is drawn: 3 is 1, then 2.
        await view.edit([EMPTY, EMPTY, EMPTY], { renamedScopes: renamed([1, 3], [3, 1]) }, { early: false });
        await view.edit([EMPTY, EMPTY, EMPTY], { renamedScopes: renamed([1, 2], [2, 1]) }, { early: false });
        expect(frames(await view.drawn())).toEqual([SECOND, FIRST, THIRD]);
        await view.stack.undo();
        expect(frames(await view.drawn())).toEqual([FIRST, SECOND, THIRD]);
    });

    it('are known by what is drawn of them where the answer says nothing', async () => {
        const record = places(FIRST, SECOND, THIRD);
        const view = await viewOf([EMPTY, LONG, EMPTY], new Map([...record, ['shorten', { x: 920, y: 120 }]]));
        await view.edit([LONG, EMPTY], {});
        expect(frames(await view.drawn())).toEqual([SECOND, THIRD]);
    });

    it('keep their places in the layout of the drawing on its own, where it is shown in another', async () => {
        const alone = places(SECOND, FIRST, THIRD);
        const view = await viewOf([EMPTY, EMPTY, EMPTY], places(FIRST, SECOND, THIRD), undefined, alone);
        await view.edit([EMPTY, EMPTY, EMPTY], { renamedScopes: renamed([1, 3], [3, 1]) });
        expect(frames(await view.drawn())).toEqual([THIRD, SECOND, FIRST]);
        expect(Object.fromEntries(alone)).toEqual(Object.fromEntries(places(THIRD, FIRST, SECOND)));
        await view.stack.undo();
        expect(frames(await view.drawn())).toEqual([FIRST, SECOND, THIRD]);
        expect(Object.fromEntries(alone)).toEqual(Object.fromEntries(places(SECOND, FIRST, THIRD)));
    });

    it('are renamed all at once in a layout that is not shown', async () => {
        const record = places(FIRST, SECOND);
        const routes = new Map([['scope:block:1::in|a|b|c', [CLICKED]]]);
        const { layout } = await viewOf([EMPTY, EMPTY], record, routes);
        const ids = new Map(Object.entries(renamed([1, 2], [2, 3])).map(([was, now]) => [`scope:${was}`, `scope:${now}`]));
        await renameGroupsIn(layout, LAYOUT, ids);
        const rest = Object.fromEntries(record);
        expect(rest).toEqual({ b: { x: 700, y: 700 }, ...placesOf('block:2', FIRST), ...placesOf('block:3', SECOND) });
        expect([...routes.keys()]).toEqual(['scope:block:2::in|a|b|c']);
    });
});
