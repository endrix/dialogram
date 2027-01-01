/**
 * Sidecar runtime configuration.
 *
 * All product values a sidecar-backed model source needs, assembled from the
 * product's `SidecarProfileInput`. NO product defaults here — the toolkit stays
 * product-neutral; the concrete values live in the product's profile literal.
 */

import * as os from 'node:os';
import * as path from 'node:path';
import { inject, injectable } from 'inversify';
import type { RecordedFiringOutcome } from '@dialogram/shared';

/** The kinds of definition create-node can produce. */
/**
 * The kinds create-node can produce.
 *
 * Open on purpose. The named ones are what the platform itself knows about; the
 * trailing `(string & {})` lets a product introduce a kind of its own and label
 * it through its profile, without the platform having to learn the word. The
 * literals still autocomplete.
 */
export type CreateNodeTypeKind =
    | 'workflow' | 'task' | 'tool' | 'agent' | 'viewer'
    // eslint-disable-next-line @typescript-eslint/ban-types
    | (string & {});

/**
 * User-visible vocabulary/messages for the create-node flow. Product-supplied — the toolkit
 * carries NO branded text; the consuming extension provides the exact strings per product.
 */
export interface CreateNodeStrings {
    /** Prompt shown when naming a brand-new top-level definition (varies by kind for some products). */
    newTypeNamePrompt: (kind: CreateNodeTypeKind) => string;
    /** Human label for a kind in pickers and error messages (e.g. 'workflow'/'task' vs 'network'/'actor'). */
    typeLabel: (kind: CreateNodeTypeKind) => string;
    /** Placeholder class name shown in the new-type input box (e.g. 'MyWorkflow' vs 'MyNetwork'). */
    classNamePlaceholder: (kind: CreateNodeTypeKind) => string;
    /** Display name of the sidecar used in failure messages (product-supplied, e.g. a 'Foo sidecar' label). */
    sidecarDisplayName: string;
    /** Shown when a capabilities probe response is malformed. */
    invalidCapabilitiesResponse: string;
    /** Shown when required sidecar operations are missing, given the missing op names. */
    missingCapabilities: (missingOps: string[]) => string;
    /** Shown when a list response is malformed, given the attempted action and the missing field. */
    invalidListResponse: (action: string, field: string) => string;
}

/**
 * How a follow-up value is collected once a variant is chosen.
 *
 * `file` and `folder` open the matching workspace dialog; `text` asks for it
 * by hand, which is the only option for a value that does not exist on disk —
 * a URL, or a file the workflow has yet to produce.
 */
export type CreateNodeVariantInput = 'file' | 'folder' | 'text';

/**
 * Where a collected answer belongs.
 *
 * `type` is a decorator argument: it describes the class, so it is asked once
 * when the class is written. `instance` is a constructor parameter: it
 * describes one node, so it is asked every time a node is created — including
 * when the class already exists, which is the case that is easy to miss.
 */
export type CreateNodeVariantTarget = 'type' | 'instance';

/** The value a chosen variant still needs, and how to ask for it. */
export interface CreateNodeVariantFollowUp {
    /** Name of the argument this fills in — see `target` for which one. */
    argName: string;
    /** Defaults to `type`. */
    target?: CreateNodeVariantTarget;
    /** Refuse to continue without it, rather than creating a node that cannot work. */
    required: boolean;
    input: CreateNodeVariantInput;
    /** Shown above the picker, or as the input box's prompt. */
    prompt: string;
    placeHolder?: string;
    /** Confirm label on the open dialog (`file`/`folder` only). */
    openLabel?: string;
    /** Extension filter for the open dialog, e.g. `{ Python: ['py'] }`. */
    filters?: Record<string, string[]>;
    /**
     * Offer to type the path by hand instead of browsing to it.
     *
     * For a target that may not exist yet — one the workflow has still to
     * produce, or a path filled in later — that escape is the whole point.
     * For one that must already exist it is a step in the way, so the dialog
     * opens directly. Defaults to offering it, which is the safe direction:
     * an extra choice beats no way to name the file.
     */
    allowTypedPath?: boolean;
    /** Wording for the browse / type-by-hand / skip choices offered before a dialog. */
    browseLabel?: string;
    typeLabel?: string;
    skipLabel?: string;
}

/** One answer to a variant's question, and what choosing it means. */
export interface CreateNodeVariantChoice {
    label: string;
    description?: string;
    detail?: string;
    /** Arguments this answer contributes to `createTaskType`. */
    args?: Record<string, string>;
    followUp?: CreateNodeVariantFollowUp;
    /**
     * The class name a new type made with this answer is offered under
     * (`choicesInTypePick`), made unique in the file (`Critic2`).
     */
    typeName?: string;
}

