/**
 * Applying persisted edge routes to a freshly loaded GModel.
 *
 * A layout file stores each edge's polyline in absolute diagram coordinates, captured when the
 * layout was saved. Node geometry, however, is NOT stored: node sizes are recomputed from the
 * source on every load (label text, port names and the sizing constants all feed into them). So
 * the moment any of those inputs change, a persisted polyline's endpoints no longer sit on the
 * ports they belong to and the edge renders detached — a visible gap between the port marker and
 * the start of the line, growing with the size delta.
 *
 * Therefore the persisted polyline is treated as the *shape* of the route only: its endpoints are
 * re-snapped to the port anchors of the current model, and the adjacent bend is carried along so a
 * segment that was orthogonal stays orthogonal.
 */

import { GEdge, GModelElement, GModelIndex, GModelRoot, GPort } from '@eclipse-glsp/server';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes, portAnchor, type PortSide } from '@dialogram/shared';
import { cleanLegacyFanoutPoints } from '../server/gmodel-convert';

export type Point = { x: number; y: number };

/** An element's absolute position: its own offset and every ancestor's. */
export function absolutePosition(element: GModelElement | undefined): Point {
    let x = 0;
    let y = 0;
    let current: any = element;
    while (current) {
        const position = current.position as { x?: number; y?: number } | undefined;
        if (position) {
            x += position.x ?? 0;
            y += position.y ?? 0;
        }
        current = current.parent;
    }
    return { x, y };
}


/**
 * The point on a port's border where an edge attaches, in absolute diagram coordinates:
 * the right edge for outputs, the left edge for inputs, vertically centred.
 *
 * Returns `undefined` when the id does not resolve to a port, which leaves the persisted route
 * untouched — only port-to-port edges (all Workflow edges are) can be re-snapped meaningfully.
 */
export function portAnchorAbsolute(index: GModelIndex, portId: string | undefined): Point | undefined {
    if (typeof portId !== 'string' || portId === '') {
        return undefined;
    }
    const port = index.find(portId);
    if (!(port instanceof GPort)) {
        return undefined;
    }

    // Geometry lives in shared so the webview's live router computes the same
    // anchor; see packages/shared/src/port-anchor.ts.
    return portAnchor({
        absolute: absolutePosition(port),
        size: (port as any).size as { width?: number; height?: number } | undefined,
        direction: (port as any).args?.[WorkflowDiagramMetadata.PORT_DIRECTION] as string | undefined,
        side: (port as any).args?.[WorkflowDiagramMetadata.PORT_SIDE] as string | undefined,
        type: port.type
    });
}

/**
 * Move `points[endIndex]` to `anchor`, dragging the neighbouring bend along the axis the segment
 * was aligned on. Without this a purely horizontal first segment turns diagonal as soon as the
 * port's y moved (different port count, different node height), which reads as a broken route.
 * The neighbour is only touched when it is an interior bend — a two-point route has no bend to
 * carry and both of its points are anchors.
 */
function snapEndpointAt(points: Point[], endIndex: number, anchor: Point): void {
    const neighbourIndex = endIndex === 0 ? 1 : endIndex - 1;
    const previous = points[endIndex];
    const neighbour = points[neighbourIndex];
    const neighbourIsBend = neighbourIndex > 0 && neighbourIndex < points.length - 1;

    points[endIndex] = { x: anchor.x, y: anchor.y };

    if (!neighbourIsBend || !neighbour || !previous) {
        return;
    }
    if (previous.y === neighbour.y) {
        neighbour.y = anchor.y;
    } else if (previous.x === neighbour.x) {
        neighbour.x = anchor.x;
    }
}

/**
 * Pin a polyline's two endpoints to the given port anchors, keeping its interior bends.
 *
 * Used wherever a route's coordinates and the model's port placement can disagree: replaying a
 * layout file saved against different node sizes, and applying ELK's output (ELK re-centres a
 * FIXED_POS port on a whole-pixel routing lane, so a port of odd height comes back half a pixel
 * off the position the server assigned it). Snapping here means the server's port placement is
 * the single source of truth for where an edge attaches, on every path.
 */
