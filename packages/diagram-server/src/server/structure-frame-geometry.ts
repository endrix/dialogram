/**
 * The geometry of the frames an `if` and a loop are drawn as, from where their
 * members are: the same after a layout and when a saved layout is opened again.
 *
 * ELK places the members, the arms and the frames (structure-frames.ts gives
 * it each frame's padding and minimum), but the size it gives a frame is not
 * one a saved layout can give back: it keeps room inside a frame for the
 * routes of the edges that end on the frame's own ports, and it moves those
 * ports where it routes them, while the diagram keeps them on their rows.
 * And a saved layout keeps places, not sizes. So after a layout, and after a
 * saved layout is put back, every frame is settled the same way, innermost
 * first, from its members' places alone:
 *
 * - an arm's members, as a whole, go to the arm's padding (under its header
 *   band), and the arm is as large as they are with its padding round them,
 *   never under its minimum;
 * - a control frame's arms, as a whole, go to its padding (under its ports'
 *   rows), and the frame is as large as they are with its padding, never under
 *   its minimum; the ports on its right side go to its right edge.
 *
 * When places are put back, a node a frame holds is moved only out of its
 * band and padding, on its own, never back to the corner with the others:
 * a drag inside an arm is kept, and a drag out of it on the left or the top
 * moves no other node.
 *
 * Settling a settled frame changes nothing, so a saved layout opened again is
 * drawn as the layout that saved it. A frame settled after a layout is no
 * larger than the room ELK gave it (ELK keeps at least the padding round what
 * a frame holds, and puts unconnected arms one under another), so nothing it
 * did not cover before is under it after. After a layout, an edge with an
 * end in a frame, or on a frame's port, is routed again onto its ports
 * (`settleStructureFramesAfterLayout`); when places are put back, the saved
 * routes are put back onto their ports as any saved route is.
 */
import { GEdge, GModelElement, GModelIndex, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import { portAnchor, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { controlsHolding, frameLayoutOf, INWARD_PORT_ARG, laneX, StructureFrameRule } from '../model/structure-frames';
import type { PyGraphDocument } from '../model/graph-gmodel-source';
import { routeOrthogonal, type RouterConnector, type RouterObstacle } from '../routing/libavoid-router';
import { routeOntoPorts } from '../routing/persisted-edge-routes';
import { makeRoom } from '../operations/make-room';

type Point = { x: number; y: number };

const ARM_TYPES: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_STRUCTURE_THEN,
    WorkflowDiagramTypes.NODE_STRUCTURE_ELSE,
    WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH
]);
const CONTROL_TYPES: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_STRUCTURE_IF,
    WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH
]);

/** An arm of an `if` or a loop's body: a scope's frame, inside its control frame. */
export function isArm(element: unknown): element is GNode {
    const node = element as GNode;
    return element instanceof GNode && ARM_TYPES.has(node.type)
        && typeof (node.args as Record<string, unknown> | undefined)?.['wf:scopeId'] === 'string'
        && frameLayoutOf(node as any) !== undefined;
}

/** The frame of an `if` or a loop node, built with its padding and its minimum. */
export function isControlFrame(element: unknown): element is GNode {
    const node = element as GNode;
    return element instanceof GNode && CONTROL_TYPES.has(node.type)
        && typeof (node.args as Record<string, unknown> | undefined)?.['wf:scopeId'] !== 'string'
        && frameLayoutOf(node as any) !== undefined;
}

/** Whether `element` is a frame this module settles. */
export function isStructureFrame(element: unknown): element is GNode {
    return isArm(element) || isControlFrame(element);
}

/** The nodes `frame` holds: its members, or its arms. */
function heldNodes(frame: GNode): GNode[] {
    return (frame.children ?? []).filter((child): child is GNode => child instanceof GNode);
}

/** Every frame under `element`, innermost first. */
function framesInnermostFirst(element: GModelElement, out: GNode[] = []): GNode[] {
    for (const child of element.children ?? []) {
        framesInnermostFirst(child, out);
    }
    if (isStructureFrame(element)) {
        out.push(element);
    }
    return out;
}