/**
 * Where a variant's choices beyond its own come from: a sidecar query (bare
 * op name) whose `diagnostic.choices` are offered after `choices`, each in
 * the shape of a {@link CreateNodeVariantChoice} without `followUp`.
 */
export interface CreateNodeVariantChoicesQuery {
    op: string;
    args?: Record<string, unknown>;
}

/**
 * What the profile assembler understands beyond the API version, so a
 * product can test for it before it declares something an older platform
 * would misread (`SidecarDialogramApi.createNodeFeatures`).
 *
 * - `variantChoices`: `CreateNodeVariant.choicesOp` and `choicesInTypePick`,
 *   `CreateNodeVariantChoice.typeName`, and the arguments of a variant on an
 *   agent's create with `createType` (`args.<name>` of a choice).
 * - `placedNodeArgs`: a placement's `nodeArg:<name>` arguments passed to
 *   the producer's create, under its `nodeArgsFeature` (`nodeArgsOf`).
 * - `scopes`: `createScopeVariants`, and the group a node is made in
 *   (`createNode`'s `scope`).
 */
export const CREATE_NODE_FEATURES: readonly string[] = ['variantChoices', 'placedNodeArgs', 'scopes'];

/**
 * One thing the sidecar found that a node can be made from.
 *
 * The sidecar answers the variant's `pick.op` with these in
 * `diagnostic.candidates`. Choosing one decides the node's type and the value
 * of its `pick.argName` parameter at once, so the type list is never shown.
 */
export interface CreateNodeVariantCandidate {
    label: string;
    description?: string;
    detail?: string;
    /** The type the node is made of. */
    type: string;
    /** The node's `pick.argName` constructor parameter. */
    value: string;
    /** Extra arguments `createNode` needs for it — an import, say. */
    nodeArgs?: Record<string, string>;
}

/**
 * Make the node from something the sidecar finds rather than from a type.
 *
 * For a node that stands for a thing that already exists in the project — a
 * file a past run left, say — the type list is the wrong question: the thing
 * decides the type. Only the product knows how to find such things, so the
 * sidecar is asked, and the toolkit only shows what comes back.
 */
export interface CreateNodeVariantPick {
    /** The sidecar query (bare op name) whose `diagnostic.candidates` are offered. */
    op: string;
    /** Constructor parameter the chosen candidate's `value` fills in. */
    argName: string;
    /** Shown above the list. */
    prompt: string;
    /** Shown instead of an empty list. */
    emptyMessage: string;
}

/**
 * A palette entry whose shape is chosen in the wizard rather than by its
 * element type.
 *
 * Several such entries share one element type, so the arg is what tells them
 * apart. Everything a person reads here is product vocabulary — the names of
 * the variants, the question that picks between them — so it is declared by
 * the product and the toolkit only runs it. Without this the toolkit would
 * have to name products in its own prompts, which is exactly what it must not
 * do.
 */
export interface CreateNodeVariant {
    /** The palette entry's arg that selects this variant, e.g. `myNodeKind`. */
    paletteArg: string;
    /** The task kind sent to `createTaskType`. */
    kind: CreateNodeTypeKind;
    /** The decorator that identifies one already written in the project. */
    decorator: string;
    /** The question that picks between the choices. */
    prompt: string;
    choices: CreateNodeVariantChoice[];
    /**
     * More choices, asked of the sidecar each time the wizard opens and
     * offered after `choices`. One with the same `args` as a choice of
     * `choices` takes its place, keeping the `followUp` of that choice. When
     * the sidecar does not list the op, or its answer fails, `choices` alone
     * are offered.
     */
    choicesOp?: CreateNodeVariantChoicesQuery;
    /**
     * Offer each choice as a "new" row of the type pick (`$(add) <label>`),
     * in place of one "Create new…" row and the question after the class
     * name. Choosing a row decides the choice, and the class name box holds
     * its `typeName`, made unique. With no choice to offer, the one "Create
     * new…" row stays. A node of a class that exists is asked only what
     * describes the node (`extra` with target `instance`). An agent's create
     * with `args.createType` makes the type of such a variant, from the
     * choice its arguments name (`args.<name>`); arguments that match no
     * choice are refused with the list. A variant without it is refused
     * `createType`, as before.
     */
    choicesInTypePick?: boolean;
    /**
     * Pick the node from what the sidecar finds, in place of the type list
     * and the choices (leave `choices` empty).
     */
    pick?: CreateNodeVariantPick;
    /** One last optional free-text value, asked after the choice is resolved. */
    extra?: {
        argName: string;
        /** Defaults to `type`. */
        target?: CreateNodeVariantTarget;
        prompt: string;
        placeHolder?: string;
    };
}

