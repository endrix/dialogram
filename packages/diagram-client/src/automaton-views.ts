/**
 * An automaton on the canvas: its states and its transitions.
 *
 * A state (`node:state`, a node of kind `state` in the document) is its name
 * in a pill, with the mark a statechart gives the state it starts in. A
 * transition (`edge:transition`, an edge between two states) is a curve from
 * state to state, or a loop on one, with what takes it written beside it: an
 * order badge when its state tries its transitions in an order, the label,
 * and a mark when it is taken under a condition.
 *
 * The transitions between the same two states, the same way, are one line
 * with their labels stacked beside it. Each is still an element of its own,
 * selected by its label: the first of them draws the line, and another draws
 * it again, over the first, only while it is selected or under the pointer,
 * so that the line lights up with whichever label is picked.
 *
 * Nothing here has a route in the model (transition-geometry.ts): a state
 * that is dragged keeps its transitions.
 */
import {
    RenderingContext,
    SEdgeImpl,
    ShapeView,
    deletableFeature,
    hoverFeedbackFeature,
    selectFeature,
    svg,
    type IView,
    type IViewArgs
} from '@eclipse-glsp/client';
import { shapeInView } from './canvas-in-sight';
import {
    WorkflowDiagramConstants,
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes,
    automatonGeometry,
    stateStepLines,
    stateStepText,
    transitionLabelTextX,
    type AutomatonGeometry,
    type GeometryTransition,
    type StateStep,
    type TransitionDrawing
} from '@dialogram/shared';
import { injectable } from 'inversify';
import type { VNode } from 'snabbdom';
import { WorkflowEdge, WorkflowNode } from './model';
import { nodeOpenToggle } from './node-open-toggle';
import { isKeptBySelection } from './selection-links';
import { edgeRoleClasses } from './edge-role-classes';
import { unionBox, type Box, type Point } from './transition-geometry';

/** A state of an automaton. */
export class StateNode extends WorkflowNode {
    override type = WorkflowDiagramTypes.NODE_STATE;
}

/** A transition of an automaton: no route to edit, and its bounds are its shape's. */
export class TransitionEdge extends WorkflowEdge {
    static override readonly DEFAULT_FEATURES = [selectFeature, deletableFeature, hoverFeedbackFeature];

    override type = WorkflowDiagramTypes.EDGE_TRANSITION;

    /** What the server says of it: its label, its order, its condition. */
    args?: Record<string, unknown>;

    /**
     * Where a link to what its action works with meets it: its label, which
     * is what is picked, in the diagram's coordinates (the label is drawn in
     * those of what holds the transition, a frame's in a product's).
     */
    get linkAnchor(): Box | undefined {
        const label = transitionDrawing(this)?.label;
        if (!label) {
            return undefined;
        }
        let { x, y } = label;
        // Up to the root, whose own place is the viewport's (as selection-links' `absoluteBox`).
        for (let holder = this.parent as unknown as Shaped | undefined; holder?.parent; holder = holder.parent as Shaped | undefined) {
            x += holder.position?.x ?? 0;
            y += holder.position?.y ?? 0;
        }
        return { ...label, x, y };
    }

    /**
     * The curve and the label: what a fit, a centring or an export takes it to
     * cover. In the coordinates of what holds it, as every element's bounds
     * are: those readers take them up through its parents (`boundsInViewport`).
     */
    override get bounds(): Box {
        const drawn = transitionDrawing(this);
        return drawn ? unionBox(unionBox(drawn.shape.box, drawn.label), drawn.chip?.box ?? drawn.label) : { x: 0, y: 0, width: -1, height: -1 };
    }
}

type Shaped = { position?: Point; size?: { width: number; height: number }; parent?: unknown; args?: Record<string, unknown> };

/** The steps of the run a state stands for, when it stands for one. */
export function stepsOfState(state: unknown): StateStep[] | undefined {
    const steps = (state as Shaped | undefined)?.args?.[WorkflowDiagramMetadata.STATE_STEPS];
    return Array.isArray(steps) && steps.length > 0 ? steps as StateStep[] : undefined;
}

/**
 * A state's box in the coordinates of what holds the automaton (the root, or
 * a product's frame: its transitions are drawn there too); one that lists
 * steps has the corners of a pill of a state's height.
 */
