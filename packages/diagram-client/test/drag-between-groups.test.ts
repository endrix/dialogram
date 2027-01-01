/**
 * A node dragged into a group that takes nodes, out of it, or from one to
 * another. The rule of the drag and what a drop sends are read from the tool
 * that has them, with GLSP's own listener; the arrow keys keep the rule that
 * holds a member in its group, and so does a drawing with no such group.
 */
import { describe, expect, it } from 'vitest';
import { GNode, moveFeature } from '@eclipse-glsp/client';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { WorkflowChangeBoundsTool } from '../src/change-bounds-drag-threshold';
import { ContainedMovementRestrictor } from '../src/contained-movement-restrictor';

type Point = { x: number; y: number };
const element = (type: string, id: string, at: Point, size: { width: number; height: number }, args: Record<string, unknown>, ...children: any[]): any => {
    const node: any = new GNode();
    Object.assign(node, { type, id, position: at, size, args, children });
    Object.defineProperty(node, 'bounds', { get: () => ({ ...node.position, ...node.size }) });
    node.features.add(moveFeature);
    children.forEach(child => { child.parent = node; });
    return node;
};
const node = (id: string, at: Point): any => element(WorkflowDiagramTypes.NODE_TASK, id, at, { width: 100, height: 40 },
    { [WorkflowDiagramMetadata.ENTITY_NAME]: id, [WorkflowDiagramMetadata.GRAPH_NODE_ID]: `id:${id}` });
const group = (id: string, at: Point, accepts: boolean, ...children: any[]): any => element(WorkflowDiagramTypes.NODE_GROUP, id, at, { width: 300, height: 200 },
    { [WorkflowDiagramMetadata.GROUP_SCOPE_ID]: id, ...(accepts ? { [WorkflowDiagramMetadata.GROUP_ACCEPTS]: true } : {}) }, ...children);

/** `one` at 0,0 holds `in`; `two` at 400,0 holds the group `inner`; `out` is on the diagram at 0,400. */
function drawing(accepts = true) {
    const inside = node('in', { x: 50, y: 60 });
    const out = node('out', { x: 0, y: 400 });
    const inner = group('inner', { x: 20, y: 60 }, accepts);
    inner.size = { width: 140, height: 66 };
    const children = [group('one', { x: 0, y: 0 }, accepts, inside), group('two', { x: 400, y: 0 }, accepts, inner), out];
    const root: any = { type: 'graph', id: 'root', args: {}, children };
    children.forEach(child => { child.parent = root; });

    const manager = {
        movementRestrictor: new ContainedMovementRestrictor(),
        hasValidPosition(moved: any, at?: Point) { return this.movementRestrictor.validate(moved, at ?? moved.position); },
        createTracker: () => ({ isTracking: () => false, startTracking: () => undefined, dispose: () => undefined })
    };
    const emitter = { add: () => emitter, submit: () => emitter, dispose: () => emitter };
    const tool: any = Object.assign(new (WorkflowChangeBoundsTool as any)(), {
        changeBoundsManager: manager, createFeedbackEmitter: () => emitter, movementOptions: { allElementsNeedToBeValid: true }
    });
    const listener = tool.createChangeBoundsListener();
    /** What is sent when `moved` are dropped, each at a place in what it is in. */
    const drop = (...moved: Array<[any, Point]>): unknown[] => {
        moved.forEach(([each, at]) => Object.assign(each, { position: at, selected: true }));
        listener.getElementsToMove = () => moved.every(([each]) => listener.isValidMove(each)) ? moved.map(([each]) => each) : [];
        return listener.handleMoveOnServer(root);
    };
    return { root, inside, out, inner, two: children[1], manager, drop, mayDrag: (each: any, at: Point) => listener.tool.changeBoundsManager.hasValidPosition(each, at) };
}
const compound = (...operationList: unknown[]) => expect.objectContaining({ kind: 'compound', operationList });
const container = (elementId: string, targetContainerId: string, location: Point) =>
    ({ kind: 'changeContainer', isOperation: true, elementId, targetContainerId, location });
const bounds = (elementId: string, newPosition: Point) => expect.objectContaining({
    kind: 'changeBounds', newBounds: [{ elementId, newPosition, newSize: { width: 100, height: 40 } }]
});

describe('a node dragged between groups that take nodes', () => {
    it('is asked for in the group its middle is over, at the place it was dropped', () => {
        // Into the other group, its corner still outside; into the innermost of two; out to the diagram; in from it.
        const into = drawing();
        expect(into.drop([into.inside, { x: 360, y: 120 }])).toEqual([compound(container('in', 'two', { x: 360, y: 120 }))]);
        const innermost = drawing();
        expect(innermost.drop([innermost.inside, { x: 430, y: 70 }])).toEqual([compound(container('in', 'inner', { x: 430, y: 70 }))]);
        const outside = drawing();
        expect(outside.drop([outside.inside, { x: -200, y: 60 }])).toEqual([compound(container('in', 'root', { x: -200, y: 60 }))]);
        const from = drawing();
        expect(from.drop([from.out, { x: 10, y: -5 }])).toEqual([compound(container('out', 'one', { x: 10, y: -5 }))]);
    });

    it('is a change of place as before where it stays in what it is in', () => {
        const within = drawing();
        expect(within.drop([within.inside, { x: 80, y: 90 }])).toEqual([compound(bounds('in', { x: 80, y: 90 }))]);
        // Its middle in its group, its corner on the title: refused, as before.
        const onTitle = drawing();
        expect(onTitle.drop([onTitle.inside, { x: 80, y: 10 }])).toEqual([]);
        const onDiagram = drawing();
        expect(onDiagram.drop([onDiagram.out, { x: 50, y: 500 }])).toEqual([compound(bounds('out', { x: 50, y: 500 }))]);
        // Two dropped together: the one that stays, and the one that goes.
        const both = drawing();
        expect(both.drop([both.inside, { x: 450, y: 130 }], [both.out, { x: 400, y: 470 }])).toEqual([
            compound(bounds('out', { x: 400, y: 470 })), compound(container('in', 'two', { x: 450, y: 130 }))
        ]);
    });

    it('stays in its group where no group takes nodes, where the arrow keys move it, and beside what cannot leave', () => {
        const plain = drawing(false);
        expect(plain.mayDrag(plain.inside, { x: -200, y: 60 })).toBe(false);
        expect(plain.drop([plain.inside, { x: 450, y: 130 }])).toEqual([compound(bounds('in', { x: 450, y: 130 }))]);
        expect(plain.drop([plain.out, { x: 10, y: 50 }])).toEqual([compound(bounds('out', { x: 10, y: 50 }))]);

        // The keys ask the bound rule, which the tool's own manager has.
        const keys = drawing();
        expect(keys.mayDrag(keys.inside, { x: -200, y: 60 })).toBe(true);
        expect(keys.manager.hasValidPosition(keys.inside, { x: -200, y: 60 })).toBe(false);

        // With a group selected beside it, and in a view that is not edited.
        const mixed = drawing();
        expect(mixed.drop([mixed.inside, { x: -200, y: 60 }], [mixed.two, { x: 150, y: 0 }])).toEqual([]);
        for (const args of [{ [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true }, { [WorkflowDiagramMetadata.STALE_SINCE]: 1 }]) {
            const shown = drawing();
            shown.root.args = args;
            expect(shown.mayDrag(shown.inside, { x: -200, y: 60 })).toBe(false);
        }
    });
});