export function snapRouteEndpoints(points: Point[], source: Point, target: Point): Point[] {
    if (points.length < 2) {
        return [source, ...points.map(p => ({ x: p.x, y: p.y })), target];
    }

    const snapped = points.map(p => ({ x: p.x, y: p.y }));
    snapEndpointAt(snapped, 0, source);
    snapEndpointAt(snapped, snapped.length - 1, target);
    return snapped;
}

/**
 * Re-anchor a persisted polyline onto the current model's port anchors, keeping its interior
 * bends. Falls back to the persisted points verbatim when an endpoint cannot be resolved.
 */
export function normalizePersistedRouteToFullPolyline(
    index: GModelIndex,
    edge: GEdge,
    persisted: Point[]
): Point[] {
    const source = portAnchorAbsolute(index, (edge as any).sourceId);
    const target = portAnchorAbsolute(index, (edge as any).targetId);
    if (!source || !target) {
        return persisted;
    }
    return snapRouteEndpoints(persisted, source, target);
}

/**
 * A side a port faces, as `portAnchor` says it: east or west. A port on the
 * top or the bottom edge (a flow that runs down) is anchored as a west or an
 * east one too, so a route is squared to it as to a side port.
 */
type Side = PortSide;

/** The sides the ports at an edge's two ends face, where they are ports. */
function endSides(index: GModelIndex, edge: GEdge): [Side | undefined, Side | undefined] {
    const sideOf = (id: string | undefined): Side | undefined =>
        (portAnchorAbsolute(index, id) as { side?: Side } | undefined)?.side;
    return [sideOf((edge as any).sourceId), sideOf((edge as any).targetId)];
}

/** A segment is slanted, and an end away from its port, past this: a saved half pixel is neither. */
export const SLANT_PX = 0.5;
/** How far a route goes straight out of a port before it turns, where it must turn back. */
const STUB_PX = 16;

/**
 * The points a slanted segment from `a` to `b` takes instead: a jog that
 * leaves `a` out of the side its port faces (`leave`, for the route's first
 * segment) and comes into `b` from the side its port faces (`arrive`, for
 * the last), horizontal at both ends; out, across and back in when the
 * other end is behind the port.
 */
function jog(a: Point, b: Point, leave: Side | undefined, arrive: Side | undefined): Point[] {
    // Out of an east side to the right, into a west side from the left, and the mirror.
    const low = Math.max(leave === 'EAST' ? a.x + STUB_PX : -Infinity, arrive === 'EAST' ? b.x + STUB_PX : -Infinity);
    const high = Math.min(leave === 'WEST' ? a.x - STUB_PX : Infinity, arrive === 'WEST' ? b.x - STUB_PX : Infinity);
    if (low <= high) {
        const midX = Math.min(high, Math.max(low, (a.x + b.x) / 2));
        return [{ x: midX, y: a.y }, { x: midX, y: b.y }];
    }
    // The other end is behind: out, across between the two, and in.
    const outX = leave === 'EAST' ? a.x + STUB_PX : leave === 'WEST' ? a.x - STUB_PX : a.x;
    const inX = arrive === 'WEST' ? b.x - STUB_PX : arrive === 'EAST' ? b.x + STUB_PX : b.x;
    const midY = (a.y + b.y) / 2;
    return [{ x: outX, y: a.y }, { x: outX, y: midY }, { x: inX, y: midY }, { x: inX, y: b.y }];
}

/**
 * A saved route made orthogonal again at an end whose port moved since it
 * was saved: the first segment when the source's end moved (`moved[0]`), the
 * last when the target's did (`moved[1]`; a route of two points has one
 * segment, both), replaced by a jog when the move left it slanted (more than
 * {@link SLANT_PX} off both axes). Every other segment, a slanted one the
 * person saved included, and every point between, is kept as saved. A route
 * with nothing to square is returned as it is, the same array.
 */
