/**
 * A node an agent made without an edge, at the submit after the reload that
 * carries it: it lands in free space, and nothing else moves
 * (agent-made-nodes.ts, `placeMadeNodes` in diagram-action-handlers.ts).
 *
 * The scene is the chat's: `In -> summary -> Out`, and the agent makes
 * `translate` before it wires it. The whole diagram used to be laid out
 * again, and ELK put `translate` where `summary` was and the chain under it.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GEdge, GGraph, GModelElement, GNode, GPort, ServerLayoutKind } from '@eclipse-glsp/server';
import {
    WORKFLOW_LAYOUT_PERSISTENCE_KEY,
    WORKFLOW_NETWORK_MODEL_KEY,
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes
} from '@dialogram/shared';
import { WorkflowModelSubmissionHandler } from '../src/server/diagram-action-handlers';
import { AgentStructuralEditSignal } from '../src/server/agent-structural-edit-signal';
import { MADE_NODE_CLEARANCE, madeNodesToPark, nodesMadeAlone, othersAllPlaced } from '../src/server/agent-made-nodes';
import type { LayoutPersistenceMeta } from '../src/server/layout-snapshot';

type Point = { x: number; y: number };

function node(id: string, at: Point, size = { width: 140, height: 60 }, type: string = WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR): GNode {
    return GNode.builder().id(id).type(type).position(at.x, at.y).size(size.width, size.height)
        .addArg(WorkflowDiagramMetadata.ENTITY_NAME, id)
        .addChildren(
            GPort.builder().id(`${id}.In`).type(WorkflowDiagramTypes.PORT_INPUT).position(-4, 26).size(8, 8).build(),
            GPort.builder().id(`${id}.Out`).type(WorkflowDiagramTypes.PORT_OUTPUT).position(size.width - 4, 26).size(8, 8).build()
        )
        .build();
}

function edge(id: string, source: string, target: string, route: Point[] = []): GEdge {
    const built = GEdge.builder().id(id).type(WorkflowDiagramTypes.EDGE_CONNECTION).sourceId(source).targetId(target)
        .addArg(WorkflowDiagramMetadata.AST_PATH, `edges/${id}`).build();
    (built as any).routingPoints = route;
    return built;
}

/** `In -> summary -> Out` as the layout left it, with what the agent made beside it. */
function chain(...made: GModelElement[]): { root: GGraph; summary: GNode; inNode: GNode; outNode: GNode } {
    const inNode = node('In', { x: 12, y: 28 }, { width: 40, height: 28 }, WorkflowDiagramTypes.NODE_ACTOR);
    const summary = node('summary', { x: 241, y: 12 });
    const outNode = node('Out', { x: 491, y: 28 }, { width: 40, height: 28 }, WorkflowDiagramTypes.NODE_ACTOR);
    const root = GGraph.builder().id('root').addChildren(
        inNode, summary, outNode,
        edge('e0', 'In.Out', 'summary.In', [{ x: 52, y: 42 }, { x: 241, y: 42 }]),
        edge('e1', 'summary.Out', 'Out.In', [{ x: 381, y: 42 }, { x: 491, y: 42 }]),
        ...made
    ).build();
    return { root, summary, inNode, outNode };
}

