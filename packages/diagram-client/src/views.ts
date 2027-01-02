/**
 * Workflow Diagram Client Views
 * 
 * Sprotty view implementations for rendering Workflow diagram elements.
 * Uses snabbdom VNode for virtual DOM rendering.
 * 
 * Note: GLSP 2.5.x uses G-prefixed aliases (GShapeElement, GLabel, etc.)
 */

/** @jsx svg */
import { resolveNodeFamily, type NodeFamilySpec } from '@dialogram/shared';
import { nodeRunState } from './execution-states';
import { injectable } from 'inversify';
import { VNode } from 'snabbdom';
import { html } from 'sprotty/lib/lib/jsx';
import {
    svg,
    IView,
    IViewArgs,
    RenderingContext,
    ShapeView,
    PolylineEdgeView,
    GShapeElement,
    SEdgeImpl,
    GLabel,
    setAttr,
    GCompartment
} from '@eclipse-glsp/client';
import {
    ActorNode,
    ExternalActorNode,
    NetworkNode,
    BoundaryInputNode,
    BoundaryOutputNode,
    WorkflowInputPort,
    WorkflowOutputPort,
    WorkflowEdge,
    WorkflowLabel,
    WorkflowNode,
    StructureIfNode
} from './model';
import { EDGE_OPEN_ANCHOR_X_ARG, EDGE_OPEN_ANCHOR_Y_ARG, openableTokenPath } from './edge-open-mouse-listener';
import { PORT_BUS_TOGGLE_ATTR } from './port-bus-toggle';
import { clientBehavior } from './profile';
import { captionIsShared, carriedTextOf } from './edge-caption-sharing';
import { isEdgeHiddenForDrag, isIncidentEdgeInActiveDrag, routeReachesPorts } from './elk-live-drag-router';
import { isBoundaryNodeType, BoundaryPortGeometry, SymbolGeometry, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes, groupBandOf, groupEditRoom, groupTitleParts, nodePortRowsOf, normalizePortSide, verticalPortSide } from '@dialogram/shared';
import { renderSymbolBody, symbolPinsOf } from './symbol-views';
import { NODE_OPEN_TOGGLE_RADIUS_PX, nodeOpenToggle, openTitleOf } from './node-open-toggle';
import { editTitleOf, GROUP_TITLE_ATTR, groupTitleEdit } from './group-title-edit';
import { nodeLinesHeight, nodeLinesOf, renderNodeLines } from './node-lines';
import { nodeSummaryOf, renderNodeSummary } from './node-summary';
import { nodeBodyOf, renderNodeBody } from './node-body';
import { nodeNoteOf } from './node-note';
import { pictureRoomOf, renderNodePicture } from './node-picture-view';
import { listRowOf, renderListRow } from './list-row-view';
import { GROUP_INITIAL_MARK_ROOM_PX, groupInitialMark, isGroupInitial } from './group-initial-mark';
import { isDrawnBackwards } from './feedback-direction';
import { nameLinesOf, nodeHeaderHeight } from './header-name-lines';
import { edgeRoleClasses } from './edge-role-classes';
import { lineIsHovered, lineIsSelected, runsThroughAt } from './edges-through-frames';
import { boxOnCanvas, canvasInSight, shapeInView } from './canvas-in-sight';
import { edgesOfFrame } from './edges-in-frames';
import { WorkflowDiagramConstants, estimatePinLabelBox, estimatePortLabelSize, headerHeight, portLabelParts } from '@dialogram/shared';

/** Walk to the model root; the drag-active window is tracked per root. */
function rootOfEdge(element: any): any {
    let current = element;
    while (current?.parent) {
        current = current.parent;
    }
    return current;
}

function absPos(element: any): { x: number; y: number } {
    let x = 0;
    let y = 0;
    let current = element;
    // Walk up parent chain; positions are relative in Sprotty.
    while (current) {
        if (current.position) {
            x += current.position.x || 0;
            y += current.position.y || 0;
        }
        current = current.parent;
    }
    return { x, y };
}

/** The frames of the `if`s and loops of a model that are drawn (their arms with a title), found once a model. */
const drawnControlFrames = new WeakMap<object, any[]>();

function controlFramesOf(root: any): any[] {
    if (!root || typeof root !== 'object') {
        return [];
    }
    let frames = drawnControlFrames.get(root);
    if (!frames) {
        const found: any[] = [];
        const visit = (element: any): void => {
            const type = element?.type;
            if (type === WorkflowDiagramTypes.NODE_STRUCTURE_THEN || type === WorkflowDiagramTypes.NODE_STRUCTURE_ELSE
                || ((type === WorkflowDiagramTypes.NODE_STRUCTURE_IF || type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH)
                    && !isArmFrame(element) && holdsArms(element))) {
                found.push(element);
            }
            for (const child of element?.children ?? []) {
                visit(child);
            }
        };
        visit(root);
        frames = found;
        drawnControlFrames.set(root, frames);
    }
    return frames;
}

/**
 * Where a route crosses the frame of an `if`, a loop or an arm: the dots a
 * container's frame has where an edge crosses it (group-edges.ts cuts such
 * an edge at a boundary port there; an edge of a frame stays whole, so its
 * crossings are drawn on it). Not at its ends, which are ports. A model with
 * no such frame gets none.
 */
export function frameCrossings(edge: any, segments: ReadonlyArray<{ x: number; y: number }>): VNode[] {
    const frames = controlFramesOf(rootOfEdge(edge));
    if (frames.length === 0 || segments.length < 2) {
        return [];
    }
    const near = (a: { x: number; y: number }, b: { x: number; y: number }, e: number): boolean =>
        Math.abs(a.x - b.x) <= e && Math.abs(a.y - b.y) <= e;
    const ends = [segments[0], segments[segments.length - 1]];
    const points: Array<{ x: number; y: number }> = [];
    const add = (point: { x: number; y: number }): void => {
        if (!ends.some(end => near(end, point, 2)) && !points.some(seen => near(seen, point, 0.5))) {
            points.push(point);
        }
    };
    // The route's box: a frame it does not meet is not crossed (a render of
    // every edge, at each move of a drag, looks at every frame).
    const xs = segments.map(point => point.x);
    const ys = segments.map(point => point.y);
    const [ex0, ey0, ex1, ey1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    for (const frame of frames) {
        const size = frame.size ?? frame.bounds;
        if (!(size?.width > 0) || !(size?.height > 0)) {
            continue;
        }
        const at = absPos(frame);
        const [x0, y0, x1, y1] = [at.x, at.y, at.x + size.width, at.y + size.height];
        if (x1 < ex0 || x0 > ex1 || y1 < ey0 || y0 > ey1) {
            continue;
        }
        for (let k = 1; k < segments.length; k++) {
            const a = segments[k - 1];
            const b = segments[k];
            for (const x of [x0, x1]) {
                if (a.x !== b.x && (a.x - x) * (b.x - x) <= 0) {
                    const y = a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
                    if (y > y0 && y < y1) {
                        add({ x, y });
                    }
                }
            }
            for (const y of [y0, y1]) {
                if (a.y !== b.y && (a.y - y) * (b.y - y) <= 0) {
                    const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
                    if (x > x0 && x < x1) {
                        add({ x, y });
                    }
                }
            }
        }
    }
    const r = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX / 2 - 1;
    return points.map(point => svg('g', { class: { [WorkflowDiagramCss.GROUP_BOUNDARY_PORT]: true } },
        svg('circle', { class: { 'group-boundary-dot': true }, attrs: { cx: point.x, cy: point.y, r } })));
}

function centerOfRect(element: any): { x: number; y: number } {
    const p = absPos(element);
    const w = element.size?.width ?? element.bounds?.width ?? 0;
    const h = element.size?.height ?? element.bounds?.height ?? 0;
    return { x: p.x + w / 2, y: p.y + h / 2 };
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
}

// Node dimensions (defaults)
const NODE_WIDTH = 140;
const NODE_HEIGHT = 80;
const HEADER_HEIGHT = WorkflowDiagramConstants.HEADER_HEIGHT_PX;
const PORT_RADIUS = 5;
const BOUNDARY_NODE_WIDTH = 80;
const BOUNDARY_NODE_HEIGHT = BoundaryPortGeometry.ROW_PITCH_PX;

// Icon size for center node icons
const NODE_ICON_SIZE = 36;

/** Internals reached by the family tests; not part of the module's surface. */

/**
 * Room left around the node for the ring's glow.
 *
 * A `foreignObject` clips what it holds, so the blur has to have somewhere to
 * go — without this the glow is cut off square at the node's edge.
 */
const RUN_RING_BLEED_PX = 6;

/**
 * The colour ring that turns around a node while it is running.
 *
 * A conic gradient, which is what this effect is everywhere else and which SVG
 * cannot paint — `stroke` takes a colour or an SVG paint server, and there is
 * no conic one. So the ring is an HTML element inside a `foreignObject`, where
 * CSS paints it directly.
 *
 * The gradient is painted ONCE and the layer holding it is rotated. Animating
 * the gradient's own angle is the shorter way to write this and it repaints the
 * gradient every frame, per ring, per running node — which is what made the
 * first version heavy enough to slow the editor down. A transform is composited
 * instead, so a frame costs nothing to draw.
 *
 * Rotating a square wide enough to cover the node's diagonal is what keeps the
 * colours meeting the border squarely at every angle; a rotated rectangle would
 * sweep its corners through the ring.
 */
function renderRunRing(width: number, height: number): VNode {
    const bleed = RUN_RING_BLEED_PX;
    // Cover the diagonal, so no corner of the node is ever left uncoloured as
    // the square turns.
    const span = Math.ceil(Math.hypot(width, height)) + 2;
    const spinner = (): VNode => html('div', {
        class: { 'node-run-ring-spin': true },
        style: { '--wf-ring-span': `${span}px` }
    });
    return svg('foreignObject', {
        class: { 'node-run-ring': true },
        attrs: {
            x: -bleed,
            y: -bleed,
            width: width + 2 * bleed,
            height: height + 2 * bleed
        }
    },
        // `html`, not `svg`: children of a foreignObject belong to the HTML
        // namespace, and an SVG-namespaced div renders nothing at all.
        html('div', { class: { 'node-run-ring-glow': true } }, spinner()),
        html('div', { class: { 'node-run-ring-band': true } }, spinner())
    );
}

/**
 * The node and its run state, said (`writer: failed`): an SVG title, the
 * group's name for a screen reader and its hover. A failed firing's reason
 * follows on a line of its own, after a full stop (`writer: failed.` and the
 * error's line, `nodeRunState`'s `error`, which only a failed firing has),
 * and so does what the node's producer adds about it (`NODE_NOTE`). Nothing
 * for a node with neither a state nor a note.
 */
function renderNodeTitle(node: { id: string; args?: Record<string, unknown> }, word?: string, error?: string): VNode[] {
    const note = nodeNoteOf(node);
    if (!word && !note) {
        return [];
    }
    const named = node.args?.[WorkflowDiagramMetadata.ENTITY_NAME];
    const name = typeof named === 'string' && named.trim() !== '' ? named.trim() : node.id;
    const more = [...(word && error ? [error] : []), ...(note ? [note] : [])];
    const said = [`${word ? `${name}: ${word}` : name}${more.length > 0 ? '.' : ''}`, ...more].join('\n');
    return [svg('title', { class: { 'node-run-state': word !== undefined } }, said)];
}

/** Internals reached by the family, mark and ring tests; not part of the module's surface. */
export const __testables = { resolveNodeFamily, renderRunRing, renderNodeCenterImage, markFits, entityNodeRunState: nodeRunState, renderEntityNode: (...args: Parameters<typeof renderEntityNode>) => renderEntityNode(...args), RUN_RING_BLEED_PX };

/**
 * Draw a family's own full-colour mark centred in the node body, where an icon
 * family draws its watermark — the image its palette entry shows.
 *
 * Light and dark are separate images, as on the palette, so both are laid down
 * and CSS shows the one for the theme (`has-light` says there is a light one
 * to switch to).
 */
function renderNodeCenterImage(
    family: NodeFamilySpec,
    nodeWidth: number,
    nodeHeight: number,
    bodyTop: number = HEADER_HEIGHT
): VNode[] {
    const image = family.image;
    if (!image?.dark) {
        return [];
    }
    const size = NODE_ICON_SIZE;
    const x = nodeWidth / 2 - size / 2;
    const y = bodyTop + (nodeHeight - bodyTop) / 2 - size / 2;
    const hasLight = Boolean(image.light);
    const place = (href: string, theme: 'dark' | 'light'): VNode => svg('image', {
        class: { [`node-center-image-${theme}`]: true },
        attrs: { href, x, y, width: size, height: size, preserveAspectRatio: 'xMidYMid meet' }
    });

    return [svg('g', {
        class: {
            'node-center-image': true,
            [`node-image-${family.id ?? family.annotation}`]: true,
            'has-light': hasLight
        }
    },
        place(image.dark, 'dark'),
        ...(hasLight ? [place(image.light!, 'light')] : [])
    )];
}

/** Whether a family's mark fits in a body `openHeight` tall above its lines, under a header `headerH` tall. */
function markFits(openHeight: number, headerH: number = HEADER_HEIGHT): boolean {
    return openHeight - headerH >= NODE_ICON_SIZE / 2;
}

/**
 * Render a semi-transparent SVG icon centered in the node body (below the header).
 * Scales the icon from its native viewBox to NODE_ICON_SIZE.
 */
function renderNodeCenterIcon(
    family: NodeFamilySpec,
    nodeWidth: number,
    nodeHeight: number,
    bodyTop: number = HEADER_HEIGHT
): VNode {
    const iconSize = NODE_ICON_SIZE;
    // Center horizontally, center vertically in the body area below the header
    const bodyHeight = nodeHeight - bodyTop;
    const cx = nodeWidth / 2;
    const cy = bodyTop + bodyHeight / 2;
    const def = family.icon!;
    const scale = iconSize / def.viewBox;

    return svg('g', {
        class: {
            'node-center-icon': true,
            [`node-icon-${family.id ?? family.annotation}`]: true
        },
        attrs: {
            transform: `translate(${cx - iconSize / 2}, ${cy - iconSize / 2}) scale(${scale})`
        }
    },
        ...def.paths.map(d =>
            svg('path', { attrs: { d } })
        )
    );
}

/**
 * The frame of an `if`: drawn as a container is (`renderControlFrame`), its
 * arms inside it; with nothing inside, closed, as a node.
 */
@injectable()
export class StructureIfNodeView extends ShapeView {
    override render(node: Readonly<StructureIfNode>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        const classes = { [WorkflowDiagramCss.NODE_STRUCTURE]: true, [WorkflowDiagramCss.NODE_STRUCTURE_IF]: true };
        return holdsArms(node)
            ? renderControlFrame(node, context, classes)
            : renderEntityNode(node as any, context, () => classes);
    }
}

/**
 * The frame of a loop, as an `if`'s; a loop's body is the frame's own
 * inside (`renderArmFrame`).
 */
@injectable()
export class StructureForeachNodeView extends ShapeView {
    override render(node: Readonly<any>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        if (isArmFrame(node)) {
            return renderArmFrame(node, context);
        }
        const classes = { [WorkflowDiagramCss.NODE_STRUCTURE]: true, [WorkflowDiagramCss.NODE_STRUCTURE_FOREACH]: true };
        return holdsArms(node)
            ? renderControlFrame(node, context, classes)
            : renderEntityNode(node as any, context, () => classes);
    }
}

/** Whether `node` is an arm of a frame: a scope's frame inside an `if` or a loop. */
export function isArmFrame(node: Readonly<any>): boolean {
    return typeof node?.args?.['wf:scopeId'] === 'string';
}

/** Whether an `if` or a loop holds its arms: one with nothing inside has none, and is drawn closed. */
function holdsArms(node: Readonly<any>): boolean {
    return (node.children ?? []).some((child: any) => isArmFrame(child));
}

/** The labels of an element's header: its name, and the line under it. */
function headerTitle(node: Readonly<any>): { name: string; line?: string } | undefined {
    const header = (node.children ?? []).find((child: any) => child?.type === WorkflowDiagramTypes.COMPARTMENT_HEADER);
    if (!header) {
        return undefined;
    }
    const labels = ((header.children ?? []) as any[]).filter(child => typeof child?.text === 'string' && !String(child.type).includes('badge'));
    const name = labels.find(label => String(label.type).includes('name'))?.text ?? '';
    const line = labels.find(label => String(label.type).includes('type'))?.text;
    return { name, ...(typeof line === 'string' && line.trim() ? { line: line.trim() } : {}) };
}

/**
 * A frame drawn as a container is (`GroupNodeView`, with its classes): a
 * tinted body, a band with the title, as written, a border over both, and
 * what it holds; no band where it has no title. The header the server gives
 * it holds the title's words, and is not drawn as a node's.
 */
function renderStockFrame(node: Readonly<any>, context: RenderingContext, classes: Record<string, boolean>, title: string | undefined): VNode {
    const { width, height } = getNodeSize(node as any, 240, 40);
    const header = Math.min(WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX, height);
    const radius = 6;
    const held = ((node.children ?? []) as any[]).filter(child => child?.type !== WorkflowDiagramTypes.COMPARTMENT_HEADER);
    return svg('g', {
        class: {
            'workflow-node': true,
            ...classes,
            [WorkflowDiagramCss.NODE_GROUP]: true,
            ...(title !== undefined ? { [WorkflowDiagramCss.GROUP_TITLED]: true } : {}),
            selected: (node as any).selected,
            hover: (node as any).hoverFeedback,
            'read-only': true
        },
        attrs: {
            transform: `translate(${node.position.x}, ${node.position.y})`
        }
    },
        svg('rect', {
            class: { 'group-body': true },
            attrs: { x: 0, y: 0, width, height, rx: radius, ry: radius }
        }),
        ...(title !== undefined
            ? [svg('path', {
                class: { 'group-header': true },
                attrs: { d: roundedTopPath(width, header, radius) }
            })]
            : []),
        svg('rect', {
            class: { 'group-frame': true },
            attrs: { x: 0, y: 0, width, height, rx: radius, ry: radius }
        }),
        ...(title
            ? [svg('text', {
                class: { 'group-label': true },
                attrs: { x: 10, y: header / 2, 'text-anchor': 'start', 'dominant-baseline': 'central' }
            }, title)]
            : []),
        ...held.map(child => context.renderElement(child))
    );
}

/**
 * An `if` or a loop holding something: a container's frame, titled with its
 * name and what it tests or runs over (`check: x > 0`), its ports as the
 * container's pins, its arms inside.
 */
function renderControlFrame(node: Readonly<any>, context: RenderingContext, classes: Record<string, boolean>): VNode {
    const said = headerTitle(node);
    const title = said ? (said.line ? `${said.name}: ${said.line}` : said.name) : '';
    return renderStockFrame(node, context, classes, title);
}

/**
 * An arm of an `if` (`then`, `else`): a titled container's frame inside its
 * `if`'s, as a part of a container is. A loop's body is the loop's frame's
 * own inside: no frame or title of its own, its members only.
 */
function renderArmFrame(node: Readonly<any>, context: RenderingContext): VNode {
    const classes = { [WorkflowDiagramCss.NODE_STRUCTURE]: true, 'workflow-node-structure-arm': true };
    const said = headerTitle(node);
    if (!said) {
        return svg('g', {
            class: { 'workflow-node': true, ...classes, 'read-only': true },
            attrs: { transform: `translate(${node.position.x}, ${node.position.y})` }
        }, ...context.renderChildren(node));
    }
    return renderStockFrame(node, context, classes, said.name);
}

/** An arm of an `if` (`then`, `else`), drawn by `renderArmFrame`. */
@injectable()
export class StructureArmNodeView extends ShapeView {
    override render(node: Readonly<any>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        return renderArmFrame(node, context);
    }
}

/**
 * A producer's group, drawn as a nested region: a body, a header band carrying
 * the group's label, a border over both, and the members below the header. The
 * body is only tinted, so the edges the root draws underneath it (every edge
 * stays at the root; see `group-edges.ts`) still show inside the frame. Edges
 * a group holds itself are drawn above the body and below the header, as are
 * those of a block of the source (edges-in-frames.ts).
 */
@injectable()
export class GroupNodeView extends ShapeView {
    override render(node: Readonly<any>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }

        const { width, height } = getNodeSize(node as any, 200, 80);
        const raw = (node as any).args?.[WorkflowDiagramMetadata.GROUP_LABEL];
        const label = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : '';
        const openNode = typeof (node as any).args?.[WorkflowDiagramMetadata.OPEN_NODE_KEY] === 'string';
        const loop = (node as any).args?.[WorkflowDiagramMetadata.GROUP_LOOP] === true;
        // A frame with no title has no band to put one in.
        const titled = label !== '' || openNode;
        const header = Math.min(WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX, height);
        const radius = 6;
        // Where the title starts: after the toggle of an open node's frame.
        const titleX = openNode ? 10 + 2 * NODE_OPEN_TOGGLE_RADIUS_PX + 6 : 10;
        // Where the flow starts: a mark before the title, or alone in the
        // room a frame with no title keeps for a header.
        const initial = isGroupInitial(node as any);
        const labelX = titleX + (initial ? GROUP_INITIAL_MARK_ROOM_PX : 0);
        // What its producer says of the title: a line of code, the keyword it
        // starts with, a note at the band's right end (group-title.ts); and
        // whether it can be edited (group-title-edit.ts).
        const givenNote = (node as any).args?.[WorkflowDiagramMetadata.GROUP_NOTE];
        const code = Array.isArray((node as any).cssClasses) && (node as any).cssClasses.includes(WorkflowDiagramCss.GROUP_TITLE_CODE);
        const editable = label !== '' && editTitleOf(node) !== undefined;
        const band = groupBandOf(label, code, titled && typeof givenNote === 'string' ? givenNote : '', width, labelX, editable);
        const lead = (node as any).args?.[WorkflowDiagramMetadata.GROUP_TITLE_LEAD];
        const keywords = (node as any).args?.[WorkflowDiagramMetadata.GROUP_TITLE_KEYWORDS];
        const parts = groupTitleParts(band.title, typeof lead === 'string' ? lead : '', Array.isArray(keywords) ? keywords : []);
        const whole = (): VNode[] => band.whole ? [svg('title', {}, band.whole)] : [];
        const children = ((node as any).children ?? []) as Array<{ type?: string }>;
        const isEdgeChild = (child: { type?: string }): boolean =>
            typeof child.type === 'string' && child.type.startsWith('edge:');

        return svg('g', {
            class: {
                'workflow-node': true,
                [WorkflowDiagramCss.NODE_STRUCTURE]: true,
                [WorkflowDiagramCss.NODE_GROUP]: true,
                selected: (node as any).selected,
                hover: (node as any).hoverFeedback,
                'read-only': true
            },
            attrs: {
                transform: `translate(${node.position.x}, ${node.position.y})`
            }
        },
            svg('rect', {
                class: { 'group-body': true },
                attrs: { x: 0, y: 0, width, height, rx: radius, ry: radius }
            }),
            ...children.filter(isEdgeChild).map(child => context.renderElement(child as any)),
            ...edgesOfFrame(node as any, context),
            ...(titled
                ? [svg('path', {
                    class: { 'group-header': true },
                    attrs: { d: roundedTopPath(width, header, radius) }
                })]
                : []),
            svg('rect', {
                class: { 'group-frame': true },
                attrs: { x: 0, y: 0, width, height, rx: radius, ry: radius }
            }),
            ...(loop ? [groupLoop(width, height, (node as any).args?.[WorkflowDiagramMetadata.GROUP_LOOP_NOTES])] : []),
            // The frame of an open node: a `−` before the title closes it.
            ...(openNode ? [nodeOpenToggle(String(node.id), true, label, 10 + NODE_OPEN_TOGGLE_RADIUS_PX, header / 2)] : []),
            ...(initial ? [groupInitialMark(titleX, header / 2)] : []),
            ...(label
                ? [svg('text', {
                    class: { 'group-label': true },
                    attrs: {
                        x: labelX,
                        y: header / 2,
                        'text-anchor': 'start',
                        'dominant-baseline': 'central',
                        ...(editable ? { [GROUP_TITLE_ATTR]: String(node.id) } : {})
                    }
                }, ...whole(), ...(parts.some(part => part.keyword)
                    ? parts.map(part => svg('tspan', { class: { 'group-title-keyword': part.keyword } }, part.text))
                    : [band.title]))]
                : []),
            ...(band.note
                ? [svg('text', {
                    class: { 'group-note': true },
                    attrs: {
                        x: width - WorkflowDiagramConstants.GROUP_TITLE_INSET_PX - groupEditRoom(band.edit === true),
                        y: header / 2,
                        'text-anchor': 'end',
                        'dominant-baseline': 'central'
                    }
                }, ...whole(), band.note)]
                : []),
            ...(band.edit ? [groupTitleEdit(String(node.id), width, header)] : []),
            ...children.filter(child => !isEdgeChild(child)).map(child => context.renderElement(child as any))
        );
    }
}

