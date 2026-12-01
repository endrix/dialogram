/**
 * A flow symbol's outline (flow-symbols.ts) as svg: a product view draws it
 * in the node's own coordinates, inside the node's group, with the ports the
 * server placed at the spec's pins.
 *
 * The colours are the stylesheet's (`flow-symbols.css`): a tint of the
 * theme's chart colours by family, the editor's foreground for the lines.
 * The sign and the values are tagged with the zoom they are drawn from
 * (zoom-detail.ts), so a far view draws the shapes alone.
 */
import { svg } from '@eclipse-glsp/client';
import type { FlowShape, FlowSymbolSpec } from '@dialogram/shared';
import type { VNode } from 'snabbdom';
import { ZOOM_TEXT_CLASSES } from './zoom-detail';

const classes = (names: readonly string[]): Record<string, boolean> => Object.fromEntries(names.map(n => [n, true]));

function shapeNode(s: FlowShape): VNode {
    switch (s.shape) {
        case 'line':
            return svg('line', { class: classes(s.classes), attrs: { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 } });
        case 'polyline':
        case 'polygon':
            return svg(s.shape, { class: classes(s.classes), attrs: { points: s.points } });
        case 'rect':
            return svg('rect', { class: classes(s.classes), attrs: { x: s.x, y: s.y, width: s.width, height: s.height, rx: s.rx } });
        case 'circle':
            return svg('circle', { class: classes(s.classes), attrs: { cx: s.cx, cy: s.cy, r: s.r } });
        case 'text':
            // The size and the anchor are the spec's, measured to fit the
            // body: an inline style, so a product's own rule for its text (a
            // label size, say) cannot change them, as it would an attribute.
            return svg('text', {
                class: classes([...s.classes, ZOOM_TEXT_CLASSES[s.level]]),
                attrs: { x: s.x, y: s.y, 'font-size': s.size, 'text-anchor': s.anchor, 'dominant-baseline': 'central' },
                style: { fontSize: `${s.size}px`, textAnchor: s.anchor, dominantBaseline: 'central' }
            }, s.text);
    }
}

/**
 * The symbol's group: a box that takes the pointer (a click between a fork's
 * branches selects the node), then the outline.
 */
export function renderFlowSymbol(spec: FlowSymbolSpec): VNode {
    return svg('g', {
        class: { 'flow-symbol': true, [`flow-${spec.family}`]: true, [`flow-kind-${spec.kind}`]: true }
    },
    svg('rect', { class: { 'flow-hit': true }, attrs: { x: 0, y: 0, width: spec.width, height: spec.height } }),
    ...spec.shapes.map(shapeNode));
}
