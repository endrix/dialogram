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
import { WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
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
    outdated?: (routeKey: string) => boolean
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
        const change = (to: Point | undefined, back?: ReadonlyMap<string, Point[]>): Promise<Map<string, Point[]>> =>
            write(layout, { filePath, networkId }, { key, place: to, outdated, back, groups: groupPlacesOf(modelState.root) });
        const taken = await change(place);
        return {
            undo: async () => void await change(before, taken),
            redo: async () => void await change(place)
        };
    } catch {
        // The edit is still made; the diagram places the node as before.
        return undefined;
    }
}

interface Change {
    key: string;
    /** The place to put under `key`; none takes it out. */
    place: Point | undefined;
    /** The routes to take out, and those to put back in their place. */
    outdated?: (routeKey: string) => boolean;
    back?: ReadonlyMap<string, Point[]>;
    /** The places the groups that take nodes are drawn at. */
    groups: ReadonlyMap<string, Point>;
}

/** Write `change` into the layout as it is now; the routes taken out. */
async function write(layout: LayoutPersistenceService, target: { filePath: string; networkId: string }, change: Change): Promise<Map<string, Point[]>> {
    const taken = new Map<string, Point[]>();
    const now = await layout.loadLayout(target.filePath, target.networkId);
    if (!now) {
        return taken;
    }
    // A group an edit made has the place the drawing gave it, which nothing
    // has saved yet: it is saved here, before the next one is made.
    if (change.groups.size > 0) {
        now.delete(NEW_GROUP_PLACE_KEY);
        change.groups.forEach((at, key) => now.has(key) || now.set(key, { ...at }));
    }
    if (change.place) {
        now.set(change.key, { x: change.place.x, y: change.place.y });
    } else {
        now.delete(change.key);
    }
    // With the routes of a save still waiting, which this one replaces.
    const routes = await layout.loadEdgeRoutes(target.filePath, target.networkId);
    if (change.outdated && routes) {
        for (const [routeKey, points] of [...routes]) {
            if (change.outdated(routeKey)) {
                taken.set(routeKey, points);
                routes.delete(routeKey);
            }
        }
        change.back?.forEach((points, routeKey) => routes.set(routeKey, points));
    }
    await layout.saveLayoutImmediate(target.filePath, target.networkId, now, routes);
    return taken;
}
