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
 * them, when they change. A group declared as a toggle of the header
 * (`ViewOptionGroup.header`) is a button of the header's second row instead,
 * among the toggles of what is drawn (`edges`),
 * pressed while its line is checked, and no section. GLSP says "No results found." whenever it has no
 * tools, which a palette with view options, or with nothing at all (a
 * product that creates nothing), is not: it says nothing of it, and find
 * says what its text matched.
 *
 * A product's palette extends it, and draws what it has of its own in the
 * body (settings) in `drawOwnContent`: it is then counted, so that body is
 * not hidden as empty. Its buttons in the header are `headerButtons`
 * (`palette-buttons.ts`).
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
 * at every show. A product says otherwise in `opensPalette`, and opens or
 * minimizes it itself with `openPalette`.
 */
import { type Action, type GModelRoot, messages, SetModelAction, ToolPalette, UpdateModelAction } from '@eclipse-glsp/client';
import { CenterAction, FitToScreenAction, SelectAction } from '@eclipse-glsp/protocol';
import { isHeaderToggle, type ViewOptionGroup, WorkflowDiagramMetadata } from '@dialogram/shared';
import { inject, injectable, optional } from 'inversify';
import { DiagramFindPanel, type FindElement } from './diagram-find';
import { DiagramSurfaceHost } from './diagram-surface-host';
import { leaveOutGlspButtons, type PaletteButton, showPaletteButtons } from './palette-buttons';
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
/** The height GLSP gives the palette while it is minimized. */
const MINIMIZED_HEIGHT = '0px';

/**
 * Whether the reader left the palette open, kept in the webview's storage
 * for the product as the view options' headings are. Minimized until the
 * reader opens it; where the storage cannot be written, the choice still
 * holds while the webview lives.
 */
export class PaletteOpenState {
    private open: boolean | undefined;
    private read = false;

    constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = safeStorage()) {}

    /** How the reader last left it; `undefined` while they never opened or minimized it. */
    chosen(): boolean | undefined {
        if (!this.read) {
            this.read = true;
            try {
                const kept = this.storage?.getItem(this.key());
                this.open = kept === 'open' ? true : kept === 'minimized' ? false : undefined;
            } catch {
                this.open = undefined;
            }
        }
        return this.open;
    }

    isOpen(): boolean {
        return this.chosen() ?? false;
    }

    set(open: boolean): void {
        this.open = open;
        this.read = true;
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
    private headerTools: HTMLElement | undefined;
    /** Open or minimized, as the product or the reader last had it; not said before the first show. */
    private lastOpen: boolean | undefined;
    /** The height GLSP opens it at. */
    private paletteHeight = '500px';

    /**
     * Whether the palette opens with the diagram: as the reader last left it
     * (`chosen`, `undefined` while they never opened or minimized it), and
     * minimized until then. A product whose palette is what a diagram is
     * drawn with answers `chosen ?? true`. Asked as the palette is shown the
     * first time, before it is seen, and again after {@link openingChanged}.
     */
    protected opensPalette(chosen: boolean | undefined): boolean {
        return chosen ?? false;
    }

    /**
     * What {@link opensPalette} answers has changed, for a product that knows
     * only from the model whether the diagram can be drawn in: asked again,
     * and the palette opened or minimized as it says.
     */
    openingChanged(): void {
        this.openPalette(this.opensPalette(this.openState.chosen()));
    }

    /**
     * Open the palette, or minimize it. It is the product's doing (room made
     * in a narrow pane), and the reader's own choice stays what the next
     * diagram opens with, unless `keep` says that it is theirs: a key or a
     * command of the product's that the reader pressed. Before the palette is
     * shown it is kept until it is.
     */
    openPalette(open: boolean, { keep = false }: { keep?: boolean } = {}): void {
        this.lastOpen = open;
        if (keep) {
            this.openState.set(open);
        }
        const container = this.containerElement as HTMLElement | undefined;
        if (!container) {
            return;
        }
        container.style.maxHeight = open ? this.paletteHeight : MINIMIZED_HEIGHT;
        this.drawToggle();
        if (!open && container.contains(document.activeElement)) {
            // The keyboard is not left in what is put away.
            this.toggleButton?.focus({ preventScroll: true });
        }
    }

    /** Whether the palette is open, and not its button alone. */
    isPaletteOpen(): boolean {
        return this.containerElement ? this.isPaletteMaximized() : this.lastOpen ?? false;
    }

    /** The reader opened or minimized the palette with its button: nothing here, for a product to hear. */
    protected paletteTurned(_open: boolean): void {
        // A product's palette hears it here.
    }

    /** Shown as the reader left it, or as the product says: GLSP opens it at every show. */
    protected override onBeforeShow(containerElement: HTMLElement, root: Readonly<GModelRoot>): void {
        super.onBeforeShow(containerElement, root);
        this.paletteHeight = containerElement.style.maxHeight;
        this.openPalette(this.lastOpen ?? this.opensPalette(this.openState.chosen()));
    }

    /** A button to the keyboard and to a screen reader, where GLSP makes an icon that hears the pointer alone. */
    protected override addMinimizePaletteButton(): void {
        const before = this.toggleButton;
        super.addMinimizePaletteButton();
        const button = this.toggleButton;
        const icon = button?.querySelector<HTMLElement>('.codicon');
        if (button && icon && button !== before) {
            button.setAttribute('role', 'button');
            button.setAttribute('aria-label', messages.tool_palette.label);
            button.setAttribute('aria-controls', this.containerElement.id);
            // As the header's buttons, which come next: the Tab key goes from it into the palette.
            button.tabIndex = 1;
            // GLSP's handler is the icon's, and a screen reader presses the button.
            icon.onclick = null;
            button.addEventListener('click', () => this.turnPalette());
            button.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (!event.repeat) {
                        this.turnPalette();
                    }
                }
            });
        }
        this.drawToggle();
    }

    private turnPalette(): void {
        const open = !this.isPaletteMaximized();
        this.openPalette(open, { keep: true });
        this.paletteTurned(open);
    }

    /** The button's icon and words as the palette is, whoever opened or minimized it. */
    private drawToggle(): void {
        const button = this.toggleButton as HTMLDivElement | undefined;
        const icon = button?.querySelector('.codicon');
        if (!button || !icon || !this.containerElement) {
            return;
        }
        const open = this.isPaletteMaximized();
        icon.classList.toggle(OPEN_ICON_CLASS, open);
        icon.classList.toggle(MINIMIZED_ICON_CLASS, !open);
        button.setAttribute('aria-expanded', String(open));
        this.updateMinimizePaletteButtonTooltip(button);
    }

    /**
     * The product's own buttons in the header (`PaletteButton`): none here.
     * Asked as the header is made, and again after {@link headerButtonsChanged}.
     */
    protected headerButtons(): readonly PaletteButton[] {
        return [];
    }

    /**
     * What {@link headerButtons} answers has changed: what a button can do
     * now, its words, or which there are. The header is not made anew, and a
     * button that is still there keeps the focus.
     */
    headerButtonsChanged(): void {
        if (this.headerTools) {
            showPaletteButtons(this.headerTools, [...this.headerButtons(), ...this.viewOptionToggles()]);
        }
    }

    /**
     * The view options declared as toggles of the header
     * (`ViewOptionGroup.header`), as buttons among the toggles of what is drawn: pressed
     * while the line is checked, a press the change a click on the line makes.
     */
    private viewOptionToggles(): PaletteButton[] {
        const service = this.viewOptions;
        return (service?.groups ?? []).filter(isHeaderToggle).map(group => {
            const item = group.items[0];
            const checked = item.checked !== false;
            return {
                id: `view-option:${group.id}`,
                icon: group.header!.icon,
                title: item.disabled ? `${item.label}: ${item.disabled}` : `${checked ? 'Hide' : 'Show'} ${item.label}`,
                enabled: !item.disabled,
                pressed: checked,
                cluster: 'edges',
                press: () => service?.change({ group: group.id, item: item.id, checked: !checked })
            };
        });
    }

    protected override createHeaderTools(): HTMLElement {
        this.headerTools = super.createHeaderTools();
        leaveOutGlspButtons(this.headerTools);
        this.headerButtonsChanged();
        return this.headerTools;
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

    /**
     * Whether a group of the view options is folded: as the reader last left
     * it (`chosen`, `undefined` while they never folded or opened it), and as
     * the group is declared until then. A product whose palette has more to
     * show answers `chosen ?? true`. Asked each time they are drawn; call
     * {@link drawViewOptions} when the answer changes.
     */
    protected foldsViewOptions(group: ViewOptionGroup, chosen: boolean | undefined): boolean {
        return chosen ?? group.collapsed === true;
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
        holder.replaceChildren(...drawViewOptionGroups((service?.groups ?? []).filter(group => !isHeaderToggle(group)), {
            filter: '',
            isCollapsed: group => this.foldsViewOptions(group, this.collapse.chosen(group)),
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
        this.headerButtonsChanged();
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
