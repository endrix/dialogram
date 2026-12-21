/**
 * A diagram surface: something a product draws under the diagram's SVG, in the
 * diagram's own coordinates, while the platform keeps the viewport, Fit and
 * Center, the palette, the outline, the property panel and the chat.
 *
 * A product's webview module binds one:
 *
 * ```ts
 * bind(DiagramSurface).toConstantValue({
 *     id: 'my-surface',
 *     mount(context) { this.context = context; return canvas; },
 *     render(viewport) { draw(canvas, viewport); },
 *     bounds() { return dataBounds; }
 * });
 * ```
 *
 * Everything here is plain data and plain DOM: a surface never sees a Sprotty
 * or GLSP type, so it can be written, tested and bundled without either, and a
 * change of GLSP version does not reach it. The platform translates between
 * this contract and its viewer (`diagram-surface-host.ts`).
 *
 * Coordinates are the model's: the same units the graph's nodes are placed in.
 * A viewport says which model point is at the canvas's top-left corner
 * (`scrollX`, `scrollY`) and how many CSS pixels one model unit takes
 * (`zoom`), so a model point `(x, y)` is drawn at CSS pixel
 * `((x - scrollX) * zoom, (y - scrollY) * zoom)` of the element the surface
 * mounted, and at that times `devicePixelRatio` in device pixels.
 */
import type { SurfaceSelectionSummary } from '@dialogram/shared';
import { lastPerKey } from './contributions';

