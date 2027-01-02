/**
 * A group's geometry when a saved layout is reopened.
 *
 * A saved layout restores node positions and edge routes and skips the
 * layout run. A group's size and the ports on its frame come from that run
 * alone (ELK sizes a group around its members and places its boundary ports
 * where its crossing edges leave or enter it), and neither is saved. Left as
 * they come from the model, a reopened group had no size, so the client drew
 * it at a default 200 by 80 with its members outside it, and every boundary
 * port sat in the group's corner, pulling the edges there.
 *
 * Both are recovered from what was saved:
 *
 * - a group is sized around its members, plus the padding and header the
 *   layout gives it, innermost group first so a nested group counts at its
 *   own size, and wide enough to reach where a saved route left it by a port
 *   on its right (the layout keeps a layer free between the members and those
 *   ports);
 * - a boundary port goes on its side of the frame (left for edges coming in,
 *   right for edges going out), at the height where its saved route crossed
 *   the frame: the start of the piece inside for a port edges enter by, the
 *   end of it for a port they leave by. Without a saved route it goes level
 *   with the port of the member it leads to, and under a port already there.
 * - a pin of an open node's frame no edge ends on has no route to say where
 *   it was: the layout never places it, the frame does (`placeUnwiredPins`),
 *   here as after a layout, in the room it keeps under its members.
 *
 * Routes are absolute, as every route in a layout file is; the snap that then
 * re-attaches each route to its ports (`applyPersistedEdgeRoutes`) finds the
 * ports where the routes expect them.
 */
