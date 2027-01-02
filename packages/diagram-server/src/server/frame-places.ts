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
 * not, as for the source edited as a text, a group is known by its title and
 * by what it holds (`pairsOf`), not by its id nor by its turn. One that these
 * do not tell has the place saved under its id, as any group of a diagram
 * has. One taken out of the text is remembered: put back, it goes where it
 * was, though another has had its id, and its place in the layout file, since
 * (`gone`). Where nothing is known (a diagram just opened), a group goes
 * round its members, whose places are kept under the nodes' names. All this
 * is for the drawings whose producer edits its groups (`editsGroups`); any
 * other is left as it is.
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

/** What tells a group of a drawing from another: its key in a layout file, its title, the names of the nodes right in it, in order, and the key of the group it is in. */
interface ToldGroup {
    key: string;
    title: string;
    names: string[];
    within?: string;
}

/** A group of a drawing, where it is drawn (absolute), and its size there. */
export interface DrawnGroup extends ToldGroup {
    at: Point;
    size?: Size;
}

/** A group an edit makes: where the palette was clicked, and its key, once the producer has answered with its id. */
export interface MadeGroup {
    at: Point;
    key?: string;
}

interface KeyedGroup extends ToldGroup {
    group: GModelElement;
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
    const visit = (element: GModelElement, within?: string): void => {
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
                title: String(args?.[WorkflowDiagramMetadata.GROUP_LABEL] ?? ''), names: nodes.map(nameOf).sort(), ...(within !== undefined && { within })
            });
        }
        children.forEach(child => visit(child, key ?? within));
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
    return groupsOf(root).map(({ group, key, title, names, within }) =>
        ({ key, title, names, ...(within !== undefined && { within }), at: absolutePosition(group), ...sizeOf(group) }));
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
    /** The groups no longer drawn, each as it was, where they are others than before. */
    gone?: readonly DrawnGroup[];
    /** Whether one of them is drawn again, where it was. */
    back?: boolean;
}

/** What is known of the groups and the nodes of a view about to be drawn again. */
export interface KnownBefore {
    /** The groups as they were drawn. */
    drawn?: readonly DrawnGroup[];
    /** The one an edit has made since. */
    made?: MadeGroup;
    /** The new key of each whose key has changed, where its producer said so. */
    ids?: ReadonlyMap<string, string>;
    /** The nodes as they were drawn. */
    nodes?: readonly DrawnNode[];
    /** Whether the groups had then the ids they have now. */
    sameIds?: boolean;
    /** Those drawn before these, and gone since (`GroupPlaces.gone`). */
    gone?: readonly DrawnGroup[];
}

/** How many groups that are gone are remembered: the last ones. */
const GONE_AT_MOST = 200;

/**
 * `positions` (absolute, by layout key) with a place for each group of
 * `graph`, as said above, by what is known of the view before. Answers
 * `positions` itself when there is nothing to do.
 */