export function squareRoute(points: Point[], sides: [Side | undefined, Side | undefined], moved: [boolean, boolean]): Point[] {
    const slanted = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) > SLANT_PX && Math.abs(a.y - b.y) > SLANT_PX;
    const last = points.length - 1;
    const squares = (i: number): boolean =>
        ((i === 1 && moved[0]) || (i === last && moved[1])) && slanted(points[i - 1], points[i]);
    if (last < 1 || !(squares(1) || squares(last))) {
        return points;
    }
    const squared: Point[] = [points[0]];
    for (let i = 1; i <= last; i++) {
        if (squares(i)) {
            squared.push(...jog(points[i - 1], points[i], i === 1 ? sides[0] : undefined, i === last ? sides[1] : undefined));
        }
        squared.push(points[i]);
    }
    return squared;
}

/** How a route key spells an end at the workflow's boundary. */
export const BOUNDARY_END = 'boundary';

/** An edge by its two ends: `from|outPort|to|inPort`, a boundary end spelled `boundary`. */
export function edgeSignatureFromArgs(args: Record<string, unknown> | undefined): string | undefined {
    if (!args) {
        return undefined;
    }

    const normalizeEndpoint = (value: unknown): string =>
        typeof value === 'string' && value.trim() !== '' ? value.trim() : BOUNDARY_END;

    const fromEntity = normalizeEndpoint(args['wf:from']);
    const toEntity = normalizeEndpoint(args['wf:to']);
    const outPort = typeof args['wf:outPort'] === 'string' ? (args['wf:outPort'] as string) : undefined;
    const inPort = typeof args['wf:inPort'] === 'string' ? (args['wf:inPort'] as string) : undefined;

    if (!outPort || !inPort) {
        return undefined;
    }

    return `${fromEntity}|${outPort}|${toEntity}|${inPort}`;
}

/**
 * A route key with the node `oldName` renamed `newName` at either end: the
 * `from` and `to` of `from|outPort|to|inPort`, and of the same with an AST
 * path after it (see {@link edgeRouteKeyFor}). A key that is an AST path
 * alone names no node and is returned as it is. So is every key when either
 * name is `boundary`: a key spells a boundary end so too, and could not
 * tell the boundary's edges from a node's of that name.
 */
export function routeKeyWithNodeRenamed(key: string, oldName: string, newName: string): string {
    const parts = key.split('|');
    if (parts.length < 4 || oldName === BOUNDARY_END || newName === BOUNDARY_END) {
        return key;
    }
    if (parts[0] === oldName) {
        parts[0] = newName;
    }
    if (parts[2] === oldName) {
        parts[2] = newName;
    }
    return parts.join('|');
}

/** How many edges of `root` share each signature; a repeated one needs its AST path to be a key. */
export function buildEdgeSignatureCounts(root: GModelRoot): Map<string, number> {
    const counts = new Map<string, number>();
    const visit = (element: any): void => {
        if (!element) {
            return;
        }
        if (element instanceof GEdge) {
            const signature = edgeSignatureFromArgs(element.args as Record<string, unknown> | undefined);
            if (signature) {
                counts.set(signature, (counts.get(signature) ?? 0) + 1);
            }
        }
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                visit(child);
            }
        }
    };
    visit(root);
    return counts;
}

/** The key a layout file stores an edge's route under: its signature, plus its AST path where the signature repeats, else the path alone. */
export function edgeRouteKeyFor(
    args: Record<string, unknown> | undefined,
    signatureCounts: Map<string, number>
): string | undefined {
    const signature = edgeSignatureFromArgs(args);
    const astPath = args?.[WorkflowDiagramMetadata.AST_PATH];

    if (signature) {
        const count = signatureCounts.get(signature) ?? 0;
        if (count > 1) {
            if (typeof astPath === 'string' && astPath.trim() !== '') {
                return `${signature}|${astPath}`;
            }
            return undefined;
        }
        return signature;
    }

    if (typeof astPath === 'string' && astPath.trim() !== '') {
        return astPath;
    }

    return undefined;
}

