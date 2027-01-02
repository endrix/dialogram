export type GraphLoadError = {
    message: string;
    file?: string;
    line?: number;
    column?: number;
    /** What the message leaves out, shown on hover and in the panel. */
    detail?: string;
};

export type GraphLoadIssueOverlayState = {
    title: string;
    message: string;
    hint?: string;
};

const NO_NETWORK_DEFINITION_PATTERN = /no\s+@network\s+definitions\s+found/i;

/** The path a `file:` URI or a path names, with `/` between its parts. */
function pathOf(fileOrUri: string): string {
    let path = fileOrUri.trim();
    if (/^file:/i.test(path)) {
        try {
            path = decodeURIComponent(new URL(path).pathname);
        } catch {
            path = path.replace(/^file:\/*/i, '/');
        }
    }
    return path.replace(/\\/g, '/').replace(/^\/([a-z]:)/i, '$1').replace(/^([a-z]):/i, (_, drive: string) => `${drive.toLowerCase()}:`);
}

/**
 * A fault as a line of the banner or the card: the producer's message, then
 * where it is, as the producer gives it. The line alone where the fault is
 * in the file shown, or names no file; the file's name and the line where
 * it is in another file (a module the shown one imports). A fault that names
 * no line (none, or not a line number of 1 or more) is its message, and so
 * is one whose message already ends with its place, `line N)` or
 * `(a.py, line N)` (a syntax error's own text, as a runtime words it).
 */
export function graphErrorText(error: GraphLoadError, shownSource?: string): string {
    const line = error.line;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) {
        return error.message;
    }
    if (new RegExp(`\\bline ${line}\\)\\s*$`).test(error.message)) {
        return error.message;
    }
    const file = error.file && error.file.trim() !== '' ? pathOf(error.file) : undefined;
    const shown = shownSource && shownSource.trim() !== '' ? pathOf(shownSource) : undefined;
    const elsewhere = file !== undefined && shown !== undefined && file !== shown;
    const where = elsewhere ? `${file!.slice(file!.lastIndexOf('/') + 1)}, line ${line}` : `line ${line}`;
    return `${error.message} (${where})`;
}

/**
 * Build centered overlay content for graph-load issues.
 *
 * The overlay is intentionally shown only for partial/errored graphs that render
 * no nodes at all, so it helps with "empty canvas" failures without obscuring
 * regular diagrams that still loaded useful content.
 */
export function computeGraphLoadIssueOverlayState(params: {
    isPartialGraph: boolean;
    graphErrors: GraphLoadError[];
    renderableNodeCount: number;
    /** The file the diagram shows, so that a fault in it is said by its line alone. */
    shownSource?: string;
}): GraphLoadIssueOverlayState | undefined {
    const { isPartialGraph, graphErrors, renderableNodeCount, shownSource } = params;
    if (!isPartialGraph || graphErrors.length === 0 || renderableNodeCount > 0) {
        return undefined;
    }

    const firstMessage = graphErrors[0]?.message?.trim() || 'Graph export completed with recoverable errors.';
    const firstText = graphErrors[0]?.message?.trim() ? graphErrorText({ ...graphErrors[0], message: firstMessage }, shownSource) : firstMessage;
    const extraCount = Math.max(0, graphErrors.length - 1);
    const message = extraCount > 0 ? `${firstText} (+${extraCount} more)` : firstText;
    const hint = NO_NETWORK_DEFINITION_PATTERN.test(firstMessage)
        ? 'Tip: define a top-level @network in this file (not nested inside another function), or open a file that has one.'
        : undefined;

    return {
        title: 'Cannot render diagram from this file',
        message,
        ...(hint ? { hint } : {})
    };
}