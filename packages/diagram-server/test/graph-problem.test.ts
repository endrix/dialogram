/**
 * A graph that cannot be drawn says why, and so does a connection left out.
 *
 * Every payload here used to end at an empty canvas, or one connection
 * short, with no word to the person.
 */
import 'reflect-metadata';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata, type GraphDiagnostic, type GraphProblem } from '@dialogram/shared';

let server: typeof import('../src/server/diagram-glsp-module');
beforeAll(async () => {
    server = await import('../src/server/diagram-glsp-module');
}, 60_000);
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

type Doc = { version: string; graph: any; diagnostics?: GraphDiagnostic[]; errors?: unknown[] };
const port = (node: string, name: string, direction: string) => ({ id: `port:${node}:${name}`, name, direction, type: 'int' });
const node = (label: string, ...ports: unknown[]) => ({ id: `node:${label}`, kind: 'task', label, type: 'T', scope: 'root', ports, meta: {} });
/** `count` gives its number to `show`. */
const graph = (change: (graph: any) => void = () => undefined): Doc => {
    const doc = {
        version: '1',
        graph: {
            id: 'wf:main',
            nodes: [node('count', port('count', 'Number', 'out')), node('show', port('show', 'Number', 'in'))],
            edges: [{ id: 'e:1', from: 'port:count:Number', to: 'port:show:Number', scope: 'root' }],
            subgraphs: []
        }
    };
    change(doc.graph);
    return doc;
};

