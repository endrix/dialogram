/**
 * The three choices of the SVG export: what the quick pick says at a zoom,
 * what the copy is asked for at each, and how a full-detail export draws the
 * whole diagram (the render budget lifted, the canvas grown, the drawing
 * fitted into it) and puts the view back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    posted: [] as any[],
    pick: 'full' as string | undefined,
    asked: [] as any[],
    extracted: [] as Array<{ element: unknown; label: string; options: unknown; everything: boolean; dispatched: number }>,
    dispatched: [] as any[],
    throwOnExtract: false,
    throwOnAsk: false
}));

vi.mock('../src/vscode-ui', () => ({
    VscodeUi: {
        instance: {
            post: (message: unknown) => { state.posted.push(message); return true; },
            quickPick: async (options: unknown) => {
                if (state.throwOnAsk) {
                    throw new Error('VS Code API not available in webview');
                }
                state.asked.push(options);
                return state.pick;
            },
            onMessage: () => () => undefined
        }
    }
}));

const graph = { getCTM: () => ({ a: 0.43 }) };
vi.mock('../src/svg-export', async () => {
    const zoom = await import('../src/zoom-detail');
    return {
        renderedDiagram: () => ({ graph }),
        extractSvg: (element: unknown, label: string, options: unknown) => {
            if (state.throwOnExtract) {
                throw new Error('the copy failed');
            }
            state.extracted.push({ element, label, options, everything: zoom.drawsEverything(), dispatched: state.dispatched.length });
            return { svg: '<svg/>', name: `${label}.svg`, elementCount: 3 };
        }
    };
});

import {
    EXPORT_CANVAS_PX,
    STOCK_STRUCTURE,
    exportChoices,
    exportSvg,
    extractOptions,
    setSvgExportContext,
    shownDiagram,
    setSvgExportViews
} from '../src/svg-export-command';
import { drawsEverything } from '../src/zoom-detail';

/** The `.sprotty` element, with the style the stylesheet gave it. */
const container = { style: { width: '', height: '', overflow: '' }, getBoundingClientRect: () => ({ x: 0, y: 0, width: 800, height: 600 }) };

beforeEach(() => {
    state.posted.length = 0;
    state.asked.length = 0;
    state.extracted.length = 0;
    state.dispatched.length = 0;
    state.pick = 'full';
    state.throwOnExtract = false;
    state.throwOnAsk = false;
    setSvgExportViews({});
    vi.stubGlobal('document', { querySelector: (selector: string) => (selector === '.sprotty' ? container : null) });
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 0));
    setSvgExportContext({
        dispatcher: { dispatch: async (action: unknown) => { state.dispatched.push(action); } } as any,
        root: () => ({ id: 'graph', scroll: { x: 120, y: -40 }, zoom: 0.43 })
    });
});

afterEach(() => {
    setSvgExportContext(undefined);
    vi.unstubAllGlobals();
});

