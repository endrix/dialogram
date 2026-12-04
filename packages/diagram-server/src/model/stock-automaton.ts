/**
 * An automaton in the stock look, for a product whose server builds its own
 * model: each state its name in a pill, the state it starts in with the
 * statechart's mark, and each transition a curve or a loop with what takes
 * it written beside it, as every producer's automaton is drawn
 * (automaton-views.ts in the client).
 *
 * It is the graph source's own automaton (graph-gmodel-source.ts), built from
 * a document that holds the states and the transitions alone, as stockNode
 * builds one node. The states and the transitions keep the product's ids,
 * which its panel, its selection and its find use. The product puts them in
 * the frame they are drawn in and places the states, with
 * `placeAutomatonStates` (automaton-layout.ts): a transition has no route,
 * the client draws it from where its states are.
 */
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type GEdge, type GNode, type PyGraphDocument, type PyGraphEdge, type PyGraphNode } from './graph-gmodel-source';

/** A state, by the product's id. */
export interface StockState {
    id: string;
    /** What the pill says. */
    name: string;
    /** The automaton starts in it. */
    initial?: boolean;
}

/** A transition between two states, by the product's ids. */
export interface StockTransition {
    id: string;
    from: string;
    to: string;
    /** What takes it: the action it fires. */
    label: string;
    /** Where it comes in the order its state tries its transitions in, from 1. */
    order?: number;
    /** The condition it is taken under. */
    condition?: string;
}

export interface StockAutomaton {
    /** The states, in the order given, each with its size and no place. */
    states: GNode[];
    /** The transitions whose two states are given, in the order given. */
    transitions: GEdge[];
}

const SCOPE = 'scope:root';

/** Every run of states open (automaton-compress.ts): none is folded. */
const EVERY_RUN = { has: (): boolean => true };

/**
 * The stock states and transitions for `states` and `transitions`. A
 * transition from or to a state not given is left out. Two states of one
 * automaton are told apart by their ids, not by their names.
 */
export function stockAutomaton(states: readonly StockState[], transitions: readonly StockTransition[]): StockAutomaton {
    const known = new Set(states.map(state => state.id));
    const nodes: PyGraphNode[] = states.map(state => ({
        id: state.id,
        kind: 'state',
        label: state.name,
        scope: SCOPE,
        ports: [],
        meta: state.initial ? { initial: true } : {}
    } as PyGraphNode));
    const edges: PyGraphEdge[] = transitions
        .filter(transition => known.has(transition.from) && known.has(transition.to))
        .map(transition => ({
            id: transition.id,
            from: transition.from,
            to: transition.to,
            scope: SCOPE,
            meta: {
                label: transition.label,
                ...(transition.order !== undefined ? { order: transition.order } : {}),
                ...(transition.condition !== undefined ? { condition: transition.condition } : {})
            }
        } as PyGraphEdge));
    const doc = {
        version: '1.1',
        graph: {
            id: 'stock-automaton',
            nodes,
            edges,
            subgraphs: [{ id: SCOPE, kind: 'root', parent: null, controlNodeId: null }]
        }
    } as PyGraphDocument;
    // Every run is drawn open: a folded run would be a node the product does
    // not have, and its toggle an operation its server does not answer. The
    // ways into a hub are still stubs, as in every producer's automaton.
    const children = new GraphGModelSource({ settingsNamespace: '', operationPrefix: '' })
        .transform(doc, { openRuns: EVERY_RUN }).graph.children ?? [];
    // The graph source names a state by its name: each takes the product's id.
    const drawnStates = new Map<string, GNode>();
    const renamed = new Map<string, string>();
    for (const child of children) {
        const given = child.args?.[WorkflowDiagramMetadata.GRAPH_NODE_ID];
        if (child.type === WorkflowDiagramTypes.NODE_STATE && typeof given === 'string' && known.has(given)) {
            renamed.set(child.id, given);
            child.id = given;
            ownArgs(child, given);
            // The first state of an open run would draw the toggle that folds it.
            delete child.args![WorkflowDiagramMetadata.STATE_RUN];
            delete child.args![WorkflowDiagramMetadata.STATE_RUN_OPEN];
            drawnStates.set(given, child as GNode);
        }
    }
    const drawnTransitions = new Map<string, GEdge>();
    for (const child of children) {
        if (child.type !== WorkflowDiagramTypes.EDGE_TRANSITION) {
            continue;
        }
        const edge = child as GEdge;
        edge.sourceId = renamed.get(edge.sourceId) ?? edge.sourceId;
        edge.targetId = renamed.get(edge.targetId) ?? edge.targetId;
        ownArgs(edge, edge.id);
        drawnTransitions.set(edge.id, edge);
    }
    return {
        states: states.map(state => drawnStates.get(state.id)).filter((state): state is GNode => state !== undefined),
        transitions: edges.map(edge => drawnTransitions.get(edge.id)).filter((edge): edge is GEdge => edge !== undefined)
    };
}

/** The element's args as the product's: named by its id, and in no scope of the document, which is not kept. */
function ownArgs(element: GNode | GEdge, id: string): void {
    const args = element.args ?? {};
    args[WorkflowDiagramMetadata.AST_PATH] = id;
    delete args['wf:scope'];
    element.args = args;
}
