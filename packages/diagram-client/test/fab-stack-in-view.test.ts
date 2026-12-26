// @vitest-environment happy-dom
/**
 * The floating button stack never leaves the view. It stands on what is
 * docked at the bottom (a page's own pane, `--workflow-wf-nav-height`, and
 * the Running agents strip, `--workflow-agents-room`); in a canvas shorter
 * than its buttons it is as high as the room between its bottom and the
 * palette's button, one button at the least, and scrolls inside, as an
 * outline does in a short view. The stylesheet's own bound is evaluated here
 * for every height, from the strip's one-line form up. It shows no
 * scrollbar (a bar would move its buttons); while it scrolls it takes the
 * wheel over its own column and fades the edge that holds more.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentsRoomHeight } from '../src/running-agents-bar';

const dir = path.join(__dirname, '..', 'src');
const buttons = fs.readFileSync(path.join(dir, 'floating-buttons.css'), 'utf8');
const stackRule = /\.workflow-fab-stack\s*\{([^}]*)\}/.exec(buttons)?.[1] ?? '';
const declared = (property: string): string => {
    const found = new RegExp(`(?:^|;|\\n)\\s*${property}:\\s*([^;]*);`).exec(stackRule);
    expect(found, property).not.toBeNull();
    return found![1].replace(/\s+/g, ' ').trim();
};

/** A length the stylesheet writes, in pixels, in a view `height` pixels high with the given docked heights. */
function pixels(expression: string, height: number, nav: number, agents: number): number {
    const js = expression
        .replace(/var\(--workflow-wf-nav-height, 0px\)/g, String(nav))
        .replace(/var\(--workflow-agents-room, 0px\)/g, String(agents))
        .replace(/100vh/g, String(height))
        .replace(/(\d+(?:\.\d+)?)px/g, '$1')
        .replace(/\bmax\(/g, 'Math.max(')
        .replace(/\bcalc\(/g, '(');
    // Nothing but numbers, arithmetic and Math.max is evaluated.
    expect(js.replace(/Math\.max/g, ''), expression).toMatch(/^[\d\s+\-*/().,]*$/);
    return Function(`return (${js});`)() as number;
}

/** The palette's button: top 35px, 23px high (palette-buttons.css, GLSP's tool-palette.css). */
const PALETTE_BOTTOM = 35 + 23;
/** The stack's five buttons: 32px each, 8px between, and its 2px padding on each side. */
const STACK_FULL = 5 * 32 + 4 * 8 + 4;
/** One button and its padding: the least the stack shows. */
const ONE_BUTTON = 32 + 4;
/** The room the stack keeps above it: the palette's button and the stack's gap. */
const TOP_ROOM = PALETTE_BOTTOM + 8;

/** Where the stack's box starts, in a view `height` high with the given docked heights. */
function stackTop(height: number, nav: number, agents: number): number {
    const bottom = height - pixels(declared('bottom'), height, nav, agents) + 2; // the box reaches 2px under its buttons
    return bottom - Math.min(STACK_FULL, pixels(declared('max-height'), height, nav, agents));
}

describe('the floating button stack', () => {
    it('is bounded by the room above its bottom, one button at the least, and scrolls inside', () => {
        expect(declared('overflow-y')).toBe('auto');
        expect(declared('max-height')).toContain('var(--workflow-wf-nav-height, 0px)');
        expect(declared('max-height')).toContain('var(--workflow-agents-room, 0px)');
        expect(declared('max-height')).toMatch(/^max\(36px,/);
    });

    it('shows no scrollbar, and takes the wheel over its own column while it scrolls', () => {
        expect(declared('scrollbar-width')).toBe('none');
        const scrolling = /\.workflow-fab-stack\.wf-scrolls\s*\{([^}]*)\}/.exec(buttons)?.[1] ?? '';
        expect(scrolling).toMatch(/pointer-events:\s*auto/);
        expect(buttons).toMatch(/\.workflow-fab-stack\.wf-more-far\s*\{[^}]*mask-image/);
        expect(buttons).toMatch(/\.workflow-fab-stack\.wf-more-near\s*\{[^}]*mask-image/);
    });

    it('is clear of the palette\'s button from a canvas of 116 pixels, the least where one button and it both fit', () => {
        // The floor: one button under the room kept above it, and the 14px from the canvas's bottom to the box's.
        expect(TOP_ROOM + ONE_BUTTON + 14).toBe(116);
        expect(stackTop(116, 0, 0)).toBe(TOP_ROOM);
        expect(stackTop(115, 0, 0)).toBeLessThan(TOP_ROOM);
        // Over the palette's button itself under 108 pixels, one button still in sight.
        expect(stackTop(108, 0, 0)).toBeGreaterThanOrEqual(PALETTE_BOTTOM);
        expect(stackTop(107, 0, 0)).toBeLessThan(PALETTE_BOTTOM);
        expect(stackTop(60, 0, 0)).toBeGreaterThanOrEqual(0);
    });

    for (const pane of [0, 120]) {
        for (const strip of [false, true]) {
            it(`stays in the view at every height${strip ? ', above the agents strip' : ''}${pane ? ', above a page\'s own pane' : ''}`, () => {
                for (let height = 100; height <= 1200; height++) {
                    const agents = strip ? agentsRoomHeight(height) : 0;
                    const bottomGap = pixels(declared('bottom'), height, pane, agents);
                    const bottom = height - bottomGap + 2; // the box reaches 2px under its buttons (its margin)
                    const canvasLeft = height - pane - agents;
                    const box = Math.min(STACK_FULL, pixels(declared('max-height'), height, pane, agents));
                    const top = bottom - box;
                    // Stands on both strips, and never above the top of the view where a button fits.
                    expect(bottom - 2, `${height}`).toBeLessThanOrEqual(canvasLeft);
                    if (canvasLeft - 14 >= ONE_BUTTON) {
                        expect(top, `${height} px, pane ${pane}, strip ${strip}`).toBeGreaterThanOrEqual(0);
                    }
                    // Clear of the palette's button wherever one button and the palette's both fit.
                    if (canvasLeft - 14 - ONE_BUTTON >= TOP_ROOM) {
                        expect(top, `${height}`).toBeGreaterThanOrEqual(TOP_ROOM);
                    }
                }
            });
        }
    }

    it('takes both docked heights from the page, as the browser resolves them', () => {
        const style = document.createElement('style');
        style.textContent = `${buttons}
            body.product-pane-open { --workflow-wf-nav-height: 120px; }`;
        document.head.appendChild(style);
        document.body.classList.add('product-pane-open');
        document.body.style.setProperty('--workflow-agents-room', '30px');
        const stack = document.createElement('div');
        stack.className = 'workflow-fab-stack';
        document.body.appendChild(stack);
        expect(getComputedStyle(stack).bottom).toBe('calc(120px + 30px + 16px)');
        // happy-dom writes the view's height for 100vh.
        expect(getComputedStyle(stack).maxHeight).toBe(`max(36px, calc(${window.innerHeight}px - 120px - 30px - 14px - 66px))`);
        expect(getComputedStyle(stack).overflowY).toBe('auto');
        style.remove();
        stack.remove();
    });
});
