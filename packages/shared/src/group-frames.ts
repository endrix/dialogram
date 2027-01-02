/**
 * The groups that take nodes (`GROUP_ACCEPTS`): which one is at a place of the
 * diagram, and which nodes go between them.
 *
 * Asked by the client, for a node dragged over them, and by the server, for a
 * node made or dropped at a place, of the same drawing: one reading, so that
 * a node goes where the drag showed it would. An element is read by its shape
 * alone, the client's and the server's being two classes.
 */
import { WorkflowDiagramConstants } from './diagram-constants';
import { groupEditsOf } from './group-edits';
import { isBoundaryNodeType, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypeGuards, WorkflowDiagramTypes } from './diagram-types';

type Point = { x: number; y: number };
type Size = { width: number; height: number };

/** An element of a drawing, as far as this reads one. */
export interface FrameElement {
    id?: unknown;
    type?: unknown;
    args?: unknown;
    position?: unknown;
    size?: unknown;
    parent?: unknown;
    children?: unknown;
    cssClasses?: unknown;
}

const argsOf = (element: FrameElement | undefined): Record<string, unknown> => (element?.args ?? {}) as Record<string, unknown>;
const childrenOf = (element: FrameElement): readonly FrameElement[] => (Array.isArray(element.children) ? element.children : []);
const parentOf = (element: FrameElement): FrameElement | undefined => element.parent as FrameElement | undefined;
const placeOf = (element: FrameElement): Point => {
    const at = element.position as Partial<Point> | undefined;
    return { x: at?.x ?? 0, y: at?.y ?? 0 };
};

/** Whether `element` is a group that takes nodes. */
export function takesNodes(element: FrameElement | undefined): boolean {
    return element?.type === WorkflowDiagramTypes.NODE_GROUP && argsOf(element)[WorkflowDiagramMetadata.GROUP_ACCEPTS] === true;
}

/** Whether `element` is a group drawn as a block of its producer's source (`GROUP_BLOCK`). */
export function isSourceBlock(element: FrameElement | undefined): boolean {
    return element?.type === WorkflowDiagramTypes.NODE_GROUP && Array.isArray(element.cssClasses)
        && element.cssClasses.includes(WorkflowDiagramCss.GROUP_BLOCK);
}

/**
 * Whether `element` keeps what it holds one under another, in the order its
 * producer gave, as it grows and as a node in it is dragged: a block of its
 * producer's source that is a column (`GROUP_COLUMN`). Any other column is
 * laid out as one and no more: its members may stand side by side, as where
 * one feeds the next, and a person may have put them so.
 */
export function stacksItsParts(element: FrameElement | undefined): boolean {
    return isSourceBlock(element) && argsOf(element)[WorkflowDiagramMetadata.GROUP_COLUMN] === true;
}

/**
 * The block of the producer's source an edge between `source` and `target`
 * (its ports) runs in: the innermost group both are in, a port on a group's
 * own border being in that group. Nothing where that is another group, or the
 * diagram.
 */
export function blockOfEdge<T extends FrameElement>(source: T | undefined, target: T | undefined): T | undefined {
    const groupsOver = (element: FrameElement | undefined): FrameElement[] => {
        const groups: FrameElement[] = [];
        for (let at = element; at; at = parentOf(at)) {
            if (at.type === WorkflowDiagramTypes.NODE_GROUP) {
                groups.push(at);
            }
        }
        return groups;
    };
    const over = groupsOver(target);
    const group = groupsOver(source).find(each => over.includes(each));
    return isSourceBlock(group) ? group as T : undefined;
}

/** Whether `route` stays in the group drawn at `frame` (absolute), off its border and under its title, between its two ends. */
export function staysInFrame(route: readonly Point[], frame: Point & Size): boolean {
    return route.slice(1, -1).every(({ x, y }) => x > frame.x && x < frame.x + frame.width
        && y > frame.y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX && y < frame.y + frame.height);
}

/** A group that takes nodes, and where its frame is drawn (absolute). */
export interface GroupFrame<T extends FrameElement> extends Point, Size {
    group: T;
}

/** Every group of the drawing `root` that takes nodes, or that is as `wanted`, each after the one it is in and after those drawn before it. */
export function groupsTakingNodes<T extends FrameElement>(root: T | undefined, wanted: (element: FrameElement) => boolean = takesNodes): Array<GroupFrame<T>> {
    const found: Array<GroupFrame<T>> = [];
    const visit = (element: FrameElement, origin: Point): void => {
        for (const child of childrenOf(element)) {
            if (typeof child.type !== 'string' || !child.type.startsWith('node:')) {
                continue;
            }
            const place = placeOf(child);
            const at = { x: origin.x + place.x, y: origin.y + place.y };
            if (wanted(child)) {
                const size = child.size as Partial<Size> | undefined;
                found.push({ group: child as T, ...at, width: size?.width ?? 0, height: size?.height ?? 0 });
            }
            visit(child, at);
        }
    };
    if (root) {
        visit(root, { x: 0, y: 0 });
    }
    return found;
}

/**
 * The one of `frames` at `point` (absolute): the innermost whose frame holds
 * it, the one drawn last where two that are not one in the other lie over
 * each other; none at a place outside them.
 */
export function groupAt<T extends FrameElement>(frames: ReadonlyArray<GroupFrame<T>>, point: Point): T | undefined {
    return frames.filter(({ x, y, width, height }) =>
        point.x >= x && point.y >= y && point.x <= x + width && point.y <= y + height).pop()?.group;
}

