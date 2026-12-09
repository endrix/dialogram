/**
 * The view follows a model that moves what the reader saw, or adds
 * something, out of sight (view-follow.ts): an agent's edit lays the whole
 * view out again, and the node it added, or the one the reader was looking
 * at, used to land past the edge of the canvas.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeBoundsOperation } from '@eclipse-glsp/protocol';
import { ViewportAnimation } from '@eclipse-glsp/sprotty';
import {
    OWN_MOVE_ANSWER_MS,
    ViewFollow,
    drawingOf,
    followViewport,
    keptInSight,
    movedOrAdded,
    seenThrough,
    type FollowedViewport
} from '../src/view-follow';
import { NAME_ZOOM } from '../src/zoom-detail';
import { AnchoredUpdateModelCommand } from '../src/anchored-update-model-command';
import { settleViewport } from '../src/viewport-preserving-set-model-command';

type Place = [x: number, y: number, width?: number, height?: number];

/** A model as Sprotty holds it, enough for the follow: nodes with ports, edges between the ports. */
function model(nodes: Record<string, Place>, edges: Array<[string, string]> = [], view: FollowedViewport = { zoom: 1, scroll: { x: 0, y: 0 } }): any {
    const root: any = {
        id: 'graph',
        type: 'graph',
        zoom: view.zoom,
        scroll: { ...view.scroll },
        canvasBounds: { x: 0, y: 0, width: 800, height: 600 },
        args: { sourceUri: 'file:///w.py', 'wf:workflowName': 'w' },
        children: []
    };
    for (const [id, [x, y, width = 100, height = 60]] of Object.entries(nodes)) {
        root.children.push({
            id,
            type: 'node:task',
            position: { x, y },
            size: { width, height },
            children: [
                { id: `${id}_in`, type: 'port:input', position: { x: -5, y: 20 }, size: { width: 10, height: 10 } },
                { id: `${id}_out`, type: 'port:output', position: { x: width - 5, y: 20 }, size: { width: 10, height: 10 } },
                { id: `${id}_name`, type: 'label:name', position: { x: 10, y: 5 }, size: { width: 40, height: 12 } }
            ]
        });
    }
    for (const [source, target] of edges) {
        root.children.push({ id: `e${root.children.length}`, type: 'edge:connection', sourceId: `${source}_out`, targetId: `${target}_in` });
    }
    return indexed(root);
}

/** The root with Sprotty's index and each element's parent. */
function indexed(root: any): any {
    const all = new Map<string, any>();
    const walk = (element: any, parent: any): void => {
        all.set(element.id, element);
        if (parent) {
            element.parent = parent;
        }
        (element.children ?? []).forEach((child: any) => walk(child, element));
    };
    walk(root, undefined);
    root.index = { getById: (id: string) => all.get(id) };
    return root;
}

const view = (zoom: number, x = 0, y = 0): FollowedViewport => ({ zoom, scroll: { x, y } });
const AREA = { x: 0, y: 0, width: 800, height: 600 };
const MARGIN = 16;

/** Where a node is drawn on the canvas at `viewport`. */
function onCanvas(root: any, id: string, viewport: FollowedViewport): { left: number; top: number; right: number; bottom: number } {
    const box = drawingOf(root).nodes.get(id)!;
    return {
        left: (box.x - viewport.scroll.x) * viewport.zoom,
        top: (box.y - viewport.scroll.y) * viewport.zoom,
        right: (box.x + box.width - viewport.scroll.x) * viewport.zoom,
        bottom: (box.y + box.height - viewport.scroll.y) * viewport.zoom
    };
}

function inView(root: any, id: string, viewport: FollowedViewport, area = AREA): boolean {
    const at = onCanvas(root, id, viewport);
    return at.left >= area.x - 0.5 && at.top >= area.y - 0.5 && at.right <= area.x + area.width + 0.5 && at.bottom <= area.y + area.height + 0.5;
}

