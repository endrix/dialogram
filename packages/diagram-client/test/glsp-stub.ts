/**
 * Minimal stand-ins for the GLSP entry points that diagram-client source imports
 * at module load.
 *
 * We alias `@eclipse-glsp/client` / `@eclipse-glsp/sprotty` to this file for the
 * node test run ONLY to avoid pulling GLSP's browser bundle (which imports `.css`
 * as a load-time side effect and cannot be required under node). Handler code
 * exercised by the run-agents / channel tests uses NONE of these values at
 * runtime, so behaviour under test is unchanged.
 *
 * The `configure*` / `bindAsService` helpers below and the DI base classes exist
 * so the container-parity test can LOAD the real model/view/feature modules and
 * RECORD their registrations against a sink (see `__setRegistrationSink`). In
 * production these names resolve to the real GLSP package; the recorder shape
 * only matters to the parity oracle, not to shipped behaviour.
 */

// ── @eclipse-glsp/sprotty surface used at load ──────────────────────────────
export const Action = {
    is(object: unknown): boolean {
        return !!object && typeof object === 'object' && 'kind' in (object as Record<string, unknown>);
    }
};

export const ApplyLabelEditOperation = {
    create(options: Record<string, unknown>): Record<string, unknown> {
        return { kind: 'applyLabelEdit', ...options };
    }
};

/** Drag-time reroute trigger — the base container binds a handler on this kind. */
export const MoveAction = { KIND: 'move' };

export const NavigateToExternalTargetAction = {
    KIND: 'navigateToExternalTarget',
    create(options?: Record<string, unknown>): Record<string, unknown> {
        return { kind: 'navigateToExternalTarget', ...(options ?? {}) };
    }
};

export const RequestModelAction = {
    KIND: 'requestModel',
    create(options?: Record<string, unknown>): Record<string, unknown> {
        return { kind: 'requestModel', ...(options ?? {}) };
    }
};

// Sprotty base classes (extended by the model/view/listener modules).
export class MouseListener {}
export class GModelElement {
    type = '';
    id = '';
}
export class GShapeElement extends GModelElement {}
/** A model element with a parent: what the movement restrictor checks. */
export class GChildElement extends GModelElement {
    parent: unknown;
}
export class GNode extends GChildElement {
    size = { width: 0, height: 0 };
    features = new Set<symbol>();
    hasFeature(feature: symbol): boolean {
        return this.features.has(feature);
    }
}
export function isMoveable(element: unknown): boolean {
    const candidate = element as { hasFeature?: (feature: symbol) => boolean } | undefined;
    return typeof candidate?.hasFeature === 'function' && candidate.hasFeature(moveFeature);
}
export type Point = { x: number; y: number };
export type IMovementRestrictor = { validate(element: unknown, newLocation?: Point): boolean; cssClasses?: string[] };

// Type-only in consumers (stripped at runtime), declared for import resolution.
export type ICommand = unknown;
export interface IActionHandler {
    handle(action: unknown): unknown;
}
export type ClipboardData = unknown;
export type CommandExecutionContext = unknown;
export type GModelRoot = unknown;
export type Args = Record<string, unknown>;
export type Ranked = unknown;
export type Hoverable = unknown;
export type Selectable = unknown;
export type Fadeable = unknown;
export type IView = unknown;
export type IViewArgs = unknown;
export type RenderingContext = unknown;
export type ViewerOptions = unknown;
export type ContainerConfiguration = unknown[];