/**
 * The loop on a group's frame: what happens in the group and stays in it. An
 * arc around the bottom right corner, leaving by the right side and coming
 * back in through the bottom, with an arrowhead where it returns.
 */
function groupLoop(width: number, height: number, notes?: unknown): VNode {
    const r = WorkflowDiagramConstants.GROUP_LOOP_RADIUS_PX;
    const tip = { x: width - r, y: height };
    // What the edges it stands for said: they are not drawn, so this is where it shows.
    const lines = Array.isArray(notes) ? notes.filter((note): note is string => typeof note === 'string') : [];
    return svg('g', { class: { 'group-loop': true } },
        ...(lines.length > 0 ? [svg('title', {}, lines.join('\n'))] : []),
        svg('path', {
            class: { 'group-loop-line': true },
            attrs: { d: `M${width},${height - r} A${r} ${r} 0 1 1 ${tip.x},${tip.y + 5}` }
        }),
        svg('path', {
            class: { 'group-loop-arrow': true },
            attrs: { d: `M${tip.x},${tip.y} L${tip.x - 4.5},${tip.y + 8} L${tip.x + 4.5},${tip.y + 8} Z` }
        })
    );
}

/** Roughly how wide an index label (`[7:4]`) is drawn. */
const INDEX_LABEL_CHAR_PX = 6;
const INDEX_LABEL_GAP_PX = 6;
/** What an index label leaves clear between its near edge and the port it is at. */
const INDEX_LABEL_ROOM_PX = 4;

/**
 * How far back along the wire from its end an index label's middle goes:
 * where it always went (`nearest`), unless it is too long to fit there, when
 * it goes back as far as keeps it clear of the port, so a long slice
 * (`{1'b0, lim}`) does not run into the node; then past the labels nearer
 * the port (`shift`). The first at its port end goes no further back than
 * keeps it clear of the node at the wire's other end (`length`, the
 * route's): on a wire shorter than it, it stands at the middle.
 */
export function indexLabelDistance(text: string, nearest: number, shift: number, length = Number.POSITIVE_INFINITY): number {
    const half = (text.length * INDEX_LABEL_CHAR_PX) / 2;
    const wanted = shift + Math.max(nearest, INDEX_LABEL_ROOM_PX + half);
    // (One after others at its port stays after them: back over them, it would hide them.)
    if (wanted <= shift + nearest || shift > 0 || wanted + half + INDEX_LABEL_ROOM_PX <= length) {
        return wanted;
    }
    // Clear of the other end, where the wire is long enough for it; else at its middle.
    const furthest = length >= 2 * (half + INDEX_LABEL_ROOM_PX) ? length - half - INDEX_LABEL_ROOM_PX : length / 2;
    return Math.max(shift + nearest, furthest);
}

/** How long a route is, end to end along its bends. */
function routeLength(points: ReadonlyArray<{ x: number; y: number }>): number {
    let length = 0;
    for (let k = 1; k < points.length; k++) {
        length += Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y);
    }
    return length;
}

type PathPoint = { x: number; y: number };

/**
 * Which way a leg of a route goes, along each axis; not at all along one it
 * moves by less than a pixel on. Two ports half a pixel off a level make such
 * a leg, and the corner where it starts, rounded as a turn, was drawn as a
 * kink of the whole corner radius.
 */
function legDirection(from: PathPoint, to: PathPoint): PathPoint {
    const way = (by: number): number => (Math.abs(by) < 1 ? 0 : Math.sign(by));
    return { x: way(to.x - from.x), y: way(to.y - from.y) };
}

/**
 * How long an edge's line is as drawn: the path `buildPath` draws for these
 * points, step by step (a straight stretch to each corner, or to the point
 * `cornerRadius` before it and a quadratic through it to as far after; less
 * where a leg is shorter than twice that).
 */
export function drawnRouteLength(points: ReadonlyArray<{ x: number; y: number }>, cornerRadius: number): number {
    if (points.length < 2) {
        return 0;
    }
    let length = 0;
    let at = points[0];
    const lineTo = (point: { x: number; y: number }) => {
        length += Math.hypot(point.x - at.x, point.y - at.y);
        at = point;
    };
    for (let k = 1; k < points.length - 1; k++) {
        const prev = points[k - 1], corner = points[k], next = points[k + 1];
        const inDir = legDirection(prev, corner);
        const outDir = legDirection(corner, next);
        const turns = inDir.x !== outDir.x || inDir.y !== outDir.y;
        if (!turns || (inDir.x === 0 && inDir.y === 0) || (outDir.x === 0 && outDir.y === 0)) {
            lineTo(corner);
            continue;
        }
        const r = Math.max(0, Math.min(Math.max(0, cornerRadius), Math.hypot(corner.x - prev.x, corner.y - prev.y) / 2,
            Math.hypot(next.x - corner.x, next.y - corner.y) / 2));
        if (r <= 0.001) {
            lineTo(corner);
            continue;
        }
        const from = { x: corner.x - inDir.x * r, y: corner.y - inDir.y * r };
        const to = { x: corner.x + outDir.x * r, y: corner.y + outDir.y * r };
        lineTo(from);
        const STEPS = 32;
        for (let n = 1; n <= STEPS; n++) {
            const t = n / STEPS, u = 1 - t;
            lineTo({
                x: u * u * from.x + 2 * u * t * corner.x + t * t * to.x,
                y: u * u * from.y + 2 * u * t * corner.y + t * t * to.y
            });
        }
    }
    lineTo(points[points.length - 1]);
    return length;
}

