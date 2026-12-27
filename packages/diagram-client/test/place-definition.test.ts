// "Add to Diagram" from a catalog of definitions, in the diagram: where the
// node goes (a free place in sight, never on a node, never at the origin),
// the create operation sent (the palette's, with the catalog's mark), the
// refusal of a read-only view, and what the host is told of the view.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateNodeOperation, SetViewportAction } from '@eclipse-glsp/protocol';
import { PLACED_FROM_CATALOG_ARG, PlaceDefinitionAction, WorkflowDiagramMetadata } from '@dialogram/shared';
import { GAP, NODE_SIZE, freePlace, nodeSizeOf, revealing } from '../src/free-place';
import { overlaps, type Rect } from '../src/fit-geometry';
import { PLACE_KEPT_MS, PlaceDefinitionActionHandler, nodeBoxes, placeOn, takenBoxes, viewStateOf, visibleArea } from '../src/place-definition-handler';

const node = (x: number, y: number, width = 150, height = 60) => ({ x, y, width, height });
/** The room a node placed at `at` takes, its gap around it. */
const room = (at: { x: number; y: number }, size: { width: number; height: number }): Rect =>
    ({ x: at.x - GAP, y: at.y - GAP, width: size.width + 2 * GAP, height: size.height + 2 * GAP });
const inside = (box: Rect, area: Rect) =>
    box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height;

describe('the free place a definition is put at', () => {
    const visible = { x: 0, y: 0, width: 1000, height: 600 };

    it('is the middle of what is in sight when nothing is there', () => {
        const at = freePlace(visible, [], NODE_SIZE);
        // The middle is 425, 270; the grid's step is 20 here, and of two places as near, the higher.
        expect(at).toEqual({ x: 420, y: 260 });
    });

    it('is the free place nearest the middle, clear of every node by the gap, and in sight', () => {
        const taken = [node(400, 250), node(600, 250), node(400, 100)];
        const at = freePlace(visible, taken, NODE_SIZE);
        expect(taken.some(box => overlaps(room(at, NODE_SIZE), box))).toBe(false);
        expect(inside({ ...at, ...NODE_SIZE }, visible)).toBe(true);
        // Nearer the middle than any other free place on the grid would be is the rule; it is near it.
        expect(Math.hypot(at.x - 425, at.y - 270)).toBeLessThan(300);
    });

    it('is to the right of everything when nothing in sight is free, level with the top, never on a node', () => {
        const taken = [node(0, 0, 1000, 600)];
        const at = freePlace(visible, taken, NODE_SIZE);
        expect(at).toEqual({ x: 1060, y: 0 });
        expect(taken.some(box => overlaps({ ...at, ...NODE_SIZE }, box))).toBe(false);
    });

    it('is a margin in, never the origin, with nothing drawn and no canvas measured', () => {
        expect(freePlace(undefined, [], NODE_SIZE)).toEqual({ x: GAP, y: GAP });
        // What is in sight smaller than a node (zoomed far in): the node over its middle.
        const at = freePlace({ x: -500, y: -500, width: 10, height: 10 }, [], NODE_SIZE);
        expect(inside({ x: -496, y: -496, width: 2, height: 2 }, { ...at, ...NODE_SIZE })).toBe(true);
    });

    it('is on the grid in sight, wherever the view is scrolled', () => {
        const at = freePlace({ x: 1234, y: -567, width: 800, height: 500 }, [], NODE_SIZE);
        expect(Math.abs(at.x % 10)).toBe(0);
        expect(Math.abs(at.y % 10)).toBe(0);
        expect(inside({ ...at, ...NODE_SIZE }, { x: 1234, y: -567, width: 800, height: 500 })).toBe(true);
    });

    it('takes the size of the drawing\'s nodes, or a task node\'s with none', () => {
        expect(nodeSizeOf([])).toEqual(NODE_SIZE);
        expect(nodeSizeOf([node(0, 0, 100, 40), node(0, 0, 140, 50), node(0, 0, 300, 200)])).toEqual({ width: 140, height: 50 });
    });
});