// ── @eclipse-glsp/client surface used at load ───────────────────────────────
export const TYPES = {
    IActionDispatcher: Symbol.for('stub.IActionDispatcher'),
    IGridManager: Symbol.for('stub.IGridManager'),
    ActionHandlerRegistration: Symbol.for('stub.ActionHandlerRegistration'),
    ILogger: Symbol.for('stub.ILogger'),
    LogLevel: Symbol.for('stub.LogLevel'),
    ICopyPasteHandler: Symbol.for('stub.ICopyPasteHandler'),
    IAsyncClipboardService: Symbol.for('stub.IAsyncClipboardService'),
    ViewerOptions: Symbol.for('stub.ViewerOptions'),
    ISelectionListener: Symbol.for('stub.ISelectionListener'),
    IVNodePostprocessor: Symbol.for('stub.IVNodePostprocessor'),
    HiddenVNodePostprocessor: Symbol.for('stub.HiddenVNodePostprocessor'),
    IGModelRootListener: Symbol.for('stub.IGModelRootListener'),
    IDiagramStartup: Symbol.for('stub.IDiagramStartup'),
    IContextMenuService: Symbol.for('stub.IContextMenuService'),
    MouseListener: Symbol.for('stub.MouseListener'),
    IEdgeRouter: Symbol.for('stub.IEdgeRouter'),
    IMovementRestrictor: Symbol.for('stub.IMovementRestrictor'),
    IContainerManager: Symbol.for('stub.IContainerManager'),
    ISnapper: Symbol.for('stub.ISnapper'),
    Grid: Symbol.for('stub.Grid'),
    IFeedbackActionDispatcher: Symbol.for('stub.IFeedbackActionDispatcher'),
    IContextMenuItemProvider: Symbol.for('stub.IContextMenuItemProvider'),
    IContextMenuProviderRegistry: Symbol.for('stub.IContextMenuProviderRegistry'),
    IModelChangeService: Symbol.for('stub.IModelChangeService'),
    Action: Symbol.for('stub.Action')
};

/**
 * GLSP's feedback command base, as the node states' command extends it:
 * undo and redo give the model back. Nothing in a node test runs one through
 * the command stack; the states test calls `execute` directly.
 */
export class FeedbackCommand {
    readonly rank: number = 0;
    undo(context: { root: unknown }): unknown {
        return context.root;
    }
    redo(context: { root: unknown }): unknown {
        return context.root;
    }
}

export const DefaultTypes = {
    ROUTING_POINT: 'routing-point',
    VOLATILE_ROUTING_POINT: 'volatile-routing-point',
    ISSUE_MARKER: 'marker'
};

export enum LogLevel {
    none = 0,
    error = 1,
    warn = 2,
    info = 3,
    debug = 4
}

export class ConsoleLogger {}
export class DefaultPngDiagramExporter {}
export class DefaultSvgDiagramExporter {}
/** sprotty's applicator of measured bounds: writes position and size directly. */
export class ComputedBoundsApplicator {
    apply(root: any, action: { bounds: Array<{ elementId: string; newPosition?: { x: number; y: number }; newSize: { width: number; height: number } }> }): void {
        const byId = new Map<string, any>();
        const visit = (element: any): void => {
            byId.set(element.id, element);
            (element.children ?? []).forEach(visit);
        };
        visit(root);
        for (const b of action.bounds) {
            const element = byId.get(b.elementId);
            if (element !== undefined) {
                this.applyBounds(element, b.newPosition, b.newSize);
            }
        }
    }
    protected applyBounds(element: any, newPosition: { x: number; y: number } | undefined, newSize: { width: number; height: number }): void {
        if (newPosition) {
            element.position = { ...newPosition };
        }
        element.size = { ...newSize };
    }
}
export class EditorContextService {}

// GLSP model base classes (extended by ./model).
export class RectangularNode {}
export class GPort {}
export class CircularPort extends GPort {}
export class SEdgeImpl {}
export class GLabel {}
export class GCompartment {}
export class GGraph {}
export class GIssueMarker {}
export class GRoutingHandle {}
export class SetModelCommand {}
export const Dimension = { isValid: (d: any): boolean => !!d && d.width >= 0 && d.height >= 0 };
export const UpdateModelAction = { KIND: 'updateModel', is: (action: any): boolean => action?.kind === 'updateModel' };
export const SetModelAction = { KIND: 'setModel', is: (action: any): boolean => action?.kind === 'setModel' };
export const messages = { tool_palette: { label: 'Tool Palette', minimize: 'Minimize palette', maximize: 'Maximize palette' } };
/**
 * GLSP's palette: asks for its items once, again on a model only when one
 * of them is dynamic (`dynamicItems`, for a test). It counts its asks. Its
 * header and its body are built as GLSP builds them (`createHeader`: the
 * icons of its tools; `createBody`: a `palette-body` of tool groups, or
 * GLSP's "No results found." when it has no items), where there is a DOM.
 */
