/**
 * What the tests of the frames of an `if` and a loop share: the fixture
 * graphs, a layout as a first opening and Layout Diagram run it, a reopening
 * as the loader does it, and the conditions a drawing of them is held to.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { GEdge, GModelIndex, GNode, GPort } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { headerHeight, headerTextWidth, portAnchor, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { frameLayoutOf, INWARD_PORT_ARG, StructureFrameRule } from '../src/model/structure-frames';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { isArm, isControlFrame } from '../src/server/structure-frame-geometry';
import { runBoundaryFlowLayout } from '../src/operations/boundary-flow-layout';

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

const FIXTURES = path.resolve(__dirname, 'fixtures/structure-frames');
export const CASES = ['loop-member-outside', 'loop-member-inside', 'branch', 'loop-in-loop', 'branch-in-loop', 'empty-loop', 'loop-two-members'] as const;
export const load = (name: string): PyGraphDocument => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));

export function index(element: any, map = new Map<string, any>()): Map<string, any> {
    map.set(element.id, element);
    for (const child of element.children ?? []) {
        index(child, map);
    }
    return map;
}
export function absolute(element: any): Point {
    let x = 0;
    let y = 0;
    for (let current = element; current; current = current.parent) {
        x += current.position?.x ?? 0;
        y += current.position?.y ?? 0;
    }
    return { x, y };
}
export const boxOf = (element: any): Box => ({ ...absolute(element), width: element.size?.width ?? 0, height: element.size?.height ?? 0 });
export const overlap = (a: Box, b: Box): boolean =>
    a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01;
export const inside = (inner: Box, outer: Box): boolean =>
    inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01
    && inner.x + inner.width <= outer.x + outer.width + 0.01 && inner.y + inner.height <= outer.y + outer.height + 0.01;

export const build = (doc: PyGraphDocument): any => convertToGModelRoot(new GraphGModelSource().transform(doc) as any);

/** Lay `root` out as a first opening and Layout Diagram do. */
export async function layOut(root: any): Promise<void> {
    const ids = index(root);
    const modelState: any = { root, index: { get: (id: string) => ids.get(id), find: (id: string) => ids.get(id), findByClass: (id: string) => ids.get(id) } };
    const engine = new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState);
    await runBoundaryFlowLayout(root, engine);
}

/**
 * A storage that opens `doc` as the editor does
 * (`WorkflowSourceModelStorage.loadSourceModelDocument`), with a record that
 * holds `positions` and `routes`, and lists what it is asked to write.
 */
export async function openThroughStorage(doc: PyGraphDocument, positions?: Map<string, Point>, routes?: Map<string, Point[]>): Promise<{ root: any; storage: any; written: string[] }> {
    const { WorkflowSourceModelStorage } = await import('../src/server/diagram-glsp-module');
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = { getGraph: async () => JSON.parse(JSON.stringify(doc)) };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x' };
    const state = new Map<unknown, unknown>();
    let root: any;
    const ids = (): GModelIndex => {
        const at = new GModelIndex();
        at.indexRoot(root);
        return at;
    };
    storage.modelState = {
        set: (k: unknown, v: unknown) => state.set(k, v),
        get: (k: unknown) => state.get(k),
        updateRoot: (r: unknown) => { root = r; },
        get root() { return root; },
        index: { get: (id: string) => ids().get(id), find: (id: string) => ids().find(id), findByClass: (id: string) => ids().find(id) }
    };
    const written: string[] = [];
    const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
    storage.layoutPersistence = new Proxy({
        loadLayout: async () => positions ? new Map([...positions].map(([k, v]) => [k, { ...v }])) : undefined,
        loadEdgeRoutes: async () => routes ? new Map([...routes].map(([k, v]) => [k, copy(v)])) : undefined,
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined,
        loadUnwrittenStates: async () => undefined
    } as Record<string, unknown>, {
        get: (target, name: string) => name in target ? target[name] : (...args: unknown[]) => { written.push(name); void args; return undefined; }
    });
    storage.publishGraphDiagnostics = async () => undefined;
    storage.applyViewerOverlayToEdges = async () => undefined;
    storage.applyAgentContextToNodes = async () => undefined;
    storage.attachWorkflowRunHistory = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];
    await storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');
    return { get root() { return root; }, storage, written };
}

/** Open a saved layout again, as the editor opens it. */
export async function reopen(doc: PyGraphDocument, positions: Map<string, Point>, routes: Map<string, Point[]>): Promise<any> {
    return (await openThroughStorage(doc, positions, routes)).root;
}

/** Everything the drawing is: each node's and port's box, each route. */
export function drawing(root: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [id, element] of index(root)) {
        if (element instanceof GNode || element instanceof GPort || (element.parent instanceof GPort && isControlFrame(element.parent.parent))) {
            // A frame's port's name with it: a layout and an opening put it alike.
            out[id] = boxOf(element);
        } else if (element instanceof GEdge) {
            out[id] = (element as any).routingPoints;
        }
    }
    return out;
}

