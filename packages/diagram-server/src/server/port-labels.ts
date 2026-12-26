/**
 * Where each port's label goes: inside the node, beside its port, a fixed gap
 * from the port's dot (`PORT_LABEL_GAP_PX`, or the root's `cal:portLabelGapPx`),
 * centred on the port's row.
 *
 * Every submit applies it, and the bounds pass re-anchors measured labels with
 * it, so a label is placed the same way whether the layout ran (ELK places
 * labels too) or a saved layout was reopened (ELK did not run). The headless
 * renderer applies it as well, so a render shows the labels where the editor
 * does.
 */
import { GLabel, GModelRoot, GPort } from '@eclipse-glsp/server';
import { framePinLabelBox, INWARD_PORT_ARG } from '../model/structure-frames';
import {
    SymbolGeometry,
    WorkflowDiagramConstants,
    WorkflowDiagramCss,
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes,
    estimatePinLabelBox,
    estimatePortLabelSize,
    portLabelX,
    portLabelY,
    portSide,
    verticalPortSide
} from '@dialogram/shared';

/** The gap between a port's dot and its name, in this diagram. */
export function portLabelGapOf(root: GModelRoot | undefined): number {
    const raw = (root as any)?.args?.['cal:portLabelGapPx'];
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : WorkflowDiagramConstants.PORT_LABEL_GAP_PX;
}

/** Place one port label against its port. */
export function placePortLabel(label: any, port: any, gap: number): void {
    const portW = port?.size?.width ?? WorkflowDiagramConstants.PORT_WIDTH_PX;
    const portH = port?.size?.height ?? WorkflowDiagramConstants.PORT_HEIGHT_PX;
    const vertical = verticalPortSide(port?.args?.[WorkflowDiagramMetadata.PORT_SIDE]);
    if (vertical) {
        // On the top or the bottom edge (`stockNode` with `direction: 'DOWN'`):
        // centred in its column, an input's name where the server put it, under
        // the header, an output's over the bottom edge, its port centred on it.
        const measured = estimatePortLabelSize(label.text ?? '');
        const labelW = label.size?.width ?? measured.width;
        const labelH = label.size?.height ?? measured.height;
        const pad = WorkflowDiagramConstants.PORT_AREA_PADDING_PX;
        label.position = {
            x: (portW - labelW) / 2,
            y: vertical === 'SOUTH' ? portH / 2 - pad - labelH : (label.position?.y ?? portH / 2 + pad)
        };
        label.alignment = undefined;
        return;
    }
    // The label sits inside the node, on the port's SIDE, which is the
    // direction unless the producer placed the port with its bundle.
    const east = portSide({
        absolute: { x: 0, y: 0 },
        direction: port?.args?.[WorkflowDiagramMetadata.PORT_DIRECTION] as string | undefined,
        side: port?.args?.[WorkflowDiagramMetadata.PORT_SIDE] as string | undefined,
        type: port?.type
    }) === 'EAST';
    // A pin of an `if`'s or a loop's frame: its name inside the frame, over
    // its wire (structure-frames.ts), an inward port's on the left.
    if (Array.isArray(port?.cssClasses) && port.cssClasses.includes(WorkflowDiagramCss.GROUP_FRAME_PIN)) {
        const measured = estimatePortLabelSize(label.text ?? '');
        label.position = framePinLabelBox(east && port?.args?.[INWARD_PORT_ARG] !== true, portW, portH,
            label.size?.width ?? measured.width, label.size?.height ?? measured.height);
        label.alignment = undefined;
        return;
    }
    // A symbol's pin names sit inside its body, past the pin's stub.
    const symbolPin = Array.isArray(port?.cssClasses) && port.cssClasses.includes(WorkflowDiagramCss.SYMBOL_PIN);
    // Until it is measured: a symbol's pin name as the client draws it, the
    // pin said before it and the slot in front; any other port's name as it
    // always was.
    const fallback = symbolPin ? estimatePinLabelBox(port, label) : estimatePortLabelSize(label.text ?? '');
    const labelW = label.size?.width ?? fallback.width;
    const labelH = label.size?.height ?? fallback.height;
    // Positioned by its top-left: client-side alignment for port labels is
    // switched off (see the ComputedBounds handling), and any alignment left
    // from an earlier bounds pass would add a translate of its own.
    label.position = {
        x: portLabelX(east, portW, labelW, symbolPin ? SymbolGeometry.pinNameGap(portW) : gap),
        y: portLabelY(portH, labelH)
    };
    label.alignment = undefined;
}

/** Place every port label of `root`. */
export function placePortLabels(root: GModelRoot): void {
    const gap = portLabelGapOf(root);
    const visit = (element: any): void => {
        if (element instanceof GPort) {
            for (const child of (element.children as any[] | undefined) ?? []) {
                if (child instanceof GLabel && child.type === WorkflowDiagramTypes.LABEL_PORT) {
                    placePortLabel(child, element, gap);
                }
            }
        }
        for (const child of (element?.children as any[] | undefined) ?? []) {
            visit(child);
        }
    };
    visit(root);
}