export class ToolPalette {
    protected paletteItems: unknown[] = [];
    protected dynamic = false;
    protected bodyDiv?: HTMLElement;
    protected searchField?: HTMLInputElement;
    protected containerElement?: HTMLElement;
    protected toggleButton?: HTMLElement;
    protected headerDiv?: HTMLElement;
    protected defaultToolsButton?: HTMLElement;
    /** As GLSP's: made at the first show, and anew when its words change. */
    protected createHeader(): void {
        const header = document.createElement('div');
        header.classList.add('palette-header');
        header.appendChild(this.createHeaderTools());
        if (this.headerDiv) {
            this.headerDiv.replaceWith(header);
        } else {
            this.containerElement?.appendChild(header);
        }
        this.headerDiv = header;
    }
    protected createHeaderTools(): HTMLElement {
        const tools = document.createElement('div');
        tools.classList.add('header-tools');
        const icon = (codicon: string, title: string): HTMLElement => {
            const element = document.createElement('i');
            element.classList.add('codicon', `codicon-${codicon}`);
            element.title = title;
            element.tabIndex = 1;
            return element;
        };
        this.defaultToolsButton = icon('inspect', 'Enable selection tool');
        tools.append(
            this.defaultToolsButton,
            icon('eraser', 'Enable deletion tool'),
            icon('screen-full', 'Enable marquee tool'),
            icon('pass', 'Validate model'),
            icon('screen-normal', 'Reset Viewport'),
            icon('symbol-numeric', 'Toggle Grid'),
            icon('debug', 'Debug Mode'),
            this.createSearchButton()
        );
        return tools;
    }
    /** As GLSP's: the palette opened at every show. */
    protected onBeforeShow(_containerElement: HTMLElement, _root: unknown): void {
        this.containerElement!.style.maxHeight = '500px';
    }
    /** As GLSP's: a button whose icon's click opens or minimizes the palette and flips the icon. */
    protected addMinimizePaletteButton(): void {
        const button = document.createElement('div');
        button.classList.add('minimize-palette-button');
        const icon = document.createElement('i');
        icon.classList.add('codicon', 'codicon-chevron-right');
        this.updateMinimizePaletteButtonTooltip(button);
        icon.onclick = () => {
            this.containerElement!.style.maxHeight = this.isPaletteMaximized() ? '0px' : '500px';
            this.updateMinimizePaletteButtonTooltip(button);
            icon.classList.toggle('codicon-tools');
            icon.classList.toggle('codicon-chevron-right');
        };
        button.appendChild(icon);
        if (this.toggleButton) {
            this.toggleButton.replaceWith(button);
        }
        this.toggleButton = button;
    }
    protected updateMinimizePaletteButtonTooltip(button: HTMLDivElement): void {
        button.title = this.isPaletteMaximized() ? messages.tool_palette.minimize : messages.tool_palette.maximize;
    }
    protected isPaletteMaximized(): boolean {
        return !!this.containerElement && this.containerElement.style.maxHeight !== '0px';
    }
    dynamicItems = false;
    asked = 0;
    protected createBody(): void {
        const bodyDiv = document.createElement('div');
        bodyDiv.classList.add('palette-body');
        for (const item of this.paletteItems as Array<{ label: string; children?: Array<{ label: string }> }>) {
            const group = document.createElement('div');
            group.classList.add('tool-group');
            for (const child of item.children ?? []) {
                const button = document.createElement('div');
                button.classList.add('tool-button');
                button.textContent = child.label;
                group.appendChild(button);
            }
            bodyDiv.appendChild(group);
        }
        if (this.paletteItems.length === 0) {
            const noResultsDiv = document.createElement('div');
            noResultsDiv.innerText = 'No results found.';
            noResultsDiv.classList.add('tool-button');
            bodyDiv.appendChild(noResultsDiv);
        }
        if (this.bodyDiv) {
            this.bodyDiv.replaceWith(bodyDiv);
        } else {
            this.containerElement?.appendChild(bodyDiv);
        }
        this.bodyDiv = bodyDiv;
    }
    protected async setPaletteItems(): Promise<void> {
        this.asked++;
        this.dynamic = this.dynamicItems;
    }
    protected paletteItemsCopy: unknown[] = [];
    /** As GLSP's: the loupe, whose click shows or hides the header's field. */
    protected createSearchButton(): HTMLElement {
        const icon = document.createElement('i');
        icon.classList.add('codicon', 'codicon-search', 'search-icon');
        icon.onclick = () => {
            if (this.searchField) {
                this.searchField.style.display = this.searchField.style.display === 'none' ? '' : 'none';
            }
        };
        return icon;
    }
    /** As GLSP's: the items whose children's labels hold the filter, from a copy of them all. */
    protected requestFilterUpdate(filter: string): void {
        if (this.paletteItemsCopy.length === 0) {
            this.paletteItemsCopy = JSON.parse(JSON.stringify(this.paletteItems));
        }
        const all = JSON.parse(JSON.stringify(this.paletteItemsCopy)) as Array<{ label: string; children?: Array<{ label: string }> }>;
        this.paletteItems = all
            .map(group => ({ ...group, children: (group.children ?? []).filter(child => child.label.toLowerCase().includes(filter.toLowerCase())) }))
            .filter(group => group.children.length > 0);
        this.createBody();
    }
    handle(action: unknown): void {
        if (UpdateModelAction.is(action) || SetModelAction.is(action)) {
            void this.reloadPaletteBody();
        }
    }
    protected async reloadPaletteBody(): Promise<void> {
        if (this.dynamic) {
            await this.setPaletteItems();
        }
    }
}
export class FeedbackAwareSetModelCommand {}
/** Sprotty's update, unanimated: the new root keeps the old one's viewport; no animations of its own. */
export class FeedbackAwareUpdateModelCommand {
    constructor(public action: unknown) {}
    protected performUpdate(oldRoot: any, newRoot: any, _context: unknown): any {
        if (oldRoot?.scroll && newRoot?.scroll) {
            newRoot.scroll = oldRoot.scroll;
            newRoot.zoom = oldRoot.zoom;
        }
        return newRoot;
    }
    protected createAnimations(_data: unknown, _root: unknown, _context: unknown): any[] {
        return [];
    }
}
export class ViewportAnimation {
    constructor(public element: unknown, public oldViewport: unknown, public newViewport: unknown, public context: unknown) {}
}

