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

/**
 * The prefix of a create operation's argument that is passed to the
 * producer's create as it is (`nodeArg:<name>`: `<name>` and its value, a
 * string): what a catalog's row knows of the definition that the type's
 * name alone does not say (the file it is defined in, say).
 */
export const NODE_ARG_PREFIX = 'nodeArg:';

/**
 * The argument naming the feature flag of the producer's capabilities that
 * the `nodeArg:` arguments need: they are passed only where the placement
 * names one and the producer declares it `true`. With none named, none are
 * passed: a producer that takes fixed arguments fails the whole create on a
 * name it does not know.
 */
export const NODE_ARGS_FEATURE_ARG = 'nodeArgsFeature';

/**
 * The arguments `args` passes to the producer's create (`nodeArg:<name>`,
 * each a non-blank string), given the producer's feature flags: none unless
 * `nodeArgsFeature` names a flag the producer declares `true`, and never one
 * of `reserved`, the names the create handler and its picked arguments use
 * (a placement adds to the create, it never takes the place of the
 * handler's own).
 */
export function nodeArgsOf(
    args: Record<string, unknown> | undefined,
    features: Readonly<Record<string, boolean>> | undefined,
    reserved: readonly string[] = []
): Record<string, string> {
    const out: Record<string, string> = {};
    const needs = args?.[NODE_ARGS_FEATURE_ARG];
    if (!args || typeof needs !== 'string' || needs === '' || features?.[needs] !== true) {
        return out;
    }
    for (const [key, value] of Object.entries(args)) {
        const name = key.slice(NODE_ARG_PREFIX.length);
        if (key.startsWith(NODE_ARG_PREFIX) && name !== '' && !reserved.includes(name) && typeof value === 'string' && value.trim() !== '') {
            out[name] = value;
        }
    }
    return out;
}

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