/** A root as the diagram has it: its viewport, its measured canvas, its top-level children. */
function rootOf(children: Array<{ type: string; bounds?: Rect }>, extra: Record<string, unknown> = {}) {
    return {
        type: 'graph',
        scroll: { x: 100, y: 50 },
        zoom: 2,
        canvasBounds: { x: 0, y: 0, width: 800, height: 600 },
        children,
        args: {},
        ...extra
    };
}

describe('the diagram\'s part of it', () => {
    it('reads the nodes and frames of the top level, never a wire', () => {
        const root = rootOf([
            { type: 'node:actor', bounds: node(10, 10) },
            { type: 'frame:if', bounds: node(300, 10, 400, 300) },
            { type: 'edge', bounds: node(0, 0, 900, 900) },
            { type: 'node:actor' }
        ]);
        expect(takenBoxes(root)).toEqual([node(10, 10), node(300, 10, 400, 300)]);
    });

    it('takes what is in sight in the model\'s units, less the floating panels', () => {
        const root = rootOf([]);
        expect(visibleArea(root, () => [])).toEqual({ x: 100, y: 50, width: 400, height: 300 });
        // A panel down the right third: the free part is the left two thirds.
        expect(visibleArea(root, () => [{ x: 600, y: 0, width: 200, height: 600 }])).toEqual({ x: 100, y: 50, width: 300, height: 300 });
        expect(visibleArea({ ...root, canvasBounds: { x: 0, y: 0, width: -1, height: -1 } }, () => [])).toBeUndefined();
    });

    it('places in sight, clear of the nodes', () => {
        const nodes = [node(200, 150), node(320, 200)];
        const root = rootOf(nodes.map(bounds => ({ type: 'node:actor', bounds })));
        const at = placeOn(root, () => []);
        expect(nodes.some(box => overlaps(room(at, NODE_SIZE), box))).toBe(false);
        expect(inside({ ...at, ...NODE_SIZE }, { x: 100, y: 50, width: 400, height: 300 })).toBe(true);
    });

    it('tells the host the file, the graph and whether the view takes a node', () => {
        expect(viewStateOf(rootOf([], { args: { sourceUri: 'file:///w/a.py', 'wf:workflowFile': '/w/b.py', 'wf:workflowName': 'top' } })))
            .toEqual({ sourceUri: 'file:///w/a.py', workflowFile: '/w/b.py', view: 'top', readOnly: false });
        expect(viewStateOf(rootOf([], { args: { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true } }))).toEqual({ readOnly: true });
        expect(viewStateOf(undefined)).toEqual({ readOnly: false });
    });
});

