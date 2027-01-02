/**
 * The place of a node an edit is about to write, saved before the producer
 * writes it.
 *
 * The view is drawn again from what the producer wrote, as soon as it has
 * written it, with the places its layout holds then: a place saved after that
 * would come too late, and the node be drawn where it was, or the whole
 * diagram laid out again for a node without one.
 */
import { GEdge, GModelIndex, GNode, type GModelElement, type GModelRoot, type GModelSerializer, type ModelState } from '@eclipse-glsp/server';
import { editsGroups, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramConstants } from '@dialogram/shared';
import { absolutePosition, routeOntoPorts } from '../routing/persisted-edge-routes';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { drawingShown, layoutDrawn, layoutPutBack, sameLayout, type DrawnLayout } from './drawn-layout';
import { drawnGroupsOf, groupPlaceKeyOf, isOfGroup, NEW_GROUP_PLACE_KEY, withGroupsRenamed, type DrawnGroup, type GroupPlaces, type MadeGroup } from './frame-places';
import { groupIdsDrawn, notedGroupIds, type NotedGroupIds } from './group-ids';
import { layoutTargetOf, type LayoutTarget } from './layout-target';
import { awaitedPlaces, awaitPlace, nodeLayoutKeyOf, placesPutBack, type AwaitedPlace, type Point } from './layout-snapshot';
import { drawnNodesOf, nodeUnder, type DrawnNode, type NodesGone } from './nodes-of-one-name';

/** A place saved, which goes with the edit it was saved for. */
export interface RecordedPlace {
    /** The edit was refused, or is undone: the layout as it was for the node. */
    undo(): Promise<void>;
    /** The edit is made again. */
    redo(): Promise<void>;
    /** The producer has written the edit, and calls the group it made `id`. */
    written?(id: string | undefined): void;
}

/** Where the group being made is noted, in the session, until the diagram is drawn from what the producer wrote. */
const MADE_GROUP_KEY = 'dialogram.madeGroup';

/** The group an edit of this view makes, with the groups as they were drawn before it; `written` once the producer has answered. */
interface NotedGroup extends MadeGroup {
    filePath: string;
    networkId: string;
    /** The one they are of. */
    drawing: unknown;
    drawn: DrawnGroup[];
    written: boolean;
}

/**
 * Save `place` (absolute) under `key` in the layout the diagram is drawn
 * from, without the routes `outdated` names by their key: those of edges
 * that no longer end where they were drawn to. Nothing when no place is
 * given, or when that layout places nothing yet (a diagram never saved, a
 * nested view drawn from its fallback): a layout of the one node alone would
 * have every other node placed anew. `node` is the key the view has the node
 * under, where that is another, and `into` that of the group the edit puts it
 * in ('' for the diagram itself).
 */
