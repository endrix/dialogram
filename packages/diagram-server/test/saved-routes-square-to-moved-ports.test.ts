import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GEdge, GModelIndex, GModelRoot, GNode } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata, type NodePictureSpec } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import type { PictureOptions } from '../src/model/node-pictures';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { applyPersistedEdgeRoutes, edgeSignatureFromArgs, portAnchorAbsolute, type Point } from '../src/routing/persisted-edge-routes';

/**
 * A saved route whose port has moved since it was saved is drawn
 * orthogonal again: a viewer that grows at its first picture, a layout saved
 * with the earlier arrangement of a picture node, a record written by hand,
 * and the pictures turned off. The nodes keep their places, a route whose
 * ports did not move is put back as it was saved, and nothing is listed for
 * the routing that writes the record.
 */

const FAMILIES = [{ annotation: 'display', color: '#49a6b8' }];
const VIEWER: NodePictureSpec[] = [{ family: 'display', from: 'inputs' }];

/** painter (Picture) -> shown (In), shown of the display family; a plain `File` port, as a tool exports it. */
function documentOf(): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: [
                { id: 'n:painter', kind: 'task', label: 'painter', type: 'Painter', scope: 'root', ports: [{ id: 'p:painter:out', name: 'Picture', direction: 'out', type: 'File' }] },
                { id: 'n:shown', kind: 'task', label: 'shown', type: 'Shown', scope: 'root', ports: [{ id: 'p:shown:in', name: 'In', direction: 'in', type: 'File' }], meta: { definitionAnnotations: [{ name: 'display' }] } }
            ],
            edges: [{ id: 'e1', from: 'p:painter:out', to: 'p:shown:in', scope: 'root' }],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
}

/** The diagram as a load builds it, its nodes at `places` (a saved layout's). `grown`: the viewer has its room. */
function diagram(pictures: 'none' | 'small' | 'grown', places: Record<string, Point>): { root: GModelRoot; edge: GEdge; index: GModelIndex } {
    const options: PictureOptions | undefined = pictures === 'none' ? undefined
        : { specs: VIEWER, families: FAMILIES, base: '/w', ...(pictures === 'grown' ? { grown: new Set(['n:shown']) } : {}) };
    const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES })
        .transform(documentOf(), options ? { pictures: options } : {});
    const root = convertToGModelRoot(model as any);
    const index = new GModelIndex();
    index.indexRoot(root);
    let edge: GEdge | undefined;
    const visit = (element: any): void => {
        if (element instanceof GNode) {
            const name = (element.args as any)?.[WorkflowDiagramMetadata.ENTITY_NAME];
            if (places[name]) {
                element.position = { ...places[name] };
            }
        }
        if (element instanceof GEdge) {
            edge = element;
        }
        (element.children ?? []).forEach(visit);
    };
    visit(root);
    return { root, edge: edge!, index };
}

const PLACES = { painter: { x: 400, y: 468 }, shown: { x: 658, y: 468 } };

/** The route a load draws for the edge from `saved`, and the two ports' anchors. */
function reopened(pictures: 'none' | 'small' | 'grown', saved: Point[], places = PLACES) {
    const { root, edge, index } = diagram(pictures, places);
    const key = edgeSignatureFromArgs(edge.args as any)!;
    const unrouted = applyPersistedEdgeRoutes(root, new Map([[key, saved.map(point => ({ ...point }))]]));
    return {
        points: (edge as any).routingPoints as Point[],
        source: portAnchorAbsolute(index, edge.sourceId)!,
        target: portAnchorAbsolute(index, edge.targetId)!,
        unrouted,
        key
    };
}

/** The route a save would write for the diagram as it is: straight from port to port, or the given bends. */
function savedFrom(pictures: 'none' | 'small' | 'grown', bends: (source: Point, target: Point) => Point[] = () => [], places = PLACES): Point[] {
    const { edge, index } = diagram(pictures, places);
    const source = portAnchorAbsolute(index, edge.sourceId)!;
    const target = portAnchorAbsolute(index, edge.targetId)!;
    return [{ x: source.x, y: source.y }, ...bends(source, target), { x: target.x, y: target.y }];
}

