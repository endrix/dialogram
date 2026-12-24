/**
 * Exporting the diagram, as a command.
 *
 * The extension's command and the palette's button both end here: the rendered
 * diagram is extracted (svg-export.ts) and handed to the extension, which asks
 * where to save it. The extension asks for the export with
 * `dialogram.svg.extract`, since only the webview holds the rendered SVG. A
 * product that exports one node of its own (a menu on the node) calls
 * {@link exportSvg} with that node.
 *
 * The export is the rendered SVG, and the diagram draws less as it is zoomed
 * out: no details, then no names (zoom-detail.ts), and whatever a product's
 * own views leave out. A picture taken from there is faithful and hard to
 * read. Whether the file is for the detail or the overview, only the reader
 * knows, so the export asks: full detail (at 1:1, everything drawn, what is
 * off screen included), as displayed (the screen at its zoom), or the
 * structure only (as displayed, without the ports).
 *
 * When a diagram surface is mounted and offers an image (`exportImage`), the
 * export is that image, as a PNG, without asking: the SVG holds nothing of
 * what the surface draws, so its export would be an empty picture. The
 * graph's own elements drawn over the surface are not composited into it; the
 * surface's image is what it says it is.
 */
import {
    FitToScreenAction,
    InitializeCanvasBoundsAction,
    SetViewportAction,
    type IActionDispatcher
} from '@eclipse-glsp/client';
import { extractSvg, renderedDiagram, type ExtractOptions, type ExtractedSvg } from './svg-export';
import { VscodeUi, type VscodeQuickPickItem } from './vscode-ui';
import { mountedSurfaceHost, type DiagramSurfaceHost } from './diagram-surface-host';
import { DETAIL_ZOOM, NAME_ZOOM, setDrawsEverything } from './zoom-detail';
import { ofWholeDrawing } from './viewport-content';
import { picturesPending } from './node-picture-thumbnails';

export const SVG_EXTRACT_REQUEST = 'dialogram.svg.extract';
export const SVG_EXTRACTED = 'dialogram.svg.extracted';
export const SVG_EXTRACT_FAILED = 'dialogram.svg.failed';
/** A surface's image, as base64 PNG bytes, for the extension to save. */
export const PNG_EXTRACTED = 'dialogram.png.extracted';

/** How much of what the diagram knows goes into the file. */
export type ExportDetail =
    /** Everything the views can draw, what is off screen included, at 1:1. */
    | 'full'
    /** What is on screen now, at this zoom and its level of detail. */
    | 'displayed'
    /** As displayed, without what the structure leaves out (the ports). */
    | 'structure';

/** What the export's choices know of a product's own views (`setSvgExportViews`). */
export interface SvgExportViews {
    /**
     * What "structure only" leaves out: a selector matched among the copy's
     * elements, and its words in the choice ("ports and body tables"). The
     * stock views' ports by default.
     */
    structure?: { leaveOut: string; what: string };
    /**
     * What the views stop drawing below a zoom, besides the platform's names
     * and details: "as displayed" names those the view is below.
     */
    hiddenBelowZoom?: ReadonlyArray<{ what: string; zoom: number }>;
}

/** The stock views' structure: the graph without its ports. */
export const STOCK_STRUCTURE = { leaveOut: '.workflow-port', what: 'ports' } as const;

/** What the platform's own level of detail leaves out (zoom-detail.ts), the nearest first. */
const PLATFORM_HIDDEN: ReadonlyArray<{ what: string; zoom: number }> = [
    { what: 'details', zoom: DETAIL_ZOOM },
    { what: 'names', zoom: NAME_ZOOM }
];

let views: SvgExportViews = {};

/**
 * Tell the export about the product's own views: what the structure leaves
 * out, and what they stop drawing below a zoom. Called once by a product
 * whose views are not the stock ones; a value that is not of its kind is
 * ignored, and the stock answer kept.
 */
export function setSvgExportViews(next: SvgExportViews): void {
    const structure = next.structure;
    const hidden = Array.isArray(next.hiddenBelowZoom) ? next.hiddenBelowZoom : [];
    views = {
        structure: structure && isSelector(structure.leaveOut) && typeof structure.what === 'string' && structure.what.trim()
            ? { leaveOut: structure.leaveOut, what: structure.what }
            : undefined,
        hiddenBelowZoom: hidden.filter(each => typeof each?.what === 'string' && each.what.trim() !== '' && typeof each.zoom === 'number' && Number.isFinite(each.zoom) && each.zoom > 0)
    };
}

