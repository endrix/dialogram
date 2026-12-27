/**
 * The buttons of the palette's header: a product's own beside the platform's,
 * and the order all of them stand in.
 *
 * The header is two rows of clusters with a line between two clusters of a
 * row: on the first what a person does, on the second what a person sees.
 *
 * - First row: `run` (Run, Stop and the Running agents panel's button), then
 *   `tools`, the editing tools (GLSP's Select, the box, the eraser and the
 *   check).
 * - Second row: `edges`, every toggle of what the diagram draws (the queues'
 *   eye, the feedback highlight, a view option's toggle of the header, then
 *   GLSP's debug), then `view` (find, Fit, GLSP's grid and the export). Each
 *   row is three buttons, a line and four, so the two lines stand one above
 *   the other.
 *
 * A product's palette names buttons of its own
 * (`ViewToolPalette.headerButtons`). Each stands in one of those clusters,
 * after the platform's (before GLSP's debug in `edges`, with the other toggles),
 * or in a cluster of the product's, which stands on the second row before
 * `view`. They look as the platform's do. A row the product left empty is
 * not drawn, and a line stands only between two clusters that are there; a
 * row goes on in a second line where the palette has not the width, so that
 * none is cut off.
 *
 * What the platform makes and a product does without is left out here too
 * (`clientBehavior.paletteButtons`). The header's own controls are added in
 * `tool-palette-header-controls.ts`.
 */
import { lastPerKey } from './contributions';
import { showsPaletteButton, type StockPaletteButton } from './profile';

/**
 * A cluster of the platform's: `run` and `tools` (the editing tools) on the
 * header's first row, `edges` (the toggles of what is drawn) and `view` (find,
 * Fit, the grid, the export) on its second. The names are those products already give.
 */
export type PaletteCluster = 'run' | 'edges' | 'view' | 'tools';

/** A button of a product's own in the palette's header. */
export interface PaletteButton {
    /** Its own name: how it is known again when the buttons are asked for once more. */
    readonly id: string;
    /** A codicon, without the `codicon-` prefix, or an icon of `clientBehavior.paletteIcons`. */
    readonly icon: string;
    /** Its tooltip and its accessible name, as plain text. */
    readonly title: string;
    /** `false` while it can do nothing: drawn dim, said as disabled, and a press does nothing. It keeps its place and the keyboard. */
    readonly enabled?: boolean;
    /** Whether it is pressed, for one that is on or off; left out for one that is neither. */
    readonly pressed?: boolean;
    /** The cluster it stands in: one of the platform's ({@link PaletteCluster}), or any other word for one of the product's own; those that name none are one. */
    readonly cluster?: PaletteCluster | (string & {});
    /** Pressed, by the pointer or the keyboard. */
    press(): void;
}

/** The class of a product's own button. */
export const PALETTE_BUTTON_CLASS = 'palette-header-button';
const SEPARATOR_CLASS = 'workflow-header-separator';
/**
 * A row of the header: the run and the editing tools on the first, the
 * toggles of what is drawn and the view on the second. Each row a box of its own, so that the palette is as wide as
 * the wider row (a wrapping line of one box would keep it one row wide).
 */
export const ROW_CLASS = 'palette-header-row';

/** The header's children, a row's own in its place. */
function flatChildren(headerTools: HTMLElement): HTMLElement[] {
    return (Array.from(headerTools.children) as HTMLElement[])
        .flatMap(child => child.classList.contains(ROW_CLASS) ? Array.from(child.children) as HTMLElement[] : [child]);
}
/** As the icons of `clientBehavior.paletteIcons` are named, and the codicons. */
const ICON_NAME = /^[a-z][a-z0-9-]*$/;
/** The cluster of a button that names none. */
const OWN_CLUSTER = 'own';
/** Where a cluster stands; a product's own have the place between `edges` and `view`. */
const OWN_PLACE = 3;
const CLUSTER_PLACES: ReadonlyMap<string, number> = new Map<PaletteCluster, number>([['run', 0], ['tools', 1], ['edges', 2], ['view', 4]]);
/** The clusters of the first row; every other is on the second. */
const FIRST_ROW: ReadonlySet<string> = new Set<PaletteCluster>(['run', 'tools']);
/** In `edges`, after a product's own toggles: GLSP's debug. */
const AFTER_OWN = 20000;

/** GLSP's buttons by the icon each is made with (its `ToolPalette.createHeaderTools`). */
export const GLSP_HEADER_ICONS: ReadonlyArray<readonly [StockPaletteButton, string]> = [
    ['select', 'inspect'],
    ['eraser', 'eraser'],
    ['marquee', 'screen-full'],
    ['validate', 'pass'],
    ['fit', 'screen-normal'],
    ['grid', 'symbol-numeric'],
    ['debug', 'debug'],
    ['find', 'search']
];