describe('what of a model the view follows', () => {
    it('reads each node where it is in the diagram, through the nodes and compartments that hold it', () => {
        const root: any = { id: 'graph', type: 'graph', children: [] };
        root.children.push({
            id: 'group', type: 'node:group', position: { x: 100, y: 50 }, size: { width: 400, height: 300 },
            children: [{
                id: 'group_body', type: 'comp:body', position: { x: 10, y: 30 }, size: { width: 380, height: 260 },
                children: [{ id: 'inner', type: 'node:task', position: { x: 20, y: 40 }, size: { width: 80, height: 50 } }]
            }]
        });
        // Not measured yet: not drawn, not followed.
        root.children.push({ id: 'unsized', type: 'node:task', position: { x: 0, y: 0 }, size: { width: -1, height: -1 } });
        const drawing = drawingOf(root);
        expect(drawing.nodes.get('group')).toEqual({ x: 100, y: 50, width: 400, height: 300 });
        expect(drawing.nodes.get('inner')).toEqual({ x: 130, y: 120, width: 80, height: 50 });
        expect(drawing.nodes.has('group_body')).toBe(false);
        expect(drawing.nodes.has('unsized')).toBe(false);
    });

    it('knows an edge by what it joins, not by its id, with the nodes at its two ends', () => {
        const before = model({ a: [0, 0], b: [200, 0] }, [['a', 'b']]);
        const after = model({ a: [0, 0], b: [200, 0] }, [['a', 'b'], ['a', 'b']]);
        // Renumbered: the producer numbered the edges again.
        after.children.find((e: any) => e.type === 'edge:connection').id = 'renumbered';
        expect([...drawingOf(before).edges]).toEqual([['a_out→b_in', ['a', 'b']]]);
        expect([...drawingOf(after).edges]).toEqual([['a_out→b_in', ['a', 'b']], ['a_out→b_in#2', ['a', 'b']]]);
    });

    it('keeps the nodes seen, where they are now, and takes what was added: a node, and both ends of a new edge', () => {
        const before = model({ a: [0, 0], b: [760, 0], c: [300, 300], e: [720, 200] }, [['a', 'c']]);
        const after = model({ a: [10, 0], b: [760, 0], c: [300, 300], e: [720, 200], d: [900, 400] }, [['a', 'c'], ['c', 'b']]);
        const seen = seenThrough(AREA, view(1));
        const { kept, added } = keptInSight(drawingOf(before), drawingOf(after), seen);
        // `b` was mostly past the edge: not kept. `e`, cut but with its middle in sight, is.
        expect(kept).toEqual([
            { box: { x: 10, y: 0, width: 100, height: 60 }, whole: true, clear: true },
            { box: { x: 300, y: 300, width: 100, height: 60 }, whole: true, clear: true },
            { box: { x: 720, y: 200, width: 100, height: 60 }, whole: false, clear: true }
        ]);
        expect(added).toEqual([
            { x: 900, y: 400, width: 100, height: 60 },
            { x: 300, y: 300, width: 100, height: 60 },
            { x: 760, y: 0, width: 100, height: 60 }
        ]);
    });

    it('keeps a node beside or under an overlay, its middle on the canvas, as not clear', () => {
        // The chat card covers the bottom 200 px of the canvas.
        const before = model({ a: [100, 100], under: [300, 450], gone: [300, 700] });
        const after = model({ a: [100, 100], under: [300, 460], gone: [300, 700] });
        const { kept } = keptInSight(drawingOf(before), drawingOf(after), seenThrough({ x: 0, y: 0, width: 800, height: 400 }, view(1)), seenThrough(AREA, view(1)));
        expect(kept).toEqual([
            { box: { x: 100, y: 100, width: 100, height: 60 }, whole: true, clear: true },
            { box: { x: 300, y: 460, width: 100, height: 60 }, whole: true, clear: false }
        ]);
    });

    it('tells a model that moves or adds nothing from one that does', () => {
        const before = drawingOf(model({ a: [0, 0], b: [200, 0] }, [['a', 'b']]));
        expect(movedOrAdded(before, drawingOf(model({ a: [0, 0], b: [200, 0] }, [['a', 'b']])))).toBe(false);
        // Taking away is not a change the view must follow.
        expect(movedOrAdded(before, drawingOf(model({ a: [0, 0] })))).toBe(false);
        expect(movedOrAdded(before, drawingOf(model({ a: [0, 0], b: [201, 0] }, [['a', 'b']])))).toBe(true);
        expect(movedOrAdded(before, drawingOf(model({ a: [0, 0], b: [200, 0], c: [400, 0] }, [['a', 'b']])))).toBe(true);
        expect(movedOrAdded(before, drawingOf(model({ a: [0, 0], b: [200, 0] }, [['a', 'b'], ['b', 'a']])))).toBe(true);
    });
});

