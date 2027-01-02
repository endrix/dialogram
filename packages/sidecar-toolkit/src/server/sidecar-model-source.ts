/**
 * Sidecar Diagram Model Source (sidecar-export path)
 *
 * `DiagramModelSource` implementation that acquires a workflow/network graph document from the
 * sidecar's graph-export op (the sidecar-export acquisition strategy). Configured entirely by a
 * product-neutral {@link SidecarRuntimeConfig}. The CLI-plan acquisition strategy lives in
 * `CliGraphModelSource`, which composes this class as its static-sidecar fallback.
 */

import 'reflect-metadata';

import * as path from 'node:path';
import { URI } from 'vscode-uri';
import type {
    DiagramModelSource,
    GraphDiagnostic,
    GraphDocument,
    GraphNodeIdentity,
    GraphSourceAnalysis,
    ModelSourceOptions
} from '@dialogram/shared';
import { inactiveNodesOf, isBoundaryNodeKind } from '@dialogram/shared';
import {
    GRAPH_SOURCE_URI_ARG,
    INSTANCE_PATH_ARG,
    ROOT_WORKFLOW_ARG,
    deriveTrailFallback,
    normalizeGraphLoadErrors,
    parseStringListArg,
    shouldRetryTrailFallback,
    viewIsOfInstance,
    VIEW_ARG,
    parseViewArg
} from '@dialogram/diagram-server/server/graph-load-request-options';
import {
    pickDefaultWorkflowName,
    resolveWorkflowDefinitionRange,
    analyzeWorkflowRelationships,
    callerScanSourceFiles,
    discoverCrossFileWorkflowCallers,
    buildViewerOverlayAstPathCandidates,
    buildViewerOverlaySignatureCandidates,
    buildViewerOverlayNodeIdentityCandidates,
    resolveViewerOverlayActiveEntityName,
    normalizeWorkflowReferenceName
} from './source-analysis';
import { normalizeSourceUriKey } from '@dialogram/diagram-server/server/uri-keys';
import { findPackageRootForFile } from './source-files';
import { graphPayloadToDoc } from './graph-payload-to-doc';
import {
    type SidecarRuntimeConfig,
    sidecarOp,
    getSidecarCommand,
    getGraphLoadTimeoutMs,
    graphLoadTimeoutHint
} from './sidecar-runtime-config';
import { DEFAULT_EXPORT_OP, invokeSidecar } from '../sidecar-transport';

/**
 * `GraphDocument` plus the request options `finishLoadFromDoc` must continue with. Usually
 * identical to the caller's options, but the breadcrumb-trail retry can substitute a
 * different graph source/root workflow/instance path than originally requested.
 */
export interface SidecarModelSourceResult extends GraphDocument {
    resolvedOptions: Record<string, unknown>;
}

/**
 * Turn a graph-doc's node list into neutral {@link GraphNodeIdentity}s (label→instance,
 * type→definition). A unit's own ports are left out: their label is a port's name, not an
 * instance's, and a nested workflow whose input shares a running instance's name would be
 * taken to hold that instance. So is a node that takes no part in what runs.
 */
export function nodeIdentitiesFromDoc(doc: any): GraphNodeIdentity[] | undefined {
    const nodes = Array.isArray(doc?.graph?.nodes) ? doc.graph.nodes : undefined;
    if (!nodes) {
        return undefined;
    }
    const inactive = inactiveNodesOf(doc.graph);
    const identities: GraphNodeIdentity[] = [];
    for (const node of nodes) {
        if (!node || typeof node !== 'object' || isBoundaryNodeKind(node.kind) || inactive.has(String(node.id))) {
            continue;
        }
        const instanceName = typeof node.label === 'string' ? node.label.trim() : '';
        const definitionName = typeof node.type === 'string' ? node.type.trim() : '';
        identities.push({ instanceName, ...(definitionName !== '' ? { definitionName } : {}) });
    }
    return identities;
}

/**
 * Acquires workflow/network graph documents via the sidecar's graph-export op.
 */
export class SidecarModelSource implements DiagramModelSource {