export async function recordPlace(
    modelState: ModelState,
    layout: LayoutPersistenceService | undefined,
    key: string,
    place: Point | undefined,
    outdated?: ReadonlySet<string>,
    node = key,
    into?: string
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
        // (A layout put back that the view is not drawn from yet has them as they will be.)
        const earlierBack = layoutPutBack(modelState, { filePath, networkId });
        const groups = new Map((earlierBack?.drawing === drawingShown(modelState) ? earlierBack.groups : drawn).flatMap(({ key: of, at }) => at ? [[of, at] as const] : []));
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
        let made: NotedGroup | undefined = key === NEW_GROUP_PLACE_KEY ? { at: to, filePath, networkId, drawing: drawingShown(modelState), drawn, written: false } : undefined;
        const note = (noted: NotedGroup | undefined): void => {
            if (made) {
                modelState.set(MADE_GROUP_KEY, noted);
            }
        };
        // A save of the view as it still is (a node dragged meanwhile) leaves this place.
        const earlier = awaitedPlaces(modelState).get(key);
        const shown = nodeShown(modelState, key, node);
        // (Where an edit not drawn yet has put it, if one has.)
        const from = earlier?.into ?? shown.group;
        const awaits = (place: AwaitedPlace | undefined): void => {
            if (editsGroups(modelState.root)) {
                awaitPlace(modelState, key, place);
            }
        };
        note(made);
        awaits({ at: to, ...shown, into });
        const taken = await change(to);
        // (The layout put back with the source has every place in it. One put back with another edit, written by now, has not this one.)
        const putBack = (): boolean => {
            const back = layoutPutBack(modelState, { filePath, networkId });
            return back !== undefined && back.written === undefined;
        };
        return {
            undo: async () => {
                note(undefined);
                // (Not drawn there yet, as when it is refused: the view shows it where it goes back to.)
                const now = nodeShown(modelState, key, node);
                awaits(now.group === shown.group ? earlier : before && !putBack() ? { at: before, ...now, into: from } : undefined);
                if (!putBack()) {
                    await change(before, taken);
                }
            },
            redo: async () => {
                note(putBack() ? undefined : made);
                const now = nodeShown(modelState, key, node);
                awaits([shown.group, from].includes(now.group) && !putBack() ? { at: to, ...now, into } : undefined);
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

/** The key the view has the node under whose place is saved under `key`, or which was under `node` before, and that of the group it is in; no group where it has no such node. */
function nodeShown(modelState: ModelState, key: string, node: string): Omit<AwaitedPlace, 'at'> {
    const nodes = drawnNodesOf(modelState.root, true);
    const shown = nodeUnder(key, nodes) ?? nodeUnder(node, nodes);
    return { node: shown?.key ?? node, group: shown?.group };
}

/**
 * The model to show: the view's own, but for the nodes whose place waits for
 * a drawing to come. Each is where it was dropped, and the edges at it go
 * there straight, without the turns they took to where it was; the group it
 * goes from stays as it is, and nothing of this is saved. Sent as it still
 * is, the model would take the node back until then.
 */
export function modelToShow(modelState: ModelState, serializer: GModelSerializer): GModelRoot {
    const awaited = new Map([...awaitedPlaces(modelState).values()].map(({ node, at }) => [node, at]));
    if (awaited.size === 0) {
        return modelState.root;
    }
    const root = serializer.createRoot(serializer.createSchema(modelState.root));
    const index = new GModelIndex();
    index.indexRoot(root);
    const moved = new Set<GModelElement>();
    for (const node of index.getAllByClass(GNode)) {
        const at = awaited.get(nodeLayoutKeyOf(node) ?? '');
        const now = absolutePosition(node);
        if (at && (at.x !== now.x || at.y !== now.y)) {
            node.position = { x: node.position.x + at.x - now.x, y: node.position.y + at.y - now.y };
            moved.add(node);
        }
    }
    for (const edge of index.getAllByClass(GEdge)) {
        const route = edge.routingPoints ?? [];
        if (route.length > 1 && [edge.sourceId, edge.targetId].some(id => moved.has(index.find(id)?.parent as GModelElement))) {
            edge.routingPoints = routeOntoPorts(index, edge, [route[0], route[route.length - 1]], [true, true]);
        }
    }
    return root;
}

/**
 * The view of the layout `target` has just been drawn anew, with `places`. A
 * place waits no more once the view is drawn from what the edit wrote, or from
 * a later text (`placesAwaited`), and none waits in a view without a layout.
 */
export function endAwaitedPlaces(modelState: ModelState, target: LayoutTarget, places: GroupPlaces | undefined): void {
    placesPutBack(modelState, undefined);
    for (const key of awaitedPlaces(modelState).keys()) {
        if (key === NEW_GROUP_PLACE_KEY ? modelState.get(MADE_GROUP_KEY) === undefined : !places || places.waited?.has(key)) {
            awaitPlace(modelState, key, undefined);
        }
    }
    modelState.set(NODES_GONE_KEY, { ...target, nodes: places?.gone ?? new Map() } satisfies NotedGone);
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
    /** Whether this view was shown. */
    shown: boolean;
    made?: NotedGroup;
    noted?: NotedGroupIds;
    putBack?: DrawnLayout;
    /** The nodes as the view shows them, and whether it was drawn since the groups were noted, with the ids they have now. */
    nodes: DrawnNode[];
    sameIds: boolean;
    /** The nodes that were gone by then, and the places saved for what the view is drawn from next. */
    gone?: NodesGone;
    awaited?: ReadonlyMap<string, AwaitedPlace>;
}

/** Where the nodes are noted that are drawn no more, with the layout that has their places still. */
const NODES_GONE_KEY = 'dialogram.nodesGone';

interface NotedGone extends LayoutTarget {
    nodes: NodesGone;
}

export function groupsBefore(modelState: ModelState | undefined, filePath: string, networkId: string, kept = false): GroupsBefore {
    const last = modelState?.get(MADE_GROUP_KEY) as NotedGroup | undefined;
    const made = last?.filePath === filePath && last.networkId === networkId ? last : undefined;
    const noted = notedGroupIds(modelState, { filePath, networkId });
    const putBack = layoutPutBack(modelState, { filePath, networkId });
    const shown = (modelState?.get(WORKFLOW_NETWORK_MODEL_KEY) as { layoutTarget?: { filePath: string; networkId: string } } | undefined)?.layoutTarget;
    const root = shown?.filePath === filePath && shown.networkId === networkId ? modelState?.root : undefined;
    const waits = root && modelState && { awaited: awaitedPlaces(modelState) };
    if (kept) {
        return { drawn: drawnGroupsOf(root), shown: root !== undefined, nodes: drawnNodesOf(root), sameIds: true, ...waits };
    }
    const [since, drawing] = [made ?? noted, drawingShown(modelState)];
    // (Of a drawing still shown, where they are by now: a kept one can be dragged in.)
    const drawn = since && since.drawing !== drawing ? since.drawn : drawnGroupsOf(root);
    const gone = modelState?.get(NODES_GONE_KEY) as NotedGone | undefined;
    return {
        drawn, shown: root !== undefined, nodes: drawnNodesOf(root, true), sameIds: noted !== undefined && noted.drawing !== drawing,
        ...waits, ...(root && gone && sameLayout(gone, { filePath, networkId }) && { gone: gone.nodes }),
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
    const { made, noted, putBack } = before;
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
    if (!made && !noted?.written && places.renamed.size === 0 && !places.nodes?.size && !places.back) {
        return;
    }
    const now = await layout.loadLayout(filePath, networkId);
    if (now) {
        [...now.keys()].filter(key => isOfGroup(key) && !places.positions.has(key)).forEach(key => now.delete(key));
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
