/**
 * `createDiagramContainer` — the diagram-client library's composition seam.
 *
 * Assembles a GLSP diagram container from the neutral base (`diagramBaseModule`)
 * plus consumer-supplied feature `ContainerModule`s. The stock entry passes the
 * stock workflow modules as features; a custom-view consumer passes its
 * own — the library binds NO product-specific model/view statically.
 *
 * ## DOM-anchor contract (library boundary)
 *
 * The diagram is drawn into the element whose id is the `clientId` passed
 * here. The HTML of the editor provider has it, whichever bundle
 * `DiagramProfile.clientAssets` names. A page a consumer writes itself MUST
 * hold it before the bundle runs: `<div id="${clientId}">`, or
 * `<div id="${clientId}_container">`, in which GLSP's webview widget makes it.
 * The offscreen measuring layer (`${clientId}_hidden`) and the hover layer
 * (`sprotty-popup`) are made when the page has none (README §2).
 *
 * ## Build-time composition only (SP2c bundle-boundary lesson)
 *
 * `features` must be authored and bundled in the SAME webview bundle as the
 * library source — never constructed host-side and passed across the extension
 * API. One inversify realm and one Symbol table per bundle; DI-decorated modules
 * must not cross an esbuild boundary.
 */
import { Container, ContainerModule } from 'inversify';
import {
    TYPES,
    gridModule,
    helperLineModule,
    hoverModule,
    contextMenuModule,
    initializeDiagramContainer,
    ContainerConfiguration
} from '@eclipse-glsp/client';
import { WorkflowContextMenuService } from './context-menu-service';
import { diagramBaseModule } from './base.module';
import { menuModule, modelSourceModule, withMenuModule } from './edits-begun';
import { ContainedGridSnapper } from './contained-movement-restrictor';
import { workflowViewsModule } from './stock-views.module';
import { workflowFeaturesModule } from './stock-features.module';
import { applyViewportLimits } from './viewport-limits';
import { DiagramSurface } from './diagram-surface';
import { clientBehavior } from './profile';
import { keepUndoInTextFields } from './typing-target';

/** Options for {@link createDiagramContainer}. */
export interface DiagramContainerOptions {
    /**
     * The diagram client id: the id of the element the diagram is drawn
     * into. See the DOM-anchor contract above.
     */
    clientId: string;
    /**
     * Consumer view/feature modules, composed AFTER the neutral base in array
     * order. The stock entry passes `[workflowViewsModule, workflowFeaturesModule]`.
     */
    features: ContainerModule[];
    /**
     * Convenience: prepend `workflowViewsModule` (the stock model/view set) ahead
     * of `features`. The stock feature UI stays separate — pass
     * `workflowFeaturesModule` explicitly when you want it.
     *
     * CAVEAT: do NOT also pass `workflowViewsModule` inside `features` when this
     * is `true` — the stock model/view set would register twice and GLSP throws
     * on the duplicate `configureModelElement` binding. Use the flag OR list the
     * module explicitly, never both.
     */
    withStockViews?: boolean;
}

/**
 * The ordered module list the factory loads: neutral base first, then the stock
 * views (when `withStockViews`), then consumer features. Exported for the
 * container-parity test — this is the exact sequence handed to GLSP.
 */
export function composeDiagramModules(options: DiagramContainerOptions): ContainerModule[] {
    const modules: ContainerModule[] = [diagramBaseModule];
    if (options.withStockViews) {
        modules.push(workflowViewsModule);
    }
    modules.push(...options.features);
    return modules;
}

/**
 * The container options of the stock diagram with a product's feature modules
 * added: the stock views (through `withStockViews`), the stock feature UI, then
 * the product's modules in the order given. `startStockDiagram` composes exactly
 * this, so the order a product's bundle gets is testable without a webview.
 *
 * The product's modules come after every stock *feature* module, but
 * `createDiagramContainer` still loads the VS Code integration and GLSP's grid,
 * helper-line, hover and context-menu modules after them and rebinds the
 * context-menu service last: those bindings cannot be replaced from here. But
 * a model source (`GLSPModelSource`) and a registry of the context menu's
 * entries (`TYPES.IContextMenuProviderRegistry`) that a module binds, or
 * rebinds after it lists GLSP's `contextMenuModule`, are used in place of the
 * library's (edits-begun.ts).
 *
 * Throws when `features` repeats a stock module: GLSP would throw on the
 * duplicate element registration and leave the webview blank.
 */
