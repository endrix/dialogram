/**
 * The outcome of an edit a panel asked for, handed to the panel
 * (`EditOutcomeAction`, see `@dialogram/shared`'s edit-outcome), and answered
 * to the server with whether a card showed it (`EditOutcomeReceiptAction`):
 * the server says it in a notification otherwise. Registered as a client
 * action, so the server's answer reaches the webview.
 */
import { inject, injectable } from 'inversify';
import type { IActionHandler } from '@eclipse-glsp/client';
import { EditOutcomeAction, EditOutcomeReceiptAction } from '@dialogram/shared';
import { PropertyPanel } from './property-panel';

@injectable()
export class EditOutcomeActionHandler implements IActionHandler {
    @inject(PropertyPanel)
    protected readonly panel!: PropertyPanel;

    handle(action: unknown): EditOutcomeReceiptAction.Action | void {
        if (EditOutcomeAction.is(action)) {
            return EditOutcomeReceiptAction.create(action.outcomeId, this.panel.editOutcomeArrived(action.outcomeId, action.outcome));
        }
    }
}
