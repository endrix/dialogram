/**
 * A failed build keeps the last graph that built, marked stale.
 *
 * A file being edited fails to build at every other keystroke. The storage
 * keeps the graph it last built for the same view, marked with when it was
 * drawn and the first error of the build that failed; the root carries both
 * (`wf:staleSince`, `wf:staleError`) and is read-only while it lasts. A file
 * that never built, or a failure of another view, is drawn as it was.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { EDIT_CHANGED_SINCE, EditOutcomeAction, WorkflowDiagramMetadata, type DiagramModelSource, type GraphDocument } from '@dialogram/shared';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { asksForKeptView, buildFailed, changesFileWhileStale, firstBuildError } from '../src/server/stale-graph';
import { STALE_GRAPH_EDIT_REFUSED, WorkflowOperationActionHandler, staleGraphViewOperations } from '../src/server/operation-action-handler';

const SOURCE = 'file:///w/flow.py';

const built = (label: string): GraphDocument =>
    ({ version: '1', graph: { id: 'wf:main', nodes: [{ id: label, kind: 'task', label, scope: '', ports: [] }], edges: [] } }) as unknown as GraphDocument;

const failure = (error: Record<string, unknown> = { message: 'SyntaxError: invalid syntax', file: '/w/flow.py', line: 12, column: 5 }): GraphDocument =>
    ({
        version: '1',
        partial: true,
        failed: true,
        errors: [error],
        diagnostics: [{ severity: 'error', message: 'Graph export failed', code: 'graph_export_failed', startLine: 1, startColumn: 1 }],
        graph: { id: 'wf:main', nodes: [{ id: '__graph_export_error__', kind: 'task', label: 'Graph export failed', scope: '', ports: [] }], edges: [] }
    }) as unknown as GraphDocument;

function storageAnswering(answers: GraphDocument[]) {
    const drawn: Array<{ doc: any; opts: Record<string, unknown> }> = [];
    const storage = new WorkflowSourceModelStorage() as any;
    storage.injectedModelSource = { getGraph: async () => answers.shift() } satisfies DiagramModelSource;
    storage.publishGraphDiagnostics = async () => undefined;
    storage.finishLoadFromDoc = async (doc: any, _uri: string, _file: string, opts: Record<string, unknown>) => {
        drawn.push({ doc, opts });
    };
    const load = (options: Record<string, unknown> = {}) =>
        storage.loadSourceModel({ kind: 'requestModel', requestId: 'r', options: { sourceUri: SOURCE, ...options } }) as Promise<void>;
    return { load, drawn, storage };
}

describe('a build that failed', () => {
    it('is the failure document, or errors with nothing to draw', () => {
        expect(buildFailed(failure())).toBe(true);
        const empty = { partial: true, errors: [{ message: "expected ':'", line: 15 }], graph: { id: 'calpy_actor', nodes: [], edges: [] } };
        expect(buildFailed(empty as unknown as GraphDocument)).toBe(true);
        expect(buildFailed({ errors: [{ message: 'bad' }], graph: { nodes: [] } } as unknown as GraphDocument)).toBe(true);
    });

    it('is not a partial graph with nodes, an empty graph with no error, or a graph of another shape', () => {
        expect(buildFailed({ ...built('a'), partial: true, errors: [{ message: 'NameError' }] } as GraphDocument)).toBe(false);
        expect(buildFailed({ graph: { nodes: [] } } as unknown as GraphDocument)).toBe(false);
        expect(buildFailed({ partial: true, errors: [{ message: 'bad' }], graph: { operations: {} } } as unknown as GraphDocument)).toBe(false);
    });
});

describe('the first error of a failed build', () => {
    it('is the first that says where it is', () => {
        expect(firstBuildError(failure())).toEqual({ message: 'SyntaxError: invalid syntax', file: '/w/flow.py', line: 12, column: 5 });
    });

    it('is read from the diagnostics when the errors name no line, but not from the file-level one at line 1', () => {
        const doc = {
            errors: [{ message: 'Graph export failed: wfpy exited 1', file: '/w/flow.py' }],
            diagnostics: [
                { severity: 'error', message: 'Graph export failed: wfpy exited 1', code: 'graph_export_failed', startLine: 1, startColumn: 1 },
                { severity: 'warning', message: 'unused name', startLine: 3 },
                { severity: 'error', message: 'expected an indented block', uri: '/w/flow.py', startLine: 8, startColumn: 4 }
            ]
        } as unknown as GraphDocument;
        expect(firstBuildError(doc)).toEqual({ message: 'expected an indented block', file: '/w/flow.py', line: 8, column: 4 });
    });

    it('names a file relative to the file built as an absolute one, and leaves the others', () => {
        expect(firstBuildError(failure({ message: 'bad', file: 'lib/helper.py', line: 2 }), '/w/flow.py')?.file).toBe('/w/lib/helper.py');
        expect(firstBuildError(failure({ message: 'bad', file: '/x/helper.py', line: 2 }), '/w/flow.py')?.file).toBe('/x/helper.py');
        expect(firstBuildError(failure({ message: 'bad', file: 'file:///x/helper.py', line: 2 }), '/w/flow.py')?.file).toBe('file:///x/helper.py');
        expect(firstBuildError(failure({ message: 'bad', file: 'helper.py', line: 2 }))?.file).toBe('helper.py');
    });

    it('names no line when none of them says where it is', () => {
        const doc = failure({ message: 'Graph export failed: wfpy exited 1', file: '/w/flow.py' });
        expect(firstBuildError(doc)).toEqual({ message: 'Graph export failed: wfpy exited 1', file: '/w/flow.py' });
        expect(firstBuildError({} as GraphDocument)).toBeUndefined();
    });
});

describe('the view a failed request asks for', () => {
    it('is the kept one when it names nothing, or what the kept one was built for', () => {
        expect(asksForKeptView({ networkName: 'main' }, {})).toBe(true);
        expect(asksForKeptView({ networkName: 'main' }, { networkName: 'main' })).toBe(true);
        expect(asksForKeptView({ networkName: 'main', 'wf:view': 'synth' }, { 'wf:view': 'synth' })).toBe(true);
    });

    it('is another one when it names another workflow, view or instance', () => {
        expect(asksForKeptView({ networkName: 'main' }, { networkName: 'helper' })).toBe(false);
        expect(asksForKeptView({ networkName: 'main' }, { 'wf:view': 'synth' })).toBe(false);
        expect(asksForKeptView({ 'cal:instancePath': ['a'] }, { 'cal:instancePath': ['b'] })).toBe(false);
    });
});

describe('a failed build', () => {
    it('keeps the graph the view last built, stale since it was drawn, with the error', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-12-02T14:02:00Z'));
            const { load, drawn, storage } = storageAnswering([built('a'), failure(), failure()]);
            await load({ networkName: 'main' });
            vi.setSystemTime(new Date('2026-12-02T14:09:00Z'));
            await load();
            await load({ networkName: 'main' });
            const drawnAt = Date.parse('2026-12-02T14:02:00Z');
            expect(drawn[1].doc.graph.nodes[0].id).toBe('a');
            expect(drawn[1].doc.stale).toEqual({ since: drawnAt, error: { message: 'SyntaxError: invalid syntax', file: '/w/flow.py', line: 12, column: 5 } });
            expect(drawn[1].opts).toEqual(drawn[0].opts);
            // A second failure says the same time: the age of the graph shown.
            expect(drawn[2].doc.stale.since).toBe(drawnAt);
            // What the reader's own changes rebuild from is the stale one.
            expect(storage.lastDocument.doc.stale.since).toBe(drawnAt);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the graph when the build reports errors and draws nothing', async () => {
        const empty = {
            version: '1',
            partial: true,
            errors: [{ message: "expected ':' (calpy_actor.py, line 15)", file: '/w/flow.py', line: 15 }],
            graph: { id: 'flow', nodes: [], edges: [] }
        } as unknown as GraphDocument;
        const { load, drawn } = storageAnswering([built('a'), empty]);
        await load();
        await load();
        expect(drawn[1].doc.graph.nodes[0].id).toBe('a');
        expect(drawn[1].doc.stale.error).toEqual({ message: "expected ':' (calpy_actor.py, line 15)", file: '/w/flow.py', line: 15 });
    });

    it('draws its failure for a file that never built, and for another view', async () => {
        const never = storageAnswering([failure()]);
        await never.load();
        expect(never.drawn[0].doc.failed).toBe(true);
        expect(never.drawn[0].doc.stale).toBeUndefined();

        const other = storageAnswering([built('a'), failure()]);
        await other.load({ networkName: 'main' });
        await other.load({ networkName: 'helper' });
        expect(other.drawn[1].doc.failed).toBe(true);
    });

    it('takes what else the failed request chose, so a later rebuild asks for it', async () => {
        const { load, drawn, storage } = storageAnswering([built('a'), failure()]);
        await load({ networkName: 'main' });
        await load({ 'wf:selectedRunId': 'r2' });
        expect(drawn[1].doc.graph.nodes[0].id).toBe('a');
        expect(drawn[1].opts).toMatchObject({ networkName: 'main', 'wf:selectedRunId': 'r2' });
        expect(storage.lastDocument.opts).toMatchObject({ networkName: 'main', 'wf:selectedRunId': 'r2' });
    });

    it('is forgotten by the next build that succeeds', async () => {
        const { load, drawn } = storageAnswering([built('a'), failure(), built('b'), failure()]);
        await load();
        await load();
        await load();
        await load();
        expect(drawn[2].doc.stale).toBeUndefined();
        expect(drawn[2].doc.graph.nodes[0].id).toBe('b');
        // The graph kept now is the newer one.
        expect(drawn[3].doc.graph.nodes[0].id).toBe('b');
        expect(drawn[3].doc.stale).toBeDefined();
    });
});

describe('the root of a stale graph', () => {
    const rootArgs = (doc: Partial<PyGraphDocument>): Record<string, unknown> =>
        new GraphGModelSource({} as any).transform({
            version: '1',
            graph: { id: 'root', nodes: [{ id: 'node:a', kind: 'task', label: 'a', scope: 'root', ports: [] }], edges: [] },
            ...doc
        } as PyGraphDocument).graph.args as Record<string, unknown>;

    it('says since when and why, and is read-only, whatever the view allowed', () => {
        const error = { message: 'SyntaxError: invalid syntax', file: '/w/flow.py', line: 12 };
        const args = rootArgs({
            stale: { since: 1_700_000_000_000, error },
            graph: { id: 'root', meta: { readOnly: true, edits: ['transition'] }, nodes: [], edges: [] } as any
        });
        expect(args[WorkflowDiagramMetadata.STALE_SINCE]).toBe(1_700_000_000_000);
        expect(args[WorkflowDiagramMetadata.STALE_ERROR]).toEqual(error);
        expect(args[WorkflowDiagramMetadata.READ_ONLY_VIEW]).toBe(true);
        expect(args[WorkflowDiagramMetadata.VIEW_EDITS]).toBeUndefined();
    });

    it('carries none of it for a graph built from the file as it is', () => {
        const args = rootArgs({}) ?? {};
        expect(args[WorkflowDiagramMetadata.STALE_SINCE]).toBeUndefined();
        expect(args[WorkflowDiagramMetadata.READ_ONLY_VIEW]).toBeUndefined();
    });
});

describe('an edit while the graph is stale', () => {
    const viewOnly = staleGraphViewOperations();

    it('is refused when it would change the file, and taken when it changes only the view', () => {
        expect(changesFileWhileStale({ kind: 'changeBounds' }, viewOnly)).toBe(false);
        expect(changesFileWhileStale({ kind: 'dialogram.layoutUntangled' }, viewOnly)).toBe(false);
        expect(changesFileWhileStale({ kind: 'createNode' }, viewOnly)).toBe(true);
        expect(changesFileWhileStale({ kind: 'deleteElement' }, viewOnly)).toBe(true);
        expect(changesFileWhileStale({ kind: 'applyLabelEdit' }, viewOnly)).toBe(true);
        expect(changesFileWhileStale({ kind: 'aProductsOwnEdit' }, viewOnly)).toBe(true);
    });

    it('is refused when any part of a compound would change the file', () => {
        expect(changesFileWhileStale({ kind: 'compound', operationList: [{ kind: 'changeBounds' }, { kind: 'changeRoutingPoints' }] }, viewOnly)).toBe(false);
        expect(changesFileWhileStale({ kind: 'compound', operationList: [{ kind: 'changeBounds' }, { kind: 'paste' }] }, viewOnly)).toBe(true);
    });

    it('is answered with why, and never reaches a handler', async () => {
        const handler = new WorkflowOperationActionHandler(['createNode']) as any;
        handler.modelState = { root: { args: { [WorkflowDiagramMetadata.STALE_SINCE]: 1_700_000_000_000 } } };
        handler.executeOperation = vi.fn();
        const answer = await handler.execute({ kind: 'createNode', isOperation: true, elementTypeId: 'node:task' });
        expect(answer).toEqual([expect.objectContaining({ kind: 'message', message: STALE_GRAPH_EDIT_REFUSED, severity: 'WARNING' })]);
        expect(handler.executeOperation).not.toHaveBeenCalled();
        // The field of a title is told too, and keeps what was typed.
        expect(await handler.execute({ kind: 'applyLabelEdit', isOperation: true, labelId: 'scope:block:1', text: 'slow', outcomeId: 'title-1' })).toEqual([
            expect.objectContaining({ kind: 'message', message: STALE_GRAPH_EDIT_REFUSED }),
            EditOutcomeAction.create('title-1', { ok: false, code: EDIT_CHANGED_SINCE, message: STALE_GRAPH_EDIT_REFUSED, warnings: [] })
        ]);
    });
});
