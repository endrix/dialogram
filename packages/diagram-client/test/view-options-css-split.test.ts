/**
 * The view options' rules live in their own stylesheet, which a product with
 * a stylesheet of its own imports alone, as it does the context menu's.
 * diagram-client.css @imports it, so the stock bundle keeps every rule, and
 * holds none of them itself: one copy of each.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The selectors of every rule, one by one. */
function selectors(css: string): string[] {
    return [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(match => match[1].split(',').map(part => part.trim()));
}

const namesAnOption = (selector: string): boolean => /\.view-options?\b/.test(selector);

describe('view-options.css', () => {
    it('holds a group, its heading and its buttons, and a line with its box, swatch, label and "only"', () => {
        const own = selectors(read('view-options.css'));
        for (const selector of [
            '.tool-palette .view-options-group',
            '.tool-palette .view-options-header',
            '.tool-palette .view-options-title',
            '.tool-palette .view-options-count',
            '.tool-palette .view-options-actions',
            '.tool-palette .view-options-lines',
            '.tool-palette .view-option',
            '.tool-palette .view-option.disabled',
            '.tool-palette .view-option-box',
            '.tool-palette .view-option-box.radio',
            '.tool-palette .view-option-swatch',
            '.tool-palette .view-option-label',
            '.tool-palette .view-option .view-option-only'
        ]) {
            expect(own, selector).toContain(selector);
        }
        // Nothing else: every rule of the file is a view option's, under the palette.
        expect(own.filter(selector => !namesAnOption(selector))).toEqual([]);
        expect(own.filter(selector => !selector.startsWith('.tool-palette '))).toEqual([]);
    });

    it('draws with the theme and no colour of its own, but as the fallback of a variable', () => {
        const css = read('view-options.css').replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, 'var()');
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('is @imported by diagram-client.css, which keeps no view option rule of its own', () => {
        const stock = read('diagram-client.css');
        expect(stock).toMatch(/@import '\.\/view-options\.css';/);
        expect(selectors(stock).filter(namesAnOption)).toEqual([]);
        // The palette's own rule for an empty body is not a view option's: it stays.
        expect(selectors(stock)).toContain('.tool-palette .palette-body.palette-body-empty');
    });
});
