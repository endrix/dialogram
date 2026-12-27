// @vitest-environment happy-dom
/**
 * The header of the palette: a product's own buttons among the platform's
 * (`ViewToolPalette.headerButtons`), and the platform's a product does
 * without (`clientBehavior.paletteButtons`). A product that asks for neither
 * has the header it had.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductClientBehavior } from '@dialogram/shared';
import { GLSP_HEADER_ICONS, type PaletteButton } from '../src/palette-buttons';
import { showsPaletteButton } from '../src/profile';
import { installToolPaletteHeaderControls } from '../src/tool-palette-header-controls';
import { ViewToolPalette } from '../src/view-tool-palette';
import { VscodeUi } from '../src/vscode-ui';

class EditingPalette extends ViewToolPalette {
    buttons: PaletteButton[] = [];
    protected override headerButtons(): readonly PaletteButton[] {
        return this.buttons;
    }
}

let pressed: string[];

beforeEach(() => {
    pressed = [];
    vi.spyOn(VscodeUi.instance, 'executeCommand').mockResolvedValue(undefined);
});
afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
    localStorage.clear();
    document.body.className = '';
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const button = (id: string, more: Partial<PaletteButton> = {}): PaletteButton =>
    ({ id, icon: id, title: `Do ${id}`, press: () => void pressed.push(id), ...more });

/** A palette in the page, its header made as GLSP makes it; `patched`: with the header's controls, as the stock starter adds them. */
function header(buttons: PaletteButton[] = [], paletteButtons?: ProductClientBehavior['paletteButtons'], patched = true): EditingPalette & { createHeader(): void } {
    (globalThis as any).diagramIdentifier = { clientBehavior: { runDriver: true, ...(paletteButtons ? { paletteButtons } : {}) } };
    const palette: any = new EditingPalette();
    palette.buttons = buttons;
    palette.containerElement = document.createElement('div');
    palette.containerElement.className = 'tool-palette';
    document.body.replaceChildren(palette.containerElement);
    palette.createHeader();
    if (patched) {
        installToolPaletteHeaderControls();
    }
    return palette;
}

/** The row as it stands: an icon's codicon, a product's button by its id, a line as `|`. */
const row = (): string[] => Array.from(document.querySelectorAll<HTMLElement>('.header-tools > *')).flatMap((element, index) =>
    element.classList.contains('palette-header-row') ? [...(index > 0 ? [null] : []), ...Array.from(element.children) as HTMLElement[]] : [element]).map(element =>
    element === null ? '/' : element.classList.contains('workflow-header-separator') ? '|' : element.dataset.button ? `[${element.dataset.button}]` : element.classList[1].replace('codicon-', ''));
