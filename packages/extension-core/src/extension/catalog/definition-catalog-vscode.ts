/**
 * The catalog of definitions on VS Code's API: a tree view of the product's,
 * its commands, its context keys, the watchers of the provider's globs, of
 * the files that mark a project and of the folders, and the rule of workspace
 * trust.
 *
 * This module and what it imports hold nothing of GLSP, the diagram server or
 * the chat: a product's light bundle imports it through
 * `@dialogram/extension-core/catalog`, and `test/lazy-entry-light.test.ts`
 * keeps it so. Under the light entry's lazy platform
 * (`@dialogram/extension-core/lazy`), the catalog's commands that the
 * manifest names are registered before the platform loads, so they run at
 * once and load nothing.
 */
import * as vscode from 'vscode';
import type { DefinitionCatalogProvider, DefinitionIconFiles } from '@dialogram/shared/definition-catalog';
import {
    CATALOG_DEBOUNCE_MS,
    CATALOG_LARGE_GROUP,
    CatalogIndexer,
    catalogTree,
    providerFault,
    type CatalogGrouping,
    type CatalogNode,
    type CatalogSnapshot,
    type CatalogState
} from './catalog-model';
import { addToDiagram, type DefinitionPlacementOptions } from './add-to-diagram';

/** The commands of the view, by id. Each one the manifest names in a menu must be one of these. */
export interface DefinitionCatalogCommands {
    /** Looks for the projects again and indexes them whole. Default `<viewId>.refresh`. */
    refresh: string;
    /** Asks for the filter's text; an empty text clears it. Default `<viewId>.filter`. */
    filter: string;
    /** Clears the filter. Default `<viewId>.clearFilter`. */
    clearFilter: string;
    /**
     * Groups by project when grouped by kind, and by kind when grouped by
     * project; given `'kind'` or `'project'`, groups so. Default `<viewId>.groupBy`.
     */
    groupBy: string;
    /** Opens the source of a row's definition or problem. Default `<viewId>.reveal`. */
    reveal: string;
    /**
     * Puts a row's definition on the diagram editor in front, as the palette
     * creates it (see {@link DefinitionCatalogOptions.placement}); given no
     * row, the selected one. Default `<viewId>.addToDiagram`.
     */
    addToDiagram: string;
}

export interface DefinitionCatalogOptions {
    /** The id of the view, which the product's manifest declares under `contributes.views`. */
    viewId: string;
    provider: DefinitionCatalogProvider;
    /** Other ids for the commands; each one left out is `<viewId>.<name>`. */
    commands?: Partial<DefinitionCatalogCommands>;
    /**
     * The prefix of the context keys the view sets, for its welcome content and
     * its menus. Default the view's id. The keys are:
     *
     * - `<prefix>.state`: `untrusted`, `indexing`, `empty`, `ready` or
     *   `unsupported` (`CatalogState`); a later version may add values, so a
     *   `when` clause tests for the value it means (`<prefix>.state == empty`),
     *   never for the absence of another;
     * - `<prefix>.hasDefinitions`: whether any definition was found;
     * - `<prefix>.groupBy`: `kind` or `project`;
     * - `<prefix>.filtered`: whether a filter is set.
     *
     * In a workspace that is not trusted the view's message says why it is
     * empty, unless the manifest has welcome content for the view whose
     * `when` clause tests `<prefix>.state` for `untrusted`: VS Code hides the
     * welcome content of a view that has a message.
     */
    contextKey?: string;
    /** The debounce of file changes, in milliseconds. Default a quarter of a second. */
    debounceMs?: number;
    /**
     * More folders an icon's files may be under, beside the extension's own:
     * the folder of another installed extension that contributes a kind to
     * the product, whose drawing the product passes on. Each is held to the
     * rule of the extension's own folder (see {@link DefinitionIconFiles}).
     * Never a folder of the workspace, nor one the product took from a file
     * of the workspace: a folder named here is one the product vouches for.
     * Read once, at registration, while the provider's kinds are read at
     * each draw: a kind whose folder is named later shows its codicon until
     * the catalog is registered again, so a product whose contributors
     * change reloads, or registers again.
     */
    iconFolders?: readonly vscode.Uri[];
    /**
     * "Add to Diagram": the view type of the product's diagram editor and the
     * platform's place command (the profile's `commands.placeDefinition`).
     * With it, a row whose definition has a `place` has the context value
     * `definition.placeable` (or `definitionWithoutSource.placeable`), for the
     * manifest's menus (`viewItem =~ /\.placeable$/`), and the command
     * `addToDiagram` puts it on the diagram editor in front. Without it, the
     * rows are as before and the command says that the view gives no node.
     */
    placement?: DefinitionPlacementOptions;
}

