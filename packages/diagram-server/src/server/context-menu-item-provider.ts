import { inject, injectable } from 'inversify';
import { ContextMenuItemProvider, ModelState } from '@eclipse-glsp/server';
import {
    Args,
    DeleteElementOperation,
    LayoutOperation,
    MenuItem,
    NavigateToExternalTargetAction,
    Point
} from '@eclipse-glsp/protocol';
import {
    EditScopeOperation,
    groupEditsOf,
    isBoundaryNodeType,
    hierarchyTrailTo,
    isInactive,
    NodeActionAction,
    parseNodeActions,
    WorkflowDiagramMetadata,
    WorkflowDiagramTypes,
    type HierarchyCrumb,
    type HierarchyOutlineEntry
} from '@dialogram/shared';

const SHOW_OPTIONS_ARG = 'jsonOpenerOptions';
const NAVIGATE_PREFER_DEFINITION_ARG = 'wf:navigatePreferDefinition';
const NAVIGATE_SOURCE_URI_ARG = 'wf:navigateSourceUri';
const NAVIGATE_SOURCE_RANGE_ARG = 'wf:navigateSourceRange';
const NAVIGATE_SYMBOL_ARG = 'wf:navigateSymbol';
// The target is the definition itself, named by the producer: the host opens it as it is.
const NAVIGATE_TARGET_IS_DEFINITION_ARG = 'wf:navigateTargetIsDefinition';

import { VIEW_ARG, parseViewArg, parseViewsMeta } from './graph-load-request-options';
import { hasNodeToLayOut } from './layout-snapshot';

const PROMPT_LABEL_EDIT_KIND = 'dialogram.promptLabelEdit';
const EDIT_PARAMETERS_KIND = 'dialogram.editParameters';
const PROMPT_RENAME_ENTITY_KIND = 'dialogram.promptRenameEntity';
const RERUN_FROM_HERE_KIND = 'dialogram.rerunFromHere';
const OPEN_IN_OWN_EDITOR_KIND = 'dialogram.openInOwnEditor';
/** The context-menu items that write to the source: a read-only view leaves them out. */
const EDITING_MENU_ITEMS: ReadonlySet<string> = new Set([
    'dialogram.removeBoundaryPort',
    'dialogram.renameBoundaryPort',
    'dialogram.changeBoundaryPortType',
    'dialogram.renameEntity',
    'dialogram.duplicate',
    'dialogram.editParameters'
]);
/** The menu's group of what the producer of a frame offers on it: each of them writes to the source too. */
const FRAME_EDITS_GROUP = 'frame-edits';
const GO_TO_ERROR_KIND = 'dialogram.goToError';
const OPEN_VIEW_KIND = 'dialogram.openView';

/** The background menu's submenu of layouts (Default, Compact, Serpentine Mesh, Untangled, Free Ports). */
export const LAYOUT_MENU_ID = 'dialogram.layout';

/**
 * "Go to Error": the action that opens the view where the shown run failed and
 * selects the node that did, built from the hierarchy on the root (`wf:hierarchy`)
 * and the failure's instance path (`wf:errorPath`). Nothing when the root does
 * not carry both, or the failure is already in the view shown.
 */
export function goToErrorAction(rootArgs: Args | undefined): { kind: string; trail: HierarchyCrumb[]; nodeName: string } | undefined {
    const errorPath = rootArgs?.['wf:errorPath'] as unknown;
    const rawHierarchy = rootArgs?.['wf:hierarchy'];
    if (!Array.isArray(errorPath) || errorPath.length === 0 || typeof rawHierarchy !== 'string') {
        return undefined;
    }
    let outline: HierarchyOutlineEntry;
    try {
        outline = JSON.parse(rawHierarchy);
    } catch {
        return undefined;
    }
    const viewPath = (() => {
        try {
            const trail = JSON.parse(String(rootArgs?.['wf:navTrail'] ?? '[]'));
            return Array.isArray(trail)
                ? trail.map((c: any) => (typeof c?.workflowInstanceName === 'string' ? c.workflowInstanceName : '')).filter(Boolean)
                : [];
        } catch {
            return [];
        }
    })();
    const parentPath = (errorPath as string[]).slice(0, -1);
    if (parentPath.join('/') === viewPath.join('/')) {
        return undefined;
    }
    const trail = hierarchyTrailTo(outline, outline.sourceUri ?? '', parentPath);
    if (!trail) {
        return undefined;
    }
    return { kind: GO_TO_ERROR_KIND, trail, nodeName: (errorPath as string[])[errorPath.length - 1] };
}
const LAYOUT_BOUNDARY_FLOW_KIND = 'dialogram.layoutBoundaryFlow';
const LAYOUT_SERPENTINE_MESH_KIND = 'dialogram.layoutSerpentineMesh';
const LAYOUT_UNTANGLED_KIND = 'dialogram.layoutUntangled';
const LAYOUT_FREE_PORTS_KIND = 'dialogram.layoutFreePorts';
const WORKFLOW_SOURCE_URI_ARG = 'wf:workflowSourceUri';
const WORKFLOW_SOURCE_RANGE_ARG = 'wf:workflowSourceRange';

