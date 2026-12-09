/**
 * Where a node an agent made, wired to nothing, goes on its first draw.
 *
 * An agent's structural edit (`create-nodes`, `create-edges`, a delete) has
 * the whole diagram laid out again on the reload that carries it. For a node
 * made without an edge, that moved what the reader was looking at. Such a
 * node is a component of its own, and ELK packs the components side by side
 * in an order of its own: in a diagram of one chain it put the new node where
 * the first node of the chain was, and the chain under it. With the chat card
 * over the lower half of the canvas, the new node seemed drawn over the old
 * one, and everything moved again once the agent wired it.
 *
 * So a node made alone keeps the place the agent asked for (the create saves
 * it before the write) when that place is clear of every other node. One
 * without a place, or whose place is not clear, is parked under the diagram,
 * as a node the palette added without a place is. Nothing else moves; the
 * layout of the whole diagram waits for an edge.
 *
 * Plain geometry over the model, tested alone; the submit handler does the
 * parking and the saving (`WorkflowModelSubmissionHandler`).
 */
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { isMovableNode, nodeLayoutKeyOf } from './layout-snapshot';

/** Room kept clear around a node the agent made, in the diagram's units. */
export const MADE_NODE_CLEARANCE = 20;

/** The size a node is taken to have before it is measured, as the parking takes it. */
const DEFAULT_WIDTH = 160;
const DEFAULT_HEIGHT = 60;

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Where a node of the root is, and its size: its position is the diagram's. */
export function boxOfRootNode(node: any): Box {
    return {
        x: Number(node?.position?.x) || 0,
        y: Number(node?.position?.y) || 0,
        width: Number(node?.size?.width) > 0 ? Number(node.size.width) : DEFAULT_WIDTH,
        height: Number(node?.size?.height) > 0 ? Number(node.size.height) : DEFAULT_HEIGHT
    };
}

function isEdge(element: any): boolean {
    const type = element?.type as unknown;
    return typeof type === 'string' && type.startsWith('edge');
}

/**
 * The node of `top` that `name` names: the one of that name, else the one
 * whose place is saved under that key. By its name first: a boundary of the
 * same name (its port's name) is not the node made.
 */
function nodeNamed(top: readonly any[], name: string): any {
    return top.find(node => node?.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === name)
        ?? top.find(node => nodeLayoutKeyOf(node) === name);
}

/**
 * The nodes of the root that `names` names, when each name is one of them
 * and no edge ends on any of them (on the node, or on a port or anything
 * else inside it); nothing otherwise. A node made inside another, or one
 * already wired when the reload comes, is laid out with the rest.
 */
export function nodesMadeAlone(root: any, names: ReadonlySet<string>): any[] | undefined {
    const top = ((root?.children ?? []) as any[]).filter(isMovableNode);
    const made: any[] = [];
    for (const name of names) {
        const node = nodeNamed(top, name);
        if (!node) {
            return undefined;
        }
        if (!made.includes(node)) {
            made.push(node);
        }
    }
    // Each element by its id, with the node of the root it is in.
    const inTop = new Map<string, any>();
    const edges: any[] = [];
    const walk = (element: any, holder: any): void => {
        if (!element || typeof element !== 'object') {
            return;
        }
        if (typeof element.id === 'string' && holder) {
            inTop.set(element.id, holder);
        }
        if (isEdge(element)) {
            edges.push(element);
        }
        for (const child of (element.children ?? []) as any[]) {
            walk(child, holder ?? (top.includes(child) ? child : undefined));
        }
    };
    walk(root, undefined);
    const wired = edges.some(edge => [edge.sourceId, edge.targetId].some(end => made.includes(inTop.get(end))));
    return wired ? undefined : made;
}

/** Whether two boxes come nearer to each other than `clearance`. */
function tooNear(a: Box, b: Box, clearance: number): boolean {
    return a.x < b.x + b.width + clearance && b.x < a.x + a.width + clearance
        && a.y < b.y + b.height + clearance && b.y < a.y + a.height + clearance;
}

/**
 * Of `made` (nodes of the root), those to park: each one without a place or
 * without a size (nothing to say it is clear), and each one whose box comes
 * nearer than `clearance` to a node of the root the agent did not make, or to
 * one of `made` kept before it.
 */
export function madeNodesToPark(
    root: any,
    made: readonly any[],
    hasPlace: (node: any) => boolean,
    clearance = MADE_NODE_CLEARANCE
): Set<any> {
    const taken = ((root?.children ?? []) as any[])
        .filter(node => isMovableNode(node) && !made.includes(node))
        .map(boxOfRootNode);
    const toPark = new Set<any>();
    for (const node of made) {
        const box = boxOfRootNode(node);
        const sized = Number(node?.size?.width) > 0 && Number(node?.size?.height) > 0;
        if (!hasPlace(node) || !sized || taken.some(other => tooNear(box, other, clearance))) {
            toPark.add(node);
        } else {
            taken.push(box);
        }
    }
    return toPark;
}

/**
 * Whether every node but `made` has a place the load gave it (`applied`, by
 * the key the layout file holds it under). One that has none (a hand edit
 * the same reload carried, a step of a graph that grows) is placed with the
 * whole diagram, as before.
 */
export function othersAllPlaced(root: any, made: readonly any[], applied: ReadonlyMap<string, unknown> | undefined): boolean {
    let placed = true;
    const walk = (element: any): void => {
        if (!placed || !element || typeof element !== 'object') {
            return;
        }
        if (element !== root && isMovableNode(element) && !made.includes(element)) {
            const key = nodeLayoutKeyOf(element);
            if (key !== undefined && applied?.has(key) !== true) {
                placed = false;
                return;
            }
        }
        for (const child of (element.children ?? []) as any[]) {
            walk(child);
        }
    };
    walk(root);
    return placed;
}
