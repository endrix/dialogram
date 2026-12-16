import type { Action } from '@eclipse-glsp/server';

/**
 * The lines of a fact, each with what a person can do to it (`meta.facts`
 * entries' `lines`).
 *
 * A fact's `value` is what the panel shows, as one text. A producer that
 * lets a person act on parts of it lists those parts as `lines` too, in
 * order, each with its buttons (`edits`): the panel then shows the lines in
 * place of the value, a button beside each line for each of its edits. A
 * platform that does not read `lines` shows the value, so a producer
 * always writes both, and the value stays the text that is searched and
 * copied.
 *
 * An edit is the producer's: its `edit` is handed back to it as it was
 * written when the button is pressed (`viewEdit`), and the producer
 * rewrites its source. The platform reads nothing in it. The button shows
 * the codicon `icon` and says `title`, which is also the name of the step
 * on the undo stack. What the producer writes is undone as one edit of the
 * diagram's document.
 */
export interface FactLine {
    /** The line, shown as it is written (no Markdown, even in a Markdown fact). */
    text: string;
    /** Its buttons, in order; none when absent. */
    edits?: FactLineEdit[];
}

export interface FactLineEdit {
    /** A codicon's name, without its `codicon-` prefix: `arrow-up`. */
    icon: string;
    /** What the button does, in words: its tooltip, its accessible name, and the undo's label. */
    title: string;
    /** What the producer is handed back when it is pressed, as it wrote it. */
    edit: Record<string, unknown>;
}

const ICON = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A fact's `lines` as the producer wrote them: `[{ text, edits? }]`, else
 * nothing. A line without a string `text` drops them all, so the panel
 * falls back to the value rather than show a list with a line missing; an
 * edit without an icon's name, a title, or an object to hand back is
 * dropped alone, and its line stays.
 */
export function factLinesOf(raw: unknown): FactLine[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) {
        return undefined;
    }
    const lines: FactLine[] = [];
    for (const item of raw) {
        if (!isPlainObject(item) || typeof item['text'] !== 'string') {
            return undefined;
        }
        const edits = Array.isArray(item['edits'])
            ? item['edits'].filter((edit): edit is FactLineEdit =>
                isPlainObject(edit)
                && typeof edit['icon'] === 'string' && ICON.test(edit['icon'])
                && typeof edit['title'] === 'string' && edit['title'].trim() !== ''
                && isPlainObject(edit['edit']))
                .map(edit => ({ icon: edit.icon, title: edit.title, edit: edit.edit }))
            : [];
        lines.push(edits.length > 0 ? { text: item['text'], edits } : { text: item['text'] });
    }
    return lines;
}

/**
 * A button of a fact's line pressed: the producer is to make `edit` (one
 * of those the line offers) to the element `elementId` shows, the root's
 * own facts included. `label` names the step on the undo stack.
 *
 * Defined here, not beside its handler, so the panel that dispatches it and
 * the server that handles it share the one kind.
 */
export namespace FactLineEditOperation {
    export const KIND = 'dialogram.factLineEdit';

    export interface Operation extends Action {
        kind: typeof KIND;
        elementId: string;
        edit: Record<string, unknown>;
        label: string;
    }

    export function create(args: { elementId: string; edit: Record<string, unknown>; label: string }): Operation {
        return { kind: KIND, elementId: args.elementId, edit: args.edit, label: args.label };
    }

    export function is(action: unknown): action is Operation {
        return isPlainObject(action) && action['kind'] === KIND
            && typeof action['elementId'] === 'string' && isPlainObject(action['edit']) && typeof action['label'] === 'string';
    }
}
