/**
 * What the diagram says of the graph it shows, when the graph is not simply
 * the file's: a graph kept from the last build that worked, or a file that
 * built nothing to draw.
 *
 * A file being edited fails to build at every other keystroke. The storage
 * keeps the graph it last built on screen (`wf:staleSince`), and here it is
 * dimmed under a red bar across the top: the first error of the build that
 * failed (`wf:staleError`), the time the diagram on screen was drawn, and
 * "Go to line N", which shows the error in the text beside the diagram. A
 * stale graph is a fault in the file, not a warning about the picture, so
 * the bar is an error's, not a banner's. The graph stays usable: it can be
 * selected, traced and opened, but not edited (the view is read-only while
 * it is stale). The next build that succeeds draws without the marks, which
 * takes the bar and the dimming away: no dismissal, no timer.
 *
 * A file that never built has no graph to keep: a graph with errors and no
 * node to draw gets the card in the middle of the canvas
 * (`computeGraphLoadIssueOverlayState`).
 *
 * Bound in the base module, so every product has both, whatever else it
 * binds of the stock features.
 */
import { NavigateToExternalTargetAction, TYPES, type IActionDispatcher } from '@eclipse-glsp/client';
import { inject, injectable } from 'inversify';
import { WorkflowDiagramMetadata, type StaleGraphError } from '@dialogram/shared';
import { computeGraphLoadIssueOverlayState, type GraphLoadError } from './graph-load-issue-overlay';

/** The page's class while a stale graph is shown, for the stylesheet to dim it. */
export const STALE_GRAPH_CLASS = 'wf-stale-graph';
const STALE_BAR_ID = 'workflow-stale-bar';
const CENTER_ISSUE_ID = 'workflow-center-issue-overlay';
/** GLSP's `jsonOpenerOptions`: how the host shows the file (open-in-place.ts). */
const SHOW_OPTIONS_ARG = 'jsonOpenerOptions';

/** What the bar over a stale graph says. */
export interface StaleGraphState {
    since: number;
    error?: StaleGraphError;
    /** The file the diagram is of, for an error that names none. */
    sourceUri?: string;
}

const isLine = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/** The stale graph the root says it is, or undefined for a graph built from the file as it is. */
export function staleGraphOf(root: unknown): StaleGraphState | undefined {
    const args = (root as { args?: Record<string, unknown> } | undefined)?.args;
    const since = args?.[WorkflowDiagramMetadata.STALE_SINCE];
    if (typeof since !== 'number' || !Number.isFinite(since)) {
        return undefined;
    }
    const raw = args?.[WorkflowDiagramMetadata.STALE_ERROR] as Record<string, unknown> | undefined;
    const message = typeof raw?.message === 'string' ? raw.message.trim() : '';
    const error: StaleGraphError | undefined = message === ''
        ? undefined
        : {
            message,
            ...(typeof raw?.file === 'string' && raw.file.trim() !== '' ? { file: raw.file.trim() } : {}),
            ...(isLine(raw?.line) ? { line: raw.line } : {}),
            ...(isLine(raw?.line) && isLine(raw?.column) ? { column: raw.column } : {}),
            ...(typeof raw?.detail === 'string' && raw.detail.trim() !== '' ? { detail: raw.detail.trim() } : {})
        };
    const sourceUri = typeof args?.sourceUri === 'string' && args.sourceUri.trim() !== '' ? args.sourceUri.trim() : undefined;
    return { since, ...(error ? { error } : {}), ...(sourceUri ? { sourceUri } : {}) };
}

/** The last segment of a path or URI. */
function baseName(file: string): string {
    const parts = file.split(/[\\/]/);
    return decodeSafe(parts[parts.length - 1] || file);
}