export interface DefinitionCatalogHandle {
    /** Looks for the projects again and indexes them whole, or one project whole. Settles when indexed. */
    refresh(projectId?: string): Promise<void>;
    /** Shows a definition's row in the tree and selects it. False when the catalog has no such row under the filter. */
    reveal(itemId: string, projectId?: string): Promise<boolean>;
    /** What the catalog holds now. */
    snapshot(): CatalogSnapshot;
    /**
     * Called after a change of what the catalog holds or of its state, once
     * for a burst of changes (within a tenth of a second, or at the end of
     * the indexes).
     */
    onDidChange(listener: (snapshot: CatalogSnapshot) => void): vscode.Disposable;
    dispose(): void;
}

/**
 * The view's message in a workspace that is not trusted, unless the product's
 * welcome content says it: VS Code shows no welcome content while a view has a
 * message (`TreeViewPane.shouldShowWelcome`).
 */
const UNTRUSTED_MESSAGE = 'The workspace is not trusted, so its definitions are not read.';

/** Whether the product's manifest has welcome content for the view that its `when` shows in the untrusted state. */
function welcomesUntrusted(context: { extension?: { packageJSON?: any } }, viewId: string, keyPrefix: string): boolean {
    const entries: unknown = context.extension?.packageJSON?.contributes?.viewsWelcome;
    return Array.isArray(entries) && entries.some(entry =>
        entry?.view === viewId
        && typeof entry.when === 'string'
        && entry.when.includes(`${keyPrefix}.state`)
        && entry.when.includes('untrusted'));
}

const GROUPINGS: readonly CatalogGrouping[] = ['kind', 'project'];

/**
 * How long the tree waits, after a change of what it shows, for more changes
 * before VS Code is asked to draw it again: the indexes of a refresh draw the
 * tree once for each such span, and once more when they end.
 */
export const CATALOG_TREE_REFRESH_MS = 100;

/** The name of a file, as `Uri.path` gives it (already decoded once, and only once). */
const fileName = (uri: string): string => {
    const path = vscode.Uri.parse(uri).path;
    return path.slice(path.lastIndexOf('/') + 1) || uri;
};

/** The place of a file, as a screen reader is to say it: its name and its line. */
const placeOf = (uri: string | undefined, line: number | undefined): string =>
    uri ? `${fileName(uri)}${line !== undefined ? ` line ${line + 1}` : ''}` : '';

/** Whether the theme is one of high contrast, dark (3) or light (4): `vscode.ColorThemeKind`, by number, for a VS Code that has no light one. */
function inHighContrast(): boolean {
    const kind: number | undefined = vscode.window.activeColorTheme?.kind;
    return kind === 3 || kind === 4;
}

/**
 * A codicon in the plain colour of icons. VS Code tints the `symbol-*`
 * codicons in its workbench (a class orange, a method purple), as its
 * outline does; a product's palette, in a webview, draws the same glyph
 * plain. A row of the catalog is a kind of the product, not a symbol of a
 * language, so it is drawn as the product draws it, in the colour of the
 * rows beside it.
 */
export const PLAIN_ICON_COLOR = 'icon.foreground';

const plainCodicon = (id: string): vscode.ThemeIcon => new vscode.ThemeIcon(id, new vscode.ThemeColor(PLAIN_ICON_COLOR));

/**
 * A path with its `.` and `..` segments resolved, its empty ones dropped, and
 * a Windows drive letter in lower case (`/C:` and `/c:` are one drive, and
 * `Uri.toString()` writes it in lower case whatever the folder's own `path`
 * says); `undefined` when a `..` would go above the root, or when the path
 * holds a backslash, which a Windows host reads as a separator once the URI
 * is a file path again.
 */
function resolvedPath(path: string): string | undefined {
    if (path.includes('\\')) {
        return undefined;
    }
    const segments: string[] = [];
    for (const segment of path.split('/')) {
        if (segment === '' || segment === '.') {
            continue;
        }
        if (segment === '..') {
            if (segments.length === 0) {
                return undefined;
            }
            segments.pop();
            continue;
        }
        segments.push(segment);
    }
    if (segments.length > 0 && /^[A-Za-z]:$/.test(segments[0])) {
        segments[0] = segments[0].toLowerCase();
    }
    return `/${segments.join('/')}`;
}