/**
 * A selector the browser can match: one it cannot would fail every structure
 * export. Without a page to ask (a test), any text that is not blank.
 */
function isSelector(value: unknown): value is string {
    if (typeof value !== 'string' || !value.trim()) {
        return false;
    }
    if (typeof document === 'undefined' || typeof document.createDocumentFragment !== 'function') {
        return true;
    }
    try {
        document.createDocumentFragment().querySelector(value);
        return true;
    } catch {
        return false;
    }
}

/** What the structure leaves out: the product's, else the stock views' ports. */
function structureOf(): { leaveOut: string; what: string } {
    return views.structure ?? STOCK_STRUCTURE;
}

/**
 * What the export of one diagram calls on: its dispatcher, the model's root
 * (for the viewport it puts back) and the element the diagram is drawn in.
 */
export interface SvgExportContext {
    dispatcher: IActionDispatcher;
    root: () => { id: string; scroll?: { x: number; y: number }; zoom?: number } | undefined;
    /** The diagram's own element; null once it has left the page. */
    container?: () => HTMLElement | null;
}

/** The diagrams recorded, the last one last: a page may hold two (a diff's panes). */
let recorded: SvgExportContext[] = [];

/**
 * Recorded by `SvgExportStartup` once the diagram's container exists, again
 * for a dispatcher already recorded. Undefined forgets them all.
 *
 * A diagram not drawn yet (`shown: false`) is known by its dispatcher, so an
 * export asked of it is of it, but is not the last one shown: it goes first,
 * and only where it is not recorded already.
 */
export function setSvgExportContext(next: SvgExportContext | undefined, { shown = true }: { shown?: boolean } = {}): void {
    if (!next) {
        recorded = [];
    } else if (shown) {
        recorded = [...recorded.filter(each => each.dispatcher !== next.dispatcher), next];
    } else if (!recorded.some(each => each.dispatcher === next.dispatcher)) {
        recorded = [next, ...recorded];
    }
}

/**
 * Whether the diagram is still on the page: a disposed one is no export's.
 * Its element is looked up by id, so a removed one is no element at all.
 */
function isLive(context: SvgExportContext): boolean {
    if (!context.container) {
        return true;
    }
    const element = context.container();
    return element !== null && element.isConnected !== false;
}

/**
 * The diagram an export is of: the one `dispatcher` belongs to, else the one
 * whose element holds `from` (the button pressed), else the last recorded
 * that is still on the page. A dispatcher never recorded gets a context of
 * its own, with no root: its view is not moved, as it could not be put back.
 */
function contextFor(dispatcher: IActionDispatcher | undefined, from?: Element | null): SvgExportContext | undefined {
    recorded = recorded.filter(isLive);
    if (dispatcher) {
        return recorded.find(each => each.dispatcher === dispatcher) ?? { dispatcher, root: () => undefined };
    }
    if (from) {
        const holding = recorded.find(each => each.container?.()?.contains(from));
        if (holding) {
            return holding;
        }
    }
    return recorded[recorded.length - 1];
}

/**
 * The diagram a picture or an export with no target is of: the last one shown
 * that is still on the page. Asked once by a caller that both redraws a
 * diagram and copies it, so that the two are of the same one on a page that
 * holds two.
 */
export function shownDiagram(): SvgExportContext | undefined {
    return contextFor(undefined);
}

/** The model's root, or undefined where there is none yet. */
function rootOf(context: SvgExportContext | undefined): ReturnType<SvgExportContext['root']> {
    try {
        return context?.root();
    } catch {
        return undefined;
    }
}

/**
 * What the diagram shown is called, where the product says so (the workflow
 * its navigation shows). None otherwise: the host then offers an export under
 * the name of the diagram's source file.
 */
export function diagramName(): string | undefined {
    try {
        const ctx = (globalThis as any).__calDiagramContext as { workflowName?: string } | undefined;
        return ctx?.workflowName || undefined;
    } catch {
        return undefined;
    }
}