describe('where the view follows to', () => {
    const follow = (before: any, after: any, viewport: FollowedViewport, area = AREA) =>
        followViewport({ before: drawingOf(before), after: drawingOf(after), viewport, area, margin: MARGIN });

    it('follows a node cut by the edge, its middle in sight, that the layout moves out; leaves it cut while it stays', () => {
        // A boundary's box holds room for its name: drawn whole, its box can be cut.
        const before = model({ a: [300, 100], f: [720, 100] });
        expect(follow(before, model({ a: [300, 100], f: [720, 100], d: [300, 300] }), view(1))).toBeUndefined();
        const after = model({ a: [300, 100], f: [900, 100] });
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(1);
        expect(inView(after, 'f', followed) && inView(after, 'a', followed)).toBe(true);
    });

    it('stays when all it keeps in sight is in sight, whatever moved out of sight was not seen', () => {
        const before = model({ a: [100, 100], far: [2000, 100] });
        const after = model({ a: [100, 100], far: [2600, 900], near: [300, 300] });
        expect(follow(before, after, view(1))).toBeUndefined();
    });

    it('pans just far enough to bring in a node added past the right edge, at the zoom there is', () => {
        const before = model({ a: [100, 100], b: [400, 100] });
        const after = model({ a: [100, 100], b: [400, 100], c: [760, 100] }, [['b', 'c']]);
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(1);
        expect(followed.scroll.x).toBeCloseTo(860 - (800 - MARGIN));
        // The new node a margin inside the right edge; the rest where it can stay.
        expect(onCanvas(after, 'c', followed).right).toBeCloseTo(800 - MARGIN);
        expect(followed.scroll.y).toBe(0);
        expect(['a', 'b', 'c'].every(id => inView(after, id, followed))).toBe(true);
    });

    it('zooms out just enough to keep the whole drawing in sight when a new layout makes it wider than the view', () => {
        // The reader saw it all; the agent's edit laid it out again, wider.
        const before = model({ in: [20, 200], a: [200, 200], b: [450, 200], out: [680, 200] });
        const after = model({ in: [20, 260], a: [200, 120], b: [450, 300], c: [700, 300], out: [980, 260] }, [['b', 'c']]);
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBeLessThan(1);
        // Exactly as far as it takes: the drawing fills the width, margins kept.
        expect(followed.zoom).toBeCloseTo((800 - 2 * MARGIN) / (1080 - 20));
        expect(['in', 'a', 'b', 'c', 'out'].every(id => inView(after, id, followed))).toBe(true);
        // And it is centred: as much room above it as below.
        expect((onCanvas(after, 'a', followed).top + onCanvas(after, 'b', followed).bottom) / 2).toBeCloseTo(300);
        expect(onCanvas(after, 'in', followed).left).toBeCloseTo(MARGIN);
    });

    it('centres what it keeps in sight in the free area when it zooms out, not against the side it was', () => {
        // The chat card covers the bottom: the area seen is the top 400 px.
        // The reader saw `a` and `b` at the left; an edit adds `c` far under them.
        const area = { x: 0, y: 0, width: 800, height: 400 };
        const before = model({ a: [100, 100], b: [100, 250] });
        const after = model({ a: [100, 100], b: [100, 250], c: [100, 600] }, [['b', 'c']]);
        const followed = follow(before, after, view(1), area)!;
        expect(followed.zoom).toBeCloseTo((400 - 2 * MARGIN) / (660 - 100));
        expect(['a', 'b', 'c'].every(id => inView(after, id, followed, area))).toBe(true);
        // In the middle of the area, both ways: the shortest move left it at the left.
        const a = onCanvas(after, 'a', followed);
        const c = onCanvas(after, 'c', followed);
        expect((a.left + a.right) / 2).toBeCloseTo(400);
        expect((a.top + c.bottom) / 2).toBeCloseTo(200);
    });

    it('centres in an area that does not start at the corner of the canvas', () => {
        // The outline covers the left: the area seen is right of it.
        const area = { x: 200, y: 0, width: 600, height: 600 };
        const before = model({ a: [300, 100], b: [500, 100] });
        const after = model({ a: [300, 100], b: [500, 100], c: [1000, 300] }, [['b', 'c']]);
        const followed = follow(before, after, view(1), area)!;
        expect(followed.zoom).toBeLessThan(1);
        const a = onCanvas(after, 'a', followed);
        const c = onCanvas(after, 'c', followed);
        expect(a.left).toBeCloseTo(200 + MARGIN);
        expect(c.right).toBeCloseTo(800 - MARGIN);
        expect((a.top + c.bottom) / 2).toBeCloseTo(300);
    });

    it('never zooms in', () => {
        const before = model({ a: [0, 0], b: [1500, 0] });
        const after = model({ a: [0, 0], c: [300, 0] });
        // Zoomed out to see both; the drawing shrank: nothing to bring in.
        expect(follow(before, after, view(0.5))).toBeUndefined();
        // A node added out of sight, small enough to fit: brought in at 0.5.
        const followed = follow(before, model({ a: [0, 0], b: [1500, 0], c: [1700, 0] }), view(0.5))!;
        expect(followed.zoom).toBe(0.5);
    });

    it('brings in both ends of a new edge between nodes already there', () => {
        const before = model({ a: [100, 100], b: [100, 900] });
        const after = model({ a: [100, 100], b: [100, 900] }, [['a', 'b']]);
        const followed = follow(before, after, view(1))!;
        expect(inView(after, 'a', followed) && inView(after, 'b', followed)).toBe(true);
        expect(followed.zoom).toBeCloseTo((600 - 2 * MARGIN) / (960 - 100));
        // Zoomed out: in the middle across, not where the zoom left it.
        const a = onCanvas(after, 'a', followed);
        expect((a.left + a.right) / 2).toBeCloseTo(400);
    });

    it('brings in the far end of a new edge alone when both would take a zoom below the names', () => {
        const before = model({ a: [100, 100], b: [100, 3000] });
        const after = model({ a: [100, 100], b: [100, 3000] }, [['a', 'b']]);
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(1);
        expect(inView(after, 'b', followed)).toBe(true);
        expect(onCanvas(after, 'b', followed).bottom).toBeCloseTo(600 - MARGIN);
    });

    it('brings in the added node nearest the view when what was added is too far apart', () => {
        const before = model({ a: [100, 100] });
        const after = model({ a: [100, 100], near: [900, 100], far: [9000, 100] });
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(1);
        expect(inView(after, 'near', followed)).toBe(true);
        expect(inView(after, 'far', followed)).toBe(false);
    });

    it('keeps the middle of what was seen, at the names’ zoom, when a new layout spreads it and adds nothing', () => {
        const before = model({ a: [100, 100], b: [300, 100], c: [500, 100] });
        const after = model({ a: [0, 100], b: [3000, 100], c: [6000, 100] });
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(NAME_ZOOM);
        // `b`, in the middle, is in the middle of the canvas, both ways.
        const at = onCanvas(after, 'b', followed);
        expect((at.left + at.right) / 2).toBeCloseTo(400);
        expect((at.top + at.bottom) / 2).toBeCloseTo(300);
    });

    it('keeps the shortest pan when the view is at the names’ zoom already', () => {
        // No zoom out, so no centring either: the far end of the new edge comes in at the edge.
        const before = model({ a: [100, 100], b: [3000, 100] });
        const after = model({ a: [100, 100], b: [3000, 100] }, [['a', 'b']]);
        const followed = follow(before, after, view(NAME_ZOOM))!;
        expect(followed.zoom).toBe(NAME_ZOOM);
        expect(followed.scroll.y).toBe(0);
        expect(onCanvas(after, 'b', followed).right).toBeCloseTo(800 - MARGIN);
    });

    it('zooms out no further than the zoom the names are drawn at: past it, what was added comes in alone', () => {
        const before = model({ a: [100, 100], b: [500, 100] });
        // Far right: keeping `a` and `b` too would take a zoom below NAME_ZOOM.
        const after = model({ a: [100, 100], b: [500, 100], far: [4000, 100] });
        const followed = follow(before, after, view(1))!;
        expect(followed.zoom).toBe(1);
        expect(inView(after, 'far', followed)).toBe(true);
        // A pan, as short as it can be: the node at the right edge, a margin in.
        expect(onCanvas(after, 'far', followed).right).toBeCloseTo(800 - MARGIN);
        expect(NAME_ZOOM).toBeLessThan(1);
    });

    describe('with overlays on the canvas', () => {
        const followOn = (before: any, after: any, viewport: FollowedViewport, area: typeof AREA) =>
            followViewport({ before: drawingOf(before), after: drawingOf(after), viewport, area, canvas: AREA, margin: MARGIN });
        // The chat card covers the canvas under the top 250 px.
        const aboveCard = { x: 0, y: 0, width: 800, height: 250 };

        it('keeps in sight a node the reader saw beside the palette, outside the free area', () => {
            // The palette button: the free area starts 50 px from the left.
            const area = { x: 50, y: 0, width: 750, height: 600 };
            const before = model({ brief: [0, 200, 60, 30], a: [200, 200], b: [500, 200] }, [['brief', 'a'], ['a', 'b']]);
            const after = model({ brief: [0, 200, 60, 30], a: [200, 200], b: [500, 200], c: [1100, 200] }, [['brief', 'a'], ['a', 'b'], ['b', 'c']]);
            const followed = followOn(before, after, view(1), area)!;
            expect(['brief', 'a', 'b', 'c'].every(id => inView(after, id, followed, area))).toBe(true);
            // Seen in the free area alone, it was left out of sight past the left edge.
            const inFreeAreaAlone = follow(before, after, view(1), area)!;
            expect(onCanvas(after, 'brief', inFreeAreaAlone).right).toBeLessThan(0);
        });

        it('brings back a node the edit moves under the chat card', () => {
            const area = { x: 0, y: 0, width: 800, height: 400 };
            const before = model({ a: [100, 100], b: [400, 100] });
            const after = model({ a: [100, 100], b: [400, 450] });
            const followed = followOn(before, after, view(1), area)!;
            expect(inView(after, 'a', followed, area) && inView(after, 'b', followed, area)).toBe(true);
        });

        it('brings out from under the card what was under it, with a node added under it, instead of cutting it', () => {
            // A chain the card hides, and a node the server parks under the drawing, under the card too.
            const before = model({ in: [100, 300, 40, 30], summary: [300, 280], out: [600, 300, 40, 30] }, [['in', 'summary'], ['summary', 'out']]);
            const after = model({ in: [100, 300, 40, 30], summary: [300, 280], out: [600, 300, 40, 30], translate: [100, 520] }, [['in', 'summary'], ['summary', 'out']]);
            const followed = followOn(before, after, view(1), aboveCard)!;
            expect(['in', 'summary', 'out', 'translate'].every(id => inView(after, id, followed, aboveCard))).toBe(true);
            // Seen in the free area alone, the chain was not kept, and the pan to the new node cut `summary`.
            const inFreeAreaAlone = follow(before, after, view(1), aboveCard)!;
            expect(onCanvas(after, 'summary', inFreeAreaAlone).top).toBeLessThan(0);
        });

        it('follows a node seen whole beside the palette that the edit moves half off the canvas', () => {
            const area = { x: 50, y: 0, width: 750, height: 600 };
            const before = model({ brief: [0, 200, 60, 30], a: [200, 200] });
            const after = model({ brief: [-25, 200, 60, 30], a: [200, 200] });
            const followed = followOn(before, after, view(1), area)!;
            expect(inView(after, 'brief', followed, area)).toBe(true);
        });

        it('stays when a node under the card stays under it, so the card does not move the view at every edit', () => {
            const area = { x: 0, y: 0, width: 800, height: 400 };
            const before = model({ a: [100, 100], under: [300, 450] });
            const after = model({ a: [100, 100], under: [310, 460], c: [500, 100] });
            expect(followOn(before, after, view(1), area)).toBeUndefined();
        });

        it('leaves out what was under the card first when all of it would take a zoom below the names', () => {
            const area = { x: 0, y: 0, width: 800, height: 400 };
            const before = model({ a: [100, 100], under: [100, 450] });
            // The new layout puts `under` far below, and adds `c` past the right edge.
            const after = model({ a: [100, 100], under: [100, 2000], c: [900, 100] }, [['a', 'c']]);
            const followed = followOn(before, after, view(1), area)!;
            expect(followed.zoom).toBeGreaterThanOrEqual(NAME_ZOOM);
            expect(inView(after, 'a', followed, area) && inView(after, 'c', followed, area)).toBe(true);
            expect(inView(after, 'under', followed, area)).toBe(false);
        });
    });

    it('keeps what it brings in clear of what covers the canvas: inside the area the reader sees', () => {
        // The chat card covers the bottom: the area seen is the top 400 px.
        const area = { x: 0, y: 0, width: 800, height: 400 };
        const before = model({ a: [100, 100] });
        const after = model({ a: [100, 100], below: [100, 420] });
        const followed = follow(before, after, view(1), area)!;
        expect(inView(after, 'below', followed, area)).toBe(true);
        expect(inView(after, 'a', followed, area)).toBe(true);
        expect(onCanvas(after, 'below', followed).bottom).toBeCloseTo(400 - MARGIN);
    });
});