type SerializedPosition = { line: number; character: number };
type SerializedRange = { start: SerializedPosition; end: SerializedPosition };

type NavigationTarget = {
    uri: string;
    range?: SerializedRange;
    /** The producer named this as the element's definition (`REFERENCED_IS_DEFINITION`). */
    isDefinition?: boolean;
};

function isSerializedPosition(value: unknown): value is SerializedPosition {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const v = value as Record<string, unknown>;
    return typeof v.line === 'number' && typeof v.character === 'number';
}

function isSerializedRange(value: unknown): value is SerializedRange {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const v = value as Record<string, unknown>;
    return isSerializedPosition(v.start) && isSerializedPosition(v.end);
}

function declarationTargetFromElement(element: unknown, fallbackSourceUri: string): NavigationTarget | undefined {
    let current: any = element;
    while (current) {
        const args: Args | undefined = current.args;
        const range = args?.[WorkflowDiagramMetadata.SOURCE_RANGE];
        if (isSerializedRange(range)) {
            return { uri: fallbackSourceUri, range };
        }
        current = current.parent;
    }
    return undefined;
}

function sourceTargetFromElement(element: unknown, fallbackSourceUri: string): NavigationTarget | undefined {
    let current: any = element;
    while (current) {
        const args: Args | undefined = current.args;

        const referencedUri = args?.[WorkflowDiagramMetadata.REFERENCED_URI];
        const referencedRange = args?.[WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE];
        if (typeof referencedUri === 'string') {
            const isDefinition = args?.[WorkflowDiagramMetadata.REFERENCED_IS_DEFINITION] === true ? { isDefinition: true } : {};
            if (isSerializedRange(referencedRange)) {
                return { uri: referencedUri, range: referencedRange, ...isDefinition };
            }
            return { uri: referencedUri, ...isDefinition };
        }

        const range = args?.[WorkflowDiagramMetadata.SOURCE_RANGE];
        if (isSerializedRange(range)) {
            return { uri: fallbackSourceUri, range };
        }

        current = current.parent;
    }

    return undefined;
}

function workflowDefinitionTargetFromRoot(rootElement: unknown, fallbackSourceUri: string): NavigationTarget | undefined {
    if (!rootElement || typeof rootElement !== 'object') {
        return undefined;
    }

    const args = (rootElement as { args?: Args }).args;
    const explicitUri = typeof args?.[WORKFLOW_SOURCE_URI_ARG] === 'string'
        ? (args?.[WORKFLOW_SOURCE_URI_ARG] as string)
        : fallbackSourceUri;
    const explicitRange = args?.[WORKFLOW_SOURCE_RANGE_ARG];

    if (isSerializedRange(explicitRange)) {
        return { uri: explicitUri, range: explicitRange };
    }

    if (typeof explicitUri === 'string' && explicitUri.trim() !== '') {
        return { uri: explicitUri };
    }

    return undefined;
}