/** The handler at the submit after the reload, with the real signal, armed by `mark` and reloaded. */
function harness(root: GGraph, applied: Map<string, Point>, mark: (signal: AgentStructuralEditSignal) => void) {
    const layoutMeta: LayoutPersistenceMeta = {
        workflowFilePath: '/w/chat.py', networkId: 'ticket_summary', hasPersistedLayout: true, hasPersistedEdgeRoutes: true,
        didInitialLayout: false, hasClientBounds: false, allowInitialLayoutPersistence: true,
        unpositionedNodeCount: 0, appliedPositions: applied
    };
    const store = new Map<string, unknown>([
        [WORKFLOW_LAYOUT_PERSISTENCE_KEY, layoutMeta],
        [WORKFLOW_NETWORK_MODEL_KEY, { documentUri: 'file:///w/chat.py', layoutTarget: { filePath: '/w/chat.py', networkId: 'ticket_summary' } }]
    ]);
    const byId = new Map<string, GModelElement>();
    const index = (element: GModelElement): void => {
        byId.set(element.id, element);
        element.children.forEach(index);
    };
    index(root);
    const saves: Array<Map<string, Point>> = [];
    const reroutes: Array<{ elementIds?: string[] }> = [];
    let layouts = 0;
    const handler: any = new WorkflowModelSubmissionHandler();
    handler.layoutEngine = { layout: async () => { layouts += 1; } };
    handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
    handler.modelState = {
        root, index: { get: () => undefined, find: (id: string) => byId.get(id) },
        get: (key: string) => store.get(key), set: (key: string, value: unknown) => store.set(key, value)
    };
    handler.serializer = { createSchema: () => ({}) };
    handler.commandStack = { isDirty: false };
    handler.requestModelAction = { requestId: 'r1' };
    handler.layoutPersistence = {
        loadLayout: async () => new Map(applied),
        saveLayoutImmediate: async (_file: string, _id: string, positions: Map<string, Point>) => { saves.push(new Map(positions)); }
    };
    handler.rerouteHandler = { runReroute: async (operation: any) => { reroutes.push(operation); } };
    const signal = new AgentStructuralEditSignal();
    mark(signal);
    signal.noteSourceReloaded();
    handler.agentEditSignal = signal;
    return { handler, signal, saves, reroutes, layoutMeta, layouts: () => layouts };
}

const placesOf = (...nodes: GNode[]) => new Map(nodes.map(each => [each.id, { ...(each as any).position }] as [string, Point]));

describe('the nodes an agent made, without an edge', () => {
    it('are found among the nodes of the root by their names, when no edge ends on one', () => {
        const translate = node('translate', { x: 241, y: 160 });
        const { root } = chain(translate);
        expect(nodesMadeAlone(root, new Set(['translate']))).toEqual([translate]);
        // A name the root has no node of: laid out with the rest.
        expect(nodesMadeAlone(root, new Set(['translate', 'missing']))).toBeUndefined();
    });

    it('are not alone when an edge ends on one of their ports, or on the node itself', () => {
        const wired = chain(node('translate', { x: 241, y: 160 }), edge('e2', 'summary.Out', 'translate.In'));
        expect(nodesMadeAlone(wired.root, new Set(['translate']))).toBeUndefined();
        const onNode = chain(node('translate', { x: 241, y: 160 }), edge('e2', 'translate', 'Out.In'));
        expect(nodesMadeAlone(onNode.root, new Set(['translate']))).toBeUndefined();
    });

    it('are found by their name before the key of a boundary of the same name', () => {
        const boundary = GNode.builder().id('b_out').type(WorkflowDiagramTypes.NODE_ACTOR).position(600, 28).size(40, 28)
            .addArg(WorkflowDiagramMetadata.PORT_NAME, 'Report').build();
        const made = node('Report', { x: 241, y: 160 });
        const { root } = chain(boundary, made);
        expect(nodesMadeAlone(root, new Set(['Report']))).toEqual([made]);
    });

    it('are laid out with the rest when another node has no place from the load', () => {
        const translate = node('translate', { x: 241, y: 160 });
        const handAdded = node('handAdded', { x: 0, y: 0 });
        const { root, summary, inNode, outNode } = chain(translate, handAdded);
        const applied = placesOf(inNode, summary, outNode, translate);
        expect(othersAllPlaced(root, [translate], applied)).toBe(false);
        applied.set('handAdded', { x: 0, y: 0 });
        expect(othersAllPlaced(root, [translate], applied)).toBe(true);
    });

    it('are not alone when made inside another node', () => {
        const group = GNode.builder().id('g').type(WorkflowDiagramTypes.NODE_ACTOR).position(0, 200).size(400, 200)
            .addChildren(node('inner', { x: 20, y: 40 })).build();
        const { root } = chain(group);
        expect(nodesMadeAlone(root, new Set(['inner']))).toBeUndefined();
    });

    it('keep a clear place, and are parked when the place is taken, too near, or none', () => {
        const clear = node('clear', { x: 241, y: 160 });
        const onSummary = node('onSummary', { x: 260, y: 30 });
        const near = node('near', { x: 241, y: 12 + 60 + MADE_NODE_CLEARANCE - 5 });
        const placeless = node('placeless', { x: 600, y: 300 });
        const unsized = node('unsized', { x: 900, y: 300 });
        (unsized as any).size = { width: -1, height: -1 };
        const { root } = chain(clear, onSummary, near, placeless, unsized);
        const parked = madeNodesToPark(root, [clear, onSummary, near, placeless, unsized], each => each !== placeless);
        expect([...parked].map(each => each.id)).toEqual(['onSummary', 'near', 'placeless', 'unsized']);
    });

    it('do not keep two of them on one place', () => {
        const first = node('first', { x: 241, y: 160 });
        const second = node('second', { x: 250, y: 170 });
        const { root } = chain(first, second);
        expect([...madeNodesToPark(root, [first, second], () => true)].map(each => each.id)).toEqual(['second']);
    });
});

