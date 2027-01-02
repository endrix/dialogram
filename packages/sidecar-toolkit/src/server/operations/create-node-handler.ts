import { CreateNodeOperation, TriggerNodeCreationAction } from '@eclipse-glsp/protocol';
import { collectPythonFilesUnderRoots, findPackageRootForFile } from '../source-files';
import { OperationHandler, MaybePromise, ModelState, Command, type GModelElement } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { readAuthoritativeSourceText } from './authoritative-source-text';
import { URI } from 'vscode-uri';
import { PLACED_FROM_CATALOG_ARG, NODE_ARGS_FEATURE_ARG, nodeArgsOf, isBoundaryNodeType, groupAt, groupsTakingNodes, takesNodes, WorkflowDiagramMetadata, WorkflowDiagramTypes, portTypesUsed, withArticle } from '@dialogram/shared';
import { LayoutPersistenceService } from '@dialogram/diagram-server/services/layout-persistence-service';
import { groupPlaceKeyOf, NEW_GROUP_PLACE_KEY, placeInGroup } from '@dialogram/diagram-server/server/frame-places';
import { placeKeyIn } from '@dialogram/diagram-server/server/nodes-of-one-name';
import { recordPlace } from '@dialogram/diagram-server/server/recorded-place';

import { ReversibleWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { AgentCreateNodeOutcomeSink } from '@dialogram/diagram-server/server/agent-create-node-outcome';
import { CREATE_NODE_EXPRESSIONS, requiredParametersOf, askArguments } from './node-arguments';
import { producerWriteCommand } from './producer-write';
import { sayEditOutcome } from './sidecar-edit';
import { SidecarInvoker, SidecarInvocationResult } from './sidecar-invoker';
import type { SidecarCapabilities } from '../../sidecar-capabilities';
import type {
    CreateNodeVariant,
    CreateNodeVariantCandidate,
    CreateNodeVariantChoice,
    CreateNodeVariantFollowUp,
    CreateNodeVariantPick,
    CreateNodeVariantTarget,
    CreateScopeVariant
} from '../sidecar-runtime-config';

/** Answers sorted into the class that is written and the node that is created. */
interface CollectedVariantArgs {
    typeArgs: Record<string, string>;
    instanceParams: Record<string, string>;
}
import {
    type PythonDefinition,
    extractTopLevelPythonDefinitions,
    extractTypePorts,
    hasDecorator
} from '../python-text';

// The kinds the toolkit itself distinguishes, open at the end so a product
// can declare one the toolkit has never heard of (see `CreateNodeVariant`).
type WorkflowTypeKind = 'workflow' | 'task' | 'tool' | 'agent' | 'viewer' | (string & {});

type ProjectTypeCacheEntry = {
    expiresAt: number;
    names: string[];
};

type TypeListCacheEntry = {
    expiresAt: number;
    names: string[];
};

// A hidden folder holds no class a node is made from: a product keeps its
// own files in one (templates, settings), and a class read there would be
// offered as a type the file cannot name.
const EXCLUDED_SCAN_DIRS = new Set(['node_modules', 'venv', '__pycache__', 'wf-out', 'dist', 'out', 'build']);
const EXCLUDED_PYTHON_FIND_GLOB = '**/{.*,node_modules,venv,__pycache__,wf-out,dist,out,build}/**';
const PROJECT_TYPE_CACHE_TTL_MS = 15_000;
const TYPE_LIST_CACHE_TTL_MS = 10_000;
const MAX_DISCOVERED_PYTHON_FILES = 2_000;

function isTaskLikeDefinition(definition: PythonDefinition): boolean {
    if (definition.kind !== 'class') {
        return hasDecorator(definition.decorators, 'task');
    }

    return /(^|\n)\s+class\s+Ports\s*:/.test(definition.bodyText)
        || /\bPort\s*\[/.test(definition.bodyText)
        || /(^|\n)\s+def\s+(?:run|action|__call__)\s*\(/.test(definition.bodyText);
}

function discoverWorkflowTypeNamesInSource(
    sourceText: string,
    requestedKind: WorkflowTypeKind,
    /** Decorator per product-declared kind, so a variant type already written
     *  in the project is found as what it is. */
    variants: readonly CreateNodeVariant[] = []
): string[] {
    const names: string[] = [];
    const seen = new Set<string>();

    for (const definition of extractTopLevelPythonDefinitions(sourceText)) {
        let discoveredKind: WorkflowTypeKind | undefined;
        if (definition.kind === 'function' && hasDecorator(definition.decorators, 'workflow')) {
            discoveredKind = 'workflow';
        } else if (hasDecorator(definition.decorators, 'agent')) {
            discoveredKind = 'agent';
        } else if (hasDecorator(definition.decorators, 'viewer')) {
            discoveredKind = 'viewer';
        } else if (hasDecorator(definition.decorators, 'tool')) {
            discoveredKind = 'tool';
        } else if (variants.some(v => hasDecorator(definition.decorators, v.decorator))) {
            // Before the `task` fallback below, which matches on `class Ports:`
            // — a variant type declares one too, so without this it is
            // discovered as a plain task and silently mislabelled rather than
            // missing, which is the harder failure to notice.
            discoveredKind = variants.find(v =>
                hasDecorator(definition.decorators, v.decorator))!.kind;
        } else if (hasDecorator(definition.decorators, 'task') || isTaskLikeDefinition(definition)) {
            discoveredKind = 'task';
        }

        if (discoveredKind !== requestedKind || seen.has(definition.name)) {
            continue;
        }
        seen.add(definition.name);
        names.push(definition.name);
    }

    return names;
}


/** The arguments of `createNode` the handler sets itself: a placement never sets them (`nodeArgsOf`). */
export const CREATE_NODE_OWN_ARGUMENTS: readonly string[] = ['workflow', 'type', 'name', 'params', 'expressions', 'scope'];

/** Whether `operation` comes from a palette entry marked with `arg`. */
function isMarked(operation: CreateNodeOperation, arg: string): boolean {
    return operation.args?.[arg] === true || operation.args?.[arg] === 'true';
}

@injectable()
export class CreateNodeOperationHandler extends OperationHandler {
    private static readonly projectTypeCache = new Map<string, ProjectTypeCacheEntry>();

    private static readonly pendingProjectTypeDiscovery = new Map<string, Promise<string[]>>();

    private static readonly typeListCache = new Map<string, TypeListCacheEntry>();

    readonly operationType = CreateNodeOperation.KIND;
    override readonly label = 'Create Node';
    readonly elementTypeIds = [
        WorkflowDiagramTypes.NODE_TASK,
        WorkflowDiagramTypes.NODE_EXTERNAL_TASK,
        WorkflowDiagramTypes.NODE_VIEWER_TASK,
        WorkflowDiagramTypes.NODE_WORKFLOW,
        WorkflowDiagramTypes.NODE_BOUNDARY_INPUT,
        WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT
    ];

    @inject(ModelState)
    protected override modelState!: ModelState;

    @inject(SidecarInvoker)
    protected readonly sidecar!: SidecarInvoker;

    /**
     * Per-session outcome channel for AGENT-dispatched (headless) creates. Optional: bound only in
     * the MCP-enabled diagram container, absent in the palette/webview flow and in unit tests. When
     * present, the headless path records its authoritative outcome here so the MCP `create-nodes`
     * tool can report an honest confirmation / error to the agent (the tool's own model-index diff
     * can never observe a dialogram create). Never touched on the interactive path.
     */
    @inject(AgentCreateNodeOutcomeSink)
    @optional()
    protected readonly createNodeOutcomeSink?: AgentCreateNodeOutcomeSink;

    @inject(LayoutPersistenceService)
    @optional()
    protected readonly layoutPersistence?: LayoutPersistenceService;

    getTriggerActions(): TriggerNodeCreationAction[] {
        return this.elementTypeIds.map(elementTypeId => ({
            kind: TriggerNodeCreationAction.KIND,
            elementTypeId
        }));
    }

    createCommand(operation: CreateNodeOperation): MaybePromise<Command | undefined> {
        const sourceUri = this.modelState.root.args?.['sourceUri'] as string | undefined;
        if (!sourceUri) {
            return undefined;
        }
        const group = this.sidecar.createScopeVariants().find(candidate => isMarked(operation, candidate.paletteArg));
        return group
            ? this.createScopeCommand(operation, sourceUri, group)
            : this.createPythonCommand(operation, sourceUri);
    }

    private get workflowName(): string | undefined {
        const args = this.modelState.root.args;
        return (args?.['wf:workflowName'] as string | undefined)
            ?? (args?.[WorkflowDiagramMetadata.WORKFLOW_NAME] as string | undefined);
    }

    /**
     * Where the palette was clicked: the group there, by its producer's id,
     * when it takes nodes, and the place for what is made, which in a group
     * is never on its title. The client names what the pointer was in; the
     * place is the new node's, on the grid. An agent gives a place and clicks
     * nowhere: what it makes is in no group.
     */
    private clickedAt(operation: CreateNodeOperation): { scope?: string; place?: { x: number; y: number } } {
        const at = operation.location;
        const named = operation.containerId !== undefined ? this.modelState.index.find(operation.containerId) : undefined;
        const group = !at || operation.args?.['headless'] === true ? undefined
            : takesNodes(named) ? named
                : groupAt(groupsTakingNodes(this.modelState.root as GModelElement), at);
        const scope = group?.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID];
        return group && typeof scope === 'string' ? { scope, place: placeInGroup(group, at!) } : { place: at };
    }

    /** Make the group a palette entry stands for (`CreateScopeVariant`): its title is asked for, and the producer writes it. */
    private createScopeCommand(operation: CreateNodeOperation, sourceUri: string, variant: CreateScopeVariant): Command {
        const headless = operation.args?.['headless'] === true;
        const workflow = this.workflowName;
        const { scope, place } = this.clickedAt(operation);
        let title: string | undefined;
        return producerWriteCommand({
            label: 'Create Group' + this.sidecar.undoLabelSuffix(),
            sidecar: this.sidecar,
            failed: 'The group was not made.',
            request: async () => {
                if (!(await this.ensureCapabilities(sourceUri, [this.sidecar.sidecarOp('createScope')]))) {
                    return undefined;
                }
                title = headless
                    ? String(operation.args?.['title'] ?? '').trim()
                    : await this.collectFollowUp({
                        argName: 'title', required: true, input: 'text', prompt: variant.prompt, placeHolder: variant.placeHolder
                    });
                if (!title) {
                    if (headless) {
                        this.showAgentAmbiguity(`create a group of kind '${variant.kind}'`, 'pass args.title');
                    }
                    return undefined;
                }
                return {
                    fileUri: sourceUri,
                    payload: {
                        op: this.sidecar.sidecarOp('createScope'),
                        args: { workflow, kind: variant.kind, title, ...(scope !== undefined ? { scope } : {}) }
                    }
                };
            },
            place: () => recordPlace(this.modelState, this.layoutPersistence, NEW_GROUP_PLACE_KEY, place),
            ...(headless ? {
                outcome: outcome => {
                    sayEditOutcome(outcome);
                    if (outcome.ok) {
                        this.createNodeOutcomeSink?.recordCreated(title!, variant.kind);
                    } else {
                        this.createNodeOutcomeSink?.recordRejected(outcome.message ?? 'The group was not made.');
                    }
                }
            } : {})
        });
    }

    private createPythonCommand(operation: CreateNodeOperation, sourceUri: string): Command | undefined {
        const vscodeUri = vscode.Uri.parse(sourceUri);
        const workflowName = this.workflowName;
        const clicked = this.clickedAt(operation);

        const command = new ReversibleWorkspaceEditCommand({
            label: this.label + this.sidecar.undoLabelSuffix(),
            uri: vscodeUri,
            computeEdits: async () => {
                const beforeText = (await vscode.workspace.openTextDocument(vscodeUri)).getText();
                const elementTypeId = operation.elementTypeId;
                if (!elementTypeId) {
                    return undefined;
                }

                // Agent-dispatched (headless) creations MUST NOT trigger interactive UI. The MCP
                // tool layer stamps `args.headless` on the operation; the palette/webview flow never
                // does, so it keeps its dialogs. When headless every value the dialog would collect
                // (type, instance name, port name/type) must come from `operation.args` — otherwise
                // we FAIL with an actionable error instead of prompting a user who isn't there.
                const headless = operation.args?.['headless'] === true;

                if (!(await this.ensureCreateCapabilities(sourceUri, elementTypeId))) {
                    return undefined;
                }

                const isViewer = elementTypeId === WorkflowDiagramTypes.NODE_VIEWER_TASK
                    || operation.args?.['viewerTask'] === true || operation.args?.['viewerTask'] === 'true';
                const isAgent = elementTypeId === WorkflowDiagramTypes.NODE_EXTERNAL_TASK
                    && (operation.args?.['agentTask'] === true || operation.args?.['agentTask'] === 'true');
                // A variant entry is marked by an arg the product chose, and
                // several share one element type — so the arg is the only thing
                // telling them apart.
                const variant = this.sidecar.createNodeVariants().find(candidate => isMarked(operation, candidate.paletteArg));
                const isExternal = elementTypeId === WorkflowDiagramTypes.NODE_EXTERNAL_TASK
                    && !isAgent && !isViewer && !variant;
                const isTask = elementTypeId === WorkflowDiagramTypes.NODE_TASK;
                const isWorkflow = elementTypeId === WorkflowDiagramTypes.NODE_WORKFLOW;

                const isBoundaryInput = elementTypeId === WorkflowDiagramTypes.NODE_BOUNDARY_INPUT;
                const isBoundaryOutput = elementTypeId === WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT;
                if (isBoundaryInput || isBoundaryOutput) {
                    const direction = isBoundaryInput ? 'input' : 'output';
                    const portName = headless
                        ? (operation.args?.['portName'] as string | undefined)?.trim()
                        : (await vscode.window.showInputBox({
                            prompt: `New ${direction} port name`,
                            placeHolder: direction === 'input' ? 'In' : 'Out'
                        }))?.trim();
                    if (!portName) {
                        if (headless) {
                            this.showAgentAmbiguity(`create ${direction} port`, 'pass args.portName and args.portType');
                        }
                        return undefined;
                    }
                    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(portName)) {
                        void vscode.window.showErrorMessage('Invalid port name (must be an identifier).');
                        return undefined;
                    }
                    // Offered: the type the diagram's ports have most.
                    const usual = portTypesUsed(this.modelState.root as any)[0];
                    const portType = headless
                        ? (operation.args?.['portType'] as string | undefined)?.trim()
                        : (await vscode.window.showInputBox({
                            prompt: `Type for ${direction} port '${portName}'`,
                            ...(usual ? { value: usual } : {})
                        }))?.trim();
                    if (!portType) {
                        if (headless) {
                            this.showAgentAmbiguity(`create ${direction} port '${portName}'`, 'pass args.portType');
                        }
                        return undefined;
                    }
                    const result = await this.sendSidecarOpDetailed(sourceUri, {
                        op: this.sidecar.sidecarOp('createPort'),
                        args: {
                            workflow: workflowName,
                            direction,
                            portName,
                            portType
                        }
                    });
                    if (!result.ok) {
                        const failureMessage = this.sidecarFailureMessage(`create ${direction} port '${portName}'`, result);
                        void vscode.window.showErrorMessage(failureMessage);
                        if (headless) {
                            this.createNodeOutcomeSink?.recordRejected(failureMessage);
                        }
                        return undefined;
                    }
                    const afterText = await readAuthoritativeSourceText(vscodeUri);
                    (command as any)._sourceBeforeText = beforeText;
                    (command as any)._sourceAfterText = afterText;
                    if (headless) {
                        this.createNodeOutcomeSink?.recordCreated(portName, `${direction} port`);
                    }
                    return [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')];
                }

                let typeName = (operation.args?.['type'] as string | undefined)?.trim();
                let collectedInstanceParams: Record<string, string> | undefined;
                // What a picked candidate still needs `createNode` to know.
                let pickedNodeArgs: Record<string, string> | undefined;
                if (variant?.pick) {
                    const picked = await this.pickCandidate(sourceUri, variant, variant.pick, headless, operation, typeName);
                    if (!picked) {
                        return undefined;
                    }
                    typeName = picked.type;
                    collectedInstanceParams = { [variant.pick.argName]: picked.value };
                    pickedNodeArgs = picked.nodeArgs;
                }
                // A variant entry is identified by its arg, not its element
                // type — it borrows a type another kind already uses, and is
                // excluded from that kind above. Leaving it out here dropped it
                // past the whole wizard to the bare name box below: no variant
                // prompt, no type created, and no error either.
                if (!typeName && (isAgent || isViewer || isExternal || isTask || isWorkflow || variant)) {
                    const requestedKind: WorkflowTypeKind = isWorkflow
                        ? 'workflow'
                        : isAgent
                            ? 'agent'
                            : isViewer
                                ? 'viewer'
                                : variant
                                    ? variant.kind
                                    : isExternal
                                        ? 'tool'
                                        : 'task';
                        const typeLabel = this.typeLabelForPicker(requestedKind);
                        if (headless) {
                            this.failAgent(await this.agentMissingTypeMessage(sourceUri, requestedKind, variant));
                            return undefined;
                        }
                        const listResult = await this.listTypeNamesDetailed(sourceUri, requestedKind);
                    const listed = await this.resolveAvailableTypeNames(sourceUri, requestedKind, beforeText, listResult, `list available ${typeLabel} types`);
                    if (!listed) {
                        return undefined;
                    }
                    // A network is not offered inside itself.
                    const editing = this.modelState.root?.args?.[WorkflowDiagramMetadata.WORKFLOW_NAME];
                    const items = requestedKind === 'workflow' && typeof editing === 'string'
                        ? listed.filter(name => name !== editing)
                        : listed;
                    // A variant that offers its choices as the new rows: the
                    // choice is made here, with the type, not asked after the
                    // class name.
                    const newChoices = variant?.choicesInTypePick
                        ? await this.variantChoices(sourceUri, variant)
                        : [];
                    type PickItem = vscode.QuickPickItem & (
                        | { itemKind: 'separator' }
                        | { itemKind: 'new'; choice?: CreateNodeVariantChoice }
                        | { itemKind: 'existing'; name: string }
                    );
                    const pickItems: PickItem[] = newChoices.length > 0
                        ? [
                            {
                                label: `New ${typeLabel}`,
                                kind: vscode.QuickPickItemKind.Separator,
                                itemKind: 'separator' as const
                            },
                            ...newChoices.map(choice => ({
                                label: `$(add) ${choice.label}`,
                                description: choice.description,
                                detail: choice.detail,
                                itemKind: 'new' as const,
                                choice
                            }))
                        ]
                        : [{ label: `$(add) Create new ${typeLabel}...`, itemKind: 'new' as const }];
                    if (items.length > 0) {
                        pickItems.push({
                            label: `Existing ${items.length === 1 ? typeLabel : `${typeLabel}s`}`,
                            kind: vscode.QuickPickItemKind.Separator,
                            itemKind: 'separator' as const
                        });
                    }
                    for (const item of items) {
                        // With choices offered, typing matches their descriptions
                        // too, and the kind as the description of every existing
                        // row would keep all of them: the separator names it.
                        pickItems.push({
                            label: item,
                            ...(newChoices.length > 0 ? {} : { description: typeLabel }),
                            itemKind: 'existing' as const,
                            name: item
                        });
                    }
                    const picked = await vscode.window.showQuickPick<PickItem>(pickItems, {
                        placeHolder: `Select ${withArticle(typeLabel)} to instantiate`,
                        ...(newChoices.length > 0 ? { matchOnDescription: true } : {})
                    });
                    if (!picked || picked.itemKind === 'separator') {
                        return undefined;
                    }
                    if (picked.itemKind === 'existing') {
                        typeName = picked.name;
                    } else {
                        // The class name of the choice, made unique among the
                        // types listed and the names the file defines.
                        const offered = picked.choice?.typeName?.trim();
                        const takenTypes = new Set([
                            ...listed,
                            ...extractTopLevelPythonDefinitions(beforeText).map(definition => definition.name)
                        ]);
                        const className = (await vscode.window.showInputBox({
                            prompt: this.sidecar.createNodeStrings().newTypeNamePrompt(requestedKind),
                            placeHolder: this.classNamePlaceholderForPicker(requestedKind),
                            ...(offered ? { value: this.uniqueInstanceName(offered, takenTypes) } : {})
                        }))?.trim();
                        if (!className) {
                            return undefined;
                        }
                        typeName = className;
                        // A node with variants asks which one, the way the
                        // viewer wizard asks for its action — one palette entry,
                        // the choice made where the user is already choosing.
                        // Chosen on the type pick already, it is not asked again;
                        // with no choice offered there, there is none to make.
                        const chosenOnPick = variant?.choicesInTypePick
                            ? (picked.choice ?? { label: '', args: {} })
                            : undefined;
                        const variantArgs = variant
                            ? await this.collectVariantArgs(sourceUri, variant, headless, operation, false, chosenOnPick)
                            : undefined;
                        if (variant && !variantArgs) {
                            return undefined;
                        }
                        // The node's own answers are carried past the branch:
                        // the node is created below, whether or not the class
                        // was written here.
                        collectedInstanceParams = variantArgs?.instanceParams;

                        const created = await this.sendSidecarOpDetailed(sourceUri, isWorkflow
                            ? { op: this.sidecar.sidecarOp('createWorkflowType'), args: { name: className } }
                            : {
                                op: this.sidecar.sidecarOp('createTaskType'),
                                args: {
                                    kind: variant ? variant.kind
                                        : isAgent ? 'agent' : isViewer ? 'viewer' : isExternal ? 'tool' : 'task',
                                    name: className,
                                    ...(variantArgs?.typeArgs ?? {})
                                }
                            }
                        );
                        if (!created.ok) {
                            this.showSidecarFailure(`create ${typeLabel} type '${className}'`, created);
                            return undefined;
                        }
                        this.recordTypeListCacheHit(sourceUri, requestedKind, className);
                    }
                }
                if (!typeName) {
                    const label = elementTypeId === WorkflowDiagramTypes.NODE_WORKFLOW
                        ? this.typeLabelForPicker('workflow')
                        : this.typeLabelForPicker('task');
                    if (headless) {
                        this.showAgentAmbiguity(`create ${label} node`, `pass args.type with an existing ${label} name`);
                        return undefined;
                    }
                    const picked = (await vscode.window.showInputBox({
                        prompt: `Enter ${label} type name`,
                        placeHolder: label === this.typeLabelForPicker('workflow')
                            ? this.classNamePlaceholderForPicker('workflow')
                            : this.classNamePlaceholderForPicker('task')
                    }))?.trim();
                    if (!picked) {
                        return undefined;
                    }
                    typeName = picked;
                }

                const finalTypeName = typeName.trim();
                if (!finalTypeName) {
                    void vscode.window.showWarningMessage('Missing task/workflow type for node creation.');
                    return undefined;
                }

                const listResult = await this.sendSidecarListDetailed(sourceUri, {
                    op: this.sidecar.sidecarOp('listInstanceNames'),
                    args: { workflow: workflowName }
                });
                const names = this.extractDiagnosticStringArray(listResult, 'names', 'list existing instance names');
                if (!names) {
                    return undefined;
                }
                const taken = new Set(names);
                // Never the type's own name: an instance named as the
                // workflow it is made from (`av1_refdec = av1_refdec()`)
                // hides it, and the workflow cannot be made.
                const defaultName = this.uniqueInstanceName(finalTypeName.toLowerCase(), new Set([...taken, finalTypeName]));
                // Headless: use a caller-supplied `args.name`, else auto-generate the same unique
                // default the dialog pre-fills — never open the instance-name input box.
                const providedName = (operation.args?.['name'] as string | undefined)?.trim();
                // A node put on the diagram from a catalog of definitions takes
                // the name the box would offer (renamed after, as any node);
                // every other question is asked as for the palette.
                const fromCatalog = operation.args?.[PLACED_FROM_CATALOG_ARG] === true;
                const entityName = headless || fromCatalog
                    ? (providedName || defaultName)
                    : ((await vscode.window.showInputBox({
                        prompt: 'Instance name',
                        value: defaultName
                    }))?.trim() || defaultName);
                if (entityName === finalTypeName) {
                    const base = this.sidecar.createNodeStrings().sidecarDisplayName;
                    const hides = headless
                        ? `${base}: an instance named '${entityName}' would hide the '${finalTypeName}' it is made from — pass another args.name.`
                        : `An instance named '${entityName}' would hide the '${finalTypeName}' it is made from: choose another name.`;
                    void vscode.window.showErrorMessage(hides);
                    if (headless) {
                        this.createNodeOutcomeSink?.recordRejected(hides);
                    }
                    return undefined;
                }
                // (In a group only its producer knows: two that do not run
                // together may each have a node of one name.)
                if (taken.has(entityName) && clicked.scope === undefined) {
                    const base = this.sidecar.createNodeStrings().sidecarDisplayName;
                    const collisionMessage = headless
                        ? `${base}: instance '${entityName}' already exists — pass a unique args.name to create another '${finalTypeName}'.`
                        : `Instance '${entityName}' already exists.`;
                    void vscode.window.showErrorMessage(collisionMessage);
                    if (headless) {
                        this.createNodeOutcomeSink?.recordRejected(collisionMessage);
                    }
                    return undefined;
                }
                // A constructor parameter describes THIS node, so an existing
                // class still has to be asked for it — otherwise the second
                // node of a type silently gets none. Variants with only
                // class-level answers ask nothing here.
                if (variant && !collectedInstanceParams && this.hasInstanceParams(variant)) {
                    const forThisNode = await this.collectVariantArgs(sourceUri, variant, headless, operation, true);
                    if (!forThisNode) {
                        return undefined;
                    }
                    collectedInstanceParams = forThisNode.instanceParams;
                }

                const paramsRaw = operation.args?.['params'];
                const givenParams = (paramsRaw && typeof paramsRaw === 'object')
                    ? (paramsRaw as Record<string, unknown>)
                    : undefined;
                const merged = { ...(givenParams ?? {}), ...(collectedInstanceParams ?? {}) };
                const params = Object.keys(merged).length > 0 ? merged : undefined;
                const expressions = await this.askRequiredArguments(sourceUri, finalTypeName, entityName, Object.keys(merged), headless, operation);
                if (expressions === null) {
                    return undefined;
                }
                // Where the palette was clicked, saved before the producer
                // writes, so the diagram the write brings draws it there.
                const into = clicked.scope === undefined ? '' : groupPlaceKeyOf(clicked.scope);
                const key = placeKeyIn(this.modelState.root, into, entityName);
                const placed = await recordPlace(this.modelState, this.layoutPersistence, key, clicked.place, undefined, key, into);
                // The file as it is now, after every question: what undo puts back.
                (command as any)._fileBeforeWrite = await readAuthoritativeSourceText(vscodeUri);
                // What the row a node is placed from knows of its definition,
                // where the producer declares what that needs.
                const needsFeature = typeof operation.args?.[NODE_ARGS_FEATURE_ARG] === 'string';
                const features = needsFeature
                    ? (await this.sidecar.askCapabilities(sourceUri, kept => kept !== undefined)).capabilities?.features
                    : undefined;
                const placedNodeArgs = nodeArgsOf(
                    operation.args as Record<string, unknown> | undefined,
                    features,
                    [...CREATE_NODE_OWN_ARGUMENTS, ...Object.keys(pickedNodeArgs ?? {})]
                );
                let result: SidecarInvocationResult;
                try {
                    result = await this.sendSidecarOpDetailed(sourceUri, {
                        op: this.sidecar.sidecarOp('createNode'),
                        args: {
                            ...placedNodeArgs,
                            ...(pickedNodeArgs ?? {}),
                            workflow: workflowName,
                            type: finalTypeName,
                            name: entityName,
                            params,
                            ...(expressions ? { expressions } : {}),
                            ...(clicked.scope !== undefined ? { scope: clicked.scope } : {})
                        }
                    });
                } catch (error) {
                    await placed?.undo();
                    throw error;
                }
                // An agent or a slash command may ask for the type to be made
                // when the file has none of that name: what the wizard's
                // "Create new…" does, here only once the producer said the type
                // is not found -- a type imported from elsewhere is found, and
                // must not be shadowed by a class of the same name.
                let createdType: string | undefined;
                // A variant is made with the arguments of the choice the agent
                // names, when its choices are the kinds of type it makes
                // (`choicesInTypePick`); the others ask what an agent cannot
                // be relied on to name, and a picked one names a type that
                // exists.
                const typeMadeHere = !variant || (variant.choicesInTypePick === true && !variant.pick);
                if (!result.ok && headless && result.code === 'type_not_found' && (operation.args?.['createType'] === true || operation.args?.['createType'] === 'true') && typeMadeHere) {
                    // The kind the wizard writes for it.
                    const kind: WorkflowTypeKind = isWorkflow ? 'workflow' : variant ? variant.kind : isAgent ? 'agent' : isViewer ? 'viewer' : isExternal ? 'tool' : 'task';
                    const variantArgs = variant
                        ? await this.collectVariantArgs(sourceUri, variant, headless, operation)
                        : undefined;
                    if (variant && !variantArgs) {
                        await placed?.undo();
                        return undefined;
                    }
                    // As the wizard writes it: in this file only, so putting the file back
                    // takes all of it back.
                    const made = await this.sendSidecarOpDetailed(sourceUri, isWorkflow
                        ? { op: this.sidecar.sidecarOp('createWorkflowType'), args: { name: finalTypeName } }
                        : {
                            op: this.sidecar.sidecarOp('createTaskType'),
                            args: { kind, name: finalTypeName, ...(variantArgs?.typeArgs ?? {}) }
                        });
                    if (made.ok) {
                        result = await this.sendSidecarOpDetailed(sourceUri, {
                            op: this.sidecar.sidecarOp('createNode'),
                            args: {
                                ...(pickedNodeArgs ?? {}),
                                workflow: workflowName,
                                type: finalTypeName,
                                name: entityName,
                                params,
                                ...(expressions ? { expressions } : {})
                            }
                        });
                        if (result.ok) {
                            this.recordTypeListCacheHit(sourceUri, kind, finalTypeName);
                            createdType = `${this.typeLabelForPicker(kind)} type '${finalTypeName}'`;
                        } else {
                            // The type alone is not what was asked for: the file goes back.
                            await vscode.workspace.fs.writeFile(vscodeUri, new TextEncoder().encode((command as any)._fileBeforeWrite));
                        }
                    }
                }
                if (!result.ok) {
                    await placed?.undo();
                    const failureMessage = this.sidecarFailureMessage(`create node '${entityName}'`, result);
                    void vscode.window.showErrorMessage(failureMessage);
                    if (headless) {
                        this.createNodeOutcomeSink?.recordRejected(failureMessage);
                    }
                    return undefined;
                }
                const afterText = await readAuthoritativeSourceText(vscodeUri);
                (command as any)._sourceBeforeText = beforeText;
                (command as any)._sourceAfterText = afterText;
                if (headless) {
                    // Enrich the agent confirmation with the created node's port names (best-effort,
                    // parsed from the rewritten source) so the next create-edges can address them by
                    // "name.port" without a query-elements dump.
                    const ports = extractTypePorts(afterText, finalTypeName);
                    this.createNodeOutcomeSink?.recordCreated(entityName, finalTypeName, ports, createdType);
                }
                return [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')];
            },
        });
        return command;
    }

    private async sendSidecarOpDetailed(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<SidecarInvocationResult> {
        return this.sidecar.sendSidecarOpDetailed(sourceUri, payload);
    }

    private async sendSidecarList(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<any | undefined> {
        return this.sidecar.sendSidecarList(sourceUri, payload);
    }

    private async sendSidecarListDetailed(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<SidecarInvocationResult> {
        return this.sidecar.sendSidecarListDetailed(sourceUri, payload);
    }

    private ensureCreateCapabilities(sourceUri: string, elementTypeId: string): Promise<boolean> {
        return this.ensureCapabilities(sourceUri, this.requiredOpsForElementType(elementTypeId));
    }

    private async ensureCapabilities(sourceUri: string, requiredOps: string[]): Promise<boolean> {
        if (!this.sidecar.createNodeBehavior().capabilityProbeBeforeCreate) {
            return true;
        }

        // Either shape of the contract is read: the v2 flat list of bare names
        // (`diagnostic.supportedOps`, as ndf-sidecar answers) or the legacy
        // nested one of prefixed names (`diagnostic.capabilities.supportedOps`).
        const missingFrom = (capabilities: SidecarCapabilities): string[] =>
            requiredOps.filter(op => !capabilities.supportedOps.has(this.sidecar.canonicalOp(op)));
        // An answer given before lets a create through, and refuses none.
        const { result, capabilities } = await this.sidecar.askCapabilities(
            sourceUri,
            kept => kept !== undefined && missingFrom(kept).length === 0
        );
        if (!result.ok) {
            this.showSidecarFailure('query create-node capabilities', result);
            return false;
        }
        if (!capabilities) {
            void vscode.window.showErrorMessage(
                this.sidecar.createNodeStrings().invalidCapabilitiesResponse
            );
            return false;
        }
        const missing = missingFrom(capabilities);
        if (missing.length === 0) {
            return true;
        }

        void vscode.window.showErrorMessage(
            this.sidecar.createNodeStrings().missingCapabilities(missing)
        );
        return false;
    }

    private requiredOpsForElementType(elementTypeId: string): string[] {
        if (isBoundaryNodeType(elementTypeId)) {
            return [this.sidecar.sidecarOp('createPort')];
        }

        if (elementTypeId === WorkflowDiagramTypes.NODE_WORKFLOW) {
            return [
                this.sidecar.sidecarOp('listWorkflowTypes'),
                this.sidecar.sidecarOp('listInstanceNames'),
                this.sidecar.sidecarOp('createNode')
            ];
        }

        return [
            this.sidecar.sidecarOp('listTaskTypes'),
            this.sidecar.sidecarOp('listInstanceNames'),
            this.sidecar.sidecarOp('createNode')
        ];
    }

    private async listTypeNamesDetailed(sourceUri: string, requestedKind: WorkflowTypeKind): Promise<SidecarInvocationResult> {
        const cacheKey = this.typeListCacheKey(sourceUri, requestedKind);
        const cached = CreateNodeOperationHandler.typeListCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            return {
                ok: true,
                response: {
                    status: 'ok',
                    diagnostic: {
                        types: cached.names
                    }
                }
            };
        }

        const payload = requestedKind === 'workflow'
            ? { op: this.sidecar.sidecarOp('listWorkflowTypes'), args: {} }
            : {
                op: this.sidecar.sidecarOp('listTaskTypes'),
                args: {
                    kind: requestedKind === 'agent' || requestedKind === 'viewer' || requestedKind === 'tool'
                        ? requestedKind
                        : 'task'
                }
            };
        const result = await this.sendSidecarListDetailed(sourceUri, payload);
        const values = result.response?.diagnostic?.['types'];
        if (result.ok && Array.isArray(values) && values.every(value => typeof value === 'string')) {
            CreateNodeOperationHandler.typeListCache.set(cacheKey, {
                expiresAt: Date.now() + TYPE_LIST_CACHE_TTL_MS,
                names: values
            });
        }
        return result;
    }

    private async resolveAvailableTypeNames(
        sourceUri: string,
        requestedKind: WorkflowTypeKind,
        currentSourceText: string,
        listResult: SidecarInvocationResult,
        action: string
    ): Promise<string[] | undefined> {
        const sidecarItems = this.extractDiagnosticStringArray(listResult, 'types', action);
        if (!sidecarItems) {
            return undefined;
        }
        if (!this.sidecar.createNodeBehavior().mergeProjectDiscoveredTypes) {
            return sidecarItems;
        }

        const discoveredItems = await this.discoverProjectTypeNames(sourceUri, requestedKind, currentSourceText);
        if (discoveredItems.length === 0) {
            return sidecarItems;
        }

        const merged = new Set<string>();
        for (const item of sidecarItems) {
            const trimmed = item.trim();
            if (trimmed !== '') {
                merged.add(trimmed);
            }
        }
        for (const item of discoveredItems) {
            const trimmed = item.trim();
            if (trimmed !== '') {
                merged.add(trimmed);
            }
        }
        return [...merged];
    }

    private async discoverProjectTypeNames(sourceUri: string, requestedKind: WorkflowTypeKind, currentSourceText: string): Promise<string[]> {
        let filePath: string;
        try {
            filePath = path.resolve(URI.parse(sourceUri).fsPath);
        } catch {
            return [];
        }
        if (filePath.trim() === '') {
            return [];
        }

        const scanRoots = await this.getProjectScanRoots(filePath);
        const cacheKey = this.projectTypeCacheKey(scanRoots, requestedKind);
        const cached = CreateNodeOperationHandler.projectTypeCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.names;
        }

        const pending = CreateNodeOperationHandler.pendingProjectTypeDiscovery.get(cacheKey);
        if (pending) {
            return pending;
        }

        const discovery = (async (): Promise<string[]> => {
            const candidateFiles = await this.collectProjectPythonFiles(scanRoots, filePath);
            const discovered = new Set<string>();

            for (const typeName of discoverWorkflowTypeNamesInSource(currentSourceText, requestedKind, this.sidecar.createNodeVariants())) {
                discovered.add(typeName);
            }

            for (const candidateFile of candidateFiles) {
                let sourceText: string;
                try {
                    sourceText = await fs.readFile(candidateFile, 'utf-8');
                } catch {
                    continue;
                }
                for (const typeName of discoverWorkflowTypeNamesInSource(sourceText, requestedKind, this.sidecar.createNodeVariants())) {
                    discovered.add(typeName);
                }
            }

            const names = [...discovered];
            CreateNodeOperationHandler.projectTypeCache.set(cacheKey, {
                expiresAt: Date.now() + PROJECT_TYPE_CACHE_TTL_MS,
                names
            });
            return names;
        })();

        CreateNodeOperationHandler.pendingProjectTypeDiscovery.set(cacheKey, discovery);
        try {
            return await discovery;
        } finally {
            CreateNodeOperationHandler.pendingProjectTypeDiscovery.delete(cacheKey);
        }
    }

    private async getProjectScanRoots(filePath: string): Promise<string[]> {
        const normalizedFilePath = path.resolve(filePath);
        const packageRoot = await findPackageRootForFile(filePath);
        const defaultRoot = packageRoot ? path.resolve(packageRoot) : path.dirname(normalizedFilePath);

        const workspaceAny = vscode.workspace as typeof vscode.workspace & {
            getWorkspaceFolder?: (uri: vscode.Uri) => { uri?: { fsPath?: string } } | undefined;
        };
        if (typeof workspaceAny.getWorkspaceFolder === 'function') {
            try {
                const workspaceFolder = workspaceAny.getWorkspaceFolder(vscode.Uri.parse(URI.file(filePath).toString()));
                const workspaceRoot = workspaceFolder?.uri?.fsPath;
                if (typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '') {
                    return [defaultRoot, path.resolve(workspaceRoot)]
                        .filter((value, index, values) => values.indexOf(value) === index);
                }
            } catch {
                // Ignore workspace root lookup failures in tests and non-extension contexts.
            }
        }

        return [defaultRoot];
    }

    /**
     * By product too: discovery reads the source with the product's own
     * decorator variants, so two products scanning one folder (two Python
     * products in one workspace) find different types there, and the cache
     * is shared by every product the module serves.
     */
    private projectTypeCacheKey(scanRoots: string[], requestedKind: WorkflowTypeKind): string {
        const normalizedRoots = scanRoots.map(root => path.resolve(root)).sort();
        return `${this.sidecar.settingsNamespace()}::${requestedKind}::${normalizedRoots.join('::')}`;
    }

    private typeListCacheKey(sourceUri: string, requestedKind: WorkflowTypeKind): string {
        return `${this.sidecar.settingsNamespace()}::${requestedKind}::${sourceUri}`;
    }

    private recordTypeListCacheHit(sourceUri: string, requestedKind: WorkflowTypeKind, typeName: string): void {
        const cacheKey = this.typeListCacheKey(sourceUri, requestedKind);
        const cached = CreateNodeOperationHandler.typeListCache.get(cacheKey);
        if (!cached || cached.expiresAt <= Date.now() || cached.names.includes(typeName)) {
            return;
        }
        CreateNodeOperationHandler.typeListCache.set(cacheKey, {
            expiresAt: cached.expiresAt,
            names: [...cached.names, typeName]
        });
    }

    private typeLabelForPicker(requestedKind: WorkflowTypeKind): string {
        return this.sidecar.createNodeStrings().typeLabel(requestedKind);
    }

    /**
     * Ask a variant node which shape it is, and collect what that answer needs.
     *
     * Every word a person reads here comes from the product: the question, the
     * names of the choices, what each one still needs. The toolkit knows only
     * that such a question exists and how to ask one — naming the variants
     * itself is exactly the product vocabulary it must not carry.
     */
    private async collectVariantArgs(
        sourceUri: string,
        variant: CreateNodeVariant,
        headless: boolean,
        operation: { args?: Record<string, unknown> },
        /** Skip the answers that describe the class, when the class already exists. */
        instanceOnly = false,
        /** The choice made already, on the type pick (`choicesInTypePick`). */
        chosen?: CreateNodeVariantChoice
    ): Promise<CollectedVariantArgs | undefined> {
        const collected: Record<string, string> = {};

        if (headless) {
            return this.collectVariantArgsHeadless(variant, operation, await this.variantChoices(sourceUri, variant), instanceOnly);
        }

        // A class that exists was made from one of the choices already,
        // when they are the kinds of type the variant makes: only what
        // describes the node is asked.
        let choice = chosen ?? (instanceOnly && variant.choicesInTypePick ? { label: '', args: {} } : undefined);
        if (!choice) {
            const choices = await this.variantChoices(sourceUri, variant);
            const picked = await vscode.window.showQuickPick(
                choices.map(option => ({
                    label: option.label,
                    description: option.description,
                    detail: option.detail,
                    // Two choices may share a label (a product's and the
                    // workspace's): the row carries its own.
                    option
                })),
                { placeHolder: variant.prompt }
            );
            if (!picked) {
                return undefined;
            }
            choice = picked.option;
        }
        Object.assign(collected, choice.args ?? {});

        if (choice.followUp && !(instanceOnly && (choice.followUp.target ?? 'type') === 'type')) {
            const value = await this.collectFollowUp(choice.followUp);
            if (choice.followUp.required && !value) {
                // Refused rather than created half-formed: the node cannot work
                // without this, and reporting that later is worse than not
                // creating it now.
                return undefined;
            }
            if (value) {
                collected[choice.followUp.argName] = value;
            }
        }

        if (variant.extra && !(instanceOnly && (variant.extra.target ?? 'type') === 'type')) {
            const extra = (await vscode.window.showInputBox({
                prompt: variant.extra.prompt,
                placeHolder: variant.extra.placeHolder
            }))?.trim();
            // Absent, not empty. An empty string is a value, and products write
            // it into the file as one.
            if (extra) {
                collected[variant.extra.argName] = extra;
            }
        }

        return this.splitByTarget(variant, collected);
    }

    /**
     * The candidate a picked variant's node is made from.
     *
     * Interactively, the sidecar's candidates are offered as they come. An
     * agent names one instead — its type and its value — and is told the
     * candidates when it does not, as it is told the types for a plain node.
     */
    private async pickCandidate(
        sourceUri: string,
        variant: CreateNodeVariant,
        pick: CreateNodeVariantPick,
        headless: boolean,
        operation: { args?: Record<string, unknown> },
        givenType: string | undefined
    ): Promise<CreateNodeVariantCandidate | undefined> {
        const result = await this.sendSidecarListDetailed(sourceUri, {
            op: this.sidecar.sidecarOp(pick.op),
            args: {}
        });
        const raw = result.ok ? result.response?.diagnostic?.['candidates'] : undefined;
        const candidates: CreateNodeVariantCandidate[] = Array.isArray(raw)
            ? raw.filter((c: any): c is CreateNodeVariantCandidate =>
                c && typeof c.label === 'string' && typeof c.type === 'string' && typeof c.value === 'string')
            : [];

        if (headless) {
            const params = operation.args?.['params'];
            const givenValue = String(
                operation.args?.[pick.argName]
                ?? (params && typeof params === 'object' ? (params as Record<string, unknown>)[pick.argName] : '')
                ?? ''
            ).trim();
            if (!givenType || !givenValue) {
                const offered = candidates.map(c => `${c.type} (${pick.argName}=${c.value})`).join(', ');
                this.failAgent(this.agentAmbiguityMessage(
                    `create a ${this.typeLabelForPicker(variant.kind)}`,
                    `pass args.type and args.${pick.argName}`
                ) + (offered ? ` Available: ${offered}.` : ''));
                return undefined;
            }
            const known = candidates.find(c => c.type === givenType && c.value === givenValue);
            return known ?? { label: givenType, type: givenType, value: givenValue };
        }

        if (!result.ok) {
            this.showSidecarFailure(`list ${this.typeLabelForPicker(variant.kind)} candidates`, result);
            return undefined;
        }
        if (candidates.length === 0) {
            void vscode.window.showInformationMessage(pick.emptyMessage);
            return undefined;
        }
        const chosen = await vscode.window.showQuickPick(
            candidates.map(candidate => ({
                label: candidate.label,
                description: candidate.description,
                detail: candidate.detail,
                candidate
            })),
            { placeHolder: pick.prompt, matchOnDescription: true, matchOnDetail: true }
        );
        return chosen?.candidate;
    }

    /**
     * Sort the answers into the class and the node.
     *
     * A decorator argument and a constructor parameter travel to different
     * sidecar operations, and neither rejects an argument it does not know —
     * the far end takes keyword arguments, so a misrouted one surfaced as
     * "unexpected keyword argument" from inside the sidecar.
     */
    private splitByTarget(
        variant: CreateNodeVariant,
        collected: Record<string, string>
    ): CollectedVariantArgs {
        const targets = new Map<string, CreateNodeVariantTarget>();
        for (const choice of variant.choices) {
            if (choice.followUp) {
                targets.set(choice.followUp.argName, choice.followUp.target ?? 'type');
            }
        }
        if (variant.extra) {
            targets.set(variant.extra.argName, variant.extra.target ?? 'type');
        }

        const typeArgs: Record<string, string> = {};
        const instanceParams: Record<string, string> = {};
        for (const [name, value] of Object.entries(collected)) {
            if (targets.get(name) === 'instance') {
                instanceParams[name] = value;
            } else {
                typeArgs[name] = value;
            }
        }
        return { typeArgs, instanceParams };
    }

    /** Whether any answer this variant collects describes a node rather than the class. */
    private hasInstanceParams(variant: CreateNodeVariant): boolean {
        return variant.choices.some(c => (c.followUp?.target ?? 'type') === 'instance')
            || (variant.extra ? (variant.extra.target ?? 'type') === 'instance' : false);
    }

    /**
     * The choices of a variant: its own, then those the sidecar answers its
     * `choicesOp` with, each in the place of one of its own with the same
     * `args`. Its own alone when it has no `choicesOp`, when the sidecar does
     * not list that op, or when the answer fails: an older sidecar is not an
     * error.
     */
    private async variantChoices(sourceUri: string, variant: CreateNodeVariant): Promise<CreateNodeVariantChoice[]> {
        const choices = [...variant.choices];
        const query = variant.choicesOp;
        if (!query) {
            return choices;
        }
        let raw: unknown;
        try {
            if (!(await this.sidecar.supportsOp(sourceUri, query.op))) {
                return choices;
            }
            const result = await this.sendSidecarListDetailed(sourceUri, {
                op: this.sidecar.sidecarOp(query.op),
                args: { ...(query.args ?? {}) }
            });
            raw = result.ok ? result.response?.diagnostic?.['choices'] : undefined;
        } catch {
            return choices;
        }
        for (const answered of Array.isArray(raw) ? raw : []) {
            const choice = choiceFromSidecar(answered);
            if (!choice) {
                continue;
            }
            const same = choices.findIndex(own => sameArgs(own.args ?? {}, choice.args ?? {}));
            if (same >= 0) {
                // What the row says is the sidecar's; what it still asks is
                // the product's own.
                const followUp = choices[same].followUp;
                choices[same] = followUp ? { ...choice, followUp } : choice;
            } else {
                choices.push(choice);
            }
        }
        return choices;
    }

    /** The same answers, passed in rather than asked for. */
    private collectVariantArgsHeadless(
        variant: CreateNodeVariant,
        operation: { args?: Record<string, unknown> },
        choices: CreateNodeVariantChoice[] = variant.choices,
        /** The class exists: no choice is made, only what describes the node is read. */
        instanceOnly = false
    ): CollectedVariantArgs | undefined {
        const collected: Record<string, string> = {};
        const argNames = new Set<string>();
        for (const choice of choices) {
            Object.keys(choice.args ?? {}).forEach(name => argNames.add(name));
            if (choice.followUp) {
                argNames.add(choice.followUp.argName);
            }
        }
        if (variant.extra) {
            argNames.add(variant.extra.argName);
        }
        for (const name of argNames) {
            const value = String(operation.args?.[name] ?? '').trim();
            if (value) {
                collected[name] = value;
            }
        }

        let chosen: CreateNodeVariantChoice | undefined;
        if (variant.choicesInTypePick && instanceOnly) {
            chosen = undefined;
        } else if (variant.choicesInTypePick) {
            // The choice is the kind of type made, so it is the one whose
            // arguments are exactly those given: none given, the one with none.
            const choiceArgNames = new Set(choices.flatMap(choice => Object.keys(choice.args ?? {})));
            const given = Object.fromEntries(Object.entries(collected).filter(([name]) => choiceArgNames.has(name)));
            chosen = choices.find(choice => sameArgs(choice.args ?? {}, given));
            if (!chosen && choices.length > 0) {
                const base = this.sidecar.createNodeStrings().sidecarDisplayName;
                this.failAgent(`${base}: no new ${this.typeLabelForPicker(variant.kind)} is made from ${JSON.stringify(given)}: `
                    + `pass the args of one of: ${describeChoices(choices)}.`);
                return undefined;
            }
        } else {
            chosen = choices.find(choice =>
                Object.entries(choice.args ?? {}).every(([key, value]) => collected[key] === value));
        }
        const needed = chosen?.followUp;
        if (needed?.required && !collected[needed.argName]) {
            this.showAgentAmbiguity(
                `create a ${this.typeLabelForPicker(variant.kind)}`,
                `pass args.${needed.argName}`
            );
            return undefined;
        }
        return this.splitByTarget(variant, collected);
    }

    /**
     * The value a chosen variant still needs.
     *
     * A `text` input asks for it directly. The dialog kinds offer to browse OR
     * to type it by hand, because the target may not exist yet — a file the
     * workflow has still to produce, or a path filled in later.
     */
    private async collectFollowUp(
        followUp: CreateNodeVariantFollowUp
    ): Promise<string | undefined> {
        if (followUp.input === 'text') {
            return (await vscode.window.showInputBox({
                prompt: followUp.prompt,
                placeHolder: followUp.placeHolder
            }))?.trim();
        }

        // Nothing to choose between when typing is not on offer and the value
        // is required: open the dialog rather than asking a one-answer question.
        if (followUp.allowTypedPath === false && followUp.required) {
            return this.browseFor(followUp);
        }

        const BROWSE = followUp.browseLabel ?? 'Browse…';
        const TYPE = followUp.typeLabel ?? 'Type a path…';
        const SKIP = followUp.skipLabel ?? 'Skip';
        const choice = await vscode.window.showQuickPick(
            [
                { label: BROWSE },
                ...(followUp.allowTypedPath === false ? [] : [{ label: TYPE }]),
                ...(followUp.required ? [] : [{ label: SKIP }])
            ],
            { placeHolder: followUp.prompt }
        );
        if (!choice || choice.label === SKIP) {
            return undefined;
        }

        if (choice.label === BROWSE) {
            return this.browseFor(followUp);
        }

        return (await vscode.window.showInputBox({
            prompt: followUp.prompt,
            placeHolder: followUp.placeHolder
        }))?.trim();
    }

    /** The workspace dialog for a follow-up, as a path relative to the workspace. */
    private async browseFor(followUp: CreateNodeVariantFollowUp): Promise<string | undefined> {
        const wantFolder = followUp.input === 'folder';
        const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            canSelectFiles: !wantFolder,
            canSelectFolders: wantFolder,
            openLabel: followUp.openLabel,
            ...(followUp.filters && !wantFolder ? { filters: followUp.filters } : {})
        });
        const file = picked?.[0];
        // Relative, so the declaration survives the project being opened
        // somewhere else.
        return file ? vscode.workspace.asRelativePath(file, false) : undefined;
    }
    private classNamePlaceholderForPicker(requestedKind: WorkflowTypeKind): string {
        return this.sidecar.createNodeStrings().classNamePlaceholder(requestedKind);
    }

    private async collectProjectPythonFiles(scanRoots: string[], currentFilePath: string): Promise<string[]> {
        const workspaceAny = vscode.workspace as typeof vscode.workspace & {
            findFiles?: (
                include: unknown,
                exclude?: string | null,
                maxResults?: number,
                token?: vscode.CancellationToken
            ) => Thenable<vscode.Uri[]>;
        };
        const relativePatternCtor = (vscode as typeof vscode & {
            RelativePattern?: new (base: string, pattern: string) => unknown;
        }).RelativePattern;

        if (typeof workspaceAny.findFiles === 'function' && typeof relativePatternCtor === 'function') {
            const discovered = new Set<string>();
            for (const root of scanRoots) {
                let uris: vscode.Uri[];
                try {
                    uris = await workspaceAny.findFiles(
                        new relativePatternCtor(root, '**/*.py'),
                        EXCLUDED_PYTHON_FIND_GLOB,
                        MAX_DISCOVERED_PYTHON_FILES
                    );
                } catch {
                    uris = [];
                }
                for (const uri of uris) {
                    const normalizedPath = path.resolve(uri.fsPath);
                    if (normalizedPath === path.resolve(currentFilePath)) {
                        continue;
                    }
                    discovered.add(normalizedPath);
                }
            }
            if (discovered.size > 0) {
                return [...discovered].sort((left, right) => left.localeCompare(right));
            }
        }

        const files = await collectPythonFilesUnderRoots(scanRoots, currentFilePath, { excludedDirs: EXCLUDED_SCAN_DIRS });
        return files.sort((left, right) => left.localeCompare(right));
    }

    private extractDiagnosticStringArray(result: SidecarInvocationResult, field: 'types' | 'names', action: string): string[] | undefined {
        if (!result.ok) {
            if (this.sidecar.createNodeBehavior().surfaceSidecarListErrors) {
                this.showSidecarFailure(action, result);
                return undefined;
            }
            return [];
        }

        const values = result.response?.diagnostic?.[field];
        if (Array.isArray(values) && values.every(value => typeof value === 'string')) {
            return values;
        }

        if (this.sidecar.createNodeBehavior().surfaceSidecarListErrors) {
            void vscode.window.showErrorMessage(
                this.sidecar.createNodeStrings().invalidListResponse(action, field)
            );
            return undefined;
        }

        return [];
    }

    /**
     * Surface a non-interactive, actionable failure for an agent-dispatched creation that lacks a
     * value the palette dialog would otherwise collect. This is a passive error notification — it
     * never blocks on user input — so the agent-facing operation fails cleanly and the message tells
     * the caller exactly which `args.*` to supply (the MCP layer relays tool errors to the agent).
     */
    private showAgentAmbiguity(action: string, hint: string): void {
        this.failAgent(this.agentAmbiguityMessage(action, hint));
    }

    private agentAmbiguityMessage(action: string, hint: string): string {
        const base = this.sidecar.createNodeStrings().sidecarDisplayName;
        return `${base}: cannot ${action} without a required value — ${hint}.`;
    }

    /**
     * Surface an agent-facing rejection for a headless create: toast it for user visibility AND
     * record it on the outcome sink so the MCP tool relays `isError:true` with this exact message
     * to the agent (the toast alone is invisible to the agent).
     */
    private failAgent(message: string): void {
        void vscode.window.showErrorMessage(message);
        this.createNodeOutcomeSink?.recordRejected(message);
    }

    /**
     * Build the actionable "missing type" rejection, enriched with the concrete type names the
     * agent may pass. Listing is best-effort: any failure falls back to the base hint so a broken
     * sidecar never turns an actionable rejection into a thrown error.
     */
    private async agentMissingTypeMessage(sourceUri: string, requestedKind: WorkflowTypeKind, variant?: CreateNodeVariant): Promise<string> {
        const typeLabel = this.typeLabelForPicker(requestedKind);
        let message = this.agentAmbiguityMessage(`create ${typeLabel} node`, `pass args.type with an existing ${typeLabel} name`);
        try {
            const listResult = await this.listTypeNamesDetailed(sourceUri, requestedKind);
            const values = listResult.response?.diagnostic?.['types'];
            if (Array.isArray(values) && values.length > 0 && values.every((value: unknown) => typeof value === 'string')) {
                message = `${message} Available ${typeLabel} types: ${values.join(', ')}.`;
            }
        } catch {
            // Fall back to the base hint below — an unlistable sidecar must not throw here.
        }
        // A new one is made from one of the choices, named by its arguments.
        if (variant?.choicesInTypePick && !variant.pick) {
            const choices = await this.variantChoices(sourceUri, variant);
            if (choices.length > 0) {
                message = `${message} For a new one, pass a new args.type, args.createType true and the args of one of: `
                    + `${describeChoices(choices)}.`;
            }
        }
        return message;
    }

    private showSidecarFailure(action: string, result: SidecarInvocationResult): void {
        void vscode.window.showErrorMessage(this.sidecarFailureMessage(action, result));
    }

    private sidecarFailureMessage(action: string, result: SidecarInvocationResult): string {
        const detail = result.code ? ` (${result.code})` : '';
        const base = this.sidecar.createNodeStrings().sidecarDisplayName;
        const message = result.message?.trim() || `Operation failed while trying to ${action}.`;
        return `${base} failed to ${action}${detail}: ${message}`;
    }

    /**
     * The arguments to make `entityName` with, as source text: each parameter
     * of `typeName` that has no default and is not given already (`given`),
     * asked of the user; an agent's `args.expressions`, all of them, checked
     * to give those. Nothing when the producer takes none, or there is none
     * to send; null when the user cancelled, or an agent left one out.
     */
    private async askRequiredArguments(
        sourceUri: string,
        typeName: string,
        entityName: string,
        given: string[],
        headless: boolean,
        operation: CreateNodeOperation
    ): Promise<Record<string, string> | undefined | null> {
        if (!(await this.sidecar.hasFeature(sourceUri, CREATE_NODE_EXPRESSIONS))) {
            return undefined;
        }
        const required = ((await requiredParametersOf(this.sidecar, sourceUri, typeName)) ?? [])
            .filter(parameter => !given.includes(parameter.name));
        const expressions: Record<string, string> = {};
        if (headless) {
            const raw = operation.args?.['expressions'];
            for (const [name, text] of Object.entries(raw && typeof raw === 'object' ? raw as Record<string, unknown> : {})) {
                if (typeof text === 'string' && text.trim() !== '') {
                    expressions[name] = text.trim();
                }
            }
            const missing = required.filter(parameter => expressions[parameter.name] === undefined);
            if (missing.length > 0) {
                const base = this.sidecar.createNodeStrings().sidecarDisplayName;
                this.failAgent(`${base}: '${typeName}' has to be given ${missing.map(parameter => `'${parameter.name}'`).join(', ')}: `
                    + `pass args.expressions {${missing.map(parameter => `"${parameter.name}": "<expression>"`).join(', ')}}.`);
                return null;
            }
            return Object.keys(expressions).length > 0 ? expressions : undefined;
        }
        const answers = await askArguments(entityName, typeName, required);
        if (!answers) {
            return null;
        }
        return Object.keys(answers).length > 0 ? answers : undefined;
    }

    private uniqueInstanceName(base: string, taken: Set<string>): string {
        if (!taken.has(base)) {
            return base;
        }
        let idx = 2;
        while (taken.has(`${base}${idx}`)) {
            idx += 1;
        }
        return `${base}${idx}`;
    }
}

/** Whether two sets of choice arguments are the same: the same names, each with the same value. */
function sameArgs(left: Record<string, string>, right: Record<string, string>): boolean {
    const names = Object.keys(left);
    return names.length === Object.keys(right).length
        && names.every(name => Object.prototype.hasOwnProperty.call(right, name) && right[name] === left[name]);
}

/**
 * A choice the sidecar answered, or nothing when it is malformed. Only what
 * a row shows and the arguments it sends are read: a follow-up question is
 * the product's to declare, not the sidecar's.
 */
function choiceFromSidecar(raw: unknown): CreateNodeVariantChoice | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const entry = raw as Record<string, unknown>;
    const label = typeof entry['label'] === 'string' ? entry['label'].trim() : '';
    if (!label) {
        return undefined;
    }
    const rawArgs = entry['args'];
    if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
        return undefined;
    }
    const args: Record<string, string> = {};
    for (const [name, value] of Object.entries((rawArgs ?? {}) as Record<string, unknown>)) {
        if (typeof value !== 'string') {
            return undefined;
        }
        // As an agent's args are read: trimmed, and an empty one is none.
        if (value.trim() !== '') {
            args[name] = value.trim();
        }
    }
    const text = (key: string): string | undefined =>
        typeof entry[key] === 'string' && (entry[key] as string).trim() !== '' ? (entry[key] as string) : undefined;
    const description = text('description');
    const detail = text('detail');
    const typeName = text('typeName')?.trim();
    return {
        label,
        args,
        ...(description ? { description } : {}),
        ...(detail ? { detail } : {}),
        ...(typeName ? { typeName } : {})
    };
}

/** The choices, for an agent: each label with the arguments that name it. */
function describeChoices(choices: CreateNodeVariantChoice[]): string {
    return choices.map(choice => {
        const args = Object.entries(choice.args ?? {});
        return args.length === 0
            ? `${choice.label} (no args)`
            : `${choice.label} (${args.map(([name, value]) => `args.${name} ${JSON.stringify(value)}`).join(', ')})`;
    }).join('; ');
}