/**
 * A frame's arms one under another, in the order they are its children
 * (`then` over `else`), as wide as the widest: where ELK put them one under
 * another, in whichever order. Arms it put side by side (an edge between two
 * of them makes it) stay where it put them.
 */
function stackArms(arms: GNode[]): void {
    if (arms.length < 2) {
        return;
    }
    const span = (arm: GNode): [number, number] => [arm.position?.x ?? 0, (arm.position?.x ?? 0) + (arm.size?.width ?? 0)];
    const stacked = arms.every(arm => arms.every(other => {
        const [a0, a1] = span(arm);
        const [b0, b1] = span(other);
        return a0 < b1 && b0 < a1;
    }));
    if (!stacked) {
        return;
    }
    const left = Math.min(...arms.map(arm => arm.position?.x ?? 0));
    const width = Math.max(...arms.map(arm => arm.size?.width ?? 0));
    let y = Math.min(...arms.map(arm => arm.position?.y ?? 0));
    for (const arm of arms) {
        arm.position = { x: left, y };
        arm.size = { width, height: arm.size?.height ?? 0 };
        y += (arm.size.height) + StructureFrameRule.ARM_GAP_PX;
    }
}

/**
 * Put what `frame` holds, as a whole, at its padding (`anchored`), or only
 * out of its header band and padding where it lies in them, and size it
 * round that: an arm round its members, a control frame round its arms.
 */
function settleFrame(frame: GNode, anchored: boolean): void {
    const layout = frameLayoutOf(frame as any)!;
    const { padding, minimum } = layout;
    const held = heldNodes(frame);
    if (isControlFrame(frame)) {
        stackArms(held);
    }
    let right = 0;
    let bottom = 0;
    if (held.length > 0) {
        const left = Math.min(...held.map(node => node.position?.x ?? 0));
        const top = Math.min(...held.map(node => node.position?.y ?? 0));
        // A node moved out of the padding never lands on the very place of
        // another: two nodes at one point are what a record never placed
        // reads as (`countCoincidentNodes`), and its next opening would lay
        // the diagram out again.
        const placeOf = (point: { x: number; y: number }): string => `${point.x},${point.y}`;
        const taken = new Set(anchored ? [] : held
            .filter(node => (node.position?.x ?? 0) >= padding.left && (node.position?.y ?? 0) >= padding.top)
            .map(node => placeOf(node.position ?? { x: 0, y: 0 })));
        for (const node of held) {
            const at = node.position ?? { x: 0, y: 0 };
            // After a layout, all of it as a whole; when places are put back,
            // each node on its own, and only one that lies in the band or the
            // padding: the others stay where they were put.
            node.position = anchored
                ? { x: at.x + padding.left - left, y: at.y + padding.top - top }
                : { x: Math.max(at.x, padding.left), y: Math.max(at.y, padding.top) };
            if (!anchored && (node.position.x !== at.x || node.position.y !== at.y)) {
                while (taken.has(placeOf(node.position))) {
                    node.position = { x: node.position.x + 1, y: node.position.y + 1 };
                }
                taken.add(placeOf(node.position));
            }
            right = Math.max(right, node.position.x + (node.size?.width ?? 0));
            bottom = Math.max(bottom, node.position.y + (node.size?.height ?? 0));
        }
    }
    frame.size = {
        width: Math.max(minimum.width, right + padding.right),
        height: Math.max(minimum.height, bottom + padding.bottom)
    };
    if (isControlFrame(frame)) {
        // Its ports on their rows (the diagram places them, never ELK), the
        // right side's on its right edge.
        for (const port of frame.children ?? []) {
            if (port instanceof GPort && (port as any).layoutOptions?.['elk.port.side'] === 'EAST') {
                const width = port.size?.width ?? 0;
                port.position = { x: frame.size.width - width / 2, y: port.position?.y ?? 0 };
            }
        }
    }
}

