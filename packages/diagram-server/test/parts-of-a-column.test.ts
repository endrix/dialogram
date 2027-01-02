/**
 * The parts of a group that stacks them (`column`) never lie over one another:
 * not after a node in the upper one is moved and it grows, not when the layout
 * saved then is opened, and not in a record where they do. What goes down goes
 * with all it holds and the routes in it, its group grows round it, and no edge
 * is left behind.
 */
import 'reflect-metadata';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { GModelIndex } from '@eclipse-glsp/server';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import { GraphGModelSource } from '../src/model/graph-gmodel-source';
import { WorkflowChangeBoundsOperationHandler } from '../src/operations/change-bounds-handler';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../src/operations/reroute-edges-avoid-overlaps-handler';
import { applyPersistedEdgeRoutes } from '../src/routing/persisted-edge-routes';
import { WorkflowDiagramConfiguration } from '../src/server/diagram-configuration';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { absolutePosition, edgesAcross, relativeToParent, restoreGroupGeometry } from '../src/server/group-geometry';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes, collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

type Point = { x: number; y: number };
const GAP = WorkflowDiagramConstants.GROUP_PARTS_GAP_PX;
const node = (id: string): object => ({
    id, kind: 'task', label: id, type: 'T', scope: 'root',
    ports: [{ id: `${id}:In`, name: 'In', direction: 'in' as const }, { id: `${id}:Out`, name: 'Out', direction: 'out' as const }]
});
/** `from` into the one node of `yes`, and into the two of `no`, one after the other; out of each into `to`. */
const drawing = (column = true): any => convertToGModelRoot(new GraphGModelSource().transform({
    version: '1', graph: {
        id: 'wf', nodes: [node('from'), node('a'), node('b'), node('c'), node('to')],
        edges: [['from', 'a'], ['a', 'to'], ['from', 'b'], ['b', 'c'], ['c', 'to']]
            .map(([from, to]) => ({ id: `${from}-${to}`, from: `${from}:Out`, to: `${to}:In`, scope: 'root' })),
        subgraphs: [
            { id: 'root', kind: 'root' },
            { id: 'choice', kind: 'group', parent: 'root', label: 'if x', edgesThrough: true, column },
            { id: 'yes', kind: 'group', parent: 'choice', label: 'yes', nodes: ['a'], accepts: true },
            { id: 'no', kind: 'group', parent: 'choice', label: 'no', nodes: ['b', 'c'], accepts: true }
        ]
    }
} as any) as any);
const everything = (element: any): any[] => [element, ...(element.children ?? []).flatMap(everything)];
const edgesOf = (root: any): any[] => everything(root).filter(element => String(element.type).startsWith('edge'));
const groupOf = (root: any, scope: string): any => everything(root).find(element => element.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === scope);
const boxOf = (element: any): { x: number; y: number; right: number; foot: number } => {
    const { x, y } = absolutePosition(element);
    return { x, y, right: x + element.size.width, foot: y + element.size.height };
};
/** The gap between the two parts; each is in its group, and every edge ends on its ports. */
function gapIn(root: any): number {
    const [choice, yes, no] = ['choice', 'yes', 'no'].map(scope => boxOf(groupOf(root, scope)));
    for (const part of [yes, no]) {
        expect(part.x > choice.x && part.right < choice.right && part.foot < choice.foot, 'a part is in its group').toBe(true);
    }
    const byId = new Map(everything(root).map(element => [element.id, element]));
    for (const edge of edgesOf(root).filter(each => each.routingPoints?.length > 0)) {
        for (const [id, point] of [[edge.sourceId, edge.routingPoints[0]], [edge.targetId, edge.routingPoints.at(-1)]] as const) {
            const port = boxOf(byId.get(id));
            expect(point.x >= port.x - 1 && point.x <= port.right + 1 && point.y >= port.y - 1 && point.y <= port.foot + 1, `${edge.id} ends on ${id}`).toBe(true);
        }
    }
    return no.y - yes.foot;
}

