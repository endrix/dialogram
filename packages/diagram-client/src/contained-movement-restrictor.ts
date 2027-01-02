/**
 * A member of a group stays inside its group.
 *
 * A member of a group is a child of the group in the model: its position is
 * relative to it, and dragging it moves it within it. Nothing stopped the drag
 * at the frame, so a member could be dropped anywhere, drawn outside the frame
 * it still belongs to, with the frame left where it was. Nothing in the
 * diagram can move a node to another group (`reparentable: false`), so outside
 * is never a place a member can go. The exception is a group that says it
 * takes nodes: one is dragged into it, out of it or to another such group,
 * and its producer moves it (see {@link BetweenGroupsMovementRestrictor}).
 *
 * GLSP asks the bound `IMovementRestrictor` about every position a drag
 * passes through. A position outside the parent is refused: the node is drawn
 * with `movement-not-allowed` while it is there, and a drop there is not
 * committed, so the node goes back to where it was. A node at the root is
 * not kept in anything; the canvas has no edge.
 *
 * "Inside" excludes the header band the group's label is drawn in, and keeps
 * a small margin from the left frame line, so a member cannot cover the label
 * or sit on the frame's entry ports. To the right and downwards a group has no
 * limit: the frame grows to fit a member dragged that way (the server does it
 * on the drop, see `growGroupsToFit`).
 *
 * An arm of an `if` and a loop's body hold their members the same way, with
 * the limit the server puts a member back to (its frame's padding, which the
 * server gives as `elk.padding`): a member is stopped where the server would
 * clamp it, never 8 pixels short of it. They too are open to the right and
 * downwards, where the server grows them on the drop. An arm whose padding
 * the server does not give (an older server) is not restricted.
 *
 * A node is not dropped onto the frame of an `if` or a loop it is not a
 * member of, nor a frame onto a node: drawn there, the node would read as a
 * member of an arm while the source keeps it outside. A position where the
 * two would overlap is refused as a place outside a member's group is: the
 * node goes back to where it was. It holds between the nodes of one parent,
 * the root or an arm. An `if` or a loop drawn closed is a node like any
 * other, and nodes, groups among them, may still lie over each other; but
 * not the parts of a group that stacks them (`GROUP_COLUMN`): each stays
 * under the one before it and above the next.
 */
