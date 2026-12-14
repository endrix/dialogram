/**
 * The palette, asked for its items again when the view it is for changes.
 *
 * GLSP's palette asks the server for its items once, unless one of them is
 * dynamic. A read-only view offers what its producer lets the reader make in
 * it and nothing else (the server's `WorkflowToolPaletteItemProvider`), so
 * an editor that passes from one view to another, or from an editable unit
 * to a view and back, needs the items of the view it shows. They are asked
 * again after a model whose root says something else of what the palette
 * holds (`paletteKeyOf`) than the one before; after every model, as GLSP
 * does, where an item is dynamic.
 *
 * Under its tools it draws the view options of the diagram shown
 * (`view-options.ts`, `view-options-palette.ts`), and redraws them, and only
 * them, when they change. GLSP says "No results found." whenever it has no
 * tools, which a palette with view options, or with nothing at all (a
 * product that creates nothing), is not: it says nothing of it, and find
 * says what its text matched.
 *
 * A product's palette extends it, and draws what it has of its own in the
 * body (settings) in `drawOwnContent`: it is then counted, so that body is
 * not hidden as empty.
 *
 * Its loupe opens find in the diagram (`diagram-find.ts`) at the top of the
 * body, in place of GLSP's field that filters the tools alone: the same text
 * filters the tools, where there are any, and finds nodes in the model. A
 * hit is selected and centred, at the zoom shown where the names are drawn
 * there, else fitted.
 *
 * It opens minimized, its button alone at the top right, until the reader
 * opens it; then each diagram of the product, of any file, opens it as the
 * reader last left it (`PaletteOpenState`). GLSP opens it over the drawing
 * at every show.
 */
import { type Action, type GModelRoot, SetModelAction, ToolPalette, UpdateModelAction } from '@eclipse-glsp/client';
import { CenterAction, FitToScreenAction, SelectAction } from '@eclipse-glsp/protocol';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { inject, injectable, optional } from 'inversify';
import { DiagramFindPanel, type FindElement } from './diagram-find';
import { DiagramSurfaceHost } from './diagram-surface-host';
import { settingsNamespace } from './profile';
import { ViewOptionsService } from './view-options';
import { drawViewOptionGroups, safeStorage, VIEW_OPTIONS_CLASS, ViewOptionsCollapse } from './view-options-palette';
import { NAME_ZOOM } from './zoom-detail';

/** The class of the body when it has nothing at all to show, and is not drawn. */
export const EMPTY_PALETTE_BODY_CLASS = 'palette-body-empty';
/** How close a hit is fitted when the zoom shown draws no names: no closer than the drawing's own size. */
const FIND_FIT_MAX_ZOOM = 1;
/** The margin around a hit that is fitted. */
const FIND_FIT_PADDING = 40;

/** GLSP's icon on the palette's button while the palette is open, and while it is minimized. */
const OPEN_ICON_CLASS = 'codicon-chevron-right';
const MINIMIZED_ICON_CLASS = 'codicon-tools';

/**
 * Whether the reader left the palette open, kept in the webview's storage
 * for the product as the view options' headings are. Minimized until the
 * reader opens it; where the storage cannot be written, the choice still
 * holds while the webview lives.
 */
export class PaletteOpenState {
    private open: boolean | undefined;

    constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage()) {}

    isOpen(): boolean {
        if (this.open === undefined) {
            try {
                this.open = this.storage?.getItem(this.key()) === 'open';
            } catch {
                this.open = false;
            }
        }
        return this.open;
    }

    set(open: boolean): void {
        this.open = open;
        try {
            this.storage?.setItem(this.key(), open ? 'open' : 'minimized');
        } catch {
            // Kept while the webview lives.
        }
    }

    private key(): string {
        return `${settingsNamespace()}.palette`;
    }
}

/** What of a root's arguments the server's palette items depend on. */
export function paletteKeyOf(args: Record<string, unknown> | undefined): string {
    return JSON.stringify([
        args?.[WorkflowDiagramMetadata.READ_ONLY_VIEW] === true,
        args?.[WorkflowDiagramMetadata.VIEW_EDITS] ?? null,
        args?.[WorkflowDiagramMetadata.VIEW_CREATES] ?? null,
        args?.[WorkflowDiagramMetadata.VIEW_REQUEST] ?? null
    ]);
}

@injectable()
export class ViewToolPalette extends ToolPalette {
    @inject(ViewOptionsService) @optional() protected readonly viewOptions?: ViewOptionsService;

    /** A diagram surface that finds in what it draws is asked beside the model. */
    @inject(DiagramSurfaceHost) @optional() protected readonly surfaceHost?: DiagramSurfaceHost;

    private itemsDynamic = false;
    private paletteKey: string | undefined;
    private paletteChanged = false;
    private readonly collapse = new ViewOptionsCollapse();
    private readonly openState = new PaletteOpenState();
    private viewOptionsWatched = false;
    private findPanel: DiagramFindPanel | undefined;