/**
 * A palette entry that makes a group in place of a node, in a diagram whose
 * producer writes groups (`createScope`).
 *
 * The entry is a row of `entityPaletteItems` like any other, of an element
 * type a node is made of, marked by an arg of the product's. What it makes is
 * the producer's to know: `kind` is its word, sent as it is. One question is
 * asked, the group's title, in the product's words; no answer makes nothing.
 * Made with a click inside a group that takes nodes (`accepts` on a scope),
 * the request names that group too. An agent's create passes the title as
 * `args.title`.
 */
export interface CreateScopeVariant {
    /** The palette entry's arg that selects this variant, e.g. `myGroupKind`. */
    paletteArg: string;
    /** What is made, in the producer's word: `createScope`'s `kind`. */
    kind: string;
    /** The question that asks for the title. */
    prompt: string;
    placeHolder?: string;
}

/**
 * Behavior axes the create-node flow branches on. Product-supplied booleans replace the old
 * product-profile checks — the toolkit no longer knows the product, only the behavior.
 */
export interface CreateNodeBehavior {
    /** Probe `getCapabilities` and validate `supportedOps` before creating a node. */
    capabilityProbeBeforeCreate: boolean;
    /** Merge locally source-scanned project type names into the sidecar-provided type list. */
    mergeProjectDiscoveredTypes: boolean;
    /** Surface sidecar list failures / malformed responses as errors (vs silently tolerating them). */
    surfaceSidecarListErrors: boolean;
}

/** All product values a sidecar-backed server needs. NO product defaults here. */
export interface SidecarRuntimeConfig {
    settingsNamespace: string;
    sidecarOperationPrefix: string;
    /** The setting and default naming the sidecar command. Required unless
     *  `readOnly`; asking a config that has none for the command throws. */
    sidecarCommandSettingKey?: string;
    sidecarCommandDefault?: string;
    /**
     * `true` for a profile whose diagram is a projection of a file drawn by
     * the CLI alone: there is no sidecar, nothing is edited, and the model
     * source never attempts the sidecar graph export (neither the static
     * fallback when the plan fails nor the node-identity lookup). Default
     * `false`, which keeps every path as it was.
     */
    readOnly?: boolean;
    cliCommandSettingKey: string;
    cliCommandDefault: string;
    cliPythonModule?: string;
    /** Variables every start of the CLI is given from the product's settings ({@link CliFolderListVariable}). */
    cliEnvironment?: readonly CliFolderListVariable[];
    /**
     * The setting, under `settingsNamespace`, that names variables every
     * start of the CLI is given, each with its value ({@link resolveVariablesSetting});
     * the `cliEnvironment` variables go over them. Absent: no such setting.
     */
    cliVariablesSettingKey?: string;
    /** `'python'` turns on the Python caller scan (`discoverCrossFileWorkflowCallers`)
     *  and the `.py` workspace walk behind it; default `'none'`. */
    navigation?: 'python' | 'none';
    /**
     * `true` publishes a graph document's own `errors` (the compiler's, at the
     * document root) to the Problems panel on a successful load, with their
     * file, line and column. Default `false`: a Python runtime's document
     * errors stay in the diagram's overlay, as they always have.
     */
    documentErrorsToProblems?: boolean;
    /** The product's reading of a run's recorded error (`SidecarProfileInput.recordedErrorStatus`). */
    recordedErrorStatus?: (error: Readonly<Record<string, unknown>>) => 'failed' | 'stopped' | undefined;
    /** The product's reading of a run's record for its firings' ends (`SidecarProfileInput.recordedFiringOutcomes`). */
    recordedFiringOutcomes?: (record: Readonly<Record<string, unknown>>) => readonly RecordedFiringOutcome[] | undefined;
    operationKinds: { createEntityPort: string; deleteEntityPort: string };
    /** Op prefixes this runtime accepts when rewriting foreign-prefixed ops
     *  (replaces the hardcoded product-prefix literal check). */
    acceptedOperationPrefixes: string[];
    /** Graph acquisition strategy: 'sidecar-export' or 'cli-plan'. */
    graphAcquisition: 'sidecar-export' | 'cli-plan';
    /** The sidecar's graph-export op (without prefix). Default `exportGraph`, which every sidecar answers to. */
    exportOp?: string;
    /** argv builder for the 'cli-plan' path, e.g. (file) => ['plan', file, '--format', 'graph', '--best-effort']. */
    cliGraphArgs?: (file: string, requestedWorkflow?: string) => string[];
    /**
     * The runtime arguments that export the whole hierarchy rooted at
     * `rootWorkflow` in `file` (product syntax). With it, a view of a nested
     * workflow, and the outline, are read from one cached export per root
     * instead of a plan per view (see `hierarchy-cache.ts`).
     */
    cliHierarchyArgs?: (file: string, rootWorkflow: string) => string[];
    /**
     * The product lists one family's nodes across the hierarchy
     * (`SidecarDiagramProfileInput.nodeList`): the hierarchy's graphs given
     * with a view have the insides of each unit answered by a past run
     * grafted in (`withRecordedUnits`). Without it they are not looked for.
     */
    listsNodes?: boolean;
    /** Product-specific label prefix for the sidecar-export failure message (the toolkit carries no
     *  product literal); defaults to a neutral 'Graph export failed' when unset. */
    graphExportFailureLabel?: string;
    /** Undo/redo command-label suffix appended by every operation handler (the value your
     *  extension profile supplies, such as a ' (product)' tag). Product-branded, so the toolkit carries none. */
    undoLabelSuffix: string;
    /** User-visible create-node vocabulary/messages; product-supplied (no toolkit defaults). */
    createNodeStrings: CreateNodeStrings;
    /** Create-node behavior axes; product-supplied (replaces the old product-profile branches). */
    createNodeBehavior: CreateNodeBehavior;
    /** Palette entries whose shape is chosen in the wizard; product-supplied, since every
     *  word in them is product vocabulary. Absent means the product contributes none. */
    createNodeVariants?: CreateNodeVariant[];
    /** Palette entries that make a group; product-supplied. Absent: none does. */
    createScopeVariants?: CreateScopeVariant[];
}

