/**
 * An edit says what it was begun on: the versions of the source, and the view,
 * of the drawing the person made it on (`@dialogram/shared`,
 * source-revisions.ts).
 *
 * The diagram is drawn again, or another is opened in the editor, while an edit
 * is on its way to the server, or while the person answers a prompt, types in
 * the property panel or reads the context menu, and the ids the edit names may
 * be others' in the new drawing. So both are taken here: as an operation leaves
 * for the server, and, for the entries of a context menu, for what a prompt
 * asks (editing-action-handlers.ts) and for what the property panel sends, from
 * the drawing the menu, the prompt or the panel was made of. A drawing whose
 * producer says no versions gives an operation its view alone.
 */
import { GLSPModelSource, TYPES, contextMenuModule, type IActionDispatcher, type IModelChangeService } from '@eclipse-glsp/client';
import { ContextMenuProviderRegistry, Operation, type Action, type GModelRoot, type Point } from '@eclipse-glsp/sprotty';
import { begunOn } from '@dialogram/shared';
import { Container, ContainerModule, inject, injectable, type interfaces } from 'inversify';

/** GLSP's, which sends each operation with what the drawing shown says, unless it says another. */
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

/** `dispatcher`, whose actions are begun on the drawing that `drawing` gives as each is sent. */
export function sendingFrom(drawing: () => unknown, dispatcher: IActionDispatcher): IActionDispatcher {
    return new Proxy(dispatcher, {
        get: (sender, name) => {
            if (name === 'dispatch') {
                return (action: Action) => sender.dispatch(begunOn(action, drawing()));
            }
            if (name === 'dispatchAll') {
                return (actions: Action[]) => sender.dispatchAll(actions.map(action => begunOn(action, drawing())));
            }
            const value = Reflect.get(sender, name, sender);
            return typeof value === 'function' ? value.bind(sender) : value;
        }
    });
}

/**
 * The model source above in place of GLSP's. Loaded right after GLSP's default
 * modules: a module of a product's that binds one of its own comes later, and
 * that one is used. (One that is to say what its edits were begun on extends
 * the class above.)
 */
export const modelSourceModule = new ContainerModule((_bind, _unbind, isBound, rebind) => {
    if (isBound(GLSPModelSource)) {
        rebind(GLSPModelSource).to(WorkflowModelSource as never).inSingletonScope();
    }
});

/**
 * GLSP's context menu with the registry above in place of its own, or with a
 * product's where a module loaded before has bound one. It stands where a
 * product lists GLSP's (`withMenuModule`): a module after that rebinds the
 * registry, as it does GLSP's.
 */
export const menuModule = new ContainerModule((bind, unbind, isBound, ...others) => {
    const registry = TYPES.IContextMenuProviderRegistry;
    if (!isBound(registry)) {
        bind(registry).to(WorkflowContextMenuProviderRegistry as never);
    }
    // GLSP's own is bound in a container nobody asks: a second one of a name is an error.
    const aside = new Container();
    const bindOthers = (id: interfaces.ServiceIdentifier) => (id === registry ? aside : { bind }).bind(id);
    (contextMenuModule as unknown as ContainerModule).registry(bindOthers as interfaces.Bind, unbind, isBound, ...others);
});

/** `configured`, in order, with the menu above wherever GLSP's own is listed. */
export function withMenuModule<C>(configured: readonly C[]): C[] {
    const ours = <M>(module: M): M => (module as unknown) === contextMenuModule ? menuModule as unknown as M : module;
    return configured.map(each => {
        const { add } = each as { add?: unknown };
        return add === undefined ? ours(each) : { ...each, add: Array.isArray(add) ? add.map(ours) : ours(add) };
    });
}
