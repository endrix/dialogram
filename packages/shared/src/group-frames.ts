/**
 * The groups that take nodes (`GROUP_ACCEPTS`): which one is at a place of the
 * diagram, and which nodes go between them.
 *
 * Asked by the client, for a node dragged over them, and by the server, for a
 * node made or dropped at a place, of the same drawing: one reading, so that
 * a node goes where the drag showed it would. An element is read by its shape
 * alone, the client's and the server's being two classes.
 */
import { isBoundaryNodeType, WorkflowDiagramMetadata, WorkflowDiagramTypeGuards, WorkflowDiagramTypes } from './diagram-types';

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

/**
 * The group that takes nodes at `point` (absolute) of the drawing `root`: the
 * innermost whose frame holds the point, the one drawn last where two that
 * are not one in the other lie over each other; none at a place outside them.
 */
export function groupTakingNodesAt<T extends FrameElement>(root: T | undefined, point: Point): T | undefined {
    let found: FrameElement | undefined;
    const visit = (element: FrameElement, origin: Point): void => {
        for (const child of childrenOf(element)) {
            if (typeof child.type !== 'string' || !child.type.startsWith('node:')) {
                continue;
            }
            const place = placeOf(child);
            const at = { x: origin.x + place.x, y: origin.y + place.y };
            const size = child.size as Partial<Size> | undefined;
            if (takesNodes(child) && point.x >= at.x && point.y >= at.y
                && point.x <= at.x + (size?.width ?? 0) && point.y <= at.y + (size?.height ?? 0)) {
                found = child;
            }
            visit(child, at);
        }
    };
    if (root) {
        visit(root, { x: 0, y: 0 });
    }
    return found as T | undefined;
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
    if (!element || typeof type !== 'string' || !MOVED_BETWEEN_GROUPS.has(type) || isBoundaryNodeType(type)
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

/** The nodes a producer makes and moves; not the groups, the frames of a structure, nor a state. */
const MOVED_BETWEEN_GROUPS: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_TASK,
    WorkflowDiagramTypes.NODE_EXTERNAL_TASK,
    WorkflowDiagramTypes.NODE_VIEWER_TASK,
    WorkflowDiagramTypes.NODE_WORKFLOW
]);

/**
 * Whether the producer of the drawing `root` writes of its groups what an edit
 * of them needs (a title to edit, or that they take nodes). Such a producer
 * may draw two nodes of one name, one in each of two groups, and takes the
 * node's own id with every edit of a node; one that says nothing of it is
 * sent the name alone, as before.
 */
export function editsNodesById(root: FrameElement | undefined): boolean {
    return root !== undefined && childrenOf(root).some(child =>
        child.type === WorkflowDiagramTypes.NODE_GROUP
        && (takesNodes(child) || typeof argsOf(child)[WorkflowDiagramMetadata.GROUP_EDIT_TITLE] === 'string')
        || editsNodesById(child));
}
