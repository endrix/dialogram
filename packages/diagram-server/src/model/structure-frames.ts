/**
 * The frames an `if` and a loop are drawn as, and the arms inside them.
 *
 * They are drawn as a container is (a group, an open node): a tinted body,
 * a band at the top with the title, a border over both. The title is the
 * node's name and what it tests or runs over, on one line, as written
 * (`check: x > 0`, `loop: items`). Its ports are pins of the frame: a dot on
 * the border, inputs on the left and outputs on the right, each name inside
 * the frame over its wire. Under the band and the ports' rows are its arms:
 * an `if`'s `then` and `else`, each a titled frame inside it, one under the
 * other, as the parts of a container are; a loop's body is the loop's frame's
 * own inside, with no frame or title of its own. Nothing of the frame lies
 * over anything else of it: the arms start under the last row of ports, and
 * an arm's members under its band.
 *
 * A container with nothing in it does not open: an `if` or a loop that holds
 * no node (its body made before it, or not yet written) is drawn closed, as
 * a node is, its condition on a second line of its header
 * (`controlsHolding`).
 *
 * The layout sizes both kinds of frame round what they hold, and never under
 * the minimum each is built with. That minimum is what ELK is told
 * (`elk.nodeSize.minimum`) and the size the frame is drawn at before any
 * layout. The padding ELK is told (`elk.padding`) is the same numbers the
 * frame is drawn with, and a saved layout opened again reads both back from
 * the frame (`frameLayoutOf`).
 *
 * A port of the frame's own whose every consumer is inside the frame (a
 * loop's `item` that its body takes) faces inward, as a container's input
 * pin does: it sits on the frame's left border, under the rows of its
 * inputs, its name inside the frame over its wire, and its edges leave it to
 * the right, run down a lane between its name and the arms, and go into the
 * arms from their left. The frame keeps room for those names and that lane
 * (`pinNameRoom`, `LANE_PX`) wherever it has such a port.
 */
import { WorkflowDiagramConstants } from '@dialogram/shared';
import type { PyGraphDocument } from './graph-gmodel-source';

/** The argument an inward port carries. */
export const INWARD_PORT_ARG = 'wf:inwardPort';

/**
 * A frame's geometry. A saved layout is read as one for frames drawn
 * otherwise when an open frame's first arm is not at the frame's top padding
 * (`savedForOtherFrames`): a change of a frame's top padding (`HEADER_PX`,
 * `PIN_NAME_PX`, the port rows under them, `controlFrameGeometry`) makes
 * every saved layout of a diagram with an `if` or a loop be laid out again
 * at its next opening.
 */