function expectSquare(route: { points: Point[]; source: Point; target: Point; unrouted: string[] }): void {
    const { points, source, target } = route;
    expect(points[0]).toMatchObject({ x: source.x, y: source.y });
    expect(points[points.length - 1]).toMatchObject({ x: target.x, y: target.y });
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        expect(a.x === b.x || a.y === b.y, `segment ${i}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`).toBe(true);
    }
    // Out of the output to its right, into the input from its left.
    expect(points[1].y).toBe(source.y);
    expect(points[1].x).toBeGreaterThan(source.x);
    expect(points[points.length - 2].y).toBe(target.y);
    expect(points[points.length - 2].x).toBeLessThan(target.x);
    // Nothing for the routing that writes the record.
    expect(route.unrouted).toEqual([]);
}

describe('a saved route whose port moved', () => {
    it('a viewer that grows at its first picture: saved at the small node\'s port, drawn square to its port at mid-height', () => {
        const saved = savedFrom('small');
        const route = reopened('grown', saved);
        // The port did move: from the small node's row to the picture's middle.
        expect(route.target.y).not.toBe(saved[1].y);
        expectSquare(route);
    });

    it('a layout saved with the earlier arrangement (the names\' row over the picture), bends and all', () => {
        // The input was on the row under the header: the node's top, 30, and half a port.
        const oldTargetY = PLACES.shown.y + 30 + 3.5;
        const saved = [{ x: 554.5, y: 501.5 }, { x: 600, y: 501.5 }, { x: 600, y: oldTargetY + 40 }, { x: 630, y: oldTargetY + 40 }, { x: 630, y: oldTargetY }, { x: 658, y: oldTargetY }];
        const route = reopened('grown', saved);
        expectSquare(route);
        // The person's bends in the middle are kept.
        expect(route.points).toEqual(expect.arrayContaining([{ x: 600, y: 501.5 }, { x: 600, y: oldTargetY + 40 }]));
        // And a straight one, painter and viewer lined up on that row.
        const places = { painter: { x: 400, y: oldTargetY - 33.5 }, shown: PLACES.shown };
        expectSquare(reopened('grown', [{ x: 544.5, y: oldTargetY }, { x: 658, y: oldTargetY }], places));
    });

    it('a record written by hand: a node at (658, 808), a two-point route at the old port\'s height', () => {
        const places = { painter: { x: 403.3333333333333, y: 808 }, shown: { x: 658, y: 808 } };
        const route = reopened('grown', [{ x: 548, y: 841.5 }, { x: 653.5, y: 841.5 }], places);
        expectSquare(route);
    });

    it('the pictures turned off: a route saved straight to the picture\'s mid-height, the nodes back to their size', () => {
        // A layout that lined the painter up with the grown viewer's input: one straight segment.
        const grownTarget = savedFrom('grown')[1];
        const places = { painter: { x: 400, y: grownTarget.y - 33.5 }, shown: PLACES.shown };
        const saved = savedFrom('grown', () => [], places);
        expect(saved[0].y).toBe(saved[1].y);
        const route = reopened('none', saved, places);
        expect(route.target.y).not.toBe(saved[1].y);
        expectSquare(route);
    });

    it('turned back on the other side: a port behind the other end gets a route out, across and in', () => {
        const places = { painter: { x: 700, y: 100 }, shown: { x: 300, y: 400 } };
        const route = reopened('grown', [{ x: 860, y: 140 }, { x: 290, y: 140 }], places);
        const { points, source, target } = route;
        expect(points[0]).toMatchObject({ x: source.x, y: source.y });
        expect(points[points.length - 1]).toMatchObject({ x: target.x, y: target.y });
        for (let i = 1; i < points.length; i++) {
            expect(points[i - 1].x === points[i].x || points[i - 1].y === points[i].y).toBe(true);
        }
        expect(points[1].x).toBeGreaterThan(source.x);
        expect(points[points.length - 2].x).toBeLessThan(target.x);
    });
});

