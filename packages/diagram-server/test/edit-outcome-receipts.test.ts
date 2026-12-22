/**
 * The outcome of a panel's edit, said in a notification unless the panel
 * answers in time that a card showed it: once, whatever answers first.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'inversify';
import { ActionHandlerConstructor } from '@eclipse-glsp/server';
import { EditOutcomeReceiptAction } from '@dialogram/shared';
import { createWorkflowServerModules } from '../src/server/server-module';
import { EDIT_OUTCOME_RECEIPT_MS, EditOutcomeReceiptActionHandler, EditOutcomeReceipts } from '../src/server/edit-outcome-receipts';

afterEach(() => {
    vi.useRealTimers();
});

describe('EditOutcomeReceipts', () => {
    it('says nothing when the panel answers that a card showed it', () => {
        vi.useFakeTimers();
        const receipts = new EditOutcomeReceipts();
        const say = vi.fn();
        receipts.await('a', say);
        receipts.settle('a', true);
        vi.advanceTimersByTime(EDIT_OUTCOME_RECEIPT_MS * 2);
        expect(say).not.toHaveBeenCalled();
        expect(receipts.pending).toEqual([]);
    });

    it('says it at once when the panel answers that no card showed it, and once only', () => {
        vi.useFakeTimers();
        const receipts = new EditOutcomeReceipts();
        const say = vi.fn();
        receipts.await('a', say);
        receipts.settle('a', false);
        receipts.settle('a', true);
        receipts.settle('a', false);
        vi.advanceTimersByTime(EDIT_OUTCOME_RECEIPT_MS * 2);
        expect(say).toHaveBeenCalledTimes(1);
    });

    it('says it when no answer comes in time (the tab closed), and not again for a late answer', () => {
        vi.useFakeTimers();
        const receipts = new EditOutcomeReceipts();
        const say = vi.fn();
        receipts.await('a', say);
        vi.advanceTimersByTime(EDIT_OUTCOME_RECEIPT_MS - 1);
        expect(say).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(say).toHaveBeenCalledTimes(1);
        receipts.settle('a', false);
        expect(say).toHaveBeenCalledTimes(1);
    });

    it('settles each outcome by its own id', () => {
        vi.useFakeTimers();
        const receipts = new EditOutcomeReceipts();
        const first = vi.fn();
        const second = vi.fn();
        receipts.await('a', first);
        receipts.await('b', second);
        receipts.settle('b', true);
        vi.advanceTimersByTime(EDIT_OUTCOME_RECEIPT_MS);
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).not.toHaveBeenCalled();
    });
});

describe('the panel’s answer', () => {
    it('is handled by the session’s receipts, which every session binds once', async () => {
        const serverModule = createWorkflowServerModules({})[1] as unknown as { diagramModules: Map<string, unknown[]> };
        const container = new Container();
        container.load(...([...serverModule.diagramModules.values()][0] as any[]));
        const receipts = container.get(EditOutcomeReceipts);
        expect(container.get(EditOutcomeReceipts)).toBe(receipts);
        expect(container.getAll(ActionHandlerConstructor).flat()).toContain(EditOutcomeReceiptActionHandler);

        const handler = container.resolve(EditOutcomeReceiptActionHandler);
        expect(handler.actionKinds).toEqual([EditOutcomeReceiptAction.KIND]);
        const say = vi.fn();
        receipts.await('a', say);
        expect(await handler.execute(EditOutcomeReceiptAction.create('a', true))).toEqual([]);
        receipts.await('b', say);
        await handler.execute(EditOutcomeReceiptAction.create('b', false));
        expect(say).toHaveBeenCalledTimes(1);
        expect(receipts.pending).toEqual([]);
    });
});
