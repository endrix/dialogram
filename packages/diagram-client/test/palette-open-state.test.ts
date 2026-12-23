// @vitest-environment happy-dom
/**
 * The palette opens minimized, its button alone over the canvas, until the
 * reader opens it; each diagram of the product then opens it as the reader
 * last left it. GLSP opens it over the drawing at every show, and changes
 * its button's icon only when that button is clicked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaletteOpenState, ViewToolPalette } from '../src/view-tool-palette';

/** A webview's storage, kept between palettes as it is between diagrams. */
function storage(): Pick<Storage, 'getItem' | 'setItem'> & { items: Map<string, string> } {
    const items = new Map<string, string>();
    return { items, getItem: key => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

/** A palette before its first show. */
function made(kept: ReturnType<typeof storage>, Palette: new () => ViewToolPalette = ViewToolPalette): any {
    const palette: any = new Palette();
    palette.openState = new PaletteOpenState(kept);
    return palette;
}

/** A palette shown, as GLSP shows it: the button made, then the show. */
function show(palette: any): { palette: any; container: HTMLElement; button: HTMLElement; icon: () => HTMLElement } {
    const container = document.createElement('div');
    container.id = 'palette';
    palette.containerElement = container;
    palette.addMinimizePaletteButton();
    palette.onBeforeShow(container, {});
    document.body.replaceChildren(palette.toggleButton, container);
    return { palette, container, button: palette.toggleButton, icon: () => palette.toggleButton.querySelector('.codicon') };
}

const shown = (kept: ReturnType<typeof storage>, Palette?: new () => ViewToolPalette) => show(made(kept, Palette));

beforeEach(() => {
    (globalThis as any).diagramIdentifier = { settingsNamespace: 'wf' };
});
afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
    document.body.innerHTML = '';
});

describe('the palette', () => {
    it('opens minimized, its button saying it opens it', () => {
        const { container, icon, palette } = shown(storage());
        expect(container.style.maxHeight).toBe('0px');
        expect(icon().classList.contains('codicon-tools')).toBe(true);
        expect(icon().classList.contains('codicon-chevron-right')).toBe(false);
        expect(palette.toggleButton.title).toBe('Maximize palette');
    });

    it('opens for the next diagram as the reader left it', () => {
        const kept = storage();
        const first = shown(kept);
        first.icon().click();
        expect(first.container.style.maxHeight).toBe('500px');
        expect(first.icon().classList.contains('codicon-chevron-right')).toBe(true);
        expect(kept.items.get('wf.palette')).toBe('open');

        const second = shown(kept);
        expect(second.container.style.maxHeight).toBe('500px');
        expect(second.icon().classList.contains('codicon-chevron-right')).toBe(true);

        second.icon().click();
        expect(second.container.style.maxHeight).toBe('0px');
        expect(kept.items.get('wf.palette')).toBe('minimized');
        expect(shown(kept).container.style.maxHeight).toBe('0px');
    });

    it('stays as the reader left it when GLSP shows it again', () => {
        const { palette, container, icon } = shown(storage());
        palette.onBeforeShow(container, {});
        expect(container.style.maxHeight).toBe('0px');
        icon().click();
        palette.onBeforeShow(container, {});
        expect(container.style.maxHeight).toBe('500px');
        expect(icon().classList.contains('codicon-chevron-right')).toBe(true);
    });

    it('keeps the choice of a button made again, as GLSP makes it when its words change', () => {
        const { palette, container, icon } = shown(storage());
        icon().click();
        palette.addMinimizePaletteButton();
        expect(icon().classList.contains('codicon-chevron-right')).toBe(true);
        icon().click();
        expect(container.style.maxHeight).toBe('0px');
        expect(icon().classList.contains('codicon-tools')).toBe(true);
    });

    it('keeps the choice while the webview lives when its storage throws', () => {
        const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
        const state = new PaletteOpenState(broken);
        expect(state.isOpen()).toBe(false);
        state.set(true);
        expect(state.isOpen()).toBe(true);
    });
});

/** A product that opens the palette where the diagram can be drawn in, until the reader chose. */
class DrawingPalette extends ViewToolPalette {
    editable = false;
    readonly turned: boolean[] = [];
    readonly asked: Array<boolean | undefined> = [];
    protected override opensPalette(chosen: boolean | undefined): boolean {
        this.asked.push(chosen);
        return chosen ?? this.editable;
    }
    protected override paletteTurned(open: boolean): void {
        this.turned.push(open);
    }
}

