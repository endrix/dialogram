/**
 * The places of the groups that take nodes (`GROUP_ACCEPTS`), and of a node
 * put in one.
 *
 * A saved layout keeps a group's place under the id its producer gave it.
 * For a group that is edited in the diagram that is not enough:
 *
 * - a new one has no place, its id being known only once the producer has
 *   written it, and a drawing with an element that has no place is laid out
 *   again whole (`savedLayoutIsUsable`), for one frame;
 * - a producer may number its groups, so that one made or taken out above
 *   another gives the other's id, and with it its place, to a third.
 *
 * So each keeps the place it was drawn at where the ids changed, and the one
 * just made goes where the palette was clicked. Which group is which its
 * producer may say, in its answer to the edit (`groupIdsOf`). Where it does
 * not, a group is known by what is drawn of it (its title, what it holds, its
 * turn among the others), not by its id. Where that says
 * nothing (a diagram just opened), a group goes round its members, whose
 * places are kept under the nodes' names. All this is for the drawings whose
 * producer edits its groups (`editsGroups`); any other is left as it is.
 */
import type { GModelElement } from '@eclipse-glsp/server';
import { editsGroups, WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { absolutePosition, groupPadding } from './group-geometry';
import { isMovableNode, nodeLayoutKeyOf, type Point } from './layout-snapshot';
import { placesOfNodes, type DrawnNode } from './nodes-of-one-name';

/**
 * The key the place of a group about to be made is saved under, until the
 * producer has written it and its id is known. No group has it: it is the
 * key of one with an empty id.
 */
export const NEW_GROUP_PLACE_KEY = 'scope:';

/** The places a group that takes nodes gives what is in it: right of its left padding, under its title. */
function corner(group: GModelElement): Point {
    const pad = groupPadding(group);
    return { x: pad, y: WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + pad };
}

/** `place` (absolute) for a node in `group`, never on the group's title nor over its left edge; to the right and down the group grows. */
export function placeInGroup(group: GModelElement, place: Point): Point {
    const at = absolutePosition(group);
    const least = corner(group);
    return { x: Math.max(place.x, at.x + least.x), y: Math.max(place.y, at.y + least.y) };
}

type Size = { width: number; height: number };

/** A group of a drawing: its key in a layout file, what tells it from another, where it is drawn (absolute), and its size there. */
export interface DrawnGroup {
    key: string;
    said: string;
    at: Point;
    size?: Size;
}

/** A group an edit makes: where the palette was clicked, and its key, once the producer has answered with its id. */
export interface MadeGroup {
    at: Point;
    key?: string;
}

interface KeyedGroup {
    group: GModelElement;
    key: string;
    /** What is drawn of it: its title and the nodes right in it. */
    said: string;
    members: GModelElement[];
    /** How many groups it is, with those in it. */
    size: number;
    /** Whether a node is in it, at any depth. */
    holds: boolean;
}

/** The key of the group its producer calls `id`. */
export function groupPlaceKeyOf(id: string): string {
    return NEW_GROUP_PLACE_KEY + id;
}

/** A node's name: its key in a layout file is not always that (nodes-of-one-name.ts). */
function nameOf(node: GModelElement): string {
    return String((node as { args?: Record<string, unknown> }).args?.[WorkflowDiagramMetadata.ENTITY_NAME] || nodeLayoutKeyOf(node));
}

/** The groups of `root`, each before those in it, where its producer edits them; none in any other drawing. */
function groupsOf(root: GModelElement | undefined): KeyedGroup[] {
    const groups: KeyedGroup[] = [];
    const visit = (element: GModelElement): void => {
        const args = (element as { args?: Record<string, unknown> }).args;
        const id = element.type === WorkflowDiagramTypes.NODE_GROUP ? args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] : undefined;
        // (The frame of a node opened in place has its node's key.)
        const key = typeof id === 'string' && nodeLayoutKeyOf(element) === groupPlaceKeyOf(id) ? groupPlaceKeyOf(id) : undefined;
        const first = groups.length;
        const children = element.children ?? [];
        if (key !== undefined) {
            const members = children.filter(isMovableNode);
            const nodes = members.filter(member => member.type !== WorkflowDiagramTypes.NODE_GROUP);
            groups.push({
                group: element, key, members, size: 0, holds: nodes.length > 0,
                said: JSON.stringify([args?.[WorkflowDiagramMetadata.GROUP_LABEL], ...nodes.map(nameOf).sort()])
            });
        }
        children.forEach(visit);
        if (key !== undefined) {
            groups[first].size = groups.length - first;
            groups[first].holds = groups.slice(first).some(({ holds }) => holds);
        }
    };
    if (root && editsGroups(root)) {
        visit(root);
    }
    return groups;
}