/** The name of the diagram, or `diagram`: what a copy of it is called. */
export function diagramLabel(): string {
    return diagramName() ?? 'diagram';
}

const percent = (zoom: number): string => `${Math.round(zoom * 100)}%`;

/**
 * The choices, as the quick pick shows them. "As displayed" says what the
 * zoom the view is at leaves out, or that it leaves nothing out; without a
 * zoom it says neither.
 */
export function exportChoices(zoom: number | undefined): VscodeQuickPickItem[] {
    const atZoom = zoom !== undefined ? ` The view is at ${percent(zoom)}.` : '';
    const hidden = zoom === undefined
        ? []
        : [...PLATFORM_HIDDEN, ...(views.hiddenBelowZoom ?? [])]
            .filter(each => zoom < each.zoom)
            .sort((a, b) => b.zoom - a.zoom);
    const leftOut = hidden.map(each => `${each.what} (drawn from ${percent(each.zoom)})`).join(', ');
    return [
        {
            id: 'full',
            label: '$(zoom-in) Full detail',
            description: 'everything the diagram can show',
            detail: `At 1:1, with every name, port and row, including what is off screen.${atZoom}`
        },
        {
            id: 'displayed',
            label: '$(device-camera) As displayed',
            description: 'exactly what is on screen',
            detail: hidden.length > 0
                ? `Only what is on screen, at this zoom's detail: no ${leftOut}.${atZoom}`
                : `Only what is on screen right now.${atZoom}`
        },
        {
            id: 'structure',
            label: '$(type-hierarchy) Structure only',
            description: 'shapes and arrows',
            detail: `What is on screen, without the ${structureOf().what}: the smallest readable picture of the graph.`
        }
    ];
}

/**
 * Ask which detail to export at, in a quick pick (the same conversation as the
 * save dialog that follows it). Undefined when the reader escapes.
 */
async function askExportDetail(zoom: number | undefined): Promise<ExportDetail | undefined> {
    const picked = await VscodeUi.instance.quickPick({
        title: 'Export as SVG',
        placeHolder: 'What should the file contain?',
        items: exportChoices(zoom)
    });
    return picked === 'full' || picked === 'displayed' || picked === 'structure' ? picked : undefined;
}

/**
 * What the copy is asked for, at each detail. Full detail is a file with no
 * zoom: at 1:1, every name and detail lifted into it. The other two are
 * pictures of the screen, at its zoom and level of detail, the structure
 * without what it leaves out.
 */
export function extractOptions(detail: ExportDetail): ExtractOptions {
    const full = detail === 'full';
    return {
        atScaleOne: full,
        asDisplayed: !full,
        leaveOut: detail === 'structure' ? structureOf().leaveOut : undefined
    };
}

/** The zoom the diagram is looked at, from the model, else from the drawn root's scale. */
function currentZoom(context: SvgExportContext | undefined): number | undefined {
    const zoom = rootOf(context)?.zoom;
    if (typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0) {
        return zoom;
    }
    const scale = renderedDiagram(context?.container?.() ?? undefined)?.graph.getCTM?.()?.a;
    return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : undefined;
}

/**
 * The canvas the diagram is drawn onto for a full-detail export.
 *
 * sprotty leaves out what does not meet the canvas, and takes the canvas from
 * the container's client rect, so an export would capture the window, not the
 * diagram. The bound is generous rather than exact: a diagram that is larger
 * still at the zoom the fit gives is drawn as far as this, as sprotty culls at
 * every other moment.
 */
export const EXPORT_CANVAS_PX = 30000;

/**
 * How long the export waits for the browser to lay the redraw out. sprotty
 * patches the DOM when the action is handled, and reading the boxes lays it
 * out, so the frames are a courtesy: a webview whose window is hidden behind
 * others gets none, and the export must not wait for the window to be shown.
 */
const NEXT_RENDER_WAIT_MS = 1000;

/** Let the browser lay the redraw out, or go on after NEXT_RENDER_WAIT_MS. */
function nextRender(): Promise<void> {
    return new Promise(resolve => {
        const timer = setTimeout(resolve, NEXT_RENDER_WAIT_MS);
        requestAnimationFrame(() =>
            requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve();
            })
        );
    });
}