    /** Shown as the reader left it: GLSP opens it at every show. */
    protected override onBeforeShow(containerElement: HTMLElement, root: Readonly<GModelRoot>): void {
        super.onBeforeShow(containerElement, root);
        if (!this.openState.isOpen()) {
            containerElement.style.maxHeight = '0px';
        }
        this.drawToggle();
    }

    protected override addMinimizePaletteButton(): void {
        super.addMinimizePaletteButton();
        // GLSP's handler is the icon's: the click reaches the button after it
        // opened or minimized the palette, and what the reader chose is kept.
        this.toggleButton?.addEventListener('click', () => this.openState.set(this.isPaletteMaximized()));
        this.drawToggle();
    }

    /** The button's icon and title as the palette is: GLSP changes them on its click alone. */
    private drawToggle(): void {
        const button = this.toggleButton as HTMLDivElement | undefined;
        const icon = button?.querySelector('.codicon');
        if (!button || !icon || !this.containerElement) {
            return;
        }
        const open = this.isPaletteMaximized();
        icon.classList.toggle(OPEN_ICON_CLASS, open);
        icon.classList.toggle(MINIMIZED_ICON_CLASS, !open);
        this.updateMinimizePaletteButtonTooltip(button);
    }

    override handle(action: Action): void {
        if (UpdateModelAction.is(action) || SetModelAction.is(action)) {
            const key = paletteKeyOf((action.newRoot as { args?: Record<string, unknown> } | undefined)?.args);
            this.paletteChanged = key !== this.paletteKey;
            this.paletteKey = key;
        }
        super.handle(action);
    }

    /** The loupe opens find in the diagram, not GLSP's field. */
    protected override createSearchButton(): HTMLElement {
        const button = super.createSearchButton();
        button.title = 'Find in the diagram';
        button.ariaLabel = button.title;
        button.onclick = event => {
            event.stopPropagation();
            this.find().toggle();
        };
        return button;
    }

    /** The box of find, made once and kept at the top of the body each time it is drawn. */
    protected find(): DiagramFindPanel {
        if (!this.findPanel) {
            this.findPanel = new DiagramFindPanel({
                getRoot: () => this.editorContext?.modelRoot as unknown as FindElement | undefined,
                getById: id => (this.editorContext?.modelRoot as unknown as { index?: { getById(id: string): unknown } } | undefined)
                    ?.index?.getById(id) as FindElement | undefined,
                getSelected: () => (this.editorContext?.selectedElements ?? []) as unknown as FindElement[],
                onReveal: id => this.revealFound(id),
                onClearScope: () => void this.actionDispatcher.dispatch(
                    SelectAction.create({ selectedElementsIDs: [], deselectedElementsIDs: true })
                ),
                surface: () => this.surfaceHost?.finder(),
                onQuery: text => this.filterTools(text)
            });
            if (this.bodyDiv) {
                this.findPanel.mount(this.bodyDiv);
            }
            // The reader picks where to search by clicking the diagram: the
            // chip and the matches follow the selection while the box is open.
            // They follow the model too, once it is the one shown: the action
            // that brings a model is handled before its root is in place, and
            // a search then would be of the model it replaces.
            const context = this.editorContext as {
                onSelectionChanged?: (listener: () => void) => unknown;
                onModelRootChanged?: (listener: () => void) => unknown;
            } | undefined;
            context?.onSelectionChanged?.(() => this.findPanel?.refresh());
            context?.onModelRootChanged?.(() => this.findPanel?.refresh(true));
        }
        return this.findPanel;
    }

    /**
     * The tools filtered by the text of find, as GLSP's field filters them,
     * where the palette lists any. The text goes in GLSP's field too, hidden,
     * so that the tools asked for again are filtered by it as well.
     */
    private filterTools(text: string): void {
        const tools = (this.paletteItemsCopy ?? []).length > 0 || (this.paletteItems ?? []).length > 0;
        if (tools && this.searchField && this.searchField.value !== text) {
            this.searchField.value = text;
            this.requestFilterUpdate(text);
        } else {
            this.markEmpty();
        }
    }

    /**
     * The zoom from which a hit can be read where it is: the one names are
     * drawn from. A product whose matches are read in the detail of a node
     * (a value in a row of its body) says the zoom its detail is drawn from.
     */
    protected findReadableZoom(): number {
        return NAME_ZOOM;
    }

    /** Select a hit and bring it in sight, where it can be read. */
    private revealFound(id: string): void {
        void this.actionDispatcher.dispatch(SelectAction.create({ selectedElementsIDs: [id], deselectedElementsIDs: true }));
        const zoom = (this.editorContext?.modelRoot as unknown as { zoom?: unknown } | undefined)?.zoom;
        // Centred at the zoom shown when the hit can be read there, so that
        // going through the matches does not zoom at every click. Below it,
        // a centred hit is a box without its text: it is fitted instead.
        void this.actionDispatcher.dispatch(typeof zoom === 'number' && zoom >= this.findReadableZoom()
            ? CenterAction.create([id], { animate: true, retainZoom: true })
            : FitToScreenAction.create([id], { padding: FIND_FIT_PADDING, maxZoom: FIND_FIT_MAX_ZOOM, animate: true }));
    }