export const SIDECAR_RUNTIME_CONFIG = Symbol('SidecarRuntimeConfig');

/**
 * An environment variable the product's CLI is started with, from a setting
 * under the profile's namespace that lists folders: a runtime's search path,
 * for instance. Each folder is read as VS Code reads a path in its settings:
 * `~` and `${userHome}` are the home folder, `${workspaceFolder:name}` the
 * open folder of that name, `${env:NAME}` a variable of this extension's
 * environment; `${workspaceFolder}`, and a relative folder, start at the
 * folder every start of the CLI is in, the run root (`resolveRunRoot`: the
 * file's workspace folder, or its own folder when it is in none). The
 * folders, joined by the platform's path list separator (`:`, `;` on
 * Windows), replace the variable's value in this extension's environment; an
 * empty list leaves that value as it is.
 *
 * The setting is read for the run root, so a file opened through a link
 * takes the folder's value; the CLI command is read for the file itself.
 *
 * A workspace's own settings then reach the CLI's environment: a product
 * whose extension runs in an untrusted workspace lists the setting in its
 * `restrictedConfigurations`, so that only the user's value is read there.
 */
export interface CliFolderListVariable {
    /** The variable's name. */
    variable: string;
    /** The setting, under `settingsNamespace`, that lists the folders: an array of strings. */
    folderListSettingKey: string;
}

function toNonEmptyString(value: string | undefined, fallback: string): string {
    const next = String(value ?? '').trim();
    return next === '' ? fallback : next;
}

function isPythonInterpreterCommand(command: string): boolean {
    return /(^|\/)python(?:\d+(?:\.\d+)*)?$/i.test(command.trim());
}

/** `<prefix>.<opName>` — the fully-qualified sidecar op name for this runtime. */
export function sidecarOp(cfg: SidecarRuntimeConfig, opName: string): string {
    return `${cfg.sidecarOperationPrefix}.${opName}`;
}

/**
 * Resolve the configured sidecar command from VS Code settings (falling back to the default).
 *
 * Throws for a config with no sidecar (`readOnly`, or the fields left out): a
 * path that asks for the command there is a path that was going to spawn one,
 * and an error names it where a blank command would only fail to start.
 */
export function getSidecarCommand(
    cfg: SidecarRuntimeConfig,
    vscodeModule: typeof import('vscode'),
    scopeUri?: import('vscode').Uri
): string {
    if (cfg.sidecarCommandSettingKey === undefined || cfg.sidecarCommandDefault === undefined) {
        throw new Error(
            `${cfg.settingsNamespace}: this profile has no sidecar${cfg.readOnly ? ' (readOnly)' : ''}; nothing in it may invoke one.`
        );
    }
    const config = vscodeModule.workspace.getConfiguration(cfg.settingsNamespace, scopeUri);
    const configured = config.get<string>(cfg.sidecarCommandSettingKey, cfg.sidecarCommandDefault);
    return toNonEmptyString(configured, cfg.sidecarCommandDefault);
}

