/**
 * The routes of the edges of one frame: in it, and off its title.
 *
 * A frame is no obstacle to the router, which has to lead edges through its
 * border. So an edge between two nodes of one frame that had no room between
 * them went round all of them: out of the frame at the left, and over its
 * title. The edges of a block of the producer's source (`blockOfEdge`) are
 * routed by themselves here, with the frame's border and its title as walls.
 *
 * In a frame there is less room than on the diagram: a member may stand as
 * near its border as the frame's padding. An end starts off its port by half
 * of the room there, so that a line beside a node runs between it and the
 * border. A group in the frame is a node like any other, whatever it holds.
 */
import { GNode, GPort, type GModelElement } from '@eclipse-glsp/server';
import { WorkflowDiagramConstants, type PortSide } from '@dialogram/shared';
import { routeOrthogonal, type RouterConnector, type RouterObstacle } from './libavoid-router';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
/** An end of an edge at a port's anchor; `onFrame`: the port is on the frame's own border. */
export interface FrameEnd extends Point {
    side: PortSide;
    onFrame: boolean;
}
export interface FrameEdge {
    id: string;
    source: FrameEnd;
    target: FrameEnd;
}

/** How far a line keeps from a node and from the border; less where that leaves an edge no way through. */
const CLEARANCES_PX = [10, 5, 2];
const STUB_PX = 12;
/** How thick a wall is: more than a line would go round for. */
const WALL_PX = 10000;

/** Whether every step of `route` goes along one axis: the router answers a slanted line where it finds no way. */
const isSquare = (route: readonly Point[]): boolean =>
    route.every(({ x, y }, k) => k === 0 || Math.abs(x - route[k - 1].x) < 0.5 || Math.abs(y - route[k - 1].y) < 0.5);

/** The routes of `edges`, all of the frame `group` drawn at `frame`, but for one with no way through it; none when the router is not there. */
export async function routesInFrame(group: GModelElement, frame: Box, edges: readonly FrameEdge[], nudge: number): Promise<Map<string, Point[]>> {
    const right = frame.x + frame.width;
    const title = frame.y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX;
    const foot = frame.y + frame.height;
    const wall = (id: string, x: number, y: number, width: number, height: number): RouterObstacle => ({ id, x, y, width, height });
    const obstacles: RouterObstacle[] = [
        wall('left', frame.x - WALL_PX, title - WALL_PX, WALL_PX, foot - title + 2 * WALL_PX),
        wall('right', right, title - WALL_PX, WALL_PX, foot - title + 2 * WALL_PX),
        wall('title', frame.x, title - WALL_PX, frame.width, WALL_PX),
        wall('foot', frame.x, foot, frame.width, WALL_PX)
    ];
    // What an end has beside it: the same, a member with its ports, which stand out of it.
    const beside = [...obstacles];
    for (const child of group.children) {
        if (child instanceof GNode && child.size) {
            const box = { id: child.id, x: frame.x + (child.position?.x ?? 0), y: frame.y + (child.position?.y ?? 0), ...child.size };
            obstacles.push(box);
            const ports = child.children.filter((port): port is GPort => port instanceof GPort);
            const from = Math.min(0, ...ports.map(({ position }) => position?.x ?? 0));
            const to = Math.max(box.width, ...ports.map(({ position, size }) => (position?.x ?? 0) + (size?.width ?? 0)));
            beside.push({ ...box, x: box.x + from, width: to - from });
        }
    }
    // An end on the border starts on it and goes in: its port leads out.
    const inwards = (end: FrameEnd): { at: Point; side: PortSide; stub: number } => {
        const side = end.onFrame ? (end.side === 'EAST' ? 'WEST' : 'EAST') : end.side;
        const at = { x: end.onFrame ? (end.side === 'EAST' ? right : frame.x) : end.x, y: end.y };
        const rooms = beside.filter(each => each.y < at.y && at.y < each.y + each.height)
            .map(each => side === 'EAST' ? each.x - at.x : at.x - each.x - each.width).filter(room => room > 0);
        return { at, side, stub: Math.min(STUB_PX, Math.min(...rooms) / 2) };
    };
    const connectors = edges.map(({ id, source, target }): RouterConnector => {
        const [from, to] = [inwards(source), inwards(target)];
        // Two ends that face each other meet half way: past it, the line would run back.
        const between = from.side === to.side ? 0 : (to.at.x - from.at.x) * (from.side === 'EAST' ? 1 : -1);
        if (between > 0) {
            from.stub = Math.min(from.stub, between / 2);
            to.stub = Math.min(to.stub, between / 2);
        }
        return { id, source: from.at, target: to.at, sourceSide: from.side, targetSide: to.side, sourceStub: from.stub, targetStub: to.stub };
    });
    let routes = new Map<string, Point[]>();
    for (const clearance of CLEARANCES_PX) {
        const found = await routeOrthogonal(obstacles, connectors, { shapeBufferDistance: clearance, idealNudgingDistance: nudge, sharedPortPaths: true });
        routes = new Map([...found ?? []].filter(([, route]) => route.length > 1 && isSquare(route)));
        if (!found || routes.size === edges.length) {
            break;
        }
    }
    for (const { id, source, target } of edges) {
        const route = routes.get(id);
        if (route) {
            // To the anchors, which for a port on the border are past it.
            route[0] = { x: source.x, y: source.y };
            route[route.length - 1] = { x: target.x, y: target.y };
        }
    }
    return routes;
}