import { inject, injectable, optional } from 'inversify';
import { GChildElement, GModelElement, GNode, isMoveable, TYPES, type IMovementRestrictor, type ISnapper, type Point } from '@eclipse-glsp/client';
import { goesBetweenGroups, groupAt, groupsTakingNodes, isSourceBlock, takesNodes, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';

type Size = { width: number; height: number };

/** How far from a group's frame a member must stay. */
export const GROUP_MEMBER_MARGIN_PX = 4;

/**
 * The area inside a container a child's top-left corner may take, for a child
 * of `childSize`. A group's area is open to the right and downwards, where the
 * group grows; any other container's is the whole plane (not restricted).
 */
export function allowedArea(
    parentType: string,
    parentSize: Size,
    childSize: Size,
    armPadding?: { top: number; left: number }
): { minX: number; minY: number; maxX: number; maxY: number } {
    if (armPadding) {
        return { minX: armPadding.left, minY: armPadding.top, maxX: Number.POSITIVE_INFINITY, maxY: Number.POSITIVE_INFINITY };
    }
    const isGroup = parentType === WorkflowDiagramTypes.NODE_GROUP;
    if (isGroup) {
        return {
            minX: GROUP_MEMBER_MARGIN_PX,
            minY: WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + GROUP_MEMBER_MARGIN_PX,
            maxX: Number.POSITIVE_INFINITY,
            maxY: Number.POSITIVE_INFINITY
        };
    }
    return {
        minX: Number.NEGATIVE_INFINITY,
        minY: Number.NEGATIVE_INFINITY,
        maxX: Number.POSITIVE_INFINITY,
        maxY: Number.POSITIVE_INFINITY
    };
}

/**
 * Whether a child of `childSize` at `position` (relative to its parent) lies
 * inside a parent of `parentType` and `parentSize`. A parent without a size
 * yet cannot be judged and allows the move.
 */
export function isInsideParent(parentType: string, parentSize: Size | undefined, childSize: Size, position: Point, armPadding?: { top: number; left: number }): boolean {
    if (!parentSize || parentSize.width <= 0 || parentSize.height <= 0) {
        return true;
    }
    const area = allowedArea(parentType, parentSize, childSize, armPadding);
    return position.x >= area.minX && position.y >= area.minY && position.x <= area.maxX && position.y <= area.maxY;
}

/**
 * The padding of an arm of an `if` or of a loop's body, as the server gives
 * it (`elk.padding`, `[top=…,left=…,…]`); nothing for any other parent.
 */
export function armPaddingOf(parent: { type?: string; args?: Record<string, unknown>; layoutOptions?: Record<string, unknown> }): { top: number; left: number } | undefined {
    const arm = parent.type === WorkflowDiagramTypes.NODE_STRUCTURE_THEN || parent.type === WorkflowDiagramTypes.NODE_STRUCTURE_ELSE
        || (parent.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH && typeof parent.args?.['wf:scopeId'] === 'string');
    const value = parent.layoutOptions?.['elk.padding'];
    if (!arm || typeof value !== 'string') {
        return undefined;
    }
    const top = /top=(-?[0-9.]+)/.exec(value);
    const left = /left=(-?[0-9.]+)/.exec(value);
    return top && left ? { top: Number(top[1]), left: Number(left[1]) } : undefined;
}

@injectable()
export class ContainedMovementRestrictor implements IMovementRestrictor {
    readonly cssClasses = ['movement-not-allowed'];

    validate(element: GModelElement, newLocation?: Point): boolean {
        if (!newLocation || !(element instanceof GChildElement) || !isMoveable(element)) {
            return false;
        }
        // A selection moves as one (the arrow keys move each of its nodes
        // by the same step): it is judged against what stays, each of its
        // nodes at the place the step takes it in its own parent, and
        // refused whole, across arms too. A node whose container is
        // selected moves with it and keeps its place inside it: GLSP moves
        // the node itself back (the drag leaves it out).
        const selected = (node: unknown): boolean => node instanceof GNode && (node as { selected?: boolean }).selected === true && isMoveable(node);
        const inSelected = (node: GChildElement): boolean => {
            for (let up: unknown = node.parent; up; up = (up as { parent?: unknown }).parent) {
                if (selected(up)) {
                    return true;
                }
            }
            return false;
        };
        if (selected(element) && inSelected(element)) {
            return false;
        }
        const together = selected(element) ? selection(element).filter(node => !inSelected(node)) : [element];
        const from = (element as unknown as { position?: Point }).position ?? { x: 0, y: 0 };
        const step = { x: newLocation.x - from.x, y: newLocation.y - from.y };
        const targetOf = this.targets(together);
        return together.every(node => {
            const parent = node.parent;
            const at = (node as unknown as { position?: Point }).position ?? { x: 0, y: 0 };
            const to = node === element ? newLocation : { x: at.x + step.x, y: at.y + step.y };
            const size = (node as unknown as { size?: Size }).size ?? { width: 0, height: 0 };
            const staysIn = (container: unknown): readonly unknown[] =>
                ((container as { children?: readonly unknown[] } | undefined)?.children ?? []).filter(sibling => !together.includes(sibling as GChildElement));
            const target = targetOf?.(node, to);
            if (target) {
                const box = { ...betweenParents(to, parent, target), ...size };
                return !overlapsAFrame(node, box, staysIn(target));
            }
            const stays = staysIn(parent);
            if (parent instanceof GNode && !isInsideParent(parent.type, parent.size, size, to, armPaddingOf(parent as never))) {
                return false;
            }
            return !overlapsAFrame(node, { ...to, ...size }, stays) && keepsItsPlaceInAColumn(node, { ...to, ...size }, stays);
        });
    }

    /**
     * Where each of `together`, at a place relative to its parent, would go
     * when that is not its parent; nothing for one that stays there. This
     * rule keeps each where it is.
     */
    protected targets(_together: readonly GChildElement[]): ((node: GChildElement, to: Point) => GModelElement | undefined) | undefined {
        return undefined;
    }
}

/** Whether `node`, at `box`, is under those before it and above those after it, where its parent stacks what it holds; `stays`: those that are not moved. */
function keepsItsPlaceInAColumn(node: GChildElement, box: { y: number; height: number }, stays: readonly unknown[]): boolean {
    const parent = node.parent as unknown as { args?: Record<string, unknown>; children?: readonly unknown[] } | undefined;
    if (parent?.args?.[WorkflowDiagramMetadata.GROUP_COLUMN] !== true) {
        return true;
    }
    const own = parent.children!.indexOf(node);
    return stays.every(other => {
        if (!(other instanceof GNode)) {
            return true;
        }
        return parent.children!.indexOf(other) < own ? other.position.y + other.size.height <= box.y : box.y + box.height <= other.position.y;
    });
}

/** The pointer of a drag: the node it holds, and where it is on the diagram. */
export interface DragPointer {
    held?: string;
    place(): Point | undefined;
}

/**
 * The same rule for a drag with the mouse, but a node goes from one group
 * that takes nodes to another, and to and from the diagram outside them:
 * into the group the pointer is in, as what the palette makes does. It may be
 * dropped there on the title and over the left edge too, and the server puts
 * it under the title. Over a block of the producer's source that takes no
 * nodes it is refused, as the palette is: drawn there it would read as in it.
 * The arrow keys keep the rule above: a key's step sends no node to the
 * producer.
 */
export class BetweenGroupsMovementRestrictor extends ContainedMovementRestrictor {
    constructor(readonly pointer: DragPointer) {
        super();
    }

    override validate(element: GModelElement, newLocation?: Point): boolean {
        const at = this.pointer.place();
        const root = topOf(element);
        if (at && goesBetweenGroups(element) && groupsTakingNodes(root).length > 0) {
            const over = groupAt(groupsTakingNodes(root, element => takesNodes(element) || isSourceBlock(element)), at);
            if (over && !takesNodes(over)) {
                return false;
            }
        }
        return super.validate(element, newLocation);
    }

    protected override targets(together: readonly GChildElement[]): ((node: GChildElement, to: Point) => GModelElement | undefined) | undefined {
        return groupChanges(together, this.pointer);
    }

    /** The group that would take the node the pointer holds, were `together` dropped now: another or its own; none where they would go back. */
    takes(together: readonly GModelElement[]): GModelElement | undefined {
        const held = together.find(node => node.id === this.pointer.held);
        const targetOf = held && groupChanges(together, this.pointer);
        const own = (held as GChildElement | undefined)?.parent as GModelElement | undefined;
        const target = targetOf && (targetOf(held!, (held as unknown as { position: Point }).position) ?? own);
        return takesNodes(target) && together.every(node => this.validate(node, (node as unknown as { position?: Point }).position)) ? target : undefined;
    }
}

/**
 * For nodes dragged together: the group each would be in, or the diagram's
 * root, where that is not what it is in now, at the place given relative to
 * its parent. The one the pointer holds goes to the group the pointer is in,
 * and those beside it go with it; one dragged along out of another group goes
 * to the one its middle is over. Nothing where no group takes nodes, and for
 * a selection with anything in it that stays where it is (a group, a port of
 * the diagram).
 */
export function groupChanges(together: readonly GModelElement[], pointer: DragPointer): ((node: GModelElement, to: Point) => GModelElement | undefined) | undefined {
    const root = topOf(together[0]);
    const frames = groupsTakingNodes(root);
    if (frames.length === 0 || !together.every(node => goesBetweenGroups(node))) {
        return undefined;
    }
    const parentOf = (node: GModelElement | undefined): GModelElement | undefined => (node as GChildElement | undefined)?.parent as GModelElement | undefined;
    const from = parentOf(together.find(node => node.id === pointer.held));
    const at = pointer.place();
    return (node, to) => {
        const parent = parentOf(node);
        const origin = absoluteOf(parent);
        const size = (node as unknown as { size?: Size }).size ?? { width: 0, height: 0 };
        const middle = { x: origin.x + to.x + size.width / 2, y: origin.y + to.y + size.height / 2 };
        const target = groupAt(frames, at && parent === from ? at : middle) ?? root;
        return target === parent ? undefined : target;
    };
}

/** The drawing `element` is in. */
function topOf(element: GModelElement | undefined): GModelElement | undefined {
    let top = element;
    while ((top as { parent?: GModelElement } | undefined)?.parent) {
        top = (top as unknown as { parent: GModelElement }).parent;
    }
    return top;
}

/** Where `element` is drawn, from the root's corner. */
export function absoluteOf(element: unknown): Point {
    let x = 0;
    let y = 0;
    for (let up = element as { position?: Point; parent?: unknown } | undefined; up; up = up.parent as typeof up) {
        x += up.position?.x ?? 0;
        y += up.position?.y ?? 0;
    }
    return { x, y };
}

/** `at`, relative to `parent`, as a place relative to `target`. */
function betweenParents(at: Point, parent: unknown, target: unknown): Point {
    const from = absoluteOf(parent);
    const to = absoluteOf(target);
    return { x: from.x + at.x - to.x, y: from.y + at.y - to.y };
}

/** Every selected node that can move, in the drawing `element` is in. */
function selection(element: GChildElement): GChildElement[] {
    const found: GChildElement[] = [];
    const visit = (node: unknown): void => {
        if (node instanceof GNode && (node as { selected?: boolean }).selected === true && isMoveable(node)) {
            found.push(node);
        }
        for (const child of (node as { children?: readonly unknown[] }).children ?? []) {
            visit(child);
        }
    };
    visit(topOf(element));
    return found.includes(element) ? found : [element, ...found];
}

type Box = { x: number; y: number; width: number; height: number };

/** Whether `node` is the frame of an `if` or a loop drawn open: one that holds its arms. */
export function isOpenFrame(node: { type?: string; args?: Record<string, unknown>; children?: readonly unknown[] } | undefined): boolean {
    const isArm = (element: unknown): boolean => typeof (element as { args?: Record<string, unknown> } | undefined)?.args?.['wf:scopeId'] === 'string';
    return (node?.type === WorkflowDiagramTypes.NODE_STRUCTURE_IF || node?.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH)
        && !isArm(node) && (node.children ?? []).some(isArm);
}

/**
 * Whether `element`, at `box` (relative to its parent), would overlap one of
 * its `siblings` where one of the two is an open frame. Boxes that only touch
 * do not overlap.
 */
export function overlapsAFrame(element: unknown, box: Box, siblings: readonly unknown[]): boolean {
    const moved = isOpenFrame(element as never);
    return siblings.some(sibling => {
        if (sibling === element || !(sibling instanceof GNode) || !(moved || isOpenFrame(sibling as never))) {
            return false;
        }
        const at = (sibling as unknown as { position?: Point }).position ?? { x: 0, y: 0 };
        const size = sibling.size;
        return !!size && box.x < at.x + size.width && at.x < box.x + box.width && box.y < at.y + size.height && at.y < box.y + box.height;
    });
}

/**
 * The least place a child's top-left corner may take in its parent (a
 * group's header band and margin, an arm's padding), or nothing where the
 * parent keeps it in nothing.
 */
function leastPlaceOf(element: GModelElement): Point | undefined {
    const parent = (element as GChildElement).parent;
    if (!(parent instanceof GNode)) {
        return undefined;
    }
    const size = (element as unknown as { size?: Size }).size ?? { width: 0, height: 0 };
    const area = allowedArea(parent.type, parent.size, size, armPaddingOf(parent as never));
    return Number.isFinite(area.minX) && Number.isFinite(area.minY) ? { x: area.minX, y: area.minY } : undefined;
}

/**
 * GLSP's snap to the grid, never into a parent's padding. The grid rounds a
 * place to the nearest line, and the padding of an arm (32 at the top, 8 on
 * the left) is not on a line: a member at the top of its arm, as a layout
 * puts it, was rounded up into the arm's band by any drag that did not take
 * it down by half a cell, and the restrictor refused the whole drag, so a
 * member dragged sideways stayed where it was. A place the drag itself puts
 * inside the area stays inside it after the snap, at the area's edge where
 * the grid would take it out; a place the drag puts outside is left to the
 * restrictor to refuse.
 */
@injectable()
export class ContainedGridSnapper implements ISnapper {
    constructor(@inject(TYPES.Grid) @optional() protected readonly grid: Point = { x: 10, y: 10 }) {}

    snap(position: Point, element: GModelElement): Point {
        const snapped = { x: Math.round(position.x / this.grid.x) * this.grid.x, y: Math.round(position.y / this.grid.y) * this.grid.y };
        const least = leastPlaceOf(element);
        if (!least) {
            return snapped;
        }
        return {
            x: position.x >= least.x && snapped.x < least.x ? least.x : snapped.x,
            y: position.y >= least.y && snapped.y < least.y ? least.y : snapped.y
        };
    }
}
