/**
 * An open diagram, as an editor has it: laid out, saved, opened from that
 * record, and measured and routed after each step (an edit, a drag), with the
 * storage, the handlers, the router and the undo that an editor runs.
 */
import 'reflect-metadata';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { expect } from 'vitest';
import { DefaultGModelSerializer, GModelIndex, GNode, ServerLayoutKind, type GModelElement } from '@eclipse-glsp/server';
import { groupIdsOf, WORKFLOW_LAYOUT_PERSISTENCE_KEY, WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '../src/model/graph-gmodel-source';
import { WorkflowChangeBoundsOperationHandler } from '../src/operations/change-bounds-handler';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../src/operations/reroute-edges-avoid-overlaps-handler';
import { routeKeysOfEdgesAt } from '../src/routing/persisted-edge-routes';
import { WorkflowCommandStack } from '../src/server/command-stack';
import { WorkflowDiagramConfiguration } from '../src/server/diagram-configuration';
import { groupPlaceKeyOf, NEW_GROUP_PLACE_KEY } from '../src/server/frame-places';
import { edgesThroughFrames } from '../src/server/frames-beside';
import { groupsBeforeAnEdit } from '../src/server/group-ids';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { recordPlace, type RecordedPlace } from '../src/server/recorded-place';
import { boxOf, build, drawing, index, layOut, nodes, overlap, type Point } from './structure-frames-helpers';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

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

/** `document`, of a producer that says which version of its source it has drawn: one word for one text. */
export function versioned(document: PyGraphDocument, file = '/w/flow.src'): PyGraphDocument {
    const word = createHash('sha256').update(JSON.stringify(document)).digest('hex');
    return { ...document, graph: { ...document.graph, meta: { ...document.graph.meta, sourceRevisions: { [file]: word } } } };
}

/** The diagram of `first`, laid out and then opened; each `shown` is a drawing of what its source is by then, measured and routed. */
export async function windowOn(first: PyGraphDocument, change: (root: any) => void = () => undefined, file = '/w/flow.src') {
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
    // As in an editor: every command that is recorded leaves another root, made from the one before.
    const serializer = Object.assign(new DefaultGModelSerializer(), { diagramConfiguration: new WorkflowDiagramConfiguration() });
    const rerouteHandler = Object.assign(new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)(), { modelState, layoutPersistence, serializer });
    const submission: any = Object.assign(new (WorkflowModelSubmissionHandler as any)(), {
        modelState, layoutPersistence, rerouteHandler, layoutEngine: { layout: async () => { throw new Error('laid out again whole'); } },
        diagramConfiguration: { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false },
        serializer, commandStack: { isDirty: false }, requestModelAction: { requestId: 'r' },
        agentEditSignal: { isPending: () => false, consumePending: () => false, markPending: () => undefined, noteSourceReloaded: () => undefined }
    });
    const shown = async (): Promise<Record<string, unknown>> => {
        await storage.loadSourceModelDocument({ options: {} }, `file://${file}`);
        expect(state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasPersistedLayout, 'the saved places are used').toBe(true);
        state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).hasClientBounds = true;
        await submission.submitModelDirectly();
        return seen(root);
    };
    await shown();
    const changeBounds = (): any => Object.assign(new (WorkflowChangeBoundsOperationHandler as any)(), {
        modelState, layoutPersistence, rerouteHandler, diagramConfiguration: new WorkflowDiagramConfiguration(), serializer
    });
    const stack = Object.assign(new WorkflowCommandStack(), { modelState, layoutPersistence });
    return {
        shown, stack, record, storage, changeBounds, root: () => root, nodes: () => nodes(root), drawn: () => seen(root),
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
        /** The model the view is sent after a command, as it shows it. */
        sent: async (): Promise<any> => serializer.createRoot((await submission.submitModelDirectly()).find((action: any) => action.newRoot).newRoot),
        /** What lies over what in the drawing, and which edges run through a frame they have no end in. */
        faults: (): string[] => [
            ...nodes(root).flatMap((node, k) => nodes(root).slice(k + 1)
                .filter(other => other.parent === node.parent && overlap(boxOf(node), boxOf(other))).map(other => `${node.id} over ${other.id}`)),
            ...edgesThroughFrames(root).map(edge => `${edge.id} through a frame`)
        ],
        /** The view drawn while its source does not build. */
        failed: async (): Promise<Record<string, unknown>> => {
            const was = source;
            source = { version: '1', failed: true, errors: [{ message: 'a line cut short', line: 3 }], graph: { id: 'g', nodes: [], edges: [] } } as unknown as PyGraphDocument;
            try {
                return await shown();
            } finally {
                source = was;
            }
        },
        /** The source written by hand, outside the diagram. */
        write: (written: PyGraphDocument): void => { source = written; },
        /** An edit whose producer writes `written` and answers `diagnostic`, with a place saved before it: of a group it makes, or under `key`, for the node the layout has under `node`. */
        edit: async (written: PyGraphDocument, diagnostic: object = {}, at?: Point, key = NEW_GROUP_PLACE_KEY, node = key): Promise<void> => {
            const was = source;
            let placed: RecordedPlace | undefined;
            await stack.execute({
                execute: async () => {
                    const scope = written.graph.nodes.find(({ id }) => id === key || id === node)?.scope;
                    const into = scope === undefined ? undefined : scope === 'root' ? '' : groupPlaceKeyOf(String(scope));
                    // (As the handler of a move asks: the routes at the node are of where it was.)
                    const moved = nodes(root).find(each => nodeLayoutKeyOf(each) === node);
                    placed = at && await recordPlace(modelState, layoutPersistence, key, at, moved && routeKeysOfEdgesAt(root, moved), node, into);
                    const answered = groupsBeforeAnEdit(modelState);
                    source = written;
                    answered({ status: 'ok', diagnostic });
                    placed?.written!(groupIdsOf({ diagnostic }).made);
                },
                undo: async () => { await placed?.undo(); source = was; },
                redo: async () => { await placed?.redo(); source = written; }
            });
        },
        /** What the view asks for once a drop has landed: the routes of the edges between the node dropped and another. */
        routesAfterADrop: async (id: string): Promise<void> => {
            const isEndOf = (port: string): boolean => find(port)?.parent.id === id;
            const elementIds = [...index(root).values()].filter(element => element.sourceId && (isEndOf(element.sourceId) || isEndOf(element.targetId))).map(edge => edge.id);
            expect(elementIds).not.toEqual([]);
            await (await rerouteHandler.createCommand({ kind: rerouteHandler.operationType, elementIds, trigger: 'finished' }))?.execute();
        },
        drag: async (id: string, dx: number, dy: number): Promise<void> => {
            const node = find(id) as GNode;
            await stack.execute(changeBounds().createCommand({
                kind: 'changeBounds', newBounds: [{ elementId: id, newSize: { ...node.size }, newPosition: { x: node.position.x + dx, y: node.position.y + dy } }]
            }));
        }
    };
}
