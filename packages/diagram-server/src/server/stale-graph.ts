/**
 * A failed build keeps the last graph that built.
 *
 * A file being edited fails to build at every other keystroke: a syntax
 * error typed halfway, a name not yet defined. The graph that built a minute
 * before is still the best picture there is of the file, and replacing it
 * with one error node takes away the diagram a reader was working with. So
 * the storage keeps that graph on screen, marked stale (`wf:staleSince`,
 * `wf:staleError`), and the client dims it under a red bar that names the
 * error. The next build that succeeds draws without the marks. A file that
 * never built has no graph to keep, and its failure is drawn as it was.
 *
 * Only the same view is kept: a reader who asks for another workflow, view
 * or instance and gets a failure is not shown the one they left.
 */
import * as path from 'node:path';
import type { GraphDiagnostic, GraphDocument, StaleGraphError } from '@dialogram/shared';
import { GRAPH_NOT_DRAWN } from './graph-problem';
import { INSTANCE_PATH_ARG, ROOT_WORKFLOW_ARG, VIEW_ARG, parseStringListArg } from './graph-load-request-options';

/** The codes of the file-level diagnostics a failure document carries at line 1, which name no line of the error. */
const FILE_LEVEL_FAILURE: ReadonlySet<string | undefined> = new Set(['graph_export_failed', GRAPH_NOT_DRAWN]);

const isLine = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * Whether a build failed: the failure document, or a document that reports
 * errors and has no node to draw. A model source may answer a syntax error
 * with an empty partial graph and the error, which is the graph the card is
 * drawn for. A partial graph with nodes in it is the file's, drawn as it is.
 */
export function buildFailed(doc: Pick<GraphDocument, 'failed' | 'partial' | 'errors' | 'graph'>): boolean {
    if (doc.failed === true) {
        return true;
    }
    const reportsErrors = doc.partial === true || (Array.isArray(doc.errors) && doc.errors.length > 0);
    const nodes = (doc.graph as { nodes?: unknown } | null | undefined)?.nodes;
    return reportsErrors && Array.isArray(nodes) && nodes.length === 0;
}

/** A file an error names, made absolute against the file built when it is relative. */
function resolvedFile(file: string | undefined, builtFile: string | undefined): string | undefined {
    if (!file || !builtFile || path.isAbsolute(file) || /^[a-z][a-z0-9+.-]*:/i.test(file)) {
        return file;
    }
    return path.resolve(path.dirname(builtFile), file);
}

/**
 * The first error of a failed build, as the bar names it: the first one that
 * says where it is (in the document's errors, then its diagnostics), else the
 * first one there is, which the bar names without a line to go to. A file an
 * error names relative to the file built (`builtFile`) is made absolute, so
 * "Go to line N" opens it.
 */
export function firstBuildError(doc: Pick<GraphDocument, 'errors' | 'diagnostics'>, builtFile?: string): StaleGraphError | undefined {
    const error = firstErrorAsReported(doc);
    const file = resolvedFile(error?.file, builtFile);
    return error && file !== error.file ? { ...error, file } : error;
}

function firstErrorAsReported(doc: Pick<GraphDocument, 'errors' | 'diagnostics'>): StaleGraphError | undefined {
    const errors = (Array.isArray(doc.errors) ? doc.errors : [])
        .filter(each => typeof each?.message === 'string' && each.message.trim() !== '');
    const diagnostics = (Array.isArray(doc.diagnostics) ? doc.diagnostics : [])
        .filter((each: GraphDiagnostic) => each.severity === 'error' && typeof each.message === 'string' && each.message.trim() !== '');
    const located = errors.find(each => isLine(each.line));
    if (located) {
        return {
            message: located.message!.trim(),
            ...(located.file ? { file: located.file } : {}),
            line: located.line,
            ...(isLine(located.column) ? { column: located.column } : {})
        };
    }
    const diagnostic = diagnostics.find(each => isLine(each.startLine) && !FILE_LEVEL_FAILURE.has(each.code));
    if (diagnostic) {
        return {
            message: diagnostic.message.trim(),
            ...(diagnostic.uri ? { file: diagnostic.uri } : {}),
            line: diagnostic.startLine,
            ...(isLine(diagnostic.startColumn) ? { column: diagnostic.startColumn } : {})
        };
    }
    const first = errors[0];
    if (first) {
        return { message: first.message!.trim(), ...(first.file ? { file: first.file } : {}), ...(first.detail ? { detail: first.detail } : {}) };
    }
    const anyDiagnostic = diagnostics[0];
    return anyDiagnostic ? { message: anyDiagnostic.message.trim(), ...(anyDiagnostic.uri ? { file: anyDiagnostic.uri } : {}) } : undefined;
}

/**
 * Whether an operation would change the file while the graph on screen is
 * stale: every operation but those that only change the view (`viewOnly`:
 * placing, routing, laying out, opening a node, a bus), and a compound of
 * which any part would. A stale graph no longer matches the file, so an
 * edit taken from it would be written at places the file no longer has.
 */
export function changesFileWhileStale(operation: { kind: string; operationList?: unknown }, viewOnly: ReadonlySet<string>): boolean {
    if (Array.isArray(operation.operationList)) {
        return operation.operationList.some(each => changesFileWhileStale(each as { kind: string }, viewOnly));
    }
    return !viewOnly.has(operation.kind);
}

/** What a request names of the view it asks for, where it names it. */
function namedView(opts: Record<string, unknown>): { network?: string; root?: string; instance?: string; view?: string } {
    const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
    const instance = parseStringListArg(opts[INSTANCE_PATH_ARG]);
    const view = opts[VIEW_ARG];
    return {
        network: text(opts.networkName),
        root: text(opts[ROOT_WORKFLOW_ARG]),
        instance: instance.length > 0 ? instance.join('/') : undefined,
        view: view === undefined ? undefined : typeof view === 'string' ? text(view) : JSON.stringify(view)
    };
}

/**
 * Whether a failed request asks for the view the kept graph is of: what it
 * names (workflow, root, instance path, view) is what the kept one was built
 * for. What it leaves unnamed (a refresh by the host names nothing) is the
 * view on screen.
 */
export function asksForKeptView(kept: Record<string, unknown>, failed: Record<string, unknown>): boolean {
    const was = namedView(kept);
    const asked = namedView(failed);
    return (Object.keys(asked) as Array<keyof typeof asked>)
        .every(key => asked[key] === undefined || asked[key] === was[key]);
}

/** The kept graph, marked stale since it was drawn, with the error of the build that failed. */
export function staleDocument<T extends GraphDocument>(kept: T, since: number, error: StaleGraphError | undefined): T {
    return { ...kept, stale: { since, ...(error ? { error } : {}) } };
}