/** The groups of the drawing `root` whose producer edits them, in its order. */
export function drawnGroupsOf(root: GModelElement | undefined): DrawnGroup[] {
    return groupsOf(root).map(({ group, key, said }) => ({ key, said, at: absolutePosition(group), ...sizeOf(group) }));
}

function sizeOf(group: GModelElement): { size?: Size } {
    const size = (group as { size?: Size }).size;
    return size ? { size: { width: size.width, height: size.height } } : {};
}

/** Whether the groups of `graph` are `drawn`, by their keys. */
export function hasGroups(graph: unknown, drawn: readonly DrawnGroup[]): boolean {
    const groups = groupsOf(graph as GModelElement);
    return groups.length === drawn.length && groups.every(({ key }, k) => key === drawn[k].key);
}

/** The groups of a drawing with their places, the new key of each whose producer gave it another, and the size each had before, by its key now. */
export interface GroupPlaces {
    positions: Map<string, Point>;
    renamed: Map<string, string>;
    sizes: Map<string, Size>;
    /** The place each node has now whose key, or whose place, an edit has changed (`placesOfNodes`). */
    nodes?: ReadonlyMap<string, Point | undefined>;
    /** Drawn from a layout put back with the source (drawn-layout.ts). */
    asPutBack?: boolean;
}

/**
 * `positions` (absolute, by layout key) with a place for each group of
 * `graph`, as said above: `drawn` are the groups as they were drawn before,
 * `made` the one an edit has made since, and `ids` the new key of each whose
 * key has changed, where that is known. `nodes` are the nodes as they were
 * drawn, and `sameIds` says that the groups had then the ids they have now.
 * Answers `positions` itself when there is nothing to do.
 */
export function withGroupPlaces(
    graph: unknown, positions: Map<string, Point>, drawn: readonly DrawnGroup[] = [], made?: MadeGroup, ids?: ReadonlyMap<string, string>,
    nodes: readonly DrawnNode[] = [], sameIds = false
): GroupPlaces {
    const clicked = made?.at ?? positions.get(NEW_GROUP_PLACE_KEY);
    const groups = groupsOf(graph as GModelElement);
    const renamed = new Map<string, string>();
    const sizes = new Map(drawn.flatMap(({ key, size }) => size ? [[key, size] as const] : []));
    if (groups.length === 0 && !clicked) {
        return { positions, renamed, sizes };
    }
    const placed = new Map(positions);
    placed.delete(NEW_GROUP_PLACE_KEY);
    const known = ids && ids.size > 0 ? pairsByKey(drawn, groups, ids) : undefined;
    const at = clicked ? madeGroupAt(groups, positions, drawn, made?.key, known) : -1;
    const fresh = at < 0 ? [] : groups.slice(at, at + groups[at].size);
    const others = groups.filter(each => !fresh.includes(each));
    const was = new Set(drawn.map(({ key }) => key));
    if (drawn.length > 0 && (known || fresh.length > 0 || others.length !== drawn.length || others.some(({ key }) => !was.has(key)))) {
        const pairs = known ?? pairsOf(drawn, others);
        fresh.forEach(({ key }) => placed.delete(key));
        // A place under an id another group had is not this group's.
        others.forEach(other => {
            if (was.has(other.key) && pairs.get(other)?.key !== other.key) {
                placed.delete(other.key);
            }
        });
        for (const [{ key }, before] of pairs) {
            if (key !== before.key) {
                renamed.set(before.key, key);
            }
            if (!placed.has(key) || (known && key !== before.key)) {
                placed.set(key, before.at);
            }
        }
        sizes.clear();
        pairs.forEach(({ size }, { key }) => size && sizes.set(key, size));
        const now = new Set(groups.map(({ key }) => key));
        was.forEach(key => now.has(key) || placed.delete(key));
    }
    if (at >= 0) {
        placeMade(groups[at], clicked!, placed);
    }
    const ofNodes = placesOfNodes(graph as GModelElement, placed, nodes, sameIds ? new Map() : renamed);
    ofNodes.forEach((place, key) => place ? placed.set(key, place) : placed.delete(key));
    // Innermost first: a group in a group is one of its members.
    const unknown = others.some(({ key, holds }) => holds && !placed.has(key));
    for (const { group, key, members } of others.reverse()) {
        const inside = members.flatMap(member => placed.get(nodeLayoutKeyOf(member) ?? '') ?? []);
        if (inside.length === 0) {
            continue;
        }
        const least = corner(group);
        const first = { x: Math.min(...inside.map(place => place.x)), y: Math.min(...inside.map(place => place.y)) };
        const own = placed.get(key);
        if (!own || (unknown && drawn.length === 0) || own.x > first.x || own.y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX > first.y) {
            placed.set(key, { x: first.x - least.x, y: first.y - least.y });
        }
    }
    return { positions: placed, renamed, sizes, nodes: ofNodes };
}

