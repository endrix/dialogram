/**
 * A command that changes the layout and writes the layout record (a move, a
 * route, a layout), recorded as GLSP records one: its undo and its redo put
 * the model back as a patch. The record is written again after each, with
 * what the model then draws, so that an undone drop, or the nodes a grown
 * frame pushed, are where the window shows them at the next opening too.
 * A write that changes nothing is not made (layout-persistence-service.ts).
 *
 * A command belongs to the view it was made in: the record that view writes
 * (a file and a network; a nested instance's own) and the drawing its patch
 * was taken on. The stack outlives a load (another instance shown in place,
 * a source changed on disk), and a patch names places in the drawing's
 * tree: applied to another drawing, it moves whatever stands there, and
 * writes it into a record that view never had. So an undo or a redo acts
 * only while the view shown is the command's and its drawing holds the
 * same elements in the same order. Else it does nothing, says why
 * (`refusal`), and stays the edit to undo or redo (command-stack.ts): back
 * in its view, it acts.
 */
import { CompoundCommand, GModelRecordingCommand, type Command, type GModelElement, type GModelSerializer, type ModelState } from '@eclipse-glsp/server';
import { WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import type { CommandThatMayJoin, CommandThatMayRefuse } from './command-stack';
import { awaitedPlaces, awaitPlace, persistLayout, type Point } from './layout-snapshot';
import { layoutTargetOf } from './layout-target';

/** What a command is made on: the record the view writes, and the drawing's elements in order. */
interface View {
    target?: string;
    networkId?: string;
    elements: string;
}

export class LayoutRecordingCommand extends GModelRecordingCommand implements CommandThatMayRefuse, CommandThatMayJoin {
    private made?: View;
    /** Where the nodes that wait for a drawing were to be, and are now, for each that it moved (`moveAwaited`), by key. */
    private awaited: Array<{ key: string; from: Point; to: Point }> = [];
    private left?: string;
    private refusedWith?: string;
    /**
     * A drop (`drop`), or the routes the diagram asks for once a drop has
     * landed (`routesAfterADrop`): the second is one edit with the first.
     */
    role?: 'drop' | 'routesAfterADrop';

    constructor(
        modelState: ModelState,
        serializer: GModelSerializer,
        doExecute: () => void | Promise<void>,
        protected readonly layoutPersistence: LayoutPersistenceService
    ) {
        super(modelState, serializer, doExecute);
    }

    override async execute(): Promise<void> {
        const before = this.viewNow();
        const waited = awaitedPlaces(this.modelState);
        await super.execute();
        this.awaited = [...awaitedPlaces(this.modelState)].flatMap(([key, { at }]) => {
            const from = waited.get(key)?.at;
            return from && from !== at ? [{ key, from, to: at }] : [];
        });
        this.made = before;
        this.left = this.viewNow().elements;
    }

    override async undo(): Promise<void> {
        await this.putBack('undo', this.left, () => super.undo());
    }

    override async redo(): Promise<void> {
        await this.putBack('redo', this.made?.elements, () => super.redo());
    }

    /**
     * Executed, whether it left the drawing as it was (the routes a drop
     * asks for once more after the drop has routed them): such a command
     * is not put on the stack, where an undo would spend itself on it and
     * show nothing.
     */
    changedNothing(): boolean {
        const patch = (this as unknown as { redoPatch?: unknown[] }).redoPatch;
        return Array.isArray(patch) && patch.length === 0 && this.awaited.length === 0;
    }

    /**
     * Whether it is one edit with `previous`: the routes asked for once the
     * drop just before it, in the same view and on its drawing, has landed.
     * A drop the client sends with others (a compound operation) is the
     * last part of `previous`.
     */
    joins(previous: Command): boolean {
        let last: Command | undefined = previous;
        while (last instanceof CompoundCommand) {
            const parts = (last as unknown as { commands: Command[] }).commands;
            last = parts[parts.length - 1];
        }
        return this.role === 'routesAfterADrop' && last instanceof LayoutRecordingCommand && last.role === 'drop'
            && last.made !== undefined && last.made.target === this.made?.target && last.left === this.made?.elements;
    }

    /** After `undo` or `redo`: true when it did nothing. */
    refused(): boolean {
        return this.refusedWith !== undefined;
    }

    /** After an `undo` or a `redo` that did nothing: why, in words for the person who asked. */
    refusal(): string | undefined {
        return this.refusedWith;
    }

    /** The patch applied, and the record written, while the view is the command's and its drawing the one the patch was taken on (`elements`). */
    private async putBack(phase: 'undo' | 'redo', elements: string | undefined, apply: () => Promise<void>): Promise<void> {
        this.refusedWith = undefined;
        const now = this.viewNow();
        if (this.made && now.target !== this.made.target) {
            this.refusedWith = `Nothing to ${phase} in this view: the last layout change was made in another view (${this.made.networkId}). Open that view to ${phase} it.`;
            return;
        }
        if (elements !== undefined && now.elements !== elements) {
            this.refusedWith = `Cannot ${phase} the last layout change: the diagram has changed since it was made.`;
            return;
        }
        try {
            await apply();
        } catch (error) {
            console.warn(`[dialogram] the layout change could not be ${phase === 'undo' ? 'undone' : 'redone'}:`, error);
            this.refusedWith = `Cannot ${phase} the last layout change: the diagram has changed since it was made.`;
            return;
        }
        for (const { key, from, to } of this.awaited) {
            const place = awaitedPlaces(this.modelState).get(key);
            awaitPlace(this.modelState, key, place && { ...place, at: phase === 'undo' ? from : to });
        }
        await this.writeRecord();
    }

    private viewNow(): View {
        const diagramModel = this.modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
        const target = diagramModel ? layoutTargetOf(diagramModel) : undefined;
        return {
            target: target ? `${target.filePath}\n${target.networkId}` : undefined,
            networkId: target?.networkId,
            elements: elementsOf(this.modelState.root)
        };
    }

    private async writeRecord(): Promise<void> {
        try {
            await persistLayout(this.modelState, this.layoutPersistence, { noteInMeta: false });
        } catch (error) {
            console.warn('[dialogram] the layout record could not be written after an undo or a redo:', error);
        }
    }
}

/** The ids of `root`'s tree, each with how many children it holds, in the order a patch's places count them. */
function elementsOf(root: GModelElement | undefined): string {
    const ids: string[] = [];
    const visit = (element: GModelElement): void => {
        const children = (element as { children?: GModelElement[] }).children ?? [];
        ids.push(`${element.id} ${children.length}`);
        children.forEach(visit);
    };
    if (root) {
        visit(root);
    }
    return ids.join('\n');
}