    constructor(private readonly cfg: SidecarRuntimeConfig) {}

    /** Language-specific source-analysis capabilities, delegating to the moved
     *  analysis module. Unless `navigation` is `'python'`, the two that walk the
     *  workspace's Python files answer empty: for a runtime whose "used by" comes
     *  from its own hierarchy export, a `.py` scan finds nothing and costs a walk. */
    readonly analysis: GraphSourceAnalysis = {
        findPackageRootForFile,
        pickDefaultWorkflowName,
        resolveWorkflowDefinitionRange,
        analyzeWorkflowRelationships,
        collectSourceFilesUnderRoots: this.cfg.navigation !== 'python'
            ? async () => []
            : callerScanSourceFiles,
        discoverCrossFileWorkflowCallers: this.cfg.navigation !== 'python'
            ? async () => []
            : discoverCrossFileWorkflowCallers,
        buildOverlayAstPathCandidates: buildViewerOverlayAstPathCandidates,
        buildOverlaySignatureCandidates: buildViewerOverlaySignatureCandidates,
        buildOverlayNodeIdentityCandidates: buildViewerOverlayNodeIdentityCandidates,
        resolveOverlayActiveEntityName: resolveViewerOverlayActiveEntityName,
        normalizeWorkflowReferenceName,
        ...(this.cfg.recordedErrorStatus ? { overlayErrorStatus: this.cfg.recordedErrorStatus } : {}),
        ...(this.cfg.recordedFiringOutcomes ? { overlayFiringOutcomes: this.cfg.recordedFiringOutcomes } : {})
    };

