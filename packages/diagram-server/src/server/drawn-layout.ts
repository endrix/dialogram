/**
 * The layout of a view as it was drawn before an edit of its source, and as
 * it is drawn after it, kept with the edit for its undo and its redo.
 *
 * An edit that puts something in a group makes the group grow, and what was
 * under or beside it goes aside. All of that is saved in the layout file, and
 * none of it is in the source: the source put back alone, every frame kept
 * the size and the place the edit had given it, and the edit made again
 * pushed once more what was pushed already. So the layout goes back with the
 * source, and comes again with it, the routes of the edges included.
 *
 * It is written before the source is, since the view is drawn again as soon
 * as the source is written, and noted in the session until that drawing. For
 * the drawings whose producer edits its groups (`editsGroups`); the layout of
 * any other is left as it is.
 */
import type { ModelState } from '@eclipse-glsp/server';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY, WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { drawnGroupsOf, NEW_GROUP_PLACE_KEY, withGroupsRenamed, type DrawnGroup } from './frame-places';
import { collectEdgeRoutes, collectNodePositions, oneMoreWritten, placesPutBack, type LayoutPersistenceMeta, type Point } from './layout-snapshot';
import { layoutTargetOf, type LayoutTarget } from './layout-target';
import { saysNameAndGroup } from './nodes-of-one-name';

/** Where the last drawing of a graph kept on screen is noted, with the one it is the same as. */
const DRAWN_AGAIN_KEY = 'dialogram.drawnAgain';

/**
 * The drawing the view shows, by which the notes of an edit tell whether the
 * view has been drawn since: the model its load made, which stays while its
 * elements are moved (a move that is recorded makes another root of them). A
 * graph kept while its source does not build (stale-graph.ts) is the drawing
 * before it, made again: nothing is new in it.
 */
export function drawingShown(modelState: ModelState | undefined): unknown {
    const model = modelState?.get(WORKFLOW_NETWORK_MODEL_KEY);
    const again = modelState?.get(DRAWN_AGAIN_KEY) as { model: unknown; of: unknown } | undefined;
    return again && again.model === model ? again.of : model;
}

/** `model`, about to be shown, is the drawing shown now, made again. */
export function drawnAgain(modelState: ModelState, model: unknown): void {
    modelState.set(DRAWN_AGAIN_KEY, { model, of: drawingShown(modelState) ?? model });
}

/** The layout `target` as the view showed it in `drawing`: absolute places and routes, by the keys a layout file has them under. */
export interface DrawnLayout extends LayoutTarget {
    drawing: unknown;
    groups: DrawnGroup[];
    positions: ReadonlyMap<string, Point>;
    routes: ReadonlyMap<string, Point[]>;
    /** Of one put back: the new ids of groups noted then (group-ids.ts), and which of the edits written it came with. */
    ids?: ReadonlyMap<string, string>;
    written?: number;
}

export function sameLayout(one: LayoutTarget, other: LayoutTarget | undefined): boolean {
    return one.filePath === other?.filePath && one.networkId === other.networkId;
}

/** The layout put back, until the view is drawn from it; `drawing` the one it was put back under. */
const PUT_BACK_KEY = 'dialogram.layoutPutBack';

/** The layout put back in the file of `target`, which the view has not been drawn from yet. */
export function layoutPutBack(modelState: ModelState | undefined, target: LayoutTarget | undefined): DrawnLayout | undefined {
    const back = modelState?.get(PUT_BACK_KEY) as DrawnLayout | undefined;
    return back && sameLayout(back, target) ? back : undefined;
}

/** The source that goes with the layout put back is written. */
export function layoutWritten(modelState: ModelState | undefined): void {
    const back = modelState?.get(PUT_BACK_KEY) as DrawnLayout | undefined;
    if (back && back.written === undefined) {
        back.written = oneMoreWritten(modelState!);
    }
}

/** The view was drawn from `back`, or from a text that has other groups than it. */
export function layoutDrawn(modelState: ModelState, back: DrawnLayout | undefined): void {
    if (back && modelState.get(PUT_BACK_KEY) === back) {
        modelState.set(PUT_BACK_KEY, undefined);
    }
}

/** The layout of the view shown, as it is; nothing for one still waiting for a place for some of its nodes. */
export function drawnLayoutOf(modelState: ModelState | undefined): DrawnLayout | undefined {
    const shown = modelState?.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
    const root = modelState?.root;
    if (!modelState || !shown || !root) {
        return undefined;
    }
    const target = layoutTargetOf(shown);
    const back = layoutPutBack(modelState, target);
    const drawing = drawingShown(modelState);
    if (back?.drawing === drawing) {
        // (Not drawn yet: what the view shows is the layout before it.)
        return back;
    }
    const meta = modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as LayoutPersistenceMeta | undefined;
    const placed = meta?.didInitialLayout === true || (meta?.hasPersistedLayout === true && (meta.unpositionedNodeCount ?? 0) === 0);
    return placed
        ? { ...target, drawing, groups: drawnGroupsOf(root), positions: collectNodePositions(root), routes: new Map(collectEdgeRoutes(root)) }
        : undefined;
}

/**
 * Save `back`, in the place of the layout the view shows (`now`), and note it
 * for the next drawing. What the file keeps of elements that are not drawn
 * stays, under the new keys (`ids`) of the groups it is at. Answers what to
 * call where the source could not be put back; nothing where the view has no
 * layout of its own, and its drawings are made from another's each time.
 */
export async function putBackLayout(
    modelState: ModelState, layout: LayoutPersistenceService, back: DrawnLayout, now: DrawnLayout, ids: ReadonlyMap<string, string>
): Promise<(() => Promise<void>) | undefined> {
    const { filePath, networkId } = back;
    const places = await layout.loadLayout(filePath, networkId);
    if (!places || places.size === 0) {
        return undefined;
    }
    const routes = await layout.loadEdgeRoutes(filePath, networkId);
    const before = modelState.get(PUT_BACK_KEY);
    const left = <T>(saved: ReadonlyMap<string, T> | undefined, drawn: ReadonlyMap<string, T>): Map<string, T> =>
        new Map([...saved ?? []].filter(([key]) => !drawn.has(key)));
    modelState.set(PUT_BACK_KEY, { ...back, drawing: now.drawing });
    // What is saved of the view before it is drawn from this layout leaves the places it puts back.
    const seen = collectNodePositions(modelState.root);
    placesPutBack(modelState, new Map([...back.positions].filter(([key, at]) => {
        const shown = seen.get(key);
        return shown !== undefined && (shown.x !== at.x || shown.y !== at.y);
    })));
    await layout.saveLayoutImmediate(filePath, networkId,
        new Map([...[...left(places, now.positions)].filter(([key]) => key !== NEW_GROUP_PLACE_KEY && !saysNameAndGroup(key)), ...back.positions]),
        new Map([...withGroupsRenamed(left(routes, now.routes), ids), ...back.routes]));
    return async () => {
        modelState.set(PUT_BACK_KEY, before);
        placesPutBack(modelState, undefined);
        await layout.saveLayoutImmediate(filePath, networkId, places, routes ?? new Map());
    };
}