/**
 * Where an edge's dashes start, as a `stroke-dashoffset`: from the end where
 * it meets other wires at one port, so that wires that share a stretch there
 * dash in step instead of filling in each other's gaps. That is its end where
 * more than one wire comes in (`-length`: counted back from it), else its
 * start (0), where wires that leave one port together start alike anyway.
 */
export function edgeDashOffset(edge: unknown, drawnLength: number): number {
    const incoming: unknown = (edge as any)?.target?.incomingEdges;
    let count = 0;
    for (const _ of (incoming as Iterable<unknown> | undefined) ?? []) {
        if (++count > 1) {
            return -drawnLength;
        }
    }
    return 0;
}

/**
 * Whether two wires at one port end leave it (or reach it) together as far as
 * `reach` along them: on top of each other all that way, read from the routes
 * they were laid out with (a wire without one goes its own way). A label at
 * that distance on either stands in one place.
 */
function togetherAt(a: unknown, b: unknown, end: 'from' | 'to', reach: number): boolean {
    const route = (edge: unknown) => {
        const points = (edge as any)?.routingPoints as Array<{ x: number; y: number }> | undefined;
        return Array.isArray(points) && points.length >= 2 ? points : undefined;
    };
    const p = route(a), q = route(b);
    if (!p || !q || routeLength(p) < reach || routeLength(q) < reach) {
        return false;
    }
    const fromEnd = end === 'from' ? 'start' : 'end';
    for (let along = 0; ; along = Math.min(reach, along + 2)) {
        const u = pointAlongRoute(p, fromEnd, along, 0), v = pointAlongRoute(q, fromEnd, along, 0);
        if (!u || !v || Math.hypot(u.x - v.x, u.y - v.y) > 0.5) {
            return false;
        }
        if (along >= reach) {
            return true;
        }
    }
}

/** The shifts worked out per port end, once per model (ports are new objects in each). */
const indexShifts = new WeakMap<object, Map<string, number>>();

/**
 * What an edge end's index is written as: the producer's own text when it gave
 * one (`EDGE_FROM_INDEX_LABEL`, VHDL's `(7 downto 4)`), else `[index]`.
 */
export function indexLabelText(args: Record<string, unknown> | undefined, end: 'from' | 'to'): string | undefined {
    const index = args?.[end === 'from' ? WorkflowDiagramMetadata.EDGE_FROM_INDEX : WorkflowDiagramMetadata.EDGE_TO_INDEX];
    const label = args?.[end === 'from' ? WorkflowDiagramMetadata.EDGE_FROM_INDEX_LABEL : WorkflowDiagramMetadata.EDGE_TO_INDEX_LABEL];
    if (typeof label === 'string' && label !== '') {
        return label;
    }
    return typeof index === 'string' && index !== '' ? `[${index}]` : undefined;
}

/**
 * How much further along its wire an edge's slice label at one end goes:
 * the widths of the slice labels of the edges before it at the same port
 * end, the one with the highest bits first (a concatenation reads from its
 * top bits), the producer's order where the bits are not plain numbers. Only
 * slices (`EDGE_SLICE`) are lined up; any other index stays where it was.
 */
export function indexLabelShift(edge: unknown, end: 'from' | 'to'): number {
    const key = end === 'from' ? WorkflowDiagramMetadata.EDGE_FROM_INDEX : WorkflowDiagramMetadata.EDGE_TO_INDEX;
    const args = (edge as any)?.args;
    if (typeof args?.[key] !== 'string' || args?.[WorkflowDiagramMetadata.EDGE_SLICE] !== true) {
        return 0;
    }
    const port: any = end === 'from' ? (edge as any)?.source : (edge as any)?.target;
    if (!port || typeof port !== 'object') {
        return 0;
    }
    const cache = indexShifts.get(port) ?? new Map<string, number>();
    indexShifts.set(port, cache);
    const cacheKey = (id: string) => `${end}\u0000${id}`;
    const done = `${end}\u0000*`;
    if (!cache.has(done)) {
        const attached: unknown = end === 'from' ? port.outgoingEdges : port.incomingEdges;
        const siblings = attached
            ? [...(attached as Iterable<any>)].map((e, order) => ({ e, order }))
                .filter(({ e }) => typeof e?.args?.[key] === 'string' && e?.args?.[WorkflowDiagramMetadata.EDGE_SLICE] === true)
            : [];
        const top = (text: string): number => {
            const n = Number.parseInt(text, 10);
            return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY;
        };
        siblings.sort((a, b) => {
            const ta = top(a.e.args[key]);
            const tb = top(b.e.args[key]);
            return (Number.isFinite(ta) && Number.isFinite(tb) ? tb - ta : 0) || a.order - b.order;
        });
        // A label the same as one before it, on a wire that leaves (or comes)
        // with that one as far as it stands (a variable's name on each wire
        // that leaves with it), is not written again (indexLabelRepeats): it
        // would stand where that one does, which says it, and it takes no room
        // of its own. Unless a wire that says something else, or nothing, runs
        // there too: then the one label would not say which wires it is of,
        // and each is written on its own wire, after the others, as one on a
        // wire that goes its own way is.
        const everyOne = attached ? [...(attached as Iterable<any>)] : [];
        let shift = 0;
        const placed = new Map<string, unknown[]>();
        for (const { e } of siblings) {
            const text = indexLabelText(e.args, end) ?? '';
            const same = placed.get(text) ?? [];
            const reach = indexLabelDistance(text, end === 'from' ? 12 : 18, 0);
            const along = (other: unknown) => togetherAt(other, e, end, reach)
                && !everyOne.some(w => w !== e && w !== other && indexLabelText(w?.args, end) !== text
                    && togetherAt(other, w, end, reach));
            if (same.some(along)) {
                cache.set(cacheKey(String(e.id)), 0);
                cache.set(`${end}\u0000again\u0000${String(e.id)}`, 1);
                continue;
            }
            placed.set(text, [...same, e]);
            cache.set(cacheKey(String(e.id)), shift);
            shift += text.length * INDEX_LABEL_CHAR_PX + INDEX_LABEL_GAP_PX;
        }
        cache.set(done, 0);
    }
    return cache.get(cacheKey(String((edge as any).id))) ?? 0;
}

/**
 * Whether an edge's label at a port end is the same as one written before it
 * there (indexLabelShift's order) on a wire it leaves (or comes) with, and so
 * is not written again: wires that leave a port together, each carrying a
 * variable's name, say it once.
 */
export function indexLabelRepeats(edge: unknown, end: 'from' | 'to'): boolean {
    indexLabelShift(edge, end);
    const port: any = end === 'from' ? (edge as any)?.source : (edge as any)?.target;
    const cache = port && typeof port === 'object' ? indexShifts.get(port) : undefined;
    return cache?.has(`${end}\u0000again\u0000${String((edge as any)?.id)}`) ?? false;
}

/**
 * The point `distance` along a route from one of its ends, `perp` to the
 * left of the way it runs there: a label walked back along the wire, round
 * its bends, never past its other end.
 */
export function pointAlongRoute(points: ReadonlyArray<{ x: number; y: number }>, fromEnd: 'start' | 'end',
    distance: number, perp: number): { x: number; y: number } | undefined {
    const route = fromEnd === 'start' ? points : [...points].reverse();
    if (route.length < 2) {
        return undefined;
    }
    let left = distance;
    for (let k = 0; k < route.length - 1; k++) {
        const a = route[k];
        const b = route[k + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len === 0) {
            continue;
        }
        if (left <= len || k === route.length - 2) {
            const t = Math.min(left, len) / len;
            const ux = (b.x - a.x) / len;
            const uy = (b.y - a.y) / len;
            return { x: a.x + (b.x - a.x) * t - uy * perp, y: a.y + (b.y - a.y) * t + ux * perp };
        }
        left -= len;
    }
    return undefined;
}

/** A band `width` wide and `height` tall with its top corners rounded and its bottom square. */
function roundedTopPath(width: number, height: number, radius: number): string {
    const r = Math.max(0, Math.min(radius, width / 2, height));
    return `M 0 ${height} L 0 ${r} Q 0 0 ${r} 0 L ${width - r} 0 Q ${width} 0 ${width} ${r} L ${width} ${height} Z`;
}

/**
 * Where an edge crosses a group's frame: a dot on the frame line. On an open
 * node's frame, one of the node's own ports (`FRAME_PIN`) is such a dot with
 * its name inside the frame, above the wire, and a clock's wedge at the frame
 * when its role is `clock`, as on a register's symbol.
 */
@injectable()
export class GroupBoundaryPortView extends ShapeView {
    override render(port: Readonly<any>, _context: RenderingContext, _args?: IViewArgs): VNode {
        const size = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
        const width = port.size?.width > 0 ? port.size.width : size;
        const height = port.size?.height > 0 ? port.size.height : size;
        const args = (port.args ?? {}) as Record<string, unknown>;
        const pin = args[WorkflowDiagramMetadata.FRAME_PIN] === true;
        const extras: VNode[] = [];
        if (pin) {
            const name = String(args[WorkflowDiagramMetadata.PORT_NAME] ?? '');
            const output = args[WorkflowDiagramMetadata.PORT_DIRECTION] === 'output';
            const clock = args[WorkflowDiagramMetadata.PORT_ROLE] === 'clock';
            const vertical = verticalPortSide(args[WorkflowDiagramMetadata.PORT_SIDE]);
            const y = height / 2;
            // Inside the frame: to the right of an input's dot, to the left of
            // an output's, and above the line, where the wire inside runs on
            // from the dot. A clock's wedge is on the line, at the frame.
            const inward = output ? -1 : 1;
            const x = (output ? 0 : width) + inward * 3;
            if (clock && !vertical) {
                extras.push(svg('path', {
                    class: { 'frame-pin-clock': true },
                    attrs: { d: `M ${x} ${y - 5} L ${x + inward * 7} ${y} L ${x} ${y + 5}` }
                }));
            }
            extras.push(vertical
                // On the top or the bottom (a flow that runs down): to the
                // right of the wire, an input's under the frame's band, an
                // output's over its bottom line.
                ? svg('text', {
                    class: { 'frame-pin-label': true },
                    attrs: {
                        x: width / 2 + 5,
                        y: vertical === 'NORTH' ? y + WorkflowDiagramConstants.GROUP_HEADER_HEIGHT_PX + 12 : y - 6
                    }
                }, name)
                : svg('text', {
                    class: { 'frame-pin-label': true, 'frame-pin-label-output': output },
                    attrs: { x: x + inward * 2, y: y - 7 }
                }, name));
        }
        return svg('g', {
            class: { [WorkflowDiagramCss.GROUP_BOUNDARY_PORT]: true, [WorkflowDiagramCss.GROUP_FRAME_PIN]: pin },
            attrs: {
                transform: `translate(${port.position.x}, ${port.position.y})`,
                'data-cal-port-id': port.id
            }
        },
            ...(runsThroughAt(port) ? [] : [svg('circle', {
                class: { 'group-boundary-dot': true },
                attrs: { cx: width / 2, cy: height / 2, r: Math.min(width, height) / 2 - 1 }
            })]),
            ...extras
        );
    }
}

/**
 * Get node size from the server-provided size property, falling back to bounds then defaults.
 * Server calculates exact dimensions based on ports and label width.
 * The 'size' property comes from the server, 'bounds' may be computed by Sprotty.
 */
/**
 * The node's visible body height, and the type label under it.
 *
 * The model's height RESERVES a band for the italic type label so that ELK and
 * the edge routers account for the space it occupies (see
 * NODE_FOOTER_LABEL_HEIGHT_PX). The label itself is drawn below the body, so
 * the body must be shortened by that same band — otherwise adding the reserve
 * would visibly grow every node that has a type label.
 */
function getNodeBody(
    node: { args?: Record<string, unknown> },
    size: { width: number; height: number }
): { width: number; height: number; footerLabel?: string } {
    const footerLabel = (node as any).args?.['wf:footerTypeLabel'] as string | undefined;
    const reserve = footerLabel ? WorkflowDiagramConstants.NODE_FOOTER_LABEL_HEIGHT_PX : 0;
    return { width: size.width, height: Math.max(1, size.height - reserve), footerLabel };
}

function getNodeSize(
    node: { id?: string; size?: { width: number; height: number }; bounds?: { width: number; height: number } },
    defaultWidth: number,
    defaultHeight: number
): { width: number; height: number } {
    // Prefer server-provided size over Sprotty-computed bounds
    if (node.size && node.size.width > 0 && node.size.height > 0) {
        return { width: node.size.width, height: node.size.height };
    }
    // Fall back to bounds if valid
    if (node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
        return { width: node.bounds.width, height: node.bounds.height };
    }
    // Default
    return { width: defaultWidth, height: defaultHeight };
}

/**
 * Get valid dimension, treating <= 0 as undefined (use default).
 * GLSP uses -1 as placeholder before layout computation.
 */
function validDimension(value: number | undefined, defaultValue: number): number {
    return (value !== undefined && value > 0) ? value : defaultValue;
}

// Port labels are now model-driven (server computes positions) and rendered as normal labels.

/**
 * View for Header Compartment.
 * Renders a colored background rectangle behind the labels.
 * Labels are centered horizontally within the header.
 * The header width is taken from the parent node to ensure it fills the full node width.
 */
