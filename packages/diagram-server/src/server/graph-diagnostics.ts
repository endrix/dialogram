/**
 * The VS Code Problems-panel collections of graph diagnostics.
 *
 * Extracted from diagram-glsp-module.ts. One collection per name, shared by
 * every session of the product that names it: the storage class is made once
 * per diagram panel, and VS Code warns ("DiagnosticCollection ... already
 * exists") when a name is made twice. Each product names its own
 * (`createWorkflowGlspVscodeServer({ diagnosticCollection })`), so that two
 * products on one copy of the platform, or each on a copy of its own, never
 * make the same name. A collection is keyed by file URI, so per-file routing
 * is unaffected.
 */
const graphDiagnostics = new Map<string, import('vscode').DiagnosticCollection>();

/** The collection when the host names none: the platform's, as it always was. */
export const DEFAULT_DIAGNOSTIC_COLLECTION = 'workflow-graph';

/** The collection called `name`, made on first use. */
export function getGraphDiagnosticsCollection(
    vscode: typeof import('vscode'),
    name: string = DEFAULT_DIAGNOSTIC_COLLECTION
): import('vscode').DiagnosticCollection {
    let collection = graphDiagnostics.get(name);
    if (!collection) {
        collection = vscode.languages.createDiagnosticCollection(name);
        graphDiagnostics.set(name, collection);
    }
    return collection;
}

/**
 * Take the collection called `name` out of the Problems panel, with what it
 * holds: its product has ended. A later use makes it again.
 */
export function disposeGraphDiagnostics(name: string): void {
    graphDiagnostics.get(name)?.dispose();
    graphDiagnostics.delete(name);
}

/**
 * The name of the Problems collection of a session's graph diagnostics: the
 * product's. Bound per session from
 * `createWorkflowGlspVscodeServer({ diagnosticCollection })`.
 */
export const DIAGNOSTIC_COLLECTION = Symbol('DiagnosticCollection');

/**
 * What a graph diagnostic names as its source in the Problems panel ("Fixture
 * Viewer" in `Fixture Viewer(E001)`): the product's name, so that a reader
 * with two products open knows which one is speaking. Bound per session from
 * `createWorkflowGlspVscodeServer({ diagnosticSource })`.
 */
export const DIAGNOSTIC_SOURCE = Symbol('DiagnosticSource');

/** The source when the host names none: the platform's word, as it always was. */
export const DEFAULT_DIAGNOSTIC_SOURCE = 'workflow';
