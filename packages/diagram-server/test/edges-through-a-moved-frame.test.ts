/**
 * An edge drawn through a frame as one line stays one line when a node in the
 * frame is moved, and when the layout saved by such a move is opened.
 *
 * The edge is cut where it crosses a border, and each piece is routed by
 * itself. The router led every piece to a border from its outer side, so the
 * piece inside ran past the border and came back: where no dot marks the
 * border, the line was seen to double back.
 */
import 'reflect-metadata';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { GModelIndex } from '@eclipse-glsp/server';
import { GraphGModelSource, type PyGraphScope } from '../src/model/graph-gmodel-source';
import { WorkflowChangeBoundsOperationHandler } from '../src/operations/change-bounds-handler';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../src/operations/reroute-edges-avoid-overlaps-handler';
import { applyPersistedEdgeRoutes } from '../src/routing/persisted-edge-routes';
import { WorkflowDiagramConfiguration } from '../src/server/diagram-configuration';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes } from '../src/server/layout-snapshot';

process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR ??= path.resolve(__dirname, '../../../vendor/libavoid');

type Point = { x: number; y: number };
const node = (id: string) => ({
    id, kind: 'task', label: id, type: 'T', scope: 'root',
    ports: [{ id: `${id}:In`, name: 'In', direction: 'in' as const }, { id: `${id}:Out`, name: 'Out', direction: 'out' as const }]
});
/** `from` into `in` into `to`, `in` being in a frame in a frame, both of which say `fields`. */
const drawing = (fields: Partial<PyGraphScope>): any => convertToGModelRoot(new GraphGModelSource().transform({
    version: '1', graph: {
        id: 'wf', nodes: [node('from'), node('in'), node('to')],
        edges: [{ id: 'e1', from: 'from:Out', to: 'in:In', scope: 'root' }, { id: 'e2', from: 'in:Out', to: 'to:In', scope: 'root' }],
        subgraphs: [
            { id: 'root', kind: 'root' },
            { id: 'choice', kind: 'group', parent: 'root', label: 'if a', ...fields },
            { id: 'yes', kind: 'group', parent: 'choice', label: 'yes', nodes: ['in'], ...fields }
        ]
    }
} as any) as any);
const everything = (element: any): any[] => [element, ...(element.children ?? []).flatMap(everything)];
const edgesOf = (root: any): any[] => everything(root).filter(element => String(element.type).startsWith('edge'));

/** `root` laid out, with the handler a drop goes through; `drop` is one of `in` by (`dx`, `dy`). */
async function opened(root: any): Promise<{ root: any; drop: (dx: number, dy: number) => Promise<void> }> {
    const ids = new GModelIndex();
    ids.indexRoot(root);
    const index = {
        get: (id: string) => ids.find(id), find: (id: string) => ids.find(id),
        findByClass: (id: string, cls: any) => { const element = ids.find(id); return element instanceof cls ? element : undefined; }
    };
    const modelState: any = { root, index, get: () => undefined, set: () => undefined, updateRoot: () => undefined };
    await new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState).layout();
    const layoutPersistence = { loadLayout: async () => new Map(), saveLayout: () => undefined, saveLayoutImmediate: async () => undefined };
    const rerouteHandler = Object.assign(new (WorkflowRerouteEdgesAvoidOverlapsOperationHandler as any)(), { modelState, layoutPersistence });
    const handler: any = Object.assign(new (WorkflowChangeBoundsOperationHandler as any)(), {
        modelState, layoutPersistence, rerouteHandler, diagramConfiguration: new WorkflowDiagramConfiguration(),
        // The whole drawing, whose change the command records.
        serializer: { createSchema: () => ({}), createRoot: () => root }
    });
    return {
        root,
        async drop(dx, dy) {
            const moved: any = index.find('in');
            await handler.createCommand({
                kind: 'changeBounds', newBounds: [{ elementId: 'in', newSize: { ...moved.size }, newPosition: { x: moved.position.x + dx, y: moved.position.y + dy } }]
            }).execute();
        }
    };
}

/** How far the line of each of the two edges, its pieces one after another, goes back to the left. */
function backwards(root: any): number[] {
    const pieces = edgesOf(root);
    return ['from', 'in'].map(source => {
        const line: Point[][] = [];
        for (let piece = pieces.find(edge => edge.sourceId === `${source}_port_Out`); piece; piece = pieces.find(edge => edge.sourceId === piece.targetId)) {
            line.push(piece.routingPoints);
        }
        // One to each border, and one from the last.
        expect(line).toHaveLength(3);
        return line.flat().reduce((back, point, i, points) => back + Math.max(0, (points[i - 1]?.x ?? point.x) - point.x), 0);
    });
}

describe('an edge through a frame', () => {
    it('does not run back at a border once a node in the frame was moved', async () => {
        const { root, drop } = await opened(drawing({ edgesThrough: true }));
        expect(backwards(root)).toEqual([0, 0]);
        for (const [dx, dy] of [[6, 10], [3, -4], [12, 30]]) {
            await drop(dx, dy);
            expect(backwards(root), `${dx}, ${dy}`).toEqual([0, 0]);
        }
    });

    it('opens as one line from a layout saved when it ran back, a frame that marks its border as it was saved', async () => {
        // A frame that says nothing of its edges is routed as it always was: so were all of them.
        const { root, drop } = await opened(drawing({}));
        await drop(6, 10);
        const saved = collectEdgeRoutes(root);
        const before = backwards(root);
        expect(Math.min(...before)).toBeGreaterThan(0);
        const again = (fields: Partial<PyGraphScope>): any => {
            const opening = drawing(fields);
            const placed = new Map(everything(root).map(element => [element.id, element]));
            for (const element of everything(opening)) {
                const { position, size } = placed.get(element.id);
                Object.assign(element, position && { position: { ...position } }, size && { size: { ...size } });
            }
            applyPersistedEdgeRoutes(opening, saved);
            return opening;
        };
        expect(backwards(again({ edgesThrough: true }))).toEqual([0, 0]);
        expect(backwards(again({}))).toEqual(before);
    });
});