function boxOf(state: unknown, container: unknown): Box | undefined {
    const shaped = state as Shaped | undefined;
    if (!shaped?.position || !shaped.size) {
        return undefined;
    }
    let { x, y } = shaped.position;
    for (let parent = shaped.parent as Shaped | undefined; parent?.position && parent !== container; parent = parent.parent as Shaped | undefined) {
        x += parent.position.x;
        y += parent.position.y;
    }
    const box: Box = { x, y, width: shaped.size.width, height: shaped.size.height };
    if (stepsOfState(state)) {
        box.radius = WorkflowDiagramConstants.STATE_HEIGHT_PX / 2;
    }
    return box;
}


function isTransition(element: unknown): element is SEdgeImpl {
    return (element as { type?: string } | undefined)?.type === WorkflowDiagramTypes.EDGE_TRANSITION;
}

function orderOf(edge: SEdgeImpl): number | undefined {
    const order = (edge as unknown as { args?: Record<string, unknown> }).args?.[WorkflowDiagramMetadata.TRANSITION_ORDER];
    return typeof order === 'number' ? order : undefined;
}

/** Whether a transition is drawn as a stub at its source (a way into a hub). */
export function isStub(edge: unknown): boolean {
    return (edge as { args?: Record<string, unknown> } | undefined)?.args?.[WorkflowDiagramMetadata.TRANSITION_STUB] === true;
}

function nameOf(state: unknown): string {
    const name = (state as Shaped | undefined)?.args?.[WorkflowDiagramMetadata.ENTITY_NAME];
    return typeof name === 'string' ? name : String((state as { id?: string } | undefined)?.id ?? '');
}

function labelWidthOf(edge: SEdgeImpl): number {
    const width = (edge as unknown as { args?: Record<string, unknown> }).args?.[WorkflowDiagramMetadata.TRANSITION_LABEL_WIDTH];
    return typeof width === 'number' && Number.isFinite(width) ? width : 0;
}

export type { TransitionDrawing };

/** What is drawn of an automaton, and the states' places it was worked out for. */
interface AutomatonDrawing extends AutomatonGeometry {
    key: string;
    states: Map<string, Box>;
    transitionsIn: GeometryTransition[];
}

/**
 * Worked out once per automaton and per places of its states: every
 * transition's view asks for its own, and the blocks of labels are placed all
 * together (automaton-geometry.ts in the shared package, which the server
 * lays out with too). An automaton is what one element holds: the root, or a
 * frame of a product that draws its automata inside its own nodes.
 */
const drawings = new WeakMap<object, AutomatonDrawing>();

function isState(element: unknown): boolean {
    return (element as { type?: string } | undefined)?.type === WorkflowDiagramTypes.NODE_STATE;
}

/** The drawing of the automaton `root` holds (the root or a frame): each transition's curve, and where its label is. */
function automatonDrawing(root: { children?: readonly unknown[] }): AutomatonDrawing {
    const children = root.children ?? [];
    const states = new Map<string, Box>();
    for (const child of children) {
        const box = isState(child) ? boxOf(child, root) : undefined;
        if (box) {
            states.set(String((child as { id: string }).id), box);
        }
    }
    const all = children.filter(isTransition);
    const key = [...states].map(([id, box]) => `${id}:${box.x},${box.y},${box.width},${box.height}`).join('|') + `#${all.length}`;
    const cached = drawings.get(root);
    if (cached?.key === key) {
        return cached;
    }
    const transitionsIn: GeometryTransition[] = all.map(edge => ({
        id: edge.id,
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        order: orderOf(edge),
        stub: isStub(edge),
        labelWidth: labelWidthOf(edge),
        targetName: nameOf(edge.target)
    }));
    const result: AutomatonDrawing = { key, states, transitionsIn, ...automatonGeometry(states, transitionsIn) };
    drawings.set(root, result);
    return result;
}

/**
 * What is drawn of a transition, from where its states are now, in the
 * coordinates of what holds it: the root, or the frame it is drawn in.
 */
export function transitionDrawing(edge: SEdgeImpl): TransitionDrawing | undefined {
    const holder = (edge.parent ?? edge.root) as unknown as { children?: readonly unknown[] } | undefined;
    return holder ? automatonDrawing(holder).transitions.get(edge.id) : undefined;
}

/** How far inside a state's outline the second outline of the state it starts in is drawn. */
export const STATE_INITIAL_INSET_PX = 3;