    /**
     * Acquire the graph document for `sourceUri` via the sidecar graph-export op, with the
     * breadcrumb-trail retry and a graph-export failure document when the sidecar can't produce one.
     */
    async getGraph(sourceUri: string, options: ModelSourceOptions): Promise<SidecarModelSourceResult | undefined> {
        const opts = options.requestOptions ?? {};
        let resolvedOpts: Record<string, unknown> = opts;
        const workflowFilePath = URI.parse(sourceUri).fsPath;
        const graphSourceUri = typeof opts[GRAPH_SOURCE_URI_ARG] === 'string' && String(opts[GRAPH_SOURCE_URI_ARG]).trim() !== ''
            ? normalizeSourceUriKey(String(opts[GRAPH_SOURCE_URI_ARG]).trim())
            : sourceUri;
        const graphFilePath = URI.parse(graphSourceUri).fsPath;

        // A view of the instance it was reached through is asked of the root,
        // by the path of instances: by name, the file answers for the
        // definition it holds under that name, which for a unit made per
        // instance is another one. Only when the root has no answer is the
        // file asked, as for any view.
        /** The request that asks the root, by the path of instances, for what `opts` asks a file by name. */
        const ofRoot = (via: { graphSourceUri: string; rootWorkflowName: string; instancePath: string[] }): Record<string, unknown> => ({
            ...opts,
            [GRAPH_SOURCE_URI_ARG]: via.graphSourceUri,
            [ROOT_WORKFLOW_ARG]: via.rootWorkflowName,
            [INSTANCE_PATH_ARG]: via.instancePath
        });
        const viaInstance = viewIsOfInstance(opts) ? deriveTrailFallback(sourceUri, opts) : undefined;
        let sidecarResult: { graph?: Record<string, unknown>; error?: string; warning?: string } | undefined;
        if (viaInstance) {
            const instanceOpts = ofRoot(viaInstance);
            const answered = await this.tryLoadGraphFromSidecar(URI.parse(viaInstance.graphSourceUri).fsPath, instanceOpts);
            if (answered.graph) {
                sidecarResult = answered;
                resolvedOpts = instanceOpts;
            } else {
                // The file is asked next. Whatever it says, the reader is
                // told that the root had no answer, and why: what the file
                // shows is the definition's, not this instance's.
                const whyNot = answered.error ?? 'the root gave no graph';
                const byName = await this.tryLoadGraphFromSidecar(graphFilePath, opts);
                sidecarResult = byName.graph
                    ? {
                        ...byName,
                        graph: {
                            ...byName.graph,
                            errors: [
                                ...normalizeGraphLoadErrors(byName.graph.errors),
                                {
                                    message: `This is the view of the definition in ${workflowFilePath}, not of the instance `
                                        + `${viaInstance.instancePath.join(' / ')}: ${whyNot}`,
                                    severity: 'warning',
                                    code: 'view_of_definition',
                                    file: workflowFilePath
                                }
                            ]
                        }
                    }
                    // Neither answered: the instance's answer first, as it
                    // was asked first and the view is the instance's (a
                    // file that does not load says so there, by its line).
                    : { ...byName, error: `${whyNot} (asked of its file by name next: ${byName.error ?? 'no graph'})` };
            }
        }
        sidecarResult ??= await this.tryLoadGraphFromSidecar(graphFilePath, opts);
        // The same question is not asked twice: the path of instances was the first.
        if (!viaInstance && (!sidecarResult.graph || shouldRetryTrailFallback(sidecarResult, opts))) {
            const retry = deriveTrailFallback(sourceUri, opts);
            if (retry) {
                const retryOpts = ofRoot(retry);
                const retriedResult = await this.tryLoadGraphFromSidecar(URI.parse(retry.graphSourceUri).fsPath, retryOpts);
                // Preserve the original partial graph if retry fails to produce a graph.
                if (retriedResult.graph || !sidecarResult.graph) {
                    sidecarResult = retriedResult;
                    resolvedOpts = retryOpts;
                }
            }
        }
        if (sidecarResult.graph) {
            const doc = this.graphPayloadToDoc(sidecarResult.graph);
            // `graphPayloadToDoc` reshapes the raw sidecar payload -- diagnostics must still see the
            // pre-transform payload, so pass it alongside the transformed doc.
            return this.attachDiagnostics({ ...doc, resolvedOptions: resolvedOpts }, sidecarResult.graph);
        }

        const failureLabel = this.cfg.graphExportFailureLabel ?? 'Graph export failed';
        const message = `${failureLabel}${sidecarResult.error ? `: ${sidecarResult.error}` : ''}`;
        void this.showGraphExportError(message);
        return this.attachDiagnostics(
            { ...this.createGraphExportFailureDoc(workflowFilePath, resolvedOpts, message), resolvedOptions: resolvedOpts },
            this.graphExportFailureDiagnosticsPayload(workflowFilePath, message)
        );
    }

    /**
     * Attach normalized `diagnostics` to a result, computed from the same payload storage's old
     * `publishGraphDiagnostics` walked: the pre-transform `rawPayload` when present, else the
     * returned `graph`.
     */
    attachDiagnostics(result: SidecarModelSourceResult, rawPayload?: unknown): SidecarModelSourceResult {
        let payload = rawPayload && typeof rawPayload === 'object'
            ? rawPayload as Record<string, unknown>
            : (result.graph && typeof result.graph === 'object' ? result.graph as Record<string, unknown> : {});
        // A document's own `errors` sit beside `graph`, not in it, so the walk
        // over the graph never sees them: on the CLI path a Python runtime's
        // load errors stay in the overlay, and diagnostics-parity.test.ts pins
        // that. A compiler's errors are a different matter, and a product that
        // says so gets them in the Problems panel with their file and line.
        if (this.cfg.documentErrorsToProblems && !rawPayload) {
            const docErrors = Array.isArray((result as { errors?: unknown }).errors) ? (result as { errors: unknown[] }).errors : [];
            if (docErrors.length > 0) {
                const graphErrors = Array.isArray(payload.errors) ? payload.errors : [];
                payload = { ...payload, errors: [...docErrors, ...graphErrors] };
            }
        }
        return { ...result, diagnostics: this.normalizeGraphDiagnostics(payload) };
    }

