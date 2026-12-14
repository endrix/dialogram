// @vitest-environment happy-dom
/**
 * A surface takes the pointer (`press`, `drag`, `release`, `hover` of
 * `DiagramSurface`): events sent to the page, heard by GLSP's select listener,
 * its scroll listener and the surface's click listener, as its mouse tool
 * hands them over. A press the surface takes does not pan; its release comes once,
 * whatever ends it; what it leaves, and a surface with none of these, pan
 * and click as before.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frame, probeSurface, withHost, type SurfaceProbe } from './surface-probe';
import { SurfaceScrollMouseListener, SurfaceSelectMouseListener } from '../src/surface-gestures';
import { SurfaceClickListener } from '../src/diagram-surface-host';
import type { DiagramSurface } from '../src/diagram-surface';

const none = () => undefined;
/** A surface that takes every press, and hears all the rest. */
const taking: Partial<DiagramSurface> = { press: () => true, drag: none, release: none, hover: none, click: none };

/** The page: the viewer's listeners on the svg, in their order, a node of the graph drawn in it. */
function page(members: Partial<DiagramSurface>, viewport?: { zoom: number; x: number; y: number }) {
    const probe = probeSurface(members, viewport);
    const svg = document.querySelector('svg')!;
    const node = svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'g'));
    const outside = document.body.appendChild(document.createElement('div'));
    const listeners: any[] = [new SurfaceSelectMouseListener(), new SurfaceScrollMouseListener(), new SurfaceClickListener()].map(each => withHost(each, probe));
    const answered: any[] = [];
    for (const [type, method] of [['mousedown', 'mouseDown'], ['mousemove', 'mouseMove'], ['mouseup', 'mouseUp'], ['mouseleave', 'mouseLeave']]) {
        svg.addEventListener(type, event => {
            for (const listener of listeners) {
                answered.push(...listener[method](event.target === node ? probe.node : probe.root, event));
            }
        });
    }
    const send = (on: EventTarget, type: string, x: number, y: number, init: MouseEventInit = {}): MouseEvent => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...init });
        Object.defineProperty(event, 'pageX', { value: x });
        Object.defineProperty(event, 'pageY', { value: y });
        on.dispatchEvent(event);
        return event;
    };
    return {
        ...probe,
        svg,
        node,
        outside,
        /** The kinds of the actions the listeners answered. */
        actions: () => answered.map(action => action.kind),
        down: (x: number, y: number, init: MouseEventInit = {}, on: EventTarget = svg) => send(on, 'mousedown', x, y, { buttons: 1, detail: 1, ...init }),
        move: (x: number, y: number, init: MouseEventInit = {}, on: EventTarget = svg) => send(on, 'mousemove', x, y, { buttons: 1, ...init }),
        up: (x: number, y: number, init: MouseEventInit = {}, on: EventTarget = svg) => send(on, 'mouseup', x, y, { detail: 1, ...init }),
        leave: () => svg.dispatchEvent(new MouseEvent('mouseleave')),
        escape: () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
        hooks: () => probe.calls.map(([hook]) => hook).filter(hook => hook !== 'render')
    };
}

const places = (probe: SurfaceProbe, hook: string) => probe.told(hook).map(([at]) => at && [at.canvasX, at.canvasY]);

afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a press where no diagram element is', () => {
    it('that the surface takes does not pan: drags, then one release, in the model\'s coordinates', () => {
        const p = page(taking, { zoom: 2, x: 100, y: 50 });
        const down = p.down(40, 20, { shiftKey: true });
        const selects = (): boolean => p.outside.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }));
        expect(selects()).toBe(false);
        p.move(60, 20);
        p.move(80, 30);
        p.up(80, 30);
        expect(p.hooks()).toEqual(['press', 'drag', 'drag', 'release']);
        expect(p.told('press')[0][0]).toEqual({ x: 120, y: 60, canvasX: 40, canvasY: 20, button: 0, clickCount: 1, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false });
        expect(p.told('drag')[1][0]).toMatchObject({ x: 140, y: 65, clickCount: 1 });
        expect(p.told('release')).toEqual([[expect.objectContaining({ x: 140, y: 65 }), false]]);
        expect(p.actions()).toEqual([]);
        // The page selects no text under a drag that leaves the canvas, and not by
        // the press prevented: Chrome then sends a page in an iframe no move from outside it.
        expect([selects(), down.defaultPrevented]).toEqual([true, false]);
        // Over: what the pointer does now is nobody's drag.
        p.move(90, 30, { buttons: 0 });
        p.up(90, 30);
        expect(p.hooks()).toEqual(['press', 'drag', 'drag', 'release']);
    });

    it('that it leaves pans as before, and so does a press of a surface that takes none', () => {
        for (const members of [{ ...taking, press: () => false }, { click: none }, { ...taking, press: () => { throw new Error('lost'); } }]) {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const p = page(members);
            p.down(40, 20);
            p.move(60, 20);
            p.up(60, 20);
            expect(p.actions()).toEqual(['viewport']);
            expect(p.hooks().filter(hook => hook !== 'press')).toEqual([]);
            p.down(40, 20);
            p.up(40, 20);
            expect(p.told('click')).toHaveLength(1);
            warn.mockRestore();
        }
    });

    it('is asked of the surface with the main button alone, and never on a node', () => {
        const p = page(taking);
        p.down(40, 20, { button: 2, buttons: 2 });
        p.up(40, 20, { button: 2 });
        p.down(40, 20, {}, p.node);
        p.move(90, 20, {}, p.node);
        p.up(90, 20, {}, p.node);
        expect(p.hooks()).toEqual([]);
        // A node clicked after a drag of the surface's is clicked as ever.
        p.down(40, 20);
        p.move(90, 20);
        p.up(90, 20);
        expect(p.actions()).toEqual([]);
        p.down(40, 20, {}, p.node);
        p.up(40, 20, {}, p.node);
        expect(p.actions()).toEqual(['elementSelected']);
        expect(p.hooks()).toEqual(['press', 'drag', 'release']);
    });

    it('is a click too when it is released without a drag, after the release', () => {
        const p = page(taking);
        p.down(40, 20);
        p.move(42, 21);
        p.up(42, 21);
        p.down(42, 21, { detail: 2 });
        p.up(42, 21, { detail: 2 });
        expect(p.hooks()).toEqual(['press', 'release', 'click', 'press', 'release', 'click']);
        expect(p.told('press').map(([at]) => at.clickCount)).toEqual([1, 2]);
        expect(p.told('click').map(([at]) => at.clickCount)).toEqual([1, 2]);
        // And a click on the canvas deselects the graph's elements, as ever.
        expect(p.actions()).toEqual(['elementSelected', 'elementSelected']);
    });

    it('is no click once dragged, though it ends where it began', () => {
        const p = page(taking);
        p.down(40, 20);
        p.move(44, 20);
        p.move(40, 20);
        p.up(40, 20);
        expect(p.hooks()).toEqual(['press', 'drag', 'drag', 'release']);
        // The next one is.
        p.down(40, 20);
        p.up(40, 20);
        expect(p.hooks().slice(-3)).toEqual(['press', 'release', 'click']);
    });
});

describe('a press the surface took', () => {
    it('goes on outside the canvas, where nobody else hears its moves, and ends there', () => {
        const p = page(taking);
        const heard = vi.fn();
        p.outside.addEventListener('mousemove', heard);
        p.down(40, 20);
        p.move(-30, 700, {}, p.outside);
        p.up(-40, 700, {}, p.outside);
        expect(places(p, 'drag')).toEqual([[-30, 700]]);
        expect(p.told('release')).toEqual([[expect.objectContaining({ canvasX: -40, canvasY: 700 }), false]]);
        expect(heard).not.toHaveBeenCalled();
        p.move(0, 0, { buttons: 0 }, p.outside);
        expect(heard).toHaveBeenCalledTimes(1);
    });

    it('leaves another button nothing to do, and opens no context menu over the drag', () => {
        const p = page(taking);
        const heard = vi.fn();
        for (const type of ['mousedown', 'mouseup', 'contextmenu']) {
            p.svg.addEventListener(type, heard);
        }
        const menu = (): boolean => p.svg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
        p.down(40, 20);
        p.move(60, 20);
        heard.mockClear();
        for (const button of [1, 2]) {
            p.down(60, 20, { button, buttons: 1 | button * 2 });
            expect(menu()).toBe(false);
            p.up(60, 20, { button, buttons: 1 });
        }
        expect(heard).not.toHaveBeenCalled();
        p.move(80, 20);
        p.up(80, 20);
        expect(p.hooks()).toEqual(['press', 'drag', 'drag', 'release']);
        expect(p.actions()).toEqual([]);
        // Over: the right button opens it as ever.
        heard.mockClear();
        p.down(80, 20, { button: 2, buttons: 2 });
        expect(menu()).toBe(true);
        p.up(80, 20, { button: 2 });
        expect(heard).toHaveBeenCalledTimes(3);
    });

    it('ends at the last place when the pointer is back with no button', () => {
        const p = page(taking);
        p.down(40, 20);
        p.move(70, 20);
        p.move(300, 300, { buttons: 0 });
        expect(p.told('release')).toEqual([[expect.objectContaining({ canvasX: 70, canvasY: 20 }), false]]);
        p.move(310, 300, { buttons: 0 });
        p.up(310, 300);
        expect(p.hooks()).toEqual(['press', 'drag', 'release']);
    });

    it('ends before the next one when its button came up unheard', () => {
        const p = page(taking);
        p.down(40, 20);
        p.move(70, 20);
        p.down(200, 20);
        expect(p.hooks()).toEqual(['press', 'drag', 'release', 'press']);
        expect(p.told('release')[0][1]).toBe(false);
    });

    it('is cancelled by Escape, which leaves the selection, and the button up after it is nothing', () => {
        const p = page({ ...taking, selectionCleared: none });
        p.context.setSelection({ ids: ['a'], title: 'A' });
        const heard = vi.fn();
        document.addEventListener('keydown', heard);
        for (const x of [90, 41]) { // dragged, and not yet
            p.down(40, 20);
            p.move(x, 20);
            p.escape();
            expect(p.told('release').at(-1)).toEqual([expect.objectContaining({ canvasX: x }), true]);
            p.up(40, 20);
        }
        expect(p.hooks()).toEqual(['press', 'drag', 'release', 'press', 'release']);
        expect(p.context.selection()?.ids).toEqual(['a']);
        expect(p.actions()).toEqual([]);
        expect(heard).not.toHaveBeenCalled();
        document.removeEventListener('keydown', heard);
        // With no press held, Escape clears it as ever.
        p.escape();
        expect(p.context.selection()).toBeUndefined();
    });

    it('is cancelled when the window loses the focus, and when the diagram goes away', () => {
        const p = page({ ...taking, dispose: none });
        p.down(40, 20);
        p.move(90, 20);
        window.dispatchEvent(new Event('blur'));
        expect(p.told('release')).toEqual([[expect.objectContaining({ canvasX: 90 }), true]]);
        p.down(40, 20);
        window.dispatchEvent(new Event('pagehide'));
        expect(p.hooks()).toEqual(['press', 'drag', 'release', 'press', 'release', 'dispose']);
        expect(p.told('release')[1][1]).toBe(true);
    });

    it('is not ended by another button, which does not pan either', () => {
        const p = page(taking);
        p.down(40, 20);
        p.down(40, 20, { button: 2, buttons: 3 });
        p.move(90, 20, { buttons: 3 });
        p.up(90, 20, { button: 2, buttons: 1 });
        p.move(95, 20);
        p.up(95, 20);
        expect(p.hooks()).toEqual(['press', 'drag', 'drag', 'release']);
        expect(p.actions()).toEqual([]);
    });
});