export const nodes = (root: any): GNode[] => [...index(root).values()].filter((e): e is GNode => e instanceof GNode);
export const ancestorsOf = (element: any): Set<any> => {
    const out = new Set<any>();
    for (let current = element.parent; current; current = current.parent) {
        out.add(current);
    }
    return out;
};

/** The lines of a control frame's header: its name, and its condition or what it runs over. */
export function headerLinesOf(frame: GNode): number {
    const header = (frame.children ?? []).find((c: any) => c.type === WorkflowDiagramTypes.COMPARTMENT_HEADER) as any;
    return (header?.children ?? []).filter((c: any) => typeof c.text === 'string' && c.text.trim() !== '').length;
}

/** A frame's header band alone: what no edge crosses. */
export function headerBandOf(frame: GNode): Box {
    const box = boxOf(frame);
    return { ...box, height: isControlFrame(frame) ? headerHeight(headerLinesOf(frame)) : StructureFrameRule.ARM_HEADER_PX };
}

/** Whether the square segment from `a` to `b` passes through the inside of `box`. */
export function crosses(a: Point, b: Point, box: Box): boolean {
    const e = 0.5;
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return x0 < box.x + box.width - e && x1 > box.x + e && y0 < box.y + box.height - e && y1 > box.y + e;
}

const isInward = (port: any): boolean => port?.args?.[INWARD_PORT_ARG] === true;
const isBranchPort = (port: any): boolean => typeof port?.args?.[WorkflowDiagramMetadata.STRUCTURE_BRANCH] === 'string';

/** A frame's band: a control frame's header and its ports' rows; an arm's header. */
export function bandOf(frame: GNode): Box {
    const box = boxOf(frame);
    const layout = frameLayoutOf(frame as any)!;
    const height = isControlFrame(frame) ? layout.padding.top : StructureFrameRule.ARM_HEADER_PX;
    return { ...box, height };
}

