/**
 * A node stays drawn across a `SetModelAction` (canvas-in-sight.ts).
 *
 * The new root of a set has no canvas measured (-1 × -1) until Sprotty's
 * `InitializeCanvasBounds` comes back, and Sprotty's `isVisible` left every
 * node out of its first render: at each step of a run's overlay the diagram
 * flashed to its wires alone. Held against the canvas the old root was drawn
 * on, a node in sight stays drawn and one out of sight stays out.
 */
import 'reflect-metadata';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAST_MEASURED_CANVAS, canvasInSight, carryMeasuredCanvas, shapeInView } from '../src/canvas-in-sight';
import { WorkflowEdgeView } from '../src/views';

type Canvas = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

const NOT_MEASURED: Canvas = { x: 0, y: 0, width: -1, height: -1 };
const SCREEN: Canvas = { x: 0, y: 0, width: 800, height: 600 };

/** A root with one node at `at`, as much of both as the check reads. */
function graphWith(canvas: Canvas, at: Point, scroll: Point = { x: 0, y: 0 }, zoom = 1): { root: any; node: any } {
    const root: any = {
        id: 'graph', type: 'graph', children: [], args: {}, canvasBounds: canvas, scroll, zoom,
        // The root's own frame: where a point of the diagram is on the canvas.
        localToParent(box: Canvas) {
            return { x: (box.x - scroll.x) * zoom, y: (box.y - scroll.y) * zoom, width: box.width * zoom, height: box.height * zoom };
        }
    };
    root.root = root;
    const node: any = { id: 'node', type: 'node', parent: root, root, children: [], bounds: { ...at, width: 80, height: 40 } };
    root.children.push(node);
    return { root, node };
}

const main = { targetKind: 'main' };

describe('a node across a set model', () => {
    it('is left out, as Sprotty leaves it, while no canvas was ever measured', () => {
        const { node } = graphWith(NOT_MEASURED, { x: 100, y: 100 });
        expect(shapeInView(node, main)).toBe(false);
    });

    it('is drawn on a new root not measured yet when it was in sight of the canvas before', () => {
        const before = graphWith(SCREEN, { x: 100, y: 100 });
        const after = graphWith(NOT_MEASURED, { x: 100, y: 100 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, main)).toBe(true);
    });

    it('stays out when it is out of sight of the canvas before', () => {
        const before = graphWith(SCREEN, { x: 100, y: 100 });
        const after = graphWith(NOT_MEASURED, { x: 5000, y: 100 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, main)).toBe(false);
    });

    it('is held against the canvas before where the new root is scrolled to', () => {
        const before = graphWith(SCREEN, { x: 100, y: 100 });
        const after = graphWith(NOT_MEASURED, { x: 5000, y: 100 }, { x: 4900, y: 0 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, main)).toBe(true);
    });

    it('is held against the root\'s own canvas once it is measured', () => {
        const before = graphWith({ x: 0, y: 0, width: 4000, height: 3000 }, { x: 100, y: 100 });
        const after = graphWith(SCREEN, { x: 1000, y: 100 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, main)).toBe(false);
    });

    it('draws it on a canvas measured at 0 × 0 with none carried, as a wire is drawn', () => {
        const { node } = graphWith({ x: 0, y: 0, width: 0, height: 0 }, { x: 100, y: 100 });
        expect(shapeInView(node, main)).toBe(true);
    });

    it('takes a canvas measured at 0 × 0 (a hidden webview) for none', () => {
        const before = graphWith(SCREEN, { x: 100, y: 100 });
        const after = graphWith({ x: 0, y: 0, width: 0, height: 0 }, { x: 100, y: 100 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, main)).toBe(true);
    });

    it('is drawn by the hidden render, which measures', () => {
        const before = graphWith(SCREEN, { x: 100, y: 100 });
        const after = graphWith(NOT_MEASURED, { x: 5000, y: 100 });
        carryMeasuredCanvas(before.root, after.root);
        expect(shapeInView(after.node, { targetKind: 'hidden' })).toBe(true);
    });

    it('keeps the canvas through two sets before a measure', () => {
        const first = graphWith(SCREEN, { x: 0, y: 0 });
        const second = graphWith(NOT_MEASURED, { x: 0, y: 0 });
        const third = graphWith(NOT_MEASURED, { x: 0, y: 0 });
        carryMeasuredCanvas(first.root, second.root);
        carryMeasuredCanvas(second.root, third.root);
        expect(canvasInSight(third.root)).toEqual(SCREEN);
        expect((third.root as any)[LAST_MEASURED_CANVAS]).not.toBe(SCREEN);
    });
});

describe('a wire on a new root not measured yet', () => {
    function edgeOn(root: any, route: Array<{ x: number; y: number }>): any {
        const e: any = { id: 'e1', type: 'edge:connection', parent: root, root, children: [], args: {}, routingPoints: route, cssClasses: [] };
        return e;
    }
    const render = (e: any): unknown => new WorkflowEdgeView().render(e, { targetKind: 'main', renderChildren: () => [] } as any);

    it('is held against the canvas before, as a node is', () => {
        const before = graphWith(SCREEN, { x: 0, y: 0 });
        const after = graphWith(NOT_MEASURED, { x: 0, y: 0 });
        carryMeasuredCanvas(before.root, after.root);
        expect(render(edgeOn(after.root, [{ x: 100, y: 100 }, { x: 300, y: 100 }]))).toBeDefined();
        expect(render(edgeOn(after.root, [{ x: 100, y: 5000 }, { x: 300, y: 5000 }]))).toBeUndefined();
    });

    it('is drawn while no canvas was ever measured', () => {
        const { root } = graphWith(NOT_MEASURED, { x: 0, y: 0 });
        expect(render(edgeOn(root, [{ x: 100, y: 5000 }, { x: 300, y: 5000 }]))).toBeDefined();
    });
});

describe('the views of the client', () => {
    it('hold a node against the canvas in sight, not against Sprotty\'s isVisible', () => {
        const src = join(__dirname, '..', 'src');
        const callers = (readdirSync(src, { recursive: true }) as string[])
            .filter(name => name.endsWith('.ts'))
            .filter(name => /\bisVisible\(/.test(readFileSync(join(src, name), 'utf8')));
        expect(callers).toEqual([]);
    });
});
