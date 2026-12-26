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
import { WorkflowDiagramConstants, WorkflowDiagramTypes } from '@dialogram/shared';
import {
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

    it('never restricts a node at the root', () => {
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
