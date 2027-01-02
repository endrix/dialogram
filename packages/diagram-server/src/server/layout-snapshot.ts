/**
 * The layout as the layout file stores it, read off the GModel.
 *
 * Every handler that lays nodes out or routes edges ends the same way: walk the
 * model, key each node by its AST path (or its name), key each edge the way
 * `applyPersistedEdgeRoutes` reads it back, and save both. The layout handlers
 * also keep the unselected part of the diagram where it was. These are those
 * steps, written once.
 */
import { GEdge, GModelElement, GModelIndex, GModelRoot, GNode, GPort, ModelState } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes, WORKFLOW_LAYOUT_PERSISTENCE_KEY, WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import type { WorkflowDiagramModel } from '@dialogram/shared';
import { buildEdgeSignatureCounts, edgeRouteKeyFor, routeKeysOfEdgesAt, type Point } from '../routing/persisted-edge-routes';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { layoutTargetOf, type LayoutTarget } from './layout-target';
import { keptPortOrderChanges, type PortOrderChanges } from '../model/definition-port-order';

export type { Point };

/** What the model state keeps about the diagram's layout file. */
export interface LayoutPersistenceMeta {
    workflowFilePath: string;
    networkId: string;
    hasPersistedLayout: boolean;
    hasPersistedEdgeRoutes: boolean;
    didInitialLayout: boolean;
    hasClientBounds: boolean;
    allowInitialLayoutPersistence: boolean;
    unpositionedNodeCount?: number;
    sizeMeasurePassCount?: number;
    lastClientNodeSizes?: Record<string, { width: number; height: number }>;
    rerouteEdgeIds?: string[];
    /** Edges the saved routes did not cover on load, routed once the client has measured. */
    unroutedEdgeIds?: string[];
    /** Route `unroutedEdgeIds`, and keep `placesMoved`, without saving: the view shows its fallback's layout. */
    unroutedEdgesUnsaved?: boolean;
    /** The load moved a node the record put over a frame: the record is written once the client has measured. */
    placesMoved?: boolean;
    /** The nodes that load moved: the only ones whose new place may route an edge it does not list. */
    movedNodeIds?: string[];
    /** The graph grows a step at a time (`graph.meta.incremental`), or its groups are edited: new nodes go beside their neighbours. */
    incremental?: boolean;
    /**
     * The places the load gave the nodes, by layout key, absolute: the view's
     * own layout, or its fallback's when it has none of its own. What a
     * growing graph's new nodes are placed among: the view's own file may
     * hold none of them.
     */
    appliedPositions?: ReadonlyMap<string, Point>;
    /** Those places are the fallback's: the view has no layout of its own yet. */
    layoutIsFallback?: boolean;
    [key: string]: unknown;
}

/**
 * The key the layout file stores a node's position under: its AST path, else
 * its entity name, else its port name; `undefined` for a node with none.
 */
export function nodeLayoutKeyOf(element: any): string | undefined {
    const args = element?.args as Record<string, unknown> | undefined;
    const key = (args?.[WorkflowDiagramMetadata.AST_PATH]
        ?? args?.[WorkflowDiagramMetadata.ENTITY_NAME]
        ?? args?.[WorkflowDiagramMetadata.PORT_NAME]) as unknown;
    return typeof key === 'string' && key.trim() !== '' ? key : undefined;
}

/** A node the layout may move: any `node:*` element. */
export function isMovableNode(element: any): boolean {
    const type = element?.type as string | undefined;
    return typeof type === 'string' && type.startsWith('node:');
}

/**
 * Whether `root` holds anything a layout would move: a node, at any depth.
 * Default, Compact, Untangled and Free Ports hand ELK the nodes, with the
 * ports on each and the wires between them; Serpentine Mesh places the
 * movable nodes itself and reroutes the wires. A unit's own ports are nodes
 * (`node:boundary:…`) and count; a port that is on no node is moved by none.
 */
export function hasNodeToLayOut(root: any): boolean {
    return ((root?.children ?? []) as any[]).some(child => child instanceof GNode || isMovableNode(child) || hasNodeToLayOut(child));
}

/** The id of the nearest movable node at or above `elementId`. */
export function movableNodeIdFor(index: GModelIndex, elementId: string): string | undefined {
    let current: any = index.find(elementId);
    while (current) {
        if (isMovableNode(current)) {
            return String(current.id);
        }
        current = current.parent;
    }
    return undefined;
}

/**
 * The movable nodes a selection names: each selected element's node, and both
 * ends of each selected edge.
 */