/**
 * Settle every frame of an `if` or a loop under `root`, innermost first.
 * After a layout (`anchored`, the default) what a frame holds goes to its
 * padding as a whole. When places are put back (a reopening, a rebuild, a
 * run's refresh) each node stays where it was put, and one that lies in a
 * header band or a padding is moved out of it alone: a node dragged inside
 * an arm keeps its place, and its arm-mates theirs whatever it does. Returns whether there was a frame:
 * a diagram without frames is left as it was.
 */
export function settleStructureFrames(root: GModelElement, anchored = true, clearing?: FrameClearing): boolean {
    const frames = framesInnermostFirst(root);
    for (const frame of frames) {
        // When places are put back, an arm's members first make way for the
        // frames it holds, then the arm is sized round them.
        if (!anchored && isArm(frame)) {
            clearFramesAmong(frame, clearing);
        }
        settleFrame(frame, anchored);
    }
    if (!anchored) {
        clearFramesAmong(root, clearing);
    }
    return frames.length > 0;
}

/**
 * What a settling with places put back is told and tells of the frames it
 * clears: `stay`, the nodes a drop moved, whose frames keep their place
 * when two frames meet; `moved`, filled with each node it moved out of a
 * frame's way.
 */
export interface FrameClearing {
    stay?: ReadonlySet<string>;
    moved?: GNode[];
}

/**
 * Take the routes off the edges with an end on `moved` (or anything inside
 * them), to be routed again as a move routes them; returns their ids.
 */
export function unrouteEdgesOf(root: GModelElement, moved: readonly GNode[]): string[] {
    if (moved.length === 0) {
        return [];
    }
    const ends = new Set<string>();
    const collect = (element: GModelElement): void => {
        ends.add(String(element.id));
        (element.children ?? []).forEach(collect);
    };
    moved.forEach(collect);
    const ids: string[] = [];
    const visit = (element: GModelElement): void => {
        if (element instanceof GEdge && (ends.has(element.sourceId) || ends.has(element.targetId))) {
            (element as any).routingPoints = [];
            ids.push(String(element.id));
        }
        (element.children ?? []).forEach(visit);
    };
    visit(root);
    return ids;
}

/** The gap left between a frame and a node moved out of its way. */
export const FRAME_CLEARANCE_PX = 20;

/** An `if` or a loop drawn open: a control frame that holds its arms. */
function isOpenFrame(node: GNode): boolean {
    return isControlFrame(node) && heldNodes(node).some(child => isArm(child));
}

type Box = { x: number; y: number; width: number; height: number };

const boxOf = (node: GNode): Box => ({ x: node.position?.x ?? 0, y: node.position?.y ?? 0, width: node.size?.width ?? 0, height: node.size?.height ?? 0 });

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Nothing that `parent` holds lies over one of the open frames it holds: a
 * node a frame covers (a record that put a node there, a frame grown on a
 * drop or by an edit) goes to the nearest free place beside the frame. A
 * frame that holds a node `stay` names keeps its place; of two frames that
 * meet, the one cleared first does. Each node moved is added to `moved`.
 */
function clearFramesAmong(parent: GModelElement, clearing?: FrameClearing): void {
    const held = (parent.children ?? []).filter((child): child is GNode => child instanceof GNode);
    const frames = held.filter(isOpenFrame);
    if (frames.length === 0) {
        return;
    }
    const holdsStay = (node: GNode): boolean => {
        const stay = clearing?.stay;
        if (!stay || stay.size === 0) {
            return false;
        }
        const visit = (element: GModelElement): boolean => stay.has(String(element.id)) || (element.children ?? []).some(visit);
        return visit(node);
    };
    frames.sort((a, b) => Number(holdsStay(b)) - Number(holdsStay(a)));
    // Inside an arm a node stays out of its band and padding.
    const limit = isArm(parent) ? frameLayoutOf(parent as any)?.padding : undefined;
    const cleared = new Set<GNode>();
    for (const frame of frames) {
        for (const node of held) {
            if (node === frame || !overlaps(boxOf(node), boxOf(frame))) {
                continue;
            }
            // A frame already cleared keeps its place: this one goes.
            const [moving, from] = cleared.has(node) ? [frame, node] : [node, frame];
            moving.position = besideFrame(moving, boxOf(from), held, limit);
            clearing?.moved?.push(moving);
            if (moving === frame) {
                break;
            }
        }
        cleared.add(frame);
    }
}

