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
 * begun, and refused. So is the other way round: by the time an edit is made,
 * the view may be drawn again from the steps before it, and the elements it
 * names are then looked for in that drawing.
 *
 * What is kept here is kept by the version drawn, and by nothing else of the
 * view: a node moved makes another root of the same version, and a load that
 * read the source before an edit was written draws the same one again.
 *
 * Nothing of this is for a producer that says no version.
 */
import type { GModelElement, GModelRoot, ModelState } from '@eclipse-glsp/server';
import {
    drawnRevisionsOf, editsGroups, groupIdsOf, revisionsBegunOn, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata, WorkflowDiagramTypes,
    type SourceRevisions
} from '@dialogram/shared';
import { URI } from 'vscode-uri';
import { groupPlaceKeyOf } from './frame-places';
import { idsUndone, type GroupIds } from './group-ids';
import { fileIdentitySync, sameFileSync } from './same-file';

/** What an edit of the diagram's own made of one version of a file: the next, in which the groups have these new ids. */
export interface SourceStep {
    file: string;
    from: string;
    to: string;
    ids: GroupIds;
}

/** The steps made since a drawing, by the version each is from. */
type Steps = Map<string, SourceStep>;

/** A version that was drawn, the view of it as an edit last found it, and the steps made since. */
interface Drawing {
    words: SourceRevisions;
    root: GModelRoot | undefined;
    steps: Steps;
}

/** The versions an edit is made on, and the steps made since; `elsewhere` on a drawing that nothing leads from to the one shown. */
type Begun = Pick<Drawing, 'words' | 'steps'> & { elsewhere?: boolean };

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
    return words[file] ?? Object.entries(words).find(([path]) => sameFileSync(path, file))?.[1];
}

/** Whether the two say the same of every file. */
const sameVersion = (one: SourceRevisions, other: SourceRevisions): boolean =>
    [one, other].every((some, at, both) => Object.entries(some).every(([file, word]) => both[1 - at][file] === word));

function drawingsOf(modelState: ModelState): Drawing[] {
    const { root } = modelState;
    const words = drawnRevisionsOf(root) ?? {};
    const known = (modelState.get(DRAWINGS_KEY) as Drawing[] | undefined) ?? [];
    if (known.length > 0 && sameVersion(known[0].words, words)) {
        known[0].root = root;
        return known;
    }
    const drawings = [{ words, root, steps: new Map() }, ...known].slice(0, MOST_DRAWINGS);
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

/** The version that `steps`, one after the other, made of `word`, and the id a group has in it: none for one that is gone. */
function sinceThen(steps: readonly Steps[], file: string, word: string): { word: string; idNow: (id: string) => string | undefined } {
    const made: SourceStep[] = [];
    for (const some of steps) {
        for (let step = some.get(keyOf(file, word)); step; step = some.get(keyOf(file, word))) {
            made.push(step);
            word = step.to;
        }
    }
    // An id that is another group's now, and not said to be changed, was that of a group taken out.
    const next = (id: string, { ids }: SourceStep): string | undefined => ids.get(id) ?? ([...ids.values()].includes(id) ? undefined : id);
    return { word, idNow: id => made.reduce<string | undefined>((now, step) => now === undefined ? now : next(now, step), id) };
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
 * nothing where an element it names is gone, or its id is another's now.
 */
function inTheIdsOf<A>(now: Drawing, then: Drawing, operation: A, idNow: (id: string) => string | undefined): A | undefined {
    const [was, is] = [elementsOf(then.root), elementsOf(now.root)];
    let found = true;
    const same = (one: GModelElement, other: GModelElement | undefined): boolean => {
        const group = groupIdOf(one);
        return other !== undefined && other.type === one.type
            && argsOf(other)[WorkflowDiagramMetadata.ENTITY_NAME] === argsOf(one)[WorkflowDiagramMetadata.ENTITY_NAME]
            && groupIdOf(other) === (group === undefined ? undefined : idNow(group) ?? null);
    };
    const read = (value: unknown): unknown => {
        if (typeof value === 'string') {
            const element = was.get(value);
            if (!element) {
                return value;
            }
            const id = isGroup(element) ? idNow(groupIdOf(element)!) : undefined;
            const so = id === undefined ? value : groupPlaceKeyOf(id);
            found &&= same(element, is.get(so));
            return so;
        }
        if (Array.isArray(value)) {
            return value.map(read);
        }
        return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, read(each)])) : value;
    };
    const so = read(operation) as A;
    return found ? so : undefined;
}

