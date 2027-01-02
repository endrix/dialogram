/**
 * An edit says which versions of the source it was begun on: those of the
 * drawing the person made it on (`@dialogram/shared`, source-revisions.ts).
 *
 * The diagram is drawn again while an edit is on its way to the server, or
 * while the person answers a prompt or reads the context menu, and the ids
 * the edit names may be others' in the new drawing. So the versions are taken
 * here: as an operation leaves for the server, and, for the entries of a
 * context menu and for what a prompt asks (editing-action-handlers.ts), from
 * the drawing the menu or the prompt was opened on. A drawing whose producer
 * says no versions adds nothing to an operation.
 */
import { GLSPModelSource, TYPES, type IModelChangeService } from '@eclipse-glsp/client';
import { ContextMenuProviderRegistry, Operation, type Action, type GModelRoot, type Point } from '@eclipse-glsp/sprotty';
import { begunOn } from '@dialogram/shared';
import { inject, injectable } from 'inversify';

/** GLSP's, which sends each operation with the versions of the drawing shown, unless it says others. */
@injectable()
export class WorkflowModelSource extends GLSPModelSource {
    @inject(TYPES.IModelChangeService)
    protected readonly modelChanges!: IModelChangeService;

    override forwardToServer(action: Action): void {
        super.forwardToServer(Operation.is(action) ? begunOn(action, this.modelChanges.currentRoot) : action);
    }
}

type MenuItem = Awaited<ReturnType<ContextMenuProviderRegistry['getItems']>>[number];

/** GLSP's, whose entries do what they say to the drawing the menu was asked for on. */
@injectable()
export class WorkflowContextMenuProviderRegistry extends ContextMenuProviderRegistry {
    override async getItems(root: Readonly<GModelRoot>, lastMousePosition?: Point): Promise<MenuItem[]> {
        const begun = (entry: MenuItem): MenuItem => ({
            ...entry,
            ...(entry.actions ? { actions: entry.actions.map(action => begunOn(action, root)) } : {}),
            ...(entry.children ? { children: entry.children.map(begun) } : {})
        });
        return (await super.getItems(root, lastMousePosition)).map(begun);
    }
}