/**
 * Setting that raises the graph-load deadline, read under the product's own
 * namespace (`<namespace>.graphLoadTimeoutSeconds`).
 *
 * A deadline with no way to raise it turns a legitimately slow workflow into one
 * that can never be opened, so the escape hatch ships with the limit.
 */
export const GRAPH_LOAD_TIMEOUT_SETTING = 'graphLoadTimeoutSeconds';

/**
 * Default deadline for acquiring a graph, in ms.
 *
 * Generous on purpose: acquisition runs the user's own code (importing a module,
 * elaborating a workflow), and a first run can be slow for honest reasons. This
 * is here to catch the child that will NEVER answer, not to police slow ones.
 */
export const DEFAULT_GRAPH_LOAD_TIMEOUT_MS = 120_000;

/**
 * The sentence appended to a deadline-miss message, naming the setting that
 * raises it.
 *
 * A deadline the reader cannot see and cannot change reads as the tool refusing
 * to open their file. Naming the setting in the message is what turns it into a
 * decision they own — and it is the only place the setting is discoverable until
 * each product contributes it to its own `package.json`.
 */
export function graphLoadTimeoutHint(cfg: SidecarRuntimeConfig): string {
    return `If this workflow genuinely needs longer, raise \`${cfg.settingsNamespace}.${GRAPH_LOAD_TIMEOUT_SETTING}\`.`;
}

/** Resolve the graph-load deadline in ms from settings, falling back to the default. */
export function getGraphLoadTimeoutMs(
    cfg: SidecarRuntimeConfig,
    vscodeModule: typeof import('vscode'),
    scopeUri?: import('vscode').Uri
): number {
    const configured = vscodeModule.workspace
        .getConfiguration(cfg.settingsNamespace, scopeUri)
        .get<number>(GRAPH_LOAD_TIMEOUT_SETTING);
    // Zero or negative would mean "time out immediately", which nobody means by
    // it, and a non-number is a typo'd setting. Both fall back to the default.
    return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
        ? configured * 1000
        : DEFAULT_GRAPH_LOAD_TIMEOUT_MS;
}

/** The fields the CLI's start is resolved from; a run-driver config has them too. */
export type CliCommandConfig = Pick<SidecarRuntimeConfig, 'settingsNamespace' | 'cliCommandSettingKey' | 'cliCommandDefault' | 'cliPythonModule' | 'cliEnvironment' | 'cliVariablesSettingKey'>;

/** Resolve the CLI command from VS Code settings (falling back to the default). */
export function getCliCommand(
    cfg: CliCommandConfig,
    vscodeModule: typeof import('vscode'),
    scopeUri?: import('vscode').Uri
): string {
    const config = vscodeModule.workspace.getConfiguration(cfg.settingsNamespace, scopeUri);
    const configured = config.get<string>(cfg.cliCommandSettingKey, cfg.cliCommandDefault);
    return toNonEmptyString(configured, cfg.cliCommandDefault);
}

/** Resolve the CLI command + args-prefix (e.g. `python -m <module>` vs a bare binary). */
export function getCliInvocation(
    cfg: CliCommandConfig,
    vscodeModule: typeof import('vscode'),
    scopeUri?: import('vscode').Uri
): { cmd: string; argsPrefix: string[] } {
    const cmd = getCliCommand(cfg, vscodeModule, scopeUri);
    if (cfg.cliPythonModule && isPythonInterpreterCommand(cmd)) {
        return { cmd, argsPrefix: ['-m', cfg.cliPythonModule] };
    }
    return { cmd, argsPrefix: [] };
}

/**
 * The variables the product's settings give the CLI started for `scopeUri`
 * in `runRoot`: those the variables setting names (`cliVariablesSettingKey`),
 * then, over them, one per folder-list setting that lists at least one
 * folder (`cliEnvironment`). `runRoot` is the folder the start's working
 * directory is (`resolveRunRoot`), so a relative folder is the one the CLI
 * itself would read, and the settings are read for it: for a file named
 * through a link to a workspace folder, VS Code puts the file in no folder,
 * and the run root is that folder. An entry that cannot be read is left
 * out, and `leftOut` is told why.
 */