/** An edit that is being made. */
export interface EditBegun<A> {
    /** The edit, in the ids of the drawing shown. */
    operation: A;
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
    const then = drawings.findIndex(drawing => sameVersion(drawing.words, words));
    let begun: Begun = { words, steps: then === 0 ? shown.steps : new Map() };
    let so = then === 0 ? operation : undefined;
    const document = (modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as { documentUri?: unknown } | undefined)?.documentUri;
    if (then > 0 && typeof document === 'string') {
        const since = drawings.slice(1, then + 1).reverse().map(drawing => drawing.steps);
        const followed = (file: string): ReturnType<typeof sinceThen> | undefined => {
            const word = wordOf(words, file);
            const now = word === undefined ? undefined : sinceThen(since, identityOf(file), word);
            return now && now.word === wordOf(shown.words, file) ? now : undefined;
        };
        const own = followed(URI.parse(document).fsPath);
        so = own && inTheIdsOf(shown, drawings[then], operation, own.idNow);
        if (so) {
            begun = {
                words: Object.fromEntries(Object.entries(words).map(([file, word]) => [file, followed(file)?.word ?? word])),
                steps: shown.steps
            };
        }
    }
    const outer = modelState.get(BEGUN_KEY);
    modelState.set(BEGUN_KEY, { ...begun, elsewhere: so === undefined });
    return { operation: so ?? operation, end: () => modelState.set(BEGUN_KEY, outer) };
}

/** Whether the edit being made was begun on another drawing than the one shown, and nothing says what became of what it names. */
export function begunElsewhere(modelState: ModelState | undefined): boolean {
    return (modelState?.get(BEGUN_KEY) as Begun | undefined)?.elsewhere === true;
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
 */
export function requestsOnItsVersion(modelState: ModelState | undefined, file: string, args: Record<string, unknown>): RequestOnItsVersion[] {
    const begun = modelState && ((modelState.get(BEGUN_KEY) as Begun | undefined) ?? drawingsOf(modelState)[0]);
    const word = begun && wordOf(begun.words, file);
    const names = NAMES_A_GROUP.filter(name => typeof args[name] === 'string');
    if (!begun || word === undefined || (names.length === 0 && !editsGroups(modelState!.root as Parameters<typeof editsGroups>[0]))) {
        return [{ args }];
    }
    const identity = identityOf(file);
    const madeOn = (from: string, ids: Record<string, unknown>): RequestOnItsVersion => ({
        args: { ...args, ...ids, expectedRevision: from },
        answered: answer => {
            const to = (answer as { revision?: unknown } | undefined)?.revision;
            if (typeof to !== 'string' || to === '') {
                return;
            }
            const step: SourceStep = { file: identity, from, to, ids: groupIdsOf(answer).renamed };
            note(begun.steps, step);
            modelState!.set(STEPS_KEY, [...(modelState!.get(STEPS_KEY) as SourceStep[] | undefined) ?? [], step]);
        }
    });
    const now = sinceThen([begun.steps], identity, word);
    const ids = Object.fromEntries(names.map(name => [name, now.idNow(args[name] as string)]));
    const followed = now.word !== word && Object.values(ids).every(id => id !== undefined);
    const asBegun = madeOn(word, {});
    const first = followed ? madeOn(now.word, ids) : asBegun;
    return names.length === 0 ? [first, { args }] : followed ? [first, asBegun] : [first];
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
    return [...steps].reverse().map(({ file, from, to, ids }) => ({ file, from: to, to: from, ids: idsUndone(ids) }));
}