/**
 * The second outline of the state an automaton starts in, inside its own and
 * with its corners, so that it takes no room and is stroked as the state is
 * (selected, hovered or read-only). A state that lists steps has a pill's
 * corners of a state's height.
 */
function initialOutline(width: number, height: number, radius: number): VNode {
    const inset = STATE_INITIAL_INSET_PX;
    const inner = Math.max(0, radius - inset);
    return svg('rect', {
        class: { 'state-initial-outline': true },
        attrs: { x: inset, y: inset, width: Math.max(0, width - 2 * inset), height: Math.max(0, height - 2 * inset), rx: inner, ry: inner }
    }, svg('title', {}, 'Starts here')) as VNode;
}

@injectable()
export class StateNodeView extends ShapeView {
    override render(node: Readonly<StateNode>, context: RenderingContext, _args?: IViewArgs): VNode | undefined {
        if (!shapeInView(node, context)) {
            return undefined;
        }
        const { width, height } = node.size;
        const args = node.args ?? {};
        const name = args[WorkflowDiagramMetadata.ENTITY_NAME];
        const initial = args[WorkflowDiagramMetadata.STATE_INITIAL] === true;
        const steps = stepsOfState(node);
        const k = WorkflowDiagramConstants;
        const radius = steps ? k.STATE_HEIGHT_PX / 2 : height / 2;
        const top = steps ? k.STATE_HEIGHT_PX / 2 : height / 2;
        // The run it folds, or opens: a toggle at its right end, the name centred left of it.
        const run = typeof args[WorkflowDiagramMetadata.STATE_RUN] === 'string';
        const runOpen = args[WorkflowDiagramMetadata.STATE_RUN_OPEN] === true;
        const toggleRoom = run ? k.STATE_RUN_TOGGLE_PX : 0;
        const label = typeof name === 'string' ? name : '';
        return svg('g', {
            class: {
                'workflow-node': true,
                'state-node': true,
                'state-initial': initial,
                'state-run': !!steps,
                // Placed by the reader, held by the editor: nothing is written of it yet.
                'state-unwritten': args[WorkflowDiagramMetadata.STATE_UNWRITTEN] === true,
                selected: node.selected,
                hover: node.hoverFeedback
            },
            attrs: { transform: `translate(${node.position.x}, ${node.position.y})` }
        },
            // A long run's steps, all of them, where it lists only the first few.
            ...(steps && stateStepLines(steps).more > 0 ? [svg('title', {}, steps.map(stateStepText).join('\n'))] : []),
            svg('rect', { class: { 'node-body': true }, attrs: { x: 0, y: 0, width, height, rx: radius, ry: radius } }),
            ...(initial ? [initialOutline(width, height, radius)] : []),
            svg('text', { class: { 'state-name': true }, attrs: { x: (width - toggleRoom) / 2, y: top } }, label),
            ...(run
                ? [nodeOpenToggle(node.id, runOpen, label, width - toggleRoom / 2 - 2, top,
                    runOpen ? 'Fold the run this state starts into one state' : `Unfold ${label}: show its states`)]
                : []),
            ...(steps ? this.stepLines(steps, width) : []),
            ...context.renderChildren(node)
        ) as VNode;
    }

    /** Under a run's name, its steps; a long run's first few and a line that says how many more. */
    private stepLines(steps: StateStep[], width: number): VNode[] {
        const k = WorkflowDiagramConstants;
        const { lines, more } = stateStepLines(steps);
        return [
            svg('line', { class: { 'state-steps-rule': true }, attrs: { x1: 0, y1: k.STATE_HEIGHT_PX, x2: width, y2: k.STATE_HEIGHT_PX } }),
            ...lines.map((line, n) => svg('text', {
                class: { 'state-step': true, 'state-steps-more': more > 0 && n === lines.length - 1 },
                attrs: { x: k.STATE_LABEL_PADDING_PX, y: k.STATE_HEIGHT_PX + (n + 0.5) * k.STATE_STEP_HEIGHT_PX + 2 }
            }, line))
        ] as VNode[];
    }
}