const own = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-button="${id}"]`)!;

/** What a person does on the first row (run, edit), what a person sees on the second (what is drawn, the view). */
const STOCK = ['play', 'debug-stop', 'broadcast', '|', 'inspect', 'screen-full', 'eraser', 'pass', '/',
    'eye', 'debug-step-back', 'debug', '|', 'search', 'screen-normal', 'symbol-numeric', 'export'];
/** Where the second row's line between what is drawn and the view stands. */
const BEFORE_VIEW = 12;

describe('the header of a product that asks for nothing', () => {
    it('is the platform\'s row, in the platform\'s order', () => {
        header();
        expect(row()).toEqual(STOCK);
    });

    it('is GLSP\'s own where the header\'s controls are not added, and has no line in it', () => {
        header([], undefined, false);
        expect(row()).toEqual(['inspect', 'eraser', 'screen-full', 'pass', 'screen-normal', 'symbol-numeric', 'debug', 'search']);
    });
});

describe('a product\'s buttons in the header', () => {
    it('stand in clusters of their own before find, in the order they are named, with the platform\'s lines', () => {
        header([button('undo', { cluster: 'history' }), button('rotate', { cluster: 'edit' }), button('redo', { cluster: 'history' }), button('loose')]);
        expect(row()).toEqual([...STOCK.slice(0, BEFORE_VIEW), '|', '[undo]', '[redo]', '|', '[rotate]', '|', '[loose]', ...STOCK.slice(BEFORE_VIEW)]);
    });

    it('stand after the platform\'s in a cluster of the platform\'s', () => {
        header([button('zoom', { cluster: 'view' }), button('again', { cluster: 'run' }), button('ruler', { cluster: 'tools' }), button('names', { cluster: 'edges' })]);
        // A toggle of what is drawn stands with the others, before GLSP's debug.
        expect(row()).toEqual(['play', 'debug-stop', 'broadcast', '[again]', '|', 'inspect', 'screen-full', 'eraser', 'pass', '[ruler]', '/',
            'eye', 'debug-step-back', '[names]', 'debug', '|', 'search', 'screen-normal', 'symbol-numeric', 'export', '[zoom]']);
    });

    it('are in their order without the header\'s controls too, for a product with a starter of its own', () => {
        header([button('undo')], undefined, false);
        expect(row()).toEqual(['inspect', 'screen-full', 'eraser', 'pass', '/', 'debug', '|', '[undo]', '|', 'search', 'screen-normal', 'symbol-numeric']);
    });

    it('are buttons with a name, drawn as the platform\'s icons are', () => {
        header([button('copy', { title: 'Copy <b>it</b>' }), button('snap', { pressed: true }), button('grid', { pressed: false })]);
        const copy = own('copy') as HTMLButtonElement;
        expect([copy.tagName, copy.type, copy.tabIndex, copy.title, copy.getAttribute('aria-label')]).toEqual(['BUTTON', 'button', 1, 'Copy <b>it</b>', 'Copy <b>it</b>']);
        expect(copy.querySelector('b')).toBeNull();
        expect(copy.innerHTML).toBe('<i aria-hidden="true" class="codicon codicon-copy"></i>');
        expect(copy.hasAttribute('aria-pressed')).toBe(false);
        expect([own('snap').getAttribute('aria-pressed'), own('snap').firstElementChild!.className]).toEqual(['true', 'codicon codicon-snap clicked']);
        expect([own('grid').getAttribute('aria-pressed'), own('grid').firstElementChild!.className]).toEqual(['false', 'codicon codicon-grid']);
        copy.click();
        expect(pressed).toEqual(['copy']);
    });

    it('do nothing while they are disabled, are said to be, and keep the keyboard', () => {
        header([button('undo', { enabled: false })]);
        const undo = own('undo') as HTMLButtonElement;
        expect(undo.getAttribute('aria-disabled')).toBe('true');
        // The attribute that takes the focus away is not used.
        expect(undo.disabled).toBe(false);
        undo.click();
        expect(pressed).toEqual([]);
    });

    it('may have an icon the platform\'s have, and leave the platform\'s theirs', () => {
        header([button('home', { icon: 'screen-normal' }), button('look', { icon: 'search', cluster: 'view' })], { find: false });
        const fit = document.querySelector<HTMLElement>('.header-tools > i.codicon-screen-normal, .palette-header-row > i.codicon-screen-normal')!;
        expect(fit.title).toBe('Fit diagram into view (and center)');
        expect(own('home').title).toBe('Do home');
        own('home').click();
        expect(pressed).toEqual(['home']);
        expect(row()).toContain('[look]');
        expect(row()).not.toContain('search');
    });

    it('keep an icon that a platform\'s button left out has', () => {
        header([button('home', { icon: 'screen-normal' }), button('send', { icon: 'export' }), button('pick', { icon: 'inspect' })], { fit: false, export: false, select: false });
        for (const id of ['home', 'send', 'pick']) {
            const icon = own(id).querySelector<HTMLElement>('i')!;
            expect([own(id).title, icon.title, icon.onclick]).toEqual([`Do ${id}`, '', null]);
            icon.click();
        }
        expect(pressed).toEqual(['home', 'send', 'pick']);
        expect(document.querySelector('.palette-header-row > i.codicon-screen-normal, .palette-header-row > i.codicon-export, .palette-header-row > i.codicon-inspect, .header-tools > i.codicon-screen-normal, .header-tools > i.codicon-export, .header-tools > i.codicon-inspect')).toBeNull();
    });

    it('take no class but their icon\'s from its name, and say one that is no name', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const palette = header([button('sly', { icon: 'x cal-toggle-feedback-edges cal-export-svg codicon-export' })]);
        expect(own('sly').querySelector('i')!.className.trim()).toBe('codicon');
        // The platform's own are there, beside it.
        expect(row().filter(name => !name.startsWith('['))).toEqual(expect.arrayContaining(STOCK.filter(name => name !== '|')));
        palette.headerButtonsChanged();
        expect(warn.mock.calls.filter(([words]) => String(words).includes('"sly"'))).toHaveLength(1);
    });

    it('are one per id, a later one in the earlier one\'s place', () => {
        header([button('a'), button('b'), button('a', { title: 'Again' })]);
        expect(row().filter(name => name.startsWith('['))).toEqual(['[a]', '[b]']);
        expect(own('a').title).toBe('Again');
    });
});

describe('the buttons asked for again', () => {
    it('are changed where they stand: the same header, the same buttons, the focus kept, the last press', () => {
        const palette = header([button('undo', { cluster: 'history' }), button('names', { cluster: 'run' })]);
        const [tools, undo, before] = [document.querySelector('.header-tools')!, own('undo'), row()];
        undo.focus();
        const moved = vi.fn();
        const observer = new MutationObserver(moved);
        observer.observe(tools, { childList: true });
        palette.buttons = [
            button('undo', { cluster: 'history', enabled: false, title: 'Nothing to undo', press: () => void pressed.push('new') }),
            button('names', { cluster: 'run', pressed: true })
        ];
        palette.headerButtonsChanged();
        expect(observer.takeRecords()).toEqual([]);
        expect(moved).not.toHaveBeenCalled();
        expect(document.querySelector('.header-tools')).toBe(tools);
        expect(own('undo')).toBe(undo);
        expect(document.activeElement).toBe(undo);
        expect(row()).toEqual(before);
        expect([undo.title, undo.getAttribute('aria-label'), undo.getAttribute('aria-disabled')]).toEqual(['Nothing to undo', 'Nothing to undo', 'true']);
        expect(own('names').getAttribute('aria-pressed')).toBe('true');
        undo.click();
        palette.buttons = [button('undo', { cluster: 'history', press: () => void pressed.push('new') }), button('names', { cluster: 'run' })];
        palette.headerButtonsChanged();
        expect(own('names').hasAttribute('aria-pressed')).toBe(false);
        undo.click();
        expect(pressed).toEqual(['new']);
    });

    it('come, go and move in the row, and the one with the focus keeps it', () => {
        const palette = header([]);
        expect(row()).toEqual(STOCK);
        palette.buttons = [button('undo'), button('copy')];
        palette.headerButtonsChanged();
        expect(row()).toEqual([...STOCK.slice(0, BEFORE_VIEW), '|', '[undo]', '[copy]', ...STOCK.slice(BEFORE_VIEW)]);
        const copy = own('copy');
        copy.focus();
        palette.buttons = [button('copy'), button('paste')];
        palette.headerButtonsChanged();
        expect(row()).toEqual([...STOCK.slice(0, BEFORE_VIEW), '|', '[copy]', '[paste]', ...STOCK.slice(BEFORE_VIEW)]);
        expect(own('copy')).toBe(copy);
        expect(document.activeElement).toBe(copy);
        palette.buttons = [];
        palette.headerButtonsChanged();
        expect(row()).toEqual(STOCK);
    });

    it('are asked for with a header GLSP makes anew, and do no harm before there is one', () => {
        const palette = header([button('undo')]);
        const undo = own('undo');
        palette.createHeader();
        expect(own('undo')).not.toBe(undo);
        expect(document.querySelectorAll('[data-button="undo"]')).toHaveLength(1);
        new EditingPalette().headerButtonsChanged();
    });
});

describe('a palette that has a createHeader of its own, as before', () => {
    it('puts what it draws beside the platform\'s row', () => {
        class Before extends ViewToolPalette {
            protected override createHeader(): void {
                super.createHeader();
                const mine = document.createElement('div');
                mine.id = 'mine';
                this.headerDiv?.querySelector('.header-tools')?.before(mine);
            }
        }
        const palette: any = new Before();
        palette.containerElement = document.createElement('div');
        palette.containerElement.className = 'tool-palette';
        document.body.replaceChildren(palette.containerElement);
        palette.createHeader();
        installToolPaletteHeaderControls();
        expect(document.getElementById('mine')!.nextElementSibling!.className).toBe('header-tools');
        expect(row()).toEqual(STOCK);
    });
});

describe('the platform\'s buttons a product does without', () => {
    it('are not made, each by its name, and leave no line behind', () => {
        header([], { select: false, eraser: false, marquee: false, validate: false, grid: false, debug: false, find: false, feedback: false });
        expect(row()).toEqual(['play', 'debug-stop', 'broadcast', '/', 'eye', '|', 'screen-normal', 'export']);
        header([button('undo')], { run: false, stop: false, feedback: false, fit: false, export: false });
        expect(row()).toEqual(['inspect', 'screen-full', 'eraser', 'pass', '/', 'eye', 'debug', '|', '[undo]', '|', 'search', 'symbol-numeric']);
        // A row left empty is not drawn: one row, and no line at an end.
        header([], { select: false, eraser: false, marquee: false, validate: false, run: false, stop: false });
        expect(row()).toEqual(['eye', 'debug-step-back', 'debug', '|', 'search', 'screen-normal', 'symbol-numeric', 'export']);
        expect(document.querySelectorAll('.palette-header-row')).toHaveLength(0);
    });

    it('are those said to be false alone', () => {
        header([], { select: true, find: undefined, grid: 0 as unknown as boolean });
        expect(row()).toEqual(STOCK);
        header([], 'none' as never);
        expect(row()).toEqual(STOCK);
    });

    it('leave a palette without a Select its way back from a tool', () => {
        const palette: any = header([], { select: false });
        expect(document.querySelector('.codicon-inspect')).toBeNull();
        // GLSP marks it pressed, out of the page, when a tool is put away.
        expect(palette.defaultToolsButton.classList.contains('codicon-inspect')).toBe(true);
    });

    it('without the feedback highlight\'s button, what it hid is shown', () => {
        localStorage.setItem('dialogram.feedbackEdgesVisible', '0');
        header([], { feedback: false });
        expect(document.querySelector('.cal-toggle-feedback-edges')).toBeNull();
        expect(document.body.classList.contains('workflow-feedback-edges')).toBe(true);
        expect(localStorage.getItem('dialogram.feedbackEdgesVisible')).toBe('1');
    });

    it('hold no name the header has no button of: it is said once, with those there are', () => {
        const warn = vi.fn();
        (globalThis as any).diagramIdentifier = { clientBehavior: { paletteButtons: { erasor: false, select: false } } };
        expect(showsPaletteButton('eraser', warn)).toBe(true);
        expect(showsPaletteButton('select', warn)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/clientBehavior\.paletteButtons "erasor" ignored.*select, eraser, marquee/);
    });

    it('are all GLSP\'s header holds: each icon its palette makes for a tool has a name', () => {
        const file = path.join(path.dirname(createRequire(import.meta.url).resolve('@eclipse-glsp/client/package.json')), 'lib/features/tool-palette/tool-palette.js');
        const text = readFileSync(file, 'utf8');
        const made = [...text.slice(text.indexOf('createHeaderTools() {'), text.indexOf('createHeaderSearchField() {')).matchAll(/createIcon\((?:'([^']+)'|(\w+))\)/g)]
            .map(([, name, constant]) => name ?? new RegExp(`const ${constant} = '([^']+)'`).exec(text)![1]);
        expect(made).toHaveLength(8);
        expect(made.sort()).toEqual(GLSP_HEADER_ICONS.map(([, icon]) => icon).sort());
    });
});

