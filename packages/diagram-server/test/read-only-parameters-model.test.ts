/**
 * A product's read-only parameters (`StorageRuntimeOptions.readOnlyParameters`)
 * are read from each node's metadata and handed to the client on the node's
 * `READ_ONLY_PARAMETERS` argument, normalized (shared
 * `read-only-parameters.ts`), apart from its parameters: a paste and an edit
 * write those back, and never these. A fault of the product's function
 * leaves its node without them and is said; the graph is drawn.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { READ_ONLY_VALUE_NOT_SHOWN, WorkflowDiagramMetadata, readOnlyParameters, type ReadOnlyParameter } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument, type PyGraphNode } from '../src/model/graph-gmodel-source';
import type { StorageRuntimeOptions } from '../src/server/storage-runtime-options';

function transform(nodes: PyGraphNode[], storage?: StorageRuntimeOptions): any[] {
    const doc: PyGraphDocument = { version: '1', graph: { id: 'root', nodes, edges: [] } };
    return new GraphGModelSource(storage).transform(doc).graph.children ?? [];
}

const PARAMETERS = [{ name: 'size', kind: 'value', type: 'number', value: '3' }];
const ANNOTATIONS = [{ name: 'marked' }];

function node(id: string, meta: Record<string, unknown>): PyGraphNode {
    return {
        id,
        kind: 'task',
        label: id,
        scope: 'root',
        ports: [{ id: `${id}:in`, name: 'in', direction: 'in' }],
        meta: { parameters: PARAMETERS, definitionAnnotations: ANNOTATIONS, ...meta }
    } as PyGraphNode;
}

const storage = (readOnlyParameters: unknown): StorageRuntimeOptions =>
    ({ settingsNamespace: 'test', operationPrefix: 'test', readOnlyParameters } as StorageRuntimeOptions);

/** The product's reading: its own key of the metadata. */
const fromOwnKey = (meta: Readonly<Record<string, unknown>>): ReadOnlyParameter[] | undefined =>
    (meta['extras'] as Array<{ name: string; value: string }> | undefined)?.map(entry => ({ ...entry, reason: 'Set where the node is declared.' }));

const shownOf = (gnode: any) => gnode.args?.[WorkflowDiagramMetadata.READ_ONLY_PARAMETERS];

afterEach(() => {
    vi.restoreAllMocks();
});

describe("a product's read-only parameters", () => {
    it("are on the node's own argument, from its metadata, and its parameters stay as the producer gave them", () => {
        const [withExtras, without] = transform([
            node('c', { extras: [{ name: 'first', value: '2' }, { name: ' ', value: 'dropped' }] }),
            node('d', {})
        ], storage(fromOwnKey));
        expect(shownOf(withExtras)).toEqual([{ name: 'first', value: '2', reason: 'Set where the node is declared.' }]);
        expect(withExtras.args[WorkflowDiagramMetadata.ENTITY_PARAMETERS]).toEqual(PARAMETERS);
        expect(shownOf(without)).toBeUndefined();
    });

    it('are none without the option', () => {
        const [c] = transform([node('c', { extras: [{ name: 'first', value: '2' }] })]);
        expect(shownOf(c)).toBeUndefined();
    });
});

