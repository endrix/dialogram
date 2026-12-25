/**
 * A parameter of a node that the property panel shows and does not let a
 * person edit: its name, the value it has, its type where known, and why it
 * cannot be edited there (where it is to be changed instead).
 *
 * A product gives them from a node's metadata (the server's
 * `readOnlyParameters` option); they travel on the node's
 * `READ_ONLY_PARAMETERS` argument, apart from the parameters a paste or an
 * edit writes back, and the panel lists them in the node's Instance
 * Parameters, after the editable ones, without a field to type in.
 */
export interface ReadOnlyParameter {
    /** As the panel shows it. */
    name: string;
    /** The value as the panel shows it. */
    value: string;
    type?: string;
    /** Why it cannot be edited in the panel, shown under it. */
    reason?: string;
}

/** The value shown for one that cannot be made text (a cycle, a `toJSON` that throws, a function). */
export const READ_ONLY_VALUE_NOT_SHOWN = '(this value cannot be shown)';

/**
 * A value as text: a string as it is; a number, a boolean or a bigint as
 * written; nothing for `null` or `undefined`; an object or an array as
 * JSON (`[1,[2,3]]`, not `1,2,3`). Never throws: what cannot be made text
 * is `READ_ONLY_VALUE_NOT_SHOWN`.
 */
export function readOnlyValueText(value: unknown): string {
    if (value === undefined || value === null) {
        return '';
    }
    switch (typeof value) {
        case 'string':
            return value;
        case 'number':
        case 'boolean':
        case 'bigint':
            return String(value);
        case 'object':
            try {
                const text = JSON.stringify(value);
                return typeof text === 'string' ? text : READ_ONLY_VALUE_NOT_SHOWN;
            } catch {
                return READ_ONLY_VALUE_NOT_SHOWN;
            }
        default:
            return READ_ONLY_VALUE_NOT_SHOWN;
    }
}

const trimmed = (text: unknown): string | undefined =>
    typeof text === 'string' && text.trim() !== '' ? text.trim() : undefined;

/**
 * The well-formed entries of `raw`, normalized: an entry that is not an
 * object, or has no name, is left out; the name, the type and the reason
 * are trimmed, a blank type or reason left out; the value made text
 * (`readOnlyValueText`). A name given twice is shown once, as its first
 * entry gives it. Nothing for anything but a list.
 */
export function readOnlyParameters(raw: unknown): ReadOnlyParameter[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const list: ReadOnlyParameter[] = [];
    const names = new Set<string>();
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        const { name, value, type, reason } = entry as Record<string, unknown>;
        const shownName = trimmed(name);
        if (shownName === undefined || names.has(shownName)) {
            continue;
        }
        names.add(shownName);
        const shownType = trimmed(type);
        const shownReason = trimmed(reason);
        list.push({
            name: shownName,
            value: readOnlyValueText(value),
            ...(shownType !== undefined ? { type: shownType } : {}),
            ...(shownReason !== undefined ? { reason: shownReason } : {})
        });
    }
    return list;
}