export const StructureFrameRule = {
    /** A control frame's narrowest, as it has always been drawn. */
    MIN_WIDTH_PX: 260,
    /** A control frame's band: its title, as a container's. */
    HEADER_PX: WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX,
    /** Over a frame's first row of ports, the room its pin's name takes over the wire. */
    PIN_NAME_PX: 14,
    /** Between a pin's dot and its name, and between its name and its wire. */
    PIN_NAME_GAP_PX: 3,
    /** Round the arms in a control frame: on the left, the right and under them. */
    PAD_PX: 10,
    /** Between two arms of one frame. */
    ARM_GAP_PX: 10,
    /** An arm's band: the scope's name, as a container's title. */
    ARM_HEADER_PX: WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX,
    /** Round the members in an arm, under its header band. */
    ARM_PAD_PX: 8,
    /** Between two members of an arm. */
    ARM_SPACING_PX: 25,
    /** The lane on a frame's left, between its inward ports' names and its arms, that the edges of its inward ports run down. */
    LANE_PX: 30,
    /** Where in the lane the edges of the first inward port run, from the lane's left; the next ones `LANE_STEP_PX` further in. */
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

/** An arm with nothing in it: its band (a titled arm) and its padding. */
export function armMinimumHeight(titled = true): number {
    return (titled ? StructureFrameRule.ARM_HEADER_PX : 0) + 2 * StructureFrameRule.ARM_PAD_PX;
}

/** The padding of an arm round its members: under its band, for a titled arm. */
export function armPadding(titled = true): Padding {
    const pad = StructureFrameRule.ARM_PAD_PX;
    return { top: (titled ? StructureFrameRule.ARM_HEADER_PX : 0) + pad, left: pad, bottom: pad, right: pad };
}

/**
 * A control frame's padding and its size with its arms empty: `portsBottom`
 * is where its last row of ports ends (its padding under them included),
 * `width` what its title and its ports' names ask for, `arms` whether each
 * arm is titled, and `names` the room its inward ports' names take on its
 * left (`pinNameRoom`), before their lane, where it has any.
 */
export function controlFrameGeometry(width: number, portsBottom: number, arms: readonly boolean[], names?: number): { size: Size; padding: Padding } {
    const pad = StructureFrameRule.PAD_PX;
    const lane = names === undefined ? 0 : names + StructureFrameRule.LANE_PX;
    const padding: Padding = { top: portsBottom, left: pad + lane, bottom: pad, right: pad };
    const armsHeight = arms.length === 0 ? 0
        : arms.reduce((sum, titled) => sum + armMinimumHeight(titled), 0) + (arms.length - 1) * StructureFrameRule.ARM_GAP_PX;
    return {
        size: { width: Math.max(StructureFrameRule.MIN_WIDTH_PX, width), height: portsBottom + armsHeight + pad },
        padding
    };
}

/** An arm's size with nothing in it: as wide as its frame holds inside `padding`. */
export function armMinimum(frameWidth: number, padding: Padding, titled = true): Size {
    return { width: frameWidth - padding.left - padding.right, height: armMinimumHeight(titled) };
}

/**
 * Where the edges of a frame's `k`th inward port run down its lane, from its
 * left border: the lane is the last `LANE_PX` of its padding before the
 * arms, right of its inward ports' names, so that no edge running down it
 * crosses a name.
 */
export function laneX(k: number, padding: Padding): number {
    return padding.left - StructureFrameRule.PAD_PX - StructureFrameRule.LANE_PX
        + StructureFrameRule.LANE_FIRST_PX + Math.min(k, 2) * StructureFrameRule.LANE_STEP_PX;
}

/** The room on a frame's left its inward ports' names take, the widest `widest` wide, on ports `portWidth` wide. */
export function pinNameRoom(widest: number, portWidth: number): number {
    return portWidth / 2 + StructureFrameRule.PIN_NAME_GAP_PX + widest;
}

/** The class a frame's pin's name carries: a container's pin's. */
export const FRAME_PIN_LABEL_CLASS = 'frame-pin-label';

/**
 * Where a frame's pin's name is, from the port's corner: inside the frame,
 * past the dot (right of a pin on the left, left of one on the right), and
 * over the wire, as a container's pin's name is.
 */
export function framePinLabelBox(east: boolean, portWidth: number, portHeight: number, width: number, height: number): { x: number; y: number } {
    const gap = StructureFrameRule.PIN_NAME_GAP_PX;
    return {
        x: east ? -gap - width : portWidth + gap,
        y: portHeight / 2 - gap - height
    };
}

/** A frame's title: the node's name, and what it tests or runs over. */
export function controlFrameTitle(name: string, subtitle: string | undefined): string {
    return subtitle && subtitle.trim() ? `${name}: ${subtitle.trim()}` : name;
}

/**
 * The `if` and loop nodes of `doc` with a node inside: one a scope they
 * control lists, or a scope under one (the scope's `nodes`, which its arms
 * are built from). The others are drawn closed.
 */
export function controlsHolding(doc: PyGraphDocument): Set<string> {
    const scopes = new Map((doc.graph.subgraphs ?? []).map(scope => [scope.id, scope]));
    const nodes = new Set(doc.graph.nodes.map(node => node.id));
    const out = new Set<string>();
    for (const scope of doc.graph.subgraphs ?? []) {
        const members = (scope.nodes ?? []).filter(id => nodes.has(id));
        const seen = new Set<string>();
        for (let id: string | null | undefined = scope.id; id && !seen.has(id); id = scopes.get(id)?.parent) {
            seen.add(id);
            const control = scopes.get(id)?.controlNodeId;
            if (control && members.some(member => member !== control)) {
                out.add(control);
            }
        }
    }
    return out;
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
 * right, and so does every port of an `if` or a loop that holds no node
 * (`controlsHolding`): it is drawn closed, as a node, with no inside to face.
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
    const holding = controlsHolding(doc);
    const verdict = new Map<string, boolean>();
    for (const edge of doc.graph.edges ?? []) {
        const source = nodeOfPort.get(edge.from);
        if (!source || (source.kind !== 'if' && source.kind !== 'loop') || !holding.has(source.id)) {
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