export function movableNodeIdsIn(index: GModelIndex, elementIds: string[] | undefined): Set<string> {
    const result = new Set<string>();
    for (const id of Array.isArray(elementIds) ? elementIds : []) {
        const movable = movableNodeIdFor(index, id);
        if (movable) {
            result.add(movable);
        }
        const element: any = index.find(id);
        const type = element?.type as string | undefined;
        const isEdge = element instanceof GEdge || (typeof type === 'string' && type.startsWith('edge:'));
        if (isEdge) {
            for (const endId of [element.sourceId, element.targetId]) {
                const endMovable = typeof endId === 'string' ? movableNodeIdFor(index, endId) : undefined;
                if (endMovable) {
                    result.add(endMovable);
                }
            }
        }
    }
    return result;
}

function walk(root: any, visit: (element: any) => void): void {
    const step = (element: any): void => {
        if (!element) {
            return;
        }
        visit(element);
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                step(child);
            }
        }
    };
    step(root);
}

/** Every movable node's relative position by element id, `undefined` where it has none. */
export function snapshotNodePositionsById(root: GModelRoot): Map<string, Point | undefined> {
    const result = new Map<string, Point | undefined>();
    walk(root, element => {
        if (isMovableNode(element)) {
            const pos = element.position as { x?: number; y?: number } | undefined;
            result.set(String(element.id), pos ? { x: pos.x ?? 0, y: pos.y ?? 0 } : undefined);
        }
    });
    return result;
}

/** Every edge's routing points by element id, `undefined` where it has none. */
export function snapshotEdgeRoutesById(root: GModelRoot): Map<string, Point[] | undefined> {
    const result = new Map<string, Point[] | undefined>();
    walk(root, element => {
        if (element instanceof GEdge) {
            const routingPoints = (element as any).routingPoints as Point[] | undefined;
            result.set(String(element.id), Array.isArray(routingPoints) ? routingPoints.map(p => ({ x: p.x, y: p.y })) : undefined);
        }
    });
    return result;
}

/**
 * Put every node outside `selectedMovableNodeIds`, and every edge with neither
 * end in it, back where the two snapshots had them: a layout of a selection
 * moves the selection alone.
 */
export function restoreUnselectedLayout(
    index: GModelIndex,
    root: GModelRoot,
    selectedMovableNodeIds: Set<string>,
    preNodePositionsById: Map<string, Point | undefined>,
    preEdgeRoutesById: Map<string, Point[] | undefined>
): void {
    walk(root, element => {
        if (isMovableNode(element)) {
            const id = String(element.id);
            if (!selectedMovableNodeIds.has(id)) {
                const prev = preNodePositionsById.get(id);
                element.position = prev ? { x: prev.x, y: prev.y } : undefined;
            }
        }
        if (element instanceof GEdge) {
            const sourceId = (element as any).sourceId as string | undefined;
            const targetId = (element as any).targetId as string | undefined;
            const sourceMovable = typeof sourceId === 'string' ? movableNodeIdFor(index, sourceId) : undefined;
            const targetMovable = typeof targetId === 'string' ? movableNodeIdFor(index, targetId) : undefined;
            const sourceSelected = sourceMovable ? selectedMovableNodeIds.has(sourceMovable) : false;
            const targetSelected = targetMovable ? selectedMovableNodeIds.has(targetMovable) : false;
            if (!sourceSelected && !targetSelected) {
                const prevRoute = preEdgeRoutesById.get(String(element.id));
                (element as any).routingPoints = prevRoute !== undefined ? prevRoute.map(p => ({ x: p.x, y: p.y })) : undefined;
            }
        }
    });
}

/**
 * Every positioned node's absolute position, keyed as the layout file keys
 * nodes: its AST path, else its entity name, else its port name.
 */
export function collectNodePositions(root: GModelRoot): Map<string, Point> {
    const result = new Map<string, Point>();
    const visit = (element: any, parentAbsX: number, parentAbsY: number): void => {
        if (!element) {
            return;
        }
        const absX = parentAbsX + (element.position?.x ?? 0);
        const absY = parentAbsY + (element.position?.y ?? 0);
        if (isMovableNode(element)) {
            const key = nodeLayoutKeyOf(element);
            if (key !== undefined && element.position) {
                result.set(key, { x: absX, y: absY });
            }
        }
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                visit(child, absX, absY);
            }
        }
    };
    visit(root, 0, 0);
    return result;
}

