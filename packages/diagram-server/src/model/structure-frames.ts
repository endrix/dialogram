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
 */
import { WorkflowDiagramConstants } from '@dialogram/shared';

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
    ARM_SPACING_PX: 25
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
export function controlFrameGeometry(width: number, portsBottom: number, arms: number): { size: Size; padding: Padding } {
    const pad = StructureFrameRule.PAD_PX;
    const padding: Padding = { top: portsBottom, left: pad, bottom: pad, right: pad };
    const armsHeight = arms === 0 ? 0 : arms * armMinimumHeight() + (arms - 1) * StructureFrameRule.ARM_GAP_PX;
    return {
        size: { width: Math.max(StructureFrameRule.MIN_WIDTH_PX, width), height: portsBottom + armsHeight + pad },
        padding
    };
}

/** An arm's size with nothing in it: as wide as its frame holds. */
export function armMinimum(frameWidth: number): Size {
    return { width: frameWidth - 2 * StructureFrameRule.PAD_PX, height: armMinimumHeight() };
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