describe('palette-buttons.css', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
    const read = (file: string): string => readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const css = read('palette-buttons.css');

    it('is @imported by diagram-client.css, and takes its colours from the theme', () => {
        expect(read('diagram-client.css')).toMatch(/@import '\.\/palette-buttons\.css';/);
        expect(css.replace(/var\([^()]*(\([^()]*\)[^()]*)*\)/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });

    it('draws the palette\'s button in the colour of the theme\'s icons, where GLSP has one dark grey', () => {
        expect(css).toMatch(/\.minimize-palette-button\s*\{[^}]*color:\s*var\(--vscode-icon-foreground/);
    });

    it('shows where the keyboard is, which the theme\'s rules for the palette take away', () => {
        expect(css).toMatch(/\.minimize-palette-button:focus-visible\s*\{[^}]*outline:\s*1px solid var\(--vscode-focusBorder/);
        expect(css).toMatch(/\.palette-header-button:focus-visible > i\s*\{[^}]*outline:\s*1px solid var\(--vscode-focusBorder/);
    });

    it('keeps the Tab key out of a minimized palette, and cuts no button off a header with a product\'s', () => {
        expect(css).toMatch(/\.tool-palette:where\(\[style\*='max-height: 0px'\]\)\s*\{[^}]*visibility:\s*hidden/);
        expect(css).toMatch(/\.header-tools:has\(> \.palette-header-button\)\s*\{[^}]*flex-wrap:\s*wrap/);
    });
});