export function withGroupPlaces(
    graph: unknown, positions: Map<string, Point>, { drawn = [], made, ids, nodes = [], sameIds = false, gone = [] }: KnownBefore = {}
): GroupPlaces {
    const clicked = made?.at ?? positions.get(NEW_GROUP_PLACE_KEY);
    const groups = groupsOf(graph as GModelElement);
    const renamed = new Map<string, string>();
    const sizes = new Map<string, Size>();
    if (groups.length === 0 && !clicked) {
        return { positions, renamed, sizes };
    }
    const placed = new Map(positions);
    placed.delete(NEW_GROUP_PLACE_KEY);
    const known = ids && ids.size > 0 ? pairsByKey(drawn, groups, ids) : undefined;
    const at = clicked ? madeGroupAt(groups, positions, drawn, made?.key, known) : -1;
    const fresh = at < 0 ? [] : groups.slice(at, at + groups[at].size);
    const others = groups.filter(each => !fresh.includes(each));
    let goneNow = gone;
    let back = new Map<KeyedGroup, DrawnGroup>();
    if (drawn.length > 0) {
        const pairs = known ?? pairsOf(drawn, others);
        // A place under the id of a group just made, or of one that has another
        // id now, is not that of the group this id is now. Nor is any other's,
        // where the producer has said of each which it is.
        fresh.forEach(({ key }) => placed.delete(key));
        const stays = new Set([...pairs].flatMap(([{ key }, before]) => key === before.key ? [key] : []));
        for (const before of known ? drawn : pairs.values()) {
            if (!stays.has(before.key)) {
                placed.delete(before.key);
            }
        }
        for (const [{ key }, before] of pairs) {
            if (key !== before.key) {
                renamed.set(before.key, key);
            }
            if (key !== before.key || !placed.has(key)) {
                placed.set(key, before.at);
            }
            if (before.size) {
                sizes.set(key, before.size);
            }
        }
        if (!known) {
            back = pairsOf(gone, others.filter(({ key }) => !placed.has(key)));
            back.forEach((before, { key }) => placed.set(key, before.at));
            const still = new Set([...pairs.values(), ...back.values()]);
            const lost = drawn.filter(before => !still.has(before));
            if (lost.length + back.size > 0) {
                goneNow = [...gone.filter(before => !still.has(before)), ...lost].slice(-GONE_AT_MOST);
            }
        }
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
    return { positions: placed, renamed, sizes, nodes: ofNodes, ...(goneNow !== gone && { gone: goneNow }), ...(back.size > 0 && { back: true }) };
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
            && drawn.every((before, n) => saysTheSame(before, groups[n < k ? n : n + size])));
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

/** Whether two groups have one title and hold nodes of the same names. */
function saysTheSame(one: ToldGroup, other: ToldGroup): boolean {
    return one.title === other.title && one.names.length === other.names.length && one.names.every((name, k) => name === other.names[k]);
}

/** A group with what it holds at any depth: the names of the nodes, the groups right in it, and all of it with its title, as one text. */
interface WholeGroup<T> {
    group: T;
    nodes: Set<string>;
    parts: WholeGroup<T>[];
    text: string;
}

/** `groups`, each before those in it, as wholes: those in none of them, and every one. */
function wholesOf<T extends ToldGroup>(groups: readonly T[]): { top: WholeGroup<T>[]; all: WholeGroup<T>[] } {
    const all = groups.map(group => ({ group, nodes: new Set(group.names), parts: [], text: '' }) as WholeGroup<T>);
    const byKey = new Map(all.map(each => [each.group.key, each] as const));
    const top: WholeGroup<T>[] = [];
    all.forEach(each => (byKey.get(each.group.within ?? '')?.parts ?? top).push(each));
    for (const each of [...all].reverse()) {
        each.parts.forEach(({ nodes }) => nodes.forEach(name => each.nodes.add(name)));
        each.text = `[${JSON.stringify([each.group.title, ...each.group.names])}${each.parts.map(({ text }) => text).sort().join('')}]`;
    }
    return { top, all };
}

/**
 * The group each of `groups` was, of `drawn`, where its title and what it
 * holds say so, among those in one group:
 *
 * - drawn the same, as many as there were of it, in their order; of more, or
 *   fewer, the ones the others leave no choice of;
 * - with its title and a node it had, or all the nodes it had, where no other
 *   has;
 * - with its title and its id, what it holds being new.
 *
 * Then those in it. And one that is in another group now, or in none any
 * more, where no other is drawn as it is. Of any other nothing is said.
 */
function pairsOf(drawn: readonly DrawnGroup[], groups: readonly KeyedGroup[]): Map<KeyedGroup, DrawnGroup> {
    type Before = WholeGroup<DrawnGroup>;
    type After = WholeGroup<KeyedGroup>;
    const pairs = new Map<After, Before>();
    const [was, now] = [wholesOf(drawn), wholesOf(groups)];
    const left = new Set(was.all);
    const pair = (after: After, before: Before | undefined): void => {
        if (before && left.delete(before)) {
            pairs.set(after, before);
        }
    };
    const sameAs = <T extends { text: string }>(all: readonly T[], { text }: { text: string }): T[] => all.filter(each => each.text === text);
    const among = (before: readonly Before[], after: readonly After[]): void => {
        let row: Map<After, Before> | undefined;
        for (const each of after) {
            const [alike, were] = [sameAs(after, each), sameAs(before, each)];
            pair(each, alike.length === were.length ? were[alike.indexOf(each)] : (row ??= onlyRow(before, after)).get(each));
        }
        const may = after.filter(each => !pairs.has(each)).map(each => ({ each, ones: before.filter(one => left.has(one) && goesOn(one, each)) }));
        for (const { each, ones } of may) {
            if (ones.length === 1 && may.filter(other => other.ones.includes(ones[0])).length === 1) {
                pair(each, ones[0]);
            }
        }
        for (const each of after.filter(one => !pairs.has(one))) {
            pair(each, before.find(({ group }) => group.key === each.group.key && group.title === each.group.title));
        }
        after.filter(each => pairs.has(each)).forEach(each => among(pairs.get(each)!.parts, each.parts));
    };
    if (drawn.length > 0 && groups.length > 0) {
        among(was.top, now.top);
    }
    for (const each of now.all.filter(({ nodes, parts }) => nodes.size + parts.length > 0)) {
        const [alike, were] = [sameAs(now.all, each), sameAs(was.all, each)];
        if (!pairs.has(each) && alike.length === 1 && were.length === 1 && left.has(were[0])) {
            pair(each, were[0]);
            among(were[0].parts, each.parts);
        }
    }
    return new Map([...pairs].map(([{ group }, before]) => [group, before.group]));
}

/** Whether `after` may be `before` with another node, or another title. */
function goesOn(before: WholeGroup<ToldGroup>, after: WholeGroup<ToldGroup>): boolean {
    const shared = [...after.nodes].filter(name => before.nodes.has(name)).length;
    return shared > 0 && (before.group.title === after.group.title || (shared === before.nodes.size && shared === after.nodes.size));
}

/** The pairs of the longest row of groups drawn the same in `before` and in `after`, where the two ends of the rows find the same one. */
function onlyRow<B extends { text: string }, A extends { text: string }>(before: readonly B[], after: readonly A[]): Map<A, B> {
    const [down, up] = [longestRow(before, after), longestRow([...before].reverse(), [...after].reverse())];
    return new Map([...down].filter(([each, one]) => up.get(each) === one));
}

function longestRow<B extends { text: string }, A extends { text: string }>(before: readonly B[], after: readonly A[]): Map<A, B> {
    const same = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
    for (let i = before.length - 1; i >= 0; i--) {
        for (let k = after.length - 1; k >= 0; k--) {
            same[i][k] = before[i].text === after[k].text ? same[i + 1][k + 1] + 1 : Math.max(same[i + 1][k], same[i][k + 1]);
        }
    }
    const row = new Map<A, B>();
    for (let i = 0, k = 0; i < before.length && k < after.length;) {
        if (before[i].text === after[k].text) {
            row.set(after[k++], before[i++]);
        } else if (same[i + 1][k] >= same[i][k + 1]) {
            i++;
        } else {
            k++;
        }
    }
    return row;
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
