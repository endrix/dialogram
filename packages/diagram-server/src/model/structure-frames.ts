/**
 * The frames an `if` and a loop are drawn as, and the arms inside them.
 *
 * A control node (`kind: 'if'` or `'loop'`) is a frame: its header band (its
 * name, and its condition or what it runs over on a second line), its ports in
 * rows down both sides under the header, and under the ports its arms, one
 * frame for each scope it controls (`then` and `else`, or the loop's body),
 * stacked, each with a header band of its own and the scope's members inside
 * it. Nothing of the frame lies over anything else of it: the arms start
 * under the last row of ports, and an arm's members under its header band.
 *
 * The layout sizes both kinds of frame round what they hold, and never under
 * the minimum each is built with. That minimum is what ELK is told
 * (`elk.nodeSize.minimum`) and the size the frame is drawn at before any
 * layout, so a frame with nothing in it is drawn at the size the layout gave
 * it room for. The padding ELK is told (`elk.padding`) is the same numbers
 * the frame is drawn with, and a saved layout opened again reads both back
 * from the frame (`frameLayoutOf`).
 *
 * A port of the frame's own whose every consumer is inside the frame (a
 * loop's `item` that its body takes) faces inward, as a hierarchical port
 * does: it sits on the frame's left border, under the rows of its inputs,
 * its name outside the border, and its edges leave it to the right, run down
 * a lane between the border and the arms, and go into the arms from their
 * left. The frame keeps that lane (`LANE_PX`) wherever it has such a port.
 */
import { WorkflowDiagramConstants } from '@dialogram/shared';
import type { PyGraphDocument } from './graph-gmodel-source';

/** The argument an inward port carries. */
export const INWARD_PORT_ARG = 'wf:inwardPort';

export const StructureFrameRule = {
    /** A control frame's narrowest, as it has always been drawn. */
    MIN_WIDTH_PX: 260,
    /** Round the arms in a control frame: on the left, the right and under them. */
    PAD_PX: 10,
    /** Between two arms of one frame. */
    ARM_GAP_PX: 10,
    /** An arm's header band: the scope's name. */
    ARM_HEADER_PX: WorkflowDiagramConstants.HEADER_HEIGHT_PX,
    /** Round the members in an arm, under its header band. */
    ARM_PAD_PX: 8,
    /** Between two members of an arm. */
    ARM_SPACING_PX: 25,
    /** The lane on a frame's left, between its border and its arms, that the edges of its inward ports run down. */
    LANE_PX: 30,
    /** Where in the lane the edges of the first inward port run, from the frame's left border; the next ones `LANE_STEP_PX` further in. */
    LANE_FIRST_PX: 16,
    LANE_STEP_PX: 6
} as const;

export interface Padding {
    top: number;
    left: number;
    bottom: number;
    right: number;
}

export interface Size {
    width: number;
    height: number;
}

/** An arm with nothing in it: its header band and its padding under it. */
export function armMinimumHeight(): number {
    return StructureFrameRule.ARM_HEADER_PX + 2 * StructureFrameRule.ARM_PAD_PX;
}

/** The padding of an arm round its members. */
export function armPadding(): Padding {
    const pad = StructureFrameRule.ARM_PAD_PX;
    return { top: StructureFrameRule.ARM_HEADER_PX + pad, left: pad, bottom: pad, right: pad };
}

/**
 * A control frame's padding and its size with its arms empty: `portsBottom`
 * is where its last row of ports ends (its padding under them included), and
 * `width` what its header and its ports' names ask for.
 */
export function controlFrameGeometry(width: number, portsBottom: number, arms: number, lane = false): { size: Size; padding: Padding } {
    const pad = StructureFrameRule.PAD_PX;
    const padding: Padding = { top: portsBottom, left: pad + (lane ? StructureFrameRule.LANE_PX : 0), bottom: pad, right: pad };
    const armsHeight = arms === 0 ? 0 : arms * armMinimumHeight() + (arms - 1) * StructureFrameRule.ARM_GAP_PX;
    return {
        size: { width: Math.max(StructureFrameRule.MIN_WIDTH_PX, width), height: portsBottom + armsHeight + pad },
        padding
    };
}