export function getCliVariables(
    cfg: Pick<CliCommandConfig, 'settingsNamespace' | 'cliEnvironment' | 'cliVariablesSettingKey'>,
    vscodeModule: typeof import('vscode'),
    scopeUri: import('vscode').Uri | undefined,
    runRoot: string | undefined,
    leftOut?: (message: string) => void
): Record<string, string> {
    const variables: Record<string, string> = {};
    const variablesKey = cfg.cliVariablesSettingKey;
    if (!variablesKey && (!cfg.cliEnvironment || cfg.cliEnvironment.length === 0)) {
        return variables;
    }
    const config = vscodeModule.workspace.getConfiguration(
        cfg.settingsNamespace, runRoot !== undefined ? vscodeModule.Uri.file(runRoot) : scopeUri);
    const context: FolderListContext = {
        base: runRoot,
        home: os.homedir(),
        folderNamed: name => vscodeModule.workspace.workspaceFolders?.find(folder => folder.name === name)?.uri.fsPath,
        env: process.env
    };
    if (variablesKey) {
        let given = config.get<unknown>(variablesKey);
        if (vscodeModule.workspace.isTrusted === false) {
            // A workspace not trusted does not set the CLI's environment: its
            // own value could load a library into every start (LD_PRELOAD,
            // PATH), whether or not the product restricted the setting.
            const inspected = config.inspect<unknown>(variablesKey);
            if (inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined) {
                leftOut?.(`${cfg.settingsNamespace}.${variablesKey}: the workspace's value is not read: the workspace is not trusted`);
            }
            given = inspected?.globalValue;
        }
        Object.assign(variables, resolveVariablesSetting(given, context, (name, why) =>
            leftOut?.(`${cfg.settingsNamespace}.${variablesKey}: ${name} is left out: ${why}`)));
    }
    for (const { variable, folderListSettingKey } of cfg.cliEnvironment ?? []) {
        const folders = resolveFolderList(config.get<unknown>(folderListSettingKey), context, (entry, why) =>
            leftOut?.(`${cfg.settingsNamespace}.${folderListSettingKey}: '${entry}' is left out: ${why}`));
        if (folders.length > 0) {
            putVariable(variables, variable, folders.join(path.delimiter));
        }
    }
    return variables;
}

/**
 * `variables[name] = value`; on Windows, where a variable's name is read
 * whatever its case, the one of any other case goes first, so the last given
 * is the one the CLI gets.
 */
function putVariable(
    variables: Record<string, string>,
    name: string,
    value: string,
    platform: NodeJS.Platform = process.platform
): void {
    if (platform === 'win32') {
        for (const key of Object.keys(variables)) {
            if (key !== name && key.toLowerCase() === name.toLowerCase()) {
                delete variables[key];
            }
        }
    }
    variables[name] = value;
}

/** A variable's name that reads as a secret's (a key, a token, a password): its value is not shown. */
const SECRET_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIALS?|AUTH)(?:_|$)/i;

/**
 * `value` as a run's output shows the variable `name`: as it is, unless the
 * name reads as a secret's (`OPENAI_API_KEY`, `GITHUB_TOKEN`), whose value is
 * hidden, since run output is copied into logs and screenshots.
 */
export function shownVariableValue(name: string, value: string): string {
    return SECRET_NAME.test(name) && value !== '' ? '(hidden)' : value;
}

/** What a folder-list entry, or a variable's value, is read against ({@link resolveFolderList}, {@link resolveVariablesSetting}). */
export interface FolderListContext {
    /** Where a relative folder and `${workspaceFolder}` start: the run root. None: kept as written, and `${workspaceFolder}` unknown. */
    base: string | undefined;
    /** `~` and `${userHome}`. */
    home: string;
    /** `${workspaceFolder:name}`: the open workspace folder of that name. */
    folderNamed(name: string): string | undefined;
    /** `${env:NAME}`; an entry naming one unset or empty is left out, as it would name another folder. */
    env: NodeJS.ProcessEnv;
}

/**
 * `text` with VS Code's variables of a setting read against `context`: `~`
 * alone or before the folder separator, and `${userHome}`, the home folder;
 * `${workspaceFolder}` the base, `${workspaceFolder:name}` the open folder
 * of that name, `${env:NAME}` a variable of this extension's environment.
 * Why not, when it names another user's home (`~name`), or a variable or
 * folder that is not known here (another variable, no base, no open folder
 * of that name, a variable unset or empty). A text that need not be a path
 * (`asText`, a variable's value) is refused a leading `~` only when it reads
 * as another user's home (`~name`, `~name/…`): `~=1.2` is kept as written.
 */
