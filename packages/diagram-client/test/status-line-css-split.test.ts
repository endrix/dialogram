/**
 * The status line's rules live in their own stylesheet, which a product with
 * a stylesheet of its own imports alone. diagram-client.css @imports it, so
 * the stock bundle keeps every rule, and holds none of them itself.
 *
 * GLSP hides the words of a status until the pointer is on its icon. A
 * status is why a layout was not run: the words of a warning or an error are
 * shown, and GLSP's own progress, which the loading indicator tells, is not
 * drawn.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function statusSelectors(css: string): string[] {
    return [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)]
        .map(match => match[1].trim())
        .filter(selector => selector.includes('.sprotty-status'));
}

describe('status-line.css', () => {
    it('shows the words of a status without the pointer, and draws nothing for a status without words', () => {
        const css = read('status-line.css');
        expect(css).toMatch(/\.sprotty-status \.sprotty-status-message\s*\{[^}]*visibility:\s*visible/);
        expect(css).toMatch(/\.sprotty-status:has\(> \.sprotty-status-message:empty\),[^{]*\{[^}]*display:\s*none/);
    });

    it('is a line at the bottom left, over the crumbs and clear of the top left corner the controls of a product take', () => {
        const css = read('status-line.css');
        const line = /\.sprotty-status\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
        expect(line).toMatch(/position:\s*fixed/);
        expect(line).toMatch(/top:\s*auto/);
        expect(line).toMatch(/max-width:/);
        // The crumbs are at the bottom left too: the line has their left edge, a row higher.
        const crumbs = /\.workflow-breadcrumb-overlay\s*\{([^}]*)\}/.exec(read('diagram-client.css'))?.[1] ?? '';
        expect(crumbs).toMatch(/left:\s*12px/);
        expect(crumbs).toMatch(/bottom:\s*calc\(var\(--workflow-wf-nav-height, 28px\) \+ var\(--workflow-agents-room, 0px\) \+ 16px \+ var\(--workflow-tables-room, 0px\)\)/);
        expect(line).toMatch(/left:\s*12px/);
        expect(line).toMatch(/bottom:\s*calc\(var\(--workflow-wf-nav-height, 0px\) \+ var\(--workflow-agents-room, 0px\) \+ 44px \+ var\(--workflow-tables-room, 0px\)\)/);
    });

    it('moves clear of the property panel as the crumbs do', () => {
        const css = read('status-line.css');
        expect(css).toMatch(
            /body\.workflow-properties-visible \.sprotty-status\s*\{[^}]*left:\s*calc\(var\(--workflow-property-panel-width, 0px\) \+ 10px\)/
        );
    });

    it('draws a warning or an error only: GLSP says its own progress in the same place', () => {
        const css = read('status-line.css');
        expect(css).toMatch(
            /\.sprotty-status:not\(:has\(> \.sprotty-status-message:is\(\.warning, \.error, \.fatal\)\)\)\s*\{[^}]*display:\s*none/
        );
        expect(css).not.toMatch(/\.info\b/);
    });

    it('goes to the top left, under the buttons and the bar of a stale graph, while the chat card has the bottom', () => {
        const css = read('status-line.css');
        expect(css).toMatch(
            /body:has\(\.workflow-chat-panel\.visible\) \.sprotty-status\s*\{[^}]*top:\s*calc\(var\(--wf-stale-bar-height, 0px\) \+ 52px\);[^}]*bottom:\s*auto/
        );
        // The class the chat card is shown by, and the height the bar gives the page.
        expect(read('chat-panel.css')).toMatch(/\.workflow-chat-panel\.visible\s*\{/);
        expect(readFileSync(path.join(SRC, 'graph-status.ts'), 'utf8')).toContain("'--wf-stale-bar-height'");
    });

    it('is an overlay a fit keeps the drawing clear of', () => {
        expect(readFileSync(path.join(SRC, 'canvas-overlays.ts'), 'utf8')).toMatch(/'\.sprotty-status',/);
    });

    it('keeps to the left of an open outline panel, which has the bottom right', () => {
        const css = read('status-line.css');
        const outline = read('hierarchy-outline.css');
        // The width and the place the line reckons with are the panel's own.
        expect(outline).toMatch(/\.workflow-hierarchy-outline\s*\{[^}]*right:\s*60px[^}]*width:\s*min\(380px, 50vw\)/);
        expect(css).toMatch(
            /body:has\(\.workflow-hierarchy-outline:not\(\[hidden\]\)\) \.sprotty-status\s*\{[^}]*max-width:\s*calc\(100vw - 86px - min\(380px, 50vw\)\)/
        );
    });

    it('takes its colours from the theme alone', () => {
        const css = read('status-line.css');
        // A literal colour is a fallback inside var(), or the shadow's.
        const bare = css.replace(/var\([^()]*(\([^()]*\)[^()]*)*\)/g, '').match(/#[0-9a-f]{3,8}\b/gi) ?? [];
        expect(bare).toEqual([]);
    });

    it('is @imported by diagram-client.css, which keeps no status rule of its own', () => {
        const stock = read('diagram-client.css');
        expect(stock).toMatch(/@import '\.\/status-line\.css';/);
        expect(statusSelectors(stock)).toEqual([]);
    });
});
