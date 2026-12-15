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
    MoveViewportKeyListener,
    RankedSelectMouseListener,
    RepositionCommand,
    SetViewportCommand,
    ZoomAction,
    ZoomFactors,
    ZoomHandler,
    ZoomKeyListener,
    ZoomMouseListener,
    type CommandExecutionContext,
    type CommandReturn
} from '@eclipse-glsp/client';
import type { GModelElement, GModelRoot, ICommand, Viewport } from '@eclipse-glsp/sprotty';
import { CenterAction, MoveViewportAction, type Action } from '@eclipse-glsp/protocol';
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

/**
 * CSS pixels an arrow key moves a view of its own: 40, as a browser scrolls a
 * page, and 4 with Shift. The key moves by GLSP's grid, and by 1 with Shift
 * (`SurfaceMoveViewportKeyListener`), so a move of 1 is the fine step
 * whatever grid a product binds (a grid of 1 has no other).
 */
const KEY_STEP = { coarse: 40, fine: 4 };
const keyStep = (move: number): number => (move === 0 ? 0 : Math.sign(move) * (Math.abs(move) === 1 ? KEY_STEP.fine : KEY_STEP.coarse));

/** The arrow keys: they move the surface's view where it has one of its own. */
@injectable()
export class SurfaceMoveViewportHandler extends MoveViewportHandler {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override handle(action: MoveViewportAction): void | Action | ICommand {
        if (!this.surfaceHost.ownView()) {
            return super.handle(action);
        }
        this.surfaceHost.panOwnView(-keyStep(action.moveX), -keyStep(action.moveY));
    }
}

/** Which way each arrow moves the viewport: the content goes the other. */
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] };

/**
 * The arrow keys over a view of its own: they move it whatever GLSP has
 * selected, since such a view does not show the graph and nothing selected
 * there is seen to take the keys. With Shift a step is a fine one; GLSP hears
 * an arrow with no modifier only. GLSP's own everywhere else.
 */
@injectable()
export class SurfaceMoveViewportKeyListener extends MoveViewportKeyListener {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override keyDown(element: GModelElement, event: KeyboardEvent): Action[] {
        if (!this.surfaceHost.ownView()) {
            return super.keyDown(element, event);
        }
        const arrow = ARROWS[event.code];
        if (!arrow || event.ctrlKey || event.altKey || event.metaKey) {
            return [];
        }
        const step = event.shiftKey ? { x: 1, y: 1 } : this.grid;
        return [MoveViewportAction.create({ moveX: arrow[0] * step.x, moveY: arrow[1] * step.y })];
    }
}

/**
 * + and -, and Ctrl+0, over a view of its own: the view's zoom and its Center
 * whatever GLSP has selected, which such a view does not show. A Center that
 * names elements is of the graph (`SurfaceAwareCenterCommand`), so the key's
 * names none. GLSP's own everywhere else.
 */
@injectable()
export class SurfaceZoomKeyListener extends ZoomKeyListener {
    @inject(DiagramSurfaceHost)
    protected readonly surfaceHost!: DiagramSurfaceHost;

    override keyDown(element: GModelElement, event: KeyboardEvent): Action[] {
        if (!this.surfaceHost.ownView()) {
            return super.keyDown(element, event);
        }
        if (this.matchesZoomOutKeystroke(event)) {
            return [ZoomAction.create({ zoomFactor: ZoomFactors.DEFAULT.out })];
        }
        if (this.matchesZoomInKeystroke(event)) {
            return [ZoomAction.create({ zoomFactor: ZoomFactors.DEFAULT.in })];
        }
        return this.matchesMinZoomLevelKeystroke(event) ? [CenterAction.create([])] : [];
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