@injectable()
export class HeaderCompartmentView extends ShapeView {
    override render(node: Readonly<GCompartment>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        
        // Use parent node's size (server-calculated) to ensure header fills the full node width
        // Prefer size over bounds since bounds may be computed larger by Sprotty
        const parent = node.parent;
        const parentSize = parent && 'size' in parent ? (parent as any).size : undefined;
        const parentBounds = parent && 'bounds' in parent ? (parent as any).bounds : undefined;
        const parentWidth = parentSize?.width > 0 ? parentSize.width : (parentBounds?.width ?? 0);
        const width = Math.max(0, parentWidth > 0 ? parentWidth : node.bounds.width);
        // A name the server broke onto lines (header-name-lines.ts) makes the
        // header as tall as they need; the node was sized for it. Otherwise
        // the header's height from its bounds, or the standard one.
        const nameLabel = node.children.find((child): child is GLabel =>
            child instanceof GLabel && child.type.includes('name') && !child.type.includes('badge'));
        const nameLines = nameLabel ? nameLinesOf(nameLabel as any) : [];
        const height = nameLines.length > 1
            ? headerHeight(nameLines.length)
            : node.bounds.height > 0 ? node.bounds.height : 24;
        
        // Badges first: pills right-aligned in the header, in the producer's
        // order from the left, each at its text width plus padding. What they
        // take from the right is what the name is centred in; the server sized
        // the node for both, so the name's tail stays clear of them.
        const isBadge = (child: unknown): boolean => child instanceof GLabel && child.type.includes('badge');
        const badges = node.children.filter((child): child is GLabel => child instanceof GLabel && isBadge(child));
        const badgeChildren: VNode[] = [];
        const badgeHeight = 14;
        let right = width - 6;
        for (const badge of [...badges].reverse()) {
            const text = badge.text || '';
            const badgeWidth = Math.round(text.length * 5.6) + 10;
            const x = right - badgeWidth;
            const tone = (badge.cssClasses ?? []).find(cls => cls.startsWith('badge-tone-')) ?? 'badge-tone-neutral';
            badgeChildren.push(
                svg('g', { class: { 'header-badge': true, [tone]: true } },
                    svg('rect', {
                        attrs: { x, y: (height - badgeHeight) / 2, width: badgeWidth, height: badgeHeight, rx: 7, ry: 7 }
                    }),
                    svg('text', {
                        class: { 'header-badge-text': true },
                        attrs: { x: x + badgeWidth / 2, y: height / 2, 'text-anchor': 'middle', 'dominant-baseline': 'middle' }
                    }, text)
                )
            );
            right = x - 4;
        }
        const badgesWidth = badges.length > 0 ? width - 6 - right : 0;

        // Render labels centered horizontally within the header
        // Use text-anchor: middle and position at center X
        const centerX = (width - badgesWidth) / 2;
        const labelChildren: VNode[] = [];
        let labelY = height / 2; // Center vertically in header
        const labelSpacing = WorkflowDiagramConstants.HEADER_LINE_HEIGHT_PX; // Vertical spacing between lines

        // Count the lines first for proper vertical distribution: one per
        // label, the name's as many as it breaks onto.
        const labels = node.children.filter(child => child instanceof GLabel && !isBadge(child));
        const lineCount = labels.length + Math.max(0, nameLines.length - 1);
        if (labels.length > 0) {
            const totalLabelHeight = lineCount * labelSpacing;
            labelY = (height - totalLabelHeight) / 2 + labelSpacing / 2 + 4; // Start position
        }

        for (const child of node.children) {
            if (child instanceof GLabel && !isBadge(child)) {
                const rows = child === nameLabel && nameLines.length > 1 ? nameLines : undefined;
                const firstY = labelY;
                labelChildren.push(
                    svg('text', {
                        class: { 
                            'sprotty-label': true,
                            'header-label': true,
                            'label-name': child.type.includes('name'),
                            'label-type': child.type.includes('type'),
                            'label-badge': child.type.includes('badge')
                        },
                        attrs: {
                            x: centerX,
                            y: firstY,
                            'text-anchor': 'middle',
                            'dominant-baseline': 'middle'
                        }
                    }, ...(rows
                        ? rows.map((row, index) => svg('tspan', {
                            attrs: { x: centerX, y: firstY + index * labelSpacing, 'dominant-baseline': 'middle' }
                        }, row))
                        : [child.text || '']))
                );
                labelY += labelSpacing * (rows ? rows.length : 1);
            }
        }
        
        // Build CSS classes - include header-compartment and any additional classes from node
        const cssClasses: Record<string, boolean> = { 'header-compartment': true };
        if (node.cssClasses && Array.isArray(node.cssClasses)) {
            for (const cls of node.cssClasses) {
                cssClasses[cls] = true;
            }
        }

        return svg('g', {
            class: cssClasses,
            attrs: {
                transform: `translate(${node.position.x}, ${node.position.y})`
            }
        },
            // Header background with rounded TOP corners only (square bottom),
            // so it matches the node body's rounded top (rx:4) instead of a
            // square rect poking past the rounded outline. Same bounding box —
            // no effect on size, ports, connections, or layout.
            svg('path', {
                class: { 'header-background': true },
                attrs: {
                    d: this.headerBackgroundPath(width, height)
                }
            }),
            ...labelChildren,
            ...badgeChildren,
            // A node holding a graph of its own: a `+` at the header's start opens it.
            ...((parent as any)?.args?.[WorkflowDiagramMetadata.NODE_OPENABLE] === true
                ? [nodeOpenToggle(String((parent as any).id), false, String((parent as any).args?.[WorkflowDiagramMetadata.ENTITY_NAME] ?? ''),
                    6 + NODE_OPEN_TOGGLE_RADIUS_PX, height / 2, openTitleOf(parent))]
                : [])
        );
    }

    /**
     * SVG path for the header background: rounded TOP corners only (radius 4 to
     * match the node body's rx:4), square bottom so it butts cleanly against the
     * node body. Keeps the exact same w×h bounding box as the old rect.
     */
    protected headerBackgroundPath(width: number, height: number): string {
        const r = Math.max(0, Math.min(4, width / 2, height / 2));
        return `M 0,${height} V ${r} A ${r},${r} 0 0 1 ${r},0 H ${width - r} A ${r},${r} 0 0 1 ${width},${r} V ${height} Z`;
    }
}

type NodeAnnotations = Array<{ name?: string; arguments?: Array<{ name?: string; value?: string }> }>;

/**
 * The body every entity node is drawn as: the server-sized rounded rect, the
 * run ring while it executes, the family's icon or image at the centre, the
 * children (header, ports, badges) and the type footer. The three node views
 * differ only in the root classes they wear, which `rootClasses` names from
 * the node's family.
 */
function renderEntityNode(
    node: Readonly<WorkflowNode>,
    context: RenderingContext,
    rootClasses: (family: NodeFamilySpec | undefined) => Record<string, boolean>
): VNode {
    // Use server-provided size, not Sprotty-computed bounds
    const { width, height } = getNodeSize(node, NODE_WIDTH, NODE_HEIGHT);
    const cssClasses = Array.isArray((node as any).cssClasses) ? (node as any).cssClasses as string[] : [];
    // The run's state, under the outcome of the node's last firing (nodeRunState).
    const runState = nodeRunState({ args: (node as any).args, cssClasses });
    const isExecuting = runState.executing;
    const isFinished = runState.finished;
    const isErrored = runState.failed || cssClasses.includes('cal-node-graph-error');
    const isWarned = !isErrored && cssClasses.includes('cal-node-graph-warning');
    const isStopped = runState.stopped;

    // A node in a product's family wears its mark; a subgraph as an actor does.
    const defAnnotations = ((node as any).args?.[WorkflowDiagramMetadata.ENTITY_DEFINITION_ANNOTATIONS] as NodeAnnotations | undefined) ?? [];
    const family = resolveNodeFamily(defAnnotations, clientBehavior().nodeFamilies ?? []);
    // A member of a list: one row of a table (list-row-view.ts).
    const listRow = listRowOf(node as any);
    if (listRow) {
        return renderListRow(node as any, listRow, { width, height }, rootClasses(family), context);
    }
    // A node the producer draws as a symbol (a gate, a mux, a register): its
    // shape instead of the box, no family mark over it (symbol-views.ts).
    const symbol = (node as any).args?.[WorkflowDiagramMetadata.SYMBOL];
    if (SymbolGeometry.isKind(symbol)) {
        const args = (node as any).args ?? {};
        const operator = typeof args[WorkflowDiagramMetadata.SYMBOL_OPERATOR] === 'string' ? args[WorkflowDiagramMetadata.SYMBOL_OPERATOR] : undefined;
        const caption = typeof args[WorkflowDiagramMetadata.SYMBOL_CAPTION] === 'string' ? args[WorkflowDiagramMetadata.SYMBOL_CAPTION] : undefined;
        return svg('g', {
            class: {
                'workflow-node': true,
                ...rootClasses(family),
                'symbol-node': true,
                [`symbol-${symbol}`]: true,
                'cal-node-active': isExecuting,
                'cal-node-finished': isFinished,
                'cal-node-error': isErrored,
                'cal-node-stopped': isStopped,
                'cal-node-warning': isWarned,
                selected: node.selected,
                'hover': node.hoverFeedback
            },
            attrs: {
                transform: `translate(${node.position.x}, ${node.position.y})`
            }
        },
            ...renderNodeTitle(node as any, runState.word, runState.error),
            ...renderSymbolBody(symbol, { width, height }, symbolPinsOf(node.children ?? [], width), operator, caption),
            ...(isExecuting ? [renderRunRing(width, SymbolGeometry.bodyHeight(symbol, height, SymbolGeometry.isCaptioned(symbol, caption)))] : []),
            ...context.renderChildren(node)
        );
    }
    const { height: bodyHeight, footerLabel } = getNodeBody(node as any, { width, height });
    const lines = nodeLinesOf(node as any);
    const summary = nodeSummaryOf(node as any);
    const middle = nodeBodyOf(node as any);
    // Where the flow runs down, the rows of the ports' names: the inputs'
    // under the header, the outputs' under the lines.
    const portRows = nodePortRowsOf((node as any).args);
    // The body above the lines: where the family's mark is centred, under a
    // header as tall as the name's lines, or what the node says in its place.
    const linesBottom = bodyHeight - portRows.bottom;
    const openHeight = linesBottom - nodeLinesHeight(lines);
    const marked = summary.length === 0 && !middle;
    // A node that shows a picture shows it in the mark's place (node-picture-view.ts).
    const pictured = pictureRoomOf((node as any).args) !== undefined;
    const headerH = nodeHeaderHeight(node as any) + portRows.top;
    // Under a node whose outputs leave from its bottom edge, the type is at
    // its end, clear of the edges that leave from the middle.
    const footerAtEnd = portRows.bottom > 0;
    const footerLabelNode = footerLabel
        ? svg('text', {
            class: { 'type-footer-label': true },
            // Inline: the stock `text` rule centres every text.
            ...(footerAtEnd ? { style: { 'text-anchor': 'end' } } : {}),
            attrs: {
                x: footerAtEnd ? width - WorkflowDiagramConstants.NODE_LINE_PADDING_PX : width / 2,
                y: bodyHeight + WorkflowDiagramConstants.NODE_FOOTER_LABEL_GAP_PX,
                'text-anchor': footerAtEnd ? 'end' : 'middle',
                'dominant-baseline': 'hanging'
            }
        }, footerLabel)
        : undefined;
    return svg('g', {
        class: {
            'workflow-node': true,
            ...rootClasses(family),
            'cal-node-active': isExecuting,
            'cal-node-finished': isFinished,
            'cal-node-error': isErrored,
            'cal-node-stopped': isStopped,
            'cal-node-warning': isWarned,
            selected: node.selected,
            'hover': node.hoverFeedback
        },
        attrs: {
            transform: `translate(${node.position.x}, ${node.position.y})`
        }
    },
        ...renderNodeTitle(node as any, runState.word, runState.error),
        svg('rect', {
            class: { 'node-body': true },
            attrs: {
                x: 0, y: 0,
                width, height: bodyHeight,
                rx: 4, ry: 4
            }
        }),
        // Above the body so the travelling head is not painted over by it.
        ...(isExecuting ? [renderRunRing(width, bodyHeight)] : []),
        // The mark only where the body above the lines has room for it: a
        // node that is its header and its lines has none.
        ...(marked && !pictured && family?.icon && markFits(openHeight, headerH) ? [renderNodeCenterIcon(family, width, openHeight, headerH)] : []),
        ...(marked && !pictured && family?.image && markFits(openHeight, headerH) ? renderNodeCenterImage(family, width, openHeight, headerH) : []),
        ...renderNodePicture((node as any).args),
        ...renderNodeBody(middle, width),
        ...renderNodeSummary(summary, openHeight),
        ...renderNodeLines(lines, width, linesBottom, portRows.bottom === 0),
        ...context.renderChildren(node),
        ...(footerLabelNode ? [footerLabelNode] : [])
    );
}

/** An actor: the node body and its port labels (drawn from the node, not the port, against SVG clipping). */
@injectable()
export class ActorNodeView extends ShapeView {
    override render(node: Readonly<ActorNode>, context: RenderingContext, _args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        return renderEntityNode(node, context, () => ({ 'actor-node': true }));
    }
}

/** An external actor: as an actor, with the family it belongs to as a class of its own. */
@injectable()
export class ExternalActorNodeView extends ShapeView {
    override render(node: Readonly<WorkflowNode>, context: RenderingContext, _args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        return renderEntityNode(node, context, family => ({
            'external-actor-node': true,
            'external-actor-default': !family,
            ...(family ? { [`external-actor-${family.id ?? family.annotation}`]: true } : {})
        }));
    }
}

/** A network (subgraph) instance: as an actor. */
@injectable()
export class NetworkNodeView extends ShapeView {
    override render(node: Readonly<NetworkNode>, context: RenderingContext, _args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        return renderEntityNode(node, context, () => ({ 'network-node': true }));
    }
}

/**
 * Boundary input port node (left margin) - network's input exposed to internal entities
 * Styled as a terminal connector shape with port name centered
 */
/** Whether the producer marked the connection as carrying data both ways (`edge-role-bidirectional`). */
function isBidirectionalEdge(edge: Readonly<SEdgeImpl>): boolean {
    const classes = (edge as { cssClasses?: unknown }).cssClasses;
    return Array.isArray(classes) && classes.includes('edge-role-bidirectional');
}

/** Whether an edge terminates on a boundary port, whose glyph is already an arrow. */
function endsAtBoundaryPort(edge: Readonly<SEdgeImpl>): boolean {
    // A piece of an edge split at a group's frame: the edge carries on past
    // the frame, so the arrowhead belongs to the last piece only.
    // An edge that ends at the group itself goes no further: it has its arrowhead.
    const target = (edge as any).target;
    if (target?.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY) {
        return target.args?.[WorkflowDiagramMetadata.GROUP_END] !== true;
    }
    let element: any = (edge as any).target;
    while (element) {
        if (isBoundaryNodeType(element.type)) {
            return true;
        }
        element = element.parent;
    }
    return false;
}

/** Whether the server placed this boundary node in the margin opposite its direction (`cal:boundarySide`). */
function boundaryMirrored(node: unknown, isInput: boolean): boolean {
    const margin = normalizePortSide((node as { args?: Record<string, unknown> })?.args?.[WorkflowDiagramMetadata.BOUNDARY_SIDE]);
    return margin !== undefined && margin !== (isInput ? 'WEST' : 'EAST');
}

/** Which side of its node a port sits on, as the server placed it: `cal:portSide`, else its direction. */
function portSideOf(port: unknown, fallbackEast: boolean): 'WEST' | 'EAST' {
    return normalizePortSide((port as { args?: Record<string, unknown> })?.args?.[WorkflowDiagramMetadata.PORT_SIDE])
        ?? (fallbackEast ? 'EAST' : 'WEST');
}

/** The top or the bottom edge, for a port of a node whose flow runs down (`cal:portSide`); else nothing. */
function verticalSideOf(port: unknown): 'NORTH' | 'SOUTH' | undefined {
    return verticalPortSide((port as { args?: Record<string, unknown> })?.args?.[WorkflowDiagramMetadata.PORT_SIDE]);
}

/**
 * The square a press on a port lands in, inward from the edge the port sits
 * on, so that an edge's end is not drawn away from the dot.
 */
function portHitArea(port: unknown, width: number, height: number, size: number, fallbackEast: boolean): { x: number; y: number } {
    const vertical = verticalSideOf(port);
    if (vertical) {
        return { x: (width - size) / 2, y: vertical === 'SOUTH' ? height - size : 0 };
    }
    return { x: portSideOf(port, fallbackEast) === 'EAST' ? width - size : 0, y: (height - size) / 2 };
}

/** A boundary node that stands for a bundle of the unit's ports: its port and bus args. */
interface BoundaryBus {
    portId: string;
    group: string;
    args: Record<string, unknown> | undefined;
}

function boundaryBus(node: unknown): BoundaryBus | undefined {
    const args = (node as { args?: Record<string, unknown> })?.args;
    const group = args?.[WorkflowDiagramMetadata.PORT_BUS_GROUP];
    if (typeof group !== 'string') {
        return undefined;
    }
    const port = ((node as { children?: Array<{ id: string; type?: string }> })?.children ?? [])
        .find(child => typeof child.type === 'string' && child.type.startsWith('port'));
    return port ? { portId: port.id, group, args } : undefined;
}

/** One of a boundary node's own text values, from the args the server set. */
function boundaryText(node: unknown, key: string): string {
    const value = (node as { args?: Record<string, unknown> })?.args?.[key];
    return typeof value === 'string' ? value : '';
}