/**
 * Every routed edge's polyline, keyed as `applyPersistedEdgeRoutes` looks it
 * up: by endpoint signature, with the AST path added where the signature
 * repeats. Any routing points count: the loader rebuilds a lone bend into a
 * full polyline between the ports.
 */
export function collectEdgeRoutes(root: GModelRoot): Map<string, Point[]> {
    const result = new Map<string, Point[]>();
    const signatureCounts = buildEdgeSignatureCounts(root);
    walk(root, element => {
        // A transition of an automaton has no route of its own to keep.
        if (element instanceof GEdge && element.type !== WorkflowDiagramTypes.EDGE_TRANSITION) {
            const key = edgeRouteKeyFor(element.args as Record<string, unknown> | undefined, signatureCounts);
            const routingPoints = (element as any).routingPoints as Point[] | undefined;
            if (typeof key === 'string' && Array.isArray(routingPoints) && routingPoints.length > 0) {
                result.set(key, routingPoints);
            }
        }
    });
    return result;
}

/** Where the places are noted that are saved for a drawing still to come, with the layout they are in. */
const AWAITED_PLACES_KEY = 'dialogram.awaitedPlaces';

/** The place a node has once the view is drawn from what an edit writes. Until then the view has the node under the key `node`, in the group of the key `group`: none where it has no such node. */
export interface AwaitedPlace {
    at: Point;
    node: string;
    group?: string;
    /** The key of the group the edit puts the node in, '' for the diagram itself; none where it is not said. */
    into?: string;
    /** Which of the edits written the edit was, once it is made (`placesWritten`). */
    written?: number;
}

interface AwaitedPlaces extends LayoutTarget {
    /** By the key the layout has the place under. */
    places: ReadonlyMap<string, AwaitedPlace>;
    /** Those of a layout put back whole (`putBackLayout`), which are drawn together; none where no layout is. */
    putBack?: ReadonlyMap<string, Point>;
    /** With them: the routes moved since, each as it is to be saved, none for one to be routed again. */
    routes?: ReadonlyMap<string, Point[] | undefined>;
}

function awaitedIn(modelState: ModelState): AwaitedPlaces | undefined {
    const shown = modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
    if (!shown) {
        return undefined;
    }
    const target = layoutTargetOf(shown);
    const noted = modelState.get(AWAITED_PLACES_KEY) as AwaitedPlaces | undefined;
    return noted && noted.filePath === target.filePath && noted.networkId === target.networkId ? noted : { ...target, places: new Map() };
}

/**
 * The places an edit has saved for what it writes (`recordPlace`), each until
 * the view is drawn from that (`endAwaitedPlaces`), or its edit is refused or
 * undone. A move of anything else ends none of them: the view is moved and
 * saved as it still is, with the node where it was.
 */
export function awaitedPlaces(modelState: ModelState): ReadonlyMap<string, AwaitedPlace> {
    return awaitedIn(modelState)?.places ?? new Map();
}

/** The place `node` waits for, with its key: of several (a name two nodes have is a part of the key), the last edit's. */
function awaitedOf(modelState: ModelState, node: GModelElement): readonly [string, AwaitedPlace] | undefined {
    return [...awaitedPlaces(modelState)].filter(([, place]) => place.node === nodeLayoutKeyOf(node)).pop();
}

/** The key of the group an edit has put `node` in ('' for the diagram itself), which the view is still to be drawn with; none where no edit has. */
export function awaitedGroupOf(modelState: ModelState, node: GModelElement | undefined): string | undefined {
    return node && awaitedOf(modelState, node)?.[1].into;
}

/** How many edits have been written so far. */
const WRITES_KEY = 'dialogram.editsWritten';

export function writesSoFar(modelState: ModelState | undefined): number {
    return (modelState?.get(WRITES_KEY) as number | undefined) ?? 0;
}

/** An edit has been written: what is read from here on is the text it wrote, or a later one. Answers which edit it is. */
export function oneMoreWritten(modelState: ModelState): number {
    const written = writesSoFar(modelState) + 1;
    modelState.set(WRITES_KEY, written);
    return written;
}

/** An edit is made, undone or made again, and the places it saved wait for what is read from here on. */
export function placesWritten(modelState: ModelState | undefined): void {
    const waiting = modelState ? [...awaitedPlaces(modelState)].filter(([, { written }]) => written === undefined) : [];
    if (waiting.length > 0) {
        const written = oneMoreWritten(modelState!);
        waiting.forEach(([key, place]) => awaitPlace(modelState!, key, { ...place, written }));
    }
}

