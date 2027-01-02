/**
 * Mouse-drag threshold for node moves and resizes.
 *
 * A double-click on a node — the gesture that navigates into a nested network —
 * routinely carries a pixel or two of pointer travel between press and release.
 * GLSP's stock listeners treat *any* movement while the button is down as a
 * drag, so that stray travel committed a real `ChangeBoundsOperation`: the node
 * shifted, the server rerouted its edges, and the diagram changed under a
 * gesture the user never meant as a move.
 *
 * The fix uses GLSP's own mechanism rather than a bespoke suppression pass.
 * `DragAwareMouseListener` already carries a `_dragSensitivity`: while the
 * pointer stays within that radius of the press point, `mouseMove` is routed to
 * `nonDraggingMouseMove` and the listener never flips into drag state, so the
 * release lands on `nonDraggingMouseUp` — the plain-click path both stock
 * listeners already implement and already clean up after (feedback disposed,
 * tracker stopped). The sensitivity simply defaults to `0`, which disables the
 * check outright: `mouseDown` only records a press point when it is positive.
 *
 * Both listeners hard-code `super()` with no argument, so the threshold is
 * applied by assigning the protected field after construction.
 *
 * Scope is mouse-only by construction. The threshold lives in the mouse
 * listeners; keyboard nudges run through `MoveElementKeyListener`, a separate
 * listener this does not touch, so arrow-key moves of any size still commit.
 */
import {
    applyCssClasses, ChangeBoundsListener, ChangeBoundsTool, ChangeContainerOperation, CompoundOperation, deleteCssClasses,
    FeedbackMoveMouseListener, isMoveable, type Action, type GChildElement, type GModelElement, type Point
} from '@eclipse-glsp/client';
import type { ISelectionListener } from '@eclipse-glsp/client';
import type { MouseListener } from '@eclipse-glsp/sprotty';
import { asWritten, WorkflowDiagramCss } from '@dialogram/shared';
import { injectable } from 'inversify';
import { absoluteOf, BetweenGroupsMovementRestrictor, ContainedMovementRestrictor, groupChanges } from './contained-movement-restrictor';
import { DRAG_THRESHOLD_PX } from './drag-threshold';

export { DRAG_THRESHOLD_PX };

/** The rule `tool` asks of a move: GLSP's manager keeps it, and its interface does not say so. */
function restrictorOf(tool: ChangeBoundsTool): unknown {
    return (tool.changeBoundsManager as { movementRestrictor?: unknown } | undefined)?.movementRestrictor;
}

/** That rule, where the mouse may take a node from one group to another. */
function betweenGroups(tool: ChangeBoundsTool): BetweenGroupsMovementRestrictor | undefined {
    const restrictor = restrictorOf(tool);
    return restrictor instanceof BetweenGroupsMovementRestrictor ? restrictor : undefined;
}

/** Note which node the button went down on: the one the pointer holds. */
function hold(tool: ChangeBoundsTool, target: GModelElement): void {
    const pointer = betweenGroups(tool)?.pointer;
    let held: GModelElement | undefined = target;
    while (held && !isMoveable(held)) {
        held = (held as { parent?: GModelElement }).parent;
    }
    if (pointer) {
        pointer.held = held?.id;
    }
}

/**
 * Move-feedback listener that ignores sub-threshold pointer travel, measured
 * as Chebyshev distance from the press point (`Point.maxDistance`), GLSP's own
 * comparison. The group that would take the node is highlighted while it is
 * dragged.
 */
export class WorkflowFeedbackMoveMouseListener extends FeedbackMoveMouseListener {
    private readonly takingFeedback = this.tool.createFeedbackEmitter();
    private taking: string | undefined;

    constructor(tool: ChangeBoundsTool) {
        super(tool);
        this._dragSensitivity = DRAG_THRESHOLD_PX;
    }

    override mouseDown(target: GModelElement, event: MouseEvent): Action[] {
        hold(this.tool, target);
        return super.mouseDown(target, event);
    }

    override draggingMouseMove(target: GModelElement, event: MouseEvent): Action[] {
        const actions = super.draggingMouseMove(target, event);
        // At each step of the pointer: the node moves from line to line of the grid.
        const taking = betweenGroups(this.tool)?.takes(this.getElementsToMove(target));
        if (taking?.id !== this.taking) {
            this.takingFeedback.dispose();
            this.taking = taking?.id;
            if (taking) {
                this.takingFeedback
                    .add(applyCssClasses(taking, WorkflowDiagramCss.GROUP_TAKES), deleteCssClasses(taking, WorkflowDiagramCss.GROUP_TAKES))
                    .submit();
            }
        }
        return actions;
    }

