/**
 * An edge between two nodes of one frame stays in the frame and off its title,
 * where the nodes stand in rows: from the end of one row to the start of the
 * next, and from a node past the others to the border. The router went round
 * all of them, out at the left and over the title.
 */
import 'reflect-metadata';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GModelIndex } from '@eclipse-glsp/server';
import { WorkflowDiagramConstants } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphScope } from '../src/model/graph-gmodel-source';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../src/operations/reroute-edges-avoid-overlaps-handler';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { absolutePosition, edgesOutOfTheirBlock, restoreGroupGeometry } from '../src/server/group-geometry';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const ROWS = [['a', 'b', 'c'], ['d'], ['e'], ['f']];
const EDGES = [['from', 'a'], ['a', 'b'], ['b', 'c'], ['a', 'd'], ['b', 'e'], ['c', 'f'], ['c', 'to'], ['a', 'to'], ['from', 'e']];
/** A frame of four rows, a pad from its border and `pitch` apart, a node on each side of it. */
function drawing(fields: Partial<PyGraphScope>, pad: number, pitch: number): any {
    const names = ['from', 'to', ...ROWS.flat()];
    const root: any = convertToGModelRoot(new GraphGModelSource().transform({
        version: '1', graph: {
            id: 'wf',
            nodes: names.map(id => ({
                id, kind: 'task', label: id, type: 'T', scope: 'root',
                ports: [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }]
            })),
            edges: EDGES.map(([from, to]) => ({ id: `${from}-${to}`, from: `${from}:Out`, to: `${to}:In`, scope: 'root' })),
            subgraphs: [{ id: 'root', kind: 'root' }, { id: 'loop', kind: 'group', parent: 'root', label: 'for i in x', nodes: ROWS.flat(), ...fields }]
        }
    } as any) as any);
    const all = everything(root);
    const at = (id: string, x: number, y: number): void => { all.find(element => element.id === id).position = { x, y }; };
    all.find(element => element.type === 'node:group').position = { x: 300, y: 40 };
    ROWS.forEach((row, k) => row.forEach((id, n) => at(id, pad + n * 220, WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + 14 + k * pitch)));
    at('from', 0, 100);
    at('to', 1300, 100);
    restoreGroupGeometry(root);
    return root;
}
const everything = (element: any): any[] => [element, ...(element.children ?? []).flatMap(everything)];
const edgesOf = (root: any): any[] => everything(root).filter(element => String(element.type).startsWith('edge'));
const boxOf = (element: any): Box => ({ ...absolutePosition(element), ...element.size });

async function routed(root: any): Promise<Map<string, Point[]>> {
    const ids = new GModelIndex();
    ids.indexRoot(root);
    const find = (id: string): any => ids.find(id);
    const modelState: any = {
        root, get: () => undefined, set: () => undefined,
        index: { get: find, find, findByClass: (id: string, cls: any) => find(id) instanceof cls ? find(id) : undefined }
    };
    const handler: any = Object.assign(new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)(), { modelState, layoutPersistence: {} });
    await handler.runReroute({ kind: 'dialogram.rerouteEdgesAvoidOverlaps', isOperation: true, elementIds: [], preview: true });
    return new Map(edgesOf(root).map(edge => [edge.id, edge.routingPoints]));
}

/** What is wrong with the routes of the edges, or pieces of one, that have both ends in the frame. */
function faults(root: any): string[] {
    const all = everything(root);
    const group = all.find(element => element.type === 'node:group');
    const frame = boxOf(group);
    const title = frame.y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX;
    const isIn = (id: string): boolean => { for (let at = all.find(element => element.id === id); at; at = at.parent) { if (at === group) { return true; } } return false; };
    const nodes: Box[] = group.children.filter((child: any) => String(child.type).startsWith('node')).map(boxOf);
    return edgesOf(root).filter(edge => isIn(edge.sourceId) && isIn(edge.targetId)).flatMap(edge => {
        const points: Point[] = edge.routingPoints;
        const said: string[] = [];
        points.forEach((to, k) => {
            const from = points[k - 1] ?? to;
            const [left, top, right, foot] = [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)];
            if (top < title) { said.push('over the title'); }
            // (A port is half outside its node, or its border.)
            if (left < frame.x - 5 || right > frame.x + frame.width + 5 || foot > frame.y + frame.height) { said.push('out of the frame'); }
            if (right - left > 0.5 && foot - top > 0.5) { said.push('slanted'); }
            if (nodes.some(node => left < node.x + node.width && right > node.x && top < node.y + node.height && foot > node.y)) { said.push('over a node'); }
        });
        return [...new Set(said)].map(fault => `${edge.id}: ${fault}`);
    });
}

describe('the edges of one frame', () => {
    it.each([
        ['as the layout leaves them', 23, 94], ['as near as the padding allows', 14, 94], ['in rows near each other', 23, 74]
    ])('stay in it and off its title, the nodes %s', async (_name, pad, pitch) => {
        for (const fields of [{ accepts: true }, { accepts: true, edgesThrough: true }]) {
            const root = drawing(fields, pad, pitch);
            const routes = await routed(root);
            expect([...routes.values()].every(route => route?.length > 1)).toBe(true);
            expect(faults(root)).toEqual([]);
        }
    });

    it('are routed again where a layout saved before has them out of it, and the frame is round those that go back under its nodes', async () => {
        const plain = drawing({}, 23, 94);
        const saved = await routed(plain);
        const opened = (routes: Map<string, Point[]>): any => {
            const root = drawing({ accepts: true }, 23, 94);
            restoreGroupGeometry(root, new Map(routes));
            edgesOf(root).forEach(edge => { edge.routingPoints = routes.get(edge.id)!.map(point => ({ ...point })); });
            return root;
        };
        const again = edgesOutOfTheirBlock(opened(saved)).map(edge => edge.id);
        expect(again).toContain('a-d');
        expect(again).not.toContain('a-b');
        expect(edgesOutOfTheirBlock(plain)).toEqual([]);
        // As it is routed now it is kept.
        const now = await routed(drawing({ accepts: true }, 23, 94));
        expect(edgesOutOfTheirBlock(opened(now))).toEqual([]);
        // Under the last row, past the padding: the frame has it in it.
        const frame = (root: any): Box => boxOf(everything(root).find(element => element.type === 'node:group'));
        const { y, height } = frame(opened(now));
        const under = y + height + 20;
        const back = now.get('a-d')!;
        const low = new Map([...now, ['a-d', [back[0], { x: back[0].x + 8, y: back[0].y }, { x: back[0].x + 8, y: under }, { x: back.at(-1)!.x - 8, y: under }, { x: back.at(-1)!.x - 8, y: back.at(-1)!.y }, back.at(-1)!]]] as Array<[string, Point[]]>);
        expect(frame(opened(low)).height).toBe(height + 24);
        expect(edgesOutOfTheirBlock(opened(low))).toEqual([]);
    });

    it('are routed as before in any other frame', async () => {
        const root = drawing({}, 23, 94);
        await routed(root);
        expect(faults(root)).toContain('a-d: over the title');
    });
});