/**
 * A boundary port, drawn on the wire's axis: glyph, name and type as one object.
 *
 * An input is a bare arrow pointing into the diagram; an output is an arrow
 * that stops against a bar, the way a terminal is drawn on a schematic.
 *
 * The hit target is deliberately far larger than the arrow, and deliberately
 * only as tall as one row: an 8px arrow cannot be grabbed reliably, and
 * including the type line would move the drag target whenever the type is
 * hidden at low zoom. It also carries selection now that there is no body to
 * outline.
 *
 * The x it is built at must agree with where the SERVER placed the port, or the
 * wire misses the arrow — both read `BoundaryPortGeometry` for exactly that
 * reason.
 */
function boundaryPort(
    isInput: boolean,
    nodeWidth: number,
    name: string,
    type: string,
    mirrored = false,
    bus?: BoundaryBus
): VNode[] {
    const G = BoundaryPortGeometry;
    const axis = G.AXIS_Y_PX;
    const arrow = isInput ? G.SOURCE_ARROW : G.SINK_ARROW;
    // Inputs occupy the node's right edge, outputs its left — unless the
    // producer placed the node in the other margin with its bundle
    // (`cal:boundarySide`), when everything mirrors: the glyph takes the
    // other edge and points the other way, the text runs out the other side.
    // The shape (bare arrow or arrow and bar) still says input or output.
    const glyphEast = isInput !== mirrored;
    const pointsEast = !mirrored;
    const glyphX = glyphEast ? nodeWidth - G.glyphWidth(isInput) : 0;
    const top = axis - arrow.height / 2;
    const tipX = pointsEast ? glyphX + arrow.width : glyphX;
    const baseX = pointsEast ? glyphX : glyphX + arrow.width;
    // A bus carries its toggle between the arrow and the name, which moves out
    // by the toggle's width and the gap a port keeps from its label.
    const toggleSpan = bus ? 2 * WorkflowDiagramConstants.PORT_BUS_DOT_RADIUS_PX + WorkflowDiagramConstants.PORT_LABEL_GAP_PX : 0;
    const glyphTextX = glyphEast ? nodeWidth - G.textOffset(isInput) : G.textOffset(isInput);
    const textX = glyphEast ? glyphTextX - toggleSpan : glyphTextX + toggleSpan;
    const anchor = glyphEast ? 'end' : 'start';

    // How far the text reaches, from the glyph outward. Approximate by design —
    // see approximateTextWidth; it sizes these rectangles and nothing else.
    const nameReach = G.approximateTextWidth(name, G.NAME_FONT_PX) + toggleSpan;
    const textReach = Math.max(nameReach, G.approximateTextWidth(type, G.TYPE_FONT_PX) + toggleSpan);
    const spanFrom = (reach: number): { x: number; width: number } => glyphEast
        ? { x: glyphTextX - reach, width: reach + G.textOffset(isInput) }
        : { x: 0, width: G.textOffset(isInput) + reach };

    // Two rectangles, because clicking and highlighting are not the same extent
    // — the diagram already draws that distinction and the port was not.
    // Clicking the type selects its port, exactly as clicking a node's type
    // caption selects the node; but a node's hover tints only its body, leaving
    // the caption outside, so a port highlights only its glyph and name.
    const hit = spanFrom(textReach);
    const highlight = { ...spanFrom(nameReach), height: G.NAME_LINE_HEIGHT_PX };

    const parts: VNode[] = [
        // The whole row is the grab target, so the name belongs to the port
        // rather than sitting beside it — see HIT_HEIGHT_PX. First in the list
        // so it paints behind the glyph and the text.
        //
        // Sized to the text rather than to the node box. The box is a fixed 120
        // so that the glyph columns line up, which has nothing to do with how
        // wide any particular port reads: using it made a short name leave dead
        // clickable space beside it, while a long one overflowed the box and
        // stopped being clickable at exactly the point it became visible.
        svg('rect', {
            class: { 'boundary-hit': true },
            attrs: { x: hit.x, y: 0, width: hit.width, height: G.HIT_HEIGHT_PX }
        }),
        svg('rect', {
            class: { 'boundary-highlight': true },
            attrs: { x: highlight.x, y: 0, width: highlight.width, height: highlight.height }
        }),
        // Both arrows point the way the data flows: into the diagram for an
        // input, into the bar for an output.
        svg('path', {
            class: { 'boundary-glyph': true },
            attrs: { d: `M ${baseX} ${top} L ${tipX} ${axis} L ${baseX} ${top + arrow.height} Z` }
        })
    ];
    if (!isInput) {
        parts.push(svg('rect', {
            class: { 'boundary-glyph': true, 'boundary-glyph-bar': true },
            attrs: {
                x: pointsEast ? tipX : tipX - G.SINK_BAR.width,
                y: axis - G.SINK_BAR.height / 2,
                width: G.SINK_BAR.width,
                height: G.SINK_BAR.height
            }
        }));
    }

    // The name belongs to the symbol, not beside it. It used to be a child
    // label element positioned by its own view, which is what made it drift off
    // the glyph — an element with no layout feature still carries a stale
    // position, and anything that reads it moves the text. Drawn here it cannot
    // disagree with the arrow it labels.
    if (bus) {
        const r = WorkflowDiagramConstants.PORT_BUS_DOT_RADIUS_PX;
        parts.push(busToggle(bus.portId, bus.group, bus.args, glyphEast ? glyphTextX - r : glyphTextX + r, axis));
    }
    parts.push(svg('text', {
        class: { 'boundary-name': true },
        // As an inline style, NOT only as an attribute. A presentation attribute
        // loses to any stylesheet rule, and upstream GLSP/Sprotty styles set
        // `text-anchor: middle` — which is why the name kept rendering centred
        // on its own glyph however the attribute was set. The port labels below
        // hit this years ago and say so; this is the same fix.
        style: { 'text-anchor': anchor },
        attrs: { x: textX, y: axis, 'text-anchor': anchor, 'dominant-baseline': 'middle' }
    }, name));

    // The type reuses the nodes' own footer treatment, so a port's type reads
    // exactly like an entity's does rather than inventing a second convention.
    if (type) {
        parts.push(svg('text', {
            class: { 'type-footer-label': true, 'boundary-type': true },
            style: { 'text-anchor': anchor },
            attrs: { x: textX, y: G.TYPE_Y_PX, 'text-anchor': anchor, 'dominant-baseline': 'middle' }
        }, type));
    }
    return parts;
}

@injectable()
export class BoundaryInputNodeView extends ShapeView {
    override render(node: Readonly<BoundaryInputNode>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }

        // Use server-provided size, not Sprotty-computed bounds
        const { width } = getNodeSize(node, BOUNDARY_NODE_WIDTH, BOUNDARY_NODE_HEIGHT);

        return svg('g', {
            class: {
                'boundary-node': true,
                'boundary-input': true,
                selected: node.selected,
                'hover': node.hoverFeedback
            },
            attrs: {
                transform: `translate(${node.position.x}, ${node.position.y})`
            }
        },
            ...renderNodeTitle(node as any),
            // No body: the symbol on the axis IS the port — glyph, name and
            // type together, drawn as one thing.
            ...boundaryPort(true, width, boundaryText(node, WorkflowDiagramMetadata.PORT_NAME),
                boundaryText(node, WorkflowDiagramMetadata.PORT_TYPE), boundaryMirrored(node, true), boundaryBus(node)),
            // The port element (an anchor only) and the label elements, which
            // render nothing — see WorkflowLabelView.
            ...context.renderChildren(node)
        );
    }
}

/**
 * Boundary output port node (right margin) - network's output receiving from internal entities
 * Styled as a terminal connector shape with port name centered
 */
@injectable()
export class BoundaryOutputNodeView extends ShapeView {
    override render(node: Readonly<BoundaryOutputNode>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }

        // Use server-provided size, not Sprotty-computed bounds
        const { width } = getNodeSize(node, BOUNDARY_NODE_WIDTH, BOUNDARY_NODE_HEIGHT);

        return svg('g', {
            class: {
                'boundary-node': true,
                'boundary-output': true,
                selected: node.selected,
                'hover': node.hoverFeedback
            },
            attrs: {
                transform: `translate(${node.position.x}, ${node.position.y})`
            }
        },
            ...renderNodeTitle(node as any),
            // No body — see the input view above.
            ...boundaryPort(false, width, boundaryText(node, WorkflowDiagramMetadata.PORT_NAME),
                boundaryText(node, WorkflowDiagramMetadata.PORT_TYPE), boundaryMirrored(node, false), boundaryBus(node)),
            ...context.renderChildren(node)
        );
    }
}

/**
 * The toggle of a bus: a dot with `+` while the bundle is closed and `−` while
 * it is open, drawn as lines so it needs no font. Pressing it opens or closes
 * the bundle (port-bus-toggle.ts). An instance's bus port is one; a bundle of
 * the unit's ports carries one between its arrow and its name.
 */
function busToggle(
    portId: string,
    group: string,
    args: Record<string, unknown> | undefined,
    cx: number,
    cy: number,
    shapeClasses: Record<string, boolean> = {}
): VNode {
    const r = WorkflowDiagramConstants.PORT_BUS_DOT_RADIUS_PX;
    const arm = r - 2.5;
    const expanded = args?.[WorkflowDiagramMetadata.PORT_BUS_EXPANDED] === true;
    const members = args?.[WorkflowDiagramMetadata.PORT_BUS_MEMBERS];
    const count = typeof members === 'number' ? `${members} ports` : 'its ports';
    const title = expanded ? `Draw ${group} as one port` : `Show ${count} of ${group}`;
    return svg('g', {
        class: { 'port-bus-toggle': true, expanded },
        attrs: { [PORT_BUS_TOGGLE_ATTR]: portId }
    },
        svg('title', {}, title),
        svg('circle', { class: { ...shapeClasses, 'port-bus-dot': true }, attrs: { cx, cy, r } }),
        svg('line', { class: { 'port-bus-toggle-mark': true }, attrs: { x1: cx - arm, y1: cy, x2: cx + arm, y2: cy } }),
        ...(expanded
            ? []
            : [svg('line', { class: { 'port-bus-toggle-mark': true }, attrs: { x1: cx, y1: cy - arm, x2: cx, y2: cy + arm } })])
    );
}

/**
 * A port's dot: a circle across the port's box, which the server centres on
 * the node's border, so the dot sits on the border and its rim on the port's
 * anchor. A bus port's box is its larger dot; the toggle is inside, `+` while
 * the bundle is closed and `−` while it is open, drawn as lines so it needs
 * no font; pressing it opens or closes the bundle (port-bus-toggle.ts).
 */
function portDot(port: any, width: number, height: number, shapeClasses: Record<string, boolean>): VNode {
    const cx = width / 2;
    const cy = height / 2;
    const group = port?.args?.[WorkflowDiagramMetadata.PORT_BUS_GROUP] as string | undefined;
    if (typeof group !== 'string') {
        return svg('circle', { class: shapeClasses, attrs: { cx, cy, r: Math.max(width, height) / 2 } });
    }
    return busToggle(String(port?.id ?? ''), group, port?.args, cx, cy, shapeClasses);
}

/**
 * Whether a port is a pin of an `if`'s or a loop's frame, drawn as a
 * container's pin is: the container's dot, at its size, on the border.
 */
function isFramePin(port: any): boolean {
    return Array.isArray(port?.cssClasses) && port.cssClasses.includes(WorkflowDiagramCss.GROUP_FRAME_PIN);
}

/** A frame's pin's dot, as `GroupBoundaryPortView` draws a container's, centred on the port's box. */
function framePinDot(width: number, height: number): VNode {
    const size = WorkflowDiagramConstants.GROUP_BOUNDARY_PORT_SIZE_PX;
    return svg('circle', {
        class: { 'group-boundary-dot': true },
        attrs: { cx: width / 2, cy: height / 2, r: size / 2 - 1 }
    });
}

/** The classes a frame's pin wears besides a port's: a container's pin's. */
function framePinClasses(port: any): Record<string, boolean> {
    return isFramePin(port) ? { [WorkflowDiagramCss.GROUP_BOUNDARY_PORT]: true, [WorkflowDiagramCss.GROUP_FRAME_PIN]: true } : {};
}

/**
 * Input port view (left side of node)
 * Port position is managed by ELK layout.
 */
@injectable()
export class WorkflowInputPortView extends ShapeView {
    override render(port: Readonly<WorkflowInputPort>, context: RenderingContext, args?: IViewArgs): VNode {
        const portWidth = port.size?.width ?? WorkflowDiagramConstants.PORT_WIDTH_PX;
        const portHeight = port.size?.height ?? WorkflowDiagramConstants.PORT_HEIGHT_PX;
        const cornerRadius = 1;
        const isArray = port.multiplicity !== undefined && port.multiplicity > 1;

        // Non-visual hit target to make connecting reliable without changing visible port size.
        const hitSize = Math.max(14, portWidth, portHeight);
        // IMPORTANT: Do not expand the hit area past the node boundary.
        // If the hit target extends outward, edge anchoring can use the larger bounds,
        // which makes connections (and thus labels) look "far" from the visible port.
        // For input ports (left side), expand inward (to the right) — or to the
        // left when the producer placed this input on the east side with its bundle.
        const { x: hitX, y: hitY } = portHitArea(port, portWidth, portHeight, hitSize, false);
        
        const children: VNode[] = [
            svg('rect', {
                class: { 'port-hit-area': true },
                attrs: {
                    x: hitX,
                    y: hitY,
                    width: hitSize,
                    height: hitSize,
                    rx: cornerRadius,
                    ry: cornerRadius,
                    'pointer-events': 'all'
                }
            }),
            isFramePin(port) ? framePinDot(portWidth, portHeight) : portDot(port, portWidth, portHeight, { 'port-shape': true, 'array-port': isArray })
        ];

        // Multiplicity badge (for array ports)
        if (isArray) {
            children.push(svg('text', {
                class: { 'multiplicity-badge': true },
                attrs: {
                    x: -4,
                    y: portHeight + 8,
                    'text-anchor': 'end',
                    'font-size': '8px'
                }
            }, `[${port.multiplicity}]`));
        }

        return svg('g', {
            class: {
                'workflow-port': true,
                'input-port': true,
                'cal-port-control': (port as any).args?.['wf:portRole'] === 'control',
                ...framePinClasses(port),
                selected: port.selected,
                'hover': port.hoverFeedback,
                'unresolved': port.hasUnresolvedGenerics
            },
            attrs: {
                transform: `translate(${port.position.x}, ${port.position.y})`,
                'data-cal-port-id': port.id,
                'data-cal-port-direction': 'input'
            }
        },
            // The hit area under everything else: a bus port's dot carries its
            // toggle and must take the press.
            ...children,
            ...context.renderChildren(port)
        );
    }
}

/**
 * Output port view (right side of node)
 * Port position is managed by ELK layout.
 */
