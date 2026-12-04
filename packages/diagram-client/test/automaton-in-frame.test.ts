/**
 * An automaton a product draws inside one of its own frames (mlir-viewer's
 * open `ats.fsm`): its transitions are drawn in the frame, so they are worked
 * out from the frame's states in the frame's coordinates, as an automaton the
 * root holds is in the root's.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { TransitionEdge, transitionDrawing } from '../src/automaton-views';

const T = WorkflowDiagramTypes;

const state = (id: string, x: number, y: number): any => ({
    id, type: T.NODE_STATE, position: { x, y }, size: { width: 70, height: 36 },
    args: { [WorkflowDiagramMetadata.ENTITY_NAME]: id }, children: []
});
const transition = (id: string, from: string, to: string): any => ({
    id, type: T.EDGE_TRANSITION, sourceId: from, targetId: to,
    args: { [WorkflowDiagramMetadata.EDGE_LABEL]: id, [WorkflowDiagramMetadata.TRANSITION_LABEL_WIDTH]: 30 }, children: []
});

/** The root, its elements adopted: each knows its parent, the root, and its edges' two states. */
function model(children: any[]): any {
    const root: any = { id: 'root', type: T.GRAPH, children };
    const byId = new Map<string, any>();
    const adopt = (parent: any): void => (parent.children ?? []).forEach((child: any) => {
        child.parent = parent;
        child.root = root;
        byId.set(child.id, child);
        adopt(child);
    });
    adopt(root);
    for (const element of byId.values()) {
        if (element.sourceId) {
            element.source = byId.get(element.sourceId);
            element.target = byId.get(element.targetId);
        }
    }
    return { root, byId };
}

const automaton = (): any[] => [state('a', 20, 40), state('b', 260, 40), transition('go', 'a', 'b'), transition('wait', 'b', 'b')];

describe('an automaton in a frame', () => {
    it('draws each transition in the coordinates of the frame that holds it, as at the root', () => {
        const atRoot = model(automaton());
        const frame = { id: 'frame', type: T.NODE_GROUP, position: { x: 500, y: 300 }, size: { width: 400, height: 200 }, children: automaton() };
        const inFrame = model([frame]);
        for (const id of ['go', 'wait']) {
            const root = transitionDrawing(atRoot.byId.get(id))!;
            const held = transitionDrawing(inFrame.byId.get(id))!;
            expect(held).toBeDefined();
            expect(held.shape.path).toBe(root.shape.path);
            expect(held.label).toEqual(root.label);
        }
    });

    it('draws a loop on the state it leaves and comes back to', () => {
        const frame = { id: 'frame', type: T.NODE_GROUP, position: { x: 500, y: 300 }, size: { width: 400, height: 200 }, children: automaton() };
        const loop = transitionDrawing(model([frame]).byId.get('wait'))!;
        // Near `b` (260..330 across) in the frame, not 500 further right.
        expect(loop.shape.box.x).toBeGreaterThan(200);
        expect(loop.shape.box.x + loop.shape.box.width).toBeLessThan(450);
    });

    it("gives a link the label's place in the diagram: the frame's own place added", () => {
        const anchor = (edge: any): any => Object.getOwnPropertyDescriptor(TransitionEdge.prototype, 'linkAnchor')!.get!.call(edge);
        const atRoot = anchor(model(automaton()).byId.get('go'));
        const frame = { id: 'frame', type: T.NODE_GROUP, position: { x: 500, y: 300 }, size: { width: 400, height: 200 }, children: automaton() };
        const inFrame = anchor(model([frame]).byId.get('go'));
        expect(inFrame).toEqual({ ...atRoot, x: atRoot.x + 500, y: atRoot.y + 300 });
    });
});