/**
 * Draw everything across `run`, then put the view back.
 *
 * Three things leave part of the diagram out of what is drawn, and each is
 * undone. A product's render budget: `drawsEverything()` is true. The canvas
 * bounds, which sprotty culls against (`root.canvasBounds`, a value in the
 * model set by `InitializeCanvasBoundsAction`, not the element's size): they
 * and the element grow to {@link EXPORT_CANVAS_PX}. And the scroll: what lies
 * left of the view or above it is culled however large the canvas is, so the
 * whole drawing is fitted into the grown canvas, at 1:1 or less. The canvas
 * measured afresh (the window may have been resized meanwhile) and the view
 * the reader had, its scroll and zoom, are put back, whatever `run` did, and
 * in that order: sprotty keeps a view within its scroll limits less the width
 * of the canvas over the zoom, so a view from afar set on the grown canvas
 * (30000 px at a zoom of 0.2 are 150000 of the diagram, past the limit of
 * 100000) is moved to where nothing is drawn. Where the view is not known it
 * is not fitted, as it could not be put back.
 *
 * One at a time: a second export started meanwhile waits for the first to
 * put the view back, or it would take the grown canvas for the reader's.
 */
export function drawingEverything<T>(run: () => T, context: SvgExportContext | undefined = contextFor(undefined)): Promise<T> {
    const next = drawing.then(() => drawEverything(run, context));
    drawing = next.then(() => undefined, () => undefined);
    return next;
}

/** The full-detail export in progress, which the next one waits for. */
let drawing: Promise<void> = Promise.resolve();

/**
 * `run` once no full-detail export is drawing: a copy of what is drawn taken
 * in the middle of one would be of its grown canvas, not of the reader's view.
 */
export function whenNotDrawing<T>(run: () => T): Promise<T> {
    const next = drawing.then(run);
    drawing = next.then(() => undefined, () => undefined);
    return next;
}

