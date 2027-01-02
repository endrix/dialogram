import { WorkflowDiagramMetadata } from '@dialogram/shared';

/** What a node's producer adds about it, which its drawing does not say (`note` of the node in the document). */
export function nodeNoteOf(node: { args?: unknown }): string | undefined {
    const note = (node.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.NODE_NOTE];
    return typeof note === 'string' && note !== '' ? note : undefined;
}