/** Whether two source URIs name the same file, ignoring query and fragment. */
function sameSourceFile(a: string, b: string): boolean {
    const strip = (uri: string): string => uri.trim().replace(/[?#].*$/, '');
    return strip(a) === strip(b);
}

function displayNameFromQualifiedName(qualifiedName: string): string {
    const afterDots = qualifiedName.split('.').pop() ?? qualifiedName;
    const parts = afterDots.split('__');
    return parts.length > 0 ? parts[parts.length - 1] : afterDots;
}

function navigationSymbolFromElement(element: unknown): string | undefined {
    let current: any = element;
    while (current) {
        const args: Args | undefined = current.args;

        const referencedEntityName = args?.[WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME];
        if (typeof referencedEntityName === 'string' && referencedEntityName.trim() !== '') {
            return displayNameFromQualifiedName(referencedEntityName.trim());
        }

        const entityType = args?.[WorkflowDiagramMetadata.ENTITY_TYPE];
        if (typeof entityType === 'string' && entityType.trim() !== '') {
            return displayNameFromQualifiedName(entityType.trim());
        }

        const entityName = args?.[WorkflowDiagramMetadata.ENTITY_NAME];
        if (typeof entityName === 'string' && entityName.trim() !== '') {
            return displayNameFromQualifiedName(entityName.trim());
        }

        current = current.parent;
    }

    return undefined;
}

function toNavigateAction(
    target: NavigationTarget,
    preferDefinitionFrom?: NavigationTarget,
    symbolHint?: string
): ReturnType<typeof NavigateToExternalTargetAction.create> {
    const preferSourceUri = preferDefinitionFrom?.uri;
    const preferSourceRange = preferDefinitionFrom?.range;
    const symbol = typeof symbolHint === 'string' && symbolHint.trim() !== ''
        ? symbolHint.trim()
        : undefined;

    return NavigateToExternalTargetAction.create({
        uri: target.uri,
        args: {
            [SHOW_OPTIONS_ARG]: JSON.stringify({
                ...(target.range ? { selection: target.range } : {}),
                preview: true,
                preserveFocus: false
            }),
            ...(preferSourceUri
                ? {
                    [NAVIGATE_PREFER_DEFINITION_ARG]: true,
                    ...(target.isDefinition ? { [NAVIGATE_TARGET_IS_DEFINITION_ARG]: true } : {}),
                    [NAVIGATE_SOURCE_URI_ARG]: preferSourceUri,
                    ...(preferSourceRange ? { [NAVIGATE_SOURCE_RANGE_ARG]: JSON.stringify(preferSourceRange) } : {}),
                    ...(symbol ? { [NAVIGATE_SYMBOL_ARG]: symbol } : {})
                }
                : {})
        }
    });
}

@injectable()
export class WorkflowContextMenuItemProvider extends ContextMenuItemProvider {
    @inject(ModelState)
    protected readonly modelState!: ModelState;

    override getItems(selectedElementIds: string[], _position: Point, _args?: Args): MenuItem[] {
        const sourceUri = this.modelState.sourceUri;
        if (!sourceUri) {
            return [];
        }

        const element = selectedElementIds.length > 0 ? this.modelState.index.find(selectedElementIds[0]) : this.modelState.root;
        if (!element) {
            return [];
        }

        const items: MenuItem[] = [];
        let addedRootGoToSource = false;

        const elementType = (element as any).type as string | undefined;
        const elementArgs: Args | undefined = (element as any).args;
        const navSymbolHint = navigationSymbolFromElement(element);

        // What the producer offers on this node, or on the canvas
        // (`meta.actions`, node-actions.ts): first in the menu, in its order.
        // The menu is drawn in the order the items are returned (nothing
        // sorts it), so first here is first there. The product's command
        // carries them out; the client leaves them out of the menu when the
        // product names none (`offeredMenuItems`).
        const offered = (() => {
            if (element === this.modelState.root) {
                return { actions: parseNodeActions(elementArgs?.[WorkflowDiagramMetadata.ACTIONS]), elementId: undefined };
            }
            // A port or a label selected stands for its node.
            let current: any = element;
            while (current && current !== this.modelState.root) {
                const meta = (current.args as Args | undefined)?.[WorkflowDiagramMetadata.NODE_META] as unknown;
                if (meta && typeof meta === 'object') {
                    return { actions: parseNodeActions((meta as Record<string, unknown>)['actions']), elementId: String(current.id) };
                }
                // Nor does a node stand for the frame it is in (an open node's, which is that node).
                if (String(current.type).startsWith('node:') && current.parent?.type === WorkflowDiagramTypes.NODE_GROUP) {
                    break;
                }
                current = current.parent;
            }
            return { actions: [], elementId: undefined };
        })();
        offered.actions.filter(action => action.menu !== false).forEach((action, index) => items.push({
            id: `${NodeActionAction.KIND}.${action.id}`,
            label: action.label,
            sortString: `a0${String(index).padStart(2, '0')}`,
            group: 'producer',
            actions: [{
                kind: NodeActionAction.KIND,
                action: action.id,
                ...(offered.elementId ? { elementId: offered.elementId } : {})
            } as any]
        }));

        // The views the producer offers of the unit shown, besides the one on
        // screen: on the canvas, for the workflow itself.
        if (element === this.modelState.root) {
            const rootViews = parseViewsMeta(elementArgs?.[WorkflowDiagramMetadata.VIEWS]);
            const shownWorkflow = elementArgs?.['wf:selectedWorkflow'];
            const shownView = parseViewArg(elementArgs?.[VIEW_ARG]);
            if (rootViews && typeof shownWorkflow === 'string' && shownWorkflow.trim() !== '') {
                rootViews.filter(view => view.id !== shownView).forEach((view, index) => items.push({
                    id: `dialogram.openView.${view.id}`,
                    label: view.label,
                    // Under a separator, after what the producer offers: a view is
                    // a different picture of the same thing, not an edit of it.
                    sortString: `z${index}`,
                    group: 'views',
                    actions: [{ kind: OPEN_VIEW_KIND, view: view.id, label: view.label, uri: sourceUri, workflowName: shownWorkflow.trim() } as any]
                }));
            }
        }

        const boundaryAncestor = (() => {
            let current: any = element;
            while (current) {
                const t = (current as any).type as string | undefined;
                if (isBoundaryNodeType(t)) {
                    return current;
                }
                current = current.parent;
            }
            return undefined;
        })();

        // A network's own port: Remove Port, on the node it is drawn as and
        // on the port hidden inside it alike.
        if (boundaryAncestor) {
            items.push({
                id: 'dialogram.removeBoundaryPort',
                label: 'Remove Port',
                sortString: 'e',
                actions: [
                    DeleteElementOperation.create([String((boundaryAncestor as any).id)])
                ]
            });
        }

        // A network's own port: rename.
        if (isBoundaryNodeType(elementType)) {
            const portName = elementArgs?.[WorkflowDiagramMetadata.PORT_NAME];
            if (typeof portName === 'string') {
                items.push({
                    id: 'dialogram.renameBoundaryPort',
                    label: 'Rename Port...',
                    sortString: 'b',
                    actions: [
                        {
                            kind: PROMPT_LABEL_EDIT_KIND,
                            labelId: `${(element as any).id}_label_name`,
                            title: 'Rename Port',
                            value: portName
                        } as any
                    ]
                });
            }
            // No Change Type...: no producer has an edit of a network port's
            // type, and a type label edit is refused (apply-label-edit-rename-handler.ts),
            // so the item did nothing.
        }

        // Entity instances: rename.
        if (
            elementType === WorkflowDiagramTypes.NODE_ACTOR ||
            elementType === WorkflowDiagramTypes.NODE_NETWORK ||
            elementType === WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR
        ) {
            const entityName = elementArgs?.[WorkflowDiagramMetadata.ENTITY_NAME];
            // The node a failure deep down is inside: go to where it failed.
            const errorWithin = elementArgs?.['wf:errorWithin'] as unknown;
            if (Array.isArray(errorWithin) && errorWithin.length > 0) {
                const goToError = goToErrorAction((this.modelState.root as any)?.args as Args | undefined);
                if (goToError) {
                    items.push({ id: 'dialogram.goToError', label: 'Go to Error', sortString: 'a0', actions: [goToError as any] });
                }
            }
            // A nested workflow defined in another file can be opened as a root
            // of its own: its own editor, chat and runs. Navigating in place, a
            // double-click shows it here instead, so this is the way to the old
            // behaviour on purpose.
            const referencedUri = elementArgs?.[WorkflowDiagramMetadata.REFERENCED_URI];
            const referencedName = elementArgs?.[WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME]
                ?? elementArgs?.[WorkflowDiagramMetadata.ENTITY_TYPE];
            if (
                elementArgs?.[WorkflowDiagramMetadata.IS_NETWORK_INSTANCE] === true
                && typeof referencedUri === 'string' && referencedUri.trim() !== ''
                && typeof referencedName === 'string' && referencedName.trim() !== ''
                && !sameSourceFile(referencedUri, sourceUri)
            ) {
                items.push({
                    id: 'dialogram.openInOwnEditor',
                    label: 'Open in Its Own Editor',
                    sortString: 'a8',
                    actions: [{
                        kind: OPEN_IN_OWN_EDITOR_KIND,
                        uri: referencedUri,
                        workflowName: displayNameFromQualifiedName(referencedName.trim())
                    } as any]
                });
            }
            // The views the producer offers of the unit behind this node,
            // besides its structure (a leaf's synthesis, say). Each opens in
            // place, as a crumb of the trail under this instance.
            const nodeViews = parseViewsMeta(elementArgs?.[WorkflowDiagramMetadata.VIEWS]);
            if (
                nodeViews
                && typeof referencedUri === 'string' && referencedUri.trim() !== ''
                && typeof referencedName === 'string' && referencedName.trim() !== ''
            ) {
                const instanceName = elementArgs?.['wf:entityInstanceName'] ?? entityName;
                nodeViews.forEach((view, index) => items.push({
                    id: `dialogram.openView.${view.id}`,
                    label: view.label,
                    sortString: `z${index}`,
                    group: 'views',
                    actions: [{
                        kind: OPEN_VIEW_KIND,
                        view: view.id,
                        label: view.label,
                        uri: referencedUri,
                        workflowName: displayNameFromQualifiedName(referencedName.trim()),
                        ...(typeof instanceName === 'string' && instanceName.trim() !== '' ? { workflowInstanceName: instanceName.trim() } : {}),
                        ...(view.of === 'instance' ? { viewOf: 'instance' } : {}),
                        // An instance answered by a past run: the view is drawn from that run.
                        ...(typeof elementArgs?.[WorkflowDiagramMetadata.RECORDED_RUN] === 'string'
                            ? { recordedRun: elementArgs[WorkflowDiagramMetadata.RECORDED_RUN] }
                            : {})
                    } as any]
                }));
            }
            // The run the overlay shows can be resumed at a step: offer to
            // resume it just before this node's last firing, so it fires again.
            // (Not where the node takes no part in what runs: it fired nothing.)
            const rootArgs = (this.modelState.root as any)?.args as Args | undefined;
            if (
                typeof entityName === 'string' && entityName.trim() !== '' &&
                rootArgs?.['wf:queueTraceResumable'] === true && !isInactive(element)
            ) {
                items.push({
                    id: 'dialogram.rerunFromHere',
                    label: 'Rerun from Here',
                    sortString: 'a9',
                    actions: [{ kind: RERUN_FROM_HERE_KIND, entityName } as any]
                });
            }
            if (typeof entityName === 'string' && entityName.trim() !== '') {
                items.push({
                    id: 'dialogram.renameEntity',
                    label: 'Rename Entity...',
                    sortString: 'b2',
                    actions: [
                        {
                            kind: PROMPT_RENAME_ENTITY_KIND,
                            elementId: String((element as any).id),
                            title: 'Rename Entity',
                            value: entityName,
                            placeholder: 'New entity name'
                        } as any
                    ]
                });
            }
        }

        // Duplicate (entity instances + boundary ports)
        if (
            elementType === WorkflowDiagramTypes.NODE_ACTOR ||
            elementType === WorkflowDiagramTypes.NODE_NETWORK ||
            elementType === WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR ||
            isBoundaryNodeType(elementType)
        ) {
            items.push({
                id: 'dialogram.duplicate',
                label: 'Duplicate',
                sortString: 'd2',
                actions: [
                    {
                        kind: 'dialogram.duplicate',
                        isOperation: true,
                        elementIds: selectedElementIds
                    } as any
                ]
            });
        }

        if (selectedElementIds.length === 0) {
            // The shown run failed somewhere this view does not show.
            const goToError = goToErrorAction((this.modelState.root as any)?.args as Args | undefined);
            if (goToError) {
                items.push({ id: 'dialogram.goToError', label: 'Go to Error', sortString: 'a0', actions: [goToError as any] });
            }
            // The layouts in a submenu of their own: Default Layout is the
            // product's (`defaultLayout`, else the boundary flow), the others
            // are the ones a reader may try instead.
            const layouts: MenuItem = {
                id: LAYOUT_MENU_ID,
                label: 'Layout',
                sortString: 'g2',
                group: 'layout',
                // Opens the submenu; does nothing itself.
                actions: [],
                children: [
                    {
                        id: 'dialogram.layoutDiagramBoundaryFlow',
                        label: 'Default Layout',
                        sortString: 'g2.1',
                        actions: [{ kind: LAYOUT_BOUNDARY_FLOW_KIND, isOperation: true } as any]
                    },
                    {
                        id: 'dialogram.layoutDiagram',
                        label: 'Compact Layout',
                        sortString: 'g2.2',
                        actions: [LayoutOperation.create()]
                    },
                    {
                        id: 'dialogram.layoutDiagramSerpentineMesh',
                        label: 'Serpentine Mesh Layout',
                        sortString: 'g2.3',
                        actions: [{ kind: LAYOUT_SERPENTINE_MESH_KIND, isOperation: true } as any]
                    },
                    {
                        id: 'dialogram.layoutDiagramUntangled',
                        label: 'Untangled Layout',
                        sortString: 'g2.4',
                        actions: [{ kind: LAYOUT_UNTANGLED_KIND, isOperation: true } as any]
                    },
                    {
                        id: 'dialogram.layoutDiagramFreePorts',
                        label: 'Free Ports Layout',
                        sortString: 'g2.5',
                        actions: [{ kind: LAYOUT_FREE_PORTS_KIND, isOperation: true } as any]
                    }
                ]
            };
            // None of them does anything on a canvas with no node: a graph
            // that is empty, or one a product's surface draws.
            if (hasNodeToLayOut(this.modelState.root)) {
                items.push(layouts);
            }

            const workflowDefinitionTarget = workflowDefinitionTargetFromRoot(element, sourceUri);
            if (workflowDefinitionTarget) {
                items.push({
                    id: 'dialogram.goToSourceWorkflowDefinition',
                    label: 'Go to Source',
                    sortString: 'a1',
                    group: 'navigation',
                    actions: [
                        toNavigateAction(workflowDefinitionTarget)
                    ]
                });
                addedRootGoToSource = true;
            }

        }

        // Entity instances: edit instantiated parameters.
        if (
            elementType === WorkflowDiagramTypes.NODE_ACTOR ||
            elementType === WorkflowDiagramTypes.NODE_NETWORK ||
            elementType === WorkflowDiagramTypes.NODE_EXTERNAL_ACTOR
        ) {
            const defParams = elementArgs?.[WorkflowDiagramMetadata.ENTITY_DEFINITION_PARAMETERS];
            if (Array.isArray(defParams) && defParams.length > 0) {
                items.push({
                    id: 'dialogram.editParameters',
                    label: 'Edit Parameters...',
                    sortString: 'd',
                    actions: [
                        {
                            kind: EDIT_PARAMETERS_KIND,
                            elementId: (element as any).id
                        } as any
                    ]
                });
            }
        }

        // Go to Declaration / Go to Source
        const declarationTarget = declarationTargetFromElement(element, sourceUri);
        if (declarationTarget) {
            items.push({
                id: 'dialogram.goToDeclaration',
                label: 'Go to Declaration',
                sortString: 'a',
                actions: [
                    toNavigateAction(declarationTarget, declarationTarget, navSymbolHint)
                ]
            });
        }

        const sourceTarget = sourceTargetFromElement(element, sourceUri);
        if (sourceTarget && !(selectedElementIds.length === 0 && addedRootGoToSource)) {
            items.push({
                id: 'dialogram.goToSource',
                label: 'Go to Source',
                sortString: 'a1',
                actions: [
                    toNavigateAction(sourceTarget, sourceTarget, navSymbolHint)
                ]
            });
        }

        // What the producer of a frame offers on it, in its order, after the
        // rest: each is an edit of the one frame the menu was opened on.
        for (const [index, edit] of (selectedElementIds.length === 1 ? groupEditsOf(element) : []).entries()) {
            items.push({
                id: `${EditScopeOperation.KIND}.${edit.id}`,
                label: edit.label,
                sortString: `y${String(index).padStart(2, '0')}`,
                group: FRAME_EDITS_GROUP,
                actions: [EditScopeOperation.create(String((element as any).id), edit.id)]
            });
        }

        // A read-only view keeps what reads, navigates and lays out, and
        // loses what would write to the source.
        const rootArgs = (this.modelState.root as any)?.args as Args | undefined;
        if (rootArgs?.[WorkflowDiagramMetadata.READ_ONLY_VIEW] === true) {
            return items.filter(item => !EDITING_MENU_ITEMS.has(item.id) && item.group !== FRAME_EDITS_GROUP);
        }
        return items;
    }
}
