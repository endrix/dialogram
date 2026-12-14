/**
 * The first view of a diagram, done once and when it can be right, and the
 * zoom range a profile or a surface sets.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InitialViewportService, initialViewAction } from '../src/initial-viewport-service';
import { framesWholeDrawing } from '../src/viewport-content';
import { applyViewportLimits, resolveViewportLimits } from '../src/viewport-limits';

type Listener = (root: any) => void;

/** The host as the service hears it: renders, the surface's bounds changing, whether it is ready. */
function fakeHost(ready = true) {
    const renders: Listener[] = [];
    const bounds: Array<() => void> = [];
    let current: any;
    const host = {
        ready,
        onRender: (listener: Listener) => { renders.push(listener); return { dispose: () => undefined }; },
        onBoundsChanged: (listener: () => void) => { bounds.push(listener); return { dispose: () => undefined }; },
        currentRoot: () => current,
        surfaceReady: () => host.ready,
        ownView: () => undefined,
        render(root: any) { current = root; renders.forEach(listener => listener(root)); },
        boundsChanged() { bounds.forEach(listener => listener()); }
    };
    return host;
}

function service(host: ReturnType<typeof fakeHost> | undefined) {
    const dispatched: any[] = [];
    const s = new InitialViewportService();
    Object.assign(s as any, { actionDispatcher: { dispatch: async (a: unknown) => { dispatched.push(a); } }, surfaceHost: host });
    (s as any).listen();
    return { s, dispatched };
}

const root = (over: Partial<{ type: string; zoom: number; x: number; y: number; width: number }> = {}) => ({
    id: 'graph',
    type: over.type ?? 'graph',
    zoom: over.zoom ?? 1,
    scroll: { x: over.x ?? 0, y: over.y ?? 0 },
    canvasBounds: { x: 0, y: 0, width: over.width ?? 800, height: 600 }
});

let initialView: string | undefined;
beforeEach(() => {
    initialView = undefined;
    (globalThis as any).diagramIdentifier = { get clientBehavior() { return { initialView }; } };
});
afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
});

describe('the first view', () => {
    it('is a fit no larger than drawn by default, a centre or a fit when the profile asks for one', () => {
        expect(initialViewAction(undefined)).toMatchObject({ kind: 'fit', animate: false, maxZoom: 1 });
        expect(initialViewAction('center')).toMatchObject({ kind: 'center', animate: false, retainZoom: false });
        const fit = initialViewAction('fit') as { kind: string; maxZoom?: number };
        expect(fit).toMatchObject({ kind: 'fit', animate: false });
        expect(fit.maxZoom).toBeUndefined();
    });

    it('is of the whole drawing, whatever is selected when it is done', () => {
        // A product that follows the text cursor (the mlir-viewer) selects
        // as the diagram opens: a Fit or Center that names nothing would
        // frame that selection alone.
        for (const view of [undefined, 'fit', 'center']) {
            const action = initialViewAction(view);
            expect(framesWholeDrawing(action), String(view)).toBe(true);
            expect(action).toMatchObject({ elementIds: [] });
        }
    });

    it('is never larger by default than the profile lets a fit be', () => {
        (globalThis as any).diagramIdentifier = { clientBehavior: { fitMaxZoom: 0.5 } };
        expect(initialViewAction(undefined)).toMatchObject({ kind: 'fit', maxZoom: 0.5 });
        (globalThis as any).diagramIdentifier = { clientBehavior: { fitMaxZoom: 4 } };
        expect(initialViewAction(undefined)).toMatchObject({ kind: 'fit', maxZoom: 1 });
    });

    it('is done once, at the first render with a canvas, however many renders follow', () => {
        initialView = 'fit';
        const host = fakeHost();
        const { s, dispatched } = service(host);
        const r = root();
        s.arm(r);
        host.render(root({ width: 0 })); // no canvas size yet
        expect(dispatched).toEqual([]);
        host.render(r);
        host.render(r);
        host.render(r);
        expect(dispatched.map(a => a.kind)).toEqual(['fit']);
        expect(s.shown).toBe(1);
        expect(s.waiting()).toBe(false);
    });

    it('is not armed by Sprotty\'s empty placeholder, the cause of the double centre', () => {
        const host = fakeHost();
        const { s, dispatched } = service(host);
        s.arm(root({ type: 'NONE' }));
        host.render(root({ type: 'NONE' }));
        expect(s.waiting()).toBe(false);
        expect(dispatched).toEqual([]);
    });

    it('waits for a surface\'s bounds, and goes when they come', () => {
        const host = fakeHost(false);
        const { s, dispatched } = service(host);
        const r = root();
        s.arm(r);
        host.render(r);
        expect(dispatched).toEqual([]);
        host.ready = true;
        host.boundsChanged();
        expect(dispatched.map(a => a.kind)).toEqual(['fit']);
        host.boundsChanged();
        expect(dispatched).toHaveLength(1);
    });

    it('is given up when the reader moves the view first', () => {
        const host = fakeHost(false);
        const { s, dispatched } = service(host);
        s.arm(root());
        host.render(root({ zoom: 2 }));
        host.ready = true;
        host.boundsChanged();
        expect(dispatched).toEqual([]);
        expect(s.waiting()).toBe(false);
    });

    describe('done on a frame VS Code had not sized yet (300 × 150)', () => {
        const early = (over: Parameters<typeof root>[0] = {}) => ({ ...root(over), canvasBounds: { x: 0, y: 0, width: 300, height: 150 } });
        const settle = () => new Promise(resolve => setTimeout(resolve, 0));

        it('is done once more when the frame takes its size, and not after', async () => {
            initialView = 'fit';
            const host = fakeHost();
            const { s, dispatched } = service(host);
            s.arm(early());
            host.render(early());
            expect(dispatched.map(a => a.kind)).toEqual(['fit']);
            host.render(early({ zoom: 0.05, x: -2900 })); // the fit, drawn on the small canvas
            await settle();
            host.render(root({ zoom: 0.05, x: -2900 })); // the frame sized
            expect(dispatched.map(a => a.kind)).toEqual(['fit', 'fit']);
            host.render(root({ zoom: 1, x: -150 })); // the second fit, drawn
            host.render(root({ zoom: 1, x: -150, width: 600 })); // a later resize
            expect(dispatched).toHaveLength(2);
            expect(s.shown).toBe(2);
        });

        it('is done once more also when the frame is sized before the first view is handled', () => {
            const host = fakeHost();
            const { s, dispatched } = service(host);
            s.arm(early());
            host.render(early());
            host.render(root());
            expect(dispatched.map(a => a.kind)).toEqual(['fit', 'fit']);
            expect(s.shown).toBe(2);
        });

        it('is left alone when the view moved after the first view', async () => {
            initialView = 'fit';
            const host = fakeHost();
            const { s, dispatched } = service(host);
            s.arm(early());
            host.render(early());
            host.render(early({ zoom: 0.05 })); // the fit, drawn
            await settle();
            host.render(early({ zoom: 0.3 })); // moved
            host.render(root({ zoom: 0.3 }));
            expect(dispatched).toHaveLength(1);
        });

        it('is not followed on a frame that had its size, whatever the canvas does later', () => {
            const host = fakeHost();
            const { s, dispatched } = service(host);
            s.arm(root());
            host.render(root());
            host.render(root({ width: 900 }));
            expect(dispatched).toHaveLength(1);
        });

        it('is forgotten when another view is armed', () => {
            const host = fakeHost();
            const { s, dispatched } = service(host);
            s.arm(early());
            host.render(early());
            s.arm(root({ x: 40 }));
            host.render(root({ x: 40 }));
            host.render(root({ x: 40, width: 900 }));
            expect(dispatched).toHaveLength(2);
        });
    });

    it('without the host, comes two frames after the model, as before', async () => {
        const { s, dispatched } = service(undefined);
        s.arm(root());
        await new Promise(resolve => setTimeout(resolve, 60));
        expect(dispatched.map(a => a.kind)).toEqual(['fit']);
    });
});

