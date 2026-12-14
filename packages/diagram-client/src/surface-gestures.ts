/**
 * What the viewer does otherwise over a diagram surface (`diagram-surface.ts`).
 *
 * A surface that takes the pointer (`press`) is asked before the viewer pans,
 * and what it dragged deselects nothing.
 *
 * A surface with a view of its own (`ownView`) gets the wheel, the drag of the
 * canvas and the keys that move and zoom the view (the arrows, + and -), and
 * the platform's viewport stays still. Everything that moves the viewport ends
 * in a command: a fit (`fit-clear-of-overlays.ts`), a centre
 * (`viewport-content.ts`), a set viewport (the wheel, the pan, the arrow keys,
 * the keyboard's zoom and an action's, a node toggled) and GLSP's reposition
 * (its search, its keyboard navigation). The last two are here. A model moves
 * the view without a command, to follow what it changed (`view-follow.ts`)
 * or to keep a toggled node in place (`anchored-update-model-command.ts`):
 * both ask the host first.
 *
 * Over any other surface, and without one, each of these is GLSP's own.
 */
import {
    GLSPScrollMouseListener,
    MoveViewportHandler,
    RankedSelectMouseListener,
    RepositionCommand,
    SetViewportCommand,
    ZoomHandler,
    ZoomMouseListener,
    type CommandExecutionContext,
    type CommandReturn,
    type ZoomAction
} from '@eclipse-glsp/client';
import type { GModelElement, GModelRoot, ICommand, MoveViewportAction, Viewport } from '@eclipse-glsp/sprotty';
import type { Action } from '@eclipse-glsp/protocol';
import { inject, injectable } from 'inversify';
import { DiagramSurfaceHost, asViewportRoot } from './diagram-surface-host';

/** The wheel: the surface's where it has a view of its own, else the viewer's zoom. */
@injectable()
export class SurfaceZoomMouseListener extends ZoomMouseListener {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override wheel(target: GModelElement, event: WheelEvent): Action[] {
        if (!this.surfaceHost.ownView()) {
            return super.wheel(target, event);
        }
        // As the viewer does where the wheel moves its view: the page itself neither scrolls nor zooms.
        event.preventDefault();
        this.surfaceHost.wheelOwnView(event);
        return [];
    }
}

/**
 * The press and the drag of the canvas. A press where no diagram element is
 * goes to the surface first, which may take it; what it leaves is a pan: of
 * the surface's own view where it has one, else the viewer's.
 */
@injectable()
export class SurfaceScrollMouseListener extends GLSPScrollMouseListener {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override mouseDown(target: GModelElement, event: MouseEvent): (Action | Promise<Action>)[] {
        if (event.button === 0 && this.surfaceHost.press(event, !!asViewportRoot(target))) {
            return [];
        }
        return super.mouseDown(target, event);
    }

    protected override dragCanvas(model: GModelRoot & Viewport, event: MouseEvent, last: { x: number; y: number }): Action[] {
        if (!this.surfaceHost.ownView()) {
            return super.dragCanvas(model, event, last);
        }
        this.lastScrollPosition = { x: event.pageX, y: event.pageY };
        this.surfaceHost.panOwnView(event.pageX - last.x, event.pageY - last.y);
        return [];
    }
}

/**
 * The button up where no diagram element is deselects all, unless the pointer
 * was dragged. A drag the surface took is one, and a press cancelled counts as
 * one, though this listener heard none of its moves.
 */
@injectable()
export class SurfaceSelectMouseListener extends RankedSelectMouseListener {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override mouseUp(target: GModelElement, event: MouseEvent): (Action | Promise<Action>)[] {
        this.hasDragged ||= this.surfaceHost.pressWasSpent();
        return super.mouseUp(target, event);
    }
}

/** CSS pixels of a view of its own for each one an arrow key moves the platform's: 40 for a key, as a browser scrolls a page, and 4 with Shift. */
const KEY_STEP = 4;

/** The arrow keys: they move the surface's view where it has one of its own. */
@injectable()
export class SurfaceMoveViewportHandler extends MoveViewportHandler {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override handle(action: MoveViewportAction): void | Action | ICommand {
        if (!this.surfaceHost.ownView()) {
            return super.handle(action);
        }
        this.surfaceHost.panOwnView(-action.moveX * KEY_STEP, -action.moveY * KEY_STEP);
    }
}

/** + and -: they zoom the surface's view where it has one of its own. */
@injectable()
export class SurfaceZoomHandler extends ZoomHandler {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override handle(action: ZoomAction): void | Action {
        if (!this.surfaceHost.ownView()) {
            return super.handle(action);
        }
        this.surfaceHost.zoomOwnView(action.zoomFactor);
    }
}

/** A viewport set by an action: not over a surface with a view of its own. */
@injectable()
export class SurfaceAwareSetViewportCommand extends SetViewportCommand {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override execute(context: CommandExecutionContext): CommandReturn {
        return this.surfaceHost.ownView() ? context.root : super.execute(context);
    }
}

/** An element brought in sight by GLSP: not over a surface with a view of its own. */
@injectable()
export class SurfaceAwareRepositionCommand extends RepositionCommand {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    protected override initialize(model: GModelRoot): void {
        if (!this.surfaceHost.ownView()) {
            super.initialize(model);
        }
    }
}