    /**
     * Normalize a raw sidecar/CLI graph payload into neutral {@link GraphDiagnostic}s -- lifted
     * verbatim from `WorkflowSourceModelStorage#publishGraphDiagnostics`'s walk.
     */
    private normalizeGraphDiagnostics(graphPayload: Record<string, unknown> | undefined): GraphDiagnostic[] {
        const out: GraphDiagnostic[] = [];
        const severityOf = (s: unknown): GraphDiagnostic['severity'] =>
            s === 'warning' ? 'warning' : s === 'info' ? 'info' : 'error';
        const add = (file: unknown, line: unknown, column: unknown, message: string, severity: unknown, code: unknown): void => {
            const entry: GraphDiagnostic = { severity: severityOf(severity), message };
            if (typeof file === 'string' && file.trim() !== '') {
                entry.uri = file;
            }
            if (typeof line === 'number' && Number.isFinite(line)) {
                entry.startLine = line;
            }
            if (typeof column === 'number' && Number.isFinite(column)) {
                entry.startColumn = column;
            }
            if (typeof code === 'string' && code.trim() !== '') {
                entry.code = code.trim();
            }
            out.push(entry);
        };
        const collectElements = (elements: unknown): void => {
            if (!Array.isArray(elements)) {
                return;
            }
            for (const el of elements) {
                if (!el || typeof el !== 'object') {
                    continue;
                }
                const meta = (el as any).metadata ?? (el as any).meta;
                const diags = meta && Array.isArray(meta.diagnostics) ? meta.diagnostics : [];
                if (diags.length === 0) {
                    continue;
                }
                const loc = (el as any).location ?? (el as any).source;
                const file = loc && typeof loc === 'object' ? (loc as any).file : undefined;
                const line = loc && typeof loc === 'object' ? (loc as any).line : undefined;
                const column = loc && typeof loc === 'object' ? (loc as any).column : undefined;
                for (const d of diags) {
                    if (!d || typeof d !== 'object') {
                        continue;
                    }
                    const message = typeof (d as any).message === 'string' ? (d as any).message.trim() : '';
                    if (message === '') {
                        continue;
                    }
                    add(file, line, column, message, (d as any).severity, (d as any).code);
                }
            }
        };
        const walk = (payload: Record<string, unknown> | undefined): void => {
            if (!payload || typeof payload !== 'object') {
                return;
            }
            for (const err of normalizeGraphLoadErrors(payload.errors)) {
                add(err.file, err.line, err.column, err.message, err.severity, err.code);
            }
            collectElements(payload.nodes);
            collectElements(payload.edges);
            collectElements(payload.subgraphs ?? payload.scopes);
            if (Array.isArray(payload.children)) {
                for (const child of payload.children) {
                    if (child && typeof child === 'object' && (child as any).graph) {
                        walk((child as any).graph as Record<string, unknown>);
                    }
                }
            }
        };
        walk(graphPayload);
        return out;
    }

    /**
     * Resolve node identities for a workflow via the sidecar. The sidecar-export runtime stops at
     * the sidecar (no CLI fallback); returns undefined when it can't produce a node list.
     */
    async getNodeIdentities(sourceUri: string, options: ModelSourceOptions): Promise<GraphNodeIdentity[] | undefined> {
        const opts = options.requestOptions ?? {};
        const filePath = URI.parse(sourceUri).fsPath;
        const workflowName = typeof opts.networkName === 'string' && opts.networkName.trim() !== ''
            ? opts.networkName.trim()
            : '';

        const sidecarResult = await this.tryLoadGraphFromSidecar(filePath, { networkName: workflowName });
        if (sidecarResult.graph) {
            return nodeIdentitiesFromDoc(this.graphPayloadToDoc(sidecarResult.graph));
        }
        return undefined;
    }

    /**
     * Produce a well-formed failure document when acquisition is impossible. Neutral seam method
     * (see `DiagramModelSource`); delegates to {@link createGraphExportFailureDoc} with no context.
     */
    createFailureDocument(sourceUri: string, message: string): GraphDocument {
        let filePath = sourceUri;
        try {
            filePath = URI.parse(sourceUri).fsPath;
        } catch {
            // Fall back to the raw string when it isn't a parseable URI.
        }
        return this.createGraphExportFailureDoc(filePath, {}, message);
    }

