// @vitest-environment happy-dom
/**
 * The palette opens minimized, its button alone over the canvas, until the
 * reader opens it; each diagram of the product then opens it as the reader
 * last left it. GLSP opens it over the drawing at every show, and changes
 * its button's icon only when that button is clicked.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaletteOpenState, ViewToolPalette } from '../src/view-tool-palette';

/** A webview's storage, kept between palettes as it is between diagrams. */
function storage(): Pick<Storage, 'getItem' | 'setItem'> & { items: Map<string, string> } {
    const items = new Map<string, string>();
    return { items, getItem: key => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

/** A palette shown once, as GLSP shows it: the button made, then the show. */
function shown(kept: ReturnType<typeof storage>): { palette: any; container: HTMLElement; icon: () => HTMLElement } {
    const palette: any = new ViewToolPalette();
    palette.openState = new PaletteOpenState(kept);
    const container = document.createElement('div');
    palette.containerElement = container;
    palette.addMinimizePaletteButton();
    palette.onBeforeShow(container, {});
    return { palette, container, icon: () => palette.toggleButton.querySelector('.codicon') };
}

beforeEach(() => {
    (globalThis as any).diagramIdentifier = { settingsNamespace: 'wf' };
});
afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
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