    protected override async setPaletteItems(): Promise<void> {
        await super.setPaletteItems();
        this.itemsDynamic = this.dynamic;
        // GLSP asks again only when its palette is dynamic: so it is, and
        // `reloadPaletteBody` says when.
        this.dynamic = true;
    }

    protected override async reloadPaletteBody(): Promise<void> {
        if (this.itemsDynamic || this.paletteChanged) {
            this.paletteChanged = false;
            await super.reloadPaletteBody();
        }
    }

    protected override createBody(): void {
        // GLSP draws a new body in place of the old, the box of find with it.
        const refocus = this.findPanel?.keepFocus();
        super.createBody();
        const body = this.bodyDiv;
        if (body) {
            // With no tools, GLSP's last word in the body is its "No results
            // found.": whether anything was found is said in drawViewOptions,
            // which knows what else the body holds.
            if ((this.paletteItems ?? []).length === 0 && body.lastElementChild?.classList.contains('tool-button')) {
                body.lastElementChild.remove();
            }
            this.drawOwnContent(body);
            if (this.findPanel) {
                this.findPanel.mount(body);
            }
        }
        refocus?.();
        if (!this.viewOptionsWatched && this.viewOptions) {
            this.viewOptionsWatched = true;
            this.viewOptions.onDidChange(() => this.drawViewOptions());
        }
        this.drawViewOptions();
    }

    /**
     * What this palette draws in the body itself, beside the tools and the
     * view options (a product's own search or settings): nothing here. Drawn
     * each time the body is, after the tools and before the view options.
     */
    protected drawOwnContent(_body: HTMLElement): void {
        // A product's palette draws here.
    }

    /** The view options under the tools, drawn again; the tools are left as they are. */
    protected drawViewOptions(): void {
        const body = this.bodyDiv;
        if (!body || typeof document === 'undefined') {
            return;
        }
        let holder = body.querySelector<HTMLElement>(`:scope > .${VIEW_OPTIONS_CLASS}`);
        if (!holder) {
            holder = document.createElement('div');
            holder.classList.add(VIEW_OPTIONS_CLASS);
            body.appendChild(holder);
        }
        const service = this.viewOptions;
        // Drawn anew on every change: what the reader was at (a long group
        // scrolled, the line or heading Space and Enter work on) is put back.
        const scrolled = new Map<string, number>();
        for (const lines of Array.from(holder.querySelectorAll<HTMLElement>('.view-options-group .view-options-lines'))) {
            const group = lines.closest<HTMLElement>('.view-options-group')?.dataset.group;
            if (group !== undefined && lines.scrollTop > 0) {
                scrolled.set(group, lines.scrollTop);
            }
        }
        const active = document.activeElement as HTMLElement | null;
        const focused = active && holder.contains(active) ? {
            group: active.closest<HTMLElement>('.view-options-group')?.dataset.group,
            item: active.dataset.item,
            header: active.classList.contains('view-options-header')
        } : undefined;
        // The text of find filters the tools, not the view options: what is
        // found is nodes.
        holder.replaceChildren(...drawViewOptionGroups(service?.groups ?? [], {
            filter: '',
            isCollapsed: group => this.collapse.isCollapsed(group),
            onCollapse: (group, collapsed) => {
                this.collapse.set(group, collapsed);
                this.drawViewOptions();
            },
            onChange: change => service?.change(change)
        }));
        for (const group of Array.from(holder.querySelectorAll<HTMLElement>('.view-options-group'))) {
            const top = group.dataset.group !== undefined ? scrolled.get(group.dataset.group) : undefined;
            const lines = group.querySelector<HTMLElement>('.view-options-lines');
            if (top !== undefined && lines) {
                lines.scrollTop = top;
            }
            if (focused && group.dataset.group === focused.group) {
                const again = focused.header
                    ? group.querySelector<HTMLElement>('.view-options-header')
                    : Array.from(group.querySelectorAll<HTMLElement>('.view-option')).find(line => line.dataset.item === focused.item);
                again?.focus({ preventScroll: true });
            }
        }
        this.markEmpty();
    }

    /**
     * The body hidden when it has nothing to show: no tool, no view option,
     * nothing of the product's own, and find closed.
     */
    private markEmpty(): void {
        const body = this.bodyDiv;
        if (!body) {
            return;
        }
        const tools = (this.paletteItems ?? []).length > 0;
        const holder = body.querySelector(`:scope > .${VIEW_OPTIONS_CLASS}`);
        const options = (holder?.childElementCount ?? 0) > 0;
        const find = this.findPanel?.element;
        // What the product drew of its own: anything else in the body.
        const own = Array.from(body.children).some(child => child !== holder && child !== find
            && !child.classList.contains('tool-group') && !child.classList.contains('tool-button'))
            || (!tools && body.querySelector(':scope > .tool-button') !== null);
        body.classList.toggle(EMPTY_PALETTE_BODY_CLASS, !tools && !options && !own && !(this.findPanel?.isOpen ?? false));
    }
}