async function drawEverything<T>(run: () => T, context: SvgExportContext | undefined): Promise<T> {
    const dispatcher = context?.dispatcher;
    const root = rootOf(context);
    const viewport = root && root.scroll && typeof root.zoom === 'number'
        ? { scroll: { x: root.scroll.x, y: root.scroll.y }, zoom: root.zoom }
        : undefined;
    const container = context?.container?.() ?? (document.querySelector('.sprotty') as HTMLElement | null);
    const previous = container
        ? { width: container.style.width, height: container.style.height, overflow: container.style.overflow }
        : undefined;
    if (container) {
        container.style.width = `${EXPORT_CANVAS_PX}px`;
        container.style.height = `${EXPORT_CANVAS_PX}px`;
        container.style.overflow = 'hidden';
    }
    setDrawsEverything(true);
    try {
        if (dispatcher) {
            await dispatcher.dispatch(InitializeCanvasBoundsAction.create({ x: 0, y: 0, width: EXPORT_CANVAS_PX, height: EXPORT_CANVAS_PX }));
            // A surface with a view of its own is not asked to fit it: that
            // view is the reader's, and could not be put back.
            if (viewport && !mountedSurfaceHost()?.ownView()) {
                // All of it, a selection or none: a fit that names nothing
                // frames the selection, and what lay further than half the
                // grown canvas from it would not be drawn.
                await dispatcher.dispatch(ofWholeDrawing(FitToScreenAction.create([], { padding: 0, maxZoom: 1, animate: false })));
            }
        }
        await nextRender();
        // The pictures of the nodes drawn now for the first time: their
        // copies, asked for by that render, before the copy of the drawing.
        if (await picturesPending()) {
            await nextRender();
        }
        return run();
    } finally {
        // Before the renders below, so that they leave out again what the
        // budget leaves out.
        setDrawsEverything(false);
        if (container && previous) {
            container.style.width = previous.width;
            container.style.height = previous.height;
            container.style.overflow = previous.overflow;
        }
        if (dispatcher) {
            // The canvas first: the view is limited against the canvas it is
            // set on (see above).
            const measured = container ?? document.querySelector('.sprotty svg') ?? document.documentElement;
            const rect = measured.getBoundingClientRect();
            await dispatcher.dispatch(InitializeCanvasBoundsAction.create({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
            if (root && viewport) {
                await dispatcher.dispatch(SetViewportAction.create(root.id, viewport, { animate: false }));
            }
        }
    }
}

/** What to export: the whole diagram, or one element of it. */
export interface SvgExportTarget {
    /**
     * The drawn element, looked for when it is copied: a full-detail export
     * draws it first, so an element off screen is found then. It is looked
     * for `within` the element the diagram is drawn in, where that is known
     * (a page may draw two). The diagram's root group when absent.
     */
    element?: (within: HTMLElement | null) => SVGGraphicsElement | undefined;
    /** The name the file is offered under; the diagram's when absent. */
    label?: string;
    /**
     * The dispatcher of the diagram the element is in, for a page that holds
     * more than one: that diagram is the one redrawn. When absent, the
     * diagram that holds `from`, else the last diagram shown.
     */
    dispatcher?: IActionDispatcher;
    /** The element the export was asked from (the palette's button), which picks the diagram. */
    from?: Element | null;
}

/**
 * Ask what the file holds, draw at that detail, extract, and hand the SVG to
 * the platform's host to save. Nothing happens when the reader escapes the
 * question; a failure is posted for the host to say.
 */
export async function exportSvg(target: SvgExportTarget = {}): Promise<void> {
    const context = contextFor(target.dispatcher, target.from);
    const within = context?.container?.() ?? null;
    const element = target.element;
    const find = element ? () => element(within) : () => renderedDiagram(within ?? undefined)?.graph;
    // A diagram with no name of its own is posted with none, and the host
    // names the file after the diagram's source.
    const named = target.label ?? diagramName();
    const label = named ?? 'diagram';
    let extracted: ExtractedSvg | undefined;
    try {
        const detail = await askExportDetail(currentZoom(context));
        if (!detail) {
            return;
        }
        const extract = (): ExtractedSvg | undefined => {
            const found = find();
            return found ? extractSvg(found, label, extractOptions(detail)) : undefined;
        };
        extracted = detail === 'full' ? await drawingEverything(extract, context) : extract();
    } catch (error) {
        VscodeUi.instance.post({ type: SVG_EXTRACT_FAILED, payload: { reason: error instanceof Error ? error.message : String(error) } });
        return;
    }
    if (!extracted) {
        const reason = target.element ? 'The element is not drawn.' : 'The diagram is not rendered.';
        VscodeUi.instance.post({ type: SVG_EXTRACT_FAILED, payload: { reason } });
        return;
    }
    VscodeUi.instance.post({
        type: SVG_EXTRACTED,
        payload: { svg: extracted.svg, name: named === undefined ? undefined : extracted.name, elementCount: extracted.elementCount }
    });
}

/** Base64 of bytes, in chunks: one `String.fromCharCode` over megabytes overflows the stack. */
export function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

/** The PNG signature: what a surface's bytes must start with to be saved as one. */
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Export the diagram: the surface's image when one is mounted and offers it,
 * else the SVG, at the detail the reader picks. Resolves once the message to
 * the extension is posted, or the reader has escaped the question.
 */
export async function exportDiagram(host: DiagramSurfaceHost | undefined = mountedSurfaceHost(), from?: Element | null): Promise<void> {
    if (!host?.exportsImage()) {
        await exportSvg({ from });
        return;
    }
    let bytes: Uint8Array | undefined;
    try {
        bytes = await host.exportImage();
    } catch (error) {
        VscodeUi.instance.post({
            type: SVG_EXTRACT_FAILED,
            payload: { format: 'PNG', reason: error instanceof Error ? error.message : String(error) }
        });
        return;
    }
    if (!bytes || bytes.length < PNG_SIGNATURE.length || PNG_SIGNATURE.some((byte, i) => bytes![i] !== byte)) {
        VscodeUi.instance.post({ type: SVG_EXTRACT_FAILED, payload: { format: 'PNG', reason: 'The surface gave no PNG image.' } });
        return;
    }
    VscodeUi.instance.post({ type: PNG_EXTRACTED, payload: { data: bytesToBase64(bytes), name: diagramName(), byteLength: bytes.length } });
}

/** Answer the extension's request for an export. Installed once per webview. */
export function installSvgExportRequests(): () => void {
    return VscodeUi.instance.onMessage(message => {
        if (message && typeof message === 'object' && (message as { type?: string }).type === SVG_EXTRACT_REQUEST) {
            void exportDiagram();
        }
    });
}