describe('a product\'s say in how the palette opens', () => {
    it('is asked before the palette is seen, while the reader has not chosen', () => {
        const palette = made(storage(), DrawingPalette);
        palette.editable = true;
        const { container, icon, button } = show(palette);
        expect(palette.asked).toEqual([undefined]);
        expect(container.style.maxHeight).toBe('500px');
        expect(icon().classList.contains('codicon-chevron-right')).toBe(true);
        expect(button.getAttribute('aria-expanded')).toBe('true');
    });

    it('is asked again when the product learns late what the diagram is, and keeps nothing as the reader\'s', () => {
        const kept = storage();
        const { container, palette, icon } = shown(kept, DrawingPalette);
        expect(container.style.maxHeight).toBe('0px');
        palette.editable = true;
        palette.openingChanged();
        expect(container.style.maxHeight).toBe('500px');
        expect(icon().classList.contains('codicon-chevron-right')).toBe(true);
        expect(kept.items.size).toBe(0);
        expect(palette.turned).toEqual([]);
        // Shown again by GLSP it stays as it is.
        palette.onBeforeShow(container, {});
        expect(container.style.maxHeight).toBe('500px');
    });

    it('is given the reader\'s own choice, of this diagram or of one before', () => {
        const kept = storage();
        const first = shown(kept, DrawingPalette);
        first.icon().click();
        first.icon().click();
        const second = made(kept, DrawingPalette);
        second.editable = true;
        expect(show(second).container.style.maxHeight).toBe('0px');
        expect(second.asked).toEqual([false]);
        second.openingChanged();
        expect(second.isPaletteOpen()).toBe(false);
    });
});

describe('a palette the product opens and minimizes', () => {
    it('leaves the reader\'s choice as it is, unless it is said to be theirs', () => {
        const kept = storage();
        const { palette, container, icon, button } = shown(kept);
        icon().click();
        palette.openPalette(false);
        expect([container.style.maxHeight, palette.isPaletteOpen(), button.getAttribute('aria-expanded'), button.title]).toEqual(['0px', false, 'false', 'Maximize palette']);
        expect(icon().classList.contains('codicon-tools')).toBe(true);
        expect(kept.items.get('wf.palette')).toBe('open');
        expect(shown(kept).container.style.maxHeight).toBe('500px');
        palette.openPalette(false, { keep: true });
        expect(kept.items.get('wf.palette')).toBe('minimized');
    });

    it('may be opened before it is shown, and is opened then', () => {
        const palette = made(storage());
        expect(palette.isPaletteOpen()).toBe(false);
        palette.openPalette(true);
        expect(palette.isPaletteOpen()).toBe(true);
        expect(show(palette).container.style.maxHeight).toBe('500px');
    });

    it('tells the product of the reader\'s turns alone', () => {
        const { palette, icon } = shown(storage(), DrawingPalette);
        palette.openPalette(true);
        palette.openPalette(false, { keep: true });
        expect(palette.turned).toEqual([]);
        icon().click();
        icon().click();
        expect(palette.turned).toEqual([true, false]);
    });

    it('gives the keyboard to its button when it is put away with the keyboard in it', () => {
        const { palette, container, button } = shown(storage());
        palette.openPalette(true);
        const inside = document.createElement('input');
        container.append(inside);
        inside.focus();
        const focus = vi.spyOn(button, 'focus');
        palette.openPalette(false);
        expect(document.activeElement).toBe(button);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    });
});

describe('the palette\'s button', () => {
    const key = (button: HTMLElement, of: string, repeat = false): KeyboardEvent => {
        const event = new KeyboardEvent('keydown', { key: of, repeat, bubbles: true, cancelable: true });
        button.dispatchEvent(event);
        return event;
    };

    it('is a button to a screen reader, with one name and whether the palette is open', () => {
        const { button, icon } = shown(storage());
        expect(['role', 'aria-label', 'aria-controls', 'aria-expanded'].map(name => button.getAttribute(name))).toEqual(['button', 'Tool Palette', 'palette', 'false']);
        expect(button.tabIndex).toBe(1);
        icon().click();
        expect([button.getAttribute('aria-label'), button.getAttribute('aria-expanded'), button.title]).toEqual(['Tool Palette', 'true', 'Minimize palette']);
    });

    it('is turned by Enter, by Space and by a press of the button itself, once each, and keeps the focus', () => {
        const kept = storage();
        const { button, palette } = shown(kept);
        button.focus();
        for (const turn of [() => key(button, 'Enter'), () => key(button, ' '), () => button.click()]) {
            const open = palette.isPaletteOpen();
            turn();
            expect(palette.isPaletteOpen()).toBe(!open);
            expect(kept.items.get('wf.palette')).toBe(open ? 'minimized' : 'open');
            expect(document.activeElement).toBe(button);
        }
        expect(key(button, ' ').defaultPrevented).toBe(true);
        const open = palette.isPaletteOpen();
        key(button, 'Enter', true);
        expect(key(button, 'a').defaultPrevented).toBe(false);
        expect(palette.isPaletteOpen()).toBe(open);
    });
});

describe('a palette that sets its own height and has the button drawn after it, as before', () => {
    it('has the button as it left the palette, and turned from there', () => {
        class Before extends ViewToolPalette {
            protected override onBeforeShow(container: HTMLElement, root: any): void {
                super.onBeforeShow(container, root);
                container.style.maxHeight = '';
                this['drawToggle']();
            }
        }
        const { container, icon, button } = shown(storage(), Before);
        expect([icon().classList.contains('codicon-chevron-right'), button.getAttribute('aria-expanded')]).toEqual([true, 'true']);
        icon().click();
        expect(container.style.maxHeight).toBe('0px');
        icon().click();
        expect(container.style.maxHeight).toBe('500px');
    });
});