describe('the repair touches only the end whose port moved', () => {
    /** The two anchors of the grown diagram: where the ends are now. */
    const anchors = (): { S: Point; T: Point } => {
        const [S, T] = savedFrom('grown');
        return { S, T };
    };

    it('a moved target: one jog at the end, every point before it as saved, a slanted one the person saved included', () => {
        const { S, T } = anchors();
        const interior = [{ x: 580, y: S.y }, { x: 610, y: S.y + 60 }, { x: 630, y: S.y + 60 }];
        const saved = [S, ...interior, { x: T.x, y: T.y - 30 }];
        const { points } = reopened('grown', saved);
        expect(JSON.stringify(points.slice(0, 4))).toBe(JSON.stringify([S, ...interior]));
        // Halfway, but a stub's length at least before the port.
        const midX = Math.min(T.x - 16, (630 + T.x) / 2);
        expect(points.slice(4)).toEqual([{ x: midX, y: S.y + 60 }, { x: midX, y: T.y }, { x: T.x, y: T.y }]);
    });

    it('a moved source: one jog at the start, every point after it as saved', () => {
        const { S, T } = anchors();
        const interior = [{ x: 580, y: S.y + 40 }, { x: 610, y: S.y + 100 }, { x: 610, y: T.y }];
        const saved = [{ x: S.x, y: S.y + 30 }, ...interior, T];
        const { points } = reopened('grown', saved);
        const midX = Math.max(S.x + 16, (S.x + 580) / 2);
        expect(points.slice(0, 3)).toEqual([{ x: S.x, y: S.y }, { x: midX, y: S.y }, { x: midX, y: S.y + 40 }]);
        expect(JSON.stringify(points.slice(3))).toBe(JSON.stringify([...interior, T]));
    });

    it('a moved target leaves a slanted first segment as saved', () => {
        const { S, T } = anchors();
        const saved = [S, { x: 580, y: S.y + 20 }, { x: 580, y: T.y - 30 }, { x: T.x, y: T.y - 30 }];
        const { points } = reopened('grown', saved);
        expect(JSON.stringify(points.slice(0, 2))).toBe(JSON.stringify([S, { x: 580, y: S.y + 20 }]));
        expect(points[points.length - 1]).toEqual({ x: T.x, y: T.y });
    });

    it('an end 0.4 px from its port is not a move: the route drawn as main draws it, no jog; 0.6 px is one', () => {
        const { S, T } = anchors();
        // Saved slanted on purpose, port to port.
        const near = reopened('grown', [S, { x: T.x, y: T.y + 0.4 }]);
        expect(near.points).toEqual([S, { x: T.x, y: T.y }]);
        const away = reopened('grown', [S, { x: T.x, y: T.y + 0.6 }]);
        expect(away.points).toHaveLength(4);
        for (let i = 1; i < away.points.length; i++) {
            expect(away.points[i - 1].x === away.points[i].x || away.points[i - 1].y === away.points[i].y).toBe(true);
        }
    });
});

describe('a saved route whose port moved, without pictures', () => {
    it('a port added before another moves it a row down: the route to it is drawn square', () => {
        const before = documentOf();
        const after = documentOf();
        (after.graph.nodes[1] as any).ports.unshift({ id: 'p:shown:first', name: 'First', direction: 'in', type: 'File' });
        const routeOf = (doc: PyGraphDocument, saved?: Point[]) => {
            const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x' }).transform(doc, {});
            const root = convertToGModelRoot(model as any);
            const index = new GModelIndex();
            index.indexRoot(root);
            const elements = [...(index as any).idToElement.values()];
            for (const node of elements.filter((element: any) => element instanceof GNode)) {
                const name = (node.args as any)?.[WorkflowDiagramMetadata.ENTITY_NAME] as keyof typeof PLACES;
                node.position = { ...PLACES[name] };
            }
            const edge: any = elements.find((element: any) => element instanceof GEdge && (element.args as any)?.['wf:inPort'] === 'In');
            const source = portAnchorAbsolute(index, edge.sourceId)!;
            const target = portAnchorAbsolute(index, edge.targetId)!;
            const unrouted = saved ? applyPersistedEdgeRoutes(root, new Map([[edgeSignatureFromArgs(edge.args)!, saved]])) : [];
            return { points: edge.routingPoints as Point[], source, target, unrouted };
        };
        const first = routeOf(before);
        const saved = [{ x: first.source.x, y: first.source.y }, { x: first.target.x, y: first.target.y }];
        const route = routeOf(after, saved);
        expect(route.target.y).toBe(first.target.y + 21);
        expectSquare(route);
    });
});