/**
 * The file of an icon, as VS Code is to load it, when the URI names a file
 * under the folder given (the extension's own, or one the product names in
 * `iconFolders`): the same scheme and authority as the folder's, and a path under the folder's once both are resolved (and the
 * path decoded, as `Uri.path` gives it, so that an encoded `..` is one too).
 * The URI drawn is the folder's own with that path, so nothing of the string
 * but its path reaches VS Code. A path that still holds a percent sign below
 * the folder once decoded (`%252e%252e` in the string) is refused too, since
 * the window would decode it once more. `undefined` for any other: VS Code loads an
 * icon's file as soon as the row is drawn, and its workbench takes images
 * from any `https:` origin, so a URI from anywhere else would have VS Code
 * contact a server, or read a file, that the product did not ship. The rule
 * is the same where the folder is not a `file:` URI (a remote window, VS
 * Code for the Web): it compares to the folder, not to a list of schemes.
 */
function shippedFile(uri: string, extensionUri: vscode.Uri | undefined): vscode.Uri | undefined {
    // A folder that is not a `Uri` (a string, a plain object) holds nothing.
    if (!extensionUri || typeof extensionUri.scheme !== 'string' || typeof extensionUri.authority !== 'string'
        || typeof extensionUri.path !== 'string' || typeof extensionUri.with !== 'function') {
        return undefined;
    }
    let parsed: vscode.Uri;
    try {
        parsed = vscode.Uri.parse(uri, true);
    } catch {
        return undefined;
    }
    if (parsed.scheme.toLowerCase() !== extensionUri.scheme.toLowerCase()
        || parsed.authority.toLowerCase() !== extensionUri.authority.toLowerCase()) {
        return undefined;
    }
    const folder = resolvedPath(extensionUri.path);
    const path = resolvedPath(parsed.path);
    if (folder === undefined || path === undefined) {
        return undefined;
    }
    const under = folder === '/' ? '/' : `${folder}/`;
    if (!path.startsWith(under) || path.length <= under.length) {
        return undefined;
    }
    // A percent sign left below the folder once the path is decoded: VS Code
    // writes an icon's path into a URL as it is, and the window then reads a
    // `%2e%2e` there as `..`, which would leave the folder after this check.
    // The folder's own name may hold one; a file's below it may not.
    if (path.slice(under.length).includes('%')) {
        return undefined;
    }
    return extensionUri.with({ path });
}

/** The file of an icon under the first of `folders` that holds it, by {@link shippedFile}'s rule for each. */
function fileUnder(uri: unknown, folders: vscode.Uri | readonly vscode.Uri[] | undefined): vscode.Uri | undefined {
    if (typeof uri !== 'string') {
        return undefined;
    }
    for (const folder of Array.isArray(folders) ? folders : [folders]) {
        const file = shippedFile(uri, folder as vscode.Uri | undefined);
        if (file) {
            return file;
        }
    }
    return undefined;
}

/**
 * The icon a kind or an item gives a row: its files, light and dark; its
 * codicon, in the plain colour of icons, where it has no files, and in a
 * high-contrast theme, whose colours a codicon takes and a file does not;
 * nothing when it gives neither. Files are taken only when each is under
 * one of `folders`, the extension's own and those the product names (see
 * `shippedFile`); others are read as no files, and a row without a folder
 * has none.
 */
export function iconOf(
    source: { icon?: DefinitionIconFiles; codicon?: string } | undefined,
    highContrast: boolean,
    folders?: vscode.Uri | readonly vscode.Uri[]
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } | undefined {
    const files = source?.icon;
    const light = files ? fileUnder(files.light, folders) : undefined;
    const dark = files ? fileUnder(files.dark, folders) : undefined;
    const codicon = typeof source?.codicon === 'string' && source.codicon ? source.codicon : undefined;
    if (light && dark && !(highContrast && codicon)) {
        return { light, dark };
    }
    return codicon ? plainCodicon(codicon) : undefined;
}

/** What a group's own row shows: its label, its count, and its project's label. */
function groupRow(node: CatalogNode): string {
    return JSON.stringify([
        node.type,
        'count' in node ? node.count : node.type === 'problems' ? node.children.length : 0,
        'kind' in node ? node.kind?.label : undefined,
        'project' in node ? node.project?.label : undefined
    ]);
}

/**
 * What VS Code was shown, read before the tree is built again (a group is
 * then given its new rows in place): each group's own row and the ids of its
 * rows, each leaf, and the ids of the top rows.
 */
interface Drawn {
    groups: Map<string, { row: string; rows: string[] }>;
    leaves: Map<string, CatalogNode>;
    top: string[] | undefined;
}

/** Whether a row shows what it showed: a group is drawn again when its own row changed, as its rows are. */
function sameRow(drawn: Drawn, node: CatalogNode): boolean {
    if ('children' in node) {
        return drawn.groups.has(node.id);
    }
    const left = drawn.leaves.get(node.id);
    if (!left || left.type !== node.type) {
        return false;
    }
    if (left.type === 'item' && node.type === 'item') {
        if (left.showProject !== node.showProject || left.project.label !== node.project.label || left.kind?.label !== node.kind?.label) {
            return false;
        }
        // A file indexed again gives new objects for the definitions it still holds.
        return left.item === node.item || JSON.stringify(left.item) === JSON.stringify(node.item);
    }
    if (left.type === 'problem' && node.type === 'problem') {
        return JSON.stringify(left.problem) === JSON.stringify(node.problem);
    }
    return true;
}