// GLSP view base classes (extended by ./views / ./issue-marker-view).
export class ShapeView {}
export class PolylineEdgeView {}
export class GGraphView {}
export class GLabelView {}
export class GCompartmentView {}
export class GRoutingHandleView {}

/**
 * Base class for `LibavoidEdgeRouter`, which the feature module imports at load.
 * A bare stand-in is enough: no node test routes an edge — the router's real
 * behaviour is covered by the server-side fixtures, which replay captured drags
 * outside the webview.
 */
export class AbstractEdgeRouter {}
export class GIssueMarkerView {
    render(_marker: unknown, _context: unknown): unknown {
        return { children: [] };
    }
}

// Feature symbols referenced by ./model static feature arrays.
export const moveFeature = Symbol('moveFeature');
export const selectFeature = Symbol('selectFeature');
export const hoverFeedbackFeature = Symbol('hoverFeedbackFeature');
export const deletableFeature = Symbol('deletableFeature');
export const boundsFeature = Symbol('boundsFeature');
export const connectableFeature = Symbol('connectableFeature');
export const layoutContainerFeature = Symbol('layoutContainerFeature');
export const editFeature = Symbol('editFeature');
export const withEditLabelFeature = Symbol('withEditLabelFeature');

// Rendering helpers used by ./views JSX (@jsx svg) at render time only.
export function svg(tag: string, props?: unknown, ...children: unknown[]): unknown {
    return { tag, props, children };
}
export function setAttr(): void {
    /* no-op at test time */
}

// GLSP framework modules referenced by the base container assembly (sentinels;
// the container-composition test asserts they are passed to initializeDiagramContainer).
export const gridModule = { __glspModule: 'gridModule' };
export const helperLineModule = { __glspModule: 'helperLineModule' };
export const hoverModule = { __glspModule: 'hoverModule' };
export const contextMenuModule = { __glspModule: 'contextMenuModule' };

// ── Registration recorder (container-parity oracle) ─────────────────────────

export interface RegistrationEntry {
    op: string;
    [key: string]: unknown;
}

let registrationSink: ((entry: RegistrationEntry) => void) | undefined;