export function stockDiagramOptions(clientId: string, features: readonly ContainerModule[] = []): DiagramContainerOptions {
    for (const module of features) {
        if (module === workflowViewsModule || module === workflowFeaturesModule || module === diagramBaseModule) {
            throw new TypeError(
                'stockDiagramOptions: features must not repeat a stock module; the stock diagram already loads the base, the stock views and the stock feature UI'
            );
        }
    }
    return { clientId, withStockViews: true, features: [workflowFeaturesModule, ...features] };
}

/**
 * Create and initialize a diagram container: the neutral base + `features`, plus
 * the GLSP grid/helper-line/hover/context-menu modules, following the GLSP 2.5.x
 * `initializeDiagramContainer` pattern.
 *
 * `containerConfiguration` carries the GLSP VS Code integration modules the
 * starter supplies (the diagram-options module + `VSCODE_DEFAULT_MODULE_CONFIG`);
 * it is spread in the same position the monolith used, preserving DI precedence.
 *
 * Uses type assertions to work around ESM/CJS inversify type conflicts.
 */
export function createDiagramContainer(
    options: DiagramContainerOptions,
    ...containerConfiguration: ContainerConfiguration
): Container {
    if (typeof options?.clientId !== 'string') {
        throw new TypeError('createDiagramContainer: options.clientId must be a string');
    }
    if (!Array.isArray(options.features)) {
        throw new TypeError('createDiagramContainer: options.features must be an array of ContainerModules');
    }

    const modules = composeDiagramModules(options);

    const created = initializeDiagramContainer(
        new Container() as never,
        // An edit says which drawing it was begun on (edits-begun.ts). First, so
        // that a model source bound by any module below is used instead.
        modelSourceModule as never,
        // Neutral base + optional stock views + consumer features (DEFAULT_MODULES
        // are added by initializeDiagramContainer itself).
        ...(withMenuModule(modules) as never[]),
        // VS Code integration modules from the starter (diagram options, bindings).
        ...(withMenuModule(containerConfiguration) as never[]),
        // Optional visible grid + snap-to-grid support (toggle via ShowGridAction).
        gridModule as never,
        // Alignment helper lines during move/resize (GLSP optional feature).
        helperLineModule as never,
        // Hover popups (used for validation marker details).
        hoverModule as never,
        // Enable right-click context menu feature (must come after VS Code
        // integration, which removes the default context menu module), with a
        // registry of its entries of ours, or the one a module above bound.
        // (It loads once, and GLSP's not at all: where a module above lists
        // GLSP's, ours stands there already, for the modules after it to rebind.)
        { remove: contextMenuModule } as never,
        menuModule as never
    ) as Container;

    rebindContextMenuService(created);
    // After the grid module, which binds GLSP's snapper: the grid never
    // rounds a member into its parent's padding (contained-movement-restrictor.ts).
    if (TYPES.ISnapper && created.isBound(TYPES.ISnapper)) {
        created.rebind(TYPES.ISnapper).to(ContainedGridSnapper);
    }
    // After every module: GLSP's diagram options, loaded last, fix the zoom
    // range a product module could not rebind (viewport-limits.ts).
    applyViewportLimits(created as never, TYPES.ViewerOptions, DiagramSurface, clientBehavior().zoomLimits);
    // Here and not in the stock starter: every page with a diagram makes its
    // container with this function, the stock client and a product's bundle.
    keepUndoInTextFields();
    return created;
}

/**
 * Ensure the workflow context-menu implementation wins even if VS Code
 * integration modules bind a default/no-op service later. Kept as a post-init
 * step (not a module) because `contextMenuModule` loads AFTER the feature modules
 * and would otherwise override an in-module binding.
 */
function rebindContextMenuService(container: Container): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const createdAny = container as any;
    const debugContextMenu = (() => {
        try {
            return globalThis?.localStorage?.getItem('workflow.debugContextMenu') === '1';
        } catch {
            return false;
        }
    })();
    if (createdAny.isBound?.(TYPES.IContextMenuService)) {
        createdAny.rebind(TYPES.IContextMenuService).to(WorkflowContextMenuService).inSingletonScope();
        if (debugContextMenu) {
            // eslint-disable-next-line no-console
            console.log('[cal][context-menu] rebound IContextMenuService -> WorkflowContextMenuService');
        }
    } else {
        createdAny.bind(TYPES.IContextMenuService).to(WorkflowContextMenuService).inSingletonScope();
        if (debugContextMenu) {
            // eslint-disable-next-line no-console
            console.log('[cal][context-menu] bound IContextMenuService -> WorkflowContextMenuService');
        }
    }
}