describe("a fault of the product's function", () => {
    const said = () => vi.mocked(console.warn).mock.calls.map(call => String(call[0]));

    it('that throws for one node leaves that node without them, draws the graph and is said in one line', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const [bad, good] = transform([node('bad', { fails: true }), node('good', {})], storage((meta: any) => {
            if (meta.fails) {
                throw new Error('the product failed');
            }
            return [{ name: 'p', value: 'v' }];
        }));
        expect(shownOf(bad)).toBeUndefined();
        expect(bad.args[WorkflowDiagramMetadata.ENTITY_PARAMETERS]).toEqual(PARAMETERS);
        expect(shownOf(good)).toEqual([{ name: 'p', value: 'v' }]);
        expect(said()).toEqual([expect.stringContaining('failed for 1 node (bad: Error: the product failed)')]);
    });

    it('that throws for every node names the first three and counts the rest', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const nodes = ['a', 'b', 'c', 'd', 'e'].map(id => node(id, {}));
        expect(transform(nodes, storage(() => { throw new Error('x'); }))).toHaveLength(5);
        expect(said()).toEqual([expect.stringMatching(/failed for 5 nodes \(a: Error: x; b: Error: x; c: Error: x; and 2 more\)/)]);
    });

    it('whose entry throws when read, or whose value cannot be made text, does not stop the graph', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const [getter] = transform([node('g', {})], storage(() => [new Proxy({}, { get() { throw new Error('getter'); } })]));
        expect(shownOf(getter)).toBeUndefined();
        const [text] = transform([node('t', {})], storage(() => [{ name: 'p', value: { toString() { throw new Error('toString'); } } }]));
        expect(shownOf(text)).toEqual([{ name: 'p', value: '{}' }]);
    });

    it('that returns a Promise gives nothing, said once for that function', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const later = async () => [{ name: 'p', value: 'v' }];
        const [first] = transform([node('a', {}), node('b', {})], storage(later));
        transform([node('a', {})], storage(later));
        expect(shownOf(first)).toBeUndefined();
        expect(said()).toEqual([expect.stringContaining('synchronous')]);
    });

    it('that changes the metadata it is given changes nothing of the node', () => {
        const [changed] = transform([node('m', {})], storage((meta: any) => {
            delete meta.definitionAnnotations;
            delete meta.parameters;
            meta.label = 'changed';
            return [];
        }));
        expect(changed.args[WorkflowDiagramMetadata.ENTITY_DEFINITION_ANNOTATIONS]).toEqual(ANNOTATIONS);
        expect(changed.args[WorkflowDiagramMetadata.ENTITY_PARAMETERS]).toEqual(PARAMETERS);
        expect(changed.args[WorkflowDiagramMetadata.NODE_META].definitionAnnotations).toEqual(ANNOTATIONS);
        expect(changed.args[WorkflowDiagramMetadata.NODE_META].label).toBeUndefined();
    });
});

describe('the entries, normalized', () => {
    it('trim the name, the type and the reason, and leave out a blank type or reason', () => {
        expect(readOnlyParameters([
            { name: '  first  ', value: ' kept as given ', type: '  list ', reason: '  Set where the node is declared.  ' },
            { name: 'second', value: 'v', type: '   ', reason: '\t' }
        ])).toEqual([
            { name: 'first', value: ' kept as given ', type: 'list', reason: 'Set where the node is declared.' },
            { name: 'second', value: 'v' }
        ]);
    });

    it('skip what is not an object, and an entry without a name, without a throw', () => {
        expect(readOnlyParameters([null, 3, 'text', true, undefined, { value: 'no name' }, { name: 4, value: 'x' }, { name: 'kept', value: 'v' }]))
            .toEqual([{ name: 'kept', value: 'v' }]);
    });

    it('make every value text: an object or a list as JSON, never one that hides its parts', () => {
        expect(readOnlyParameters([
            { name: 'n', value: 3 },
            { name: 'b', value: false },
            { name: 'big', value: 12n },
            { name: 'none', value: null },
            { name: 'list', value: [1, [2, 3]] },
            { name: 'map', value: { k: 'v' } }
        ]).map(entry => entry.value)).toEqual(['3', 'false', '12', '', '[1,[2,3]]', '{"k":"v"}']);
    });

    it('show a placeholder for a value that cannot be made text, never a throw', () => {
        const cycle: Record<string, unknown> = {};
        cycle['self'] = cycle;
        const values = readOnlyParameters([
            { name: 'cycle', value: cycle },
            { name: 'toJSON', value: { toJSON() { throw new Error('no'); } } },
            { name: 'function', value: () => 1 },
            { name: 'symbol', value: Symbol('s') },
            { name: 'undefinedJSON', value: { toJSON: () => undefined } }
        ]).map(entry => entry.value);
        expect(values).toEqual(Array(5).fill(READ_ONLY_VALUE_NOT_SHOWN));
    });

    it('keep one entry of a name, the first', () => {
        expect(readOnlyParameters([{ name: 'dup', value: '1' }, { name: ' dup ', value: '2' }, { name: 'other', value: '3' }]))
            .toEqual([{ name: 'dup', value: '1' }, { name: 'other', value: '3' }]);
    });
});
