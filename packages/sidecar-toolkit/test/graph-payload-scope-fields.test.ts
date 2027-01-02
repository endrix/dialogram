/**
 * A producer's scope on the payload's way to the document: every field it
 * gives arrives (a product whose document is read as it is loses none either),
 * a known one as its type is, and the platform's own never. And what the
 * payload says takes no part in what runs is left out of what this package
 * reads a run by.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramCss, WorkflowDiagramMetadata } from '@dialogram/shared';
import { GraphGModelSource } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { graphPayloadToDoc } from '../src/server/graph-payload-to-doc';
import { nodeIdentitiesFromDoc, SidecarModelSource } from '../src/server/sidecar-model-source';
import { recordedUnitNodes } from '../src/server/hierarchy-cache';
import { plannedRunOf } from '../src/cli-run-driver';
import { summarizeValidation } from '../src/validation-summary';
import { selectionBlocks, summarizeGraph } from '../src/chat-source-reference';

const scopesOf = (...scopes: Array<Record<string, unknown>>): any[] =>
    (graphPayloadToDoc({ network: 'top', nodes: [], edges: [], scopes }) as any).graph.subgraphs;
/** A scope without the fields the document gives as undefined. */
const said = (scope: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(scope).filter(([, value]) => value !== undefined));

describe('a scope of a payload', () => {
    it('keeps each field of its title, its state, its place and its facts', () => {
        for (const given of [
            { titled: true }, { titleStyle: 'code' }, { titleLead: 'if' }, { note: 'n = 3' }, { inactive: true },
            { source: { file: '/src/flow.src', line: 26, endLine: 33 } }, { meta: { diagnostics: [{ severity: 'error', message: 'e' }] } },
            { rank: 2 }, { column: true }, { titleKeywords: ['in'] }, { edgesThrough: true },
            { edits: [{ id: 'add-side', label: 'Add a side', ask: 'When' }] }
        ]) {
            expect(said(scopesOf({ id: 'block:1', kind: 'group', ...given })[0])).toEqual({ id: 'block:1', kind: 'group', ...given });
        }
    });

    it('may say its place and its facts as a node of a payload does', () => {
        const [scope] = scopesOf({ id: 'block:1', kind: 'group', location: { file: '/src/flow.src', line: 26 }, metadata: { isErrored: true } });
        expect(said(scope)).toEqual({ id: 'block:1', kind: 'group', source: { file: '/src/flow.src', line: 26 }, meta: { isErrored: true } });
        expect(said(scopesOf({ id: 'a', kind: 'group', source: 'here', meta: ['x'] })[0])).toEqual({ id: 'a', kind: 'group' });
    });

    it('keeps a field the platform does not know yet, and none that is the platform’s own', () => {
        const [scope] = scopesOf({ id: 'a', kind: 'group', editTitle: 'x', accepts: true, openNode: {}, openNodeKey: 'k', openNodeBundles: [], pins: [{}] });
        expect(said(scope)).toEqual({ id: 'a', kind: 'group', editTitle: 'x', accepts: true });
    });

    it('has a known field of the wrong type dropped, as before', () => {
        expect(said(scopesOf({ id: 7, kind: 'group', label: 42, row: '1', pin: 1, list: 'yes', initial: 1, parent: 3, nodes: 'n' })[0])).toEqual({ id: '7', kind: 'group' });
    });

    it('draws the same as in a document read as it is', () => {
        const subgraphs = [
            { id: 'scope:root', kind: 'root', nodes: ['node:b'] },
            {
                id: 'block:1', kind: 'group', parent: 'scope:root', label: 'if fast and limit > 3', titled: true, titleStyle: 'code',
                titleLead: 'if', editTitle: 'fast and limit > 3', source: { file: '/src/flow.src', line: 26, endLine: 33 }
            },
            { id: 'block:1.else', kind: 'group', parent: 'block:1', label: 'else', accepts: true, inactive: true, note: 'not built: the condition is true', nodes: ['node:a'] }
        ];
        const nodes = ['a', 'b'].map(name => ({ id: `node:${name}`, kind: 'task', label: name, scope: 'scope:root', ports: [] }));
        const frames = (doc: any): any[] => {
            const found: any[] = [];
            const visit = (element: any): void => {
                if (element.type === 'node:group') {
                    found.push({ id: element.id, args: element.args, cssClasses: element.cssClasses, layoutOptions: element.layoutOptions });
                }
                (element.children ?? []).forEach(visit);
            };
            visit(new GraphGModelSource().transform(doc).graph);
            return found;
        };
        const passed = frames(graphPayloadToDoc({ network: 'top', nodes, edges: [], scopes: subgraphs }));
        expect(passed).toEqual(frames({ version: '1', graph: { id: 'wf:top', nodes, edges: [], subgraphs } }));
        expect(passed).toHaveLength(2);
        expect(passed[0].cssClasses).toContain(WorkflowDiagramCss.GROUP_TITLE_CODE);
        expect(passed[1].args[WorkflowDiagramMetadata.INACTIVE]).toBe(true);
    });
});