describe('the choices', () => {
    const detailOf = (zoom: number | undefined, id: string) => exportChoices(zoom).find(each => each.id === id)!.detail;

    it('are full detail, as displayed and the structure, in that order', () => {
        expect(exportChoices(1).map(each => each.id)).toEqual(['full', 'displayed', 'structure']);
    });

    it('say that the screen leaves nothing out at a zoom that draws everything', () => {
        expect(detailOf(1, 'displayed')).toBe('Only what is on screen right now. The view is at 100%.');
    });

    it('name what the zoom leaves out, and only that', () => {
        expect(detailOf(0.6, 'displayed')).toBe("Only what is on screen, at this zoom's detail: no details (drawn from 80%). The view is at 60%.");
        expect(detailOf(0.43, 'displayed')).toBe("Only what is on screen, at this zoom's detail: no details (drawn from 80%), names (drawn from 50%). The view is at 43%.");
    });

    it('name what a product\'s views stop drawing too, the nearest first', () => {
        setSvgExportViews({ hiddenBelowZoom: [{ what: 'edge labels', zoom: 0.3 }, { what: 'ports', zoom: 0.4 }] });
        expect(detailOf(0.35, 'displayed')).toBe("Only what is on screen, at this zoom's detail: no details (drawn from 80%), names (drawn from 50%), ports (drawn from 40%). The view is at 35%.");
    });

    it('say no zoom when none is known', () => {
        expect(detailOf(undefined, 'displayed')).toBe('Only what is on screen right now.');
        expect(detailOf(undefined, 'full')).toBe('At 1:1, with every name, port and row, including what is off screen.');
    });

    it('say what the structure leaves out: the ports, or the product\'s words', () => {
        expect(detailOf(1, 'structure')).toBe('What is on screen, without the ports: the smallest readable picture of the graph.');
        setSvgExportViews({ structure: { leaveOut: '.mlir-port, foreignObject', what: 'ports and body tables' } });
        expect(detailOf(1, 'structure')).toBe('What is on screen, without the ports and body tables: the smallest readable picture of the graph.');
    });

    it('keep the stock answer for what is not of its kind', () => {
        setSvgExportViews({ structure: { leaveOut: '  ', what: 'nothing' }, hiddenBelowZoom: [{ what: 'ports', zoom: -1 }, { what: '', zoom: 0.4 }, { what: 'rows', zoom: Number.NaN }] as any });
        expect(extractOptions('structure').leaveOut).toBe(STOCK_STRUCTURE.leaveOut);
        expect(detailOf(0.2, 'displayed')).toContain('no details (drawn from 80%), names (drawn from 50%).');
    });

    it('keep the stock structure for a selector the browser cannot match', () => {
        vi.stubGlobal('document', {
            querySelector: () => null,
            createDocumentFragment: () => ({ querySelector: (selector: string) => { if (selector.includes(',,')) throw new SyntaxError(selector); return null; } })
        });
        setSvgExportViews({ structure: { leaveOut: '.mlir-port,,', what: 'ports' } });
        expect(extractOptions('structure').leaveOut).toBe(STOCK_STRUCTURE.leaveOut);
        setSvgExportViews({ structure: { leaveOut: '.mlir-port, foreignObject', what: 'ports and body tables' } });
        expect(extractOptions('structure').leaveOut).toBe('.mlir-port, foreignObject');
    });
});

describe('what the copy is asked for', () => {
    it('is the file at 1:1 with the level of detail lifted, for full detail', () => {
        expect(extractOptions('full')).toEqual({ atScaleOne: true, asDisplayed: false, leaveOut: undefined });
    });

    it('is the screen, at its zoom and detail, as displayed', () => {
        expect(extractOptions('displayed')).toEqual({ atScaleOne: false, asDisplayed: true, leaveOut: undefined });
    });

    it('is the screen without the stock ports, or what the product says, for the structure', () => {
        expect(extractOptions('structure')).toEqual({ atScaleOne: false, asDisplayed: true, leaveOut: '.workflow-port' });
        setSvgExportViews({ structure: { leaveOut: '.mlir-port, foreignObject', what: 'ports and body tables' } });
        expect(extractOptions('structure').leaveOut).toBe('.mlir-port, foreignObject');
    });
});

