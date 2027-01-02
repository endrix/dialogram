/**
 * The version of the source an edit is made on, from where the edit begins to
 * the request the producer is sent (`@dialogram/shared`, source-revisions.ts).
 *
 * The ids of groups are numbers in many sources, and the diagram is drawn a
 * moment after its source is written. An edit begun on a drawing that the
 * source has left behind would find another group under the id it names. So a
 * request that names a group says the version its id is of, and the producer
 * refuses it where the file has another.
 *
 * The diagram's own edits change the file too, and the next one is often begun
 * before they are drawn. Each answer says the version the edit made and the
 * new ids of the groups (`revision`, `diagnostic.renamedScopes`): a step from
 * one version to the next. An edit goes on from the version it was begun on
 * along these steps, and the groups it names with it. Where there is no step
 * (the file was written otherwise), or a group is gone, it is sent as it was
 * begun, and refused.
 *
 * By the time an edit is made, the view may be drawn again, and the elements
 * it names are then looked for in that drawing: one in a group, along the
 * steps there are; one in no group, by its id, its kind and its name. An edit
 * of a diagram whose groups are edited is not made where one of them is not
 * found so, and the diagram says it itself: what would tell the producer
 * which node is meant is read off the drawing shown, and there the id may be
 * another node's.
 *
 * The line a node is written at (`nodeSource`) is of one version too, and no
 * answer says what became of it. So it is left out of a request that is made on
 * another version than its line is of, and the producer finds the node by its
 * part and its name.
 *
 * The ids of groups are those of one workflow. What an edit of one workflow
 * made of its ids says nothing of those of another in the same file: an edit
 * that names a group of that one is sent as it was begun, and refused until the
 * next drawing.
 *
 * What is kept here is kept by the version drawn and the workflow shown, and by
 * nothing else of the view: a node moved makes another root of the same
 * version, and a load that read the source before an edit was written draws the
 * same one again.
 *
 * Nothing of this is for a producer that says no version.
 */
import * as path from 'node:path';
import type { GModelElement, GModelRoot, ModelState } from '@eclipse-glsp/server';
import {
    drawnRevisionsOf, editsGroups, groupIdsOf, revisionsBegunOn, viewBegunIn, viewShownBy, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata,
    WorkflowDiagramTypes, type SourceRevisions
} from '@dialogram/shared';
import { URI } from 'vscode-uri';
import { absolutePosition } from '../routing/persisted-edge-routes';
import { groupIdIn, groupPlaceKeyOf } from './frame-places';
import { idsUndone, type GroupIds } from './group-ids';
import { awaitedPlaces, isMovableNode, nodeLayoutKeyOf, type Point } from './layout-snapshot';
import { fileIdentitySync, sameFileSync } from './same-file';

/** What an edit of the diagram's own made of one version of a file: the next, in which the groups of the view it was made in have these new ids. */
export interface SourceStep {
    view: string | undefined;
    file: string;
    from: string;
    to: string;
    ids: GroupIds;
    /** The id, in the version made, of the group each node is in that was moved, by its key in a layout; null for the diagram itself. */
    moved?: ReadonlyMap<string, string | null>;
}

/** The id now of the group `id`, or of the one that `node`, which was in it, is in by now: null for the diagram itself, none for one that is gone. */
type GroupNow = (id: string | null, node?: string) => string | null | undefined;

/** The steps made since a drawing, by the version each is from. */
type Steps = Map<string, SourceStep>;

/** A version that was drawn in a view, its root as an edit last found it, and the steps made since. */
interface Drawing {
    view: string | undefined;
    words: SourceRevisions;
    root: GModelRoot | undefined;
    steps: Steps;
}

/** The versions an edit is made on, and the steps made since; `elsewhere` where it was begun on another drawing than the one shown. */
type Begun = Pick<Drawing, 'view' | 'words' | 'steps'> & { elsewhere?: boolean };

/** The drawings edits were made on, the one shown first. */
const DRAWINGS_KEY = 'dialogram.versionsDrawn';
/** More of them are of no use: what the client still shows is the last drawing or the one before it. */
const MOST_DRAWINGS = 4;
/** What the edit being made was begun on. */
const BEGUN_KEY = 'dialogram.editBegunOn';
/** The steps of the edit being made, for its undo. */
const STEPS_KEY = 'dialogram.stepsOfTheEdit';

/** The arguments of a request that name a group. */
const NAMES_A_GROUP = ['scope', 'nodeScope'] as const;

const keyOf = (file: string, word: string): string => JSON.stringify([file, word]);
const identityOf = (file: string): string => fileIdentitySync(file).path;
const argsOf = (element: GModelElement | undefined): Record<string, unknown> => (element as { args?: Record<string, unknown> } | undefined)?.args ?? {};