/**
 * Whether `grown`, a node that took more room where it stands (a picture's
 * room), lies over a node its parent holds.
 */
export function coversASibling(grown: GNode): boolean {
    const held = ((grown.parent as GModelElement | undefined)?.children ?? []).filter((child): child is GNode => child instanceof GNode);
    return held.some(node => node !== grown && overlaps(boxOf(node), boxOf(grown)));
}

/**
 * Nothing its parent holds lies over `grown`, a node that took more room
 * where it stands and was `before` in size: as a node that opens makes room
 * (make-room.ts), the nodes stacked under it move down by what it grew in
 * height and those beside it on the right move right by what it grew in
 * width, each column as one; a node it covers still goes to the nearest free
 * place beside it, as a node a frame covers does. Each node moved is added
 * to `moved`.
 */
export function clearAround(grown: GNode, before: { width: number; height: number }, clearing?: FrameClearing): void {
    const parent = grown.parent as GModelElement | undefined;
    const held = (parent?.children ?? []).filter((child): child is GNode => child instanceof GNode);
    const id = String(grown.id);
    const at = boxOf(grown);
    const boxes = held.map(node => ({ id: String(node.id), ...boxOf(node) }));
    // Under it is what lies under the node as it was; beside it, the rest
    // that lies to its right. Each moves one way only.
    const under = boxes.filter(box => box.id === id || box.y >= at.y + before.height);
    const beside = boxes.filter(box => box.id === id || (box.y < at.y + before.height && box.x >= at.x + before.width));
    const down = makeRoom(under, id, before.height);
    const right = makeRoom(beside.map(box => ({ id: box.id, x: box.y, y: box.x, width: box.height, height: box.width })), id, before.width);
    for (const node of held) {
        const dy = down.get(String(node.id)) ?? 0;
        const dx = right.get(String(node.id)) ?? 0;
        if (dx !== 0 || dy !== 0) {
            node.position = { x: (node.position?.x ?? 0) + dx, y: (node.position?.y ?? 0) + dy };
            clearing?.moved?.push(node);
        }
    }
    const limit = parent && isArm(parent) ? frameLayoutOf(parent as any)?.padding : undefined;
    for (const node of held) {
        if (node !== grown && overlaps(boxOf(node), boxOf(grown))) {
            node.position = besideFrame(node, boxOf(grown), held, limit);
            if (!clearing?.moved?.includes(node)) {
                clearing?.moved?.push(node);
            }
        }
    }
}

/**
 * The nearest place beside `frame` (to its right, under it, to its left,
 * over it) where `node` lies over none of `held`, a gap away from what it
 * passes; to the left and over it, never into `limit`.
 */
function besideFrame(node: GNode, frame: Box, held: readonly GNode[], limit?: { top: number; left: number }): Point {
    const at = node.position ?? { x: 0, y: 0 };
    const { width, height } = node.size ?? { width: 0, height: 0 };
    const gap = FRAME_CLEARANCE_PX;
    const others = held.filter(other => other !== node);
    const ways: Array<{ start: Point; past: (hit: Box) => Point }> = [
        { start: { x: frame.x + frame.width + gap, y: at.y }, past: hit => ({ x: hit.x + hit.width + gap, y: at.y }) },
        { start: { x: at.x, y: frame.y + frame.height + gap }, past: hit => ({ x: at.x, y: hit.y + hit.height + gap }) },
        { start: { x: frame.x - width - gap, y: at.y }, past: hit => ({ x: hit.x - width - gap, y: at.y }) },
        { start: { x: at.x, y: frame.y - height - gap }, past: hit => ({ x: at.x, y: hit.y - height - gap }) }
    ];
    let best: Point | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const way of ways) {
        let place: Point | undefined = way.start;
        // Each step goes past one node it would lie over, never back.
        for (let step = 0; place && step <= others.length; step++) {
            const hit = others.find(other => overlaps({ ...place!, width, height }, boxOf(other)));
            if (!hit) {
                break;
            }
            place = step < others.length ? way.past(boxOf(hit)) : undefined;
        }
        if (!place || (limit && (place.x < limit.left || place.y < limit.top))) {
            continue;
        }
        const distance = Math.abs(place.x - at.x) + Math.abs(place.y - at.y);
        if (distance < bestDistance) {
            best = place;
            bestDistance = distance;
        }
    }
    // Right of the frame there is always a free place (the first way never
    // turns back), so `best` is found.
    return best ?? ways[0].start;
}

