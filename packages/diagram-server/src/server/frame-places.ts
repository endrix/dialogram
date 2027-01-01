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
 * What a group holds has places of its own, kept under the nodes' names. So
 * such a group goes round its members wherever its own place is missing or is
 * not one that could hold them, and the new one goes where the palette was
 * clicked. Any other group is left as it is.
 */
import type { GModelElement } from '@eclipse-glsp/server';
import { takesNodes, WorkflowDiagramConstants } from '@dialogram/shared';
import { absolutePosition, groupPadding } from './group-geometry';
import { isMovableNode, nodeLayoutKeyOf, type Point } from './layout-snapshot';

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

/** Where the groups of the drawing `root` that take nodes are drawn (absolute), by layout key. */
export function groupPlacesOf(root: GModelElement | undefined): Map<string, Point> {
    const places = new Map<string, Point>();
    const visit = (element: GModelElement): void => {
        const key = takesNodes(element) && (element as { position?: Point }).position ? nodeLayoutKeyOf(element) : undefined;
        if (key !== undefined) {
            places.set(key, absolutePosition(element));
        }
        (element.children ?? []).forEach(visit);
    };
    if (root) {
        visit(root);
    }
    return places;
}

/**
 * `positions` (absolute, by layout key) with a place for each group of
 * `graph` that takes nodes, as said above. Returns `positions` itself when
 * there is nothing to do.
 */
export function withGroupPlaces(graph: unknown, positions: Map<string, Point>): Map<string, Point> {
    const clicked = positions.get(NEW_GROUP_PLACE_KEY);
    const groups: GModelElement[] = [];
    const collect = (element: GModelElement): void => {
        (element.children ?? []).forEach(collect);
        if (takesNodes(element)) {
            groups.push(element);
        }
    };
    collect(graph as GModelElement);
    if (groups.length === 0 && !clicked) {
        return positions;
    }
    const placed = new Map(positions);
    placed.delete(NEW_GROUP_PLACE_KEY);
    const keyed = groups.flatMap(group => {
        const key = nodeLayoutKeyOf(group);
        return key === undefined ? [] : [{ group, key, members: (group.children ?? []).filter(isMovableNode) }];
    });
    // The one just made holds nothing. Where the producer numbers its groups
    // it may have the id of another, and the last of them none.
    const renumbered = keyed.some(({ key, members }) => members.length > 0 && !positions.has(key));
    const empty = keyed.filter(({ members }) => members.length === 0);
    const made = clicked ? empty.find(({ key }) => !positions.has(key)) ?? (renumbered && empty.length === 1 ? empty[0] : undefined) : undefined;
    if (made) {
        placed.set(made.key, clicked!);
    }
    // Innermost first: a group in a group is one of its members.
    for (const { group, key, members } of keyed) {
        const inside = members.flatMap(member => placed.get(nodeLayoutKeyOf(member) ?? '') ?? []);
        if (inside.length === 0) {
            continue;
        }
        const least = corner(group);
        const first = { x: Math.min(...inside.map(at => at.x)), y: Math.min(...inside.map(at => at.y)) };
        const own = placed.get(key);
        if (!own || renumbered || own.x > first.x || own.y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX > first.y) {
            placed.set(key, { x: first.x - least.x, y: first.y - least.y });
        }
    }
    return placed;
}