async function laidOut(root: any) {
    const ids = new GModelIndex();
    ids.indexRoot(root);
    const find = (id: string): any => ids.find(id);
    const index = { get: find, find, findByClass: (id: string, cls: any) => find(id) instanceof cls ? find(id) : undefined };
    const model = { workflowName: 'wf', filePath: '/w/f.src', networkId: 'wf', sourceUri: 'file:///w/f.src' };
    const modelState: any = { root, index, get: (key: unknown) => key === WORKFLOW_NETWORK_MODEL_KEY ? model : undefined, set: () => undefined, updateRoot: () => undefined };
    await new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState).layout();
    const record: { positions: Map<string, Point> } = { positions: collectNodePositions(root) };
    const save = (_file: string, _id: string, positions: Map<string, Point>): void => { record.positions = new Map(positions); };
    const layoutPersistence = { loadLayout: async () => new Map(record.positions), saveLayout: save, saveLayoutImmediate: async (...args: Parameters<typeof save>) => save(...args) };
    const rerouteHandler = Object.assign(new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)(), { modelState, layoutPersistence });
    const handler: any = Object.assign(new (WorkflowChangeBoundsOperationHandler as any)(), {
        modelState, layoutPersistence, rerouteHandler, diagramConfiguration: new WorkflowDiagramConfiguration(),
        serializer: { createSchema: () => ({}), createRoot: () => root }
    });
    return {
        record,
        drop: async (element: any, dx: number, dy: number): Promise<void> => {
            await handler.createCommand({
                kind: 'changeBounds',
                newBounds: [{ elementId: element.id, newSize: { ...element.size }, newPosition: { x: element.position.x + dx, y: element.position.y + dy } }]
            }).execute();
        }
    };
}

/** The drawing opened from a record: its places, its routes. */
function openedFrom(positions: Map<string, Point>, routes: Map<string, Point[]>, column = true): { root: any; lowered: any[] } {
    const root = drawing(column);
    const place = (element: any, origin: Point): void => {
        const saved = nodeLayoutKeyOf(element) === undefined ? undefined : positions.get(nodeLayoutKeyOf(element)!);
        if (saved && String(element.type).startsWith('node')) {
            element.position = relativeToParent(saved, origin);
        }
        const here = { x: origin.x + (element.position?.x ?? 0), y: origin.y + (element.position?.y ?? 0) };
        (element.children ?? []).forEach((child: any) => place(child, here));
    };
    place(root, { x: 0, y: 0 });
    const lowered: any[] = [];
    restoreGroupGeometry(root, routes, undefined, lowered);
    applyPersistedEdgeRoutes(root, routes);
    edgesAcross(root, lowered).forEach(edge => { edge.routingPoints = []; });
    return { root, lowered };
}

describe('the parts of a column', () => {
    it('make room when the one above grows, and open as they were left', async () => {
        const root = drawing();
        const { drop, record } = await laidOut(root);
        expect(gapIn(root)).toBe(GAP);
        const [no, inNo] = [groupOf(root, 'no'), edgesOf(root).find(edge => edge.sourceId === 'b_port_Out')];
        const before = { at: boxOf(no), route: inNo.routingPoints.map((point: Point) => ({ ...point })) };
        await drop(everything(root).find(element => element.id === 'a'), 0, 90);
        expect(gapIn(root)).toBeGreaterThanOrEqual(GAP);
        // It went straight down, what is in it with it.
        const by = boxOf(no).y - before.at.y;
        expect(by).toBeGreaterThan(60);
        expect(boxOf(no).x).toBe(before.at.x);
        expect(inNo.routingPoints).toEqual(before.route.map(({ x, y }: Point) => ({ x, y: y + by })));
        // The record has them there.
        const again = openedFrom(record.positions, collectEdgeRoutes(root));
        expect(again.lowered).toEqual([]);
        expect(boxOf(groupOf(again.root, 'no'))).toEqual(boxOf(no));
        expect(gapIn(again.root)).toBe(gapIn(root));
    });

    it('are put one under the other where a record has one over the other, in the order given', async () => {
        const root = drawing();
        const { record } = await laidOut(root);
        const routes = collectEdgeRoutes(root);
        const inNo = edgesOf(root).find(edge => edge.sourceId === 'b_port_Out');
        const up = 40;
        const keys = ['no', 'b', 'c'].map(name => nodeLayoutKeyOf(name === 'no' ? groupOf(root, 'no') : everything(root).find(element => element.id === name))!);
        keys.forEach(key => record.positions.set(key, { x: record.positions.get(key)!.x, y: record.positions.get(key)!.y - up }));
        const same = (route: Point[]): boolean => JSON.stringify(route) === JSON.stringify(inNo.routingPoints.map(({ x, y }: Point) => ({ x, y })));
        const moved = new Map([...routes].map(([key, route]) => [key, same(route) ? route.map(({ x, y }) => ({ x, y: y - up })) : route]));
        expect([...routes.values()].filter(same)).toHaveLength(1);
        const { root: opened, lowered } = openedFrom(record.positions, moved);
        expect(lowered).toEqual([groupOf(opened, 'no')]);
        expect(gapIn(opened)).toBe(GAP);
        expect(same(edgesOf(opened).find(edge => edge.sourceId === 'b_port_Out').routingPoints), 'the edge in it went with it').toBe(true);
        // Any other group is opened as the record has it.
        const other = openedFrom(record.positions, moved, false);
        expect(other.lowered).toEqual([]);
        expect(boxOf(groupOf(other.root, 'no')).y).toBe(boxOf(groupOf(root, 'no')).y - up);
    });
});
