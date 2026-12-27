/**
 * A definition put on a diagram from a catalog of definitions ("Add to
 * Diagram"): the host asks the diagram editor in front to create the node
 * the definition's placement names (`DefinitionPlacement` of
 * `definition-catalog.ts`), and the diagram sends the create operation its
 * palette would send, at a free place in sight.
 */
import type { PlacementArgument } from './definition-catalog';

/**
 * The argument a create operation from a catalog carries, `true`: the
 * instance's name is the one the create handler would offer, taken without
 * asking (the person renames the node after, as any other). Every other
 * question of the handler is asked as for the palette.
 */
export const PLACED_FROM_CATALOG_ARG = 'placedFromCatalog';

/** Host to diagram: create a definition's node at a free place in sight. */
export namespace PlaceDefinitionAction {
    export const KIND = 'dialogram.placeDefinition';

    export interface Action {
        kind: typeof KIND;
        /** The node's element type, as the palette's row names it. */
        elementTypeId: string;
        /** The create operation's arguments. */
        args: Record<string, PlacementArgument>;
        /** The definition, as the person is told of it (`'A'`). */
        label: string;
    }

    export function is(action: unknown): action is Action {
        const candidate = action as Partial<Action> | undefined;
        return !!candidate && typeof candidate === 'object' && candidate.kind === KIND
            && typeof candidate.elementTypeId === 'string' && candidate.elementTypeId !== ''
            && !!candidate.args && typeof candidate.args === 'object'
            && typeof candidate.label === 'string';
    }

    export function create(elementTypeId: string, args: Record<string, PlacementArgument>, label: string): Action {
        return { kind: KIND, elementTypeId, args, label };
    }
}

/**
 * Diagram to host, at each model the diagram draws: what the view is, for
 * the host to answer a catalog's "Add to Diagram" with (the file the view
 * shows, its graph, and whether it takes a new node).
 */
export const VIEW_STATE_MESSAGE = 'dialogram.ui.viewState';

/** The payload of a {@link VIEW_STATE_MESSAGE}. */
export interface DiagramViewState {
    /** The file whose graph is drawn, as a URI (the host makes it of `workflowFile`). */
    sourceUri?: string;
    /** The file whose graph is drawn, as a path (`wf:workflowFile`): a nested view's own file. */
    workflowFile?: string;
    /** The graph's name, where the diagram says one. */
    view?: string;
    /** Whether the view takes no new node (`wf:readOnlyView`). */
    readOnly: boolean;
}

/** What the person is told when the view in front takes no new node. */
export function readOnlyViewRefusal(label: string): string {
    return `The diagram in front shows a view that takes no new node: ${label} is not added.`;
}