function wordOf(words: SourceRevisions, file: string): string | undefined {
    return words[file] ?? Object.entries(words).find(([known]) => sameFileSync(known, file))?.[1];
}

/** Whether the two say the same of every file. */
const sameVersion = (one: SourceRevisions, other: SourceRevisions): boolean =>
    [one, other].every((some, at, both) => Object.entries(some).every(([file, word]) => both[1 - at][file] === word));

function drawingsOf(modelState: ModelState): Drawing[] {
    const { root } = modelState;
    const [view, words] = [viewShownBy(root), drawnRevisionsOf(root) ?? {}];
    const known = (modelState.get(DRAWINGS_KEY) as Drawing[] | undefined) ?? [];
    if (known.length > 0 && known[0].view === view && sameVersion(known[0].words, words)) {
        known[0].root = root;
        return known;
    }
    const drawings = [{ view, words, root, steps: new Map() }, ...known].slice(0, MOST_DRAWINGS);
    modelState.set(DRAWINGS_KEY, drawings);
    return drawings;
}

function note(steps: Steps, step: SourceStep): void {
    if (step.from === step.to) {
        return;
    }
    // The file is this version now: what was once made of it is undone.
    steps.delete(keyOf(step.file, step.to));
    steps.set(keyOf(step.file, step.from), step);
}

/**
 * The version that `steps`, one after the other, made of `word`, and the id a
 * group of `view` has in it, or the one a node was moved to: none for one that
 * is gone, nor for any where a step was made in another view.
 */
function sinceThen(
    view: string | undefined, steps: readonly Steps[], file: string, word: string
): { word: string; idNow: (id: string) => string | undefined; groupNow: GroupNow } {
    const made: SourceStep[] = [];
    for (const some of steps) {
        for (let step = some.get(keyOf(file, word)); step; step = some.get(keyOf(file, word))) {
            made.push(step);
            word = step.to;
        }
    }
    // An id that is another group's now, and not said to be changed, was that of a group taken out.
    const next = (id: string, { ids }: SourceStep): string | undefined => ids.get(id) ?? ([...ids.values()].includes(id) ? undefined : id);
    const ofTheView = made.every(step => step.view === view);
    const groupNow: GroupNow = (id, node = '') => ofTheView
        ? made.reduce((now: string | null | undefined, step) => step.moved?.has(node) ? step.moved.get(node) : now && next(now, step), id)
        : id === null ? null : undefined;
    return { word, idNow: id => groupNow(id) ?? undefined, groupNow };
}

