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

/** The well-formed entries of `raw`, normalized; nothing for anything else. */
export function readOnlyParameters(raw: unknown): ReadOnlyParameter[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const list: ReadOnlyParameter[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        const { name, value, type, reason } = entry as Record<string, unknown>;
        if (typeof name !== 'string' || name.trim() === '') {
            continue;
        }
        list.push({
            name: name.trim(),
            value: value === undefined || value === null ? '' : String(value),
            ...(typeof type === 'string' && type.trim() !== '' ? { type: type.trim() } : {}),
            ...(typeof reason === 'string' && reason.trim() !== '' ? { reason: reason.trim() } : {})
        });
    }
    return list;
}