@injectable()
export class TransitionEdgeView implements IView {
    render(edge: Readonly<TransitionEdge>, _context: RenderingContext, _args?: IViewArgs): VNode | undefined {
        const drawn = transitionDrawing(edge);
        if (!drawn) {
            return undefined;
        }
        const { shape, label, first, chip } = drawn;
        // A stub shows the whole way to its state while it, or that state, is picked.
        const picked = edge.selected || edge.hoverFeedback || (edge.target as unknown as { selected?: boolean } | undefined)?.selected === true;
        const args = edge.args ?? {};
        const text = typeof args[WorkflowDiagramMetadata.EDGE_LABEL] === 'string' ? args[WorkflowDiagramMetadata.EDGE_LABEL] as string : '';
        const order = args[WorkflowDiagramMetadata.TRANSITION_ORDER];
        const hasOrder = typeof order === 'number';
        const condition = args[WorkflowDiagramMetadata.TRANSITION_CONDITION];
        const tokens = typeof args[WorkflowDiagramMetadata.TRANSITION_TOKENS] === 'string' ? args[WorkflowDiagramMetadata.TRANSITION_TOKENS] as string : undefined;
        const middle = label.height / 2;
        const badge = WorkflowDiagramConstants.TRANSITION_ORDER_BADGE_PX;
        // The line is the first's; another draws it over the first while it is picked, or
        // while the selection keeps it in sight (the first may be faded behind it).
        const kept = !first && isKeptBySelection(edge);
        const line = first || kept || edge.selected || edge.hoverFeedback
            ? [
                ...(first ? [svg('path', { class: { 'transition-reach': true }, attrs: { d: shape.path } })] : []),
                svg('path', { class: { 'edge-line': true }, attrs: { d: shape.path, fill: 'none' } }),
                svg('polygon', {
                    class: { 'edge-arrow': true },
                    attrs: { points: '-7.5,-3.75 0,0 -7.5,3.75', transform: `translate(${shape.tip.x},${shape.tip.y}) rotate(${shape.angle})` }
                })
            ]
            : [];
        const stubParts = chip
            ? [
                ...(picked ? [svg('path', { class: { 'transition-stub-way': true }, attrs: { d: chip.way.path, fill: 'none' } })] : []),
                ...(first || kept
                    ? [svg('g', { class: { 'transition-stub-chip': true }, attrs: { transform: `translate(${chip.box.x}, ${chip.box.y})` } },
                        svg('title', {}, `To ${chip.name}`),
                        svg('rect', { class: { 'transition-stub-chip-box': true }, attrs: { x: 0, y: 0, width: chip.box.width, height: chip.box.height, rx: chip.box.height / 2, ry: chip.box.height / 2 } }),
                        svg('text', { class: { 'transition-stub-chip-text': true }, attrs: { x: chip.box.width / 2, y: chip.box.height / 2 } }, chip.name))]
                    : [])
            ]
            : [];
        return svg('g', { class: { 'sprotty-edge': true, mouseover: edge.hoverFeedback } },
            svg('g', {
                class: {
                    ...edgeRoleClasses(edge),
                    'workflow-edge': true,
                    'transition-edge': true,
                    'transition-stub': !!chip,
                    selected: edge.selected,
                    hover: edge.hoverFeedback,
                    'read-only': edge.readOnly
                }
            },
                ...stubParts,
                ...line,
                svg('g', { class: { 'transition-label': true }, attrs: { transform: `translate(${label.x}, ${label.y})` } },
                    svg('title', {}, [
                        typeof condition === 'string' ? `${text}, when ${condition}` : text,
                        ...(tokens ? [tokens] : [])
                    ].join('\n')),
                    svg('rect', { class: { 'transition-label-box': true }, attrs: { x: -4, y: 0, width: label.width + 8, height: label.height, rx: 4, ry: 4 } }),
                    ...(hasOrder
                        ? [
                            svg('circle', { class: { 'transition-order': true }, attrs: { cx: badge / 2, cy: middle, r: badge / 2 } }),
                            svg('text', { class: { 'transition-order-text': true }, attrs: { x: badge / 2, y: middle } }, String(order))
                        ]
                        : []),
                    // The condition's mark follows the label in the same text, so it sits where the label ends in any font.
                    // The tokens are in the title only: selecting the transition draws its links to the ports.
                    svg('text', { class: { 'transition-label-text': true }, attrs: { x: transitionLabelTextX(hasOrder), y: middle } },
                        text,
                        ...(typeof condition === 'string' ? [svg('tspan', { class: { 'transition-condition': true }, attrs: { dx: 4 } }, '◆')] : []))
                )
            )
        ) as VNode;
    }
}
