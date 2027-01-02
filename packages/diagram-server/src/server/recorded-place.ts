/**
 * The place of a node an edit is about to write, saved before the producer
 * writes it.
 *
 * The view is drawn again from what the producer wrote, as soon as it has
 * written it, with the places its layout holds then: a place saved after that
 * would come too late, and the node be drawn where it was, or the whole
 * diagram laid out again for a node without one.
 */
import type { ModelState } from '@eclipse-glsp/server';
import { WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramConstants } from '@dialogram/shared';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { drawingShown, layoutDrawn, layoutPutBack, type DrawnLayout } from './drawn-layout';
import { drawnGroupsOf, groupPlaceKeyOf, NEW_GROUP_PLACE_KEY, withGroupsRenamed, type DrawnGroup, type GroupPlaces, type MadeGroup } from './frame-places';
import { groupIdsDrawn, notedGroupIds, type NotedGroupIds } from './group-ids';
import { layoutTargetOf, type LayoutTarget } from './layout-target';
import type { Point } from './layout-snapshot';
import { drawnNodesOf, type DrawnNode } from './nodes-of-one-name';

/** A place saved, which goes with the edit it was saved for. */
export interface RecordedPlace {
    /** The edit was refused, or is undone: the layout as it was for the node. */
    undo(): Promise<void>;
    /** The edit is made again. */
    redo(): Promise<void>;
    /** The producer has written the edit, and calls the group it made `id`. */
    written?(id: string | undefined): void;
}

/** Where the groups that are gone from the source are remembered, for the session (`GroupPlaces.gone`). */
const GONE_GROUPS_KEY = 'dialogram.goneGroups';

interface GoneGroups extends LayoutTarget {
    groups: readonly DrawnGroup[];
}

/** Where the group being made is noted, in the session, until the diagram is drawn from what the producer wrote. */
const MADE_GROUP_KEY = 'dialogram.madeGroup';

/** The group an edit of this view makes, with the groups as they were drawn before it; `written` once the producer has answered. */
interface NotedGroup extends MadeGroup {
    filePath: string;
    networkId: string;
    /** The drawing they are of. */
    root: unknown;
    drawn: DrawnGroup[];
    written: boolean;
}

/**
 * Save `place` (absolute) under `key` in the layout the diagram is drawn
 * from, without the routes `outdated` names by their key: those of edges
 * that no longer end where they were drawn to. Nothing when no place is
 * given, or when that layout places nothing yet (a diagram never saved, a
 * nested view drawn from its fallback): a layout of the one node alone would
 * have every other node placed anew.
 */
export async function recordPlace(
    modelState: ModelState,
    layout: LayoutPersistenceService | undefined,
    key: string,
    place: Point | undefined,
    outdated?: ReadonlySet<string>
): Promise<RecordedPlace | undefined> {
    if (!layout || !place || !Number.isFinite(place.x) || !Number.isFinite(place.y)) {
        return undefined;
    }
    const diagramModel = modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
    if (!diagramModel) {
        return undefined;
    }
    try {
        const { filePath, networkId } = layoutTargetOf(diagramModel);
        const positions = await layout.loadLayout(filePath, networkId);
        if (!positions || positions.size === 0) {
            return undefined;
        }
        // The place given wins over one left by a node of that name made,
        // undone or deleted before.
        const before = positions.get(key);
        // The groups as they are drawn, which an edit that made one has not
        // saved. Undone, they are there again, whatever ids they have now.
        const drawn = drawnGroupsOf(modelState.root);
        const groups = new Map(drawn.map(group => [group.key, group.at] as const));
        const to = groups.size > 0 ? offTheOthers(place, key, new Map([...positions, ...groups])) : place;
        const change = async (at: Point | undefined, back?: ReadonlyMap<string, Point[]>): Promise<Map<string, Point[]>> => {
            const taken = new Map<string, Point[]>();
            const now = await layout.loadLayout(filePath, networkId);
            if (!now) {
                return taken;
            }
            now.delete(NEW_GROUP_PLACE_KEY);
            drawnGroupsOf(modelState.root).forEach(group => now.delete(group.key));
            groups.forEach((where, group) => now.set(group, where));
            if (at) {
                now.set(key, { x: at.x, y: at.y });
            } else {
                now.delete(key);
            }
            // With the routes of a save still waiting, which this one replaces.
            const routes = await layout.loadEdgeRoutes(filePath, networkId);
            for (const routeKey of outdated ?? []) {
                const points = routes?.get(routeKey);
                if (points) {
                    taken.set(routeKey, points);
                    routes!.delete(routeKey);
                }
            }
            back?.forEach((points, routeKey) => routes?.set(routeKey, points));
            await layout.saveLayoutImmediate(filePath, networkId, now, routes);
            return taken;
        };
        // Of a group being made the id is known only from the answer.
        let made: NotedGroup | undefined = key === NEW_GROUP_PLACE_KEY ? { at: to, filePath, networkId, root: drawingShown(modelState), drawn, written: false } : undefined;
        const note = (noted: NotedGroup | undefined): void => {
            if (made) {
                modelState.set(MADE_GROUP_KEY, noted);
            }
        };
        note(made);
        const taken = await change(to);
        // (The layout put back with the source has every place in it.)
        const putBack = (): boolean => layoutPutBack(modelState, { filePath, networkId }) !== undefined;
        return {
            undo: async () => {
                note(undefined);
                if (!putBack()) {
                    await change(before, taken);
                }
            },
            redo: async () => {
                note(putBack() ? undefined : made);
                if (!putBack()) {
                    await change(to);
                }
            },
            written: id => {
                if (made) {
                    made = { ...made, written: true, ...(id !== undefined ? { key: groupPlaceKeyOf(id) } : {}) };
                    note(made);
                }
            }
        };
    } catch {
        // The edit is still made; the diagram places the node as before.
        return undefined;
    }
}

