/**
 * A command that changes the layout and writes the layout record (a move, a
 * route, a layout), recorded as GLSP records one: its undo and its redo put
 * the model back as a patch. The record is written again after each, with
 * what the model then draws, so that an undone drop, or the nodes a grown
 * frame pushed, are where the window shows them at the next opening too.
 * A write that changes nothing is not made (layout-persistence-service.ts).
 */
import { GModelRecordingCommand, type GModelSerializer, type ModelState } from '@eclipse-glsp/server';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import { persistLayout } from './layout-snapshot';

export class LayoutRecordingCommand extends GModelRecordingCommand {
    constructor(
        modelState: ModelState,
        serializer: GModelSerializer,
        doExecute: () => void | Promise<void>,
        protected readonly layoutPersistence: LayoutPersistenceService
    ) {
        super(modelState, serializer, doExecute);
    }

    override async undo(): Promise<void> {
        await super.undo();
        await this.writeRecord();
    }

    override async redo(): Promise<void> {
        await super.redo();
        await this.writeRecord();
    }

    private async writeRecord(): Promise<void> {
        try {
            await persistLayout(this.modelState, this.layoutPersistence, { noteInMeta: false });
        } catch (error) {
            console.warn('[dialogram] the layout record could not be written after an undo or a redo:', error);
        }
    }
}
