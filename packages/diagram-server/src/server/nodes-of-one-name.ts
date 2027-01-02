/**
 * The places of nodes that have one name, in a diagram whose producer edits
 * its groups: each part of a choice may have a node of the same name.
 *
 * A layout keeps a node's place under its name, and of two nodes of one name
 * the first in the document has it; the other is kept under its producer's
 * id (stable-ids.ts). So a node made in the first part takes the key, and
 * with it the place, of the one the second part has had. Here a node is
 * known by its name and the group it is in: each keeps the place it was
 * drawn at where the edit changed its key, and the place of one about to be
 * made, or moved, is saved under a key that says both, until it is drawn.
 */
import type { GModelElement } from '@eclipse-glsp/server';
import { editsGroups, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { isMovableNode, nodeLayoutKeyOf, type Point } from './layout-snapshot';

/** A node of a drawing: its key in a layout file, its name, the key of the group it is right in (none on the diagram itself), its absolute place (none for one that waits for it), and its size. */
export interface DrawnNode {
    key: string;
    name: string;
    group: string;
    at?: Point;
    size?: { width: number; height: number };
}

/** The nodes of the drawing `root`, where its producer edits its groups; none of any other, but for `all`. */
export function drawnNodesOf(root: GModelElement | undefined, all = false): DrawnNode[] {
    const nodes: DrawnNode[] = [];
    const visit = (holder: GModelElement, group: string, origin: Point | undefined): void => (holder.children ?? []).filter(isMovableNode).forEach(child => {
        const key = nodeLayoutKeyOf(child);
        const { position, size, args } = child as { position?: Point; size?: DrawnNode['size']; args?: Record<string, unknown> };
        const at = origin && position && { x: origin.x + position.x, y: origin.y + position.y };
        if (key !== undefined && child.type === WorkflowDiagramTypes.NODE_GROUP) {
            visit(child, key, at);
        } else if (key !== undefined) {
            nodes.push({ key, group, ...(at && { at }), ...(size && { size }), name: String(args?.[WorkflowDiagramMetadata.ENTITY_NAME] || key) });
        }
    });
    if (root && (all || editsGroups(root))) {
        visit(root, '', { x: 0, y: 0 });
    }
    return nodes;
}

const SAID_BY_BOTH = /^((?:scope:.+)?)::(.+)$/;
const keyOfBoth = (group: string, name: string): string => `${group}::${name}`;

/** Whether `key` is that of a node about to be drawn, by its name and its group. */
export function saysNameAndGroup(key: string): boolean {
    return SAID_BY_BOTH.test(key);
}

/** The one of `nodes` whose place is saved under `key` (`placeKeyIn`). */
export function nodeUnder(key: string, nodes: readonly DrawnNode[]): DrawnNode | undefined {
    return nodes.find(node => node.key === key || keyOfBoth(node.group, node.name) === key);
}

/** Whether a place saved under `key` (`placeKeyIn`) is for `node`, which is still in the group it goes from. */
export function isPlaceOf(key: string, node: GModelElement | undefined): boolean {
    const name = (node as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.ENTITY_NAME];
    return key === nodeLayoutKeyOf(node) || (name !== undefined && SAID_BY_BOTH.exec(key)?.[2] === name);
}

/**
 * The key to save the place of the node `name` under, which an edit makes in
 * `group` (its key, none for the diagram itself) or moves there: its name,
 * but where another node than `node`, the one moved, is drawn with that name.
 */
export function placeKeyIn(root: GModelElement | undefined, group: string, name: string, node?: string): string {
    return drawnNodesOf(root).some(other => other.name === name && other.key !== node) ? keyOfBoth(group, name) : node ?? name;
}

/**
 * What has to change in `positions` (absolute, by layout key) for each node
 * of `graph` to have its own place: a new one, or none. `drawn` are the nodes
 * as they were drawn before, `groups` the key each group drawn then has now,
 * or none for one that is gone, whose key may be another's.
 */
export function placesOfNodes(
    graph: GModelElement | undefined, positions: ReadonlyMap<string, Point>, drawn: readonly DrawnNode[], groups: ReadonlyMap<string, string | undefined>
): Map<string, Point | undefined> {
    const changed = new Map<string, Point | undefined>();
    const groupNow = (group: string): string => groups.has(group) ? groups.get(group) ?? `gone ${group}` : group;
    const asked = new Map<string, Point>();
    for (const [key, at] of positions) {
        const [, group, name] = SAID_BY_BOTH.exec(key) ?? [];
        if (name !== undefined) {
            asked.set(keyOfBoth(groupNow(group), name), at);
            changed.set(key, undefined);
        }
    }
    const nodes = drawnNodesOf(graph);
    const was = drawn.map(node => ({ ...node, group: groupNow(node.group) }));
    const same = (one: DrawnNode, other: DrawnNode): boolean => one.name === other.name && one.group === other.group;
    const twice = (name: string): boolean => was.filter(node => node.name === name).length > 1;
    const befores = new Map(nodes.map(node => [node, was.find(other => same(other, node))
        // One of two of a name, called otherwise now: the one that is no more in its group.
        ?? only(was.filter(other => other.group === node.group && twice(other.name) && !nodes.some(now => same(now, other))))] as const));
    const known = new Set(befores.values());
    for (const [node, before] of befores) {
        const place = asked.get(keyOfBoth(node.group, node.name));
        const owner = was.find(other => other.key === node.key);
        if (before && before.key !== node.key && !nodes.some(other => other.key === before.key)) {
            // (Two places alike in a layout, one of them no node's, have the whole diagram laid out again.)
            changed.set(before.key, undefined);
        }
        if (place) {
            changed.set(node.key, place);
        } else if (before && (before.key !== node.key || !positions.has(node.key))) {
            changed.set(node.key, before.at);
        } else if (!before && owner && known.has(owner)) {
            changed.set(node.key, undefined);
        }
    }
    return changed;
}

function only<T>(all: readonly T[]): T | undefined {
    return all.length === 1 ? all[0] : undefined;
}