describe('the export', () => {
    it('asks, with the zoom the view is at, and does nothing when escaped', async () => {
        state.pick = undefined;
        await exportSvg();
        expect(state.asked).toHaveLength(1);
        expect(state.asked[0].title).toBe('Export as SVG');
        expect(state.asked[0].items[1].detail).toContain('The view is at 43%.');
        expect(state.extracted).toEqual([]);
        expect(state.posted).toEqual([]);
        expect(state.dispatched).toEqual([]);
    });

    it('copies the diagram as displayed without redrawing it, and posts it to be saved', async () => {
        state.pick = 'displayed';
        await exportSvg();
        expect(state.dispatched).toEqual([]);
        expect(state.extracted).toEqual([{ element: graph, label: 'diagram', options: extractOptions('displayed'), everything: false, dispatched: 0 }]);
        // No name of its own: none is posted, and the host names the file after the source.
        expect(state.posted).toEqual([{ type: 'dialogram.svg.extracted', payload: { svg: '<svg/>', name: undefined, elementCount: 3 } }]);
    });

    it('posts the name of the diagram where the product gives one', async () => {
        state.pick = 'displayed';
        (globalThis as any).__calDiagramContext = { workflowName: 'top' };
        try {
            await exportSvg();
        } finally {
            delete (globalThis as any).__calDiagramContext;
        }
        expect(state.extracted[0].label).toBe('top');
        expect(state.posted[0].payload.name).toBe('top.svg');
    });

    it('draws everything for full detail, copies, and puts the view back', async () => {
        const node = { id: 'op_1' };
        let looked = -1;
        await exportSvg({ element: () => { looked = state.dispatched.length; return node as any; }, label: 'main' });
        // Looked for once everything is drawn, so a node off screen is found.
        expect(looked).toBe(2);
        expect(state.extracted).toEqual([{ element: node, label: 'main', options: extractOptions('full'), everything: true, dispatched: 2 }]);
        expect(state.dispatched).toEqual([
            { kind: 'initializeCanvasBounds', newCanvasBounds: { x: 0, y: 0, width: EXPORT_CANVAS_PX, height: EXPORT_CANVAS_PX } },
            // Everything, whatever is selected (viewport-content.ts, `ofWholeDrawing`).
            { kind: 'fit', elementIds: [], padding: 0, maxZoom: 1, animate: false, wholeDrawing: true },
            { kind: 'initializeCanvasBounds', newCanvasBounds: { x: 0, y: 0, width: 800, height: 600 } },
            { kind: 'viewport', elementId: 'graph', newViewport: { scroll: { x: 120, y: -40 }, zoom: 0.43 }, animate: false }
        ]);
        expect(drawsEverything()).toBe(false);
        expect(container.style).toEqual({ width: '', height: '', overflow: '' });
        expect(state.posted.map(m => m.type)).toEqual(['dialogram.svg.extracted']);
    });

    it('puts the view back when the copy fails, and says why', async () => {
        state.throwOnExtract = true;
        await exportSvg();
        expect(drawsEverything()).toBe(false);
        expect(state.dispatched.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
        expect(state.posted).toEqual([{ type: 'dialogram.svg.failed', payload: { reason: 'the copy failed' } }]);
    });

    it('says the element is not drawn when it is not', async () => {
        state.pick = 'structure';
        await exportSvg({ element: () => undefined });
        expect(state.posted).toEqual([{ type: 'dialogram.svg.failed', payload: { reason: 'The element is not drawn.' } }]);
    });

    it('redraws the diagram the dispatcher names, in its own element, in a page of two', async () => {
        const first: any[] = [];
        const second: any[] = [];
        const own = { style: { width: '', height: '', overflow: '' }, getBoundingClientRect: () => ({ x: 400, y: 0, width: 400, height: 600 }) };
        const paneOne = { dispatch: async (action: unknown) => { first.push(action); } } as any;
        const paneTwo = { dispatch: async (action: unknown) => { second.push(action); } } as any;
        setSvgExportContext({ dispatcher: paneOne, root: () => ({ id: 'one', scroll: { x: 0, y: 0 }, zoom: 1 }) });
        setSvgExportContext({ dispatcher: paneTwo, root: () => ({ id: 'two', scroll: { x: 5, y: 5 }, zoom: 0.5 }), container: () => own as any });
        let grown = '';
        let lookedIn: unknown = 'not looked';
        await exportSvg({ dispatcher: paneOne, element: within => { lookedIn = within; return {} as any; } });
        // Pane one gave no element of its own: looked for in the page.
        expect(lookedIn).toBeNull();
        expect(first.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
        expect(first[3].elementId).toBe('one');
        expect(second).toEqual([]);
        await exportSvg({ element: within => { grown = own.style.width; lookedIn = within; return {} as any; } });
        expect(lookedIn).toBe(own);
        // Without a dispatcher, the last diagram recorded, in its own element.
        expect(second.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
        expect(grown).toBe(`${EXPORT_CANVAS_PX}px`);
        expect(own.style.width).toBe('');
        expect(second[2].newCanvasBounds).toEqual({ x: 400, y: 0, width: 400, height: 600 });
    });

    it('exports the diagram that holds the button pressed', async () => {
        const first: any[] = [];
        const second: any[] = [];
        const button = {};
        const pane = (x: number, holds: unknown) => ({
            style: { width: '', height: '', overflow: '' },
            isConnected: true,
            contains: (element: unknown) => element === holds,
            getBoundingClientRect: () => ({ x, y: 0, width: 400, height: 600 })
        });
        const one = pane(0, button);
        setSvgExportContext({ dispatcher: { dispatch: async (a: unknown) => { first.push(a); } } as any, root: () => ({ id: 'one', scroll: { x: 0, y: 0 }, zoom: 1 }), container: () => one as any });
        setSvgExportContext({ dispatcher: { dispatch: async (a: unknown) => { second.push(a); } } as any, root: () => ({ id: 'two', scroll: { x: 0, y: 0 }, zoom: 1 }), container: () => pane(400, undefined) as any });
        let lookedIn: unknown;
        await exportSvg({ from: button as any, element: within => { lookedIn = within; return {} as any; } });
        expect(lookedIn).toBe(one);
        expect(first.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
        expect(second).toEqual([]);
    });

    it('takes a diagram not drawn yet for its own export, not for the last one shown', async () => {
        const drawn: any[] = [];
        const loading: any[] = [];
        const drawnPane = { dispatch: async (a: unknown) => { drawn.push(a); } } as any;
        const loadingPane = { dispatch: async (a: unknown) => { loading.push(a); } } as any;
        setSvgExportContext({ dispatcher: drawnPane, root: () => ({ id: 'drawn', scroll: { x: 0, y: 0 }, zoom: 1 }) });
        setSvgExportContext({ dispatcher: loadingPane, root: () => undefined }, { shown: false });
        expect(shownDiagram()?.dispatcher).toBe(drawnPane);
        await exportSvg({ dispatcher: loadingPane, element: () => ({}) as any });
        expect(loading.length).toBeGreaterThan(0);
        expect(drawn).toEqual([]);
        // Recorded again once drawn, it is the last one shown.
        setSvgExportContext({ dispatcher: loadingPane, root: () => undefined }, { shown: false });
        expect(shownDiagram()?.dispatcher).toBe(drawnPane);
        setSvgExportContext({ dispatcher: loadingPane, root: () => undefined });
        expect(shownDiagram()?.dispatcher).toBe(loadingPane);
    });

    it('forgets a diagram whose element has left the page', () => {
        const kept = { dispatch: async () => undefined } as any;
        const removed = { dispatch: async () => undefined } as any;
        setSvgExportContext({ dispatcher: kept, root: () => undefined });
        setSvgExportContext({ dispatcher: removed, root: () => undefined, container: () => null });
        expect(shownDiagram()?.dispatcher).toBe(kept);
    });

    it('forgets a diagram no longer on the page', async () => {
        const gone: any[] = [];
        setSvgExportContext({
            dispatcher: { dispatch: async (a: unknown) => { gone.push(a); } } as any,
            root: () => ({ id: 'gone', scroll: { x: 0, y: 0 }, zoom: 1 }),
            container: () => ({ isConnected: false }) as any
        });
        await exportSvg();
        expect(gone).toEqual([]);
        expect(state.dispatched.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
    });

    it('does not fit a view it could not put back', async () => {
        const unknown: any[] = [];
        await exportSvg({ dispatcher: { dispatch: async (a: unknown) => { unknown.push(a); } } as any });
        expect(unknown.map(a => a.kind)).toEqual(['initializeCanvasBounds', 'initializeCanvasBounds']);
        expect(state.extracted[0].everything).toBe(true);
    });

    it('puts a view from afar back where it was: the canvas first, as sprotty limits a view against the canvas it is set on', async () => {
        // Seen live: after a full export of a diagram looked at from afar
        // (zoom 0.21) the window was empty. sprotty keeps the scroll under its
        // limit of 100000 less the width of the canvas over the zoom, which on
        // the grown canvas (30000 / 0.21 = 143000) is 43000 left of the diagram.
        const { limitViewport } = await import('sprotty/lib/features/viewport/model');
        const { defaultViewerOptions } = await import('sprotty/lib/base/views/viewer-options');
        const limits = defaultViewerOptions();
        const reader = { scroll: { x: -64, y: -1432 }, zoom: 0.21 };
        const model = { id: 'graph', ...reader, canvasBounds: { x: 0, y: 0, width: 1472, height: 877 } };
        setSvgExportContext({
            dispatcher: {
                dispatch: async (action: any) => {
                    if (action.kind === 'initializeCanvasBounds') {
                        model.canvasBounds = action.newCanvasBounds;
                    } else if (action.kind === 'viewport') {
                        const limited = limitViewport(action.newViewport, model.canvasBounds, limits.horizontalScrollLimits, limits.verticalScrollLimits, limits.zoomLimits);
                        model.scroll = limited.scroll;
                        model.zoom = limited.zoom;
                    } else if (action.kind === 'fit') {
                        model.scroll = { x: -11667, y: -13900 };
                        model.zoom = 1;
                    }
                }
            } as any,
            root: () => model,
            container: () => container as any
        });
        // The limit does move such a view on the grown canvas.
        const grown = { x: 0, y: 0, width: EXPORT_CANVAS_PX, height: EXPORT_CANVAS_PX };
        expect(limitViewport(reader, grown, limits.horizontalScrollLimits, limits.verticalScrollLimits, limits.zoomLimits).scroll.x).toBeLessThan(-40000);

        await exportSvg();
        expect({ scroll: model.scroll, zoom: model.zoom }).toEqual(reader);
        expect(model.canvasBounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    });

    it('draws one full export at a time, so the second puts back the view the reader had', async () => {
        const widths: string[] = [];
        const both = Promise.all([
            exportSvg({ element: () => { widths.push(container.style.width); return {} as any; } }),
            exportSvg({ element: () => { widths.push(container.style.width); return {} as any; } })
        ]);
        await both;
        const one = ['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport'];
        expect(state.dispatched.map(a => a.kind)).toEqual([...one, ...one]);
        expect(state.dispatched[7].newViewport).toEqual({ scroll: { x: 120, y: -40 }, zoom: 0.43 });
        expect(widths).toEqual([`${EXPORT_CANVAS_PX}px`, `${EXPORT_CANVAS_PX}px`]);
        expect(container.style).toEqual({ width: '', height: '', overflow: '' });
        expect(drawsEverything()).toBe(false);
    });

    it('says why when the question cannot be asked', async () => {
        state.throwOnAsk = true;
        await exportSvg();
        expect(state.posted).toEqual([{ type: 'dialogram.svg.failed', payload: { reason: 'VS Code API not available in webview' } }]);
        expect(state.dispatched).toEqual([]);
    });

    it('still draws everything without a dispatcher, with the element grown', async () => {
        setSvgExportContext(undefined);
        await exportSvg();
        expect(state.dispatched).toEqual([]);
        expect(state.extracted[0].everything).toBe(true);
        expect(drawsEverything()).toBe(false);
    });
});