/** Route all `configure*` / `bindAsService` calls to a recording sink (tests only). */
export function __setRegistrationSink(sink: ((entry: RegistrationEntry) => void) | undefined): void {
    registrationSink = sink;
}

function nameOf(value: unknown): string {
    if (typeof value === 'function') {
        return (value as { name?: string }).name || 'anonymous';
    }
    if (typeof value === 'symbol') {
        return value.toString();
    }
    return String(value);
}

export function configureModelElement(
    _context: unknown,
    typeId: unknown,
    modelConstructor: unknown,
    viewConstructor: unknown,
    _options?: unknown
): void {
    registrationSink?.({
        op: 'modelElement',
        typeId: String(typeId),
        model: nameOf(modelConstructor),
        view: nameOf(viewConstructor)
    });
}

export function configureActionHandler(_context: unknown, kind: unknown, handlerConstructor: unknown): void {
    registrationSink?.({ op: 'actionHandler', kind: String(kind), handler: nameOf(handlerConstructor) });
}

export function configureCommand(_context: unknown, commandConstructor: unknown): void {
    registrationSink?.({ op: 'command', command: nameOf(commandConstructor) });
}

export function bindAsService(_context: unknown, serviceIdentifier: unknown, constructor: unknown): void {
    registrationSink?.({ op: 'bindAsService', service: nameOf(serviceIdentifier), impl: nameOf(constructor) });
}

/** Recorder stand-in for GLSP's container initializer (composition test only). */
export function initializeDiagramContainer(container: unknown, ...modules: unknown[]): unknown {
    const moduleName = (m: unknown): string => {
        if (m && typeof m === 'object') {
            const asRecord = m as Record<string, unknown>;
            if (typeof asRecord.__glspModule === 'string') {
                return asRecord.__glspModule;
            }
            if (typeof asRecord.__moduleName === 'string') {
                return asRecord.__moduleName;
            }
        }
        return 'unknown';
    };
    registrationSink?.({ op: 'initializeDiagramContainer', modules: modules.map(moduleName) });
    return container;
}

// Type aliases used by handler/bridge modules.
export type IActionDispatcher = { dispatch(action: unknown): unknown };
export type IGridManager = unknown;
export interface IDiagramStartup {
    postModelInitialization?(): void;
}

// ── Real GLSP classes, loaded past the package index ─────────────────────────
// Everything above is a stand-in, but these three must be the genuine articles:
// the drag-threshold test asserts that GLSP's own `DragAwareMouseListener`
// dispatch honours the sensitivity our subclasses set, which a re-implementation
// here could not prove. The alias exists only because the package INDEX imports
// `.css` at load; these individual modules have no such side effect and require
// cleanly under node. `createRequire` reaches them past the vitest alias that
// would otherwise point this file back at itself.
import { createRequire } from 'node:module';

const requireGlsp = createRequire(import.meta.url);
const changeBoundsToolModule = requireGlsp('@eclipse-glsp/client/lib/features/tools/change-bounds/change-bounds-tool');
const moveFeedbackModule = requireGlsp('@eclipse-glsp/client/lib/features/tools/change-bounds/change-bounds-tool-move-feedback');

export const ChangeBoundsTool = changeBoundsToolModule.ChangeBoundsTool;
export const ChangeBoundsListener = changeBoundsToolModule.ChangeBoundsListener;
export const FeedbackMoveMouseListener = moveFeedbackModule.FeedbackMoveMouseListener;
// What a tool of the palette asks of the element under the pointer.
export const ContainerManager = requireGlsp('@eclipse-glsp/client/lib/features/tools/node-creation/container-manager').ContainerManager;
// The tool itself, whose module loads style sheets, which Node does not read.
requireGlsp.extensions['.css'] = () => undefined;
const nodeCreationModule = requireGlsp('@eclipse-glsp/client/lib/features/tools/node-creation/node-creation-tool');
export const NodeCreationTool = nodeCreationModule.NodeCreationTool;
export const NodeCreationToolMouseListener = nodeCreationModule.NodeCreationToolMouseListener;
// What a drop sends, as the protocol writes it.
const protocolModule = requireGlsp('@eclipse-glsp/protocol');
export const ChangeContainerOperation = protocolModule.ChangeContainerOperation;
export const CompoundOperation = protocolModule.CompoundOperation;
export const Operation = protocolModule.Operation;
// What sends the operations of the client to the server, and what makes a context menu.
export const GLSPModelSource = requireGlsp('@eclipse-glsp/client/lib/base/model/glsp-model-source').GLSPModelSource;
export const ContextMenuProviderRegistry = requireGlsp('sprotty/lib/features/context-menu/menu-providers').ContextMenuProviderRegistry;
export const DisposableCollection = protocolModule.DisposableCollection;