@injectable()
export class WorkflowOutputPortView extends ShapeView {
    override render(port: Readonly<WorkflowOutputPort>, context: RenderingContext, args?: IViewArgs): VNode {
        const portWidth = port.size?.width ?? WorkflowDiagramConstants.PORT_WIDTH_PX;
        const portHeight = port.size?.height ?? WorkflowDiagramConstants.PORT_HEIGHT_PX;
        const cornerRadius = 1;
        const isArray = port.multiplicity !== undefined && port.multiplicity > 1;

        // Non-visual hit target to make connecting reliable without changing visible port size.
        const hitSize = Math.max(14, portWidth, portHeight);
        // For output ports (right side), expand inward (to the left) so the hit area right edge
        // matches the visible port right edge — or to the right when the producer placed
        // this output on the west side with its bundle.
        const { x: hitX, y: hitY } = portHitArea(port, portWidth, portHeight, hitSize, true);
        
        const children: VNode[] = [
            svg('rect', {
                class: { 'port-hit-area': true },
                attrs: {
                    x: hitX,
                    y: hitY,
                    width: hitSize,
                    height: hitSize,
                    rx: cornerRadius,
                    ry: cornerRadius,
                    'pointer-events': 'all'
                }
            }),
            isFramePin(port) ? framePinDot(portWidth, portHeight) : portDot(port, portWidth, portHeight, { 'port-shape': true, 'output': true, 'array-port': isArray })
        ];

        // Multiplicity badge
        if (isArray) {
            children.push(svg('text', {
                class: { 'multiplicity-badge': true },
                attrs: {
                    x: portWidth + 8,
                    y: portHeight + 8,
                    'text-anchor': 'start',
                    'font-size': '8px'
                }
            }, `[${port.multiplicity}]`));
        }

        return svg('g', {
            class: {
                'workflow-port': true,
                'output-port': true,
                'cal-port-control': (port as any).args?.['wf:portRole'] === 'control',
                ...framePinClasses(port),
                selected: port.selected,
                'hover': port.hoverFeedback,
                'unresolved': port.hasUnresolvedGenerics
            },
            attrs: {
                transform: `translate(${port.position.x}, ${port.position.y})`,
                'data-cal-port-id': port.id,
                'data-cal-port-direction': 'output'
            }
        },
            // The hit area under everything else, as for an input.
            ...children,
            ...context.renderChildren(port)
        );
    }
}

/** How far outside the canvas a route still counts as in sight, in canvas pixels. */
export const ROUTE_IN_VIEW_MARGIN_PX = 48;

/**
 * Whether any of a route is on the canvas: its box, carried up through the
 * edge's ancestors to the canvas (the root's step applies the scroll and the
 * zoom), against the canvas's own and a margin round it: a wire is more than
 * its route (its stroke, its arrowhead, the caption beside it), and those of
 * a wire a few pixels out would vanish while still in sight. A new root not
 * measured yet is held against the canvas the root before it was drawn on
 * (`canvasInSight`). Yes whenever it cannot be said (the hidden render, no
 * canvas measured yet), so nothing is ever left out for want of knowing.
 */