function decodeSafe(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/**
 * The error as the bar writes it: where it is, as a compiler writes it
 * (`fir.mlir:42:17: `), then the first line of its message. The whole
 * message is the bar's tooltip.
 */
export function staleErrorText(error: StaleGraphError | undefined): string {
    if (!error) {
        return 'The file no longer builds.';
    }
    let firstLine = error.message.split(/\r?\n/).find(line => line.trim() !== '')?.trim() ?? error.message;
    if (!error.file || !error.line) {
        return firstLine;
    }
    // A message that ends with where it is (`(flow.py, line 3)`) says it
    // once, in front, and one that starts with where it is says it as it is.
    const said = ` (${baseName(error.file)}, line ${error.line})`;
    if (firstLine.endsWith(said)) {
        firstLine = firstLine.slice(0, -said.length);
    }
    if (/^\S+:\d+(?::\d+)?:\s/.test(firstLine)) {
        return firstLine;
    }
    return `${baseName(error.file)}:${error.line}${error.column ? `:${error.column}` : ''}: ${firstLine}`;
}

/** When the diagram on screen was drawn: the time today, the day and time before. */
export function staleSinceText(since: number, now: number = Date.now()): string {
    const drawn = new Date(since);
    const today = new Date(now);
    const sameDay = drawn.getFullYear() === today.getFullYear()
        && drawn.getMonth() === today.getMonth()
        && drawn.getDate() === today.getDate();
    const time = drawn.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return sameDay
        ? `diagram from ${time}`
        : `diagram from ${drawn.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

/** Show the error's line in the text, beside the diagram; undefined when it names no line. */
export function goToErrorAction(state: StaleGraphState): ReturnType<typeof NavigateToExternalTargetAction.create> | undefined {
    const error = state.error;
    const file = error?.file ?? state.sourceUri;
    if (!error?.line || !file) {
        return undefined;
    }
    const at = { line: error.line - 1, character: Math.max(0, (error.column ?? 1) - 1) };
    return NavigateToExternalTargetAction.create({
        uri: file,
        args: {
            [SHOW_OPTIONS_ARG]: JSON.stringify({ selection: { start: at, end: at }, preview: false, preserveFocus: false, beside: true })
        }
    });
}

/** How many nodes the model draws: a graph with errors and none gets the card. */
export function countRenderableNodes(root: unknown): number {
    const stack: unknown[] = Array.isArray((root as { children?: unknown[] } | undefined)?.children)
        ? [...(root as { children: unknown[] }).children]
        : [];
    let count = 0;
    while (stack.length > 0) {
        const current = stack.pop() as { type?: unknown; children?: unknown[] } | undefined;
        if (!current || typeof current !== 'object') {
            continue;
        }
        if (typeof current.type === 'string' && current.type.startsWith('node')) {
            count += 1;
        }
        if (Array.isArray(current.children)) {
            stack.push(...current.children);
        }
    }
    return count;
}

function graphLoadErrorsOf(raw: unknown): GraphLoadError[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw
        .map(entry => {
            const message = typeof entry?.message === 'string' ? entry.message.trim() : '';
            if (message === '') {
                return undefined;
            }
            return {
                message,
                ...(typeof entry.file === 'string' && entry.file.trim() !== '' ? { file: entry.file.trim() } : {}),
                ...(typeof entry.line === 'number' && Number.isFinite(entry.line) ? { line: entry.line } : {}),
                ...(typeof entry.column === 'number' && Number.isFinite(entry.column) ? { column: entry.column } : {}),
                ...(typeof entry.detail === 'string' && entry.detail.trim() !== '' ? { detail: entry.detail.trim() } : {})
            } as GraphLoadError;
        })
        .filter((entry): entry is GraphLoadError => entry !== undefined);
}

function describeError(error: GraphLoadError): string {
    const where = error.file ? `${error.file}${error.line ? `:${error.line}${error.column ? `:${error.column}` : ''}` : ''}` : '';
    const said = where ? `${where}: ${error.message}` : error.message;
    return error.detail ? `${said}\n${error.detail}` : said;
}

@injectable()
export class GraphStatusView {
    @inject(TYPES.IActionDispatcher) protected readonly actionDispatcher!: IActionDispatcher;
    /** Keeps `--wf-stale-bar-height` the bar's, which wraps when the pane narrows. */
    protected barObserver?: ResizeObserver;

    modelRootChanged(root: unknown): void {
        if (typeof document === 'undefined' || !document.body) {
            return;
        }
        const stale = staleGraphOf(root);
        this.renderStaleBar(stale);
        const args = (root as { args?: Record<string, unknown> } | undefined)?.args ?? {};
        const graphErrors = graphLoadErrorsOf(args['wf:errors']);
        const issue = stale
            ? undefined
            : computeGraphLoadIssueOverlayState({
                isPartialGraph: args['wf:partial'] === true || graphErrors.length > 0,
                graphErrors,
                renderableNodeCount: countRenderableNodes(root),
                ...(typeof args.sourceUri === 'string' ? { shownSource: args.sourceUri } : {})
            });
        this.renderCenterIssue(issue, graphErrors);
    }

    protected renderStaleBar(state: StaleGraphState | undefined): void {
        const body = document.body;
        const existing = document.getElementById(STALE_BAR_ID);
        if (!state) {
            this.barObserver?.disconnect();
            this.barObserver = undefined;
            existing?.remove();
            body.classList.remove(STALE_GRAPH_CLASS);
            body.style.removeProperty('--wf-stale-bar-height');
            return;
        }
        // Every model of the stale graph (a selection, a layout) comes here.
        // The bar is an alert, read out whenever its content changes, so it
        // changes only with the error or the graph it names.
        const said = JSON.stringify([state.since, state.error ?? null, state.sourceUri ?? null]);
        if (existing && existing.dataset.said === said) {
            body.classList.add(STALE_GRAPH_CLASS);
            return;
        }
        const bar = existing ?? document.createElement('div');
        bar.dataset.said = said;
        bar.id = STALE_BAR_ID;
        bar.className = 'workflow-stale-bar';
        bar.setAttribute('role', 'alert');

        const icon = document.createElement('i');
        icon.className = 'codicon codicon-error workflow-stale-bar-icon';
        icon.setAttribute('aria-hidden', 'true');

        const text = document.createElement('span');
        text.className = 'workflow-stale-bar-text';
        const lead = document.createElement('strong');
        lead.textContent = 'Build failed.';
        const error = document.createElement('span');
        error.className = 'workflow-stale-bar-error';
        error.textContent = staleErrorText(state.error);
        text.append(lead, ' ', error);
        if (state.error) {
            text.title = describeError(state.error);
        }

        const since = document.createElement('span');
        since.className = 'workflow-stale-bar-since';
        since.textContent = staleSinceText(state.since);
        since.title = 'The diagram shown is the last one the file built.';

        const parts: HTMLElement[] = [icon, text, since];
        const go = goToErrorAction(state);
        if (go && state.error?.line) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'workflow-stale-bar-go';
            button.textContent = `Go to line ${state.error.line}`;
            button.addEventListener('click', () => void this.actionDispatcher.dispatch(go));
            parts.push(button);
        }
        bar.replaceChildren(...parts);
        if (!existing) {
            body.appendChild(bar);
        }
        body.classList.add(STALE_GRAPH_CLASS);
        // The palette and the chip move down by the bar's height, which wraps
        // in a narrow pane.
        this.setBarHeight(bar);
        if (!this.barObserver && typeof ResizeObserver !== 'undefined') {
            this.barObserver = new ResizeObserver(() => {
                const shown = document.getElementById(STALE_BAR_ID);
                if (shown) {
                    this.setBarHeight(shown);
                }
            });
            this.barObserver.observe(bar);
        }
    }

    protected setBarHeight(bar: HTMLElement): void {
        document.body.style.setProperty('--wf-stale-bar-height', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    }

    protected renderCenterIssue(issue: ReturnType<typeof computeGraphLoadIssueOverlayState>, graphErrors: GraphLoadError[]): void {
        const existing = document.getElementById(CENTER_ISSUE_ID);
        if (!issue) {
            existing?.remove();
            return;
        }
        const overlay = existing ?? document.createElement('div');
        overlay.id = CENTER_ISSUE_ID;
        overlay.className = 'workflow-center-issue-overlay';

        const card = document.createElement('div');
        card.className = 'workflow-center-issue-card';
        card.setAttribute('role', 'alert');
        if (graphErrors.length > 0) {
            card.title = graphErrors.map(describeError).join('\n');
        }
        const title = document.createElement('div');
        title.className = 'workflow-center-issue-title';
        title.textContent = issue.title;
        const body = document.createElement('div');
        body.className = 'workflow-center-issue-body';
        body.textContent = issue.message;
        card.append(title, body);
        if (issue.hint) {
            const hint = document.createElement('div');
            hint.className = 'workflow-center-issue-hint';
            hint.textContent = issue.hint;
            card.appendChild(hint);
        }
        overlay.replaceChildren(card);
        if (!existing) {
            document.body.appendChild(overlay);
        }
    }
}