function expandSettingVariables(
    text: string,
    context: FolderListContext,
    asText = false
): { text: string } | { why: string } {
    let home = text;
    // `~\` is the home folder only where `\` separates folders.
    if (text === '~' || text.startsWith('~/') || (path.sep === '\\' && text.startsWith('~\\'))) {
        home = context.home + text.slice(1);
    } else if (text.startsWith('~') && (!asText || /^~[A-Za-z0-9._-]+(?:[\\/]|$)/.test(text))) {
        return { why: `it starts with '~' but not '~${path.sep}', as another user's home folder does, which is not read here` };
    }
    let unknown = false;
    const expanded = home.replace(/\$\{([^}]*)\}/g, (whole, name: string) => {
        const value = name === 'userHome' ? context.home
            : name === 'workspaceFolder' ? context.base
            : name.startsWith('workspaceFolder:') ? context.folderNamed(name.slice('workspaceFolder:'.length))
            : name.startsWith('env:') ? context.env[name.slice('env:'.length)] || undefined
            : undefined;
        if (value === undefined) {
            unknown = true;
            return whole;
        }
        return value;
    });
    return unknown ? { why: 'it names a variable or a folder that is not known here' } : { text: expanded };
}

/**
 * The variables a variables setting names, each with its value: an object
 * whose keys are the names. Each value is read with VS Code's variables of
 * a setting (`~`, `${userHome}`, `${workspaceFolder}`,
 * `${workspaceFolder:name}`, `${env:NAME}`, read against `context`) and is
 * otherwise kept as written: a value need not be a path, and a relative one
 * is read by the CLI from the folder it starts in, the run root, which is
 * `${workspaceFolder}`. A variable whose name is not one (letters, digits
 * and `_`, not starting with a digit: a stray space would leave the CLI
 * reading another), a value that is not text, or one that cannot be read
 * (a variable or folder not known here, another user's home) is left out,
 * and `leftOut` is given its name and why. Anything but an object names none.
 *
 * A workspace's own settings reach the CLI's environment through it, as
 * through a folder-list setting ({@link CliFolderListVariable}); in a
 * workspace that is not trusted {@link getCliVariables} reads the user's
 * value alone.
 */
export function resolveVariablesSetting(
    value: unknown,
    context: FolderListContext,
    leftOut?: (name: string, why: string) => void,
    platform: NodeJS.Platform = process.platform
): Record<string, string> {
    const variables: Record<string, string> = {};
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return variables;
    }
    for (const [name, given] of Object.entries(value as Record<string, unknown>)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            leftOut?.(JSON.stringify(name), 'it is not the name of a variable (letters, digits and _, not starting with a digit)');
            continue;
        }
        if (typeof given !== 'string') {
            leftOut?.(name, 'its value is not text');
            continue;
        }
        const expanded = expandSettingVariables(given, context, true);
        if ('why' in expanded) {
            leftOut?.(name, expanded.why);
            continue;
        }
        putVariable(variables, name, expanded.text, platform);
    }
    return variables;
}

/**
 * The folders a folder-list setting names, read as {@link CliFolderListVariable}
 * says. Blank and non-text entries are skipped; an entry naming another
 * user's home (`~name`), a variable other than `${userHome}`,
 * `${workspaceFolder}`, `${workspaceFolder:name}` and `${env:NAME}`, a
 * folder or variable that is not known (no base, no open folder of that
 * name, a variable unset or empty), or a folder holding the path list
 * separator once resolved, is left out, and `leftOut` is given it and why.
 * An entry that is a variable alone, `${env:NAME}`, gives each folder of
 * its value, which may be a list (a search path the user already has): the
 * value is always read as a list, so a folder whose own name holds the
 * separator is two, and an empty part (the current folder, to some
 * runtimes) is dropped. A lone string is a list of one.
 */