function absolute(element: GModelElement | undefined): Point {
    let x = 0;
    let y = 0;
    for (let current: any = element; current; current = current.parent) {
        x += current.position?.x ?? 0;
        y += current.position?.y ?? 0;
    }
    return { x, y };
}

/** Whether `element` is a frame, or lies in one. */
function inFrame(element: GModelElement | undefined): boolean {
    for (let current: any = element; current; current = current.parent) {
        if (isStructureFrame(current)) {
            return true;
        }
    }
    return false;
}

/** Whether `port` is a port of a control frame, which ELK places elsewhere than the diagram does. */
function onControlFrame(element: GModelElement | undefined): boolean {
    return element instanceof GPort && isControlFrame(element.parent);
}

/**
 * The boxes a route through the diagram keeps clear of: every node with no
 * node inside, and the bands of the frames, which hold their titles and the
 * rows of their ports with the ports' names.
 */
export function obstaclesOf(root: GModelElement): RouterObstacle[] {
    const out: RouterObstacle[] = [];
    const visit = (element: GModelElement): void => {
        if (element instanceof GNode && element.size && element.size.width > 0 && element.size.height > 0) {
            const at = absolute(element);
            const layout = isStructureFrame(element) ? frameLayoutOf(element as any) : undefined;
            if (layout) {
                // A frame is crossed, but not its header band, nor its ports' rows.
                out.push({ id: `${element.id}::band`, x: at.x, y: at.y, width: element.size.width, height: layout.padding.top - StructureFrameRule.ARM_PAD_PX / 2 });
            } else if (!(element.children ?? []).some(child => child instanceof GNode)) {
                out.push({ id: String(element.id), x: at.x, y: at.y, width: element.size.width, height: element.size.height });
            }
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
    return out;
}

/**
 * Settle the frames after a layout, and give the edges with an end in a
 * frame, or on a frame's port, a route onto their ports. A route whose two
 * ends moved together moves with them. Any other is routed again, round the
 * nodes and the frames' bands (libavoid, as a reroute is), since ELK routed
 * it to where it put a frame's ports, not where the diagram has them; where
 * libavoid is not there, it is a jog from one port to the other
 * (`routeOntoPorts` of its two ends), without ELK's bends. An edge from an
 * inward port stays in its frame: where libavoid's route leaves it, or
 * libavoid is not there, it runs down the frame's lane (`laneRoute`). Every
 * edge of the diagram stays at the root, its route absolute.
 */
export async function settleStructureFramesAfterLayout(root: GModelRoot): Promise<void> {
    const index = new GModelIndex();
    index.indexRoot(root);
    const edges: GEdge[] = [];
    const collect = (element: GModelElement): void => {
        if (element instanceof GEdge) {
            edges.push(element);
        }
        for (const child of element.children ?? []) {
            collect(child);
        }
    };
    collect(root);
    const ends = (edge: GEdge): [GModelElement | undefined, GModelElement | undefined] =>
        [index.find(edge.sourceId), index.find(edge.targetId)];
    const touched = edges.filter(edge => ends(edge).some(end => inFrame(end)));
    const before = new Map(touched.map(edge => [edge, ends(edge).map(end => absolute(end))] as const));
    if (!settleStructureFrames(root)) {
        return;
    }
    const toRoute: GEdge[] = [];
    for (const edge of touched) {
        const points = (edge as any).routingPoints as Point[] | undefined;
        const [sourceEnd, targetEnd] = ends(edge);
        const [source, target] = [sourceEnd, targetEnd].map(end => absolute(end));
        const [was, wasTarget] = before.get(edge)!;
        const dx = source.x - was.x;
        const dy = source.y - was.y;
        const together = Math.abs(dx - (target.x - wasTarget.x)) < 1e-6 && Math.abs(dy - (target.y - wasTarget.y)) < 1e-6;
        if (together && !onControlFrame(sourceEnd) && !onControlFrame(targetEnd) && Array.isArray(points) && points.length >= 2) {
            (edge as any).routingPoints = points.map(p => ({ x: p.x + dx, y: p.y + dy }));
        } else {
            toRoute.push(edge);
        }
    }
    const connectors: RouterConnector[] = [];
    for (const edge of toRoute) {
        const source = anchorOf(index, edge.sourceId);
        const target = anchorOf(index, edge.targetId);
        if (source && target) {
            connectors.push({ id: String(edge.id), source, target, sourceSide: source.side, targetSide: target.side });
        }
    }
    const routes = await routeOrthogonal(obstaclesOf(root), connectors, {
        shapeBufferDistance: FRAME_ROUTE.CLEARANCE_PX,
        idealNudgingDistance: FRAME_ROUTE.EDGE_GAP_PX,
        portStub: FRAME_ROUTE.STUB_PX,
        sharedPortPaths: true
    }).catch(() => undefined);
    for (const edge of toRoute) {
        const route = routes?.get(String(edge.id));
        // An edge from an inward port stays in its frame: where libavoid's
        // route would leave it, or libavoid is not there, it runs down the
        // frame's lane (`laneRoute`).
        const frame = inwardFrameOf(index.find(edge.sourceId));
        if (route && route.length >= 2 && (!frame || route.every(point => withinFrame(frame, point)))) {
            // Where two ends are nearer than two stubs (a lane, a frame's pin
            // beside the node before it), libavoid's stubs fold back on
            // themselves: a point between two on one line is left out.
            (edge as any).routingPoints = straightened(route.map(p => ({ x: p.x, y: p.y })));
            continue;
        }
        if (frame) {
            const lane = laneRoute(index, edge, frame);
            if (lane) {
                (edge as any).routingPoints = lane;
                continue;
            }
        }
        // Without libavoid: ELK's bends led to where it put the ports, so
        // they are left, and the route is a jog from one port to the other.
        const points = (edge as any).routingPoints as Point[] | undefined;
        if (Array.isArray(points) && points.length >= 2) {
            (edge as any).routingPoints = routeOntoPorts(index, edge, [points[0], points[points.length - 1]], [true, true]);
        }
    }
    // As an opening puts them back (source-model-storage.ts): the same routes.
    unstairFrameRoutes(root);
}

/** The frame whose inward port `element` is, if it is one. */
function inwardFrameOf(element: GModelElement | undefined): GNode | undefined {
    return element instanceof GPort && (element.args as Record<string, unknown> | undefined)?.[INWARD_PORT_ARG] === true
        && isControlFrame(element.parent) ? element.parent : undefined;
}

/** Whether `point` lies on `frame` or inside it. */
function withinFrame(frame: GNode, point: Point): boolean {
    const at = absolute(frame);
    const e = 0.01;
    return point.x >= at.x - e && point.x <= at.x + (frame.size?.width ?? 0) + e
        && point.y >= at.y - e && point.y <= at.y + (frame.size?.height ?? 0) + e;
}

/**
 * The route of an edge from an inward port of `frame` that stays in it: from
 * the port to the right, to its lane (the `k`th inward port's at `laneX(k)`),
 * down the lane to the row of the port it goes to, and across to that port.
 */
function laneRoute(index: GModelIndex, edge: GEdge, frame: GNode): Point[] | undefined {
    const source = anchorOf(index, edge.sourceId);
    const target = anchorOf(index, edge.targetId);
    if (!source || !target) {
        return undefined;
    }
    const inwardPorts = (frame.children ?? [])
        .filter((child): child is GPort => child instanceof GPort && inwardFrameOf(child) === frame)
        .sort((a, b) => (a.position?.y ?? 0) - (b.position?.y ?? 0));
    const x = absolute(frame).x + laneX(Math.max(0, inwardPorts.findIndex(port => port.id === edge.sourceId)), frameLayoutOf(frame as any)!.padding);
    return straightened([{ x: source.x, y: source.y }, { x, y: source.y }, { x, y: target.y }, { x: target.x, y: target.y }]);
}

/**
 * The routes of the edges with an end in a frame of an `if` or a loop, or on
 * a frame's port, without a stair: a saved route put onto a port that moved
 * since (`routeOntoPorts`) goes out of one port and into the other by a stub
 * each, and where the two ports are nearer than two stubs (members side by
 * side in an arm) the stubs cross, and the route steps back between two
 * vertical runs. Such a step, between two runs the same way and with the
 * route going on the way it came, is one vertical run halfway instead.
 * `only`, when given, names the edges to look at: at an opening, the routes
 * squared onto a port that moved; a route put back as saved is left as is.
 */
export function unstairFrameRoutes(root: GModelRoot, only?: ReadonlySet<string>): void {
    const index = new GModelIndex();
    index.indexRoot(root);
    const visit = (element: GModelElement): void => {
        if (element instanceof GEdge && (!only || only.has(String(element.id)))
            && [element.sourceId, element.targetId].some(id => inFrame(index.find(id)))) {
            const points = (element as any).routingPoints as Point[] | undefined;
            if (Array.isArray(points) && points.length >= 6) {
                (element as any).routingPoints = unstaired(points);
            }
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
}

/** `points` with each stair (`unstairFrameRoutes`) made one vertical run halfway. */
function unstaired(points: Point[]): Point[] {
    const e = 1e-6;
    const horizontal = (a: Point, b: Point): boolean => Math.abs(a.y - b.y) < e && Math.abs(a.x - b.x) >= e;
    const vertical = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) < e && Math.abs(a.y - b.y) >= e;
    const out = [...points];
    for (let i = 0; i + 5 < out.length; i++) {
        const [p0, p1, p2, p3, p4, p5] = out.slice(i, i + 6);
        const way = Math.sign(p1.x - p0.x);
        if (horizontal(p0, p1) && vertical(p1, p2) && horizontal(p2, p3) && vertical(p3, p4) && horizontal(p4, p5)
            && Math.sign(p3.x - p2.x) === -way && Math.sign(p5.x - p4.x) === way
            && Math.sign(p2.y - p1.y) === Math.sign(p4.y - p3.y)) {
            const x = (p1.x + p3.x) / 2;
            if ((x - p0.x) * way > 0 && (p5.x - x) * way > 0) {
                out.splice(i + 1, 4, { x, y: p0.y }, { x, y: p5.y });
            }
        }
    }
    return out;
}

/** `points` without a point that repeats the one before it, or lies on the line through its neighbours. */
function straightened(points: Point[]): Point[] {
    const out: Point[] = [];
    for (const point of points) {
        const last = out[out.length - 1];
        if (last && Math.abs(last.x - point.x) < 1e-6 && Math.abs(last.y - point.y) < 1e-6) {
            continue;
        }
        const before = out[out.length - 2];
        if (before && last
            && ((Math.abs(before.x - last.x) < 1e-6 && Math.abs(last.x - point.x) < 1e-6)
                || (Math.abs(before.y - last.y) < 1e-6 && Math.abs(last.y - point.y) < 1e-6))) {
            out[out.length - 1] = point;
            continue;
        }
        out.push(point);
    }
    return out;
}

/** How a route to a frame is drawn: the reroute's clearance, gap and stub. */
const FRAME_ROUTE = {
    CLEARANCE_PX: 15,
    EDGE_GAP_PX: 8,
    STUB_PX: 25
} as const;

function anchorOf(index: GModelIndex, portId: string): (Point & { side: 'WEST' | 'EAST' }) | undefined {
    const port = index.find(portId);
    if (!(port instanceof GPort)) {
        return undefined;
    }
    return portAnchor({
        absolute: absolute(port),
        size: port.size,
        direction: (port as any).args?.[WorkflowDiagramMetadata.PORT_DIRECTION] as string | undefined,
        side: (port as any).args?.[WorkflowDiagramMetadata.PORT_SIDE] as string | undefined,
        type: port.type
    });
}

/**
 * Whether `positions`, a saved record, was saved for frames of an `if` or a
 * loop drawn otherwise than now (an earlier version's): such a record puts
 * the members, the arms and their neighbours where those frames had them,
 * and the drawing overlaps until it is laid out again. Two signs, each one a
 * layout of this version never leaves:
 *
 * - an open frame whose first arm is not at its top padding: a layout puts
 *   what a frame holds at its padding as a whole, and nothing but a layout
 *   moves an arm in its frame (an arm is not dragged, and a frame dragged
 *   takes its arms with it). The top only: the left padding changes with an
 *   ordinary edit (an output that comes to face inward, or stops to, adds or
 *   takes away the room of its name), the top with the frame's geometry;
 * - an `if` or a loop drawn closed (it holds no node) whose arm the record
 *   places, in a record that places no node the graph no longer has: the
 *   record was saved while it was drawn as a frame. A record saved before
 *   the last node of a body or an arm was deleted still places that node
 *   (a deletion saves nothing), and is the arrangement of this version.
 *
 * `graph` is the model as built, before places are put back; a diagram with
 * no `if` or loop gives `false` without reading the record.
 */
export function savedForOtherFrames(graph: unknown, doc: PyGraphDocument, positions: ReadonlyMap<string, Point>): boolean {
    const controls = (doc.graph.nodes ?? []).filter(node => node.kind === 'if' || node.kind === 'loop');
    if (controls.length === 0) {
        return false;
    }
    const keyOf = (element: any): string | undefined => {
        const key = element?.args?.[WorkflowDiagramMetadata.AST_PATH]
            ?? element?.args?.[WorkflowDiagramMetadata.ENTITY_NAME]
            ?? element?.args?.[WorkflowDiagramMetadata.PORT_NAME];
        return typeof key === 'string' ? key : undefined;
    };
    const holding = controlsHolding(doc);
    const closedArms = new Set((doc.graph.subgraphs ?? [])
        .filter(scope => typeof scope.controlNodeId === 'string' && controls.some(node => node.id === scope.controlNodeId)
            && !holding.has(scope.controlNodeId))
        .map(scope => `scope:${scope.id}`));
    if ([...closedArms].some(key => positions.has(key))) {
        const drawn = new Set<string>();
        const collect = (element: any): void => {
            const key = typeof element?.type === 'string' && element.type.startsWith('node:') ? keyOf(element) : undefined;
            if (key) {
                drawn.add(key);
            }
            for (const child of element?.children ?? []) {
                collect(child);
            }
        };
        collect(graph);
        if ([...positions.keys()].every(key => drawn.has(key) || closedArms.has(key))) {
            return true;
        }
    }
    let other = false;
    const visit = (element: any): void => {
        if (other || !element || typeof element !== 'object') {
            return;
        }
        const layout = CONTROL_TYPES.has(element.type) && typeof element.args?.['wf:scopeId'] !== 'string' ? frameLayoutOf(element) : undefined;
        const at = layout ? positions.get(keyOf(element) ?? '') : undefined;
        if (layout && at) {
            const arms = (element.children ?? [])
                .filter((child: any) => ARM_TYPES.has(child?.type) && typeof child.args?.['wf:scopeId'] === 'string')
                .map((arm: any) => positions.get(keyOf(arm) ?? ''));
            if (arms.length > 0 && arms.every((arm: Point | undefined) => arm !== undefined)) {
                const top = Math.min(...arms.map((arm: Point) => arm.y)) - at.y;
                other = Math.abs(top - layout.padding.top) > 0.5;
            }
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(graph);
    return other;
}
