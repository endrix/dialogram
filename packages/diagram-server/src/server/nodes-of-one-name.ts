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
 *
 * And a place is a node's within its group. A node that the text has in
 * another group than before, or in none, has no place there yet: at its old
 * one it would stretch that group over what is between. So it is put beside
 * its neighbours, as a new one is, and so is a group with all that is in it.
 * A group that is new, or gone, is none of these: what it was put round, or
 * taken from round, stays.
 */
import type { GModelElement } from '@eclipse-glsp/server';
import { editsGroups, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { isMovableNode, nodeLayoutKeyOf, type AwaitedPlace, type Point } from './layout-snapshot';

/** A node of a drawing: its key in a layout file, its name, the key of the group it is right in (none on the diagram itself) and of each group round it, that one first, its absolute place (none for one that waits for it), and its size. */
export interface DrawnNode {
    key: string;
    name: string;
    group: string;
    groups: readonly string[];
    at?: Point;
    size?: { width: number; height: number };
}

/** The nodes of the drawing `root`, where its producer edits its groups; none of any other, but for `all`. */
export function drawnNodesOf(root: GModelElement | undefined, all = false): DrawnNode[] {
    const nodes: DrawnNode[] = [];
    const visit = (holder: GModelElement, groups: readonly string[], origin: Point | undefined): void => (holder.children ?? []).filter(isMovableNode).forEach(child => {
        const key = nodeLayoutKeyOf(child);
        const { position, size, args } = child as { position?: Point; size?: DrawnNode['size']; args?: Record<string, unknown> };
        const at = origin && position && { x: origin.x + position.x, y: origin.y + position.y };
        if (key !== undefined && child.type === WorkflowDiagramTypes.NODE_GROUP) {
            visit(child, [key, ...groups], at);
        } else if (key !== undefined) {
            nodes.push({ key, group: groups[0] ?? '', groups, ...(at && { at }), ...(size && { size }), name: String(args?.[WorkflowDiagramMetadata.ENTITY_NAME] || key) });
        }
    });
    if (root && (all || editsGroups(root))) {
        visit(root, [], { x: 0, y: 0 });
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

/**
 * The key to save the place of the node `name` under, which an edit makes in
 * `group` (its key, none for the diagram itself) or moves there: its name,
 * but where another node than `node`, the one moved, is drawn with that name.
 */
export function placeKeyIn(root: GModelElement | undefined, group: string, name: string, node?: string): string {
    return drawnNodesOf(root).some(other => other.name === name && other.key !== node) ? keyOfBoth(group, name) : node ?? name;
}

/** What the places that wait are in a drawing. */
export interface PlacesAwaited {
    /** The place of each node in this drawing, by its key; none for one that has to be placed. */
    places: Map<string, Point | undefined>;
    /** Those of `places` that are to be saved: the edit's own place is no node's any more. */
    changed: Map<string, Point | undefined>;
    /** The keys of those that wait no more. */
    waited: Set<string>;
    /** The nodes that are where the edit put them, which is where it saved their place. */
    settled: Set<string>;
}

/**
 * What the places an edit has saved (`awaited`) are in a drawing of `graph`.
 * One is its node's where the node is in the group the edit put it in. Until
 * then, as in a drawing of a source read before the edit was written, the
 * node stays where the view has it (`drawn`): at its new place it would
 * stretch the group it goes from to it.
 *
 * A place waits no more once its node is in another group than the view has
 * it in, and no more in a drawing of a text read after the edit was written
 * (`later`), whatever that shows: the file may have been put back by hand.
 * `groups` is the key each group drawn has now.
 */
export function placesAwaited(
    graph: GModelElement | undefined, awaited: ReadonlyMap<string, AwaitedPlace>, later: (written: number | undefined) => boolean,
    drawn: readonly DrawnNode[], groups: ReadonlyMap<string, string | undefined>
): PlacesAwaited {
    const all: PlacesAwaited = { places: new Map(), changed: new Map(), waited: new Set(), settled: new Set() };
    const nodes = awaited.size > 0 ? drawnNodesOf(graph, true) : [];
    const groupNow = (group: string | undefined): string | undefined => group !== undefined && groups.has(group) ? groups.get(group) : group;
    for (const [key, place] of awaited) {
        const node = nodeUnder(key, nodes) ?? nodeUnder(place.node, nodes);
        const moved = node !== undefined && node.group !== groupNow(place.group);
        const there = node !== undefined && (place.into === undefined ? moved : node.group === groupNow(place.into));
        const over = there || moved || later(place.written);
        const at = node && !moved ? drawn.find(other => other.key === place.node)?.at : undefined;
        if (over) {
            all.waited.add(key);
        }
        if (there) {
            all.settled.add(node.key);
            continue;
        }
        for (const changes of over ? [all.places, all.changed] : [all.places]) {
            if (over) {
                changes.set(key, undefined);
            }
            if (node && at) {
                changes.set(node.key, at);
            }
        }
    }
    return all;
}

/** What is known of the nodes of a view about to be drawn again. */
export interface NodesBefore {
    /** The nodes as they were drawn. */
    drawn: readonly DrawnNode[];
    /** The groups round each node that was drawn before and had gone by then, by its key: a layout has its place still. */
    gone: NodesGone;
    /** The key each group drawn then has now, or none for one that is gone, whose key may be another's. */
    groups: ReadonlyMap<string, string | undefined>;
    /** The nodes that are in a group which has no place where it is now, and so have none. */
    unplaced: ReadonlySet<string>;
    /** The nodes whose place an edit has saved for where they are now. */
    settled: ReadonlySet<string>;
}

export type NodesGone = ReadonlyMap<string, readonly string[]>;

/** The first of `groups`, each in the next, that is one of those in both drawings (`both`): none for the diagram itself. */
export function homeOf(groups: readonly (string | undefined)[], both: ReadonlySet<string | undefined>): string {
    return groups.find(group => group !== undefined && both.has(group)) ?? '';
}

/**
 * What has to change in `positions` (absolute, by layout key) for each node
 * of `graph` to have its own place: a new one, or none; and the nodes that
 * are gone, for the next drawing.
 */
export function placesOfNodes(
    graph: GModelElement | undefined, positions: ReadonlyMap<string, Point>, { drawn, gone, groups, unplaced, settled }: NodesBefore
): { changed: Map<string, Point | undefined>; gone: NodesGone } {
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
    const both = new Set(groups.values());
    const wereIn = new Map([...gone, ...drawn.map(node => [node.key, node.groups] as const)]
        .map(([key, all]) => [key, all.map(groupNow).filter(group => both.has(group))] as const));
    for (const [node, before] of befores) {
        const place = asked.get(keyOfBoth(node.group, node.name));
        const owner = was.find(other => other.key === node.key);
        const groupsThen = wereIn.get(node.key);
        if (before && before.key !== node.key && !nodes.some(other => other.key === before.key)) {
            // (Two places alike in a layout, one of them no node's, have the whole diagram laid out again.)
            changed.set(before.key, undefined);
        }
        if (place) {
            changed.set(node.key, place);
        } else if (settled.has(node.key)) {
            continue;
        } else if (unplaced.has(node.key)) {
            changed.set(node.key, undefined);
        } else if (before && (before.key !== node.key || !positions.has(node.key))) {
            changed.set(node.key, before.at);
        } else if (!before && ((owner && known.has(owner)) || (groupsThen && homeOf(groupsThen, both) !== homeOf(node.groups, both)))) {
            changed.set(node.key, undefined);
        }
    }
    nodes.forEach(({ key }) => wereIn.delete(key));
    return { changed, gone: wereIn };
}

function only<T>(all: readonly T[]): T | undefined {
    return all.length === 1 ? all[0] : undefined;
}