/** Those of `edges` that have an end among `ends`, with the other pieces of each: but for a piece that other edges share. */
export function edgesWhollyAt(edges: readonly GEdge[], ends: ReadonlySet<string>): GEdge[] {
    /** The edges as the producer wrote them that `edge` stands for. */
    const writtenOf = (edge: GEdge): string[] => {
        const of = edge.args?.[WorkflowDiagramMetadata.EDGES_OF];
        return Array.isArray(of) ? of as unknown as string[] : [edge.id];
    };
    const at = new Set(edges.filter(edge => ends.has(edge.sourceId) || ends.has(edge.targetId)).flatMap(writtenOf));
    return edges.filter(edge => writtenOf(edge).every(id => at.has(id)));
}

/**
 * The keys the routes of the edges at `node` are kept under. An edge drawn in
 * pieces, at the frames it crosses, has one for each; a piece that other
 * edges share keeps its route for them.
 */
export function routeKeysOfEdgesAt(root: GModelRoot, node: GModelElement): Set<string> {
    const edges: GEdge[] = [];
    const ends = new Set<string>();
    const visit = (element: GModelElement, inNode: boolean): void => {
        const within = inNode || element === node;
        if (within) {
            ends.add(element.id);
        }
        if (element instanceof GEdge) {
            edges.push(element);
        }
        (element.children ?? []).forEach(child => visit(child, within));
    };
    visit(root, false);
    const signatures = buildEdgeSignatureCounts(root);
    return new Set(edgesWhollyAt(edges, ends)
        .flatMap(edge => edgeRouteKeyFor(edge.args as Record<string, unknown> | undefined, signatures) ?? []));
}

/**
 * `points`, the route of `edge`, kept inside a frame whose border it reaches
 * from inside, where that border asks for no mark (`GROUP_EDGES_THROUGH`).
 *
 * A port on a border is anchored as a port of a node is, and the router leads
 * every route out of it and into it on the outer side. The piece of an edge
 * that is inside the frame comes from the other side: its route ran past the
 * border and back to it. Under a dot that is a short overlap; where the edge
 * is drawn through the border as one line, the line doubles back. What lies
 * past the border is left out here, and where the route came to it on another
 * row, it turns in the room a frame keeps beside its members. A frame that
 * does not ask for it keeps the routes it has.
 */
export function routeInsideFrames(index: GModelIndex, edge: GEdge, points: Point[]): Point[] {
    const unmarked = (id: string | undefined, side: Side): boolean => {
        const port = typeof id === 'string' ? index.find(id) : undefined;
        return port?.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY && port.args?.[WorkflowDiagramMetadata.PORT_SIDE] === side
            && (port as { parent?: GModelElement }).parent?.args?.[WorkflowDiagramMetadata.GROUP_EDGES_THROUGH] === true;
    };
    // Edges come in on the left of a frame and go out on its right: the piece
    // inside starts at a port on the left, or ends at one on the right.
    let route = points;
    if (unmarked(edge.targetId, 'EAST')) {
        route = endedFromInside(route, 1);
    }
    if (unmarked(edge.sourceId, 'WEST')) {
        route = endedFromInside([...route].reverse(), -1).reverse();
    }
    return route;
}

/** `points`, which end on a border, without what is `outwards` of it (1 to the right, -1 to the left) at that end. */
function endedFromInside(points: Point[], outwards: 1 | -1): Point[] {
    const end = points[points.length - 1];
    const inside = (point: Point): number => (end.x - point.x) * outwards;
    let last = points.length - 2;
    while (last >= 0 && inside(points[last]) <= SLANT_PX) {
        last--;
    }
    if (last < 0 || !points.slice(last + 1).some(point => inside(point) < -SLANT_PX)) {
        return points;
    }
    const from = points[last];
    if (Math.abs(from.y - end.y) <= SLANT_PX) {
        return [...points.slice(0, last + 1), end];
    }
    const x = end.x - outwards * Math.min(inside(from) / 2, WorkflowDiagramConstants.GROUP_PADDING_PX / 2);
    return [...points.slice(0, last + 1), { x, y: from.y }, { x, y: end.y }, end];
}