describe('what a payload says is inactive', () => {
    const unit = (name: string, more: Record<string, unknown> = {}) => ({
        id: `node:${name}`, kind: 'workflow', label: name, type: 'Unit', scope: 'scope:root', ports: [],
        metadata: { referencedSource: { file: '/src/unit.src' }, workflowInstance: { run: `run-${name}` } }, ...more
    });
    const input = (name: string, more: Record<string, unknown> = {}) => ({
        id: `in:${name}`, kind: 'wf-input', label: name, scope: 'scope:root', ports: [{ id: `p:${name}`, name, direction: 'out' }], ...more
    });
    const payload = {
        network: 'top',
        nodes: [unit('taken'), unit('left', { id: 'node:left' }), unit('off', { inactive: true }), input('Text'), input('Unused', { inactive: true })],
        edges: [
            { id: 'e1', from: { portId: 'p:Text' }, to: { portId: 'x' }, inactive: true },
            { id: 'e2', from: { portId: 'p:Text' }, to: { portId: 'y' }, inactive: 'no' }
        ],
        scopes: [
            { id: 'scope:root', kind: 'root' }, { id: 'inner', kind: 'group', parent: 'else', nodes: ['node:left'] }, { id: 'else', kind: 'group', inactive: true }
        ]
    };
    const doc = graphPayloadToDoc(payload) as any;

    it('reaches the document on a node and an edge, and only `true` does', () => {
        expect(doc.graph.nodes.filter((node: any) => 'inactive' in node).map((node: any) => [node.id, node.inactive])).toEqual([['node:off', true], ['in:Unused', true]]);
        expect(doc.graph.edges.map((edge: any) => edge.inactive)).toEqual([true, undefined]);
    });

    it('is no instance, no unit answered by a past run, and no input a run is asked', () => {
        expect(nodeIdentitiesFromDoc(doc)).toEqual([{ instanceName: 'taken', definitionName: 'Unit' }]);
        expect(recordedUnitNodes(doc).map(each => each.name)).toEqual(['taken']);
        expect(plannedRunOf(doc.graph)!.inputs.map(each => each.name)).toEqual(['Text']);
    });

    it('is said so in the chat’s summary of the source, which still has it', () => {
        const summary = summarizeGraph(payload as any, '/src/top.src');
        expect(summary).toContain('5 nodes');
        expect(summary).toMatch(/- taken: workflow \(Unit\)\n/);
        expect(summary).toMatch(/- left: workflow \(Unit\), inactive \(takes no part in a run\)/);
        const [selected] = selectionBlocks(payload as any, '/src/top.src', ['node:off'], undefined) as Array<{ text: string }>;
        expect(selected.text).toContain('- off: workflow (Unit), inactive');
    });
});

describe('what a payload adds about a node, its `note`', () => {
    it('reaches the document when it is a text', () => {
        const nodes = [{ id: 'a', note: 'One connection of it is not drawn.' }, { id: 'b', note: 3 }, { id: 'c' }];
        const doc = graphPayloadToDoc({ network: 'top', nodes, edges: [], scopes: [] }) as any;
        expect(doc.graph.nodes.map((node: any) => node.note)).toEqual(['One connection of it is not drawn.', undefined, undefined]);
        expect('note' in doc.graph.nodes[2]).toBe(false);
    });
});

describe('what is wrong with a group in its source', () => {
    const scopes = [{
        id: 'block:1', kind: 'group', label: 'if x', source: { file: '/src/flow.src', line: 26 },
        meta: { diagnostics: [{ severity: 'warning', message: 'not drawn whole', code: 'partly' }] }
    }];

    it('is a problem of the file, at the group’s line', () => {
        const source: any = new SidecarModelSource({} as any);
        for (const graph of [{ nodes: [], edges: [], scopes }, { nodes: [], edges: [], subgraphs: scopes }]) {
            expect(source.normalizeGraphDiagnostics(graph)).toEqual([
                { severity: 'warning', message: 'not drawn whole', uri: '/src/flow.src', startLine: 26, code: 'partly' }
            ]);
        }
    });

    it('is in the verdict an agent reads', () => {
        expect(summarizeValidation({ graph: { nodes: [], edges: [], scopes } }).elements).toEqual([
            expect.objectContaining({ kind: 'group', id: 'block:1', errored: false, location: { file: '/src/flow.src', line: 26 } })
        ]);
        expect(summarizeValidation({ graph: { nodes: [], edges: [], subgraphs: [{ id: 'b', kind: 'group', meta: { isErrored: true } }] } }).ok).toBe(false);
    });
});

describe('the versions of the sources a graph is drawn from', () => {
    const sourceRevisions = { '/src/flow.src': 'a word of the producer' };
    const rootArgs = (doc: unknown): Record<string, unknown> => new GraphGModelSource().transform(doc as never).graph.args ?? {};

    it('reach the drawing from a plan and from a payload, and a graph that says none has none', () => {
        const graph = { id: 'top', nodes: [], edges: [], scopes: [] };
        for (const doc of [
            { version: '1', graph: { ...graph, meta: { sourceRevisions } } },
            graphPayloadToDoc({ ...graph, metadata: { sourceRevisions } }),
            graphPayloadToDoc({ ...graph, meta: { sourceRevisions } }),
            graphPayloadToDoc({ ...graph, metadata: { workflowName: 'top' }, meta: { sourceRevisions } })
        ]) {
            expect(rootArgs(doc)[WorkflowDiagramMetadata.SOURCE_REVISIONS]).toEqual(sourceRevisions);
        }
        for (const said of [undefined, {}, 'v1', { '/src/flow.src': 7 }]) {
            expect(rootArgs(graphPayloadToDoc({ ...graph, meta: { sourceRevisions: said } }))).not.toHaveProperty([WorkflowDiagramMetadata.SOURCE_REVISIONS]);
        }
    });
});
