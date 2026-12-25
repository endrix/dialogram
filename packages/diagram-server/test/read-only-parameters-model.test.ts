/**
 * A product's read-only parameters (`StorageRuntimeOptions.readOnlyParameters`)
 * are read from each node's metadata and handed to the client on the node's
 * `READ_ONLY_PARAMETERS` argument, normalized, apart from its parameters: a
 * paste and an edit write those back, and never these.
 */
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, type ReadOnlyParameter } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument, type PyGraphNode } from '../src/model/graph-gmodel-source';
import type { StorageRuntimeOptions } from '../src/server/storage-runtime-options';

function transform(nodes: PyGraphNode[], storage?: StorageRuntimeOptions): any[] {
    const doc: PyGraphDocument = { version: '1', graph: { id: 'root', nodes, edges: [] } };
    return new GraphGModelSource(storage).transform(doc).graph.children ?? [];
}

const PARAMETERS = [{ name: 'tag', kind: 'value', type: 'str', value: "'t'" }];

function node(id: string, meta: Record<string, unknown>): PyGraphNode {
    return {
        id,
        kind: 'task',
        label: id,
        scope: 'root',
        ports: [{ id: `${id}:in`, name: 'in', direction: 'in' }],
        meta: { taskKind: 'workflow', parameters: PARAMETERS, ...meta }
    } as PyGraphNode;
}

const storage = (readOnlyParameters: StorageRuntimeOptions['readOnlyParameters']): StorageRuntimeOptions =>
    ({ settingsNamespace: 'test', operationPrefix: 'test', readOnlyParameters });

/** The product's reading: its own key of the metadata. */
const fromOwnKey = (meta: Readonly<Record<string, unknown>>): ReadOnlyParameter[] | undefined =>
    (meta['extras'] as Array<{ name: string; value: string }> | undefined)?.map(entry => ({ ...entry, reason: 'In the source only.' }));

describe("a product's read-only parameters", () => {
    it('are on the node\'s own argument, from its metadata, and its parameters stay as the producer gave them', () => {
        const [withExtras, without] = transform([
            node('c', { extras: [{ name: 'first', value: '2, 3' }, { name: ' ', value: 'dropped' }] }),
            node('d', {})
        ], storage(fromOwnKey));
        expect(withExtras.args[WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]).toEqual([
            { name: 'first', value: '2, 3', reason: 'In the source only.' }
        ]);
        expect(withExtras.args[WorkflowDiagramMetadata.ENTITY_PARAMETERS]).toEqual(PARAMETERS);
        expect(without.args[WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]).toBeUndefined();
    });

    it('are none without the option', () => {
        const [c] = transform([node('c', { extras: [{ name: 'first', value: '2, 3' }] })]);
        expect(c.args[WorkflowDiagramMetadata.READ_ONLY_PARAMETERS]).toBeUndefined();
    });
});
