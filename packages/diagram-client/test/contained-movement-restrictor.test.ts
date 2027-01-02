/**
 * A dragged member of a group stays inside its group, and a member of an
 * arm of an `if` or of a loop's body inside its arm's padding, where the
 * server would put it back; members of other containers move freely.
 *
 * The rule is a function of the parent's type and size, the child's size and
 * the position asked for, relative to the parent; the restrictor applies it to
 * every position a drag passes through and GLSP refuses the ones it rejects.
 */
import { describe, expect, it } from 'vitest';
import { GChildElement, GNode, moveFeature } from '@eclipse-glsp/client';
import { WorkflowDiagramConstants, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import {
    ContainedGridSnapper,
    ContainedMovementRestrictor,
    GROUP_MEMBER_MARGIN_PX,
    allowedArea,
    isInsideParent
} from '../src/contained-movement-restrictor';

const HEADER = WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX;
const GROUP = WorkflowDiagramTypes.NODE_GROUP;

describe('inside the parent', () => {
    const parent = { width: 300, height: 200 };
    const child = { width: 100, height: 60 };

    it('keeps a group member below the header band and off the left frame line, and lets it go right and down', () => {
        const area = allowedArea(GROUP, parent, child);
        expect(area.minX).toBe(GROUP_MEMBER_MARGIN_PX);
        expect(area.minY).toBe(HEADER + GROUP_MEMBER_MARGIN_PX);
        // The frame grows to fit a member dragged right or down.
        expect(area.maxX).toBe(Number.POSITIVE_INFINITY);
        expect(area.maxY).toBe(Number.POSITIVE_INFINITY);
        expect(isInsideParent(GROUP, parent, child, { x: 20, y: 40 })).toBe(true);
        expect(isInsideParent(GROUP, parent, child, { x: 250, y: 180 })).toBe(true);
        expect(isInsideParent(GROUP, parent, child, { x: 20, y: HEADER - 1 })).toBe(false);
        expect(isInsideParent(GROUP, parent, child, { x: -10, y: 40 })).toBe(false);
    });

    it('keeps a member of an arm off its padding, the limit the server clamps to, and lets it go right and down', () => {
        const padding = { top: 32, left: 8 };
        const area = allowedArea('node:structure:then', parent, child, padding);
        expect(area).toEqual({ minX: 8, minY: 32, maxX: Number.POSITIVE_INFINITY, maxY: Number.POSITIVE_INFINITY });
        expect(isInsideParent('node:structure:then', parent, child, { x: 8, y: 32 }, padding)).toBe(true);
        expect(isInsideParent('node:structure:then', parent, child, { x: 900, y: 900 }, padding)).toBe(true);
        expect(isInsideParent('node:structure:then', parent, child, { x: 7, y: 32 }, padding)).toBe(false);
        expect(isInsideParent('node:structure:then', parent, child, { x: 8, y: 31 }, padding)).toBe(false);
    });

    it('leaves a node in another container free, and an arm whose padding is not given', () => {
        expect(isInsideParent('node:structure:then', parent, child, { x: 0, y: 0 })).toBe(true);
        expect(isInsideParent('node:structure:then', parent, child, { x: 201, y: 0 })).toBe(true);
        expect(isInsideParent('node:structure:then', parent, child, { x: -500, y: 900 })).toBe(true);
    });

    it('allows the move when the parent has no size to judge by', () => {
        expect(isInsideParent(GROUP, undefined, child, { x: 9999, y: 9999 })).toBe(true);
        expect(isInsideParent(GROUP, { width: 0, height: 0 }, child, { x: 9999, y: 9999 })).toBe(true);
    });
});

describe('the restrictor', () => {
    const restrictor = new ContainedMovementRestrictor();
    const member = (parentType: string, extra: Record<string, unknown> = {}): GNode => {
        const parent = new GNode();
        Object.assign(parent, extra);
        parent.type = parentType;
        parent.size = { width: 300, height: 200 };
        const node = new GNode();
        node.size = { width: 100, height: 60 };
        node.features.add(moveFeature);
        node.parent = parent;
        return node;
    };

    it('refuses a member dragged past its group’s left edge or under its header, and allows it right and down', () => {
        const node = member(GROUP);
        expect(restrictor.validate(node as any, { x: 20, y: 40 })).toBe(true);
        expect(restrictor.validate(node as any, { x: 400, y: 300 })).toBe(true);
        expect(restrictor.validate(node as any, { x: -40, y: 40 })).toBe(false);
        expect(restrictor.validate(node as any, { x: 20, y: 0 })).toBe(false);
        expect(restrictor.cssClasses).toEqual(['movement-not-allowed']);
    });

    it('keeps a part of a column of blocks under the one before it and above the next; in any other group it may lie over them', () => {
        const group = (column: boolean, block = true): GNode[] => {
            const parent = new GNode();
            Object.assign(parent, {
                type: GROUP, size: { width: 300, height: 400 }, cssClasses: block ? [WorkflowDiagramCss.GROUP_BLOCK] : [],
                args: column ? { [WorkflowDiagramMetadata.GROUP_COLUMN]: true } : {}
            });
            const parts = [40, 140, 240].map(y => {
                const part = new GNode();
                Object.assign(part, { type: GROUP, position: { x: 14, y }, size: { width: 200, height: 80 }, parent });
                part.features.add(moveFeature);
                return part;
            });
            Object.assign(parent, { children: parts });
            return parts;
        };
        const allowed = (column: boolean, block?: boolean): boolean[] =>
            [120, 160, 119, 161, 330].map(y => restrictor.validate(group(column, block)[1] as any, { x: 14, y }));
        expect(allowed(true)).toEqual([true, true, false, false, false]);
        expect(allowed(false)).toEqual([true, true, true, true, true]);
        // A column that is no block of a source: its members go where a person puts them.
        expect(allowed(true, false)).toEqual([true, true, true, true, true]);
        // Those moved together keep their places among themselves.
        const [, second, third] = group(true);
        [second, third].forEach(part => Object.assign(part, { selected: true }));
        expect(restrictor.validate(second as any, { x: 14, y: 170 })).toBe(true);
        expect(restrictor.validate(second as any, { x: 14, y: 110 })).toBe(false);
    });

    it('stops a member of an arm, or of a loop\'s body, where the server would put it back: at the padding the server gives', () => {
        for (const [type, args] of [['node:structure:then', {}], ['node:structure:else', {}], ['node:structure:foreach', { 'wf:scopeId': 'scope:2' }]] as const) {
            // The top and the left read each from its own field.
            const node = member(type, { args, layoutOptions: { 'elk.padding': '[top=32,left=8,bottom=6,right=4]' } });
            expect(restrictor.validate(node as any, { x: 8, y: 32 }), type).toBe(true);
            expect(restrictor.validate(node as any, { x: 400, y: 300 }), type).toBe(true);
            expect(restrictor.validate(node as any, { x: 7, y: 32 }), type).toBe(false);
            expect(restrictor.validate(node as any, { x: 8, y: 31 }), type).toBe(false);
            expect(restrictor.validate(node as any, { x: 31, y: 9 }), type).toBe(false);
        }
        // A loop's own frame is not an arm: what sits in it directly is free.
        const inLoop = member('node:structure:foreach', { args: {}, layoutOptions: { 'elk.padding': '[top=62,left=8,bottom=8,right=8]' } });
        expect(restrictor.validate(inLoop as any, { x: -40, y: -40 })).toBe(true);
    });

    it('never restricts a member of an arm whose padding the server does not give', () => {
        const node = member('node:structure:then');
        expect(restrictor.validate(node as any, { x: 200, y: 140 })).toBe(true);
        expect(restrictor.validate(node as any, { x: 400, y: 40 })).toBe(true);
        expect(restrictor.validate(node as any, { x: -40, y: -40 })).toBe(true);
    });

    it('keeps a node at the root inside nothing: the canvas has no edge', () => {
        const node = new GNode();
        node.size = { width: 100, height: 60 };
        node.features.add(moveFeature);
        node.parent = { type: 'graph' };
        expect(restrictor.validate(node as any, { x: -5000, y: 9000 })).toBe(true);
    });

    it('refuses what cannot move at all, and a move with nowhere to go', () => {
        const fixed = member(GROUP);
        fixed.features.clear();
        expect(restrictor.validate(fixed as any, { x: 20, y: 40 })).toBe(false);
        expect(restrictor.validate(member(GROUP) as any, undefined)).toBe(false);
        expect(restrictor.validate(new GChildElement() as any, { x: 0, y: 0 })).toBe(false);
    });
});

describe('a drop onto the frame of an if or a loop', () => {
    const restrictor = new ContainedMovementRestrictor();
    type Box = { x: number; y: number; width: number; height: number };
    const nodeAt = (type: string, box: Box, extra: Record<string, unknown> = {}): GNode => {
        const node = new GNode();
        Object.assign(node, { position: { x: box.x, y: box.y }, children: [] }, extra);
        node.type = type;
        node.size = { width: box.width, height: box.height };
        node.features.add(moveFeature);
        return node;
    };
    const arm = (type: string, scopeId: string): GNode => nodeAt(type, { x: 10, y: 106, width: 240, height: 110 }, { args: { 'wf:scopeId': scopeId } });
    /** Nodes side by side in one parent: the root, or an arm. */
    const among = (parent: Record<string, unknown>, ...children: GNode[]): void => {
        Object.assign(parent, { children });
        for (const child of children) {
            child.parent = parent;
        }
    };
    const IF = WorkflowDiagramTypes.NODE_STRUCTURE_IF;
    const FOREACH = WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH;
    const FRAME: Box = { x: 400, y: 100, width: 260, height: 340 };
    const ifFrame = (): GNode => nodeAt(IF, FRAME, { children: [arm(WorkflowDiagramTypes.NODE_STRUCTURE_THEN, 'scope:1'), arm(WorkflowDiagramTypes.NODE_STRUCTURE_ELSE, 'scope:2')] });
    const loopFrame = (): GNode => nodeAt(FOREACH, FRAME, { children: [arm(FOREACH, 'scope:1')] });

    it('refuses a node at the root dropped onto an if\'s or a loop\'s frame, as a member dropped outside its group: it goes back', () => {
        for (const frame of [ifFrame(), loopFrame()]) {
            const node = nodeAt('node:actor', { x: 100, y: 400, width: 140, height: 60 });
            among({ type: 'graph' }, frame, node);
            // Onto the arms, onto the pins' band, half over its left edge.
            expect(restrictor.validate(node as any, { x: 450, y: 150 }), frame.type).toBe(false);
            expect(restrictor.validate(node as any, { x: 420, y: 110 }), frame.type).toBe(false);
            expect(restrictor.validate(node as any, { x: 300, y: 300 }), frame.type).toBe(false);
            // Beside it, above it, under it, and where it was: free, as any node at the root.
            expect(restrictor.validate(node as any, { x: 100, y: 400 }), frame.type).toBe(true);
            expect(restrictor.validate(node as any, { x: 660, y: 150 }), frame.type).toBe(true);
            expect(restrictor.validate(node as any, { x: 450, y: 40 }), frame.type).toBe(true);
            expect(restrictor.validate(node as any, { x: 450, y: 440 }), frame.type).toBe(true);
            expect(restrictor.validate(node as any, { x: 259, y: 300 }), frame.type).toBe(true);
        }
    });

    it('refuses a frame dropped onto a node at the root, and lets it go anywhere clear of the others', () => {
        const frame = ifFrame();
        const node = nodeAt('node:actor', { x: 100, y: 400, width: 140, height: 60 });
        among({ type: 'graph' }, frame, node);
        expect(restrictor.validate(frame as any, { x: 50, y: 300 })).toBe(false);
        expect(restrictor.validate(frame as any, { x: 300, y: 0 })).toBe(true);
    });

    it('moves a node and a frame selected together as one: judged against what stays, refused whole', () => {
        // The node 10 to the right of the frame; both selected, moved 20 to the left by the arrow keys.
        const frame = ifFrame();
        const node = nodeAt('node:actor', { x: FRAME.x + FRAME.width + 10, y: 150, width: 140, height: 60 });
        const other = loopFrame();
        other.position = { x: 0, y: 100 };
        among({ type: 'graph' }, frame, node, other);
        for (const each of [frame, node]) {
            Object.assign(each, { selected: true });
        }
        expect(restrictor.validate(node as any, { x: node.position.x - 20, y: 150 })).toBe(true);
        expect(restrictor.validate(frame as any, { x: FRAME.x - 20, y: FRAME.y })).toBe(true);
        // A step that takes the frame onto the loop that stays: neither moves.
        expect(restrictor.validate(node as any, { x: node.position.x - 150, y: 150 })).toBe(false);
        expect(restrictor.validate(frame as any, { x: FRAME.x - 150, y: FRAME.y })).toBe(false);
        // Not selected, the node is judged against the frame where it stands.
        Object.assign(frame, { selected: false });
        expect(restrictor.validate(node as any, { x: node.position.x - 20, y: 150 })).toBe(false);
    });

    it('leaves a member where it is in its frame when both are selected: it moves with the frame, refused or not', () => {
        const frame = ifFrame();
        const then = (frame.children as GNode[])[0];
        Object.assign(then, { layoutOptions: { 'elk.padding': '[top=32,left=8,bottom=6,right=4]' } });
        const member = nodeAt('node:actor', { x: 60, y: 40, width: 100, height: 50 });
        among(then as never, member);
        then.parent = frame as never;
        const node = nodeAt('node:actor', { x: 100, y: 100, width: 140, height: 60 });
        among({ type: 'graph' }, frame, node);
        for (const each of [frame, member]) {
            Object.assign(each, { selected: true });
        }
        // The arrow keys move both by 10: the frame goes, the member keeps its place inside it.
        expect(restrictor.validate(frame as any, { x: FRAME.x + 10, y: FRAME.y })).toBe(true);
        expect(restrictor.validate(member as any, { x: 70, y: 40 })).toBe(false);
        // The frame refused (onto the node): the member does not go alone.
        expect(restrictor.validate(frame as any, { x: 200, y: FRAME.y })).toBe(false);
        expect(restrictor.validate(member as any, { x: 60 - 200, y: 40 })).toBe(false);
    });

    it('refuses a selection across two arms whole, when one of its nodes would leave its arm', () => {
        const frame = ifFrame();
        const [then, otherwise] = frame.children as GNode[];
        for (const arm of [then, otherwise]) {
            Object.assign(arm, { layoutOptions: { 'elk.padding': '[top=32,left=8,bottom=6,right=4]' } });
            arm.parent = frame as never;
        }
        const atTheEdge = nodeAt('node:actor', { x: 8, y: 40, width: 100, height: 50 });
        const clear = nodeAt('node:actor', { x: 60, y: 40, width: 100, height: 50 });
        among(then as never, atTheEdge);
        among(otherwise as never, clear);
        among({ type: 'graph' }, frame);
        for (const each of [atTheEdge, clear]) {
            Object.assign(each, { selected: true });
        }
        // 10 to the left: the first would cross its arm's padding, so neither moves.
        expect(restrictor.validate(clear as any, { x: 50, y: 40 })).toBe(false);
        expect(restrictor.validate(atTheEdge as any, { x: -2, y: 40 })).toBe(false);
        // 10 to the right: both go.
        expect(restrictor.validate(clear as any, { x: 70, y: 40 })).toBe(true);
        expect(restrictor.validate(atTheEdge as any, { x: 18, y: 40 })).toBe(true);
    });

    it('refuses a member of an arm dropped onto a frame in the same arm, and keeps the arm\'s own limit', () => {
        const inner = loopFrame();
        const member = nodeAt('node:actor', { x: 10, y: 400, width: 140, height: 60 });
        const outer = nodeAt(WorkflowDiagramTypes.NODE_STRUCTURE_THEN, { x: 10, y: 106, width: 800, height: 600 }, {
            args: { 'wf:scopeId': 'scope:9' }, layoutOptions: { 'elk.padding': '[top=32,left=8,bottom=6,right=4]' }
        });
        among(outer as any, inner, member);
        expect(restrictor.validate(member as any, { x: 450, y: 150 })).toBe(false);
        expect(restrictor.validate(member as any, { x: 700, y: 150 })).toBe(true);
        expect(restrictor.validate(member as any, { x: 7, y: 450 })).toBe(false);
    });

    it('leaves an if or a loop drawn closed, a group, and two plain nodes as they were: they may lie over each other', () => {
        for (const other of [nodeAt(IF, FRAME), nodeAt(FOREACH, FRAME), nodeAt(GROUP, FRAME), nodeAt('node:actor', FRAME)]) {
            const node = nodeAt('node:actor', { x: 100, y: 400, width: 140, height: 60 });
            among({ type: 'graph' }, other, node);
            expect(restrictor.validate(node as any, { x: 450, y: 150 }), other.type).toBe(true);
        }
    });
});

describe('a drag snapped to the grid', () => {
    const restrictor = new ContainedMovementRestrictor();
    const snapper = new ContainedGridSnapper({ x: 10, y: 10 });
    /** A member at the top-left of its arm, as a layout puts it: the arm's padding, off the grid's lines. */
    const atTheTop = (): GNode => {
        const arm = new GNode();
        Object.assign(arm, { args: {}, layoutOptions: { 'elk.padding': '[top=32,left=8,bottom=6,right=4]' } });
        arm.type = 'node:structure:then';
        arm.size = { width: 300, height: 200 };
        const node = new GNode();
        Object.assign(node, { position: { x: 8, y: 32 } });
        node.size = { width: 100, height: 60 };
        node.features.add(moveFeature);
        node.parent = arm;
        return node;
    };

    it('moves a member at the top of its arm sideways: the grid does not round it up into the band', () => {
        const node = atTheTop();
        // What GLSP's grid alone makes of a drag of 40 to the right: a place in the band, refused.
        expect(restrictor.validate(node as any, { x: 50, y: 30 })).toBe(false);
        // The grid the diagram binds keeps it at the padding.
        for (const dx of [10, 20, 40, 120]) {
            const to = snapper.snap({ x: 8 + dx, y: 32 }, node as any);
            expect(to.y, String(dx)).toBe(32);
            expect(to.x % 10, String(dx)).toBe(0);
            expect(restrictor.validate(node as any, to), String(dx)).toBe(true);
        }
        // Up as far as the padding, not into it; further down, on the grid.
        expect(snapper.snap({ x: 40, y: 34 }, node as any)).toEqual({ x: 40, y: 32 });
        expect(snapper.snap({ x: 40, y: 36 }, node as any)).toEqual({ x: 40, y: 40 });
    });

    it('leaves a drag out of the arm to the restrictor, and a node at the root on the grid', () => {
        const node = atTheTop();
        const out = snapper.snap({ x: -40, y: 10 }, node as any);
        expect(out).toEqual({ x: -40, y: 10 });
        expect(restrictor.validate(node as any, out)).toBe(false);
        const free = new GNode();
        free.size = { width: 100, height: 60 };
        free.parent = { type: 'graph' };
        expect(snapper.snap({ x: 8, y: 32 }, free as any)).toEqual({ x: 10, y: 30 });
    });
});
