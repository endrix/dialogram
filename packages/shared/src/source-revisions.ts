/**
 * Which version of a file an edit is made on.
 *
 * What an edit of a group names is often a number from the top of the source,
 * so the same id is another group's once the source has changed, and a diagram
 * is drawn a moment after its source is written. The producer therefore says
 * which version of each file a drawing shows (`graph.meta.sourceRevisions`), in
 * a word of its own that nothing is read of here. An edit carries those words
 * from where it begins, before anything is asked of the person, and the
 * request that names a group goes to the producer with the word of its file
 * (`expectedRevision`), which refuses it where the file has another by then.
 *
 * It carries the view it was begun in too, whether or not its producer says a
 * version: an editor that shows another workflow by then does not make it.
 */
import { WorkflowDiagramMetadata } from './diagram-types';

/**
 * The producer's word for the version of each file, by the file's absolute
 * path. One answer has one word for one file: two (a nested graph's another than
 * its parent's) are two texts, read before a write and after it, and the
 * producer is then asked again.
 */
export type SourceRevisions = Readonly<Record<string, string>>;

/** The words `raw` says; nothing where it says none, as a producer that does not know of them. */
export function parseSourceRevisions(raw: unknown): SourceRevisions | undefined {
    const said = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? Object.entries(raw).filter((each): each is [string, string] => each[0] !== '' && typeof each[1] === 'string' && each[1] !== '')
        : [];
    return said.length > 0 ? Object.fromEntries(said) : undefined;
}

/** The versions the drawing `root` shows (`SOURCE_REVISIONS`). */
export function drawnRevisionsOf(root: unknown): SourceRevisions | undefined {
    return parseSourceRevisions((root as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.SOURCE_REVISIONS]);
}

/** The versions `action` was begun on, where it says them. */
export function revisionsBegunOn(action: unknown): SourceRevisions | undefined {
    return parseSourceRevisions((action as { sourceRevisions?: unknown } | undefined)?.sourceRevisions);
}

/**
 * The view `root` shows: its document and the workflow of it. Nothing where it
 * names none. An edit says it (`begunIn`), so that it is not made in another:
 * both may have a node, or a group, of the id the edit names.
 */
export function viewShownBy(root: unknown): string | undefined {
    const args = (root as { args?: Record<string, unknown> } | undefined)?.args;
    const name = args?.['wf:workflowName'];
    return typeof name === 'string' && name !== '' ? JSON.stringify([args!['sourceUri'], name]) : undefined;
}

/** The view `action` was begun in, where it says it. */
export function viewBegunIn(action: unknown): string | undefined {
    const view = (action as { begunIn?: unknown } | undefined)?.begunIn;
    return typeof view === 'string' && view !== '' ? view : undefined;
}

/**
 * `action`, begun on `from`: a drawing, or the action it follows from (the
 * prompt it was asked in). It says the versions and the view of that one, as
 * far as it has them. As it is where it says already on what it was begun.
 */
export function begunOn<A extends object>(action: A, from: unknown): A {
    const begun = (sourceRevisions: SourceRevisions | undefined, begunIn: string | undefined): object | undefined =>
        sourceRevisions || begunIn ? { ...(sourceRevisions ? { sourceRevisions } : {}), ...(begunIn ? { begunIn } : {}) } : undefined;
    const saidBy = (other: unknown): object | undefined => begun(revisionsBegunOn(other), viewBegunIn(other));
    const says = saidBy(action) ? undefined : saidBy(from) ?? begun(drawnRevisionsOf(from), viewShownBy(from));
    return says ? { ...action, ...says } : action;
}
