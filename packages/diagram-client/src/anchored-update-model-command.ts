/**
 * The server's model update, with the view scrolled to what it changed: kept
 * on the node a toggle pressed (toggle-anchor.ts), or following what the
 * update added and what the reader saw (view-follow.ts).
 *
 * Kept apart from the anchor: this extends GLSP's update command at load, and
 * the toggles' mouse listeners, which only tell the anchor what was pressed,
 * load in places that have no GLSP runtime.
 */
import { inject, injectable, optional } from 'inversify';
import { FeedbackAwareUpdateModelCommand, TYPES } from '@eclipse-glsp/client';
import type { UpdateModelAction } from '@eclipse-glsp/protocol';
import { ViewportAnimation, type CommandExecutionContext, type GModelRoot } from '@eclipse-glsp/sprotty';
import { DiagramSurfaceHost } from './diagram-surface-host';
import { WorkflowNavigationUi } from './navigation-ui';
import { ToggleAnchor, absolutePosition, type Anchored, type Point } from './toggle-anchor';
import { ViewFollow, type FollowedViewport } from './view-follow';
import { modelViewportKey } from './viewport-preserving-set-model-command';

/** Where an element ends up, in diagram coordinates: each ancestor at the place a move takes it, or where it is. */
function finalPosition(element: any, finals: Map<unknown, Point>): Point {
    let x = 0;
    let y = 0;
    for (let at = element; at && at.parent && at.parent !== at; at = at.parent) {
        const position = finals.get(at) ?? at.position;
        x += position?.x ?? 0;
        y += position?.y ?? 0;
    }
    return { x, y };
}

/**
 * The server's update, with the view moved in the same animation that moves
 * the nodes:
 *
 * - when it is the model a toggle asked for, scrolled so that the node
 *   pressed stays still on screen;
 * - otherwise, when it moves out of sight what the reader saw, or adds
 *   something out of sight, panned (and zoomed out, if it must) just far
 *   enough to bring it in.
 *
 * Unanimated, the viewport is simply the new one. Over a surface with a view
 * of its own the viewport stays still.
 */
@injectable()
export class AnchoredUpdateModelCommand extends FeedbackAwareUpdateModelCommand {
    @inject(ToggleAnchor) @optional() protected readonly anchor?: ToggleAnchor;

    @inject(ViewFollow) @optional() protected readonly viewFollow?: ViewFollow;

    @inject(DiagramSurfaceHost) @optional() protected readonly surfaceHost?: DiagramSurfaceHost;

    // The canvas's buttons and trail read the root's arguments (its callers,
    // its runs, its errors), as the set command tells them. An update is how
    // a quiet redelivery arrives (the callers found after a cold open, an
    // agent's context): told only by the set, its arguments never reached
    // them. Unbound in a container without the stock features.
    @inject(WorkflowNavigationUi) @optional() protected readonly workflowNavUi?: WorkflowNavigationUi;

    private anchored: Anchored | undefined;

    private followed: FollowedViewport | undefined;

    constructor(@inject(TYPES.Action) action: UpdateModelAction) {
        super(action);
    }

    protected override performUpdate(oldRoot: GModelRoot, newRoot: GModelRoot, context: CommandExecutionContext): any {
        // Asked before the anchor takes its answer: a toggle's answer is the
        // anchor's to scroll, and the follow leaves it alone. Only in the
        // same view: another view's model adds every node it has.
        const sameView = oldRoot.id === newRoot.id && modelViewportKey(oldRoot) === modelViewportKey(newRoot);
        this.followed = sameView ? this.viewFollow?.follow(oldRoot, newRoot) : undefined;
        const anchored = this.anchor?.take(newRoot, oldRoot);
        this.anchored = this.surfaceHost?.ownView() ? undefined : anchored;
        if (this.anchored) {
            this.followed = undefined;
        }
        const result = super.performUpdate(oldRoot, newRoot, context);
        this.workflowNavUi?.onModelChanged(newRoot);
        const root = result as any;
        if (root && !(result instanceof Promise) && root.scroll) {
            if (this.anchored) {
                root.scroll = { ...this.anchored.scroll };
            } else if (this.followed) {
                root.scroll = { ...this.followed.scroll };
                root.zoom = this.followed.zoom;
            }
        }
        return result;
    }

    protected override createAnimations(data: any, root: GModelRoot, context: CommandExecutionContext): any[] {
        if (this.anchored && this.anchored.id !== this.anchored.pressed) {
            carryAcross(data, root, this.anchored);
        }
        const animations = super.createAnimations(data, root, context);
        const viewport = root as any;
        const to = this.anchored
            ? { scroll: this.anchored.scroll, zoom: viewport.zoom }
            : this.followed;
        if (to && viewport.scroll && typeof viewport.zoom === 'number') {
            animations.push(new ViewportAnimation(
                viewport,
                { scroll: { ...viewport.scroll }, zoom: viewport.zoom },
                { scroll: { ...to.scroll }, zoom: to.zoom },
                context
            ));
        }
        return animations;
    }
}

/**
 * A node opened into its frame, or a frame closed back into its node: two
 * ids, which the update matches to nothing, so neither moves. The one coming
 * in slides from where the one pressed was, and the one fading out slides to
 * where the new one goes: both stay under the pointer while the view pans.
 * Before the update's own moves are made into its animation, which then
 * carries these too; matched elements stand at their old places by then.
 */
export function carryAcross(data: any, root: any, anchored: Anchored): void {
    const moves: any[] = data.moves ?? (data.moves = []);
    const finals = new Map<unknown, Point>(moves.map(move => [move.element, move.toPosition]));
    const index = root?.index;
    const arriving = index?.getById?.(anchored.id);
    if (arriving?.position && !finals.has(arriving)) {
        const parent = arriving.parent ? absolutePosition(arriving.parent) : { x: 0, y: 0 };
        const from = { x: anchored.from.x - parent.x, y: anchored.from.y - parent.y };
        moves.push({ element: arriving, fromPosition: from, toPosition: { ...arriving.position } });
        arriving.position = { ...from };
    }
    const leaving = index?.getById?.(anchored.pressed);
    if (leaving?.position && leaving !== arriving && !finals.has(leaving)) {
        const parent = leaving.parent ? finalPosition(leaving.parent, finals) : { x: 0, y: 0 };
        moves.push({
            element: leaving,
            fromPosition: { ...leaving.position },
            toPosition: { x: anchored.to.x - parent.x, y: anchored.to.y - parent.y }
        });
    }
}
