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
 */
import { WorkflowDiagramMetadata } from './diagram-types';

/** The producer's word for the version of each file, by the file's absolute path. */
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
 * `action`, begun on `from`: a drawing, or the action it follows from (the
 * prompt it was asked in). As it is where it says already on which versions,
 * or `from` says none.
 */
export function begunOn<A extends object>(action: A, from: unknown): A {
    const sourceRevisions = revisionsBegunOn(action) ? undefined : revisionsBegunOn(from) ?? drawnRevisionsOf(from);
    return sourceRevisions ? { ...action, sourceRevisions } : action;
}