    /**
     * The synthetic file-level diagnostic published on every hard-failure branch alongside
     * {@link createGraphExportFailureDoc}'s error-node document, preserving the
     * `graph_export_failed` code the Problems panel keys on.
     */
    graphExportFailureDiagnosticsPayload(workflowFilePath: string, message: string): Record<string, unknown> {
        return {
            errors: [
                {
                    severity: 'error',
                    code: 'graph_export_failed',
                    message,
                    location: { file: workflowFilePath, line: 1, column: 1 }
                }
            ]
        };
    }

    /**
     * Last-resort static graph when the runtime CLI `plan` path can't produce one. The static
     * sidecar still parses the source, so structure renders rather than collapsing to an error node.
     * Returns the fallback document plus the raw (pre-transform) payload diagnostics must consume,
     * or undefined if the static sidecar couldn't produce one either. Used by `CliGraphModelSource`.
     */
    async renderStaticSidecarFallback(
        graphFilePath: string,
        opts: Record<string, unknown>,
        workflowFilePath: string,
        runtimeError?: string
    ): Promise<{ doc: GraphDocument; rawDiagnosticsPayload: Record<string, unknown> } | undefined> {
        const fallback = await this.tryLoadGraphFromSidecar(graphFilePath, opts);
        if (!fallback.graph) {
            return undefined;
        }
        const graph = runtimeError && runtimeError.trim() !== ''
            ? {
                  ...fallback.graph,
                  partial: true,
                  errors: [
                      ...normalizeGraphLoadErrors((fallback.graph as Record<string, unknown>).errors),
                      {
                          severity: 'error',
                          code: 'runtime_plan_failed',
                          message: `Showing statically-parsed structure; the runtime could not elaborate this workflow: ${runtimeError.trim()}`,
                          file: workflowFilePath,
                          line: 1,
                          column: 1
                      }
                  ]
              }
            : fallback.graph;
        return { doc: this.graphPayloadToDoc(graph), rawDiagnosticsPayload: graph };
    }

    /**
     * Try to acquire the graph via the sidecar's graph-export op. Public: also used by
     * `CliGraphModelSource` for its static-sidecar fallback and child-workflow identity resolution.
     */
    async tryLoadGraphFromSidecar(
        filePath: string,
        opts: Record<string, unknown>
    ): Promise<{ graph?: Record<string, unknown>; error?: string; warning?: string }> {
        // A read-only config has no sidecar to ask: the CLI's answer is the
        // only one, and a plan that failed stays a failure.
        if (this.cfg.readOnly) {
            return { error: 'This profile has no sidecar: the graph is read from the CLI alone.' };
        }
        try {
            const vscode = require('vscode') as typeof import('vscode');
            const sidecarCmd = getSidecarCommand(this.cfg, vscode, vscode.Uri.file(filePath));
            const networkName = typeof opts.networkName === 'string' && opts.networkName.trim() !== ''
                ? opts.networkName.trim()
                : undefined;
            const rootWorkflow = typeof opts[ROOT_WORKFLOW_ARG] === 'string' && String(opts[ROOT_WORKFLOW_ARG]).trim() !== ''
                ? String(opts[ROOT_WORKFLOW_ARG]).trim()
                : undefined;
            const instancePath = parseStringListArg(opts[INSTANCE_PATH_ARG]);
            const requestArgs: Record<string, unknown> = {};
            if (this.cfg.graphAcquisition === 'sidecar-export' && instancePath.length > 0 && rootWorkflow) {
                requestArgs.rootNetwork = rootWorkflow;
                requestArgs.instancePath = instancePath;
            } else if (networkName) {
                requestArgs.network = networkName;
            }
            const view = parseViewArg(opts[VIEW_ARG]);
            if (view) {
                requestArgs.view = view;
            }
            // The product's graph-export op, else the one every sidecar answers to.
            const result = await invokeSidecar({
                command: sidecarCmd,
                file: filePath,
                op: sidecarOp(this.cfg, this.cfg.exportOp ?? DEFAULT_EXPORT_OP),
                args: requestArgs,
                // Bounded on purpose. Acquisition imports the user's module, so anything that
                // module does at import time can hang the child — and this load is what the
                // "model loading" notification is waiting on, so a child that never exits is a
                // notification that never leaves and a diagram that never opens.
                timeoutMs: getGraphLoadTimeoutMs(this.cfg, vscode, vscode.Uri.file(filePath))
            });
            if (!result.ok) {
                // A process failure already names the command; a refused or garbled answer does not.
                const error = result.failure === 'rejected' || result.failure === 'invalid-json'
                    ? `${sidecarCmd}: ${result.message ?? 'sidecar returned non-ok status'}`
                    : result.message ?? `${sidecarCmd}: the graph export failed`;
                return { error: result.timedOut ? `${error} ${graphLoadTimeoutHint(this.cfg)}` : error };
            }
            const response = result.response;
            if (!response) {
                return { error: `${sidecarCmd}: the graph export produced no output` };
            }
            const graph = response?.diagnostic?.graph;
            if (!graph || typeof graph !== 'object') {
                return { error: `${sidecarCmd}: response missing diagnostic.graph payload` };
            }
            const graphErrors = normalizeGraphLoadErrors(response?.diagnostic?.errors);
            const isPartialGraph = response?.diagnostic?.partial === true;
            return {
                graph: {
                    ...(graph as Record<string, unknown>),
                    ...(isPartialGraph ? { partial: true } : {}),
                    ...(graphErrors.length > 0 ? { errors: graphErrors } : {})
                },
                ...((isPartialGraph || graphErrors.length > 0)
                    ? { warning: graphErrors[0]?.message ?? 'Graph export completed with recoverable errors.' }
                    : {})
            };
        } catch (err) {
            return { error: err instanceof Error ? err.message : String(err) };
        }
    }