    override dispose(): void {
        this.takingFeedback.dispose();
        this.taking = undefined;
        super.dispose();
    }
}

/**
 * Change-bounds listener that ignores sub-threshold pointer travel, and has
 * the producer move a node dropped in another group.
 */
export class WorkflowChangeBoundsListener extends ChangeBoundsListener {
    constructor(tool: ChangeBoundsTool) {
        super(tool);
        this._dragSensitivity = DRAG_THRESHOLD_PX;
    }

    override mouseDown(target: GModelElement, event: MouseEvent): Action[] {
        hold(this.tool, target);
        return super.mouseDown(target, event);
    }

    /**
     * As GLSP's for the nodes that stay in what they are in. One dropped in
     * another group that takes nodes, or outside them, is no change of place:
     * it is asked for as a change of its container, and drawn there when the
     * producer has written it (the routes of its edges too). Those of one
     * drop are one edit to undo, asked for in the order they are written in.
     */
    protected override handleMoveOnServer(target: GModelElement): Action[] {
        const moved = this.getElementsToMove(target);
        const pointer = betweenGroups(this.tool)?.pointer;
        const targetOf = pointer ? groupChanges(moved, pointer) : undefined;
        const { sentOn } = this.tool as WorkflowChangeBoundsTool;
        const drawnIn = (element: GModelElement): GModelElement => (element as GChildElement).parent as GModelElement;
        const changes = targetOf ? moved.flatMap(element => {
            // One sent on, and not drawn again since, is no more in what it is drawn in: back there is a change too.
            const container = targetOf(element, element.bounds) ?? (sentOn.get(element.id) === drawnIn(element).id ? drawnIn(element) : undefined);
            return container ? [{ element, container }] : [];
        }) : [];
        changes.forEach(({ element }) => sentOn.set(element.id, drawnIn(element).id));
        if (changes.length === 0) {
            return super.handleMoveOnServer(target);
        }
        const stays = moved.filter(element => !changes.some(change => change.element === element));
        const places = [...this.handleMoveElementsOnServer(stays), ...this.handleMoveRoutingPointsOnServer(stays)];
        return [
            ...(places.length > 0 ? [CompoundOperation.create(places)] : []),
            CompoundOperation.create(asWritten(changes, change => change.element).map(({ element, container }) => ChangeContainerOperation.create({
                elementId: element.id, targetContainerId: container.id, location: absoluteOf(element)
            })))
        ];
    }
}

/**
 * `ChangeBoundsTool` wired with the threshold-aware listeners.
 *
 * Both listeners need it, and for different reasons: the feedback listener
 * decides whether the node visibly follows the pointer, the change-bounds
 * listener decides whether a move operation is sent to the server. Raising the
 * threshold on only the latter would leave the node drifting under the cursor
 * and then snapping back on release.
 */
@injectable()
export class WorkflowChangeBoundsTool extends ChangeBoundsTool {
    /** What each node that was dropped in another group is drawn in until the producer's document comes back: both by their ids. */
    readonly sentOn = new Map<string, string>();

    protected override createMoveMouseListener(): MouseListener {
        return new WorkflowFeedbackMoveMouseListener(this.forDrags());
    }

    protected override createChangeBoundsListener(): MouseListener & ISelectionListener {
        return new WorkflowChangeBoundsListener(this.forDrags());
    }

    /**
     * This tool as the two mouse listeners see it: with the rule of a drag,
     * which takes a node from one group to another. The key listener has the
     * bound rule, and so has any product that binds one of its own.
     */
    private forDrags(): this {
        if (!(restrictorOf(this) instanceof ContainedMovementRestrictor)) {
            return this;
        }
        // Where GLSP's own trackers of a move read the pointer.
        const tracker = (this.changeBoundsManager as { positionTracker?: { lastPositionOnDiagram?: Point } }).positionTracker;
        const movementRestrictor = { value: new BetweenGroupsMovementRestrictor({ place: () => tracker?.lastPositionOnDiagram }) };
        return Object.create(this, {
            changeBoundsManager: { value: Object.create(this.changeBoundsManager, { movementRestrictor }) }
        }) as this;
    }
}
