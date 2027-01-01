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
import { groupPlacesOf, NEW_GROUP_PLACE_KEY } from './frame-places';
import { layoutTargetOf } from './layout-target';
import type { Point } from './layout-snapshot';

/** A place saved, which goes with the edit it was saved for. */
export interface RecordedPlace {
    /** The edit was refused, or is undone: the layout as it was for the node. */
    undo(): Promise<void>;
    /** The edit is made again. */
    redo(): Promise<void>;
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
        const groups = groupPlacesOf(modelState.root);
        const to = groups.size > 0 ? offTheOthers(place, key, new Map([...positions, ...groups])) : place;
        const change = async (at: Point | undefined, back?: ReadonlyMap<string, Point[]>): Promise<Map<string, Point[]>> => {
            const taken = new Map<string, Point[]>();
            const now = await layout.loadLayout(filePath, networkId);
            if (!now) {
                return taken;
            }
            now.delete(NEW_GROUP_PLACE_KEY);
            groupPlacesOf(modelState.root).forEach((_at, group) => now.delete(group));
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
        const taken = await change(to);
        return {
            undo: async () => void await change(before, taken),
            redo: async () => void await change(to)
        };
    } catch {
        // The edit is still made; the diagram places the node as before.
        return undefined;
    }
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