/** What each product's button was last said to be: its press is the last one's. */
const said = new WeakMap<Element, PaletteButton>();
/** The product's buttons a header was last put in order with, and their clusters. */
const ordered = new WeakMap<Element, string>();

/** GLSP's buttons the product does without, taken out of a header just made. */
export function leaveOutGlspButtons(headerTools: HTMLElement): void {
    for (const [name, codicon] of GLSP_HEADER_ICONS) {
        if (!showsPaletteButton(name)) {
            headerTools.querySelector(`:scope > i.codicon-${codicon}`)?.remove();
        }
    }
}

/**
 * The product's buttons as they are now, in a header there is: one known by
 * its id is changed where it stands, so that it keeps the focus. The row is
 * put in order again only when a button came, went or moved, and the focus
 * is given back.
 */
export function showPaletteButtons(headerTools: HTMLElement, buttons: readonly PaletteButton[]): void {
    const shown = ownButtons(headerTools);
    const wanted = lastPerKey(buttons, button => button.id).map(button => {
        const element = shown.find(one => one.dataset.button === button.id) ?? createButton(button.id);
        say(element, button);
        return element;
    });
    const order = JSON.stringify(wanted.map(element => [element.dataset.button, element.dataset.cluster]));
    if (order === (ordered.get(headerTools) ?? '[]')) {
        return;
    }
    ordered.set(headerTools, order);
    const focused = document.activeElement as HTMLElement | null;
    for (const element of shown.filter(one => !wanted.includes(one))) {
        element.remove();
    }
    headerTools.append(...wanted);
    orderHeaderTools(headerTools);
    if (focused && focused !== document.activeElement && headerTools.contains(focused)) {
        focused.focus({ preventScroll: true });
    }
}

function ownButtons(headerTools: HTMLElement): HTMLElement[] {
    return Array.from(headerTools.querySelectorAll<HTMLElement>(`:scope > .${PALETTE_BUTTON_CLASS}, :scope > .${ROW_CLASS} > .${PALETTE_BUTTON_CLASS}`));
}

/** The icon inside is what the header's rules draw, as they draw the platform's own. */
function createButton(id: string): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add(PALETTE_BUTTON_CLASS);
    button.dataset.button = id;
    // As the platform's icons beside it: Tab goes through the row in its order.
    button.tabIndex = 1;
    const icon = document.createElement('i');
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    button.addEventListener('click', () => {
        const now = said.get(button);
        if (now && now.enabled !== false) {
            now.press();
        }
    });
    return button;
}

function say(element: HTMLElement, button: PaletteButton): void {
    said.set(element, button);
    element.dataset.cluster = button.cluster || OWN_CLUSTER;
    element.title = button.title;
    element.setAttribute('aria-label', button.title);
    // Not the `disabled` attribute: a button that has it loses the focus,
    // and the last undo would take the keyboard out of the row.
    element.setAttribute('aria-disabled', String(button.enabled === false));
    if (button.pressed === undefined) {
        element.removeAttribute('aria-pressed');
    } else {
        element.setAttribute('aria-pressed', String(button.pressed));
    }
    element.firstElementChild!.className = `codicon ${iconClass(button)}${button.pressed ? ' clicked' : ''}`;
}

const warnedIcons = new Set<string>();

/** One class of the icon's own, or none: a space in its name would add others, of the platform's buttons among them. */
function iconClass({ id, icon }: PaletteButton): string {
    if (ICON_NAME.test(icon)) {
        return `codicon-${icon}`;
    }
    if (!warnedIcons.has(id)) {
        warnedIcons.add(id);
        console.warn(`[dialogram] the palette's button ${JSON.stringify(id)} is drawn without an icon: ${JSON.stringify(icon)} is no codicon's name`);
    }
    return '';
}

function hasCodicon(icon: HTMLElement, id: string): boolean {
    return icon.classList.contains(`codicon-${id}`);
}

