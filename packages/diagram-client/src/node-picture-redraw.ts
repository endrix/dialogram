/**
 * The diagram drawn again once a node's picture copy is made or has failed
 * (node-picture-thumbnails.ts): the copy is asked for as the node is drawn,
 * and is there only after the answer and the decode.
 *
 * A command that changes nothing of the model and returns it, which is what
 * makes the viewer draw it again: no undo entry (a feedback command), no
 * round trip to the server, no layout.
 */
import { FeedbackCommand, TYPES, type IActionDispatcher, type IDiagramStartup } from '@eclipse-glsp/client';
import type { Action, CommandExecutionContext, GModelRoot } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';
import { setPictureRedraw } from './node-picture-thumbnails';
import { installSoundControls } from './node-sound-player';

export interface RedrawPicturesAction extends Action {
    kind: typeof RedrawPicturesAction.KIND;
}

export namespace RedrawPicturesAction {
    export const KIND = 'dialogram.redrawPictures';

    export function create(): RedrawPicturesAction {
        return { kind: KIND };
    }
}

@injectable()
export class RedrawPicturesCommand extends FeedbackCommand {
    static readonly KIND = RedrawPicturesAction.KIND;

    constructor(@inject(TYPES.Action) protected readonly action: RedrawPicturesAction) {
        super();
    }

    execute(context: CommandExecutionContext): GModelRoot {
        return context.root;
    }
}

/** Hands the container's dispatcher to the copies, once there is one, and the players' controls to the page. Several copies made at once draw the diagram once. */
@injectable()
export class NodePictureRedrawStartup implements IDiagramStartup {
    @inject(TYPES.IActionDispatcher)
    protected readonly dispatcher!: IActionDispatcher;

    private queued = false;
    private controls = false;

    postModelInitialization(): void {
        if (!this.controls) {
            this.controls = true;
            installSoundControls();
        }
        setPictureRedraw(() => {
            if (this.queued) {
                return;
            }
            this.queued = true;
            queueMicrotask(() => {
                this.queued = false;
                void this.dispatcher.dispatch(RedrawPicturesAction.create());
            });
        });
    }
}