describe('the zoom range', () => {
    it('stays GLSP\'s when nobody asks', () => {
        expect(resolveViewportLimits(undefined, undefined)).toBeUndefined();
    });

    it('is the profile\'s, and the surface\'s over it', () => {
        expect(resolveViewportLimits({ min: 0.5, max: 50 }, undefined)!.zoomLimits).toEqual({ min: 0.5, max: 50 });
        expect(resolveViewportLimits({ min: 0.5, max: 50 }, { min: 0.01, max: 5000 })!.zoomLimits).toEqual({ min: 0.01, max: 5000 });
    });

    it('widens the scroll range so a low floor can be reached, and only then', () => {
        expect(resolveViewportLimits({ min: 0.5, max: 50 }, undefined)!.horizontalScrollLimits).toEqual({ min: -100000, max: 100000 });
        expect(resolveViewportLimits(undefined, { min: 0.01, max: 5000 })!.verticalScrollLimits).toEqual({ min: -1e6, max: 1e6 });
    });

    it('ignores a range that is not one, with a warning', () => {
        const warn = vi.fn();
        expect(resolveViewportLimits({ min: 5, max: 1 }, { min: 0, max: 10 }, warn)).toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it('is set on the container\'s viewer options, the last surface bound speaking', () => {
        const options: any = { zoomLimits: { min: 0.1, max: 20 }, baseDiv: 'diagram' };
        const VIEWER = Symbol('viewer');
        const SURFACE = Symbol('surface');
        const container = {
            isBound: (id: unknown) => id === VIEWER || id === SURFACE,
            get: () => options,
            // Surfaces the host can mount (`mount`, `render`), as it chooses them.
            getAll: () => [
                { id: 'a', mount: () => undefined, render: () => undefined, zoomLimits: { min: 1, max: 2 } },
                { id: 'b', mount: () => undefined, render: () => undefined, zoomLimits: { min: 0.05, max: 4000 } }
            ]
        };
        applyViewportLimits(container, VIEWER, SURFACE, { min: 0.5, max: 50 });
        expect(options.zoomLimits).toEqual({ min: 0.05, max: 4000 });
        expect(options.baseDiv).toBe('diagram');
    });
});