/** A rectangle in the model's coordinates. */
export interface SurfaceBounds {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** What the canvas shows, as the surface draws it. */
export interface SurfaceViewport {
    /** The model point at the canvas's top-left corner. */
    readonly scrollX: number;
    readonly scrollY: number;
    /** CSS pixels per model unit. */
    readonly zoom: number;
    /** The canvas's size in CSS pixels. */
    readonly width: number;
    readonly height: number;
    /** Device pixels per CSS pixel, for a sharp backing store. */
    readonly devicePixelRatio: number;
}

/** The colour theme VS Code shows the webview in. */
export interface SurfaceTheme {
    readonly kind: 'light' | 'dark' | 'high-contrast' | 'high-contrast-light';
}

/** The zoom range, in CSS pixels per model unit. */
export interface SurfaceZoomLimits {
    readonly min: number;
    readonly max: number;
}

/**
 * A place of the pointer on the canvas. `click` gets one where no diagram
 * element is: the press and the release a few pixels apart at most, so a pan
 * is never a click. A drag that leaves the canvas has its place outside it:
 * `canvasX` below 0, or past the canvas's width.
 */
export interface SurfacePoint {
    /** Where, in the model's coordinates. */
    readonly x: number;
    readonly y: number;
    /** Where, in CSS pixels from the canvas's top-left corner. */
    readonly canvasX: number;
    readonly canvasY: number;
    readonly button: number;
    /**
     * 1 for a click, 2 for the second click of a double click, and the same
     * from a `press` to its `release`; 0 for `hover` and the wheel, which
     * press nothing.
     */
    readonly clickCount: number;
    /** The modifier keys held, whatever the place is of. */
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
}

/**
 * Part of a value: text, and where it leads when it is a link. A link is the
 * surface's own string; the platform hands it back to `followLink` unread.
 */
export interface SurfaceValuePart {
    readonly text: string;
    readonly link?: string;
    /** The tooltip. */
    readonly title?: string;
}

/** What a row says: plain text, or parts of which some are links. */
export type SurfaceValue = string | number | boolean | readonly SurfaceValuePart[];

/** How a row's value is edited in the property panel: in an input, or in a list where it has `choices`. */
export interface SurfaceRowEdit {
    /** The surface's own name for the field: what `commitField` is given. */
    readonly field: string;
    /**
     * The only values it takes, in this order. The one it holds is offered
     * too, and a blank one is offered as "(unset)". A list with no choices is
     * a list with nothing else to choose, not an input.
     */
    readonly choices?: readonly string[];
    /** Values worth offering, where it takes others too. */
    readonly suggestions?: readonly string[];
    /** Shown under the field. */
    readonly description?: string;
    /**
     * The things selected differ here: the field is empty and says so, the
     * row's `value` is not shown in it, and it is committed only once
     * something is typed or chosen.
     */
    readonly mixed?: boolean;
}

/** One labelled value, as the property panel shows a node's. */
export interface SurfaceRow {
    readonly label: string;
    readonly value: SurfaceValue;
    /** The whole value leads there: shorthand for a value of one part with this link. */
    readonly link?: string;
    /** The value can be edited, where the surface has `commitField`: a plain row without it. */
    readonly edit?: SurfaceRowEdit;
}

/** A titled list of rows: a section of the property panel. */
export interface SurfaceSection {
    readonly title: string;
    readonly rows: readonly SurfaceRow[];
    /** How many rows were left out: the panel says "and N more" under the rows. */
    readonly more?: number;
    /** Drawn closed, a click away. */
    readonly collapsed?: boolean;
}

/**
 * What the surface reports as selected. The platform shows it in the property
 * panel as it shows a node, puts it in the chat's selection context, and
 * clears it as it clears any selection.
 */
export interface SurfaceSelection {
    /**
     * The surface's own stable ids for what is selected. They reach the chat
     * and a profile's selection hooks; they name nothing in the graph. With
     * fields to edit they tell the things of one file from another's, as a
     * typed value goes to the ids it was typed for (`commitField`), or the
     * selection is cleared before other data is taken (`modelChanged`).
     */
    readonly ids: readonly string[];
    /** What the panel's Name row and the chat call it. */
    readonly title: string;
    /** What kind of thing it is: the panel's Type row. */
    readonly kind?: string;
    /** A line under the name and kind ("1 of 2 here: click again for the one beneath"). */
    readonly note?: string;
    /** Where it is written: the panel's Opens row, which opens the file at the line. */
    readonly source?: { readonly uri: string; readonly line?: number };
    /** The panel's sections after Basic Info, in this order. */
    readonly sections?: readonly SurfaceSection[];
    /** Where it is: Center and Fit frame it while it is selected. */
    readonly bounds?: SurfaceBounds;
}

/** What a surface finds for a text: how many things in all, and the first of them. */
export interface SurfaceFound {
    /** All there are, which may be more than the hits given: the box says so. */
    readonly total: number;
    readonly hits: readonly SurfaceFoundHit[];
}

/** One thing a surface found: a row of the search box. */
export interface SurfaceFoundHit {
    /** The surface's own id for it, handed back to `showFound`. */
    readonly id: string;
    /** The text that matched. */
    readonly text: string;
    /** What is said after it, dimmed. */
    readonly detail?: string;
}

/** The model the diagram shows, as far as a surface is concerned. */
export interface SurfaceModel {
    /**
     * The producer's `graph.meta.surface`, as it sent it, or `undefined`
     * when it sent none. Plain JSON; small, since it rides on every model.
     */
    readonly data: unknown;
    /**
     * The file the diagram shows: the URI the platform puts on the model's
     * root, the one the diagram was asked for (a view shown in place is of
     * its own file). Absent on a root that names none.
     */
    readonly sourceUri?: string;
}

/** An image of what the surface shows: PNG bytes, or a `data:image/png` URL. */
export type SurfaceImage = Blob | ArrayBuffer | Uint8Array | string;

/** A message a product's webview code exchanges with its extension host. */
export interface HostMessage {
    readonly type: string;
    readonly [key: string]: unknown;
}

/**
 * Undo what was done: stop listening. What `onHostMessage` returns too, with
 * or without a surface.
 */
export interface SurfaceDisposable {
    dispose(): void;
}

/**
 * The product's own channel to its extension host (`host-messages.ts`); the
 * host side is `DiagramProfile.onWebviewMessage` and `postToWebview`.
 */
export interface HostMessaging {
    /** Send to the host. Types starting with `dialogram.` or `chat.` are the platform's and are refused. */
    post(message: HostMessage): boolean;
    /** Hear what the host sends; never the platform's own messages. */
    onMessage(listener: (message: HostMessage) => void): SurfaceDisposable;
}

/** What the platform gives a surface when it mounts it. */
export interface DiagramSurfaceContext {
    /** Draw again at the next frame, for a change that comes with no viewport change (data arrived). */
    requestRender(): void;
    /**
     * The surface's bounds changed (data arrived): the first view, which waits
     * for the content to have bounds, looks again.
     */
    boundsChanged(): void;
    /** Report what is selected; `undefined` clears it. */
    setSelection(selection: SurfaceSelection | undefined): void;
    /** What the surface last reported as selected and the platform has not cleared. */
    selection(): SurfaceSelection | undefined;
    /** The viewport now; `undefined` until the canvas has a size. */
    viewport(): SurfaceViewport | undefined;
    /**
     * Move the view, within the zoom limits. Not animated unless
     * `animate: true`: it is what a surface's own pan or zoom calls. It does
     * nothing on a surface with a view of its own (`ownView`).
     */
    setViewport(viewport: { scrollX: number; scrollY: number; zoom: number }, options?: { animate?: boolean }): void;
    /**
     * Bring a rectangle into view, as Center and Fit do: at the zoom there
     * is, its middle in the middle of the free area (`freeArea`), all of it
     * on the canvas when it fits there, and the whole canvas covered when it
     * is larger; or, with `fit`, as big as it fits a margin inside the free
     * area (the whole canvas when no free area has room for the margin),
     * within the zoom limits and on the canvas by the same rule. A fit zooms
     * no further than `maxZoom`, else the profile's `clientBehavior.fitMaxZoom`.
     * Animated unless `animate: false`. It does nothing on a surface with a
     * view of its own (`ownView`).
     */
    reveal(bounds: SurfaceBounds, options?: { animate?: boolean; fit?: boolean; maxZoom?: number }): void;
    /** What the palette's Fit does: `ownView.fit` where the surface has it. Animated unless `animate: false`. */
    fit(options?: { animate?: boolean }): void;
    /**
     * The largest part of the canvas the platform's overlays (the palette,
     * the buttons, the breadcrumb, the chat card, the outline, a floating
     * property panel) and the elements marked `data-canvas-overlay` leave
     * free, in CSS pixels from the canvas's top-left; `undefined` until the
     * canvas has a size. Fit and Center place the
     * content there. With `underPalette` the palette may lie over the area:
     * the reader puts it away with a click, and content that keeps its size
     * while it opens and closes is easier to read (`paletteArea` says what
     * it covers).
     */
    freeArea(options?: { underPalette?: boolean }): { x: number; y: number; width: number; height: number } | undefined;
    /** What the open palette covers of the canvas, in CSS pixels from its top-left; `undefined` while it is put away. */
    paletteArea(): { x: number; y: number; width: number; height: number } | undefined;
    /** What `overview` says changed: the property panel draws it again, if it is what it shows. */
    overviewChanged(): void;
    /** The theme now. */
    theme(): SurfaceTheme;
    /** The product's channel to its extension host. */
    readonly host: HostMessaging;
}

/**
 * A view a surface moves itself, for a drawing the one viewport cannot show:
 * two axes that zoom apart (time and value), several panes. The platform
 * hands it the gestures that move the view elsewhere, and leaves its own
 * viewport at `scrollX` 0, `scrollY` 0 and `zoom` 1, whatever asks to move it.
 * So a place of the pointer has `x` and `y` equal to `canvasX` and `canvasY`.
 * None of these draws: call `context.requestRender()` once the view moved.
 */
export interface SurfaceOwnView {
    /**
     * The wheel turned over the canvas, a diagram element included. `at` says
     * where, and which modifier keys are held. A pinch on a trackpad reaches
     * a page as the wheel with `ctrlKey` set, so the two cannot be told
     * apart. The deltas are in CSS pixels, positive down and to the right, as
     * the browser gives them: with Shift held it may give the turn as `deltaX`.
     */
    wheel(at: SurfacePoint, deltaX: number, deltaY: number): void;
    /**
     * The canvas is dragged: the pointer moved by this much, in CSS pixels, and
     * the content goes with it. An arrow key moves the view the same way, 40 px
     * at a time and 4 with Shift held: the right one shows what is to the right.
     */
    pan(dx: number, dy: number): void;
    /**
     * Show everything, in this part of the canvas (CSS pixels from its
     * top-left), which the platform's overlays leave free: the whole canvas
     * when they leave none. It is what the palette's Fit, the command,
     * `context.fit` and the first view ask for, whichever first view the
     * profile names (`clientBehavior.initialView`). The first view comes once
     * the canvas has a size and `bounds`, where the surface has it, answers.
     * A view the reader goes back to gets none: `modelChanged` tells of it.
     */
    fit(free: { x: number; y: number; width: number; height: number }): void;
    /**
     * A key zooms, + and -, or an action does: what is drawn grows by this
     * factor, below 1 it shrinks. There is no pointer to zoom about: the
     * middle of the view keeps its place, or what is selected does.
     */
    zoom?(factor: number): void;
    /**
     * Center, as the command and Ctrl+0 ask for it, in this part of the canvas
     * (as for `fit`): show what is selected, as near as it is worth looking
     * at; everything, where nothing is.
     */
    center?(free: { x: number; y: number; width: number; height: number }): void;
}

/**
 * The contribution point. Bind one in a product's webview feature module:
 * `bind(DiagramSurface).toConstantValue(surface)`. One surface per diagram:
 * when several are bound, the last one wins (one per `id`, a later binding
 * in an earlier one's place), and its `zoomLimits` are the ones applied.
 */
export const DiagramSurface = Symbol.for('dialogram.DiagramSurface');

export interface DiagramSurface {
    /** Names the surface in warnings. */
    readonly id: string;
    /**
     * The zoom range this surface needs, in CSS pixels per model unit. It wins
     * over `clientBehavior.zoomLimits`, which wins over GLSP's 0.1 to 20.
     */
    readonly zoomLimits?: SurfaceZoomLimits;
    /**
     * The surface moves its own view. Without it the platform's viewport is
     * the view, and `render` says where it is. Center is the surface's too
     * (`ownView.center`), and does nothing where it has none.
     */
    readonly ownView?: SurfaceOwnView;
    /**
     * Make the element to draw in. The platform puts it under the diagram's
     * SVG, sized to the canvas, at the first render of a real model, and
     * calls `render` right after when the canvas has a size; else `render`
     * comes with the first render that has one. Called once.
     *
     * The element is for drawing alone. It takes no pointer events (`click`,
     * `press` and `hover` tell of the pointer where no diagram element is)
     * and is hidden from assistive technology (`aria-hidden`), so a button in
     * it can be neither clicked nor announced. Put a button or a card over
     * the canvas instead, in an element marked `data-canvas-overlay`
     * (`CANVAS_OVERLAY_ATTRIBUTE`): Fit and `freeArea` keep clear of it.
     */
    mount(context: DiagramSurfaceContext): HTMLElement;
    /**
     * Draw the viewport. Called on every viewport change (a pan, a zoom, each
     * frame of an animated Fit), the first one included, and after
     * `requestRender`. Keep it to a frame's budget. For a surface with
     * `ownView` only the canvas's size and pixel ratio change.
     */
    render(viewport: SurfaceViewport): void;
    /**
     * What the surface draws, in the model's coordinates; `undefined` while
     * it has nothing. Fit and Center frame it together with the graph.
     */
    bounds?(): SurfaceBounds | undefined;
    /**
     * A model arrived with other `graph.meta.surface` data than the last (and
     * once at first). A value may be typed in a field of the selection still,
     * where the person went to another window: clear the selection
     * (`context.setSelection(undefined)`) before taking data in which its ids
     * could name other things, so that `commitField` gets the value while the
     * ids name what it was typed for.
     */
    modelChanged?(model: SurfaceModel): void;
    /** The theme changed; `render` follows. */
    themeChanged?(theme: SurfaceTheme): void;
    /** The canvas changed size or device pixel ratio; `render` follows. */
    resized?(viewport: SurfaceViewport): void;
    /**
     * A click where no diagram element is. Answer with `context.setSelection`,
     * or not at all. A double click there is the surface's alone: over a
     * surface that has `click`, the platform shows no root properties for
     * it. The property panel shows them instead while nothing is selected:
     * from the first model on, and again once a selection is cleared by
     * Escape or by the surface.
     */
    click?(point: SurfacePoint): void;
    /**
     * The main button goes down where no diagram element is. Answer true to
     * take the press: the view does not pan, and `drag` and `release` follow.
     * Until the release another button does nothing, and no context menu opens.
     * Any other answer leaves it to the platform, which pans as before.
     */
    press?(at: SurfacePoint): boolean;
    /**
     * The pointer moves after a press the surface took, on the canvas or
     * outside it. It begins once the pointer is 4 px from the press, the
     * distance that makes a press on a node a move of it, and then comes for
     * each move: before that, the press may still be a click.
     */
    drag?(at: SurfacePoint): void;
    /**
     * A press the surface took is over: told exactly once for each. The
     * button came up, or (`cancelled`) the person pressed Escape, the window
     * lost the focus, or the diagram is going away; `at` is then the last
     * place known, and so it is for a button that came up where the page
     * could not hear it, which is learnt when the pointer is back. Escape
     * cancels the press and leaves the selection. After a press that did not
     * become a drag, and was not cancelled, `click` follows, as it does
     * without `press`.
     */
    release?(at: SurfacePoint, cancelled: boolean): void;
    /**
     * The pointer is over the canvas with no button down, and no diagram
     * element under it: at most once a frame, with the last place.
     * `undefined`, once, when it left: the canvas, for a diagram element or
     * one of the platform's overlays, or for a drag, of the surface's or of
     * the view. A view that moves under a resting pointer tells nothing.
     */
    hover?(at: SurfacePoint | undefined): void;
    /**
     * What the surface says of the whole it draws, for the property panel
     * while nothing is selected: sections after the view's own name and
     * facts, their links handed to `followLink`. Asked for each time the panel
     * draws the view; `context.overviewChanged()` has it drawn again. With it
     * a click on nothing brings the panel back to the view, as Escape does.
     */
    overview?(): readonly SurfaceSection[] | undefined;
    /** A link of the selection's rows, or of the overview's, was clicked in the property panel. */
    followLink?(link: string): void;
    /**
     * A field of the selection (`SurfaceRow.edit`) was changed in the property
     * panel: on Enter or when the focus leaves it, for another part of the
     * page or of the window, a list as it is chosen from, and never with the
     * value it holds. When the window itself loses the focus, what is typed
     * stays in the field for the person to come back to; it comes here then
     * once they are in the field again and leave it, or if something else is
     * selected, or the selection cleared, meanwhile. Escape gives it up.
     * A field the selection reported for the same ids no longer offers is
     * dropped, with what was typed in it.
     *
     * `ids` are those the value was typed for, which may no longer be the ones
     * selected: the value is for them alone (see `SurfaceSelection.ids`). Do
     * the edit, and report what is selected now (`context.setSelection`), with
     * what it holds now, not the `ids` given here: that would select them
     * again. The same ids keep the focus, the caret and what is being typed.
     *
     * Answer a sentence to refuse the value: the panel shows it under the
     * field, and keeps what was typed. Where something else is selected by
     * the time of the answer the panel does not show it, and the surface tells
     * the person itself.
     */
    commitField?(ids: readonly string[], field: string, value: string): string | undefined | Promise<string | undefined>;
    /**
     * The things drawn that this text finds, at most `limit` of them as hits,
     * for the palette's search box: it lists them after the graph's own nodes.
     * Asked once the person pauses in the typing, and again for a new model,
     * a diagram with an empty graph included; not for a regular expression,
     * nor while the search is confined to a node. An answer that comes after
     * a later text's is dropped, and a rejected promise finds nothing.
     */
    find?(text: string, limit: number): Promise<SurfaceFound>;
    /** A hit of `find` was picked in the search box: select it and bring it in sight. */
    showFound?(id: string): void;
    /** The platform cleared the surface's selection (Escape, a click on a node). */
    selectionCleared?(): void;
    /** An image of what is drawn, for the palette's export button. Without it, the export is the SVG's. */
    exportImage?(): Promise<SurfaceImage | undefined> | SurfaceImage | undefined;
    /** The diagram is going away. */
    dispose?(): void;
}

/**
 * The surfaces a product bound that the platform can use (each with `mount`
 * and `render`), one per `id`, a later binding in an earlier one's place:
 * the last of them is the one used, for its drawing and its zoom limits.
 */
export function surfacesBound<T extends Partial<DiagramSurface>>(bound: readonly (T | undefined)[] | undefined): Array<T & DiagramSurface> {
    const valid = (bound ?? []).filter((surface): surface is T & DiagramSurface =>
        !!surface && typeof surface.mount === 'function' && typeof surface.render === 'function');
    return lastPerKey(valid, surface => String(surface.id));
}

/** Plain-number checks on what a surface or a profile hands the platform. */
export function isValidBounds(bounds: SurfaceBounds | undefined): bounds is SurfaceBounds {
    return !!bounds
        && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)
        && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
        && bounds.width >= 0 && bounds.height >= 0;
}

