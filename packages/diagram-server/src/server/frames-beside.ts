/**
 * What a block of the source (`GROUP_BLOCK`) is to what stands beside it: a
 * frame that grows makes room for itself, and an edge goes round one it has
 * no end in.
 *
 * A frame grows round what an edit, or a drag, puts in it. The part under it
 * goes down (`lowerPartsOf`); whatever else its parent holds (a port of the
 * diagram, a node, another frame) goes aside as for a node that opens
 * (`clearAround`), and the frames round both grow in turn. What was under or
 * beside the frame and still is clear of it stays.
 */
import { GEdge, GModelIndex, GNode, GPort, type GModelElement, type GModelRoot } from '@eclipse-glsp/server';
import { isSourceBlock, stacksItsParts, verticalPortSide, WorkflowDiagramConstants, WorkflowDiagramMetadata } from '@dialogram/shared';
import { absolutePosition, alignParts, growGroupsToFit, groupsInnermostFirst, idsIn, lowerPartsOf, routesCarrier } from './group-geometry';
import { nodeLayoutKeyOf } from './layout-snapshot';
import { clearAround } from './structure-frame-geometry';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Box = Point & Size;

/** The size of each block of `root` that `is` lets through, by its key in a layout file: what {@link makeRoomForFrames} asks for, taken before one grows. */
export function frameSizes(root: GModelElement, is: (frame: GNode) => boolean = () => true): Map<string, Size> {
    return new Map(groupsInnermostFirst(root).filter(frame => isSourceBlock(frame) && is(frame)).flatMap(frame => {
        const key = nodeLayoutKeyOf(frame);
        return key !== undefined && frame.size ? [[key, { width: frame.size.width, height: frame.size.height }] as const] : [];
    }));
}

/**
 * Make room for each block of `root` that is larger than it was (`before`) and
 * has come over, or all but touches, something its parent holds. A frame
 * takes the routes inside it along, those drawn now and those of `routes`.
 * Returns the nodes and the frames that moved.
 */
export function makeRoomForFrames(root: GModelRoot, before: ReadonlyMap<string, Size>, routes?: Map<string, Point[]>): GNode[] {
    const moved = new Set<GNode>();
    if (before.size === 0) {
        return [];
    }
    const carry = routesCarrier(root, routes);
    for (const frame of groupsInnermostFirst(root)) {
        // Its parts first, one of which may have grown by now.
        const lowered = lowerPartsOf(frame, carry);
        lowered.slice(-1).forEach(growGroupsToFit);
        lowered.forEach(part => moved.add(part));
        const was = before.get(nodeLayoutKeyOf(frame) ?? '');
        const parent = (frame as { parent?: GModelElement }).parent;
        if (!was || !parent || !isSourceBlock(frame) || stacksItsParts(parent) || !reachesMore(frame, was, parent)) {
            continue;
        }
        const places = new Map(parent.children.filter((child): child is GNode => child instanceof GNode).map(child => [child, { x: 0, y: 0, ...child.position }]));
        const aside: GNode[] = [];
        clearAround(frame, was, { moved: aside });
        for (const node of aside) {
            const from = places.get(node)!;
            carry(idsIn(node), { x: node.position.x - from.x, y: node.position.y - from.y });
            growGroupsToFit(node);
            moved.add(node);
        }
    }
    if (moved.size > 0) {
        alignParts(root);
    }
    return [...moved];
}

/** Whether `frame`, `was` in size, now lies over a node of `parent`, or all but touches one, that it was clear of. */
function reachesMore(frame: GNode, was: Size, parent: GModelElement): boolean {
    const margin = WorkflowDiagramConstants.GROUP_PARTS_GAP_PX / 2;
    const reaches = (size: Size, node: GNode): boolean => {
        const [dx, dy] = [(node.position?.x ?? 0) - (frame.position?.x ?? 0), (node.position?.y ?? 0) - (frame.position?.y ?? 0)];
        return dx < size.width + margin && dy < size.height + margin && dx + (node.size?.width ?? 0) > -margin && dy + (node.size?.height ?? 0) > -margin;
    };
    return parent.children.some(node => node instanceof GNode && node !== frame && reaches(frame.size, node) && !reaches(was, node));
}

const boxOf = (node: GNode): Box => ({ ...absolutePosition(node), width: node.size?.width ?? 0, height: node.size?.height ?? 0 });

/** Whether `route` goes through `box`, past its border. */
function goesThrough(route: readonly Point[], box: Box): boolean {
    return route.some((to, k) => {
        const from = route[Math.max(0, k - 1)];
        return Math.min(from.x, to.x) < box.x + box.width - 1 && Math.max(from.x, to.x) > box.x + 1
            && Math.min(from.y, to.y) < box.y + box.height - 1 && Math.max(from.y, to.y) > box.y + 1;
    });
}

/** Whether `route`, of an edge between the ports `source` and `target`, goes through one of `frames` that the edge goes round. */
export function crossesAFrame(route: readonly Point[], source: GModelElement | undefined, target: GModelElement | undefined, frames: readonly GNode[]): boolean {
    return frames.some(frame => goesRound(frame, source, target) && goesThrough(route, boxOf(frame)));
}

/**
 * Whether an edge between the ports `source` and `target` goes round `frame`:
 * it has no end in it. An end on the frame's own border is the edge's way
 * out of it, or in, unless the edge runs inside from there; of one on its top
 * or its bottom the router asks nothing of the frame.
 */
export function goesRound(frame: GNode, source: GModelElement | undefined, target: GModelElement | undefined): boolean {
    return [source, target].every(end => !isIn(end, frame) || ((end as { parent?: unknown }).parent === frame && end instanceof GPort
        && verticalPortSide(end.args?.[WorkflowDiagramMetadata.PORT_SIDE]) === undefined))
        && !(isIn(source, frame) && isIn(target, frame));
}

function isIn(element: GModelElement | undefined, frame: GNode): boolean {
    for (let at = element as { parent?: unknown } | undefined; at; at = at.parent as { parent?: unknown } | undefined) {
        if (at === frame) {
            return true;
        }
    }
    return false;
}

/** The blocks of `root`. */
export function framesOf(root: GModelElement): GNode[] {
    return groupsInnermostFirst(root).filter(isSourceBlock);
}

/** The edges of `root` whose route goes through a frame they go round: one that grew since, or was made on their way. To be routed again. */
export function edgesThroughFrames(root: GModelRoot): GEdge[] {
    const frames = framesOf(root);
    if (frames.length === 0) {
        return [];
    }
    const index = new GModelIndex();
    index.indexRoot(root);
    return index.getAllByClass(GEdge).filter(edge => (edge.routingPoints?.length ?? 0) > 1
        && crossesAFrame(edge.routingPoints, index.find(edge.sourceId), index.find(edge.targetId), frames));
}