/**
 * Which of `groups` an edit has made: the one under the key its producer
 * answered with; where only the others' new keys are known (`pairs`), the
 * first that was none of them; before the answer, the one that is not among
 * the groups drawn before, and with none drawn, an empty one without a
 * place, or the only empty one where the others have new ids.
 */
function madeGroupAt(
    groups: readonly KeyedGroup[], positions: ReadonlyMap<string, Point>, drawn: readonly DrawnGroup[],
    key: string | undefined, pairs: ReadonlyMap<KeyedGroup, DrawnGroup> | undefined
): number {
    const answered = key === undefined ? -1 : groups.findIndex(group => group.key === key);
    if (answered >= 0 || pairs) {
        return answered >= 0 ? answered : groups.findIndex(group => !pairs!.has(group));
    }
    if (drawn.length > 0) {
        return groups.findIndex(({ size, holds }, k) => !holds && groups.length - size === drawn.length
            && drawn.every(({ said }, n) => said === groups[n < k ? n : n + size].said));
    }
    const empty = groups.filter(({ holds }) => !holds);
    const unknown = groups.some(({ key: own, holds }) => holds && !positions.has(own));
    const made = empty.find(({ key: own }) => !positions.has(own)) ?? (unknown && empty.length === 1 ? empty[0] : undefined);
    return made ? groups.indexOf(made) : -1;
}

/** The group each of `groups` was, `ids` being the new key of each whose key has changed. */
function pairsByKey(drawn: readonly DrawnGroup[], groups: readonly KeyedGroup[], ids: ReadonlyMap<string, string>): Map<KeyedGroup, DrawnGroup> {
    // (One that has a new key has it whatever had that key before.)
    const was = new Map([...drawn.filter(({ key }) => !ids.has(key)), ...drawn.filter(({ key }) => ids.has(key))]
        .map(each => [ids.get(each.key) ?? each.key, each] as const));
    return new Map(groups.flatMap(group => was.has(group.key) ? [[group, was.get(group.key)!] as const] : []));
}

/** The group each of `groups` was: in order where as many are there, else the longest row of them that is drawn the same. */
function pairsOf(drawn: readonly DrawnGroup[], groups: readonly KeyedGroup[]): Map<KeyedGroup, DrawnGroup> {
    if (drawn.length === groups.length) {
        return new Map(groups.map((group, k) => [group, drawn[k]]));
    }
    const same = Array.from({ length: drawn.length + 1 }, () => new Array<number>(groups.length + 1).fill(0));
    for (let i = drawn.length - 1; i >= 0; i--) {
        for (let k = groups.length - 1; k >= 0; k--) {
            same[i][k] = drawn[i].said === groups[k].said ? same[i + 1][k + 1] + 1 : Math.max(same[i + 1][k], same[i][k + 1]);
        }
    }
    const pairs = new Map<KeyedGroup, DrawnGroup>();
    for (let i = 0, k = 0; i < drawn.length && k < groups.length;) {
        if (drawn[i].said === groups[k].said) {
            pairs.set(groups[k++], drawn[i++]);
        } else if (same[i + 1][k] >= same[i][k + 1]) {
            i++;
        } else {
            k++;
        }
    }
    return pairs;
}

/** The place of a group just made, and of the groups it has from the start, under its title, one under another. */
function placeMade({ group, key }: Pick<KeyedGroup, 'group' | 'key'>, at: Point, placed: Map<string, Point>): void {
    placed.set(key, at);
    const least = corner(group);
    (group.children ?? []).filter(child => child.type === WorkflowDiagramTypes.NODE_GROUP).forEach((part, k) => {
        placeMade({ group: part, key: nodeLayoutKeyOf(part) ?? '' }, {
            x: at.x + least.x,
            y: at.y + least.y + k * (WorkflowDiagramConstants.GROUP_MIN_HEIGHT_PX + WorkflowDiagramConstants.GROUP_PARTS_GAP_PX)
        }, placed);
    });
}

/** `routes`, by their keys in a layout file, with the new key of each group in `renamed` in the keys of the pieces at its frame. */
export function withGroupsRenamed<T>(routes: ReadonlyMap<string, T>, renamed: ReadonlyMap<string, string>): Map<string, T> {
    return new Map([...routes].map(([key, route]) =>
        [key.replace(/scope:.+?(?=::)/g, group => renamed.get(group) ?? group), route] as const));
}