/** The cluster of one of the platform's buttons, and its place there. */
function classifyHeaderTool(icon: HTMLElement, index: number): { order: number; cluster: PaletteCluster } {
    // Run: what a run does.
    if (icon.classList.contains('cal-run-workflow') || hasCodicon(icon, 'play')) {
        return { order: 10, cluster: 'run' };
    }
    if (icon.classList.contains('cal-stop-workflow') || hasCodicon(icon, 'debug-stop')) {
        return { order: 11, cluster: 'run' };
    }
    if (icon.classList.contains('cal-show-running-agents')) {
        return { order: 12, cluster: 'run' };
    }

    // Edit: GLSP's tools that act on the diagram.
    if (hasCodicon(icon, 'inspect')) {
        return { order: 20, cluster: 'tools' };
    }
    if (hasCodicon(icon, 'screen-full')) {
        return { order: 21, cluster: 'tools' };
    }
    if (hasCodicon(icon, 'eraser')) {
        return { order: 22, cluster: 'tools' };
    }
    if (hasCodicon(icon, 'pass')) {
        return { order: 23, cluster: 'tools' };
    }

    // Show: the toggles of what the diagram draws.
    if (icon.classList.contains('cal-toggle-queues') || hasCodicon(icon, 'eye') || hasCodicon(icon, 'eye-closed')) {
        return { order: 30, cluster: 'edges' };
    }
    if (icon.classList.contains('cal-toggle-feedback-edges')) {
        return { order: 31, cluster: 'edges' };
    }
    if (hasCodicon(icon, 'debug')) {
        return { order: AFTER_OWN, cluster: 'edges' };
    }

    // View: find, then the viewport and what is made of it.
    if (hasCodicon(icon, 'search')) {
        return { order: 40, cluster: 'view' };
    }
    if (hasCodicon(icon, 'screen-normal')) {
        return { order: 41, cluster: 'view' };
    }
    // GLSP's grid, before the export: each row three buttons, a line, four.
    if (hasCodicon(icon, 'symbol-numeric')) {
        return { order: 41.5, cluster: 'view' };
    }
    if (icon.classList.contains('cal-export-svg')) {
        return { order: 42, cluster: 'view' };
    }
    if (hasCodicon(icon, 'symbol-property')) {
        return { order: 42, cluster: 'view' };
    }
    if (hasCodicon(icon, 'target')) {
        return { order: 43, cluster: 'view' };
    }
    if (hasCodicon(icon, 'split-horizontal')) {
        return { order: 44, cluster: 'view' };
    }
    if (hasCodicon(icon, 'grid')) {
        return { order: 45, cluster: 'view' };
    }

    return { order: 900 + index, cluster: 'tools' };
}

function createHeaderSeparator(): HTMLElement {
    const separator = document.createElement('span');
    separator.classList.add(SEPARATOR_CLASS);
    separator.setAttribute('aria-hidden', 'true');
    return separator;
}

function createRow(): HTMLElement {
    const row = document.createElement('div');
    row.classList.add(ROW_CLASS);
    return row;
}

/** The header's buttons in their order, a line between two clusters of a row, the run and the editing tools on the first row and the rest on the second; what is no button of either comes last, as it stood. */
export function orderHeaderTools(headerTools: HTMLElement): void {
    const children = flatChildren(headerTools).filter(child => !child.classList.contains(SEPARATOR_CLASS));
    const icons = children.filter(child => child.tagName.toLowerCase() === 'i');
    const own = ownButtons(headerTools);
    const others = children.filter(child => !icons.includes(child) && !own.includes(child));
    if (icons.length === 0 && own.length === 0) {
        return;
    }

    // The product's own clusters, in the order it first names them.
    const ownClusters = [...new Set(own.map(button => button.dataset.cluster!))].filter(cluster => !CLUSTER_PLACES.has(cluster));
    const tools = [
        ...icons.map((element, index) => ({ element, ...classifyHeaderTool(element, index) as { order: number; cluster: string } })),
        // After the platform's in a cluster of the platform's.
        ...own.map((element, index) => ({ element, order: 10000 + index, cluster: element.dataset.cluster! }))
    ].map(tool => ({
        ...tool,
        place: CLUSTER_PLACES.get(tool.cluster) ?? OWN_PLACE,
        among: ownClusters.indexOf(tool.cluster)
    })).sort((a, b) => a.place - b.place || a.among - b.among || a.order - b.order);

    for (const old of Array.from(headerTools.querySelectorAll(`:scope > .${SEPARATOR_CLASS}, :scope .${SEPARATOR_CLASS}`))) {
        old.remove();
    }
    const rowsBefore = Array.from(headerTools.querySelectorAll(`:scope > .${ROW_CLASS}`));
    // Two rows where both have a button: what a person does, then what a person sees.
    const twoRows = tools.some(tool => FIRST_ROW.has(tool.cluster)) && tools.some(tool => !FIRST_ROW.has(tool.cluster));
    let row: HTMLElement = twoRows ? createRow() : headerTools;
    let previous: string | undefined;
    for (const { element, cluster } of tools) {
        if (previous !== undefined && previous !== cluster) {
            if (twoRows && FIRST_ROW.has(previous) && !FIRST_ROW.has(cluster)) {
                row = createRow();
            } else {
                row.appendChild(createHeaderSeparator());
            }
        }
        if (row !== headerTools && !row.isConnected) {
            headerTools.appendChild(row);
        }
        row.appendChild(element);
        previous = cluster;
    }
    for (const old of rowsBefore) {
        old.remove();
    }
    headerTools.append(...others);
}