describe('the submit after an agent made a node and nothing else', () => {
    it('draws it where the agent asked when that place is clear, and moves nothing', async () => {
        const translate = node('translate', { x: 241, y: 160 });
        const { root, summary, inNode, outNode } = chain(translate);
        const applied = placesOf(inNode, summary, outNode, translate);
        const h = harness(root, applied, signal => signal.markPending(['translate']));
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(0);
        expect([inNode, summary, outNode, translate].map(each => (each as any).position)).toEqual([...applied.values()]);
        // Its place was saved by the create; nothing new to save, nothing to route.
        expect(h.saves).toEqual([]);
        expect(h.reroutes).toEqual([]);
        expect(h.signal.isPending()).toBe(false);
    });

    it('parks it under the diagram when the place the agent asked for is taken, and moves nothing else', async () => {
        // Over `summary`, though not on its very place: a layout with two nodes on one point is
        // not used at all on load, and the whole diagram is laid out then.
        const translate = node('translate', { x: 260, y: 30 });
        const { root, summary, inNode, outNode } = chain(translate);
        const applied = placesOf(inNode, summary, outNode, translate);
        const h = harness(root, applied, signal => signal.markPending(['translate']));
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(0);
        expect([inNode, summary, outNode].map(each => (each as any).position)).toEqual([...applied.values()].slice(0, 3));
        // Under the lowest node, at the left of the diagram, as a palette node without a place is.
        expect((translate as any).position).toEqual({ x: 12, y: 12 + 60 + 80 });
        expect(h.saves.length).toBe(1);
        expect(h.saves[0].get('translate')).toEqual({ x: 12, y: 152 });
        expect(h.saves[0].get('summary')).toEqual({ x: 241, y: 12 });
        // And the session reads the parked place as the one the node has.
        expect(h.layoutMeta.appliedPositions?.get('translate')).toEqual({ x: 12, y: 152 });
    });

    it('lays the whole diagram out when the same reload brought a node without a place', async () => {
        const translate = node('translate', { x: 241, y: 160 });
        const handAdded = node('handAdded', { x: 0, y: 0 });
        const { root, summary, inNode, outNode } = chain(translate, handAdded);
        const h = harness(root, placesOf(inNode, summary, outNode, translate), signal => signal.markPending(['translate']));
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(1);
    });

    it('routes again a wire the made node now sits on', async () => {
        // Clear of every node, but across the wire from `summary` to `Out`.
        const translate = node('translate', { x: 405, y: 30 }, { width: 60, height: 20 });
        const { root, summary, inNode, outNode } = chain(translate);
        const h = harness(root, placesOf(inNode, summary, outNode, translate), signal => signal.markPending(['translate']));
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(0);
        expect((translate as any).position).toEqual({ x: 405, y: 30 });
        expect(h.reroutes.map(each => each.elementIds)).toEqual([['e1']]);
        expect(h.saves.length).toBe(1);
    });

    it('lays the whole diagram out when the made node is wired by the time the reload comes', async () => {
        const translate = node('translate', { x: 241, y: 160 });
        const { root, summary, inNode, outNode } = chain(translate, edge('e2', 'summary.Out', 'translate.In'));
        const h = harness(root, placesOf(inNode, summary, outNode, translate), signal => signal.markPending(['translate']));
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(1);
    });

    it('lays the whole diagram out when an edge came with the node, as before', async () => {
        const translate = node('translate', { x: 241, y: 160 });
        const { root, summary, inNode, outNode } = chain(translate);
        const h = harness(root, placesOf(inNode, summary, outNode, translate), signal => {
            signal.markPending(['translate']);
            signal.markPending();
        });
        await h.handler.submitModelDirectly();
        expect(h.layouts()).toBe(1);
    });
});
