/**
 * What the producer answered to an edit: written, with the warnings it gave,
 * or refused, with its code and its reason.
 *
 * A producer may write an edit and still have something to say of it: that
 * it could not check what it wrote, or that the edit leaves something
 * elsewhere in the source that no longer holds. Such an answer is
 * `{ "status": "ok", "diagnostic": { "warnings": [{ "code", "message" }] } }`:
 * the edit stands, and each warning is said once, in the producer's words.
 * A producer that gives no warnings is answered as before.
 *
 * A panel that asked for an edit may hear its outcome (`EditOutcomeAction`):
 * the operation carries an `outcomeId` of the panel's, and the server answers
 * that id with the outcome, which the panel then shows at its fields. The
 * panel answers whether a card it shows took the outcome
 * (`EditOutcomeReceiptAction`). The server says an outcome in a notification,
 * as it would have without the id, unless that answer says a card showed
 * it, and says it when no answer comes in time (the panel's tab closed): an
 * outcome is never lost. The card says it, or the notification does when no
 * card the person can see takes it; in a few cases both do (the element shown
 * again after the notification, a hidden card, an answer after the deadline).
 */

/**
 * The code of a refusal for the version the edit was begun on: the file is
 * another by then. A producer gives it to a request whose `expectedRevision`
 * is not the version of the file, and the platform to an edit it does not
 * make because the diagram was drawn before the file, or the view, changed.
 */
export const EDIT_CHANGED_SINCE = 'concurrent_source_modification';

/** One warning of an edit the producer wrote, as it gave it. */
export interface EditWarning {
    /** The producer's code for it, when it gave one. */
    readonly code?: string;
    /** What it says, for a person. */
    readonly message: string;
}

/** What became of one edit. */
export interface EditOutcome {
    /** Written. */
    readonly ok: boolean;
    /** The producer's code for a refusal (`diagnostic.code`), when it gave one. */
    readonly code?: string;
    /** Why it was refused, for a person. */
    readonly message?: string;
    /**
     * Not refused: the producer gave no answer (it did not start, did not
     * answer in time, ended, or answered what is not JSON), and `message`
     * says which. Whether the file was written is then not known.
     */
    readonly unanswered?: boolean;
    /** What the producer said of an edit it wrote; none for a refusal. */
    readonly warnings: readonly EditWarning[];
}

/**
 * The warnings of a producer's answer (`diagnostic.warnings`): each entry
 * that says something (a `message` that is a string with text in it), with
 * its `code` when that is a string. None when the answer gives none, or
 * gives them in another shape.
 */
export function editWarningsOf(answer: unknown): EditWarning[] {
    const diagnostic = (answer as { diagnostic?: unknown } | null | undefined)?.diagnostic;
    const listed = (diagnostic as { warnings?: unknown } | null | undefined)?.warnings;
    if (!Array.isArray(listed)) {
        return [];
    }
    const warnings: EditWarning[] = [];
    for (const each of listed) {
        const message = (each as { message?: unknown } | null | undefined)?.message;
        if (typeof message !== 'string' || message.trim() === '') {
            continue;
        }
        const code = (each as { code?: unknown }).code;
        warnings.push(typeof code === 'string' && code !== '' ? { code, message: message.trim() } : { message: message.trim() });
    }
    return warnings;
}

/** A sentence for each warning, as one line: what a notification of an edit written says. */
export function editWarningsText(warnings: readonly EditWarning[]): string {
    const sentences = warnings.map(warning => /[.!?]$/.test(warning.message) ? warning.message : `${warning.message}.`);
    return `Written, with ${warnings.length === 1 ? 'a warning' : `${warnings.length} warnings`}: ${sentences.join(' ')}`;
}

/**
 * What a producer's answer says of the ids of its groups: `made`, the one the
 * edit made (`diagnostic.scope`), and `renamed`, the new id of each group
 * whose id the edit changed (`diagnostic.renamedScopes`, an object of old ids
 * to new ones). A producer that numbers its groups by their order in the
 * source gives others new ids when it writes one before them. What the
 * diagram keeps under a group's id goes to the new one; a producer that says
 * nothing is read as before.
 */
export function groupIdsOf(answer: unknown): { made?: string; renamed: Map<string, string> } {
    const diagnostic = (answer as { diagnostic?: { scope?: unknown; renamedScopes?: unknown } | null } | null | undefined)?.diagnostic;
    const said = diagnostic?.renamedScopes;
    const renamed = said && typeof said === 'object' && !Array.isArray(said) ? Object.entries(said) : [];
    return {
        ...(typeof diagnostic?.scope === 'string' ? { made: diagnostic.scope } : {}),
        renamed: new Map(renamed.filter((each): each is [string, string] => typeof each[1] === 'string' && each[1] !== '' && each[1] !== each[0]))
    };
}

/** The outcome of an edit, sent to the panel that asked for it under the id it gave. */
export namespace EditOutcomeAction {
    export const KIND = 'dialogram.editOutcome';

    export interface Action {
        kind: typeof KIND;
        /** The id the panel put on the operation (`outcomeId`). */
        outcomeId: string;
        outcome: EditOutcome;
    }

    export function create(outcomeId: string, outcome: EditOutcome): Action {
        return { kind: KIND, outcomeId, outcome };
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as { kind?: unknown }).kind === KIND
            && typeof (action as { outcomeId?: unknown }).outcomeId === 'string';
    }
}

/**
 * The panel's answer to an `EditOutcomeAction`: whether a card it shows took
 * the outcome and showed it (`shown`). Without `shown`, or without an
 * answer in time, the server says the outcome in a notification.
 */
export namespace EditOutcomeReceiptAction {
    export const KIND = 'dialogram.editOutcomeReceipt';

    export interface Action {
        kind: typeof KIND;
        /** The id of the outcome answered. */
        outcomeId: string;
        /** A card the person can see showed it. */
        shown: boolean;
    }

    export function create(outcomeId: string, shown: boolean): Action {
        return { kind: KIND, outcomeId, shown };
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as { kind?: unknown }).kind === KIND
            && typeof (action as { outcomeId?: unknown }).outcomeId === 'string'
            && typeof (action as { shown?: unknown }).shown === 'boolean';
    }
}
