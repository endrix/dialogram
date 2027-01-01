/**
 * What of a diagram takes no part in what runs (`inactive: true` on a group
 * scope, a node or an edge of the graph document): it is drawn dimmed, and
 * left out of every list and count that is about a run. It can be selected,
 * and its source opened, as anything else drawn.
 */
import { WorkflowDiagramMetadata } from './diagram-types';

/** Whether an element of the diagram takes no part in what runs: as its document says it, or what it is in. */
export function isInactive(element: { args?: unknown } | undefined): boolean {
    return (element?.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.INACTIVE] === true;
}

/** A graph as its producer gives it: its groups are `subgraphs` of a document, `scopes` of a payload. */
interface GraphOfProducer {
    nodes?: unknown;
    subgraphs?: unknown;
    scopes?: unknown;
}

const objectsOf = (list: unknown): Array<Record<string, unknown>> =>
    Array.isArray(list) ? list.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>> : [];

/**
 * The ids of the scopes and the nodes of `graph` that take no part in what
 * runs: those that say so, and what is in one that does, at any depth (a node
 * in a scope, a scope in a scope, an arm of a control node).
 */
export function inactiveOf(graph: unknown): { scopes: ReadonlySet<string>; nodes: ReadonlySet<string> } {
    const given = (graph ?? {}) as GraphOfProducer;
    const allNodes = objectsOf(given.nodes);
    const allScopes = objectsOf(given.subgraphs ?? given.scopes);
    const scopes = new Set<string>();
    const nodes = new Set<string>();
    const add = (to: Set<string>, id: unknown): void => {
        if (typeof id === 'string' && id !== '') {
            to.add(id);
        }
    };
    // Again until nothing more is found: a producer may list what is inside first.
    for (let before = -1; scopes.size + nodes.size > before;) {
        before = scopes.size + nodes.size;
        for (const scope of allScopes) {
            if (scope.inactive === true || scopes.has(scope.parent as string) || nodes.has(scope.controlNodeId as string)) {
                add(scopes, scope.id);
            }
            if (scopes.has(scope.id as string) && Array.isArray(scope.nodes)) {
                scope.nodes.forEach(id => add(nodes, id));
            }
        }
        for (const node of allNodes) {
            if (node.inactive === true || scopes.has(node.scope as string)) {
                add(nodes, node.id);
            }
        }
    }
    return { scopes, nodes };
}

/** The ids of the nodes of `graph` that take no part in what runs: for what reads it before a diagram is made of it. */
export function inactiveNodesOf(graph: unknown): ReadonlySet<string> {
    return inactiveOf(graph).nodes;
}