/**
 * Apply the persisted routes to every edge of `root` that has one, re-snapped to the current
 * port anchors. Returns the edges between two ports that could hold a saved route and have none:
 * added since the layout was saved, cleared on purpose, or drawn differently since (a bundle
 * closed into a bus).
 */
/**
 * A saved route of `edge` (absolute), put onto its ports where they are now:
 * its ends snapped to them, and squared only where an end was not at its port
 * any more (or where `squared` says, when the caller knows better than the
 * points: a route made for ports somewhere else). A route whose ports did not
 * move is put back as it was saved. Nothing when too little of it is left to
 * draw.
 */
export function routeOntoPorts(index: GModelIndex, edge: GEdge, points: Point[], squared?: [boolean, boolean], moved?: Set<string>): Point[] | undefined {
    const full = normalizePersistedRouteToFullPolyline(index, edge, points);
    const isMoved = (saved: Point | undefined, now: Point | undefined): boolean =>
        !!saved && !!now && (Math.abs(saved.x - now.x) > SLANT_PX || Math.abs(saved.y - now.y) > SLANT_PX);
    const endsMoved: [boolean, boolean] = squared ?? [isMoved(points[0], full[0]), isMoved(points[points.length - 1], full[full.length - 1])];
    if (endsMoved[0] || endsMoved[1]) {
        moved?.add(String(edge.id));
    }
    const cleaned = endsMoved[0] || endsMoved[1]
        ? squareRoute(cleanLegacyFanoutPoints(full), endSides(index, edge), endsMoved)
        : cleanLegacyFanoutPoints(full);
    return cleaned.length >= 2 ? routeInsideFrames(index, edge, cleaned) : undefined;
}

/**
 * Each saved route put back onto its edge (`routeOntoPorts`); the ids of the
 * edges it cannot route are returned. `moved`, when given, gets the id of each
 * edge whose route was squared because one of its ports moved since it was
 * saved: a route whose ports did not move is the one a person saved.
 */
export function applyPersistedEdgeRoutes(root: GModelRoot, edgeRoutes: Map<string, Point[]>, moved?: Set<string>): string[] {
    const index = new GModelIndex();
    index.indexRoot(root);
    const signatureCounts = buildEdgeSignatureCounts(root);
    const unrouted: string[] = [];

    const visit = (element: any): void => {
        if (!element) {
            return;
        }
        if (element instanceof GEdge) {
            // A transition of an automaton is drawn from its states' places:
            // a route saved for one (by an older build) is not put back.
            if (element.type === WorkflowDiagramTypes.EDGE_TRANSITION) {
                return;
            }
            const args = element.args as Record<string, unknown> | undefined;
            const key = edgeRouteKeyFor(args, signatureCounts);
            if (!key) {
                return;
            }
            const astPath = args?.[WorkflowDiagramMetadata.AST_PATH];
            const points = edgeRoutes.get(key)
                ?? (typeof astPath === 'string' && astPath.trim() !== '' ? edgeRoutes.get(astPath) : undefined);
            if (points) {
                (element as any).routingPoints = routeOntoPorts(index, element, points, undefined, moved);
            }
            // Only an edge between two ports can be routed; one that cannot
            // would be listed, and rerouted for nothing, on every load.
            const routed = (element as any).routingPoints;
            const routable = index.find(element.sourceId) instanceof GPort && index.find(element.targetId) instanceof GPort;
            if (routable && !(Array.isArray(routed) && routed.length >= 2)) {
                unrouted.push(String(element.id));
            }
        }
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                visit(child);
            }
        }
    };
    visit(root);
    return unrouted;
}