/** Note `place` as that of the node `key` in a drawing to come; none: what the view shows of it holds. */
export function awaitPlace(modelState: ModelState, key: string, place: AwaitedPlace | undefined): void {
    const noted = awaitedIn(modelState);
    if (noted && (place || noted.places.has(key))) {
        const places = new Map([...noted.places].filter(([other]) => other !== key));
        modelState.set(AWAITED_PLACES_KEY, { ...noted, places: place ? places.set(key, place) : places });
    }
}

/** The places of a layout put back, until the view is drawn anew; none once it is. */
export function placesPutBack(modelState: ModelState, putBack: ReadonlyMap<string, Point> | undefined): void {
    const noted = awaitedIn(modelState);
    if (noted && (putBack || noted.putBack)) {
        modelState.set(AWAITED_PLACES_KEY, { ...noted, putBack, routes: new Map() });
    }
}

/**
 * A person moves `node` itself to `at` (absolute), which waits for its place
 * in a drawing to come: it waits for that one now, and the view has it where
 * it was. Moved there, in the group it goes from, it would stretch that group
 * to it. Answers whether it waits.
 */
export function moveAwaited(modelState: ModelState, node: GModelElement, at: Point): boolean {
    const [key, place] = awaitedOf(modelState, node) ?? [];
    if (key !== undefined && place) {
        awaitPlace(modelState, key, { ...place, at });
    }
    return key !== undefined;
}

/** A person has moved `node` itself, with all that is in it: that is its place, whatever a layout put back had saved. */
export function placeTaken(modelState: ModelState, node: GModelElement): void {
    const noted = awaitedIn(modelState);
    if (!noted?.putBack) {
        return;
    }
    const putBack = new Map(noted.putBack);
    walk(node, each => { putBack.delete(nodeLayoutKeyOf(each) ?? ''); });
    const routes = new Map([...noted.routes ?? [], ...[...routeKeysOfEdgesAt(modelState.root, node)].map(key => [key, undefined] as const)]);
    modelState.set(AWAITED_PLACES_KEY, { ...noted, putBack, routes });
}

/** An undo or a redo of a move puts `places` and `routes` in the view: a layout put back before, and not drawn yet, has them there too. */
export function movedBack(modelState: ModelState, places: ReadonlyMap<string, Point>, routes: ReadonlyMap<string, Point[] | undefined>): void {
    const noted = awaitedIn(modelState);
    if (noted?.putBack) {
        const putBack = new Map([...noted.putBack].map(([key, at]) => [key, places.get(key) ?? at] as const));
        modelState.set(AWAITED_PLACES_KEY, { ...noted, putBack, routes: new Map([...noted.routes ?? [], ...routes]) });
    }
}

/** `positions`, about to be saved of the view as it is, with the places that are saved for the next drawing. */
export function withAwaitedPlaces(modelState: ModelState, positions: Map<string, Point>): Map<string, Point> {
    const noted = awaitedIn(modelState);
    noted?.putBack?.forEach((at, key) => positions.set(key, at));
    noted?.places.forEach(({ at }, key) => positions.set(key, at));
    return positions;
}

/**
 * Save the model's layout to the diagram's layout file and note it in the
 * model state. `layoutPerformed`: the whole layout is now persisted, not only
 * the routes. `keepPersistedPositions`: a route-only change, so the positions
 * already on disk, under their stable keys, stand where there are any.
 * `noteInMeta: false`: save without touching the model state's layout meta.
 * Reset Routes and the reroute save that way: lowering "has persisted edge
 * routes" would arm the bootstrap reroute that redraws what was just cleared.
 */