export function routeInView(
    edge: unknown,
    route: ReadonlyArray<{ x: number; y: number }>,
    context: { targetKind?: string } | undefined
): boolean {
    if (context?.targetKind === 'hidden' || route.length === 0) {
        return true;
    }
    const canvas = canvasInSight((edge as { root?: unknown }).root);
    if (!canvas) {
        return true;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of route) {
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) {
        return true;
    }
    const box = boxOnCanvas({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, (edge as { parent?: unknown }).parent);
    const margin = ROUTE_IN_VIEW_MARGIN_PX;
    return box.x <= canvas.width + margin && box.x + box.width >= -margin
        && box.y <= canvas.height + margin && box.y + box.height >= -margin;
}

/**
 * Edge view - orthogonal routing with arrows
 */
@injectable()
export class WorkflowEdgeView extends PolylineEdgeView {
    protected formatViewerLastTokenForTooltip(value: unknown): string | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof value === 'string') {
            return value;
        }
        if (Array.isArray(value)) {
            const last = value.length > 0 ? value[value.length - 1] : undefined;
            if (typeof last === 'string') {
                return last;
            }
        }
        try {
            const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
            return text.length > 500 ? `${text.slice(0, 500)}…` : text;
        } catch {
            return String(value);
        }
    }

    protected shouldDebugEdgePoints(): boolean {
        return (globalThis as any)?.WORKFLOW_DEBUG_EDGE_POINTS === true;
    }

    protected renderDebugPoints(
        points: Array<{ x: number; y: number }>,
        className: string,
        r: number,
        fill: string,
        stroke: string
    ): VNode[] {
        const out: VNode[] = [];
        for (const p of points) {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
                continue;
            }
            out.push(svg('circle', {
                class: { [className]: true },
                attrs: {
                    cx: p.x,
                    cy: p.y,
                    r,
                    // `.sprotty-edge` sets `fill: none` on the parent <g>, which SVG inherits.
                    // Set explicit colors so the debug overlay is actually visible.
                    fill,
                    stroke,
                    'stroke-width': 0.8
                }
            }));
        }
        return out;
    }
    protected isRoutingHandleEditActive(edge: SEdgeImpl): boolean {
        const children = (edge as any).children as Array<any> | undefined;
        if (!children || children.length === 0) {
            return false;
        }
        // Different GLSP client builds expose slightly different flags during interaction.
        // We keep this conservative: only treat it as "active" when a handle is being
        // interacted with (drag/hover/selection).
        return children.some(child => {
            if (!child) {
                return false;
            }
            return child.editMode === true
                || child.dragging === true
                || child.selected === true
                || child.hoverFeedback === true
                || child.hover === true
                || (Array.isArray(child.cssClasses) && (child.cssClasses.includes('mouseover') || child.cssClasses.includes('selected')));
        });
    }

    protected dedupeSegments(segments: { x: number; y: number }[], eps: number = 0.001): { x: number; y: number }[] {
        if (segments.length <= 1) {
            return segments;
        }
        const eq = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
            Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps;
        const result: { x: number; y: number }[] = [];
        for (const p of segments) {
            if (result.length === 0 || !eq(result[result.length - 1], p)) {
                result.push(p);
            }
        }
        return result;
    }

    protected offsetPointAlongSegment(
        from: { x: number; y: number },
        to: { x: number; y: number },
        alongPx: number,
        perpPx: number
    ): { x: number; y: number } {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        // Perpendicular (left-hand)
        const px = -uy;
        const py = ux;
        return {
            x: from.x + ux * alongPx + px * perpPx,
            y: from.y + uy * alongPx + py * perpPx
        };
    }

    protected computeVisualRoute(
        edge: SEdgeImpl,
        segments: { x: number; y: number }[]
    ): { computedSegments: { x: number; y: number }[]; handleEditActive: boolean } {
        const handleEditActive = this.isRoutingHandleEditActive(edge);
        
        let computedSegments = segments;

        // Clear any previous render-frame fallback flags so selection/deselection
        // cannot “stick” a dashed fallback style.
        delete (edge as any)._isFallingBack;
        delete (edge as any)._debugReason;

        // Drag preview and final routes are both computed server-side by ELK.
        // The client renders server-provided segments without local rerouting.

        // "Start from scratch": do not rewrite endpoints, do not do client-side ELK preview,
        // and do not freeze/cache routes. Just render what the model provides.
        return { computedSegments, handleEditActive };
    }

    protected fallbackRouteFromEndpoints(edge: Readonly<SEdgeImpl>): { x: number; y: number }[] | undefined {
        const root: any = (edge as any).root;
        const index: any = root?.index;
        const sourceId: string | undefined = (edge as any).sourceId;
        const targetId: string | undefined = (edge as any).targetId;
        if (!index || typeof sourceId !== 'string' || typeof targetId !== 'string') {
            return undefined;
        }

        const getById = (id: string): any | undefined =>
            (typeof index.getById === 'function' ? index.getById(id) : undefined)
            ?? (typeof index.get === 'function' ? index.get(id) : undefined);

        const sourceEl = getById(sourceId);
        const targetEl = getById(targetId);
        if (!sourceEl || !targetEl) {
            return undefined;
        }

        // Use centers if bounds/size exist; fall back to absolute position.
        const a = (sourceEl.size || sourceEl.bounds) ? centerOfRect(sourceEl) : absPos(sourceEl);
        const b = (targetEl.size || targetEl.bounds) ? centerOfRect(targetEl) : absPos(targetEl);

        if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
            return undefined;
        }
        return [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    }

    override render(edge: Readonly<SEdgeImpl>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        // Two tiers. The server's polyline is authoritative: computed with the
        // whole graph in view and persisted, so it wins whenever it exists.
        //
        // The exception is an edge attached to a node being dragged right now.
        // Its stored route was computed for where that node used to be, so
        // drawing it leaves the edge lagging the cursor — which is what produced
        // the straight port-to-port diagonals during a drag. For those edges the
        // live client router takes over until the drag settles and the server's
        // route arrives.
        //
        // Handing over is safe because both tiers run libavoid over the same
        // anchors (@dialogram/shared portAnchor), so the two agree and the swap
        // is not visible. That shared geometry is what made this possible: the
        // client router previously computed anchors differently, which is why
        // this code used to bypass the router registry entirely.
        // An edge of a node being dragged is not drawn until a route for the
        // node's new place arrives (see `isEdgeHiddenForDrag`).
        if (isEdgeHiddenForDrag(rootOfEdge(edge), edge as any)) {
            return svg('g', { class: { 'workflow-edge': true, 'edge-hidden-for-drag': true } });
        }
        const serverRoute = (edge as any).routingPoints as { x: number; y: number }[] | undefined;
        const hasServerRoute = Array.isArray(serverRoute) && serverRoute.length >= 2;
        // The live router stands in only while the stored route is stale: a
        // route that reaches the ports where they are now is the server's
        // answer for the drop, and drawing it at once saves the swap.
        const liveRouted = isIncidentEdgeInActiveDrag(rootOfEdge(edge), String((edge as any).id))
            && !routeReachesPorts(rootOfEdge(edge), edge as any);
        const route = hasServerRoute && !liveRouted
            ? serverRoute
            : ((this.edgeRouterRegistry?.route(edge as any, args) as any) ?? serverRoute ?? []);

        // Some intermediate interaction states can temporarily report an empty/invalid route.
        // Never drop the edge completely; fall back to a simple source->target line.
        const safeRoute = Array.isArray(route) && route.length >= 2
            ? route
            : this.fallbackRouteFromEndpoints(edge) ?? [];

        if (!Array.isArray(safeRoute) || safeRoute.length < 2) {
            return svg('g', {});
        }

        // A wire wholly outside the viewport is not drawn, as a node outside
        // it is not: of a diagram's thousands of wires most are out of sight,
        // and every pan and zoom draws the model again. The hidden render,
        // which measures, draws every one. An export of the diagram on
        // screen (svg-export.ts copies the SVG that is drawn) holds the wires
        // in sight, as it holds the nodes in sight and no others.
        if (!routeInView(edge, safeRoute, context)) {
            return undefined;
        }

        const visualRouteState = this.computeVisualRoute(edge as any, safeRoute as any);
        const trimmedSegments = hasServerRoute
            ? (visualRouteState.computedSegments as any)
            : this.trimRouteToPortBounds(edge as any, visualRouteState.computedSegments as any);

        const debug = this.shouldDebugEdgePoints();
        // Use model bendpoints unless we're falling back due to drag - then they are stale/ghosts.
        const showModelBendpoints = !(edge as any)._isFallingBack;
        const modelBendpoints = showModelBendpoints 
            ? ((edge as any).routingPoints as Array<{ x: number; y: number }> | undefined)
            : undefined;
            
        const debugNodes: VNode[] = debug
            ? [
                // Full route points (blue, small)
                ...this.renderDebugPoints(trimmedSegments as any, 'cal-debug-route-point', 2.6, '#00b3ff', '#003a55'),
                // Model bendpoints only (red, slightly larger)
                ...this.renderDebugPoints(Array.isArray(modelBendpoints) ? modelBendpoints : [], 'cal-debug-bendpoint', 3.2, '#ff2d55', '#5a0011')
            ]
            : [];

        return svg('g', {
            class: {
                'sprotty-edge': true,
                'mouseover': lineIsHovered(edge),
                // On a loop and drawn against the flow (feedback-direction.ts); the
                // server's class, on a declared edge or a self-loop, is the model's.
                ...(isDrawnBackwards(rootOfEdge(edge), edge as any) ? { [WorkflowDiagramCss.EDGE_FEEDBACK]: true } : {})
            }
        },
            this.renderLine(edge as any, trimmedSegments as any, context),
            ...frameCrossings(edge, trimmedSegments),
            ...debugNodes,
            ...context.renderChildren(edge as any, { route: trimmedSegments })
        );
    }

    protected override renderLine(edge: SEdgeImpl, segments: { x: number; y: number }[], context: RenderingContext): VNode {
        // `segments` must already represent the route we want to render (computed in `render()`).
        // Do NOT recompute routing/snap/translation here; doing so causes the edge to “switch”
        // shape during dragging because it gets adjusted twice per frame.
        if (segments.length < 2) {
            return svg('g', {});
        }

        const isSelected = (edge as any).selected === true;
        const handleEditActive = this.isRoutingHandleEditActive(edge);
        const routeRef = segments;
        const first = segments[0];
        const last = segments[segments.length - 1];
        const cache = (edge as any)._workflowEdgeRenderCache as {
            routeRef?: { x: number; y: number }[];
            routeLen?: number;
            firstX?: number;
            firstY?: number;
            lastX?: number;
            lastY?: number;
            isSelected?: boolean;
            handleEditActive?: boolean;
            normalizedSegments?: { x: number; y: number }[];
            isComputedOrthogonal?: boolean;
            path?: string;
            drawnLength?: number;
        } | undefined;

        const canReuseCache = !!cache
            && cache.routeRef === routeRef
            && cache.routeLen === routeRef.length
            && cache.firstX === first?.x
            && cache.firstY === first?.y
            && cache.lastX === last?.x
            && cache.lastY === last?.y
            && cache.isSelected === isSelected
            && cache.handleEditActive === handleEditActive
            && Array.isArray(cache.normalizedSegments)
            && typeof cache.path === 'string'
            && typeof cache.isComputedOrthogonal === 'boolean'
            && typeof cache.drawnLength === 'number';

        const normalizedSegments = canReuseCache
            ? (cache!.normalizedSegments as { x: number; y: number }[])
            : ((isSelected || handleEditActive)
                ? this.dedupeSegments(segments)
                : this.normalizePathSegments(segments));

        const isComputedOrthogonal = canReuseCache
            ? (cache!.isComputedOrthogonal as boolean)
            : this.isOrthogonal(segments);

        const cornerRadius = (isSelected || handleEditActive) ? 0 : (isComputedOrthogonal ? 8 : 6);
        const path = canReuseCache
            ? (cache!.path as string)
            : this.buildPath(normalizedSegments, cornerRadius);
        const drawnLength = canReuseCache
            ? (cache!.drawnLength as number)
            : drawnRouteLength(normalizedSegments, cornerRadius);

        if (!canReuseCache) {
            (edge as any)._workflowEdgeRenderCache = {
                routeRef,
                routeLen: routeRef.length,
                firstX: first?.x,
                firstY: first?.y,
                lastX: last?.x,
                lastY: last?.y,
                isSelected,
                handleEditActive,
                normalizedSegments,
                isComputedOrthogonal,
                path,
                drawnLength
            };
        }
        
        const workflowEdge = edge as WorkflowEdge;
        const edgeArgs = (edge as any).args as Record<string, unknown> | undefined;
        // Whether anything is written on the wire. A product whose wires are
        // many and whose ports already say what they carry turns it off: the
        // line alone, with the tooltip still there on hover.
        const captions = clientBehavior().edgeCaptions !== false;
        // 'once': the carried label is written by one edge of each bundle
        // that leaves or reaches a port together (edge-caption-sharing.ts).
        const sharedCaption = clientBehavior().edgeCaptions === 'once' && captionIsShared(edge);
        const structureBranch = (edgeArgs?.[WorkflowDiagramMetadata.STRUCTURE_BRANCH] as string | undefined) ?? undefined;
        const structureCondition = (edgeArgs?.[WorkflowDiagramMetadata.STRUCTURE_CONDITION] as string | undefined) ?? undefined;
        const structureForeach = (edgeArgs?.[WorkflowDiagramMetadata.STRUCTURE_FOREACH] as string | undefined) ?? undefined;

        const viewerLastToken = edgeArgs?.[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN];
        const viewerLastTokenText = this.formatViewerLastTokenForTooltip(viewerLastToken);
        const queueSizeRaw = edgeArgs?.[WorkflowDiagramMetadata.QUEUE_SIZE];
        const queueSize = typeof queueSizeRaw === 'number' && Number.isFinite(queueSizeRaw) ? Math.max(0, Math.trunc(queueSizeRaw)) : undefined;
        // What this connection carries, when the producer says: its label,
        // else its width (one caption, not two; see carriedTextOf).
        const carriedText = carriedTextOf(edgeArgs);
        // Written on the wire, or else said by the tooltip.
        const carriedWritten = captions && !!carriedText && !sharedCaption;

        const fromEntity = (edgeArgs?.['wf:from'] as string | undefined) ?? undefined;
        const toEntity = (edgeArgs?.['wf:to'] as string | undefined) ?? undefined;
        const outPort = (edgeArgs?.['wf:outPort'] as string | undefined) ?? undefined;
        const inPort = (edgeArgs?.['wf:inPort'] as string | undefined) ?? undefined;

        const endpointLine = (fromEntity || toEntity || outPort || inPort)
            ? `${fromEntity ?? '?'}${outPort ? '.' + outPort : ''} -> ${toEntity ?? '?'}${inPort ? '.' + inPort : ''}`
            : undefined;

        const hasViewerToken = !!viewerLastTokenText;
        // Open is offered for a token that is a file; one carried as text is
        // read in the tooltip.
        const canOpenToken = openableTokenPath(viewerLastToken) !== undefined;
        const tooltipLines = [
            endpointLine,
            carriedText && !carriedWritten ? carriedText : undefined,
            viewerLastTokenText ? `Last token: ${viewerLastTokenText}` : undefined,
            queueSize !== undefined ? `Queue size: ${queueSize}` : undefined
        ].filter(Boolean) as string[];
        const viewerTooltip = tooltipLines.length > 0 ? tooltipLines.join('\n') : undefined;

        const fromIndex = (edgeArgs?.[WorkflowDiagramMetadata.EDGE_FROM_INDEX] as string | undefined) ?? undefined;
        const toIndex = (edgeArgs?.[WorkflowDiagramMetadata.EDGE_TO_INDEX] as string | undefined) ?? undefined;
        // The bits of a port the wire is: written whatever the captions, since
        // nothing else on the drawing says which wire is which bits.
        const indexCaptions = captions || edgeArgs?.[WorkflowDiagramMetadata.EDGE_SLICE] === true;

        const isConditional = !!structureBranch;
        const isForeach = !!structureForeach;

        const hasEndpoints = normalizedSegments.length >= 2;
        const startSeg = hasEndpoints ? normalizedSegments[0] : undefined;
        const startNext = hasEndpoints ? normalizedSegments[1] : undefined;
        const endSeg = hasEndpoints ? normalizedSegments[normalizedSegments.length - 1] : undefined;
        const endPrev = hasEndpoints ? normalizedSegments[normalizedSegments.length - 2] : undefined;

        // A label the same as one another wire at that port end writes is not written again.
        const fromIndexLabel = fromIndex && !indexLabelRepeats(edge, 'from') ? indexLabelText(edgeArgs, 'from') : undefined;
        const toIndexLabel = toIndex && !indexLabelRepeats(edge, 'to') ? indexLabelText(edgeArgs, 'to') : undefined;

        // Wires meeting one port end often share their last stretch: their
        // labels go one after another along it, highest bits nearest the port.
        const fromShift = fromIndexLabel ? indexLabelShift(edge, 'from') : 0;
        const toShift = toIndexLabel ? indexLabelShift(edge, 'to') : 0;
        const length = routeLength(normalizedSegments);
        const fromAlong = fromIndexLabel ? indexLabelDistance(fromIndexLabel, 12, fromShift, length) : 12;
        const toAlong = toIndexLabel ? indexLabelDistance(toIndexLabel, 18, toShift, length) : 18;
        const fromIndexPos = (fromIndexLabel && startSeg && startNext)
            ? (fromAlong > 12 ? pointAlongRoute(normalizedSegments, 'start', fromAlong, -10) : undefined)
                ?? this.offsetPointAlongSegment(startSeg, startNext, 12, -10)
            : undefined;
        const toIndexPos = (toIndexLabel && endSeg && endPrev)
            ? (toAlong > 18 ? pointAlongRoute(normalizedSegments, 'end', toAlong, -10) : undefined)
                ?? this.offsetPointAlongSegment(endSeg, endPrev, 18, -10)
            : undefined;

        return svg('g', {
            class: {
                ...edgeRoleClasses(edge),
                'workflow-edge': true,
                'edge-has-last-token': hasViewerToken,
                'structure-conditional': isConditional,
                'structure-foreach': isForeach,
                'structure-branch-then': structureBranch === 'then',
                'structure-branch-else': structureBranch === 'else',
                'structure-branch-elsif': structureBranch === 'elsif',
                selected: lineIsSelected(edge),
                'hover': lineIsHovered(edge),
                'read-only': workflowEdge.readOnly
            }
        },
            ...(viewerTooltip ? [svg('title', {}, viewerTooltip)] : []),
            // Edge line
            svg('path', {
                class: { 'edge-line': true },
                attrs: {
                    d: path,
                    fill: 'none'
                },
                style: {
                    // Where a product's dash pattern starts, to run in step with the
                    // wires this one shares a stretch with (edgeDashOffset).
                    '--edge-dash-offset': `${edgeDashOffset(edge, drawnLength).toFixed(2)}px`,
                    ...((edge as any)._debugReason ? {
                        stroke: (edge as any)._debugReason === 'stale' ? '#ffa500' : '#00cc44', // Orange (stale), Green (moving)
                        'stroke-dasharray': '5, 3',
                        'stroke-width': '2px'
                    } : {})
                }
            }),
            ...(captions && canOpenToken ? this.renderEdgeOpenButton(workflowEdge as any, normalizedSegments as any) : []),
            ...(captions && queueSize !== undefined ? this.renderEdgeQueueSizeBadge(normalizedSegments as any, queueSize, canOpenToken) : []),
            ...(captions && carriedText && carriedWritten
                ? this.renderEdgeCarriedLabel(
                    normalizedSegments as any,
                    carriedText,
                    canOpenToken || queueSize !== undefined
                )
                : []),
            // Endpoint index labels for list/entity indexing (e.g. bf[0].In)
            ...(indexCaptions && fromIndexLabel && fromIndexPos
                ? [svg('text', {
                    class: { 'cal-edge-index-label': true, 'from-index': true },
                    attrs: {
                        x: (fromIndexPos as any).x,
                        y: (fromIndexPos as any).y,
                        'text-anchor': 'middle',
                        'dominant-baseline': 'middle'
                    }
                }, svg('tspan', {}, fromIndexLabel))]
                : []),
            ...(indexCaptions && toIndexLabel && toIndexPos
                ? [svg('text', {
                    class: { 'cal-edge-index-label': true, 'to-index': true },
                    attrs: {
                        x: (toIndexPos as any).x,
                        y: (toIndexPos as any).y,
                        'text-anchor': 'middle',
                        'dominant-baseline': 'middle'
                    }
                }, svg('tspan', {}, toIndexLabel))]
                : []),
            // Arrow marker at target (use trimmed segments so arrow is at end of visible line)
            this.renderArrow(normalizedSegments, edge)
        );
    }

    /**
     * Check if segments form an orthogonal path
     */
    protected isOrthogonal(segments: { x: number; y: number }[]): boolean {
        if (segments.length < 2) return true;
        for (let i = 0; i < segments.length - 1; i++) {
            const p1 = segments[i];
            const p2 = segments[i+1];
            // Allow small tolerance for floating point
            const dx = Math.abs(p1.x - p2.x);
            const dy = Math.abs(p1.y - p2.y);
            if (dx > 1 && dy > 1) { // If both change by more than 1px, it's diagonal
                return false;
            }
        }
        return true;
    }

    protected normalizePathSegments(segments: { x: number; y: number }[]): { x: number; y: number }[] {
        if (segments.length <= 2) {
            return segments;
        }

        const eq = (a: { x: number; y: number }, b: { x: number; y: number }): boolean => {
            // Use a small epsilon; routing points may be floats.
            return Math.abs(a.x - b.x) < 0.001 && Math.abs(a.y - b.y) < 0.001;
        };

        const result: { x: number; y: number }[] = [];
        for (const p of segments) {
            if (result.length === 0 || !eq(result[result.length - 1], p)) {
                result.push(p);
            }
        }

        // Remove colinear middle points: A->B->C where AB and BC are both horizontal or both vertical.
        const isColinear = (
            a: { x: number; y: number },
            b: { x: number; y: number },
            c: { x: number; y: number }
        ): boolean => {
            const abx = Math.abs(a.x - b.x);
            const aby = Math.abs(a.y - b.y);
            const bcx = Math.abs(b.x - c.x);
            const bcy = Math.abs(b.y - c.y);
            const abHorizontal = aby < 0.001;
            const abVertical = abx < 0.001;
            const bcHorizontal = bcy < 0.001;
            const bcVertical = bcx < 0.001;
            return (abHorizontal && bcHorizontal) || (abVertical && bcVertical);
        };

        const simplified: { x: number; y: number }[] = [];
        for (const p of result) {
            simplified.push(p);
            while (simplified.length >= 3) {
                const c = simplified[simplified.length - 1];
                const b = simplified[simplified.length - 2];
                const a = simplified[simplified.length - 3];
                if (isColinear(a, b, c)) {
                    simplified.splice(simplified.length - 2, 1);
                } else {
                    break;
                }
            }
        }

        return simplified;
    }

    protected getRouteMidpoint(segments: { x: number; y: number }[]): { x: number; y: number } | undefined {
        if (!Array.isArray(segments) || segments.length < 2) {
            return undefined;
        }
        const segLen = (a: { x: number; y: number }, b: { x: number; y: number }): number => {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            return Math.sqrt(dx * dx + dy * dy);
        };

        let total = 0;
        for (let i = 1; i < segments.length; i++) {
            total += segLen(segments[i - 1], segments[i]);
        }
        if (total <= 0.001) {
            return { x: segments[0].x, y: segments[0].y };
        }

        const mid = total / 2;
        let acc = 0;
        for (let i = 1; i < segments.length; i++) {
            const a = segments[i - 1];
            const b = segments[i];
            const len = segLen(a, b);
            if (acc + len >= mid) {
                const t = len > 0 ? (mid - acc) / len : 0;
                return {
                    x: a.x + (b.x - a.x) * t,
                    y: a.y + (b.y - a.y) * t
                };
            }
            acc += len;
        }

        return segments[segments.length - 1];
    }

    protected getElementRect(el: any): { x: number; y: number; width: number; height: number } | undefined {
        if (!el) {
            return undefined;
        }
        const size = el.size || el.bounds;
        if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) {
            return undefined;
        }
        const pos = absPos(el);
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return undefined;
        }
        return {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height
        };
    }

    protected isPointInRect(p: { x: number; y: number }, rect: { x: number; y: number; width: number; height: number }, eps = 0.01): boolean {
        return p.x >= rect.x - eps
            && p.x <= rect.x + rect.width + eps
            && p.y >= rect.y - eps
            && p.y <= rect.y + rect.height + eps;
    }

    protected intersectRayWithRect(
        from: { x: number; y: number },
        toward: { x: number; y: number },
        rect: { x: number; y: number; width: number; height: number }
    ): { x: number; y: number } | undefined {
        const dx = toward.x - from.x;
        const dy = toward.y - from.y;
        if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
            return undefined;
        }

        const candidates: Array<{ t: number; x: number; y: number }> = [];
        const addCandidate = (t: number): void => {
            if (!Number.isFinite(t) || t <= 1e-6) {
                return;
            }
            const x = from.x + dx * t;
            const y = from.y + dy * t;
            if (this.isPointInRect({ x, y }, rect)) {
                candidates.push({ t, x, y });
            }
        };

        if (Math.abs(dx) >= 1e-6) {
            addCandidate((rect.x - from.x) / dx);
            addCandidate((rect.x + rect.width - from.x) / dx);
        }
        if (Math.abs(dy) >= 1e-6) {
            addCandidate((rect.y - from.y) / dy);
            addCandidate((rect.y + rect.height - from.y) / dy);
        }

        if (candidates.length === 0) {
            return undefined;
        }

        candidates.sort((a, b) => a.t - b.t);
        return { x: candidates[0].x, y: candidates[0].y };
    }

    protected trimRouteToPortBounds(edge: SEdgeImpl, segments: { x: number; y: number }[]): { x: number; y: number }[] {
        if (!Array.isArray(segments) || segments.length < 2) {
            return segments;
        }

        const root: any = (edge as any).root;
        const index: any = root?.index;
        if (!index) {
            return segments;
        }

        const getById = (id: string): any | undefined =>
            (typeof index.getById === 'function' ? index.getById(id) : undefined)
            ?? (typeof index.get === 'function' ? index.get(id) : undefined);

        const sourceId: string | undefined = (edge as any).sourceId;
        const targetId: string | undefined = (edge as any).targetId;
        const source = typeof sourceId === 'string' ? getById(sourceId) : undefined;
        const target = typeof targetId === 'string' ? getById(targetId) : undefined;

        const adjusted = segments.slice();

        const trimEndpoint = (element: any, endpointIndex: number, nextIndex: number): void => {
            const rect = this.getElementRect(element);
            if (!rect) {
                return;
            }
            const p0 = adjusted[endpointIndex];
            const p1 = adjusted[nextIndex];
            if (!p0 || !p1) {
                return;
            }
            if (!this.isPointInRect(p0, rect)) {
                return;
            }
            const hit = this.intersectRayWithRect(p0, p1, rect);
            if (hit) {
                adjusted[endpointIndex] = hit;
            }
        };

        if (source) {
            trimEndpoint(source, 0, 1);
        }
        if (target) {
            trimEndpoint(target, adjusted.length - 1, adjusted.length - 2);
        }

        return adjusted;
    }

    protected renderEdgeOpenButton(edge: SEdgeImpl, segments: { x: number; y: number }[]): VNode[] {
        const mid = this.getRouteMidpoint(segments);
        const args = (edge as any).args as Record<string, unknown> | undefined;
        const anchorX = args?.[EDGE_OPEN_ANCHOR_X_ARG];
        const anchorY = args?.[EDGE_OPEN_ANCHOR_Y_ARG];
        const hasAnchor = typeof anchorX === 'number' && Number.isFinite(anchorX)
            && typeof anchorY === 'number' && Number.isFinite(anchorY);
        const anchor = hasAnchor
            ? { x: anchorX as number, y: anchorY as number }
            : mid;
        if (!anchor) {
            return [];
        }

        const label = 'Open';
        const width = 40;
        const height = 18;
        const rx = 4;
        const x = -width / 2;
        const y = -height / 2 - 10;

        return [
            svg('g', {
                class: { 'edge-open-button': true },
                attrs: {
                    transform: `translate(${anchor.x}, ${anchor.y})`
                }
            },
                svg('rect', {
                    class: { 'edge-open-pill': true },
                    attrs: { x, y, width, height, rx, ry: rx }
                }),
                svg('text', {
                    class: { 'edge-open-label': true },
                    attrs: {
                        x: 0,
                        y: y + height / 2 + 0.5,
                        'text-anchor': 'middle',
                        'dominant-baseline': 'middle'
                    }
                }, label),
                svg('rect', {
                    class: { 'edge-open-hit': true },
                    attrs: { x, y, width, height, rx, ry: rx }
                })
            )
        ];
    }

    protected renderEdgeQueueSizeBadge(segments: { x: number; y: number }[], queueSize: number, hasOpenButton: boolean): VNode[] {
        const mid = this.getRouteMidpoint(segments);
        if (!mid) {
            return [];
        }

        const label = String(queueSize);
        const width = Math.max(22, 10 + label.length * 7);
        const height = 16;
        const rx = 4;
        const x = -width / 2;
        const y = hasOpenButton ? 2 : -8;

        return [
            svg('g', {
                class: { 'edge-queue-badge': true },
                attrs: {
                    transform: `translate(${mid.x}, ${mid.y})`
                }
            },
                svg('rect', {
                    class: { 'edge-queue-pill': true },
                    attrs: { x, y, width, height, rx, ry: rx }
                }),
                svg('text', {
                    class: { 'edge-queue-label': true },
                    attrs: {
                        x: 0,
                        y: y + height / 2 + 0.5,
                        'text-anchor': 'middle',
                        'dominant-baseline': 'middle'
                    }
                }, label)
            )
        ];
    }

    /**
     * What a connection carries, written on it.
     *
     * A dataflow diagram's edges are not interchangeable: one may carry far
     * more than the next, or something of an entirely different kind, and drawn
     * identically the only way to tell them apart is to click each one. This is
     * the smallest thing that fixes that.
     *
     * Placed ABOVE the line, and higher again when a badge is present, because
     * those already occupy the midpoint and a caption landing on a queue depth
     * makes both unreadable. The halo comes from `paint-order` in the
     * stylesheet rather than a filled pill: every edge stating a width gets one
     * of these, so a pill would weigh as much as the edges do, while a halo
     * costs nothing over empty space and only appears where the text would
     * otherwise be illegible.
     */
    protected renderEdgeCarriedLabel(
        segments: { x: number; y: number }[],
        text: string,
        stacked: boolean
    ): VNode[] {
        const mid = this.getRouteMidpoint(segments);
        if (!mid) {
            return [];
        }
        return [
            svg('text', {
                class: { 'edge-carried-label': true },
                attrs: {
                    x: mid.x,
                    y: mid.y + (stacked ? -14 : -5),
                    'text-anchor': 'middle',
                    'dominant-baseline': 'auto'
                }
            }, text)
        ];
    }

    protected buildPath(segments: { x: number; y: number }[], cornerRadiusPx: number = 8): string {
        if (segments.length === 0) return '';
        if (segments.length === 1) return `M ${segments[0].x},${segments[0].y}`;

        // Render orthogonal polylines with rounded corners.
        // Note: when routing handles are visible we pass 0 to keep corners sharp so
        // the handle dots lie exactly on the rendered path.
        const effectiveCornerRadiusPx = Math.max(0, cornerRadiusPx);

        const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => {
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            return Math.sqrt(dx * dx + dy * dy);
        };

        const start = segments[0];
        let path = `M ${start.x},${start.y}`;

        for (let i = 1; i < segments.length - 1; i++) {
            const prev = segments[i - 1];
            const corner = segments[i];
            const next = segments[i + 1];

            const inDir = legDirection(prev, corner);
            const outDir = legDirection(corner, next);

            // If we don't actually turn here, just draw a straight segment.
            const isTurn = (inDir.x !== outDir.x) || (inDir.y !== outDir.y);
            if (!isTurn || (inDir.x === 0 && inDir.y === 0) || (outDir.x === 0 && outDir.y === 0)) {
                path += ` L ${corner.x},${corner.y}`;
                continue;
            }

            const inLen = dist(prev, corner);
            const outLen = dist(corner, next);
            const r = Math.max(0, Math.min(effectiveCornerRadiusPx, inLen / 2, outLen / 2));

            if (r <= 0.001) {
                path += ` L ${corner.x},${corner.y}`;
                continue;
            }

            // Point before the corner on the incoming segment
            const pIn = {
                x: corner.x - inDir.x * r,
                y: corner.y - inDir.y * r
            };
            // Point after the corner on the outgoing segment
            const pOut = {
                x: corner.x + outDir.x * r,
                y: corner.y + outDir.y * r
            };

            // Approach corner, then round via quadratic bezier through the corner.
            path += ` L ${pIn.x},${pIn.y}`;
            path += ` Q ${corner.x},${corner.y} ${pOut.x},${pOut.y}`;
        }

        const end = segments[segments.length - 1];
        path += ` L ${end.x},${end.y}`;
        return path;
    }

    protected renderArrow(segments: { x: number; y: number }[], edge?: Readonly<SEdgeImpl>): VNode {
        // A boundary port is drawn AS an arrow, so an edge ending at one must
        // not bring its own. Two arrowheads meeting is not the only problem:
        // the tip is deliberately nudged past the endpoint to meet the stroke
        // cap, and the endpoint is the glyph's own edge — so it landed inside
        // the glyph. The wire is a plain line into the symbol, which is how the
        // drawing shows it.
        if (edge && endsAtBoundaryPort(edge)) {
            return svg('g', {});
        }
        // A wire that carries data both ways (`role: bidirectional`, an HDL
        // `inout` net) has no head: an arrow would claim a direction it lacks.
        if (edge && isBidirectionalEdge(edge)) {
            return svg('g', {});
        }
        if (segments.length < 2) {
            return svg('g', {});
        }
        
        const last = segments[segments.length - 1];
        let prev = segments[segments.length - 2];
        
        // Handle tiny last segments for angle calculation
        const dx1 = last.x - prev.x;
        const dy1 = last.y - prev.y;
        const len1 = Math.sqrt(dx1*dx1 + dy1*dy1);
        
        if (len1 < 2 && segments.length > 2) {
            prev = segments[segments.length - 3];
        }
        
        // Calculate arrow direction
        const dx = last.x - prev.x;
        const dy = last.y - prev.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        
        if (length === 0) return svg('g', {});

        const angle = Math.atan2(dy, dx) * 180 / Math.PI;
        
        // Arrow tip is at the end of the (already trimmed) line.
        // Nudge forward slightly so the tip aligns with the visible stroke cap.
        const tipOffset = 4;
        const tipX = last.x + (dx / length) * tipOffset;
        const tipY = last.y + (dy / length) * tipOffset;
        
        return svg('polygon', {
            class: { 'edge-arrow': true },
            attrs: {
                points: '-7.5,-3.75 0,0 -7.5,3.75',
                transform: `translate(${tipX},${tipY}) rotate(${angle})`
            }
        });
    }
}