describe('which models the view follows', () => {
    function service(options: { waiting?: boolean; awaits?: boolean } = {}): ViewFollow {
        const follow = new ViewFollow();
        (follow as any).viewerOptions = { zoomLimits: { min: 0.1, max: 20 }, horizontalScrollLimits: { min: -100000, max: 100000 }, verticalScrollLimits: { min: -100000, max: 100000 } };
        (follow as any).initialViewport = { waiting: () => options.waiting === true };
        (follow as any).anchor = { awaits: () => options.awaits === true };
        return follow;
    }
    const before = () => model({ a: [100, 100], b: [400, 100] });
    const after = () => model({ a: [100, 100], b: [400, 100], c: [900, 100] }, [['b', 'c']]);

    afterEach(() => {
        vi.useRealTimers();
    });

    it('follows a model that adds a node out of sight', () => {
        const followed = service().follow(before(), after())!;
        expect(followed).toBeDefined();
        expect(inView(after(), 'c', followed)).toBe(true);
    });

    it('does not follow a model that moves and adds nothing, wherever the view is', () => {
        expect(service().follow(model({ a: [100, 100], b: [4000, 100] }), model({ a: [100, 100], b: [4000, 100] }))).toBeUndefined();
    });

    const moveB = (x: number) => ChangeBoundsOperation.create([{ elementId: 'b', newPosition: { x, y: 100 }, newSize: { width: 100, height: 60 } }]);

    it('does not follow what the reader’s own move changes, up to the model that answers it', () => {
        const follow = service();
        // The reader dragged `b` half off the right edge; the client drew it there already.
        follow.handle(moveB(750));
        const dragged = model({ a: [100, 100], b: [750, 100] });
        // A model in between, from before the move (`b` elsewhere), with an
        // agent's edit: followed for the node it adds, not for `b`.
        const between = follow.follow(model({ a: [100, 100], b: [400, 100] }), model({ a: [100, 100], b: [900, 100], c: [100, 560] }));
        expect(between).toEqual({ zoom: 1, scroll: { x: 0, y: 620 - (600 - MARGIN) } });
        // The answer: `b` where the reader put it. Not followed.
        expect(follow.follow(dragged, model({ a: [100, 100], b: [750, 100] }))).toBeUndefined();
        // After it, `b` moved off the canvas by a new layout is followed again.
        expect(follow.follow(model({ a: [100, 100], b: [400, 100] }), model({ a: [100, 100], b: [900, 100] }))).toBeDefined();
    });

    it('does not follow a group grown past the edge to hold a node the reader moved', () => {
        const follow = service();
        const grouped = (width: number, x: number): any => {
            const root = model({});
            root.children.push({
                id: 'g', type: 'node:group', position: { x: 50, y: 50 }, size: { width, height: 300 },
                children: [{ id: 'm', type: 'node:task', position: { x }, size: { width: 100, height: 60 } }]
            });
            root.children[0].children[0].position = { x, y: 40 };
            return indexed(root);
        };
        follow.handle(ChangeBoundsOperation.create([{ elementId: 'm', newPosition: { x: 640, y: 40 }, newSize: { width: 100, height: 60 } }]));
        expect(follow.follow(grouped(700, 640), grouped(800, 640))).toBeUndefined();
    });

    it('forgets a move nothing answered', () => {
        vi.useFakeTimers();
        const follow = service();
        follow.handle(moveB(400));
        vi.advanceTimersByTime(OWN_MOVE_ANSWER_MS + 1);
        expect(follow.follow(before(), model({ a: [100, 100], b: [900, 100] }))).toBeDefined();
    });

    it('leaves the first view to itself, and a toggle’s answer to the toggle’s anchor', () => {
        expect(service({ waiting: true }).follow(before(), after())).toBeUndefined();
        expect(service({ awaits: true }).follow(before(), after())).toBeUndefined();
    });

    it('does not follow from a canvas never measured, nor from the empty model a view starts with', () => {
        const unmeasured = before();
        unmeasured.canvasBounds = { x: 0, y: 0, width: -1, height: -1 };
        expect(service().follow(unmeasured, after())).toBeUndefined();
        expect(service().follow({ ...before(), type: 'NONE' }, after())).toBeUndefined();
    });
});