/**
 * The groups a view about to be drawn again had, the one an edit has made
 * since, and what is known of their new ids (`withGroupPlaces`); or the whole
 * layout put back with an edit undone or made again, which says it all.
 *
 * For a graph that is `kept`, drawn again while its source does not build,
 * only the groups it has: the rest is of the source as it is now, and waits
 * for the next drawing that is made from it.
 */
export interface GroupsBefore {
    drawn: DrawnGroup[];
    made?: NotedGroup;
    noted?: NotedGroupIds;
    putBack?: DrawnLayout;
    /** The nodes as the view shows them, and whether it was drawn since the groups were noted, with the ids they have now. */
    nodes: DrawnNode[];
    sameIds: boolean;
    /** Those of earlier drawings that are gone. */
    gone: readonly DrawnGroup[];
}

export function groupsBefore(modelState: ModelState | undefined, filePath: string, networkId: string, kept = false): GroupsBefore {
    const last = modelState?.get(MADE_GROUP_KEY) as NotedGroup | undefined;
    const made = last?.filePath === filePath && last.networkId === networkId ? last : undefined;
    const noted = notedGroupIds(modelState, { filePath, networkId });
    const putBack = layoutPutBack(modelState, { filePath, networkId });
    const shown = (modelState?.get(WORKFLOW_NETWORK_MODEL_KEY) as { layoutTarget?: { filePath: string; networkId: string } } | undefined)?.layoutTarget;
    const root = shown?.filePath === filePath && shown.networkId === networkId ? modelState?.root : undefined;
    if (kept) {
        return { drawn: drawnGroupsOf(root), nodes: drawnNodesOf(root), sameIds: true, gone: [] };
    }
    const [since, drawing] = [made ?? noted, drawingShown(modelState)];
    // (Of a drawing still shown, where they are by now: a kept one can be dragged in.)
    const drawn = since && since.root !== drawing ? since.drawn : drawnGroupsOf(root);
    const remembered = modelState?.get(GONE_GROUPS_KEY) as GoneGroups | undefined;
    const gone = remembered?.filePath === filePath && remembered.networkId === networkId ? remembered.groups : [];
    return {
        drawn, gone, nodes: drawnNodesOf(root), sameIds: noted !== undefined && noted.root !== drawing,
        ...(made && { made }), ...(noted && { noted }), ...(putBack && { putBack })
    };
}

/**
 * Save the groups of `places` under the ids they have now, and the nodes under
 * the keys they have, where the producer changed them, or answered with that
 * of one it made: a place saved under an id another group has now would be
 * that group's at the next opening. Before the answer nothing is saved: which
 * group was made is not known for sure.
 */
export async function recordGroupPlaces(
    modelState: ModelState,
    layout: LayoutPersistenceService,
    filePath: string,
    networkId: string,
    places: GroupPlaces,
    before: GroupsBefore
): Promise<void> {
    const { drawn, made, noted, putBack } = before;
    if (putBack) {
        // (A drawing of what the source was before it was put back is not from it.)
        if (places.asPutBack) {
            layoutDrawn(modelState, putBack);
            groupIdsDrawn(modelState, noted);
        }
        return;
    }
    // (Answered while this was drawn, with no id changed: nothing is noted now.)
    const waits = noted?.written === false && notedGroupIds(modelState, { filePath, networkId }) !== undefined;
    if (made?.written === false || waits) {
        return;
    }
    if (places.gone) {
        modelState.set(GONE_GROUPS_KEY, { filePath, networkId, groups: places.gone } satisfies GoneGroups);
    }
    if (!made && !noted?.written && places.renamed.size === 0 && !places.nodes?.size && !places.back) {
        return;
    }
    const now = await layout.loadLayout(filePath, networkId);
    if (now) {
        now.delete(NEW_GROUP_PLACE_KEY);
        drawn.forEach(({ key }) => now.delete(key));
        for (const [key, at] of places.positions) {
            if (key.startsWith(NEW_GROUP_PLACE_KEY)) {
                now.set(key, at);
            }
        }
        places.nodes?.forEach((at, key) => at ? now.set(key, at) : now.delete(key));
        const routes = await layout.loadEdgeRoutes(filePath, networkId);
        await layout.saveLayoutImmediate(filePath, networkId, now, routes && withGroupsRenamed(routes, places.renamed));
    }
    if (made && modelState.get(MADE_GROUP_KEY) === made) {
        modelState.set(MADE_GROUP_KEY, undefined);
    }
    groupIdsDrawn(modelState, noted);
}

/**
 * `place`, a little lower and to the right for each other element that is
 * there already. Two nodes dropped over a group's title are put at one place,
 * under it, and a layout with two elements at one place is not used: the
 * whole diagram would be laid out again.
 */
function offTheOthers(place: Point, key: string, others: ReadonlyMap<string, Point>): Point {
    const taken = new Set([...others].filter(([other]) => other !== key).map(([, at]) => `${at.x},${at.y}`));
    let at = place;
    while (taken.has(`${at.x},${at.y}`)) {
        at = { x: at.x + WorkflowDiagramConstants.GROUP_PADDING_PX, y: at.y + WorkflowDiagramConstants.GROUP_PADDING_PX };
    }
    return at;
}
