/**
 * The `+` and `−` of a node that opens in place, for a product that composes
 * its own client and not the stock features (mlir-viewer). A press sends
 * `ToggleNodeOpenOperation`, which the product's server answers, and the
 * view is scrolled so the node pressed stays where it was on screen. The
 * stock features bind the same (`bindNodeOpenToggle`), and a product that
 * loads both gets them once. The bus toggle stays with the stock features.
 *
 * It loads after GLSP's default modules, as `createDiagramContainer` loads a
 * product's features: the update command it replaces is theirs.
 */
import { BindingContext, FeedbackAwareUpdateModelCommand, TYPES, bindAsService } from '@eclipse-glsp/client';
import { ContainerModule } from 'inversify';
import { AnchoredUpdateModelCommand } from './anchored-update-model-command';
import { NodeOpenToggleMouseListener } from './node-open-toggle';
import { ToggleAnchor } from './toggle-anchor';

/**
 * The anchor a toggle's answer is scrolled by, and the update command that
 * scrolls in the same animation as the nodes move. GLSP's default module
 * binds the update command; a container built without it (a module test)
 * gets it bound here.
 */
export function bindToggleAnchor(context: Omit<BindingContext, 'unbind'>): void {
    if (context.isBound(ToggleAnchor)) {
        return;
    }
    context.bind(ToggleAnchor).toSelf().inSingletonScope();
    context.bind(TYPES.IGModelRootListener).toService(ToggleAnchor);
    if (context.isBound(FeedbackAwareUpdateModelCommand)) {
        context.rebind(FeedbackAwareUpdateModelCommand).to(AnchoredUpdateModelCommand);
    } else {
        context.bind(FeedbackAwareUpdateModelCommand).to(AnchoredUpdateModelCommand);
    }
}

/** The node toggle's listener and the anchor that keeps the node pressed in place. */
export function bindNodeOpenToggle(context: Omit<BindingContext, 'unbind'>): void {
    bindToggleAnchor(context);
    if (!context.isBound(NodeOpenToggleMouseListener)) {
        bindAsService(context, TYPES.MouseListener, NodeOpenToggleMouseListener);
    }
}

/** `bindNodeOpenToggle` as a module, for a product's `features`. */
export const nodeOpenToggleModule = new ContainerModule((bind, unbind, isBound, rebind) => {
    bindNodeOpenToggle({ bind, isBound, rebind });
});