describe('the pointer over the canvas', () => {
    it('is told at most once a frame, with the last place', async () => {
        const p = page(taking, { zoom: 2, x: 10, y: 0 });
        p.move(10, 10, { buttons: 0 });
        p.move(20, 10, { buttons: 0 });
        p.move(30, 10, { buttons: 0 });
        expect(p.hooks()).toEqual([]);
        await frame();
        expect(p.told('hover')).toEqual([[expect.objectContaining({ x: 25, y: 5, canvasX: 30, clickCount: 0 })]]);
    });

    it('is gone, once, over a node, and off the canvas', async () => {
        const p = page(taking);
        for (const away of [() => p.move(50, 10, { buttons: 0 }, p.node), () => p.leave()]) {
            p.move(10, 10, { buttons: 0 });
            await frame();
            away();
            await frame();
            away();
            await frame();
        }
        expect(places(p, 'hover')).toEqual([[10, 10], undefined, [10, 10], undefined]);
        // It came and went within a frame: nothing to tell.
        p.move(10, 10, { buttons: 0 });
        p.leave();
        await frame();
        expect(p.told('hover')).toHaveLength(4);
    });

    it('is gone before a drag of the surface\'s, and during a pan', async () => {
        const p = page(taking);
        p.move(10, 10, { buttons: 0 });
        await frame();
        p.move(11, 10, { buttons: 0 }); // waits for its frame
        p.down(11, 10);
        p.move(30, 10);
        p.move(40, 10);
        await frame();
        p.up(40, 10);
        expect(p.hooks()).toEqual(['hover', 'press', 'hover', 'drag', 'drag', 'release']);
        expect(places(p, 'hover')).toEqual([[10, 10], undefined]);

        const pan = page({ ...taking, press: () => false });
        pan.move(10, 10, { buttons: 0 });
        await frame();
        pan.down(10, 10);
        pan.move(30, 10);
        await frame();
        pan.move(40, 10);
        await frame();
        expect(places(pan, 'hover')).toEqual([[10, 10], undefined]);
    });
});

it('the surface host loads where GLSP\'s tools are not, as in a product\'s own tests', async () => {
    vi.resetModules();
    // All it takes of GLSP's client: anything more, asked for as it loads, throws here.
    vi.doMock('@eclipse-glsp/client', () => ({ TYPES: new Proxy({}, { get: (_all, name) => Symbol.for(String(name)) }), MouseListener: class {} }));
    try {
        expect((await import('../src/diagram-surface-host')).DiagramSurfaceHost).toBeTypeOf('function');
    } finally {
        vi.doUnmock('@eclipse-glsp/client');
        vi.resetModules();
    }
});