describe('the size a new node is taken to have', () => {
    it('is a node\'s, never a frame\'s, a container\'s or a boundary port\'s, read inside the frames too', () => {
        const root = rootOf([
            { type: 'node:structure:if', bounds: node(0, 0, 3000, 3000), children: [
                { type: 'node:structure:then', bounds: node(10, 10, 1400, 2900), children: [
                    { type: 'node:actor', bounds: node(20, 20, 160, 70) },
                    { type: 'port:input', bounds: node(0, 0, 10, 10) }
                ] }
            ] },
            { type: 'node:group', bounds: node(0, 3100, 900, 900), children: [{ type: 'node:actor', bounds: node(5, 5, 140, 50) }] },
            { type: 'node:boundary:input', bounds: node(-100, 0, 20, 20) },
            { type: 'node:network', bounds: node(4000, 0, 1000, 800), children: [{ type: 'node:actor', bounds: node(0, 0, 150, 60) }] },
            { type: 'node:actor', bounds: node(4000, 900, 150, 60), children: [{ type: 'port:output', bounds: node(0, 0, 10, 10) }] }
        ] as never);
        expect(nodeBoxes(root)).toEqual([node(20, 20, 160, 70), node(5, 5, 140, 50), node(0, 0, 150, 60), node(4000, 900, 150, 60)]);
        expect(nodeSizeOf(nodeBoxes(root))).toEqual({ width: 150, height: 60 });
    });

    it('is a task node\'s on a view of one container with nothing inside it, and the place is in sight', () => {
        const root = rootOf([{ type: 'node:structure:foreach', bounds: node(-1000, -1000, 3000, 3000) }], { zoom: 1 });
        expect(nodeBoxes(root)).toEqual([]);
        const at = placeOn(root, () => []);
        expect(at.x).toBeLessThan(2100);
    });

    it('is a node\'s beside two frames: the place is chosen for a node, not a frame', () => {
        const root = rootOf([
            { type: 'frame:if', bounds: node(0, 0, 400, 300) },
            { type: 'frame:loop', bounds: node(450, 0, 400, 300) },
            { type: 'node:actor', bounds: node(0, 350, 150, 60) }
        ], { scroll: { x: -50, y: -50 }, zoom: 1, canvasBounds: { x: 0, y: 0, width: 1400, height: 800 } });
        const at = placeOn(root, () => []);
        expect(inside({ ...at, ...NODE_SIZE }, { x: -50, y: -50, width: 1400, height: 800 })).toBe(true);
        // The place a 150 x 60 node takes nearest the middle; a frame's 400 x 300 would be put elsewhere.
        expect(at).toEqual({ x: 580, y: 340 });
    });
});

describe('the view, when the place is out of sight', () => {
    it('is left as it is for a place in sight', () => {
        expect(revealing(node(100, 100), { scroll: { x: 0, y: 0 }, zoom: 1, free: node(0, 0, 800, 600) })).toBeUndefined();
    });

    it('is scrolled to put the place in the middle of the free part, at the zoom it has, where the node fits', () => {
        const shown = revealing(node(2000, 100), { scroll: { x: 0, y: 0 }, zoom: 1, free: node(0, 0, 800, 600) })!;
        expect(shown).toEqual({ scroll: { x: 2075 - 400, y: 130 - 300 }, zoom: 1 });
    });

    it('is zoomed out only as far as the node and its gap need, when zoomed far in', () => {
        const shown = revealing(node(0, 0, 150, 60), { scroll: { x: 20, y: 10 }, zoom: 8, free: node(0, 0, 960, 320) })!;
        expect(shown.zoom).toBeCloseTo(Math.min(960 / 210, 320 / 120));
        const inSight = { x: shown.scroll.x, y: shown.scroll.y, width: 960 / shown.zoom, height: 320 / shown.zoom };
        expect(inside(node(0, 0, 150, 60), inSight)).toBe(true);
    });

    it('when zoomed far in, places the node near what is in sight and moves the view to it', () => {
        // In sight: 120 x 40 model units around one node's corner.
        const root = rootOf([{ type: 'node:actor', bounds: node(0, 0) }, { type: 'node:actor', bounds: node(300, 0) }],
            { scroll: { x: 20, y: 10 }, zoom: 8, canvasBounds: { x: 0, y: 0, width: 960, height: 320 }, id: 'graph' });
        const sent: unknown[] = [];
        const handler = new PlaceDefinitionActionHandler();
        (handler as any).editorContext = { modelRoot: root };
        (handler as any).actionDispatcher = { dispatch: async (action: unknown) => void sent.push(action) };
        (handler as any).covered = () => [];
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        const viewport = sent.find(action => (action as { kind?: string }).kind === SetViewportAction.KIND) as SetViewportAction;
        const created = sent.find(action => (action as { kind?: string }).kind === CreateNodeOperation.KIND) as CreateNodeOperation;
        expect(viewport).toBeDefined();
        expect(viewport.elementId).toBe('graph');
        const box = { ...created.location!, ...NODE_SIZE };
        const inSight = { x: viewport.newViewport.scroll.x, y: viewport.newViewport.scroll.y,
            width: 960 / viewport.newViewport.zoom, height: 320 / viewport.newViewport.zoom };
        expect(inside(box, inSight)).toBe(true);
        // Near where the person looked: within three rooms of a node, not to the right of the whole drawing.
        expect(Math.hypot(box.x - 80, box.y - 30)).toBeLessThan(3 * (150 + 2 * GAP));
        expect([node(0, 0), node(300, 0)].some(other => overlaps(room(created.location!, NODE_SIZE), other))).toBe(false);
    });
});

