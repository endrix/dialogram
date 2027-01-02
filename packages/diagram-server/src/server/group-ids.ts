/**
 * The groups whose ids an edit changed, where the producer's answer says so
 * (`groupIdsOf`): noted in the session from the answer until the diagram is
 * drawn from what was written, and again at the edit's undo and redo, so that
 * what the view keeps under a group's id goes to its new one.
 *
 * The file is on disk before the answer comes, so the diagram may be drawn
 * from it first. The groups are noted as they were drawn before the producer
 * was asked, and nothing is saved under their ids until it has answered.
 */
import type { ModelState } from '@eclipse-glsp/server';
import { drawnRevisionsOf, groupIdsOf, WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { drawingShown, drawnLayoutOf, layoutPutBack, type DrawnLayout } from './drawn-layout';
import { drawnGroupsOf, groupPlaceKeyOf, NEW_GROUP_PLACE_KEY, withGroupsRenamed, type DrawnGroup } from './frame-places';
import { awaitedPlaces, oneMoreWritten } from './layout-snapshot';
import { layoutTargetOf, type LayoutTarget } from './layout-target';

/** The new key of each group whose key has changed, by the one it had; keys as a layout file has them. */
export type GroupIds = ReadonlyMap<string, string>;

const NONE: GroupIds = new Map();
/** The groups of the view shown, until it is drawn again. */
const NOTED_KEY = 'dialogram.groupIds';
/** What the edit being made has changed so far, for its undo. */
const EDIT_KEY = 'dialogram.groupsOfTheEdit';

/** What an edit changes of the groups: their ids, and the layout as it was drawn before it (drawn-layout.ts). */
export interface EditOfGroups {
    ids: GroupIds;
    before?: DrawnLayout;
    /** What `before` is to be where the view waited for a drawing as the edit began (`layoutToCome`); in it, none where that is not known. */
    toCome?: { layout?: DrawnLayout };
}

/** The drawing an edit was written under: until the view is drawn again, it says nothing of what the next edit finds. */
const WRITTEN_UNDER_KEY = 'dialogram.editWrittenUnder';

/** The groups of one view as they were drawn, and what has become of their ids since; `written` once the producer has answered, and then which of the edits written it was. */
export interface NotedGroupIds extends LayoutTarget {
    edit?: number;
    /** The one they were noted from. */
    drawing: unknown;
    drawn: DrawnGroup[];
    ids: GroupIds;
    written: boolean;
}

/** `first`, then `then`, as one change. */
export function idsAfter(first: GroupIds, then: GroupIds): GroupIds {
    const now = new Set(first.values());
    return new Map([
        ...[...first].map(([was, is]) => [was, then.get(is) ?? is] as const),
        ...[...then].filter(([was]) => !first.has(was) && !now.has(was))
    ].filter(([was, is]) => was !== is));
}

/** What the undo of an edit that changed `ids` changes. */
export function idsUndone(ids: GroupIds): GroupIds {
    return new Map([...ids].map(([was, is]) => [is, was]));
}

function shownIn(modelState: ModelState | undefined): LayoutTarget | undefined {
    const shown = modelState?.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
    return shown && layoutTargetOf(shown);
}

/** What is noted of the groups of the view whose layout is `target`. */
export function notedGroupIds(modelState: ModelState | undefined, target: LayoutTarget | undefined): NotedGroupIds | undefined {
    const noted = modelState?.get(NOTED_KEY) as NotedGroupIds | undefined;
    return noted && noted.filePath === target?.filePath && noted.networkId === target.networkId ? noted : undefined;
}

/** The new ids of the groups of the view shown, of which it is not drawn yet. */
export function idsToCome(modelState: ModelState): GroupIds {
    const noted = notedGroupIds(modelState, shownIn(modelState));
    return noted?.drawing === drawingShown(modelState) ? noted!.ids : NONE;
}

/** The view was drawn with what `noted` says: no more to be done for it. */
export function groupIdsDrawn(modelState: ModelState, noted: NotedGroupIds | undefined): void {
    if (noted && modelState.get(NOTED_KEY) === noted) {
        modelState.set(NOTED_KEY, undefined);
    }
}

/**
 * The layout the next drawing is made from, where the view waits for one: an
 * edit was written since it was drawn, a node waits for its place, or a layout
 * was put back. It is the file's, which each of them has changed, with the
 * groups the view has. Nothing where the view waits for none; and a layout of
 * none where the groups of that drawing are not known: one was made, or has
 * another id, or the producer does not say which version it draws, by which a
 * layout of other groups would be known (source-model-storage.ts).
 */
export async function layoutToCome(modelState: ModelState | undefined, layout: LayoutPersistenceService | undefined): Promise<EditOfGroups['toCome']> {
    const target = shownIn(modelState);
    const shown = modelState && drawnLayoutOf(modelState);
    if (!modelState || !layout || !target || !shown || shown.groups.length === 0) {
        return undefined;
    }
    const isBack = shown === layoutPutBack(modelState, target);
    const waiting = awaitedPlaces(modelState);
    const written = modelState.get(WRITTEN_UNDER_KEY) === drawingShown(modelState);
    if (!isBack && !written && waiting.size === 0) {
        return undefined;
    }
    const [ids, known] = [notedGroupIds(modelState, target)?.ids ?? NONE, (isBack && shown.ids) || NONE];
    const sameGroups = !waiting.has(NEW_GROUP_PLACE_KEY) && ids.size === known.size && [...ids].every(([was, is]) => known.get(was) === is);
    const places = sameGroups && (!written || drawnRevisionsOf(modelState.root)) ? await layout.loadLayout(target.filePath, target.networkId) : undefined;
    return places ? {
        layout: {
            ...shown, positions: places, routes: await layout.loadEdgeRoutes(target.filePath, target.networkId) ?? new Map(),
            groups: shown.groups.map(group => ({ ...group, at: places.get(group.key) ?? group.at }))
        }
    } : {};
}

/** The edit about to be made finds the view waiting for a drawing from `toCome`. */
export function noteLayoutToCome(modelState: ModelState | undefined, toCome: EditOfGroups['toCome']): void {
    if (modelState && toCome) {
        modelState.set(EDIT_KEY, { ids: NONE, toCome } satisfies EditOfGroups);
    }
}

/**
 * The producer is about to be asked for an edit. Answers what to call with
 * its answer, or with none for an edit it refused.
 */
export function groupsBeforeAnEdit(modelState: ModelState | undefined): (answer?: unknown) => void {
    const target = shownIn(modelState);
    const drawing = drawingShown(modelState);
    const drawn = target ? drawnGroupsOf(modelState?.root) : [];
    if (!modelState || !target || drawn.length === 0) {
        return () => undefined;
    }
    const edit = takeEditOfGroups(modelState);
    // (Of an edit of several steps, as the first of them found it.)
    const before = 'before' in edit ? edit.before : edit.toCome ? edit.toCome.layout
        : modelState.get(WRITTEN_UNDER_KEY) === drawing ? undefined : drawnLayoutOf(modelState);
    modelState.set(EDIT_KEY, { ...edit, before });
    const asked: NotedGroupIds = { ...(notedGroupIds(modelState, target) ?? { ...target, drawing, drawn, ids: NONE }), written: false };
    modelState.set(NOTED_KEY, asked);
    return answer => {
        if (answer !== undefined) {
            modelState.set(WRITTEN_UNDER_KEY, drawing);
        }
        const changed = new Map([...groupIdsOf(answer).renamed].map(([was, is]) => [groupPlaceKeyOf(was), groupPlaceKeyOf(is)] as const));
        const ids = idsAfter(asked.ids, changed);
        // A drawing made meanwhile has saved nothing: the next one does.
        modelState.set(NOTED_KEY, ids.size > 0 || drawingShown(modelState) !== drawing ? { ...asked, ids, written: true, edit: oneMoreWritten(modelState) } : undefined);
        const so = takeEditOfGroups(modelState);
        modelState.set(EDIT_KEY, { ...so, ids: idsAfter(so.ids, changed) });
    };
}

/** What the edit just made has changed; from here on, another's. */
export function takeEditOfGroups(modelState: ModelState | undefined): EditOfGroups {
    const edit = modelState?.get(EDIT_KEY) as EditOfGroups | undefined;
    if (edit) {
        modelState!.set(EDIT_KEY, undefined);
    }
    return edit ?? { ids: NONE };
}

/** An edit made before is undone or made again, and changes `ids`. */
export function noteGroupIds(modelState: ModelState | undefined, ids: GroupIds): void {
    const target = shownIn(modelState);
    if (!modelState || !target || ids.size === 0) {
        return;
    }
    const noted = notedGroupIds(modelState, target) ?? { ...target, drawing: drawingShown(modelState), drawn: drawnGroupsOf(modelState.root), ids: NONE };
    const all = idsAfter(noted.ids, ids);
    modelState.set(NOTED_KEY, all.size > 0 ? { ...noted, ids: all, written: true, edit: undefined } : undefined);
}

/** Save the groups of the layout `target`, which is not the one shown, under their new ids: their places, and the routes at their frames. */
export async function renameGroupsIn(layout: LayoutPersistenceService, { filePath, networkId }: LayoutTarget, ids: GroupIds): Promise<void> {
    const places = await layout.loadLayout(filePath, networkId);
    if (!places || ![...places.keys()].some(key => ids.has(key))) {
        return;
    }
    // All at once: the new id of one is often the old one of the next.
    const gone = new Set([...ids.keys(), ...ids.values()]);
    const now = new Map([...places].filter(([key]) => !gone.has(key)));
    ids.forEach((is, was) => places.has(was) && now.set(is, places.get(was)!));
    const routes = await layout.loadEdgeRoutes(filePath, networkId);
    await layout.saveLayoutImmediate(filePath, networkId, now, routes && withGroupsRenamed(routes, ids));
}
