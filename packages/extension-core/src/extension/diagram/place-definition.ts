/**
 * The platform's side of a catalog's "Add to Diagram": the profile's
 * `placeDefinition` command, which the catalog (in the product's light
 * bundle) runs on the diagram editor in front.
 *
 * - `target`: what the editor shows, for the provider's `canPlace`: the file
 *   whose graph is drawn, the graph, and whether the view takes a node, as
 *   the diagram last told the host (`VIEW_STATE_MESSAGE`).
 * - `place`: the diagram is asked to create the node (`PlaceDefinitionAction`),
 *   which it sends as its palette's create operation, only where the editor
 *   still shows the view the `target` step gave (`checked`).
 *
 * The editor is the one of the document in the editor group the catalog
 * names (the group of the tab in front: when the catalog has the focus, the
 * editor in front is still the one last used in the editor area); of two
 * editors of one document in one group, the one used last.
 */
import {
    PlaceDefinitionAction,
    readOnlyViewRefusal,
    type DefinitionPlacementReply,
    type DefinitionPlacementRequest,
    type DiagramViewState,
    type PlacementArgument,
    type PlacementChecked
} from '@dialogram/shared';

/** One diagram editor, as the place command reads it. */
export interface PlacementEditor {
    clientId: string;
    documentUri: string;
    /** The editor group it is in. */
    viewColumn?: number;
    /** Rises each time the editor opens or becomes active. */
    lastActive: number;
    /** What the diagram last said of its view; absent before its first model. */
    viewState?: DiagramViewState;
    /** The file and graph the host keeps as what the editor shows. */
    shownSourceUri?: string;
    networkName?: string;
}

export interface PlacementHost {
    /** The diagram editors of a document. */
    editorsOf(documentUri: string): PlacementEditor[];
    /** Sends an action to a diagram editor's client. */
    dispatch(action: PlaceDefinitionAction.Action, clientId: string): void;
}

/** What the person is told when no diagram editor of the product is in front. */
export const NO_DIAGRAM_IN_FRONT = 'Open a diagram first: Add to Diagram puts a definition on the diagram in front.';

/** What the person is told when the diagram in front has not drawn its graph yet. */
export function notDrawnYet(label: string): string {
    return `The diagram in front has not drawn its graph yet: add ${label} again once it shows.`;
}

/** What the person is told when the diagram shows another view than the one the definition was checked for. */
export function viewChanged(label: string): string {
    return `The diagram in front showed another view once ${label} was checked: ${label} is not added. Add it again to check it for the view it shows now.`;
}

/** What the editor shows: the file whose graph is drawn, and the graph. */
function shownBy(editor: PlacementEditor, state: DiagramViewState): PlacementChecked {
    const view = state.view ?? editor.networkName;
    return { documentUri: editor.documentUri, uri: state.sourceUri ?? editor.shownSourceUri ?? editor.documentUri, ...(view ? { view } : {}) };
}

function isArguments(value: unknown): value is Record<string, PlacementArgument> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && Object.values(value).every(entry => ['string', 'number', 'boolean'].includes(typeof entry));
}

/** The editor a request names: of the document, in the group named, the one used last. */
export function editorOf(request: DefinitionPlacementRequest, host: PlacementHost): PlacementEditor | undefined {
    const editors = host.editorsOf(request.documentUri);
    const inGroup = request.viewColumn === undefined ? editors : editors.filter(editor => editor.viewColumn === request.viewColumn);
    const pool = inGroup.length > 0 ? inGroup : editors;
    return [...pool].sort((a, b) => b.lastActive - a.lastActive)[0];
}

/** The place command: the target of the diagram in front, or the placement sent to it. */
export function placeDefinition(raw: unknown, host: PlacementHost): DefinitionPlacementReply {
    const request = raw as Partial<DefinitionPlacementRequest> | undefined;
    if (!request || (request.step !== 'target' && request.step !== 'place') || typeof request.documentUri !== 'string') {
        return { ok: false, reason: NO_DIAGRAM_IN_FRONT };
    }
    const label = typeof request.label === 'string' && request.label !== '' ? request.label : 'the definition';
    const editor = editorOf(request as DefinitionPlacementRequest, host);
    if (!editor) {
        return { ok: false, reason: NO_DIAGRAM_IN_FRONT };
    }
    const state = editor.viewState;
    if (!state) {
        return { ok: false, reason: notDrawnYet(label) };
    }
    if (state.readOnly) {
        return { ok: false, reason: readOnlyViewRefusal(label) };
    }
    const shown = shownBy(editor, state);
    if (request.step === 'target') {
        return { ok: true, target: { ...shown, readOnly: false } };
    }
    const placement = request.placement;
    if (!placement || typeof placement.elementTypeId !== 'string' || placement.elementTypeId === ''
        || (placement.args !== undefined && !isArguments(placement.args))) {
        return { ok: false, reason: `${label} cannot be added to a diagram: its placement names no node.` };
    }
    // The view the provider said yes to, or none: a navigation between the check and now is no yes.
    const checked = request.checked;
    if (!checked || typeof checked !== 'object' || checked.documentUri !== shown.documentUri
        || checked.uri !== shown.uri || checked.view !== shown.view) {
        return { ok: false, reason: viewChanged(label) };
    }
    host.dispatch(PlaceDefinitionAction.create(placement.elementTypeId, { ...(placement.args ?? {}) }, label), editor.clientId);
    return { ok: true };
}