describe('the place action', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    function handlerOn(root: unknown) {
        const sent: unknown[] = [];
        const handler = new PlaceDefinitionActionHandler();
        (handler as any).editorContext = { modelRoot: root };
        (handler as any).actionDispatcher = { dispatch: async (action: unknown) => void sent.push(action) };
        const told: string[] = [];
        (handler as any).tell = (text: string) => void told.push(text);
        return { handler, sent, told };
    }

    it('sends the palette\'s create operation, with the catalog\'s mark, at the free place', () => {
        const root = rootOf([{ type: 'node:actor', bounds: node(250, 150) }]);
        const { handler, sent } = handlerOn(root);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        expect(sent).toHaveLength(1);
        const operation = sent[0] as CreateNodeOperation;
        expect(operation.kind).toBe(CreateNodeOperation.KIND);
        expect(operation.elementTypeId).toBe('node:actor');
        expect(operation.args).toEqual({ type: 'Up', [PLACED_FROM_CATALOG_ARG]: true });
        expect(operation.location).toEqual(placeOn(root));
        expect(operation.location).not.toEqual({ x: 0, y: 0 });
    });

    it('gives two presses before the first node is drawn a place each, clear of each other', () => {
        const root = rootOf([{ type: 'node:actor', bounds: node(250, 150) }]);
        const { handler, sent } = handlerOn(root);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Down' }, "'Down'"));
        const [first, second] = (sent as CreateNodeOperation[]).filter(action => action.kind === CreateNodeOperation.KIND).map(action => action.location!);
        expect(first).not.toEqual(second);
        expect(overlaps(room(first, NODE_SIZE), { ...second, ...NODE_SIZE })).toBe(false);
    });

    it('forgets a place given once a model draws a box over it', () => {
        const empty = rootOf([]);
        const { handler, sent } = handlerOn(empty);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        const first = (sent[0] as CreateNodeOperation).location!;
        // The model now draws the node at that place; a press then; then the node is undone: its place is free again.
        (handler as any).editorContext = { modelRoot: rootOf([{ type: 'node:actor', bounds: { ...first, ...NODE_SIZE } }]) };
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Down' }, "'Down'"));
        const second = (sent[1] as CreateNodeOperation).location!;
        expect(second).not.toEqual(first);
        (handler as any).editorContext = { modelRoot: empty };
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        expect((sent[2] as CreateNodeOperation).location).toEqual(first);
    });

    it('forgets a place given after a while, drawn or not', () => {
        vi.useFakeTimers();
        const empty = rootOf([]);
        const { handler, sent } = handlerOn(empty);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        const first = (sent[0] as CreateNodeOperation).location!;
        vi.advanceTimersByTime(PLACE_KEPT_MS - 1);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        expect((sent[1] as CreateNodeOperation).location).not.toEqual(first);
        vi.advanceTimersByTime(PLACE_KEPT_MS + 1);
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        expect((sent[2] as CreateNodeOperation).location).toEqual(first);
    });

    it('sends nothing on a read-only view', () => {
        const { handler, sent, told } = handlerOn(rootOf([], { args: { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true } }));
        handler.handle(PlaceDefinitionAction.create('node:actor', { type: 'Up' }, "'Up'"));
        expect(sent).toEqual([]);
        expect(told).toEqual(["The diagram in front shows a view that takes no new node: 'Up' is not added."]);
    });

    it('takes no other action', () => {
        const { handler, sent } = handlerOn(rootOf([]));
        handler.handle({ kind: PlaceDefinitionAction.KIND, elementTypeId: '', args: {}, label: 'x' });
        handler.handle({ kind: 'other' });
        expect(sent).toEqual([]);
    });
});
