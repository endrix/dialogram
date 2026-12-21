/**
 * The outcome of an edit sent back to the panel that asked for it
 * (`EditOutcomeAction`), said in a notification unless the panel answers that
 * a card the person can see showed it.
 *
 * The outcome goes to the webview, which may no longer be able to show it:
 * the person selected another element, the card is not drawn, the tab was
 * closed before the producer answered. Without a notification the outcome
 * would then be lost, and on a host that does not hear outcomes it was a
 * notification. So the server keeps the notification, and gives it up only
 * when the panel answers `shown` (`EditOutcomeReceiptAction`). An answer
 * `not shown` says it at once; no answer within `EDIT_OUTCOME_RECEIPT_MS`
 * (a webview that is gone, or one that does not answer) says it then.
 * Whatever comes first settles it, and what comes after is ignored: the
 * notification is shown at most once, and never when a card showed it in
 * time.
 *
 * Session-singleton beside {@link AgentEditOutcomeSink}: an id of one
 * diagram's panel never settles another's.
 */
import { inject, injectable } from 'inversify';
import { ActionHandler, type MaybePromise } from '@eclipse-glsp/server';
import type { Action } from '@eclipse-glsp/protocol';
import { EditOutcomeReceiptAction } from '@dialogram/shared';

/**
 * How long the server waits for the panel's answer. The answer is one
 * message each way between the host and its webview; the wait is long so
 * that a webview busy drawing a large diagram still answers in time, since a
 * late `shown` finds the notification already said.
 */
export const EDIT_OUTCOME_RECEIPT_MS = 5000;

@injectable()
export class EditOutcomeReceipts {
    private readonly awaited = new Map<string, { say: () => void; timer: ReturnType<typeof setTimeout> }>();

    /** Wait for the panel's answer to `outcomeId`; `say` is called unless it answers `shown` in time. */
    await(outcomeId: string, say: () => void, waitMs = EDIT_OUTCOME_RECEIPT_MS): void {
        this.settle(outcomeId, false);
        const timer = setTimeout(() => this.settle(outcomeId, false), waitMs);
        (timer as { unref?: () => void }).unref?.();
        this.awaited.set(outcomeId, { say, timer });
    }

    /** The panel answered (`shown`), or the outcome is not to be awaited any longer (`false`: say it now). */
    settle(outcomeId: string, shown: boolean): void {
        const entry = this.awaited.get(outcomeId);
        if (!entry) {
            return;
        }
        this.awaited.delete(outcomeId);
        clearTimeout(entry.timer);
        if (!shown) {
            entry.say();
        }
    }

    /** The outcomes still awaited, by id: for tests. */
    get pending(): readonly string[] {
        return [...this.awaited.keys()];
    }
}

/** The panel's answer to an outcome, settled in this session's {@link EditOutcomeReceipts}. */
@injectable()
export class EditOutcomeReceiptActionHandler implements ActionHandler {
    @inject(EditOutcomeReceipts)
    protected readonly receipts!: EditOutcomeReceipts;

    readonly actionKinds: string[] = [EditOutcomeReceiptAction.KIND];

    execute(action: Action): MaybePromise<Action[]> {
        if (EditOutcomeReceiptAction.is(action)) {
            this.receipts.settle(action.outcomeId, action.shown);
        }
        return [];
    }
}