/** Whether rows show what the rows of these ids showed, in the same order. */
function sameRows(drawn: Drawn, ids: readonly string[] | undefined, nodes: readonly CatalogNode[]): boolean {
    return ids !== undefined && ids.length === nodes.length && nodes.every((node, at) => node.id === ids[at] && sameRow(drawn, node));
}

/** A view that says why it cannot show the provider's definitions, with its commands doing nothing. */
function unsupportedCatalog(
    context: Pick<vscode.ExtensionContext, 'subscriptions'>,
    viewId: string,
    commands: DefinitionCatalogCommands,
    keyPrefix: string,
    fault: string
): DefinitionCatalogHandle {
    const disposables: vscode.Disposable[] = [];
    const empty = new vscode.EventEmitter<CatalogNode | undefined>();
    disposables.push(empty);
    const treeView = vscode.window.createTreeView<CatalogNode>(viewId, {
        treeDataProvider: { onDidChangeTreeData: empty.event, getChildren: () => [], getTreeItem: () => new vscode.TreeItem('') }
    });
    disposables.push(treeView);
    treeView.message = `This view cannot show its definitions: ${fault}`;
    void vscode.commands.executeCommand('setContext', `${keyPrefix}.state`, 'unsupported');
    for (const id of Object.values(commands)) {
        disposables.push(vscode.commands.registerCommand(id, () => undefined));
    }
    console.warn(`[dialogram] registerDefinitionCatalog (${viewId}): ${fault}`);
    let disposed = false;
    const handle: DefinitionCatalogHandle = {
        refresh: async () => undefined,
        reveal: async () => false,
        snapshot: () => ({ state: 'unsupported', projects: [] }),
        onDidChange: () => ({ dispose: () => undefined }),
        dispose: () => {
            if (!disposed) {
                disposed = true;
                for (const disposable of disposables.splice(0).reverse()) {
                    disposable.dispose();
                }
            }
        }
    };
    context.subscriptions.push({ dispose: () => handle.dispose() });
    return handle;
}

/**
 * Shows the catalog of the provider's definitions in the view `viewId`, and
 * keeps it as the workspace changes. The view is the product's: its container,
 * its title, its icon, its welcome content and its menus are in the
 * product's manifest. The first index runs once the view is first shown, or
 * at the first `refresh()` of the handle.
 *
 * A provider written for a contract this platform does not read is not
 * called: the view says why, its commands do nothing, and nothing is thrown.
 */
