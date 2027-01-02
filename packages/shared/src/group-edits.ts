/**
 * What the producer of a group's frame offers on it, besides what the
 * platform does: a part to add to a block of its source, a part to take out.
 *
 * The producer lists on the scope what can be done to it now (`edits`), in
 * the order of the menu. The frame's context menu has an entry for each, and
 * the one chosen goes back to the producer as `editScope`, with the scope's
 * id and the edit's. What an edit does is the producer's to know: nothing is
 * read of its id here.
 */
import { WorkflowDiagramMetadata } from './diagram-types';

/** One edit a producer offers on the frame of a group. */
export interface GroupEditSpec {
    /** The producer's own name for it, sent back as it is. */
    id: string;
    /** What the menu says. */
    label: string;
    /** The edit needs a text, and this is what the prompt for it says. */
    ask?: string;
}

/**
 * The edits an `edits` lists: each entry with an id and a label, an id once.
 * An `ask` that says nothing asks for nothing.
 */
export function parseGroupEdits(raw: unknown): GroupEditSpec[] {
    const edits = new Map<string, GroupEditSpec>();
    for (const entry of Array.isArray(raw) ? raw : []) {
        const { id, label, ask } = (entry ?? {}) as Record<string, unknown>;
        if (typeof id !== 'string' || id.trim() === '' || typeof label !== 'string' || label.trim() === '' || edits.has(id)) {
            continue;
        }
        edits.set(id, { id, label: label.trim(), ...(typeof ask === 'string' && ask.trim() !== '' ? { ask: ask.trim() } : {}) });
    }
    return [...edits.values()];
}

/** What is offered on `element` (`GROUP_EDITS`): nothing on any but the frame of a group whose producer lists some. */
export function groupEditsOf(element: unknown): readonly GroupEditSpec[] {
    const edits = (element as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.GROUP_EDITS];
    return Array.isArray(edits) ? edits : [];
}

/** The operation an entry of that menu sends to the server. */
export namespace EditScopeOperation {
    export const KIND = 'dialogram.editScope';

    export interface Operation {
        kind: typeof KIND;
        isOperation: true;
        /** The frame it is made on. */
        elementId: string;
        /** The id of the edit, as the producer listed it. */
        edit: string;
    }

    export function is(action: unknown): action is Operation {
        return !!action && typeof action === 'object' && (action as { kind?: unknown }).kind === KIND
            && typeof (action as { elementId?: unknown }).elementId === 'string'
            && typeof (action as { edit?: unknown }).edit === 'string';
    }

    export function create(elementId: string, edit: string): Operation {
        return { kind: KIND, isOperation: true, elementId, edit };
    }
}