/**
 * Connection edge view without arrowheads.
 * Used for structural wiring inside the `if` container (if->branch, branch->join, join->if).
 */
@injectable()
export class WorkflowNoArrowEdgeView extends WorkflowEdgeView {
    protected override renderArrow(_segments: { x: number; y: number }[], _edge?: Readonly<SEdgeImpl>): VNode {
        return svg('g', {});
    }
}

/**
 * Label view - renders labels with positions computed by ELK.
 */
@injectable()
export class WorkflowLabelView implements IView {
    render(label: Readonly<WorkflowLabel>, context: RenderingContext, args?: IViewArgs): VNode | undefined {
        const labelType = (label as any).type as string || '';
        const pos = label.position ?? { x: 0, y: 0 };

        // Boundary labels render NOTHING here.
        //
        // The boundary node view draws its own name and type as part of the port
        // symbol, so drawing them again from the label elements would double the
        // text. The elements stay in the model because they are what a rename
        // addresses (`<node>_label_name`), and because the server owns them —
        // they simply have no appearance of their own.
        //
        // This is also what put the name on top of its glyph. A label positioned
        // by its own view still carries whatever position it was left with, and
        // the view applied it; the text and the arrow it belonged to were being
        // placed by two different pieces of code that had no way to agree.
        if (labelType === WorkflowDiagramTypes.LABEL_BOUNDARY_NAME || labelType === WorkflowDiagramTypes.LABEL_BOUNDARY_TYPE) {
            return undefined;
        }

        // Port labels - ELK positions the label box, we handle text anchoring
        // NOTE: The framework applies the label's position transform; do NOT translate again here.
        if (labelType === WorkflowDiagramTypes.LABEL_PORT || label.cssClasses?.includes('port-label')) {
            const parentPort = (label as any).parent as any;
            const direction = parentPort?.args?.['cal:portDirection'] as string | undefined;
            const parentType = parentPort?.type as string | undefined;
            const isOutputByType = parentType?.includes('output') ?? false;
            // "Output" here means the EAST side: where the label anchors depends on
            // which edge the port sits on, which is its direction unless the producer
            // placed it with its bundle (`cal:portSide`).
            const isOutput = portSideOf(parentPort, direction === 'output' || isOutputByType) === 'EAST';
            // On the top or the bottom edge, the name is centred in its column.
            const centred = verticalSideOf(parentPort) !== undefined;

            // Input labels: do not add extra inner padding. The label box already has a
            // PORT_LABEL_GAP_PX from the port marker; additional inset makes inputs look
            // farther than outputs.

            // For output labels with text-anchor:end, the text "ends" at x.
            // ELK positions the label box so that its RIGHT edge is at the port.
            // So we need to set x = labelWidth so text ends at the right edge of the box.
            // The same estimate the server sized the label with, until the client has measured it.
            const estimateLabelSizeFallback = estimatePortLabelSize;

            const labelWRaw = label.size?.width ?? label.bounds?.width ?? 0;
            const labelHRaw = label.size?.height ?? label.bounds?.height ?? 0;
            // On persisted-layout reopen (ELK skipped), labels may briefly have width 0
            // before client-measured bounds are sent; keep output anchoring stable.
            // A bus keeps an inset beside the port for its larger dot, and a
            // member of an open one a slot for its rail, so its name sits under
            // the bundle's, one step in. The server sized the box for it.
            const busGroup = parentPort?.args?.[WorkflowDiagramMetadata.PORT_BUS_GROUP] as string | undefined;
            const busMemberOf = parentPort?.args?.[WorkflowDiagramMetadata.PORT_BUS_MEMBER_OF] as string | undefined;
            const slot = busGroup
                ? WorkflowDiagramConstants.PORT_BUS_LABEL_INSET_PX
                : busMemberOf ? WorkflowDiagramConstants.PORT_BUS_RAIL_SLOT_PX : 0;
            const estimate = estimateLabelSizeFallback(label.text || '');
            // A symbol's pin said before the name, apart from it: a register's
            // `en` among the `d`s of its bus. Until the client has measured
            // it, its box is the one the server sized and placed
            // (`estimatePinLabelBox`), the pin and the slot with the name.
            const pin = (label as any).args?.[WorkflowDiagramMetadata.PORT_LABEL_PIN] as string | undefined;
            const symbolPin = Array.isArray(parentPort?.cssClasses) && parentPort.cssClasses.includes(WorkflowDiagramCss.SYMBOL_PIN);
            const pinBox = symbolPin ? estimatePinLabelBox(parentPort, label as any) : undefined;
            const labelW = labelWRaw > 0 ? labelWRaw : pinBox ? pinBox.width : estimate.width + slot;
            const labelH = labelHRaw > 0 ? labelHRaw : (pinBox ?? estimate).height;
            const textX = centred ? labelW / 2 : isOutput ? labelW - slot : slot;
            // A name cut to its column in a picture node (`port-label-cut`), said whole on hover.
            const cutName = label.cssClasses?.includes('port-label-cut')
                ? String((label as any).args?.[WorkflowDiagramMetadata.PORT_NAME] ?? label.text ?? '')
                : undefined;
            const textY = Math.round(labelH / 2);
            // The slot is drawn, not only left: the client measures a label by
            // what it draws, and a slot with nothing in it would be measured
            // away. A member's rail; for a bus, an empty box the size of the inset.
            const slotChildren: VNode[] = [];
            if (slot > 0) {
                const slotX = isOutput ? labelW - slot : 0;
                slotChildren.push(svg('rect', {
                    class: { 'port-label-slot': true },
                    attrs: { x: slotX, y: 0, width: slot, height: labelH, fill: 'none', stroke: 'none' }
                }));
                if (busMemberOf) {
                    const railX = isOutput ? labelW - 4.5 : 4.5;
                    slotChildren.push(svg('line', {
                        class: { 'port-bus-rail': true },
                        attrs: { x1: railX, y1: 0, x2: railX, y2: labelH }
                    }));
                }
            }

            return svg('g', {},
                ...slotChildren,
                svg('text', {
                    class: {
                        'port-label': true,
                        'input-port-label': !isOutput,
                        'output-port-label': isOutput,
                        // A frame's pin's name, as a container's pin's.
                        ...(label.cssClasses?.includes('frame-pin-label') ? { 'frame-pin-label': true } : {})
                    },
                    // Presentation attributes can be overridden by CSS. Some upstream GLSP/Sprotty
                    // styles set `text-anchor: middle`, which breaks our output label anchoring
                    // (x = labelWidth + text-anchor:end). Force via inline style.
                    style: {
                        'text-anchor': centred ? 'middle' : isOutput ? 'end' : 'start'
                    },
                    attrs: {
                        x: textX,
                        y: textY,
                        'data-cal-label-id': (label as any).id ?? undefined,
                        'text-anchor': centred ? 'middle' : isOutput ? 'end' : 'start',
                        // Vertically center glyphs within the label box.
                        'dominant-baseline': 'middle'
                    }
                }, ...(cutName ? [svg('title', {}, cutName)] : []), ...(pin
                    ? portLabelParts(label.text || '', pin).map(part => svg('tspan', part.pin
                        ? { class: { 'port-label-pin': true } }
                        : { attrs: { dx: part.dx } }, part.text))
                    : [label.text || '']))
            );
        }

        // Derive label kind from type property
        let labelKind = label.labelKind || 'name';
        if (labelType.includes('type')) {
            labelKind = 'type';
        } else if (labelType.includes('badge')) {
            labelKind = 'badge';
        }
        
        // Type labels are drawn by the node view (the footer type label), not here.
        if (labelKind === 'type') {
            return undefined;
        }
        
        // Simplest possible label - just text, no positioning
        return svg('g', {
            attrs: {
                transform: `translate(${pos.x}, ${pos.y})`
            }
        },
            svg('text', {
                class: { 'sprotty-label': true },
                attrs: {
                    'text-anchor': 'start',
                    'dominant-baseline': 'hanging'
                }
            }, label.text || '')
        );
    }
}