export function resolveFolderList(
    value: unknown,
    context: FolderListContext,
    leftOut?: (entry: string, why: string) => void
): string[] {
    const entries: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    const folders: string[] = [];
    for (const entry of entries) {
        if (typeof entry !== 'string' || entry.trim() === '') {
            continue;
        }
        const folder = entry.trim();
        // A variable that is a list itself (a search path the user has): each of its folders.
        const list = /^\$\{env:([^}]+)\}$/.exec(folder);
        if (list) {
            const parts = (context.env[list[1]] ?? '').split(path.delimiter).map(part => part.trim()).filter(part => part !== '');
            if (parts.length === 0) {
                leftOut?.(entry, 'it names a variable or a folder that is not known here');
            }
            for (const part of parts) {
                pushFolder(part, entry);
            }
            continue;
        }
        const expanded = expandSettingVariables(folder, context);
        if ('why' in expanded) {
            leftOut?.(entry, expanded.why);
            continue;
        }
        pushFolder(expanded.text, entry);
    }
    return folders;

    /** `folder` resolved from the base (on Windows a folder rooted without a drive takes the base's), unless it would be read as two. */
    function pushFolder(folder: string, entry: string): void {
        const resolved = context.base !== undefined ? path.resolve(context.base, folder)
            : path.isAbsolute(folder) ? path.resolve(folder) : folder;
        // A folder whose name holds the separator, its own or the run root's, would be read as two.
        if (resolved.includes(path.delimiter)) {
            leftOut?.(entry, `its folder, ${resolved}, holds '${path.delimiter}', which separates the folders of the variable`);
            return;
        }
        folders.push(resolved);
    }
}

/**
 * `environment` (this extension's) with `variables` over it, for a CLI
 * start; undefined, so the environment is inherited as it is, when there are
 * none. On Windows, where a variable's name is read whatever its case, a
 * variable replaces the one of any case it had.
 */
export function cliProcessEnv(
    variables: Readonly<Record<string, string>> | undefined,
    environment: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv | undefined {
    if (!variables || Object.keys(variables).length === 0) {
        return undefined;
    }
    const env: NodeJS.ProcessEnv = { ...environment };
    if (platform === 'win32') {
        const names = new Set(Object.keys(variables).map(name => name.toLowerCase()));
        for (const key of Object.keys(env)) {
            if (names.has(key.toLowerCase())) {
                delete env[key];
            }
        }
    }
    return Object.assign(env, variables);
}

/**
 * Injectable façade over a {@link SidecarRuntimeConfig}. Was `DiagramServerRuntimeProfileService`
 * in diagram-server; its logic moved here verbatim, driven by the config instead of an injected
 * product profile. `rewriteSidecarOperation` accepts any prefix listed in
 * `cfg.acceptedOperationPrefixes` (the old hardcoded product-prefix literal check is gone).
 */
@injectable()
export class SidecarRuntimeService {
    constructor(
        @inject(SIDECAR_RUNTIME_CONFIG)
        private readonly cfg: SidecarRuntimeConfig
    ) {}

    get settingsNamespace(): string {
        return this.cfg.settingsNamespace;
    }

    get operationKinds(): { createEntityPort: string; deleteEntityPort: string } {
        return this.cfg.operationKinds;
    }

    get undoLabelSuffix(): string {
        return this.cfg.undoLabelSuffix;
    }

    get createNodeStrings(): CreateNodeStrings {
        return this.cfg.createNodeStrings;
    }

    get createNodeBehavior(): CreateNodeBehavior {
        return this.cfg.createNodeBehavior;
    }

    get createNodeVariants(): CreateNodeVariant[] {
        return this.cfg.createNodeVariants ?? [];
    }

    get createScopeVariants(): CreateScopeVariant[] {
        return this.cfg.createScopeVariants ?? [];
    }

    sidecarOp(opName: string): string {
        return sidecarOp(this.cfg, opName);
    }

    /** The prefixes the sidecar's ops may have: its own first, then the others the product accepts. */
    get operationPrefixes(): string[] {
        return [...new Set([this.cfg.sidecarOperationPrefix, ...(this.cfg.acceptedOperationPrefixes ?? [])])];
    }

    rewriteSidecarOperation(operation: string): string {
        const dot = operation.indexOf('.');
        if (dot <= 0) {
            return operation;
        }
        const prefix = operation.slice(0, dot);
        if (!this.cfg.acceptedOperationPrefixes.includes(prefix)) {
            return operation;
        }
        const suffix = operation.slice(dot + 1);
        return this.sidecarOp(suffix);
    }

    getSidecarCommand(vscodeModule: typeof import('vscode'), scopeUri?: import('vscode').Uri): string {
        return getSidecarCommand(this.cfg, vscodeModule, scopeUri);
    }

    getCliCommand(vscodeModule: typeof import('vscode'), scopeUri?: import('vscode').Uri): string {
        return getCliCommand(this.cfg, vscodeModule, scopeUri);
    }

    getCliInvocation(
        vscodeModule: typeof import('vscode'),
        scopeUri?: import('vscode').Uri
    ): { cmd: string; argsPrefix: string[] } {
        return getCliInvocation(this.cfg, vscodeModule, scopeUri);
    }
}
