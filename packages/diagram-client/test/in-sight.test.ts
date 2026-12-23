// @vitest-environment happy-dom
/**
 * What the client brings into sight, it scrolls in the page's own lists:
 * never the frames around the webview, which VS Code lets go a few pixels.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bringIntoSight, focusInSight } from '../src/in-sight';
import { PropertyPanel } from '../src/property-panel';

const PACKAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every source of the packages, without its comments. */
function sources(dir: string): Array<[string, string]> {
    return readdirSync(dir).flatMap(name => {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) {
            return sources(file);
        }
        return /\.tsx?$/.test(name)
            ? [[path.relative(PACKAGES, file), readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')] as [string, string]]
            : [];
    });
}

/** A list 100 px high that starts at y 50, scrolled to `scrolled`, with a line 20 px high that is `at` from its top. */
function list(at: number, scrolled = 0, overflow = 'auto'): { scroller: HTMLElement; line: HTMLElement } {
    const scroller = document.createElement('div');
    const line = document.createElement('div');
    line.tabIndex = 0;
    scroller.style.overflowY = overflow;
    scroller.append(line);
    document.body.append(scroller);
    Object.defineProperty(scroller, 'clientHeight', { value: 100 });
    scroller.scrollTop = scrolled;
    scroller.getBoundingClientRect = () => ({ top: 50, bottom: 150, left: 0, right: 0 }) as DOMRect;
    line.getBoundingClientRect = () => ({ top: 50 + at - scroller.scrollTop, bottom: 70 + at - scroller.scrollTop, left: 0, right: 0 }) as DOMRect;
    return { scroller, line };
}

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a line brought into sight', () => {
    it('is brought by the least move of its list, and by none where it is in sight', () => {
        const below = list(300);
        bringIntoSight(below.line);
        expect(below.scroller.scrollTop).toBe(220);
        const above = list(40, 200);
        bringIntoSight(above.line);
        expect(above.scroller.scrollTop).toBe(40);
        const seen = list(60, 30);
        bringIntoSight(seen.line);
        expect(seen.scroller.scrollTop).toBe(30);
    });

    it('moves no element that only cuts off what is over its edge, as VS Code\'s holder of a page does', () => {
        const { scroller, line } = list(300, 0, 'hidden');
        bringIntoSight(line);
        expect(scroller.scrollTop).toBe(0);
    });

    it('leaves the page itself where it is', () => {
        const { scroller, line } = list(300);
        document.body.style.overflowY = 'auto';
        document.body.scrollTop = 0;
        Object.defineProperty(document.body, 'clientHeight', { value: 10, configurable: true });
        bringIntoSight(line);
        expect([scroller.scrollTop, document.body.scrollTop]).toEqual([220, 0]);
        document.body.removeAttribute('style');
        delete (document.body as unknown as { clientHeight?: number }).clientHeight;
    });

    it('takes the focus without the browser scrolling to it', () => {
        const { scroller, line } = list(300);
        const focus = vi.spyOn(line, 'focus');
        focusInSight(line);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(document.activeElement).toBe(line);
        expect(scroller.scrollTop).toBe(220);
        focusInSight(undefined);
    });
});

describe('the port picked in the diagram', () => {
    it('is marked and shown in the property panel by the panel\'s own scroller', () => {
        const { scroller, line } = list(300);
        line.className = 'port-item';
        line.dataset.portId = 'p1';
        const asked = vi.fn();
        line.scrollIntoView = asked;
        (PropertyPanel.prototype as any).highlightSelectedPort.call({}, { id: 'p1' }, scroller);
        expect(line.classList.contains('selected')).toBe(true);
        expect(scroller.scrollTop).toBe(220);
        expect(asked).not.toHaveBeenCalled();
    });
});

describe('the packages\' sources', () => {
    const all = readdirSync(PACKAGES).flatMap(name => {
        const src = path.join(PACKAGES, name, 'src');
        return statSync(src, { throwIfNoEntry: false })?.isDirectory() ? sources(src) : [];
    });

    it('call no scrollIntoView, which goes on to the frames around the page', () => {
        expect(all.length).toBeGreaterThan(200);
        expect(all.filter(([, text]) => /scrollIntoView/.test(text)).map(([file]) => file)).toEqual([]);
    });

    it('give no focus that scrolls: each says preventScroll, and what may be out of sight is brought into it', () => {
        expect(all.filter(([, text]) => /\.focus\(\s*\)/.test(text)).map(([file]) => file)).toEqual([]);
    });
});
