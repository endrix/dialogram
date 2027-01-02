/**
 * A node dragged into a group that takes nodes, out of it, or from one to
 * another. The rule of the drag and what a drop sends are read from the tool
 * that has them, with GLSP's own listener; the arrow keys keep the rule that
 * holds a member in its group, and so does a drawing with no such group.
 */
import { describe, expect, it } from 'vitest';
import { GNode, moveFeature } from '@eclipse-glsp/client';
import { WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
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

    const positionTracker: { lastPositionOnDiagram?: Point } = {};
    const manager = {
        positionTracker,
        movementRestrictor: new ContainedMovementRestrictor(),
        hasValidPosition(moved: any, at?: Point) { return this.movementRestrictor.validate(moved, at ?? moved.position); },
        isValid(moved: any) { return this.hasValidPosition(moved); },
        createTracker: () => ({ isTracking: () => false, startTracking: () => undefined, stopTracking: () => undefined, dispose: () => undefined })
    };
    /** The classes feedback has put on an element now, by its id. */
    const lit = new Map<string, string[]>();
    const emitterOf = (): any => {
        const waiting: any[] = [];
        let undo: any[] = [];
        const put = (action: any): void => action?.elements?.forEach((each: any) => lit.set(each.id,
            [...(lit.get(each.id) ?? []).filter(name => !(action.remove ?? []).includes(name)), ...(action.add ?? [])]));
        const emitter = {
            add: (action: unknown, back: unknown) => { waiting.push([action, back]); return emitter; },
            submit: () => { waiting.splice(0).forEach(([action, back]) => { put(action); undo.push(back); }); return emitter; },
            dispose: () => { undo.forEach(put); undo = []; return emitter; }
        };
        return emitter;
    };
    const tool: any = Object.assign(new (WorkflowChangeBoundsTool as any)(), {
        changeBoundsManager: manager, createFeedbackEmitter: emitterOf, movementOptions: { allElementsNeedToBeValid: true }
    });
    const listener = tool.createChangeBoundsListener();
    /** What is sent when `moved` are dropped, each at a place in what it is in, the first held by the pointer at `pointer`. */
    const drop = (pointer: Point, ...moved: Array<[any, Point]>): unknown[] => {
        listener.mouseDown(moved[0][0], BUTTON);
        positionTracker.lastPositionOnDiagram = pointer;
        moved.forEach(([each, at]) => Object.assign(each, { position: at, selected: true }));
        listener.getElementsToMove = () => moved.every(([each]) => listener.isValidMove(each)) ? moved.map(([each]) => each) : [];
        return listener.handleMoveOnServer(root);
    };
    /** Which groups are highlighted while `held` is dragged to `at`, the pointer at `pointer`; and once it is dropped. */
    const shower = tool.createMoveMouseListener();
    const drag = (pointer: Point, held: any, at: Point): string[] => {
        shower.mouseDown(held, BUTTON);
        positionTracker.lastPositionOnDiagram = pointer;
        [inside, out].forEach(each => Object.assign(each, { selected: each === held }));
        Object.assign(held, { position: at });
        shower.getElementsToMove = () => [held];
        shower.draggingMouseMove(held, BUTTON);
        return [...lit].filter(([, classes]) => classes.includes(WorkflowDiagramCss.GROUP_TAKES)).map(([id]) => id);
    };
    const release = (): string[] => { shower.dispose(); return [...lit].filter(([, classes]) => classes.length > 0).map(([id]) => id); };
    return { root, inside, out, inner, one: children[0], two: children[1], manager, drop, drag, release,
        mayDrag: (each: any, at: Point) => listener.tool.changeBoundsManager.hasValidPosition(each, at) };
}
const BUTTON = { button: 0, clientX: 0, clientY: 0 } as MouseEvent;
const compound = (...operationList: unknown[]) => expect.objectContaining({ kind: 'compound', operationList });
const container = (elementId: string, targetContainerId: string, location: Point) =>
    ({ kind: 'changeContainer', isOperation: true, elementId, targetContainerId, location });