describe('a saved route whose ports did not move', () => {
    for (const pictures of ['none', 'small', 'grown'] as const) {
        it(`is put back as it was saved, byte for byte (${pictures})`, () => {
            for (const bends of [(s: Point, t: Point) => (s.y === t.y ? [] : [{ x: 600, y: s.y }, { x: 600, y: t.y }]), (s: Point, t: Point) => [{ x: 600, y: s.y }, { x: 600, y: t.y + 80 }, { x: 630, y: t.y + 80 }, { x: 630, y: t.y }]]) {
                const saved = savedFrom(pictures, bends);
                const route = reopened(pictures, saved);
                expect(JSON.stringify(route.points)).toBe(JSON.stringify(saved));
                expect(route.unrouted).toEqual([]);
            }
        });
    }

    it('is put back as it was saved even when it is itself slanted: only a moved port is repaired', () => {
        const saved = savedFrom('grown');
        const route = reopened('grown', saved);
        expect(JSON.stringify(route.points)).toBe(JSON.stringify(saved));
    });

    it('a saved half pixel off its axis is not a slant', () => {
        const saved = savedFrom('small');
        saved[1] = { ...saved[1] };
        const route = reopened('small', [saved[0], { x: saved[1].x, y: saved[1].y }]);
        expect(route.points).toHaveLength(2);
    });
});

describe('the opening of a diagram whose saved route\'s port moved', () => {
    it('draws the route square and writes nothing: no save, nothing listed for the routing that saves', async () => {
        const { WorkflowSourceModelStorage, WORKFLOW_LAYOUT_PERSISTENCE_KEY } = await import('../src/server/diagram-glsp-module');
        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.injectedModelSource = { getGraph: async () => documentOf() };
        // The viewer's input typed as a picture: its room from the first drawing.
        storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES, nodePictures: [{ family: 'display', from: 'inputs', portTypes: ['File'] }] };
        const state = new Map<unknown, unknown>();
        let root: any;
        storage.modelState = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
        const written: string[] = [];
        // The record: the nodes' places, and the route saved straight at the small node's row.
        const key = 'painter|Picture|shown|In';
        const saved = [{ x: 544.5, y: 501.5 }, { x: 658, y: 501.5 }];
        storage.layoutPersistence = new Proxy({
            loadLayout: async () => new Map([['painter', { ...PLACES.painter }], ['shown', { ...PLACES.shown }]]),
            loadEdgeRoutes: async () => new Map([[key, saved.map(point => ({ ...point }))]]),
            loadPortBuses: async () => undefined,
            loadPortOrders: async () => undefined
        } as Record<string, unknown>, {
            get: (target, name: string) => name in target ? target[name] : (...args: unknown[]) => { written.push(name); void args; return undefined; }
        });
        storage.publishGraphDiagnostics = async () => undefined;
        storage.applyViewerOverlayToEdges = async () => undefined;
        storage.applyAgentContextToNodes = async () => undefined;
        storage.attachWorkflowRunHistory = async () => undefined;
        storage.getWorkflowCallerReferences = async () => [];

        await storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src');

        const index = new GModelIndex();
        index.indexRoot(root);
        const edge: any = [...(index as any).idToElement.values()].find((element: any) => element instanceof GEdge);
        const points = edge.routingPoints as Point[];
        expect(points.length).toBeGreaterThan(2);
        for (let i = 1; i < points.length; i++) {
            expect(points[i - 1].x === points[i].x || points[i - 1].y === points[i].y).toBe(true);
        }
        expect(points[points.length - 1]).toMatchObject({ x: portAnchorAbsolute(index, edge.targetId)!.x, y: portAnchorAbsolute(index, edge.targetId)!.y });
        expect((state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any)?.hasPersistedLayout).toBe(true);
        expect((state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any)?.unroutedEdgeIds).toBeUndefined();
        expect(written.filter(name => /^(save|write|persist)/i.test(name))).toEqual([]);
        // The record itself is left as it was read.
        expect(saved).toEqual([{ x: 544.5, y: 501.5 }, { x: 658, y: 501.5 }]);
    });
});