export function registerDefinitionCatalog(
    context: Pick<vscode.ExtensionContext, 'subscriptions'> & Partial<Pick<vscode.ExtensionContext, 'workspaceState' | 'extension' | 'extensionUri'>>,
    options: DefinitionCatalogOptions
): DefinitionCatalogHandle {
    const { viewId, provider } = options;
    // The folders an icon's files must be under: the extension's own, and those
    // the product vouches for, fixed here. Without any, no row draws a file.
    const extensionUri = context.extensionUri ?? context.extension?.extensionUri;
    const iconFolders: readonly vscode.Uri[] = [
        ...(extensionUri ? [extensionUri] : []),
        ...(Array.isArray(options.iconFolders) ? options.iconFolders : [])
    ];
    const commands: DefinitionCatalogCommands = {
        refresh: `${viewId}.refresh`,
        filter: `${viewId}.filter`,
        clearFilter: `${viewId}.clearFilter`,
        groupBy: `${viewId}.groupBy`,
        reveal: `${viewId}.reveal`,
        addToDiagram: `${viewId}.addToDiagram`,
        ...(options.commands ?? {})
    };
    const keyPrefix = options.contextKey ?? viewId;
    const fault = providerFault(provider);
    if (fault) {
        return unsupportedCatalog(context, viewId, commands, keyPrefix, fault);
    }
    const untrustedWelcome = welcomesUntrusted(context, viewId, keyPrefix);
    const placement = options.placement;
    const groupingKey = `dialogram.definitionCatalog.${viewId}.groupBy`;
    const storedGrouping = context.workspaceState?.get<CatalogGrouping>(groupingKey);
    let grouping: CatalogGrouping = storedGrouping && GROUPINGS.includes(storedGrouping) ? storedGrouping : 'kind';
    let filter = '';
    let started = false;
    let disposed = false;

    const disposables: vscode.Disposable[] = [];
    const treeChanged = new vscode.EventEmitter<CatalogNode | CatalogNode[] | undefined>();
    disposables.push(treeChanged);
    const listeners = new Set<(snapshot: CatalogSnapshot) => void>();

    let roots: CatalogNode[] | undefined;
    const parents = new Map<string, CatalogNode | undefined>();
    const byId = new Map<string, CatalogNode>();
    const contextValues = new Map<string, unknown>();

    const setContext = (name: string, value: unknown): void => {
        const key = `${keyPrefix}.${name}`;
        if (contextValues.get(key) === value) {
            return;
        }
        contextValues.set(key, value);
        void vscode.commands.executeCommand('setContext', key, value);
    };

    const indexer = new CatalogIndexer(provider, {
        folders: () => (vscode.workspace.workspaceFolders ?? []).map(folder => ({ uri: folder.uri.toString(), name: folder.name })),
        trusted: () => vscode.workspace.isTrusted !== false,
        canonical: uri => vscode.Uri.parse(uri).toString(),
        changed: () => changed(),
        busy: untilIdle => {
            void vscode.window.withProgress({ location: { viewId } }, () => untilIdle);
            void untilIdle.then(() => flushChanges());
        },
        filesUnder: (folder, globs, ignoredFolders) => filesUnder(folder, globs, ignoredFolders),
        log: message => console.warn(message)
    }, options.debounceMs ?? CATALOG_DEBOUNCE_MS);

    /**
     * Makes the tree again, and says which of its groups changed. VS Code
     * finds an element it was given by the object itself, so a group whose id
     * was there before is the same object, given its new rows; a group whose
     * rows are the same is not said. `undefined` when the top level changed.
     */
    const rebuild = (): CatalogNode[] | undefined => {
        const drawn: Drawn = { groups: new Map(), leaves: new Map(), top: roots?.map(node => node.id) };
        for (const [id, node] of byId) {
            if ('children' in node) {
                drawn.groups.set(id, { row: groupRow(node), rows: node.children.map(child => child.id) });
            } else {
                drawn.leaves.set(id, node);
            }
        }
        const old = new Map(byId);
        const fresh = catalogTree(indexer.snapshot(), provider.kinds, { grouping, filter });
        const changedGroups: CatalogNode[] = [];
        const reuse = (nodes: CatalogNode[]): CatalogNode[] => nodes.map(node => {
            if (!('children' in node)) {
                return node;
            }
            node.children = reuse(node.children);
            const previous = old.get(node.id);
            if (!previous || previous.type !== node.type || !('children' in previous)) {
                return node;
            }
            // A group fired is drawn again with its own row, so a change of its count or label fires it too.
            const was = drawn.groups.get(node.id);
            if (was?.row !== groupRow(node) || !sameRows(drawn, was?.rows, node.children)) {
                changedGroups.push(previous);
            }
            Object.assign(previous, node);
            return previous;
        });
        roots = reuse(fresh);
        parents.clear();
        byId.clear();
        const walk = (nodes: CatalogNode[], parent: CatalogNode | undefined): void => {
            for (const node of nodes) {
                parents.set(node.id, parent);
                byId.set(node.id, node);
                if ('children' in node) {
                    walk(node.children, node);
                }
            }
        };
        walk(roots, undefined);
        return sameRows(drawn, drawn.top, roots) ? changedGroups : undefined;
    };

    const treeOf = (): CatalogNode[] => {
        if (!roots) {
            rebuild();
        }
        return roots!;
    };

    const treeView = vscode.window.createTreeView<CatalogNode>(viewId, {
        treeDataProvider: {
            onDidChangeTreeData: treeChanged.event,
            getChildren: (node?: CatalogNode) => {
                if (!node) {
                    return treeOf();
                }
                return 'children' in node ? node.children : [];
            },
            getParent: (node: CatalogNode) => {
                treeOf();
                return parents.get(node.id);
            },
            getTreeItem: (node: CatalogNode) => treeItemOf(node)
        },
        showCollapseAll: true
    });
    disposables.push(treeView);
    // A row with files and a codicon shows the codicon in a high-contrast theme: a change of theme draws the rows again.
    const themed = vscode.window.onDidChangeActiveColorTheme?.(() => treeChanged.fire(undefined));
    if (themed) {
        disposables.push(themed);
    }

    const treeItemOf = (node: CatalogNode): vscode.TreeItem => {
        const expanded = vscode.TreeItemCollapsibleState.Expanded;
        // A group of more rows than this starts collapsed: VS Code draws the rows of an open group at each refresh.
        const openUnlessLarge = (rows: number): vscode.TreeItemCollapsibleState =>
            rows > CATALOG_LARGE_GROUP ? vscode.TreeItemCollapsibleState.Collapsed : expanded;
        switch (node.type) {
            case 'project': {
                const item = new vscode.TreeItem(node.project.label, expanded);
                item.id = node.id;
                item.iconPath = new vscode.ThemeIcon('folder');
                item.tooltip = vscode.Uri.parse(node.project.root).path;
                item.contextValue = 'definitionProject';
                item.accessibilityInformation = {
                    label: `Project ${node.project.label}, ${node.count} ${node.count === 1 ? 'definition' : 'definitions'}`
                };
                return item;
            }
            case 'kind': {
                const item = new vscode.TreeItem(node.kind.label, openUnlessLarge(node.count));
                item.id = node.id;
                item.description = String(node.count);
                item.iconPath = iconOf(node.kind, inHighContrast(), iconFolders) ?? plainCodicon('symbol-misc');
                item.contextValue = 'definitionKind';
                item.accessibilityInformation = {
                    label: `${node.kind.label}${node.project ? ` of ${node.project.label}` : ''}, ${node.count} ${node.count === 1 ? 'definition' : 'definitions'}`
                };
                return item;
            }
            case 'item': {
                const definition = node.item;
                const kind = provider.kinds.find(candidate => candidate.id === definition.kind);
                const item = new vscode.TreeItem(definition.name, vscode.TreeItemCollapsibleState.None);
                item.id = node.id;
                const detail = [definition.detail, node.showProject ? node.project.label : undefined].filter(Boolean).join(' · ');
                if (detail) {
                    item.description = detail;
                }
                item.tooltip = [`${kind?.label ?? definition.kind} ${definition.name}`, definition.detail, definition.summary]
                    .filter(Boolean)
                    .join('\n\n');
                // A definition's own icon, for a variant of its kind; else its kind's.
                const highContrast = inHighContrast();
                item.iconPath = iconOf(definition, highContrast, iconFolders) ?? iconOf(kind, highContrast, iconFolders) ?? plainCodicon('symbol-misc');
                item.accessibilityInformation = {
                    label: [
                        `${kind?.label ?? definition.kind} ${definition.name}`,
                        definition.detail,
                        `in ${node.project.label}`,
                        placeOf(definition.location?.uri, definition.location?.line)
                    ].filter(Boolean).join(', ')
                };
                item.contextValue = `${definition.location ? 'definition' : 'definitionWithoutSource'}${placement && definition.place ? '.placeable' : ''}`;
                if (definition.location) {
                    item.command = { command: commands.reveal, title: 'Open Definition', arguments: [node] };
                }
                return item;
            }
            case 'problems': {
                const item = new vscode.TreeItem('Problems', openUnlessLarge(node.children.length));
                item.id = node.id;
                item.description = String(node.children.length);
                item.accessibilityInformation = { label: `Problems, ${node.children.length}` };
                item.iconPath = new vscode.ThemeIcon('warning');
                item.contextValue = 'definitionProblems';
                return item;
            }
            case 'problem': {
                const { problem } = node;
                const where = problem.uri
                    ? `${fileName(problem.uri)}${problem.line !== undefined ? `:${problem.line + 1}` : ''}`
                    : problem.project?.label ?? 'Workspace';
                const item = new vscode.TreeItem(where, vscode.TreeItemCollapsibleState.None);
                item.id = node.id;
                item.description = problem.message;
                item.tooltip = problem.message;
                item.accessibilityInformation = {
                    label: `Problem${problem.uri ? ` in ${placeOf(problem.uri, problem.line)}` : problem.project ? ` of ${problem.project.label}` : ''}: ${problem.message}`
                };
                item.iconPath = new vscode.ThemeIcon('error');
                item.contextValue = 'definitionProblem';
                if (problem.uri) {
                    item.command = { command: commands.reveal, title: 'Open File', arguments: [node] };
                }
                return item;
            }
        }
    };

    const visibleRows = (): number => treeOf().filter(node => node.type !== 'problems').length;

    /** What the tree was last drawn from: the indexer's version, the grouping and the filter. */
    let drawn = '';
    /** What the listeners were last told: the indexer's version and its state. */
    let told = '';
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * The indexer changed: its state is said at once (a context key VS Code
     * holds), and the rest (the tree, the message, the listeners) once the
     * burst is over.
     */
    const changed = (): void => {
        if (disposed) {
            return;
        }
        setContext('state', indexer.state);
        refreshTimer ??= setTimeout(flushChanges, CATALOG_TREE_REFRESH_MS);
    };

    /** Draws the tree again if what it shows changed, and says the rest. */
    function flushChanges(): void {
        if (refreshTimer !== undefined) {
            clearTimeout(refreshTimer);
            refreshTimer = undefined;
        }
        if (disposed) {
            return;
        }
        const version = `${indexer.version}`;
        const view = `${grouping}|${filter}`;
        if (`${version}|${view}` !== drawn) {
            const sameView = drawn.endsWith(`|${view}`) && roots !== undefined;
            drawn = `${version}|${view}`;
            if (sameView) {
                // Only the groups whose rows changed are drawn again, or the whole tree when its top level did.
                const groups = rebuild();
                if (groups === undefined) {
                    treeChanged.fire(undefined);
                } else if (groups.length > 0) {
                    treeChanged.fire(groups);
                }
            } else {
                roots = undefined;
                treeChanged.fire(undefined);
            }
        }
        const state: CatalogState = indexer.state;
        setContext('state', state);
        setContext('hasDefinitions', indexer.hasDefinitions);
        setContext('groupBy', grouping);
        setContext('filtered', filter !== '');
        const snapshot = indexer.snapshot();
        const lines: string[] = [];
        if (state === 'untrusted' && !untrustedWelcome) {
            lines.push(UNTRUSTED_MESSAGE);
        }
        // The filter is said in the message too: VS Code shows a view's description
        // only when its container holds more than that view.
        if (filter) {
            lines.push(indexer.hasDefinitions && visibleRows() === 0 ? `No definition matches "${filter}".` : `Filtered by "${filter}".`);
        }
        for (const entry of snapshot.projects) {
            if (entry.incomplete) {
                lines.push(`${entry.project.label}: ${entry.incomplete}`);
            }
        }
        const message = lines.length > 0 ? lines.join(' ') : undefined;
        if (treeView.message !== message) {
            treeView.message = message;
        }
        const description = filter ? `Filter: ${filter}` : undefined;
        if (treeView.description !== description) {
            treeView.description = description;
        }
        const news = `${indexer.version}|${state}`;
        if (news === told) {
            return;
        }
        told = news;
        for (const listener of [...listeners]) {
            try {
                listener(snapshot);
            } catch (error) {
                // A listener's fault is its own: the others are told all the same.
                console.warn(`[dialogram] a listener of the definition catalog ${viewId} failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }

    const start = async (): Promise<void> => {
        started = true;
        await indexer.refresh();
        flushChanges();
    };

    /** The files under a folder that match the globs, outside the ignored folders. */
    const filesUnder = async (folder: string, globs: readonly string[], ignoredFolders: readonly string[]): Promise<string[]> => {
        const base = vscode.Uri.parse(folder);
        const exclude = ignoredFolders.length > 0 ? `**/{${ignoredFolders.join(',')}}/**` : null;
        const found = new Set<string>();
        for (const glob of globs) {
            // A glob that may match at any depth is looked for under the folder alone;
            // another (`src/**/*.def`) under the workspace folder that holds it.
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(base);
            const anyDepth = glob.startsWith('**/');
            const root = anyDepth || !workspaceFolder ? base : workspaceFolder.uri;
            const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(root, glob), exclude);
            const prefix = `${base.toString().replace(/\/+$/, '')}/`;
            for (const uri of uris) {
                const spelled = uri.toString();
                if (spelled.startsWith(prefix)) {
                    found.add(spelled);
                }
            }
        }
        return [...found];
    };

    // --- watchers, rebuilt when the folders change
    let watchers: vscode.Disposable[] = [];
    /** A folder created or moved in: told to the indexer once it is known to be a folder. */
    const onCreated = (uri: vscode.Uri): void => {
        if (!started || indexer.ignoresFolder(uri.toString())) {
            return;
        }
        vscode.workspace.fs.stat(uri).then(
            stat => {
                if (!disposed && (stat.type & vscode.FileType.Directory) !== 0) {
                    indexer.folderCreated(uri.toString());
                }
            },
            () => undefined
        );
    };
    const watch = (): void => {
        for (const watcher of watchers) {
            watcher.dispose();
        }
        watchers = [];
        const globs = provider.watch?.globs ?? [];
        const markers = provider.watch?.projectGlobs ?? [];
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            for (const glob of globs) {
                const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, glob));
                const onFile = (uri: vscode.Uri): void => {
                    if (started) {
                        indexer.fileChanged(uri.toString());
                    }
                };
                watchers.push(watcher, watcher.onDidChange(onFile), watcher.onDidCreate(onFile), watcher.onDidDelete(onFile));
            }
            for (const glob of markers) {
                const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, glob));
                const onMarker = (uri: vscode.Uri): void => {
                    if (started) {
                        indexer.markerChanged(uri.toString());
                    }
                };
                watchers.push(watcher, watcher.onDidChange(onMarker), watcher.onDidCreate(onMarker), watcher.onDidDelete(onMarker));
            }
            if (globs.length > 0 || markers.length > 0) {
                // VS Code reports a folder deleted or moved as one event for the folder, which
                // no glob of files matches: this watcher hears every creation and deletion.
                const folders = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'), false, true, false);
                const onDeleted = (uri: vscode.Uri): void => {
                    if (started) {
                        indexer.pathDeleted(uri.toString());
                    }
                };
                watchers.push(folders, folders.onDidCreate(onCreated), folders.onDidDelete(onDeleted));
            }
        }
    };
    watch();
    disposables.push({ dispose: () => watchers.forEach(watcher => watcher.dispose()) });

    disposables.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
        watch();
        if (started) {
            void indexer.refresh();
        }
    }));
    disposables.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
        if (started) {
            void indexer.refresh();
        }
    }));

    // --- the first index, when the view is first shown
    if (treeView.visible) {
        void start();
    } else {
        const shown = treeView.onDidChangeVisibility(event => {
            if (event.visible && !started) {
                shown.dispose();
                void start();
            }
        });
        disposables.push(shown);
    }

    const setFilter = (text: string): void => {
        filter = text.trim();
        flushChanges();
    };

    const setGrouping = (next: CatalogGrouping): void => {
        grouping = next;
        void context.workspaceState?.update(groupingKey, next);
        flushChanges();
    };

    const openSource = async (target: unknown): Promise<void> => {
        const node = target as Partial<CatalogNode> | undefined;
        let uri: string | undefined;
        let line = 0;
        let column = 0;
        if (node?.type === 'item' && node.item?.location) {
            ({ uri, line } = node.item.location);
            column = node.item.location.column ?? 0;
        } else if (node?.type === 'problem' && node.problem?.uri) {
            uri = node.problem.uri;
            line = node.problem.line ?? 0;
        }
        if (!uri) {
            return;
        }
        const position = new vscode.Range(line, column, line, column);
        await vscode.window.showTextDocument(vscode.Uri.parse(uri), { selection: position, preview: true });
    };

    disposables.push(
        vscode.commands.registerCommand(commands.refresh, () => start()),
        vscode.commands.registerCommand(commands.filter, async () => {
            const text = await vscode.window.showInputBox({
                title: 'Filter Definitions',
                prompt: 'Show the definitions whose name, detail or tag holds this text. Leave it empty to show them all.',
                value: filter
            });
            if (text !== undefined) {
                setFilter(text);
            }
        }),
        vscode.commands.registerCommand(commands.clearFilter, () => setFilter('')),
        vscode.commands.registerCommand(commands.groupBy, (next?: unknown) => {
            setGrouping(next === 'kind' || next === 'project' ? next : grouping === 'kind' ? 'project' : 'kind');
        }),
        vscode.commands.registerCommand(commands.reveal, (node?: unknown) => openSource(node)),
        vscode.commands.registerCommand(commands.addToDiagram, async (node?: unknown) => {
            // From a menu (the menu key included), the row; given none (a keybinding), the row selected.
            const row = (node as CatalogNode | undefined) ?? treeView.selection?.[0];
            await addToDiagram(row, provider, placement, {
                frontTab: () => {
                    const group = vscode.window.tabGroups?.activeTabGroup;
                    const input = group?.activeTab?.input;
                    if (!(input instanceof vscode.TabInputCustom)) {
                        return undefined;
                    }
                    return { viewType: input.viewType, documentUri: input.uri.toString(), viewColumn: group.viewColumn };
                },
                executeCommand: (command, request) => Promise.resolve(vscode.commands.executeCommand(command, request)),
                projects: () => indexer.snapshot().projects.map(project => project.project),
                tell: text => void vscode.window.showInformationMessage(text)
            });
        })
    );

    flushChanges();

    const handle: DefinitionCatalogHandle = {
        refresh: async (projectId?: string) => {
            if (projectId !== undefined && started) {
                await indexer.refreshProject(projectId);
                flushChanges();
                return;
            }
            return start();
        },
        reveal: async (itemId: string, projectId?: string) => {
            flushChanges();
            treeOf();
            const node = [...byId.values()].find(candidate =>
                candidate.type === 'item'
                && candidate.item.id === itemId
                && (projectId === undefined || candidate.project.id === projectId));
            if (!node) {
                return false;
            }
            await treeView.reveal(node, { select: true, focus: true, expand: true });
            return true;
        },
        snapshot: () => indexer.snapshot(),
        onDidChange: listener => {
            listeners.add(listener);
            return { dispose: () => void listeners.delete(listener) };
        },
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            if (refreshTimer !== undefined) {
                clearTimeout(refreshTimer);
                refreshTimer = undefined;
            }
            indexer.dispose();
            listeners.clear();
            for (const disposable of disposables.splice(0).reverse()) {
                disposable.dispose();
            }
        }
    };
    context.subscriptions.push({ dispose: () => handle.dispose() });
    return handle;
}