function session(answers: Array<Doc | undefined | Error>, graphProblem?: (problem: GraphProblem) => string | undefined) {
    const storage: any = new (server.WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = {
        getGraph: async () => {
            const answer = answers.shift();
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        }
    };
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', ...(graphProblem ? { graphProblem } : {}) };
    const state = new Map<unknown, unknown>();
    let root: any;
    storage.modelState = { set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
    storage.layoutPersistence = new Proxy({
        loadLayout: async () => undefined,
        loadEdgeRoutes: async () => undefined,
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined
    } as Record<string, unknown>, { get: (target, name: string) => name in target ? target[name] : () => undefined });
    let published: GraphDiagnostic[] = [];
    storage.publishGraphDiagnostics = async (said: GraphDiagnostic[]) => { published = said; };
    storage.applyAgentContextToNodes = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];
    storage.applyViewerOverlayToEdges = async () => undefined;
    storage.attachWorkflowRunHistory = async () => undefined;
    return {
        load: () => storage.loadSourceModelDocument({ options: {} }, 'file:///w/flow.src') as Promise<void>,
        errors: () => root.args['wf:errors'] as Array<{ message: string; detail: string; file: string }> | undefined,
        nodes: () => (root.children as Array<{ type: string; id: string }>).filter(each => each.type.startsWith('node')).map(each => each.id),
        args: () => root.args,
        published: () => published
    };
}

const TO_DO = 'This comes from the program that reads the file. Update it, or report it with the text in Problems.';

describe('a graph that cannot be drawn', () => {
    it.each<[string, (graph: any) => void, string, string]>([
        ['two ports of a node with one id', g => { g.nodes[1].ports = [port('show', 'Image', 'in'), port('show', 'Image', 'out')]; },
            `Two ports of 'show' have the same id. The graph cannot be drawn. ${TO_DO}`,
            'id port:show:Image is given twice: input Image of show, output Image of show'],
        ['two nodes with one id and name', g => { g.nodes.push(node('count')); },
            `Two nodes named 'count' have the same id. The graph cannot be drawn. ${TO_DO}`,
            'id node:count is given twice: node count, node count'],
        ['two nodes with one id', g => { g.nodes.push({ ...node('other'), id: 'node:count' }, { ...node('other'), id: 'node:count' }); },
            `The nodes 'count' and 'other' have the same id. The graph cannot be drawn. ${TO_DO}`,
            'id node:count is given twice: node count, node other'],
        ['two connections with one id', g => { g.edges.push({ ...g.edges[0] }); },
            `Two connections have the same id. The graph cannot be drawn. ${TO_DO}`,
            'id e:1 is given twice: connection, connection'],
        ['a connection with the id of a node', g => { g.edges[0].id = 'count'; },
            `Two parts of this graph have the same id. The graph cannot be drawn. ${TO_DO}`,
            'the model has two elements of the id count (edge:connection, node:actor)'],
        ['no list of nodes', g => { delete g.nodes; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.nodes is not a list'],
        ['no list of connections', g => { delete g.edges; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.edges is not a list'],
        ['a name that is no text', g => { g.nodes[1].label = 3; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.nodes[1].label is not text'],
        ['a node that is none', g => { g.nodes.push(null); }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.nodes[2] is not an object'],
        ['a node without its ports', g => { delete g.nodes[0].ports; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.nodes[0].ports is not a list'],
        ['a port without a name', g => { delete g.nodes[0].ports[0].name; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.nodes[0].ports[0] has no id or no name'],
        ['a connection without an end', g => { delete g.edges[0].to; }, `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`, 'graph.edges[0].to is not text']
    ])('is an empty canvas that says it: %s', async (_name, change, message, detail) => {
        const { load, errors, nodes, args, published } = session([graph(change)]);
        await load();
        expect(nodes()).toEqual([]);
        expect(errors()).toEqual([{ message, file: '/w/flow.src', detail }]);
        expect(args()[WorkflowDiagramMetadata.READ_ONLY_VIEW]).toBe(true);
        expect(args()['wf:partial']).toBeUndefined();
        expect(published()).toEqual([{ severity: 'error', code: 'graph_not_drawn', message: `${message}\n${detail}`, startLine: 1, startColumn: 1 }]);
    });

    it('says a failure to draw that is not the graph\'s as one of its own', async () => {
        const { load, errors } = session([graph(g => { g.meta = { get parameters() { throw new Error('its own'); } }; })]);
        await load();
        expect(errors()?.[0]).toMatchObject({
            message: 'This graph could not be drawn. Open the file again. If that does not help, report it with the text in Problems.',
            detail: 'its own'
        });
    });

    it.each([['gave none', undefined, 'the model source answered with no graph'], ['threw', new Error('no licence'), 'no licence']])(
        'says so where the producer %s', async (_name, answer, detail) => {
            const { load, errors, published } = session([answer]);
            await load();
            expect(errors()?.[0]).toMatchObject({
                message: 'This file gave no graph to draw. Open it again. If that does not help, the reason is in Problems.', detail
            });
            expect(published()[0].message).toContain(detail);
        });

    it('keeps the graph drawn before, with the error in its bar, and draws the next that is well', async () => {
        const { load, args, nodes, errors } = session([graph(), graph(g => { g.nodes.push(node('count')); }), graph()]);
        await load();
        await load();
        expect(nodes()).toEqual(['count', 'show']);
        expect(args()[WorkflowDiagramMetadata.STALE_ERROR]).toMatchObject({
            message: `Two nodes named 'count' have the same id. The graph cannot be drawn. ${TO_DO}`,
            detail: 'id node:count is given twice: node count, node count'
        });
        await load();
        expect(args()[WorkflowDiagramMetadata.STALE_ERROR]).toBeUndefined();
        expect(errors()).toBeUndefined();
    });

    it('leaves what is shown where the producer has nothing new', async () => {
        const { load, nodes, errors } = session([graph(), undefined]);
        await load();
        await load();
        expect(nodes()).toEqual(['count', 'show']);
        expect(errors()).toBeUndefined();
    });
});

describe('a connection left out', () => {
    it('is said, and the rest is drawn', async () => {
        const doc = graph(g => { g.edges[0].from = 'port:count:Total'; });
        doc.errors = [{ message: 'one of the producer\'s' }];
        doc.diagnostics = [{ severity: 'info', message: 'one of the producer\'s' }];
        const { load, nodes, errors, published } = session([doc]);
        await load();
        expect(nodes()).toEqual(['count', 'show']);
        const message = `A connection of 'show' is not drawn: its other end is not in the graph. The detail is in Problems.`;
        const detail = 'connection e:1: port:count:Total is not in the graph';
        expect(errors()).toEqual([{ message: 'one of the producer\'s' }, { message, file: '/w/flow.src', detail }]);
        expect(published()).toEqual([
            { severity: 'info', message: 'one of the producer\'s' },
            { severity: 'warning', code: 'connection_not_drawn', message: `${message}\n${detail}`, startLine: 1, startColumn: 1 }
        ]);
    });

    it('is no word of a graph that is whole', async () => {
        const { load, errors, published } = session([graph()]);
        await load();
        expect(errors()).toBeUndefined();
        expect(published()).toEqual([]);
    });
});

describe('a product\'s words', () => {
    const twice = (): Doc => graph(g => { g.nodes[1].ports = [port('show', 'Image', 'in'), port('show', 'Image', 'out')]; });

    it('stand in place of the platform\'s, given what the problem is', async () => {
        const asked: GraphProblem[] = [];
        const { load, errors } = session([twice()], problem => { asked.push(problem); return ' Mend it. '; });
        await load();
        expect(errors()?.[0].message).toBe('Mend it.');
        expect(asked).toEqual([{
            kind: 'same-id',
            file: '/w/flow.src',
            detail: 'id port:show:Image is given twice: input Image of show, output Image of show',
            parts: [
                { kind: 'port', id: 'port:show:Image', name: 'Image', node: 'show', direction: 'in' },
                { kind: 'port', id: 'port:show:Image', name: 'Image', node: 'show', direction: 'out' }
            ]
        }]);
    });

    it.each([['none', () => undefined], ['a blank', () => '  '], ['a throw', () => { throw new Error('its own'); }]])(
        'are the platform\'s for %s', async (_name, words) => {
            const { load, errors } = session([twice()], words);
            await load();
            expect(errors()?.[0].message).toMatch(/^Two ports of 'show' have the same id\./);
        });
});