/** An arm's size with nothing in it: as wide as its frame holds inside `padding`. */
export function armMinimum(frameWidth: number, padding: Padding): Size {
    return { width: frameWidth - padding.left - padding.right, height: armMinimumHeight() };
}

/** Where the edges of a frame's `k`th inward port run down its lane, from its left border. */
export function laneX(k: number): number {
    return StructureFrameRule.LANE_FIRST_PX + Math.min(k, 2) * StructureFrameRule.LANE_STEP_PX;
}

/** ELK's `elk.padding` for `padding`. */
export function elkPadding(padding: Padding): string {
    return `[top=${padding.top},left=${padding.left},bottom=${padding.bottom},right=${padding.right}]`;
}

/** ELK's `elk.nodeSize.minimum` for `size`. */
export function elkMinimum(size: Size): string {
    return `(${size.width},${size.height})`;
}

/** The padding an `elk.padding` value says; nothing when it says none. */
export function paddingOf(value: unknown): Padding | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const read = (name: string): number | undefined => {
        const match = new RegExp(`${name}\\s*=\\s*(-?[0-9.]+)`).exec(value);
        return match ? Number(match[1]) : undefined;
    };
    const top = read('top');
    const left = read('left');
    const bottom = read('bottom');
    const right = read('right');
    if (top === undefined || left === undefined || bottom === undefined || right === undefined) {
        return undefined;
    }
    return { top, left, bottom, right };
}

/** The size an `elk.nodeSize.minimum` value says; nothing when it says none. */
export function minimumOf(value: unknown): Size | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const match = /^\s*\(\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*\)\s*$/.exec(value);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

/** What a frame was built with: its padding and its minimum, as ELK is told them. */
export function frameLayoutOf(frame: { layoutOptions?: Record<string, unknown> }): { padding: Padding; minimum: Size } | undefined {
    const padding = paddingOf(frame.layoutOptions?.['elk.padding']);
    const minimum = minimumOf(frame.layoutOptions?.['elk.nodeSize.minimum']);
    return padding && minimum ? { padding, minimum } : undefined;
}

/**
 * The output ports of the `if` and loop nodes of `doc` that face inward: each
 * taken by at least one edge, and every edge from it going to a node inside
 * that node's frame, at any depth (the node's scope, or a scope under it, is
 * one the `if` or loop controls). A port also taken outside stays on the
 * right.
 */
export function inwardFramePorts(doc: PyGraphDocument): Set<string> {
    const scopes = new Map((doc.graph.subgraphs ?? []).map(scope => [scope.id, scope]));
    const nodeOfPort = new Map<string, { id: string; kind: string; scope: string }>();
    for (const node of doc.graph.nodes) {
        for (const port of node.ports ?? []) {
            nodeOfPort.set(port.id, node);
        }
    }
    /** Whether `scopeId`, or a scope it is in, is one `controlId` controls. */
    const inside = (scopeId: string | undefined, controlId: string): boolean => {
        const seen = new Set<string>();
        for (let id = scopeId; id && !seen.has(id); id = scopes.get(id)?.parent ?? undefined) {
            seen.add(id);
            if (scopes.get(id)?.controlNodeId === controlId) {
                return true;
            }
        }
        return false;
    };
    const verdict = new Map<string, boolean>();
    for (const edge of doc.graph.edges ?? []) {
        const source = nodeOfPort.get(edge.from);
        if (!source || (source.kind !== 'if' && source.kind !== 'loop')) {
            continue;
        }
        const port = (doc.graph.nodes.find(node => node.id === source.id)?.ports ?? []).find(p => p.id === edge.from);
        if (!port || port.direction !== 'out') {
            continue;
        }
        const target = nodeOfPort.get(edge.to);
        const within = !!target && target.id !== source.id && inside(target.scope, source.id);
        verdict.set(edge.from, (verdict.get(edge.from) ?? true) && within);
    }
    return new Set([...verdict].filter(([, within]) => within).map(([id]) => id));
}