export async function persistLayout(
    modelState: ModelState,
    layoutPersistence: LayoutPersistenceService,
    options: { layoutPerformed?: boolean; keepPersistedPositions?: boolean; noteInMeta?: boolean } = {}
): Promise<void> {
    const diagramModel = modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as WorkflowDiagramModel | undefined;
    if (!diagramModel) {
        return;
    }
    const { filePath: workflowFilePath, networkId } = layoutTargetOf(diagramModel as any);
    // The model saved, and its layout state, as they are now: a load can
    // replace both while the save waits on the file, and what is noted of
    // this save is this model's, not the next one's (that one has not these
    // places, and noted as saved it is never laid out).
    const root = modelState.root;
    const layoutMeta = modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as LayoutPersistenceMeta | undefined;
    const persisted = options.keepPersistedPositions ? await layoutPersistence.loadLayout(workflowFilePath, networkId) : undefined;
    const positions = withAwaitedPlaces(modelState, persisted ?? collectNodePositions(root));
    let routes = collectEdgeRoutes(root);
    const since = awaitedIn(modelState);
    if (since?.putBack) {
        // (The next drawing is made from the routes put back, not from those of the view.)
        routes = await layoutPersistence.loadEdgeRoutes(workflowFilePath, networkId) ?? new Map();
        since.routes?.forEach((route, key) => route ? routes.set(key, route) : routes.delete(key));
    }
    // The routes end on the ports' rows: the order the definitions are drawn
    // in is saved with them (definition-port-order.ts).
    await layoutPersistence.saveLayoutImmediate(workflowFilePath, networkId, positions, routes, keptPortOrderChanges(root));

    if (options.noteInMeta === false) {
        return;
    }
    if (layoutMeta) {
        if (options.layoutPerformed) {
            layoutMeta.hasPersistedLayout = true;
        }
        layoutMeta.hasPersistedEdgeRoutes = routes.size > 0;
        if (modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) === layoutMeta) {
            modelState.set(WORKFLOW_LAYOUT_PERSISTENCE_KEY, layoutMeta);
        }
    }
}

/**
 * A drawing of the diagram, kept to be shown again or saved: where each node
 * and port is (relative to what holds it), each node's size, each edge's
 * route; and the same as the layout file keys it. A layout tried and not kept
 * (the chat's untangle tries) is drawn without being saved, and the drawing
 * the diagram had before is kept beside it, so either can come back.
 */
export interface LayoutGeometry {
    nodes: Map<string, { position?: Point; size?: { width: number; height: number } }>;
    /** Every other element with a place or a size: ports, labels, compartments. */
    parts: Map<string, { position?: Point; size?: { width: number; height: number } }>;
    edges: Map<string, Point[] | undefined>;
    /** As `persistLayout` would save it. */
    saved: { positions: Map<string, Point>; routes: Map<string, Point[]>; portOrders: PortOrderChanges };
}

/** The diagram as it is drawn now (see {@link LayoutGeometry}). */
export function layoutGeometryOf(root: GModelRoot): LayoutGeometry {
    const nodes: LayoutGeometry['nodes'] = new Map();
    const parts: LayoutGeometry['parts'] = new Map();
    walk(root, element => {
        if (element === root || element instanceof GEdge) {
            return;
        }
        const position = (element as any).position as Point | undefined;
        const size = (element as any).size as { width: number; height: number } | undefined;
        const bounds = {
            ...(position ? { position: { x: position.x, y: position.y } } : {}),
            ...(size ? { size: { width: size.width, height: size.height } } : {})
        };
        if (isMovableNode(element)) {
            nodes.set(String(element.id), bounds);
        } else if (position || size || element instanceof GPort) {
            parts.set(String(element.id), bounds);
        }
    });
    return {
        nodes,
        parts,
        edges: snapshotEdgeRoutesById(root),
        saved: { positions: collectNodePositions(root), routes: collectEdgeRoutes(root), portOrders: keptPortOrderChanges(root) }
    };
}

/** Draw `geometry` again on `root`: what it holds by id; an element it does not know is left as it is. */
export function applyLayoutGeometry(root: GModelRoot, geometry: LayoutGeometry): void {
    walk(root, element => {
        const id = String(element.id);
        const bounds = isMovableNode(element) ? geometry.nodes.get(id) : geometry.parts.get(id);
        if (bounds) {
            (element as any).position = bounds.position ? { ...bounds.position } : undefined;
            if (bounds.size) {
                (element as any).size = { ...bounds.size };
            }
        } else if (element instanceof GEdge && geometry.edges.has(id)) {
            const route = geometry.edges.get(id);
            (element as any).routingPoints = route ? route.map(p => ({ x: p.x, y: p.y })) : undefined;
        }
    });
}

/** Save `geometry` as the diagram's layout, whatever is drawn now. */
export async function saveLayoutGeometry(
    modelState: ModelState,
    layoutPersistence: LayoutPersistenceService,
    geometry: LayoutGeometry
): Promise<void> {
    const diagramModel = modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as WorkflowDiagramModel | undefined;
    if (!diagramModel) {
        return;
    }
    const { filePath: workflowFilePath, networkId } = layoutTargetOf(diagramModel as any);
    await layoutPersistence.saveLayoutImmediate(workflowFilePath, networkId, withAwaitedPlaces(modelState, new Map(geometry.saved.positions)), geometry.saved.routes, geometry.saved.portOrders);
}
