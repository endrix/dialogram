/**
 * What the tests of the frames of an `if` and a loop share: the fixture
 * graphs, a layout as a first opening and Layout Diagram run it, a reopening
 * as the loader does it, and the conditions a drawing of them is held to.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { GEdge, GNode, GPort } from '@eclipse-glsp/server';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { headerTextWidth, portAnchor, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { frameLayoutOf, StructureFrameRule } from '../src/model/structure-frames';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { relativeToParent } from '../src/server/group-geometry';
import { nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { isArm, isControlFrame, settleStructureFrames } from '../src/server/structure-frame-geometry';
import { applyPersistedEdgeRoutes } from '../src/routing/persisted-edge-routes';
import { runBoundaryFlowLayout } from '../src/operations/boundary-flow-layout';

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

const FIXTURES = path.resolve(__dirname, 'fixtures/structure-frames');
export const CASES = ['loop-member-outside', 'loop-member-inside', 'branch', 'loop-in-loop', 'branch-in-loop', 'empty-loop'] as const;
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

/** Put saved places and routes back on a model built afresh, as the loader does. */
export function reopen(doc: PyGraphDocument, positions: Map<string, Point>, routes: Map<string, Point[]>): any {
    const root = build(doc);
    const apply = (element: any, parentOrigin: Point): void => {
        let origin = { x: parentOrigin.x + (element.position?.x ?? 0), y: parentOrigin.y + (element.position?.y ?? 0) };
        const key = typeof element.type === 'string' && element.type.startsWith('node:') ? nodeLayoutKeyOf(element) : undefined;
        if (key !== undefined && positions.has(key)) {
            element.position = relativeToParent(positions.get(key)!, parentOrigin);
            origin = positions.get(key)!;
        }
        for (const child of element.children ?? []) {
            apply(child, origin);
        }
    };
    apply(root, { x: 0, y: 0 });
    settleStructureFrames(root);
    applyPersistedEdgeRoutes(root, routes);
    return root;
}

/** Everything the drawing is: each node's and port's box, each route. */
export function drawing(root: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [id, element] of index(root)) {
        if (element instanceof GNode || element instanceof GPort) {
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
        // Its ports on its border, in the rows between its header and its arms.
        for (const port of (frame.children ?? []).filter((c): c is GPort => c instanceof GPort)) {
            const east = (port as any).layoutOptions?.['elk.port.side'] === 'EAST';
            expect(port.position.x, `${port.id} on its side`).toBe(east ? box.width - port.size.width / 2 : -port.size.width / 2);
            expect(port.position.y, `${port.id} under the header`).toBeGreaterThanOrEqual(WorkflowDiagramConstants.HEADER_HEIGHT_PX);
            expect(port.position.y + port.size.height, `${port.id} over the arms`).toBeLessThanOrEqual(layout.padding.top);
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
    }
}