const bounds = (elementId: string, newPosition: Point) => expect.objectContaining({
    kind: 'changeBounds', newBounds: [{ elementId, newPosition, newSize: { width: 100, height: 40 } }]
});

describe('a node dragged between groups that take nodes', () => {
    it('is asked for in the group the pointer is in, at the place it was dropped', () => {
        // Held by its corner, its middle outside: into the other group; into the innermost of two; out to the diagram; in from it.
        const into = drawing();
        expect(into.drop({ x: 690, y: 190 }, [into.inside, { x: 685, y: 185 }])).toEqual([compound(container('in', 'two', { x: 685, y: 185 }))]);
        const innermost = drawing();
        expect(innermost.drop({ x: 425, y: 65 }, [innermost.inside, { x: 420, y: 62 }])).toEqual([compound(container('in', 'inner', { x: 420, y: 62 }))]);
        const outside = drawing();
        expect(outside.drop({ x: -5, y: 70 }, [outside.inside, { x: -45, y: 60 }])).toEqual([compound(container('in', 'root', { x: -45, y: 60 }))]);
        const from = drawing();
        expect(from.drop({ x: 295, y: 20 }, [from.out, { x: 290, y: 15 }])).toEqual([compound(container('out', 'one', { x: 290, y: 15 }))]);
    });

    it('dropped again before it is drawn there, is asked for where it is dropped then: back in the group it came from too', () => {
        const again = drawing();
        again.drop({ x: -5, y: 70 }, [again.inside, { x: -45, y: 60 }]);
        // (It is a child of its group still, in what the client shows.)
        expect(again.drop({ x: -15, y: 90 }, [again.inside, { x: -55, y: 80 }])).toEqual([compound(container('in', 'root', { x: -55, y: 80 }))]);
        expect(again.drop({ x: 60, y: 70 }, [again.inside, { x: 50, y: 60 }])).toEqual([compound(container('in', 'one', { x: 50, y: 60 }))]);
        // Drawn there, it is on the diagram, and a change of place as any.
        again.one.children = [];
        again.root.children.push(again.inside);
        again.inside.parent = again.root;
        expect(again.drop({ x: -5, y: 470 }, [again.inside, { x: -45, y: 460 }])).toEqual([compound(bounds('in', { x: -45, y: 460 }))]);
    });

    it('is a change of place as before where it stays in what it is in', () => {
        // Its middle over the group's right edge, the pointer in it: the group grows.
        const within = drawing();
        expect(within.drop({ x: 290, y: 95 }, [within.inside, { x: 280, y: 90 }])).toEqual([compound(bounds('in', { x: 280, y: 90 }))]);
        // Held in its group, its corner on the title: refused, as before.
        const onTitle = drawing();
        expect(onTitle.drop({ x: 90, y: 40 }, [onTitle.inside, { x: 80, y: 10 }])).toEqual([]);
        // Over a group with its middle, and the pointer beside it.
        const onDiagram = drawing();
        expect(onDiagram.drop({ x: 50, y: 210 }, [onDiagram.out, { x: 40, y: 175 }])).toEqual([compound(bounds('out', { x: 40, y: 175 }))]);
    });

    it('takes those dragged with it along: those beside it with it, one of another group where its middle is', () => {
        const both = drawing();
        expect(both.drop({ x: 460, y: 140 }, [both.inside, { x: 450, y: 130 }], [both.out, { x: 400, y: 470 }])).toEqual([
            compound(bounds('out', { x: 400, y: 470 })), compound(container('in', 'two', { x: 450, y: 130 }))
        ]);
        const beside = drawing();
        const other = node('other', { x: 0, y: 500 });
        beside.root.children.push(other);
        other.parent = beside.root;
        expect(beside.drop({ x: 410, y: 130 }, [beside.out, { x: 400, y: 120 }], [other, { x: 400, y: 220 }])).toEqual([
            compound(container('out', 'two', { x: 400, y: 120 }), container('other', 'two', { x: 400, y: 220 }))
        ]);
        // Those whose producer says where they are written go from the top.
        Object.assign(beside.out.args, { [WorkflowDiagramMetadata.GRAPH_NODE_SOURCE]: { file: '/w/flow', line: 12 } });
        Object.assign(other.args, { [WorkflowDiagramMetadata.GRAPH_NODE_SOURCE]: { file: '/w/flow', line: 9 } });
        expect(beside.drop({ x: 410, y: 130 }, [beside.out, { x: 400, y: 120 }], [other, { x: 400, y: 220 }])).toEqual([
            compound(container('other', 'two', { x: 400, y: 220 }), container('out', 'two', { x: 400, y: 120 }))
        ]);
    });

    it('is refused over a block of the source that takes no nodes, as the palette is', () => {
        const on = drawing();
        on.two.args = {};
        expect(on.mayDrag(on.out, { x: 500, y: 20 })).toBe(true);
        on.two.cssClasses = [WorkflowDiagramCss.GROUP_BLOCK];
        expect(on.drop({ x: 510, y: 30 }, [on.out, { x: 500, y: 20 }])).toEqual([]);
        // Its part takes it, and the diagram beside it.
        expect(on.drop({ x: 430, y: 70 }, [on.out, { x: 500, y: 20 }])).toEqual([compound(container('out', 'inner', { x: 500, y: 20 }))]);
        const beside = drawing();
        expect(beside.drop({ x: 710, y: 30 }, [beside.out, { x: 650, y: 20 }])).toEqual([compound(bounds('out', { x: 650, y: 20 }))]);
    });

    it('has the group it would go to highlighted, that one alone, until it is dropped', () => {
        const on = drawing();
        expect(on.drag({ x: 50, y: 410 }, on.out, { x: 0, y: 400 })).toEqual([]);
        expect(on.drag({ x: 680, y: 190 }, on.out, { x: 680, y: 190 })).toEqual(['two']);
        expect(on.drag({ x: 425, y: 65 }, on.out, { x: 420, y: 62 })).toEqual(['inner']);
        // Where it is already too; not where it would go back to its place.
        expect(on.drag({ x: 60, y: 70 }, on.inside, { x: 50, y: 60 })).toEqual(['one']);
        expect(on.drag({ x: 60, y: 20 }, on.inside, { x: 50, y: 10 })).toEqual([]);
        expect(on.drag({ x: 680, y: 190 }, on.out, { x: 680, y: 190 })).toEqual(['two']);
        expect(on.release()).toEqual([]);
        // And no group that does not take nodes.
        const plain = drawing(false);
        expect(plain.drag({ x: 680, y: 190 }, plain.out, { x: 680, y: 190 })).toEqual([]);
    });

    it('stays in its group where no group takes nodes, where the arrow keys move it, and beside what cannot leave', () => {
        const plain = drawing(false);
        expect(plain.mayDrag(plain.inside, { x: -200, y: 60 })).toBe(false);
        expect(plain.drop({ x: 460, y: 140 }, [plain.inside, { x: 450, y: 130 }])).toEqual([compound(bounds('in', { x: 450, y: 130 }))]);
        expect(plain.drop({ x: 20, y: 60 }, [plain.out, { x: 10, y: 50 }])).toEqual([compound(bounds('out', { x: 10, y: 50 }))]);

        // The keys ask the bound rule, which the tool's own manager has.
        const keys = drawing();
        expect(keys.mayDrag(keys.inside, { x: -200, y: 60 })).toBe(true);
        expect(keys.manager.hasValidPosition(keys.inside, { x: -200, y: 60 })).toBe(false);

        // With a group selected beside it, and in a view that is not edited.
        const mixed = drawing();
        expect(mixed.drop({ x: -190, y: 70 }, [mixed.inside, { x: -200, y: 60 }], [mixed.two, { x: 150, y: 0 }])).toEqual([]);
        for (const args of [{ [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true }, { [WorkflowDiagramMetadata.STALE_SINCE]: 1 }]) {
            const shown = drawing();
            shown.root.args = args;
            expect(shown.mayDrag(shown.inside, { x: -200, y: 60 })).toBe(false);
        }
    });
});