import { GEdge, GModelElement, GModelIndex, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import { blockOfEdge, isSourceBlock, stacksItsParts, staysInFrame, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes, verticalPortSide } from '@dialogram/shared';
import { frameRoomOf } from '../model/group-edges';
import { buildEdgeSignatureCounts, edgeRouteKeyFor, edgesWhollyAt, normalizePersistedRouteToFullPolyline, routeInsideFrames } from '../routing/persisted-edge-routes';
import { isMovableNode, nodeLayoutKeyOf } from './layout-snapshot';

type Point = { x: number; y: number };
type Size = { width: number; height: number };

/** Where an element is drawn, from the root's corner: its own position and every parent's. What a layout file saves. */
export function absolutePosition(element: GModelElement | undefined): Point {
    let x = 0;
    let y = 0;
    let current: any = element;
    while (current) {
        if (current.position) {
            x += current.position.x ?? 0;
            y += current.position.y ?? 0;
        }
        current = current.parent;
    }
    return { x, y };
}

function sizeOf(element: GModelElement): Size | undefined {
    const size = (element as any).size as Size | undefined;
    return size && size.width > 0 && size.height > 0 ? size : undefined;
}

function isGroup(element: GModelElement): element is GNode {
    return element instanceof GNode && element.type === WorkflowDiagramTypes.NODE_GROUP;
}

/** Every group under `element`, innermost first. */
export function groupsInnermostFirst(element: GModelElement, out: GNode[] = []): GNode[] {
    for (const child of (element as any).children ?? []) {
        groupsInnermostFirst(child, out);
    }
    if (isGroup(element)) {
        out.push(element);
    }
    return out;
}

/** The padding inside a group, round its members: a list's is its own, closer, as its layout has it. */
export function groupPadding(group: GModelElement): number {
    return (group as any).args?.[WorkflowDiagramMetadata.GROUP_LIST] === true
        ? WorkflowDiagramConstants.LIST_FRAME_PADDING_PX
        : WorkflowDiagramConstants.GROUP_PADDING_PX;
}

/** Whether a port is a pin of an open node's frame no edge ends on, which the frame places. */
export function isUnwiredPin(element: unknown): boolean {
    return (element as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.FRAME_PIN_UNWIRED] === true;
}

/**
 * Put the pins of an open node's frame no edge ends on where the frame keeps
 * room for them: under its members, one under another on their side, the
 * last a padding above the frame's bottom. From the frame's size alone, so
 * they are in the same place after a layout and in a saved layout opened
 * again.
 */
export function placeUnwiredPins(group: GModelElement): void {
    const size = sizeOf(group);
    if (!size) {
        return;
    }
    const pad = groupPadding(group);
    const pitch = WorkflowDiagramConstants.FRAME_PIN_PITCH_PX;
    const portSize = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
    for (const east of [false, true]) {
        const pins = ((group.children ?? []) as GModelElement[]).filter(child => isUnwiredPin(child)
            && ((child as any).args?.[WorkflowDiagramMetadata.PORT_SIDE] === 'EAST') === east);
        pins.forEach((pin, k) => {
            const box = sizeOf(pin) ?? { width: portSize, height: portSize };
            // Its name is above its line: the line is at the foot of its row.
            const centre = size.height - pad - (pins.length - 1 - k) * pitch - box.height / 2 - 1;
            (pin as any).position = { x: east ? size.width - box.width / 2 : -box.width / 2, y: centre - box.height / 2 };
            (pin as any).size = box;
        });
    }
}

/**
 * The size a group takes around its members: their extent, the padding below
 * them, and on the right the same inset they have on the left. A list's
 * padding is its own, closer, as its layout has it. An open node's frame
 * keeps its room besides (`FRAME_ROOM`): on the right what its own pins'
 * names take, under its members its pins no edge ends on, and never less
 * than its title. Nor is a group with a title of its producer's, or a note,
 * narrower than those.
 */
export function groupSizeAroundMembers(group: GNode): Size {
    const header: number = WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX;
    const pad = groupPadding(group);
    const room = frameRoomOf(group);
    let left = Number.POSITIVE_INFINITY;
    let right = 0;
    let bottom: number = header;
    for (const child of group.children) {
        if (child instanceof GPort || child instanceof GEdge || !(child instanceof GNode)) {
            continue;
        }
        const size = sizeOf(child);
        if (!size) {
            continue;
        }
        left = Math.min(left, child.position?.x ?? 0);
        right = Math.max(right, (child.position?.x ?? 0) + size.width);
        bottom = Math.max(bottom, (child.position?.y ?? 0) + size.height);
    }
    // The layout insets the members from the left by the padding, and further
    // when edges enter on that side; the right inset mirrors it.
    // (A part's left line is its column's, which says nothing of its right.)
    const mirrored = Number.isFinite(left) && !isPart(group) ? Math.max(pad, left) : pad;
    // (Nor does a block's whose first member went, by an edit: what is left
    // may stand far from the left line, and has on the right the room the
    // edges out of the block take, whatever went before it.)
    const goesOut = group.children.some(child => child instanceof GPort && child.args?.[WorkflowDiagramMetadata.PORT_SIDE] === 'EAST');
    const inset = !isSourceBlock(group) || isPart(group) ? mirrored : goesOut ? 2 * pad : Math.min(mirrored, 2 * pad);
    // Its own pins' names on the right take what they take, not what those on the left do.
    const onRight = room.left > 0 || room.right > 0 ? pad + room.right : inset;
    return {
        width: Math.max(right + onRight, 2 * pad, WorkflowDiagramConstants.GROUP_MIN_WIDTH_PX, room.width),
        height: Math.max(bottom + pad, header + 2 * pad, WorkflowDiagramConstants.GROUP_MIN_HEIGHT_PX) + room.bottom
    };
}

/** The members of `group` where it is a block of its producer's source (`GROUP_BLOCK`) that holds other groups and nothing else: its parts. */
function partsOf(group: GModelElement | undefined): GNode[] {
    if (!group || !isSourceBlock(group)) {
        return [];
    }
    const members = group.children.filter((child): child is GNode => child instanceof GNode);
    return members.length > 1 && members.every(isGroup) ? members : [];
}

function isPart(group: GNode): boolean {
    return partsOf((group as any).parent).includes(group);
}

/**
 * Give the parts of a block that stand one under another (the branches of a
 * choice) one left line and one width, from the furthest left to the furthest
 * right of them: the layout makes each as wide as what it holds, and starts it
 * where the edges into it leave it room, a few pixels off the next one. What a
 * part holds stays where it is, and its ports go with its border. Parts side
 * by side, and the members of any other group, are left as they are. Returns
 * the ports that moved.
 */
function alignPartsOf(block: GNode): GPort[] {
    const parts = partsOf(block).map(part => ({ part, size: sizeOf(part), x: part.position?.x ?? 0, y: part.position?.y ?? 0 }))
        .sort((a, b) => a.y - b.y);
    const left = Math.min(...parts.map(({ x }) => x));
    const right = Math.max(...parts.map(({ x, size }) => x + (size?.width ?? 0)));
    const stacked = parts.length > 1 && parts.every(({ size, y }, k) => size && (k === 0 || y >= parts[k - 1].y + parts[k - 1].size!.height))
        && Math.max(...parts.map(({ x }) => x)) < Math.min(...parts.map(({ x, size }) => x + size!.width));
    const moved: GPort[] = [];
    for (const { part, size, x, y } of stacked ? parts : []) {
        const width = right - left;
        if (x === left && size!.width === width) {
            continue;
        }
        part.position = { x: left, y };
        part.size = { width, height: size!.height };
        for (const child of part.children as any[]) {
            if (!child.position || child instanceof GEdge) {
                continue;
            }
            const side = child instanceof GPort ? (child as any).args?.[WorkflowDiagramMetadata.PORT_SIDE] : undefined;
            const shift = side === 'WEST' ? 0 : side === 'EAST' ? width - size!.width : x - left;
            child.position = { x: child.position.x + shift, y: child.position.y };
            if (child instanceof GPort) {
                moved.push(child);
            }
        }
    }
    return moved;
}

/**
 * Keep the parts of a group that stacks them (`stacksItsParts`) one under
 * another, in the order its producer gave: a part that lies over the one
 * before it, or all but touches it, goes down to leave the room the layout
 * leaves (`GROUP_PARTS_GAP_PX`), and so do those after it. A part grows round
 * what it holds, and the next one stood where it was. The routes inside a part
 * go with it (`carry`). Returns the parts that moved.
 */
export function lowerPartsOf(group: GNode, carry: CarryRoutes): GNode[] {
    if (!stacksItsParts(group)) {
        return [];
    }
    const gap = WorkflowDiagramConstants.GROUP_PARTS_GAP_PX;
    const lowered: GNode[] = [];
    let foot = Number.NEGATIVE_INFINITY;
    for (const part of group.children) {
        const size = part instanceof GNode ? sizeOf(part) : undefined;
        // (One the source has just gained has no place yet: it is given one under the others.)
        if (!(part instanceof GNode) || !size || !part.position) {
            continue;
        }
        const { x, y } = part.position;
        if (y < foot + gap / 2) {
            const by = Math.ceil(foot + gap - y);
            part.position = { x, y: y + by };
            carry(idsIn(part), { x: 0, y: by });
            lowered.push(part);
        }
        foot = part.position.y + size.height;
    }
    return lowered;
}

/**
 * A place (absolute) for a group its producer is about to make in `frame`, whose
 * turn among the parts is not known yet: at the first part, where the parts are
 * kept one under another, since it then goes down under the ones it comes after
 * (`lowerPartsOf`) and those after it no further than it needs; under all the
 * frame holds otherwise. (A pixel lower than that part: a layout with two
 * groups at one place is not used.)
 */
export function placeForPart(frame: GModelElement): Point {
    const first = stacksItsParts(frame) ? frame.children.find(isGroup) : undefined;
    if (first) {
        const { x, y } = absolutePosition(first);
        return { x, y: y + 1 };
    }
    const { x, y } = absolutePosition(frame);
    const pad = groupPadding(frame);
    return { x: x + pad, y: y + (sizeOf(frame)?.height ?? WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + pad) };
}

export function idsIn(element: GModelElement, ids = new Set<string>()): Set<string> {
    ids.add(element.id);
    element.children?.forEach(child => idsIn(child, ids));
    return ids;
}

function edgesIn(element: GModelElement, edges: GEdge[] = []): GEdge[] {
    if (element instanceof GEdge) {
        edges.push(element);
    }
    element.children?.forEach(child => edgesIn(child, edges));
    return edges;
}

/** Take the routes of the edges with both ends `inside` along `by`. */
type CarryRoutes = (inside: ReadonlySet<string>, by: Point) => void;

/** The routes of `root` drawn now, and those of `routes` (absolute, by their keys in a layout file) where given, as what {@link CarryRoutes} takes along. */
export function routesCarrier(root: GModelElement, routes?: Map<string, Point[]>): CarryRoutes {
    const edges = edgesIn(root);
    const keyOf = routes && routeKeys(root, routes);
    const along = (route: readonly Point[], by: Point): Point[] => route.map(({ x, y }) => ({ x: x + by.x, y: y + by.y }));
    return (inside, by) => {
        for (const edge of edges) {
            if (!inside.has(edge.sourceId) || !inside.has(edge.targetId)) {
                continue;
            }
            if (edge.routingPoints) {
                edge.routingPoints = along(edge.routingPoints, by);
            }
            const route = keyOf && routes!.get(keyOf(edge));
            if (route) {
                routes!.set(keyOf!(edge), along(route, by));
            }
        }
    };
}

/** A route is kept under its edge's ends where the edge names them (a wire on a frame's pin does), else under its id. */
function routeKeys(root: GModelElement, routes: ReadonlyMap<string, Point[]>): (edge: GEdge) => string {
    const signatures = buildEdgeSignatureCounts(root as GModelRoot);
    return edge => {
        const key = edgeRouteKeyFor(edge.args as Record<string, unknown> | undefined, signatures);
        return key !== undefined && routes.get(key) ? key : edge.id;
    };
}

/** `routes` without those of the edges at something that has no place yet: saved of what was there under its name before, they say nothing of where it goes. */
export function routesOfPlaced(root: GModelElement, routes: Map<string, Point[]>): Map<string, Point[]> {
    const fresh = new Set<string>();
    const visit = (element: GModelElement): void => {
        if (isMovableNode(element) && nodeLayoutKeyOf(element) !== undefined && !(element as GNode).position) {
            idsIn(element, fresh);
        }
        element.children?.forEach(visit);
    };
    visit(root);
    const of = new Map(routes);
    if (fresh.size > 0) {
        const keyOf = routeKeys(root, routes);
        edgesWhollyAt(edgesIn(root), fresh).forEach(edge => of.delete(keyOf(edge)));
    }
    return of;
}

/** The edges that go in or out of one of `parts`: the ones to route again when those moved. */
export function edgesAcross(root: GModelElement, parts: readonly GModelElement[]): GEdge[] {
    const insides = parts.map(part => idsIn(part));
    return insides.length === 0 ? [] : edgesIn(root).filter(edge => insides.some(inside => inside.has(edge.sourceId) !== inside.has(edge.targetId)));
}

/**
 * {@link lowerPartsOf} for every group of `root`, each grown to hold its parts
 * and the groups round it with it: after a part grew. Returns the parts that
 * moved, and adds the groups that grew to `grown`.
 */
export function lowerParts(root: GModelElement, grown: GNode[] = []): GNode[] {
    const carry = routesCarrier(root);
    return groupsInnermostFirst(root).flatMap(group => {
        const lowered = lowerPartsOf(group, carry);
        lowered.slice(-1).forEach(last => grown.push(...growGroupsToFit(last)));
        return lowered;
    });
}

/** What a frame leaves between its border and a route beside or under its members. */
const ROUTE_MARGIN_PX = 4;

/**
 * The edges of `root` that run in a block of the source and are drawn out of
 * it, or over its title: routed before a frame held its edges, or for a frame
 * that has another size now.
 */
export function edgesOutOfTheirBlock(root: GModelRoot): GEdge[] {
    const index = new GModelIndex();
    index.indexRoot(root);
    return index.getAllByClass(GEdge).filter(edge => {
        const block = edge.routingPoints?.length ? blockOfEdge(index.find(edge.sourceId), index.find(edge.targetId)) : undefined;
        const size = block && sizeOf(block);
        return size !== undefined && !staysInFrame(edge.routingPoints!, { ...absolutePosition(block), ...size });
    });
}

/** Put the ends of the routes drawn now back on the ports that moved. */
function followPorts(root: GModelRoot, moved: readonly GPort[]): void {
    if (moved.length === 0) {
        return;
    }
    const ids = new Set(moved.map(port => port.id));
    const index = new GModelIndex();
    index.indexRoot(root);
    for (const edge of index.getAllByClass(GEdge)) {
        if ((ids.has(edge.sourceId) || ids.has(edge.targetId)) && (edge.routingPoints?.length ?? 0) > 1) {
            edge.routingPoints = routeInsideFrames(index, edge, normalizePersistedRouteToFullPolyline(index, edge, edge.routingPoints));
        }
    }
}

/** {@link alignPartsOf} for every block of `root`, its routes following: after a layout, and after frames grew. */
export function alignParts(root: GModelRoot): void {
    followPorts(root, groupsInnermostFirst(root).flatMap(alignPartsOf));
}

const portsOf = (parts: readonly GNode[]): GPort[] => parts.flatMap(part => part.children.filter((child): child is GPort => child instanceof GPort));

/** The right edge of the furthest member of `group`, from its corner. */
function membersRight(group: GNode): number {
    let right = 0;
    for (const child of group.children) {
        const size = child instanceof GNode ? sizeOf(child) : undefined;
        if (size) {
            right = Math.max(right, ((child as GNode).position?.x ?? 0) + size.width);
        }
    }
    return right;
}

/**
 * Size every group around its members and put each boundary port back on its
 * frame, from the saved routes (absolute, under the key a layout file keeps
 * an edge's route by) where there are any; `only` those groups, when given.
 * A part that the one above it would lie over goes down, `routes` and the
 * routes drawn now with it, and is added to `lowered` (`lowerPartsOf`).
 */
export function restoreGroupGeometry(root: GModelRoot, routes?: Map<string, Point[]>, only?: ReadonlySet<GModelElement>, lowered: GNode[] = []): void {
    const groups = groupsInnermostFirst(root).filter(group => !only || only.has(group));
    if (groups.length === 0) {
        return;
    }
    const edges = edgesIn(root);
    const byId = new Map<string, GModelElement>();
    const index = (element: GModelElement): void => {
        byId.set(element.id, element);
        for (const child of (element as any).children ?? []) {
            index(child);
        }
    };
    index(root);

    const keyOf = routes && routeKeys(root, routes);
    const routeOf = (edge: GEdge): Point[] | undefined => keyOf && routes!.get(keyOf(edge));
    const carry = routesCarrier(root, routes);
    const portSize = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
    const header = WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX;
    const aligned: GPort[] = [];
    for (const group of groups) {
        // Its parts first, which have their sizes by now.
        const down = lowerPartsOf(group, carry);
        lowered.push(...down);
        aligned.push(...portsOf(down), ...alignPartsOf(group));
        const pad = groupPadding(group);
        const room = frameRoomOf(group);
        // Under a port that is the lowest thing on the frame: the padding a
        // member has under it. An open node's frame that keeps room lays out
        // with what `settleFrames` gives it, and the layout then leaves under
        // such a port the clearance its ports keep from the bottom
        // (`portsSurrounding`) and the padding, each with the room for the
        // pins no edge ends on.
        const args = group.args as Record<string, unknown> | undefined;
        const framed = args?.[WorkflowDiagramMetadata.FRAME_ROOM] !== undefined && args[WorkflowDiagramMetadata.OPEN_NODE_KEY] !== undefined;
        const below = framed ? pad / 2 + room.bottom + pad + room.bottom : pad;
        const origin = absolutePosition(group);
        const crossings: Array<{ port: GPort; size: Size; entering: boolean; at?: Point; inner?: GModelElement }> = [];
        // A pin on the top or the bottom of a frame whose flow runs down: on
        // its line, where its route crossed it.
        const verticals: Array<{ port: GPort; size: Size; north: boolean; at?: Point }> = [];
        for (const port of group.children) {
            if (!(port instanceof GPort) || port.type !== WorkflowDiagramTypes.PORT_GROUP_BOUNDARY || isUnwiredPin(port)) {
                continue;
            }
            const size = sizeOf(port) ?? { width: portSize, height: portSize };
            const vertical = verticalPortSide((port as any).args?.[WorkflowDiagramMetadata.PORT_SIDE]);
            const entering = vertical ? vertical === 'NORTH' : (port as any).args?.[WorkflowDiagramMetadata.PORT_SIDE] !== 'EAST';
            // The piece inside the group: from this port (edges enter by it)
            // or to it (edges leave by it). Its saved route touches the port
            // at the port's anchor: the left edge of the port box on the left
            // side, the right edge on the right.
            const inside = edges.find(edge => (entering ? edge.sourceId : edge.targetId) === port.id);
            const route = inside ? routeOf(inside) : undefined;
            let at = route && route.length > 0 ? (entering ? route[0] : route[route.length - 1]) : undefined;
            if (!at) {
                // Where edges end at the group itself there is no piece inside,
                // and a piece inside may have no saved route (a connection an
                // edit added): the port is where an edge outside the group
                // reaches it.
                for (const edge of edges) {
                    const outside = (entering ? edge.targetId : edge.sourceId) === port.id ? routeOf(edge) : undefined;
                    if (outside && outside.length > 0) {
                        at = entering ? outside[outside.length - 1] : outside[0];
                        break;
                    }
                }
            }
            if (vertical) {
                verticals.push({ port, size, north: entering, at });
                continue;
            }
            const inner = inside ? byId.get(entering ? inside.targetId : inside.sourceId) : undefined;
            crossings.push({ port, size, entering, at, inner });
        }

        // The members set the size, except that the layout leaves room between
        // them and the ports on the right (a layer of its own), which a route
        // leaving by one of those ports records exactly.
        // That route says the width the layout gave, narrower too than the
        // inset on the left mirrored (edges entering on the left widen it,
        // not the right): the ports on the right stay where the routes the
        // record holds end, as long as the members fit inside, and, in a block
        // of the source, the title and the note, which an edit may have changed.
        const size = groupSizeAroundMembers(group);
        const leaving = crossings.filter(crossing => !crossing.entering && crossing.at)
            .map(crossing => crossing.at!.x - origin.x - crossing.size.width / 2);
        if (leaving.length > 0) {
            size.width = Math.max(...leaving, membersRight(group) + groupPadding(group), isSourceBlock(group) ? room.width : 0);
        }
        for (const crossing of crossings) {
            // A port the layout put below the members (one where edges end at
            // the group has no member to be level with) is part of the frame:
            // the frame reaches down past it, with the padding it has below a
            // member, so the port stays where its route meets it.
            if (crossing.at) {
                size.height = Math.max(size.height, crossing.at.y - origin.y + crossing.size.height / 2 + below);
            }
        }
        // A block of the source holds the edges between its members too: a
        // route past them on the right or under them (an edge that goes back)
        // has the frame round it. One that leaves the frame on another side
        // is not followed: it is routed again (`edgesOutOfTheirBlock`).
        for (const edge of routes && isSourceBlock(group) ? edges : []) {
            const ends = [byId.get(edge.sourceId), byId.get(edge.targetId)];
            const route = ends.some(end => (end as any)?.parent === group) || blockOfEdge(ends[0], ends[1]) !== group ? undefined : routeOf(edge);
            if (route && staysInFrame(route, { ...origin, width: Infinity, height: Infinity })) {
                size.width = Math.max(size.width, ...route.map(({ x }) => x - origin.x + ROUTE_MARGIN_PX));
                size.height = Math.max(size.height, ...route.map(({ y }) => y - origin.y + ROUTE_MARGIN_PX));
            }
        }
        group.size = size;

        // Each port's height on its side: where its route crossed the frame,
        // else level with what it leads to inside.
        const placed: Array<{ port: GPort; box: Size; entering: boolean; centre: number; exact: boolean }> = [];
        for (const { port, size: box, entering, at, inner } of crossings) {
            let centreY: number | undefined = at ? at.y - origin.y : undefined;
            if (centreY === undefined && inner) {
                const innerSize = sizeOf(inner) ?? { width: 0, height: 0 };
                centreY = absolutePosition(inner).y + innerSize.height / 2 - origin.y;
            }
            placed.push({ port, box, entering, centre: centreY ?? header + box.height / 2, exact: at !== undefined });
        }
        // Two ports with no route to say where they were may lead to one
        // place: the second goes under the first, not on it.
        const gap = 2 * portSize;
        for (const entering of [true, false]) {
            const side = placed.filter(p => p.entering === entering).sort((a, b) => a.centre - b.centre);
            for (let k = 1; k < side.length; k++) {
                if (!side[k].exact && side[k].centre < side[k - 1].centre + gap) {
                    side[k].centre = side[k - 1].centre + gap;
                }
            }
        }
        const reach = Math.max(group.size.height, ...placed.map(({ box, centre }) => centre + box.height / 2 + below));
        if (reach > group.size.height) {
            group.size = { width: group.size.width, height: reach };
        }
        for (const { port, box, entering, centre } of placed) {
            const minY = header + box.height / 2;
            const maxY = group.size.height - box.height / 2;
            const y = Math.min(Math.max(centre, minY), Math.max(minY, maxY)) - box.height / 2;
            const x = entering ? -box.width / 2 : group.size.width - box.width / 2;
            port.position = { x, y };
            port.size = box;
        }
        for (const { port, size: box, north, at } of verticals) {
            const centre = at ? at.x - origin.x : (port.position?.x ?? 0) + box.width / 2;
            const x = Math.min(Math.max(centre, 0), group.size.width) - box.width / 2;
            port.position = { x, y: north ? -box.height / 2 : group.size.height - box.height / 2 };
            port.size = box;
        }
        placeUnwiredPins(group);
    }
    followPorts(root, aligned);
}

/**
 * Put the members of a container that have no place yet under the ones that
 * have, in rows, and let the frames around them grow to hold them
 * (`growGroupsToFit`). A member's position is its own, from the container's
 * corner, as every model position is: a member given the root's coordinates
 * is drawn outside its frame by the frame's own offset. In a group the first
 * row starts below the header, inside the padding. In a block of the source
 * one goes beside the member it is wired to, where there is room, and the rest
 * close under the others, as the block's layout has them, so that one put back
 * needs no more room than it had; the parts of a block that stacks them go one
 * under another. Returns the groups that grew, whose edges need routing again.
 */
export function placeMembersUnder(
    container: GModelElement,
    fresh: readonly GModelElement[],
    options: { gapX?: number; gapY?: number; perRow?: number } = {}
): GNode[] {
    const stacked = stacksItsParts(container);
    const gapX = options.gapX ?? 70;
    const gapY = options.gapY ?? (stacked ? WorkflowDiagramConstants.GROUP_PARTS_GAP_PX : 18);
    const under = isSourceBlock(container) ? WorkflowDiagramConstants.GROUP_PARTS_GAP_PX : 3 * gapY;
    const perRow = options.perRow ?? (stacked ? 1 : 6);
    const pad = groupPadding(container);
    const top = (isGroup(container) ? WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX : 0) + pad;
    const beside = isSourceBlock(container) && !stacked ? placeBesideMembers(container, fresh, { x: pad, y: top }) : new Set<GModelElement>();
    const unplaced = new Set<GModelElement>(fresh.filter(member => !beside.has(member)));
    let left = Number.POSITIVE_INFINITY;
    let foot = Number.NEGATIVE_INFINITY;
    for (const child of ((container as any).children ?? []) as GModelElement[]) {
        if (unplaced.has(child) || child instanceof GPort || child instanceof GEdge || !(child instanceof GNode)) {
            continue;
        }
        const size = sizeOf(child) ?? { width: 0, height: 0 };
        left = Math.min(left, child.position?.x ?? 0);
        foot = Math.max(foot, (child.position?.y ?? 0) + size.height);
    }
    const startX = Number.isFinite(left) ? Math.max(left, 0) : pad;
    let x = startX;
    let y = Number.isFinite(foot) ? foot + under : top;
    let rowHeight = 0;
    let inRow = 0;
    const grown: GNode[] = [];
    for (const member of fresh) {
        const size = sizeOf(member) ?? { width: 0, height: 0 };
        if (unplaced.has(member)) {
            (member as any).position = { x, y };
            rowHeight = Math.max(rowHeight, size.height);
            x += size.width + gapX;
            if (++inRow >= perRow) {
                x = startX;
                y += rowHeight + gapY;
                rowHeight = 0;
                inRow = 0;
            }
        }
        if (member instanceof GNode) {
            for (const group of growGroupsToFit(member)) {
                if (!grown.includes(group)) {
                    grown.push(group);
                }
            }
        }
    }
    return grown;
}

/** Between two nodes of a group that are wired to each other, as its layout leaves it. */
const BESIDE_PX = 58;

/**
 * Put each of `fresh` that is wired to a member of `container` with a place
 * beside it, at the height that makes the edge straight: right of the one that
 * feeds it, left of the one it feeds, where nothing else is, not past `least`,
 * the first place in the frame. Answers those put.
 */
function placeBesideMembers(container: GModelElement, fresh: readonly GModelElement[], least: Point): Set<GModelElement> {
    const members = (container.children ?? []).filter((child): child is GNode => child instanceof GNode);
    const put = new Set<GModelElement>();
    const ends = new Map<string, { member: GNode; y: number }>();
    const visit = (element: GModelElement, member: GNode, y: number): void => (element.children ?? []).forEach(child => {
        const at = y + ((child as GNode).position?.y ?? 0);
        if (child instanceof GPort) {
            ends.set(child.id, { member, y: at + (sizeOf(child)?.height ?? 0) / 2 });
        }
        visit(child, member, at);
    });
    members.forEach(member => visit(member, member, 0));
    const wires = edgesIn(container.root).flatMap(({ sourceId, targetId }) => {
        const [from, to] = [ends.get(sourceId), ends.get(targetId)];
        return from && to && from.member !== to.member ? [{ from, to }] : [];
    });
    const waits = (member: GNode): boolean => fresh.includes(member) && !put.has(member);
    const free = (member: GNode, { x, y }: Point): boolean => {
        const [size, gap] = [sizeOf(member)!, WorkflowDiagramConstants.GROUP_PARTS_GAP_PX];
        return x >= least.x && y >= least.y && members.every(other => {
            const [at, { width, height }] = [other.position, sizeOf(other) ?? { width: 0, height: 0 }];
            return other === member || waits(other) || x >= at.x + width + gap || at.x >= x + size.width + gap || y >= at.y + height + gap || at.y >= y + size.height + gap;
        });
    };
    for (let k = 0; k < wires.length; k++) {
        const { from, to } = wires[k];
        const [one, other] = waits(to.member) ? [to, from] : [from, to];
        if (!waits(one.member) || waits(other.member) || !sizeOf(one.member)) {
            continue;
        }
        const at = other.member.position;
        const place = {
            x: one === to ? at.x + (sizeOf(other.member)?.width ?? 0) + BESIDE_PX : at.x - BESIDE_PX - sizeOf(one.member)!.width,
            y: at.y + other.y - one.y
        };
        if (free(one.member, place)) {
            one.member.position = place;
            put.add(one.member);
            // (Those wired to it may go beside it now.)
            k = -1;
        }
    }
    return put;
}

/**
 * Saved positions are absolute; a model position is relative to its parent.
 * The position to give an element saved at `saved` whose parent sits at the
 * absolute `parentOrigin`.
 */
export function relativeToParent(saved: Point, parentOrigin: Point): Point {
    return { x: saved.x - parentOrigin.x, y: saved.y - parentOrigin.y };
}

/**
 * Grow the groups around `node` so it fits inside them, after it moved: each
 * group, innermost first, becomes wide and tall enough for its child plus the
 * padding, and the ports on its right-hand side follow its right edge. A group
 * never shrinks here, and never grows to the left or upwards: a member cannot
 * be dragged past a group's left edge or under its header. Returns the groups
 * that grew, whose edges need routing again.
 */
export function growGroupsToFit(node: GNode): GNode[] {
    const grown: GNode[] = [];
    let child: GNode = node;
    let parent: GModelElement | undefined = (child as any).parent;
    while (parent && isGroup(parent)) {
        const pad = groupPadding(parent);
        const size = sizeOf(child) ?? { width: 0, height: 0 };
        const neededWidth = (child.position?.x ?? 0) + size.width + pad;
        const neededHeight = (child.position?.y ?? 0) + size.height + pad;
        const current = sizeOf(parent) ?? { width: 0, height: 0 };
        if (neededWidth <= current.width && neededHeight <= current.height) {
            break;
        }
        parent.size = { width: Math.max(current.width, neededWidth), height: Math.max(current.height, neededHeight) };
        for (const port of parent.children) {
            if (!(port instanceof GPort) || port.type !== WorkflowDiagramTypes.PORT_GROUP_BOUNDARY) {
                continue;
            }
            const side = (port as any).args?.[WorkflowDiagramMetadata.PORT_SIDE];
            if (side === 'EAST') {
                const portWidth = sizeOf(port)?.width ?? WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
                port.position = { x: parent.size.width - portWidth / 2, y: port.position?.y ?? 0 };
            } else if (verticalPortSide(side) === 'SOUTH') {
                // On the bottom of a frame whose flow runs down: on its new bottom line.
                const portHeight = sizeOf(port)?.height ?? WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
                port.position = { x: port.position?.x ?? 0, y: parent.size.height - portHeight / 2 };
            }
        }
        grown.push(parent);
        child = parent;
        parent = (child as any).parent;
    }
    return grown;
}