const isGroup = (element: GModelElement): boolean => element.type === WorkflowDiagramTypes.NODE_GROUP
    && typeof argsOf(element)[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === 'string' && !argsOf(element)[WorkflowDiagramMetadata.OPEN_NODE_KEY];

/** The id of `element`, a group, or of the group it is in. */
function groupIdOf(element: GModelElement | undefined): string | undefined {
    for (let up = element; up; up = (up as { parent?: GModelElement }).parent) {
        if (isGroup(up)) {
            return argsOf(up)[WorkflowDiagramMetadata.GROUP_SCOPE_ID] as string;
        }
    }
    return undefined;
}

/** The key in a layout of the node `element` is, or is on; none for a group, nor for what is on no node. */
function nodeKeyOf(element: GModelElement | undefined): string | undefined {
    for (let up = element; up && !isGroup(up); up = (up as { parent?: GModelElement }).parent) {
        if (isMovableNode(up)) {
            return nodeLayoutKeyOf(up);
        }
    }
    return undefined;
}

function elementsOf(root: GModelElement | undefined): Map<string, GModelElement> {
    const elements = new Map<string, GModelElement>();
    const add = (element: GModelElement): void => {
        elements.set(element.id, element);
        element.children?.forEach(add);
    };
    if (root) {
        add(root);
    }
    return elements;
}

/**
 * `operation` in the ids of the drawing `now`, where it was begun on `then`;
 * nothing where an element it names is gone, or its id is another's now. A
 * place it gives a node is in the group the node was in, and is said in the
 * one the node was moved to.
 */
function inTheIdsOf<A>(now: Drawing, then: Drawing, operation: A, groupNow: GroupNow): A | undefined {
    const [was, is] = [elementsOf(then.root), elementsOf(now.root)];
    let found = true;
    const same = (one: GModelElement, other: GModelElement | undefined): boolean => {
        return other !== undefined && other.type === one.type
            && argsOf(other)[WorkflowDiagramMetadata.ENTITY_NAME] === argsOf(one)[WorkflowDiagramMetadata.ENTITY_NAME]
            && (groupIdOf(other) ?? null) === groupNow(groupIdOf(one) ?? null, nodeKeyOf(one));
    };
    const placed = (said: Record<string, unknown>): Record<string, unknown> => {
        const [one, other] = [was.get(String(said.elementId)), is.get(String(said.elementId))];
        const at = said.newPosition as Point | undefined;
        if (!one || !other || !at || isGroup(one) || groupNow(groupIdOf(one) ?? null) === groupNow(groupIdOf(one) ?? null, nodeKeyOf(one))) {
            return said;
        }
        const [from, to] = [one, other].map(each => absolutePosition((each as { parent?: GModelElement }).parent));
        return { ...said, newPosition: { x: at.x + from.x - to.x, y: at.y + from.y - to.y } };
    };
    const read = (value: unknown): unknown => {
        if (typeof value === 'string') {
            const element = was.get(value);
            if (!element) {
                return value;
            }
            const id = isGroup(element) ? groupNow(groupIdOf(element)!) : undefined;
            const so = id ? groupPlaceKeyOf(id) : value;
            found &&= same(element, is.get(so));
            return so;
        }
        if (Array.isArray(value)) {
            return value.map(read);
        }
        return value && typeof value === 'object' ? placed(Object.fromEntries(Object.entries(value).map(([key, each]) => [key, read(each)]))) : value;
    };
    const so = read(operation) as A;
    return found ? so : undefined;
}

/**
 * A drawing is sent to the client: what is begun on it is looked for in a
 * later one by what it was in this one.
 */
export function noteDrawing(modelState: ModelState): void {
    if (drawnRevisionsOf(modelState.root)) {
        drawingsOf(modelState);
    }
}

/** An edit that is being made. */
export interface EditBegun<A> {
    /** The edit, in the ids of the drawing shown. */
    operation: A;
    /** It is not to be made: the groups of its diagram are edited, and something it names is not found in the drawing shown. */
    lost?: boolean;
    /** It has been made, or refused. */
    end: () => void;
}

/**
 * An edit begins: on the versions `operation` says, those of the drawing the
 * person made it on, and without any, on those of the drawing shown.
 */
export function beginEdit<A extends object>(modelState: ModelState | undefined, operation: A): EditBegun<A> {
    const words = revisionsBegunOn(operation) ?? drawnRevisionsOf(modelState?.root);
    if (!modelState || !words) {
        return { operation, end: () => undefined };
    }
    const drawings = drawingsOf(modelState);
    const [shown] = drawings;
    const { view } = shown;
    const then = drawings.findIndex(drawing => drawing.view === view && sameVersion(drawing.words, words));
    let begun: Begun = { view, words, steps: then === 0 ? shown.steps : new Map() };
    let so = then === 0 ? operation : undefined;
    const document = (modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as { documentUri?: unknown } | undefined)?.documentUri;
    if (then > 0 && typeof document === 'string') {
        const since = drawings.slice(1, then + 1).reverse().map(drawing => drawing.steps);
        const followed = (file: string): ReturnType<typeof sinceThen> | undefined => {
            const word = wordOf(words, file);
            const now = word === undefined ? undefined : sinceThen(view, since, identityOf(file), word);
            return now && now.word === wordOf(shown.words, file) ? now : undefined;
        };
        const own = followed(URI.parse(document).fsPath);
        // Without steps it may name what is in no group, and is then an edit of the drawing shown.
        so = inTheIdsOf(shown, drawings[then], operation, own?.groupNow ?? (id => id === null ? null : undefined));
        if (so) {
            begun = {
                view,
                words: own ? Object.fromEntries(Object.entries(words).map(([file, word]) => [file, followed(file)?.word ?? word])) : shown.words,
                steps: shown.steps
            };
        }
    }
    const outer = modelState.get(BEGUN_KEY);
    modelState.set(BEGUN_KEY, { ...begun, elsewhere: then !== 0 });
    return {
        operation: so ?? operation,
        lost: so === undefined && [shown, drawings[then]].some(drawing => editsGroups(drawing?.root as Parameters<typeof editsGroups>[0])),
        end: () => modelState.set(BEGUN_KEY, outer)
    };
}

/** Whether the edit being made was begun on another drawing than the one shown: what it names may not be there, or not offer it any more. */
export function begunElsewhere(modelState: ModelState | undefined): boolean {
    return (modelState?.get(BEGUN_KEY) as Begun | undefined)?.elsewhere === true;
}

/** Whether `operation` was begun in the view of another workflow than the one shown. */
export function begunInAnotherView(modelState: ModelState | undefined, operation: unknown): boolean {
    const view = viewBegunIn(operation);
    return view !== undefined && view !== viewShownBy(modelState?.root);
}

/** A request with the version it is made on. */
export interface RequestOnItsVersion {
    args: Record<string, unknown>;
    /** What the producer answers to it, once it has written it. */
    answered?: (answer: unknown) => void;
}

/**
 * The request of an edit of `file` with `args`, with the version it is made on
 * (`expectedRevision`) and the groups it names by their ids there; and after
 * it, where there is one, what to ask if the file is not of that version.
 *
 * One that names a group and goes on from an edit made since is then asked as
 * it was begun: the file may have been put back by hand. One that names none
 * is asked as it is, and so not refused for a version: it says one only for
 * the next, which may name a group, to know which this one makes. Where the
 * producer says no version of the file, or edits no group, it is sent as it is.
 *
 * The line of its node (`nodeSource`) goes with the version it is of alone:
 * with the one the edit was begun on where it is in `file`, and where it is in
 * another file, as long as no edit wrote that one meanwhile.
 */
export function requestsOnItsVersion(modelState: ModelState | undefined, file: string, args: Record<string, unknown>): RequestOnItsVersion[] {
    const begun: Begun | undefined = modelState && ((modelState.get(BEGUN_KEY) as Begun | undefined) ?? drawingsOf(modelState)[0]);
    const word = begun && wordOf(begun.words, file);
    const names = NAMES_A_GROUP.filter(name => typeof args[name] === 'string');
    if (!begun || word === undefined || (names.length === 0 && !editsGroups(modelState!.root as Parameters<typeof editsGroups>[0]))) {
        return [{ args }];
    }
    const identity = identityOf(file);
    const since = (written: string, was: string): ReturnType<typeof sinceThen> => sinceThen(begun.view, [begun.steps], written, was);
    const { nodeSource, ...unplaced } = args;
    const lineFile = (nodeSource as { file?: unknown } | undefined)?.file;
    const lineIn = typeof lineFile === 'string' && path.isAbsolute(lineFile) ? identityOf(lineFile) : identity;
    const lineWas = wordOf(begun.words, lineIn);
    const lineStays = lineIn === identity || lineWas === undefined || since(lineIn, lineWas).word === lineWas;
    const argsOn = (version: string | undefined): Record<string, unknown> => lineStays && (lineIn !== identity || version === word) ? args : unplaced;
    const madeOn = (from: string, ids: Record<string, unknown>): RequestOnItsVersion => ({
        args: { ...argsOn(from), ...ids, expectedRevision: from },
        answered: answer => {
            const to = (answer as { revision?: unknown } | undefined)?.revision;
            if (typeof to !== 'string' || to === '') {
                return;
            }
            const step: SourceStep = { view: begun.view, file: identity, from, to, ids: groupIdsOf(answer).renamed };
            note(begun.steps, step);
            const { groupNow } = since(identity, word);
            step.moved = new Map([...awaitedPlaces(modelState!).values()].flatMap(({ node, into }) => {
                const group = into === undefined ? undefined : groupNow(groupIdIn(into) ?? null);
                return group === undefined ? [] : [[node, group] as const];
            }));
            modelState!.set(STEPS_KEY, [...(modelState!.get(STEPS_KEY) as SourceStep[] | undefined) ?? [], step]);
        }
    });
    const now = since(identity, word);
    const ids = Object.fromEntries(names.map(name => [name, now.idNow(args[name] as string)]));
    const followed = now.word !== word && Object.values(ids).every(id => id !== undefined);
    const asBegun = madeOn(word, {});
    const first = followed ? madeOn(now.word, ids) : asBegun;
    return names.length === 0 ? [first, { args: argsOn(undefined) }] : followed ? [first, asBegun] : [first];
}

/** The steps of the edit just made; from here on, another's. */
export function takeStepsOfTheEdit(modelState: ModelState | undefined): SourceStep[] {
    const steps = modelState?.get(STEPS_KEY) as SourceStep[] | undefined;
    if (steps) {
        modelState!.set(STEPS_KEY, undefined);
    }
    return steps ?? [];
}

/** An edit made before has been made again, and its `steps` with it. */
export function noteSteps(modelState: ModelState | undefined, steps: readonly SourceStep[]): void {
    if (modelState && steps.length > 0) {
        const [shown] = drawingsOf(modelState);
        steps.forEach(step => note(shown.steps, step));
    }
}

/** What the undo of an edit that made `steps` makes. */
export function stepsUndone(steps: readonly SourceStep[]): SourceStep[] {
    return [...steps].reverse().map(({ view, file, from, to, ids }) => ({ view, file, from: to, to: from, ids: idsUndone(ids) }));
}