/**
 * Whether `element` may be moved from one group to another, or to or from the
 * diagram outside them: a node its producer can be told of (its name, its id),
 * that stands on the diagram itself or in a group that takes nodes, in a view
 * that is edited. A port of the diagram, a state, a group and a node opened
 * in place stay where they are; so does a node of any other container.
 */
export function goesBetweenGroups(element: FrameElement | undefined): boolean {
    const type = element?.type;
    const args = argsOf(element);
    if (!element || typeof type !== 'string' || !goesInGroups(type) || isBoundaryNodeType(type)
        || WorkflowDiagramTypeGuards.isReadOnlyElement(type, args)
        || typeof args[WorkflowDiagramMetadata.ENTITY_NAME] !== 'string'
        || typeof args[WorkflowDiagramMetadata.GRAPH_NODE_ID] !== 'string') {
        return false;
    }
    const parent = parentOf(element);
    if (!parent || (parentOf(parent) !== undefined && !takesNodes(parent))) {
        return false;
    }
    let root = parent;
    for (let up = parentOf(root); up; up = parentOf(up)) {
        root = up;
    }
    const view = argsOf(root);
    return view[WorkflowDiagramMetadata.READ_ONLY_VIEW] !== true && view[WorkflowDiagramMetadata.STALE_SINCE] === undefined;
}

/**
 * Whether an element of `type` is one a producer makes in a group and moves
 * between groups: a node; not a port of the diagram, a group, the frame of a
 * structure, nor a state.
 */
export function goesInGroups(type: string): boolean {
    return IN_GROUPS.has(type);
}

const IN_GROUPS: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_TASK,
    WorkflowDiagramTypes.NODE_EXTERNAL_TASK,
    WorkflowDiagramTypes.NODE_VIEWER_TASK,
    WorkflowDiagramTypes.NODE_WORKFLOW
]);

/**
 * Whether the producer of the drawing `root` writes of its groups what an edit
 * of them needs (a title to edit, edits of its own, or that they take nodes).
 * Such a producer may draw two nodes of one name, one in each of two groups,
 * and takes what tells them apart with every edit of a node
 * ({@link nodeAddressOf}); one that says nothing of it is sent the name
 * alone, as before.
 */
export function editsGroups(root: FrameElement | undefined): boolean {
    return root !== undefined && childrenOf(root).some(child =>
        child.type === WorkflowDiagramTypes.NODE_GROUP
        && (takesNodes(child) || groupEditsOf(child).length > 0 || typeof argsOf(child)[WorkflowDiagramMetadata.GROUP_EDIT_TITLE] === 'string')
        || editsGroups(child));
}

/** What tells a node from another of its name. */
export interface NodeAddress {
    /** The producer's own id of the node. */
    nodeId?: string;
    /** The id of the group it is in; none beside a `nodeId` says that the node is in no group. (`scope`, in a request, is the group a node is made in or goes to.) */
    nodeScope?: string;
    /** Where it is written, as the producer's document says it. Of that version alone: a request made on a later one leaves it out. */
    nodeSource?: unknown;
}

/**
 * What an edit of `node` says beside its name, in a drawing whose groups are
 * edited; nothing in any other, for a producer that has never heard of it may
 * refuse a request with an argument it does not know.
 */
export function nodeAddressOf(root: FrameElement | undefined, node: FrameElement | undefined): NodeAddress {
    if (!node || isBoundaryNodeType(typeof node.type === 'string' ? node.type : undefined) || !editsGroups(root)) {
        return {};
    }
    const { [WorkflowDiagramMetadata.GRAPH_NODE_ID]: nodeId, [WorkflowDiagramMetadata.GRAPH_NODE_SOURCE]: nodeSource } = argsOf(node);
    let nodeScope: unknown;
    // (The frame of a node opened in place is the platform's, no group of the document.)
    for (let up = parentOf(node); up && nodeScope === undefined && !argsOf(up)[WorkflowDiagramMetadata.OPEN_NODE_KEY]; up = parentOf(up)) {
        nodeScope = argsOf(up)[WorkflowDiagramMetadata.GROUP_SCOPE_ID];
    }
    return {
        ...(typeof nodeId === 'string' ? { nodeId } : {}),
        ...(typeof nodeScope === 'string' ? { nodeScope } : {}),
        ...(nodeSource !== undefined ? { nodeSource } : {})
    };
}

/**
 * `items` in the order their nodes are written in, for an edit that asks for
 * one after the other; what says no line stays where it is.
 *
 * The line of a node goes with the first request on a file alone
 * ({@link NodeAddress}), and the next are found by their names. But a producer
 * may draw a node whose name is given to another further down by a name that
 * is nowhere in the text (`s_1`), which its line alone finds: the upper of the
 * two has to go first.
 */
export function asWritten<T>(items: readonly T[], nodeOf: (item: T) => FrameElement | undefined): T[] {
    const written = items.flatMap((item, at) => {
        const source = argsOf(nodeOf(item))[WorkflowDiagramMetadata.GRAPH_NODE_SOURCE] as { file?: unknown; line?: unknown } | undefined;
        return typeof source?.line === 'number' ? [{ item, at, file: String(source.file ?? ''), line: source.line }] : [];
    });
    const inOrder = [...written].sort((one, other) => one.file === other.file ? one.line - other.line : one.file < other.file ? -1 : 1);
    const so = [...items];
    written.forEach(({ at }, nth) => { so[at] = inOrder[nth].item; });
    return so;
}