// Sprotty's own Center and Fit, and the limits they apply: the viewport tests
// run Fit and Center as Sprotty does (`initialize`, `getNewViewport`,
// `boundsInViewport`, the limits), so they prove what the reader would see,
// not what a re-implementation here would.
const centerFitModule = requireGlsp('sprotty/lib/features/viewport/center-fit');
const viewportModelModule = requireGlsp('sprotty/lib/features/viewport/model');
export const CenterCommand = centerFitModule.CenterCommand;
export const FitToScreenCommand = centerFitModule.FitToScreenCommand;
export const limitViewport = viewportModelModule.limitViewport;
// The wheel, the pan and the commands that move the viewport, as GLSP has
// them: what stays still over a surface with a view of its own would move here.
export const ZoomMouseListener = requireGlsp('sprotty/lib/features/viewport/zoom').ZoomMouseListener;
export const SetViewportCommand = requireGlsp('sprotty/lib/features/viewport/viewport').SetViewportCommand;
export const GLSPScrollMouseListener = requireGlsp('@eclipse-glsp/client/lib/features/viewport/glsp-scroll-mouse-listener').GLSPScrollMouseListener;
export const RankedSelectMouseListener = requireGlsp('@eclipse-glsp/client/lib/features/select/select-mouse-listener').RankedSelectMouseListener;
export const RepositionCommand = requireGlsp('@eclipse-glsp/client/lib/features/viewport/reposition').RepositionCommand;
// And its keys, with what handles them: the arrows, + and -.
const viewportHandlerModule = requireGlsp('@eclipse-glsp/client/lib/features/viewport/viewport-handler');
const viewportKeyModule = requireGlsp('@eclipse-glsp/client/lib/features/viewport/viewport-key-listener');
export const MoveViewportHandler = viewportHandlerModule.MoveViewportHandler;
export const ZoomHandler = viewportHandlerModule.ZoomHandler;
export const MoveViewportKeyListener = viewportKeyModule.MoveViewportKeyListener;
export const ZoomKeyListener = viewportKeyModule.ZoomKeyListener;
const zoomActionModule = requireGlsp('@eclipse-glsp/client/lib/features/viewport/zoom-viewport-action');
export const ZoomAction = zoomActionModule.ZoomAction;
export const ZoomFactors = zoomActionModule.ZoomFactors;

export const ModifyCSSFeedbackAction = {
    KIND: 'modifyCSSFeedback',
    create: (options: { elements?: unknown[]; add?: string[]; remove?: string[] } = {}) => ({ kind: 'modifyCSSFeedback', ...options })
};

export const applyCssClasses = (element: unknown, ...add: string[]) => ModifyCSSFeedbackAction.create({ elements: [element], add });
export const deleteCssClasses = (element: unknown, ...remove: string[]) => ModifyCSSFeedbackAction.create({ elements: [element], remove });

/** The viewport actions the export redraws the diagram with (svg-export-command.ts). */
export const InitializeCanvasBoundsAction = {
    KIND: 'initializeCanvasBounds',
    create: (newCanvasBounds: { x: number; y: number; width: number; height: number }) => ({ kind: 'initializeCanvasBounds', newCanvasBounds })
};
export const FitToScreenAction = {
    KIND: 'fit',
    create: (elementIds: string[], options: { padding?: number; maxZoom?: number; animate?: boolean } = {}) => ({ kind: 'fit', elementIds, ...options })
};
export const SetViewportAction = {
    KIND: 'viewport',
    create: (elementId: string, newViewport: unknown, options: { animate?: boolean } = {}) => ({ kind: 'viewport', elementId, newViewport, animate: options.animate ?? true })
};

/** As sprotty's: the classes a codicon is drawn by. */
export function codiconCSSClasses(codiconId: string): string[] {
    return ['codicon', `codicon-${codiconId}`];
}
