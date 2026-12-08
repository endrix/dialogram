import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GEdge, GGraph, GNode } from '@eclipse-glsp/server';
import { DeleteElementsMcpToolHandler } from '@eclipse-glsp/server-mcp';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import {
    AgentDispatchDeleteElementsMcpToolHandler,
    NamedNodeMcpLabelProvider,
    edgeNameOf,
    idOfNamedEdge
} from '../src/server/mcp-named-elements';

/**
 * An agent names an edge by its two ends, as it connects one with
 * `create-edges`: listed by them, and deleted by them. It saw each edge as an
 * id and a type, and could delete one only by dumping the model for its id.
 */
const edge = (id: string, ends: Record<string, string>) => {
    const builder = GEdge.builder().id(id).type('edge:connection').sourceId(`${id}.s`).targetId(`${id}.t`);
    for (const [key, value] of Object.entries(ends)) {
        builder.addArg(key, value);
    }
    return builder.build();
};

const splitToJoin = edge('e1', { 'wf:from': 'splitter', 'wf:outPort': 'Out', 'wf:to': 'joiner', 'wf:inPort': 'In' });
const inToSplit = edge('e2', { 'wf:outPort': 'Brief', 'wf:to': 'splitter', 'wf:inPort': 'In' });
const joinToOut = edge('e3', { 'wf:from': 'joiner', 'wf:outPort': 'Out', 'wf:inPort': 'Final' });

function graph(...edges: GEdge[]) {
    const splitter = GNode.builder().id('n_splitter').type(WorkflowDiagramTypes.NODE_ACTOR)
        .addArg(WorkflowDiagramMetadata.ENTITY_NAME, 'splitter').build();
    return GGraph.builder().id('root').addChildren(splitter, ...edges).build();
}

describe('an edge named by its ends', () => {
    it('is node.port at a node, and the port alone at the diagram boundary', () => {
        expect(edgeNameOf(splitToJoin)).toBe('splitter.Out -> joiner.In');
        expect(edgeNameOf(inToSplit)).toBe('Brief -> splitter.In');
        expect(edgeNameOf(joinToOut)).toBe('joiner.Out -> Final');
        expect(edgeNameOf(edge('e4', { 'wf:from': 'a', 'wf:to': 'b' }))).toBeUndefined();
    });

    it('is the label an agent reads for the edge; a node keeps its own', () => {
        const labels = new NamedNodeMcpLabelProvider();
        expect(labels.getLabel(splitToJoin)?.text).toBe('splitter.Out -> joiner.In');
        expect(labels.getLabel(edge('e4', {}))).toBeUndefined();
    });

    it('finds the one edge of that name, the arrow written with or without spaces', () => {
        const root = graph(splitToJoin, inToSplit, joinToOut);
        expect(idOfNamedEdge(root, 'splitter.Out -> joiner.In')).toBe('e1');
        expect(idOfNamedEdge(root, ' splitter.Out->joiner.In ')).toBe('e1');
        expect(idOfNamedEdge(root, 'Brief → splitter.In')).toBe('e2');
        expect(idOfNamedEdge(root, 'joiner.Out -> joiner.In')).toBeUndefined();
        expect(idOfNamedEdge(root, 'splitter')).toBeUndefined();
        const twice = edge('e5', { 'wf:from': 'splitter', 'wf:outPort': 'Out', 'wf:to': 'joiner', 'wf:inPort': 'In' });
        expect(idOfNamedEdge(graph(splitToJoin, twice), 'splitter.Out -> joiner.In')).toBeUndefined();
    });

    it('is what delete-elements takes for an edge', async () => {
        const proto = DeleteElementsMcpToolHandler.prototype as any;
        const original = proto.createResult;
        let given: any;
        proto.createResult = async (input: unknown) => {
            given = input;
            return { content: [{ type: 'text', text: 'Successfully deleted 1 element(s)' }], structuredContent: { deletedCount: 1 } };
        };
        try {
            const handler = new AgentDispatchDeleteElementsMcpToolHandler();
            (handler as any).modelState = { root: graph(splitToJoin, inToSplit), index: { find: () => undefined } };
            (handler as any).aliasService = { lookup: (id: string) => id };
            (handler as any).encodeIds = (ids: string[]) => ids.map(id => `alias:${id}`);
            (handler as any).agentSignal = { markPending: () => {} };
            await (handler as any).createResult({ sessionId: 's', elementIds: ['splitter.Out -> joiner.In', 'splitter', 'nothing'] });
            expect(given.elementIds).toEqual(['alias:e1', 'alias:n_splitter', 'nothing']);
        } finally {
            proto.createResult = original;
        }
    });
});