/** The measured conditions of a drawing of `doc`. */
export function expectWellDrawn(doc: PyGraphDocument, root: any): void {
    const all = nodes(root);
    const ids = index(root);
    // Every member is in its arm, every arm in its frame.
    for (const scope of doc.graph.subgraphs ?? []) {
        if (!scope.controlNodeId) {
            continue;
        }
        const arm = ids.get(`scope:${scope.id}`);
        expect(isArm(arm), `${scope.id} is an arm`).toBe(true);
        expect(isControlFrame(arm.parent), `${scope.id} in its frame`).toBe(true);
        expect(inside(boxOf(arm), boxOf(arm.parent)), `${scope.id} inside its frame`).toBe(true);
        for (const member of scope.nodes) {
            const node = all.find(n => (n.args as Record<string, unknown> | undefined)?.['wf:graphNodeId'] === member);
            expect(node, `${member} drawn`).toBeDefined();
            expect(node!.parent, `${member} held by its arm`).toBe(arm);
            const memberBox = boxOf(node);
            expect(inside(memberBox, boxOf(arm)), `${member} inside its arm`).toBe(true);
            expect(overlap(memberBox, bandOf(arm)), `${member} clear of its arm's header`).toBe(false);
        }
    }
    // No node over another, nor over a frame's band, unless one holds the other.
    for (const a of all) {
        for (const b of all) {
            if (a === b || ancestorsOf(a).has(b) || ancestorsOf(b).has(a)) {
                continue;
            }
            expect(overlap(boxOf(a), boxOf(b)), `${a.id} over ${b.id}`).toBe(false);
        }
        if (isArm(a) || isControlFrame(a)) {
            for (const b of all) {
                if (b !== a && ancestorsOf(b).has(a)) {
                    expect(overlap(boxOf(b), bandOf(a)), `${b.id} over the band of ${a.id}`).toBe(false);
                }
            }
        }
    }
    for (const frame of all.filter(isControlFrame)) {
        const box = boxOf(frame);
        const layout = frameLayoutOf(frame as any)!;
        // Its header's lines fit in it.
        const header = (frame.children ?? []).find((c: any) => c.type === WorkflowDiagramTypes.COMPARTMENT_HEADER) as any;
        for (const label of header?.children ?? []) {
            expect(headerTextWidth(label.text) + WorkflowDiagramConstants.HEADER_LABEL_EXTRA_WIDTH_PX, `${frame.id} header ${label.text}`)
                .toBeLessThanOrEqual(box.width);
        }
        // Its header says its name and, on a second line, its condition or
        // what it runs over.
        const lines = headerLinesOf(frame);
        expect(lines, `${frame.id} header lines`).toBe(2);
        // Its ports on its border, in the rows between its header and its arms.
        const ports = (frame.children ?? []).filter((c): c is GPort => c instanceof GPort);
        for (const port of ports) {
            const east = (port as any).layoutOptions?.['elk.port.side'] === 'EAST';
            expect(port.position.x, `${port.id} on its side`).toBe(east ? box.width - port.size.width / 2 : -port.size.width / 2);
            expect(port.position.y, `${port.id} under the header's last line`).toBeGreaterThanOrEqual(headerHeight(lines));
            expect(port.position.y + port.size.height, `${port.id} over the arms`).toBeLessThanOrEqual(layout.padding.top);
        }
        // On each side, the node's own ports first, then the arms' ports, then
        // (on the left) the inward ones: no two in one row.
        for (const east of [false, true]) {
            const side = ports.filter(port => ((port as any).layoutOptions?.['elk.port.side'] === 'EAST') === east);
            const rows = [side.filter(p => !isBranchPort(p) && !isInward(p)), side.filter(isBranchPort), side.filter(isInward)];
            for (let k = 1; k < rows.length; k++) {
                const above = Math.max(-Infinity, ...rows.slice(0, k).flat().map(p => p.position.y + p.size.height));
                for (const port of rows[k]) {
                    expect(port.position.y, `${port.id} in a row under the ports before it`).toBeGreaterThan(above);
                }
            }
            expect(new Set(side.map(p => p.position.y)).size, `${frame.id} one port a row`).toBe(side.length);
        }
        // An inward port's name outside the frame, on its left, over nothing.
        for (const port of ports.filter(isInward)) {
            const label = (port.children ?? [])[0];
            const at = boxOf(label);
            expect(at.x + at.width, `${port.id}'s name outside its frame`).toBeLessThanOrEqual(box.x + 0.01);
            for (const other of all) {
                if (!ancestorsOf(frame).has(other)) {
                    expect(overlap(at, boxOf(other)), `${port.id}'s name over ${other.id}`).toBe(false);
                }
            }
        }
    }
    // Every edge ends where its ports are.
    for (const edge of [...ids.values()].filter((e): e is GEdge => e instanceof GEdge)) {
        const points = (edge as any).routingPoints as Point[];
        expect(points?.length, `${edge.id} routed`).toBeGreaterThanOrEqual(2);
        const anchor = (id: string) => {
            const port = ids.get(id);
            return portAnchor({ absolute: absolute(port), size: port.size, direction: port.args?.[WorkflowDiagramMetadata.PORT_DIRECTION], side: port.args?.[WorkflowDiagramMetadata.PORT_SIDE], type: port.type });
        };
        const [from, to] = [anchor(edge.sourceId), anchor(edge.targetId)];
        expect(Math.hypot(points[0].x - from.x, points[0].y - from.y), `${edge.id} leaves its port`).toBeLessThan(0.5);
        const last = points[points.length - 1];
        expect(Math.hypot(last.x - to.x, last.y - to.y), `${edge.id} reaches its port`).toBeLessThan(0.5);
        for (let k = 1; k < points.length; k++) {
            const [a, b] = [points[k - 1], points[k]];
            expect(Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5, `${edge.id} segment ${k} square`).toBe(true);
        }
        // Never back along the line it came on.
        for (let k = 2; k < points.length; k++) {
            const [a, b, c] = [points[k - 2], points[k - 1], points[k]];
            const back = (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5 && (b.x - a.x) * (c.x - b.x) < 0)
                || (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5 && (b.y - a.y) * (c.y - b.y) < 0);
            expect(back, `${edge.id} turns back at point ${k - 1}`).toBe(false);
        }
        // Through no node and no header band.
        const ends = new Set([ids.get(edge.sourceId)?.parent, ids.get(edge.targetId)?.parent]);
        for (const node of all) {
            const leaf = !(node.children ?? []).some((c: any) => c instanceof GNode);
            const boxes = [
                ...(leaf && !ends.has(node) && !isArm(node) && !isControlFrame(node) ? [boxOf(node)] : []),
                ...(isArm(node) || isControlFrame(node) ? [headerBandOf(node)] : [])
            ];
            for (const box of boxes) {
                for (let k = 1; k < points.length; k++) {
                    expect(crosses(points[k - 1], points[k], box), `${edge.id} segment ${k} through ${node.id}`).toBe(false);
                }
            }
        }
        // From a frame's own port to a node inside that frame: inside the
        // frame all the way.
        const source = ids.get(edge.sourceId);
        if (isControlFrame(source?.parent) && ancestorsOf(ids.get(edge.targetId)).has(source.parent)) {
            const frame = boxOf(source.parent);
            for (const point of points) {
                expect(inside({ ...point, width: 0, height: 0 }, frame), `${edge.id} at ${point.x},${point.y} inside its frame`).toBe(true);
            }
        }
    }
}