    /**
     * Normalize a raw sidecar/CLI graph payload into the `{version, graph: {...}}` doc shape.
     * Delegates to the moved {@link graphPayloadToDoc}. Public: also used by `CliGraphModelSource`
     * and re-homed tests that call it directly.
     */
    graphPayloadToDoc(graphPayload: Record<string, unknown>): GraphDocument {
        return graphPayloadToDoc(graphPayload);
    }

    /** Build the single-error-node fallback document used when the sidecar can't produce a graph. */
    createGraphExportFailureDoc(
        filePath: string,
        opts: Record<string, unknown>,
        message: string
    ): GraphDocument {
        const requestedWorkflowName = typeof opts.networkName === 'string' && opts.networkName.trim() !== ''
            ? opts.networkName.trim()
            : undefined;
        const fallbackGraphName = requestedWorkflowName
            ?? path.basename(filePath, path.extname(filePath))
            ?? 'python';
        const normalizedMessage = message.trim() !== '' ? message.trim() : 'Graph export failed.';
        return {
            version: '1',
            partial: true,
            // The build failed: a file that built before keeps that graph
            // instead of this one (the storage's stale-graph.ts).
            failed: true,
            errors: [{ message: normalizedMessage, file: filePath }],
            graph: {
                id: `wf:${fallbackGraphName}`,
                nodes: [
                    {
                        id: '__graph_export_error__',
                        kind: 'task',
                        label: 'Graph export failed',
                        type: 'LoadError',
                        scope: '',
                        ports: [],
                        meta: {
                            isErrored: true,
                            errorMessage: normalizedMessage
                        }
                    }
                ],
                edges: [],
                subgraphs: [],
                // Nothing was drawn, so nothing can be edited: no palette tools,
                // no ports to add in the panel, no editing in the menu. The
                // view comes back as it was once its file exports again.
                meta: { readOnly: true }
            }
        };
    }

    async showGraphExportError(message: string): Promise<void> {
        try {
            const vscode = await import('vscode');
            await vscode.window.showErrorMessage(message);
        } catch {
            // Ignore when VS Code UI is unavailable in tests.
        }
    }
}