describe('the commands that follow', () => {
    const followed = { scroll: { x: 120, y: 40 }, zoom: 0.8 };

    it('the update scrolls and zooms at once when it is not animated', () => {
        const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
        command.viewFollow = { follow: () => followed };
        const newRoot: any = { id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 };
        expect(command.performUpdate({ id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 }, newRoot, {})).toBe(newRoot);
        expect(newRoot.scroll).toEqual(followed.scroll);
        expect(newRoot.zoom).toBe(0.8);
    });

    it('the update pans and zooms in the animation that moves the nodes', () => {
        const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel' } as any);
        command.viewFollow = { follow: () => followed };
        command.performUpdate({ id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 }, { id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 }, {});
        const viewport: any = { scroll: { x: 0, y: 0 }, zoom: 1 };
        const pan = command.createAnimations({ fades: [] }, viewport, { duration: 250, syncer: {} }).find((x: unknown) => x instanceof ViewportAnimation);
        expect(pan.oldViewport).toEqual({ scroll: { x: 0, y: 0 }, zoom: 1 });
        expect(pan.newViewport).toEqual(followed);
    });

    it('the update asks the follow before the anchor takes the toggle’s answer, and the anchor wins', () => {
        const order: string[] = [];
        const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
        command.viewFollow = { follow: () => { order.push('follow'); return followed; } };
        command.anchor = { take: () => { order.push('anchor'); return { scroll: { x: 5, y: 6 }, from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, pressed: 'p', id: 'p' }; } };
        const newRoot: any = { id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 };
        command.performUpdate({ id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 }, newRoot, {});
        expect(order).toEqual(['follow', 'anchor']);
        expect(newRoot.scroll).toEqual({ x: 5, y: 6 });
        expect(newRoot.zoom).toBe(1);
    });

    it('the update does not follow a model of another view', () => {
        const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
        const asked = vi.fn(() => followed);
        command.viewFollow = { follow: asked };
        const newRoot: any = { id: 'other', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 };
        command.performUpdate({ id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1 }, newRoot, {});
        expect(asked).not.toHaveBeenCalled();
        expect(newRoot.zoom).toBe(1);
    });

    it('a model set in the same view follows; a view navigated to does not', () => {
        const asked: unknown[] = [];
        const follow = (previous: unknown, next: unknown) => { asked.push(next); return followed; };
        const refreshed: any = model({ a: [0, 0] });
        expect(settleViewport(model({ a: [0, 0] }, [], view(1, 7, 8)), refreshed, new Map(), follow)).toBeUndefined();
        expect({ zoom: refreshed.zoom, scroll: refreshed.scroll }).toEqual(followed);
        const other: any = model({ a: [0, 0] });
        other.args = { sourceUri: 'file:///other.py', 'wf:workflowName': 'w' };
        expect(settleViewport(model({ a: [0, 0] }), other, new Map(), follow)).toBe('center');
        expect(asked).toEqual([refreshed]);
    });
});