/** A zoom range the viewer can use: positive, finite, ordered. */
export function isValidZoomLimits(limits: unknown): limits is SurfaceZoomLimits {
    const candidate = limits as Partial<SurfaceZoomLimits> | undefined;
    return !!candidate
        && typeof candidate.min === 'number' && typeof candidate.max === 'number'
        && Number.isFinite(candidate.min) && Number.isFinite(candidate.max)
        && candidate.min > 0 && candidate.max > candidate.min;
}

/** The plain text of a row's value. */
export function surfaceValueText(value: SurfaceValue): string {
    if (Array.isArray(value)) {
        return (value as readonly SurfaceValuePart[]).map(part => part.text).join('');
    }
    return String(value);
}

/** The most of a selection the chat is told: enough to say what it is, never a dump. */
const SUMMARY_IDS = 50;
const SUMMARY_ROWS = 40;
const SUMMARY_VALUE_CHARS = 200;

/**
 * A selection as the chat's context carries it: text only, its links' text
 * kept and their targets dropped (they mean something to the surface, not to
 * an agent), and capped.
 */
export function summarizeSurfaceSelection(selection: SurfaceSelection): SurfaceSelectionSummary {
    const clip = (text: string) => text.length > SUMMARY_VALUE_CHARS ? `${text.slice(0, SUMMARY_VALUE_CHARS - 1)}…` : text;
    const rows: SurfaceSelectionSummary['rows'] = [];
    for (const section of selection.sections ?? []) {
        for (const row of section.rows) {
            if (rows.length >= SUMMARY_ROWS) {
                break;
            }
            rows.push({ section: section.title, label: row.label, value: clip(surfaceValueText(row.value)) });
        }
    }
    return {
        ids: selection.ids.slice(0, SUMMARY_IDS).map(String),
        title: selection.title,
        ...(selection.kind ? { kind: selection.kind } : {}),
        rows
    };
}
