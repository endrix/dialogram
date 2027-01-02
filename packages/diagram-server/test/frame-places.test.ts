/**
 * The places of the groups that take nodes (`accepts`), which an edit in the
 * diagram makes, fills and empties: a saved layout is still used, and each
 * group is where its members are.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { NEW_GROUP_PLACE_KEY, placeInGroup } from '../src/server/frame-places';
import { absolutePosition } from '../src/server/group-geometry';

type Point = { x: number; y: number };
/** Each group, with the nodes written in it; '' for those on the diagram itself. */
type Groups = Record<string, string[]>;

function documentOf(groups: Groups, accepts: boolean): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: Object.entries(groups).flatMap(([group, names]) => names.map(name => ({
                id: `n:${name}`, kind: 'task', label: name, type: 'T', scope: group || 'root', ports: []
            }))),
            edges: [],
            subgraphs: [
                { id: 'root', kind: 'workflow' },
                ...Object.keys(groups).filter(Boolean).map(id => ({ id, kind: 'group', label: id, parent: 'root', nodes: groups[id].map(name => `n:${name}`), ...(accepts ? { accepts } : {}) }))
            ]
        }
    } as unknown as PyGraphDocument;
}

/** The groups' places in the document opened with the places a record holds; nothing where the record is not used. */
async function opened(groups: Groups, places: Record<string, Point>, accepts = true): Promise<Record<string, Point> | undefined> {
    const { WorkflowSourceModelStorage, WORKFLOW_LAYOUT_PERSISTENCE_KEY } = await import('../src/server/diagram-glsp-module');
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = { getGraph: async () => documentOf(groups, accepts) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    const state = new Map<unknown, any>();
    let root: any;
    storage.modelState = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
    storage.layoutPersistence = new Proxy({ loadLayout: async () => new Map(Object.entries(places)) } as Record<string, unknown>, {
        get: (target, name: string) => name in target ? target[name] : () => undefined
    });
    for (const nothing of ['publishGraphDiagnostics', 'applyViewerOverlayToEdges', 'applyAgentContextToNodes', 'attachWorkflowRunHistory']) {
        storage[nothing] = async () => undefined;
    }
    storage.getWorkflowCallerReferences = async () => [];
    await storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');
    if (!state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasPersistedLayout) {
        return undefined;
    }
    return Object.fromEntries(root.children
        .filter((child: any) => child.type === WorkflowDiagramTypes.NODE_GROUP)
        .map((group: any) => [group.args[WorkflowDiagramMetadata.GROUP_SCOPE_ID], absolutePosition(group)]));
}

const NODES = { a: { x: 0, y: 0 }, b: { x: 400, y: 200 }, c: { x: 600, y: 260 } };

describe('a group that takes nodes, in a saved layout', () => {
    it('made where the palette was clicked is drawn there, and the rest stays', async () => {
        expect(await opened({ '': ['a', 'b', 'c'], new: [] }, { ...NODES, [NEW_GROUP_PLACE_KEY]: { x: 100, y: 500 } }))
            .toEqual({ new: { x: 100, y: 500 } });
        // With no place at all the saved layout is used too: it is placed once it is measured.
        expect(await opened({ '': ['a', 'b', 'c'], new: [] }, NODES)).toBeDefined();
    });

    it('goes round its members where it has no place, or one that cannot hold them', async () => {
        const round = { x: 400 - 14, y: 200 - 24 - 14 };
        expect(await opened({ '': ['a'], one: ['b', 'c'] }, NODES)).toEqual({ one: round });
        expect(await opened({ '': ['a'], one: ['b', 'c'] }, { ...NODES, 'scope:one': { x: 500, y: 100 } })).toEqual({ one: round });
        // One that holds them is the group's own.
        expect(await opened({ '': ['a'], one: ['b', 'c'] }, { ...NODES, 'scope:one': { x: 300, y: 100 } })).toEqual({ one: { x: 300, y: 100 } });
    });

    it('whose producer numbers its groups is where its members are, the new one where it was made', async () => {
        // `1` held b and is `2` now: a new group was written above it.
        expect(await opened({ '': ['a', 'c'], 1: [], 2: ['b'] }, { ...NODES, 'scope:1': { x: 380, y: 150 }, [NEW_GROUP_PLACE_KEY]: { x: 0, y: 500 } }))
            .toEqual({ 1: { x: 0, y: 500 }, 2: { x: 386, y: 162 } });
    });

    it('is the only kind read so: any other without a place has the diagram laid out again', async () => {
        expect(await opened({ '': ['a'], one: ['b', 'c'] }, NODES, false)).toBeUndefined();
        expect(await opened({ '': ['a', 'b', 'c'], new: [] }, NODES, false)).toBeUndefined();
        expect(await opened({ '': ['a'], one: ['b', 'c'] }, { ...NODES, 'scope:one': { x: 500, y: 100 } }, false)).toEqual({ one: { x: 500, y: 100 } });
    });

    it('gives a node a place under its title, inside its left edge', () => {
        const group: any = { type: WorkflowDiagramTypes.NODE_GROUP, position: { x: 100, y: 100 } };
        expect(placeInGroup(group, { x: 101, y: 103 })).toEqual({ x: 114, y: 138 });
        expect(placeInGroup(group, { x: 300, y: 200 })).toEqual({ x: 300, y: 200 });
    });
});
