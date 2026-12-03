// @vitest-environment happy-dom
/**
 * A picture of the diagram (diagram-picture.ts), for the MCP `diagram-png`
 * tool and the chat: of the size asked, else the diagram at 1:1 no longer than
 * 2000 px; the SVG of the whole diagram (what is off screen drawn for it
 * first) rastered from a `data:` URL (the webview refuses `blob:`), or the
 * surface's own image. The exporters GLSP asks answer with it.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';

const extracted = vi.hoisted(() => ({
    svg: undefined as string | undefined,
    box: { width: 800, height: 400 },
    /** Called as the drawn diagram is copied. */
    onExtract: undefined as (() => void) | undefined,
    /** Where each copy looked for the drawn diagram. */
    within: [] as unknown[]
}));
vi.mock('../src/svg-export', () => ({
    renderedDiagram: (within: unknown) => {
        extracted.within.push(within);
        return extracted.svg ? { svgRoot: {}, graph: { getBBox: () => extracted.box } } : undefined;
    },
    extractSvg: () => {
        extracted.onExtract?.();
        return extracted.svg ? { svg: extracted.svg, name: 'diagram', elementCount: 3 } : undefined;
    }
}));
vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());

import {
    DEFAULT_MAX_SIDE,
    DiagramPngExporter,
    DiagramSvgExporter,
    diagramPng,
    WHOLE_PICTURE_MAX_ELEMENTS,
    diagramSvg,
    modelExtent,
    pictureKind,
    pictureSize,
    pictureSvg,
    svgAtSize,
    svgSize,
    type Rasterize
} from '../src/diagram-picture';
import { EXPORT_CANVAS_PX, setSvgExportContext } from '../src/svg-export-command';
import { DETAIL_ZOOM, NAME_ZOOM, drawsEverything } from '../src/zoom-detail';

const SVG = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="824" height="424" viewBox="-12 -12 824 424"><rect/></svg>\n';

/** A raster that records what it was asked to draw. */
function recordingRaster(): Rasterize & { calls: Array<{ src: string; size: { width: number; height: number } }> } {
    const calls: Array<{ src: string; size: { width: number; height: number } }> = [];
    const raster = (async (src: string, size: { width: number; height: number }) => {
        calls.push({ src, size });
        return 'UE5H';
    }) as Rasterize & { calls: typeof calls };
    raster.calls = calls;
    return raster;
}

/** PNG bytes of a given size: the signature and an IHDR header. */
function pngBytes(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
}

afterEach(() => {
    extracted.svg = undefined;
    extracted.box = { width: 800, height: 400 };
    extracted.onExtract = undefined;
    extracted.within = [];
    setSvgExportContext(undefined);
});

/** A diagram looked at from a view of its own; what is dispatched to it is recorded. */
function shownDiagram(model: object = {}, container?: HTMLElement): Array<{ kind: string; [key: string]: unknown }> {
    const dispatched: Array<{ kind: string; [key: string]: unknown }> = [];
    setSvgExportContext({
        dispatcher: { dispatch: async (action: { kind: string }) => { dispatched.push(action); } } as any,
        root: () => ({ id: 'graph', scroll: { x: 120, y: -40 }, zoom: 0.43, ...model }),
        ...(container ? { container: () => container } : {})
    });
    return dispatched;
}

/** A node of a model, at a place. */
const node = (x: number, y: number, width = 100, height = 40, children: object[] = []) => ({ bounds: { x, y, width, height }, children });

describe('the size of a picture', () => {
    it('is the diagram at 1:1 when nobody asks', () => {
        expect(pictureSize({ width: 824, height: 424 })).toEqual({ width: 824, height: 424 });
    });

    it('is no longer than 2000 px on its longer side when nobody asks', () => {
        expect(pictureSize({ width: 5000, height: 1000 })).toEqual({ width: DEFAULT_MAX_SIDE, height: 400 });
        expect(pictureSize({ width: 1000, height: 4000 })).toEqual({ width: 500, height: DEFAULT_MAX_SIDE });
    });

    it('is the diagram at the scale asked, past 2000 px too', () => {
        expect(pictureSize({ width: 1500, height: 500 }, { scale: 2 })).toEqual({ width: 3000, height: 1000 });
        expect(pictureSize({ width: 800, height: 400 }, { scale: 0.5 })).toEqual({ width: 400, height: 200 });
    });

    it('keeps the proportion when one side is asked', () => {
        expect(pictureSize({ width: 800, height: 400 }, { width: 400 })).toEqual({ width: 400, height: 200 });
        expect(pictureSize({ width: 800, height: 400 }, { height: 100 })).toEqual({ width: 200, height: 100 });
    });

    it('is as asked when both sides are, the scale aside', () => {
        expect(pictureSize({ width: 800, height: 400 }, { width: 300, height: 300, scale: 3 })).toEqual({ width: 300, height: 300 });
    });

    it('is never longer than 8192 px, nor shorter than one', () => {
        expect(pictureSize({ width: 4000, height: 2000 }, { scale: 4 })).toEqual({ width: 8192, height: 4096 });
        expect(pictureSize({ width: 4000, height: 2 }, { width: 100 })).toEqual({ width: 100, height: 1 });
    });
});

describe('the SVG drawn', () => {
    it('says its size', () => {
        expect(svgSize(SVG)).toEqual({ width: 824, height: 424 });
    });

    it('is resized on its root only, its viewBox kept', () => {
        const resized = svgAtSize(SVG, { width: 412, height: 212 });
        expect(resized).toContain('width="412" height="212" viewBox="-12 -12 824 424"');
        expect(resized).toContain('<rect/>');
    });

    it('fails, saying so, before the diagram is drawn', () => {
        expect(() => diagramSvg()).toThrow('The diagram is not drawn yet.');
    });

    it('fails, saying so, when nothing is laid out: an empty frame is no picture', () => {
        extracted.svg = SVG;
        extracted.box = { width: 0, height: 0 };
        expect(() => diagramSvg()).toThrow('Nothing is drawn: the diagram is empty, or its window is not on screen.');
    });
});

describe('the whole diagram', () => {
    it('is drawn before it is copied, what is off screen included, and the view is put back', async () => {
        // sprotty draws what meets the canvas only: a copy of what is drawn
        // now is the part the window shows.
        const dispatched = shownDiagram();
        extracted.svg = SVG;
        const during: Array<{ everything: boolean; dispatched: string[] }> = [];
        extracted.onExtract = () => during.push({ everything: drawsEverything(), dispatched: dispatched.map(action => action.kind) });

        expect(await pictureSvg()).toBe(SVG);
        expect(during).toEqual([{ everything: true, dispatched: ['initializeCanvasBounds', 'fit'] }]);
        expect(dispatched[0]).toEqual({ kind: 'initializeCanvasBounds', newCanvasBounds: { x: 0, y: 0, width: EXPORT_CANVAS_PX, height: EXPORT_CANVAS_PX } });
        expect(dispatched.slice(2).map(action => action.kind)).toEqual(['initializeCanvasBounds', 'viewport']);
        expect(dispatched[3].newViewport).toEqual({ scroll: { x: 120, y: -40 }, zoom: 0.43 });
        expect(drawsEverything()).toBe(false);
    });

    it('puts the view back when there is no diagram to copy, and says so', async () => {
        const dispatched = shownDiagram();
        await expect(pictureSvg()).rejects.toThrow('The diagram is not drawn yet.');
        expect(dispatched.map(action => action.kind)).toEqual(['initializeCanvasBounds', 'fit', 'initializeCanvasBounds', 'viewport']);
        expect(drawsEverything()).toBe(false);
    });

    it('is what a picture is of, and what the SVG exporter answers', async () => {
        const dispatched = shownDiagram();
        extracted.svg = SVG;
        await diagramPng({}, recordingRaster(), undefined);
        await new DiagramSvgExporter().export();
        expect(dispatched.filter(action => action.kind === 'fit')).toHaveLength(2);
    });

    it('is not drawn for a surface that gives its own image', async () => {
        const dispatched = shownDiagram();
        const host = { exportsImage: () => true, exportImage: async () => pngBytes(640, 480) } as any;
        await diagramPng({}, recordingRaster(), host);
        expect(dispatched).toEqual([]);
    });

    it('is copied from the diagram that was redrawn, on a page that holds two', async () => {
        // From review: the last diagram shown was redrawn and the first on
        // the page copied, which had never been.
        const first = document.body.appendChild(document.createElement('div'));
        const second = document.body.appendChild(document.createElement('div'));
        shownDiagram({}, first);
        const dispatched = shownDiagram({}, second);
        extracted.svg = SVG;
        await pictureSvg();
        expect(dispatched.map(action => action.kind)).toContain('fit');
        expect(extracted.within).toEqual([second]);
        first.remove();
        second.remove();
    });
});

describe('what a picture is of', () => {
    const canvas = { width: 1000, height: 600 };
    const small = { box: { x: 0, y: 0, width: 780, height: 100 }, elements: 29 };

    it('is the whole diagram, drawn for it, when the reader sees part of it or sees it from afar', () => {
        // Zoomed in on the left: the right is off screen.
        expect(pictureKind(small, { scroll: { x: 0, y: 0 }, zoom: 3.9, canvas })).toBe('whole');
        // All in the window, from afar: a render budget may leave things out.
        expect(pictureKind(small, { scroll: { x: -100, y: -100 }, zoom: 0.6, canvas })).toBe('whole');
        // Scrolled so that it begins left of the window.
        expect(pictureKind(small, { scroll: { x: 10, y: 0 }, zoom: 1, canvas })).toBe('whole');
        // A model of unknown size, or a view that is not known.
        expect(pictureKind(undefined, undefined)).toBe('whole');
        expect(pictureKind({ elements: 0 }, { scroll: { x: 0, y: 0 }, zoom: 1, canvas })).toBe('whole');
        expect(pictureKind(small, { scroll: { x: 0, y: 0 }, zoom: 1 })).toBe('whole');
    });

    it('is what is drawn already when all of the diagram is in the window at 1:1 or closer', () => {
        expect(pictureKind(small, { scroll: { x: -50, y: -200 }, zoom: 1, canvas })).toBe('in-view');
        expect(pictureKind(small, { scroll: { x: -10, y: -100 }, zoom: 1.2, canvas })).toBe('in-view');
        // The zooms below which text is left out are below 1:1.
        expect(Math.max(NAME_ZOOM, DETAIL_ZOOM)).toBeLessThanOrEqual(1);
    });

    it('is what is drawn now when the whole would be too many elements', () => {
        const view = { scroll: { x: 0, y: 0 }, zoom: 0.2, canvas };
        expect(pictureKind({ ...small, elements: WHOLE_PICTURE_MAX_ELEMENTS }, view)).toBe('whole');
        expect(pictureKind({ ...small, elements: WHOLE_PICTURE_MAX_ELEMENTS + 1 }, view)).toBe('as-drawn');
        // Whatever the zoom: in the window at 1:1 or not, it is copied as it is.
        expect(pictureKind({ ...small, elements: WHOLE_PICTURE_MAX_ELEMENTS + 1 }, { scroll: { x: -50, y: -200 }, zoom: 1, canvas })).toBe('as-drawn');
    });

    it('is the whole diagram however long it is: the part in the window is no picture of it', () => {
        // What is drawn of a long diagram looked at closely is a frame of its
        // size with the edges that cross the window, and little else.
        const view = { scroll: { x: 0, y: 0 }, zoom: 3, canvas };
        expect(pictureKind({ box: { x: 0, y: 0, width: 15000, height: 300 }, elements: 500 }, view)).toBe('whole');
    });

    it('reads the size of a model off what its root holds, and counts its elements at every depth', () => {
        const model = { children: [node(10, 20, 100, 40, [{ children: [{}, {}] }, {}]), node(300, 200), { children: [] }] };
        expect(modelExtent(model)).toEqual({ box: { x: 10, y: 20, width: 390, height: 220 }, elements: 7 });
        expect(modelExtent({ children: [] })).toEqual({ elements: 0 });
        expect(modelExtent(undefined)).toEqual({ elements: 0 });
        // Counted no further than it takes to know there are too many.
        const many = { children: Array.from({ length: 50 }, () => ({ children: Array.from({ length: 200 }, () => ({})) })) };
        expect(modelExtent(many).elements).toBe(WHOLE_PICTURE_MAX_ELEMENTS + 1);
        expect(modelExtent(many, 10).elements).toBe(10);
    });

    it('leaves the view alone for a diagram that is all in the window', async () => {
        const dispatched = shownDiagram({ scroll: { x: -50, y: -50 }, zoom: 1, canvasBounds: canvas, children: [node(0, 0), node(300, 100)] });
        extracted.svg = SVG;
        const during: boolean[] = [];
        extracted.onExtract = () => during.push(drawsEverything());
        expect(await pictureSvg()).toBe(SVG);
        expect(dispatched).toEqual([]);
        expect(during).toEqual([false]);
    });

    it('leaves the view alone, and the render budget on, for a diagram of thousands of elements', async () => {
        const children = Array.from({ length: 50 }, (_, i) => node(i * 200, 0, 100, 40, Array.from({ length: 100 }, () => ({}))));
        const dispatched = shownDiagram({ scroll: { x: 4000, y: 0 }, zoom: 2, canvasBounds: canvas, children });
        extracted.svg = SVG;
        const during: boolean[] = [];
        extracted.onExtract = () => during.push(drawsEverything());
        await diagramPng({}, recordingRaster(), undefined);
        await new DiagramSvgExporter().export();
        expect(dispatched).toEqual([]);
        expect(during).toEqual([false, false]);
    });

    it('waits for an export that is drawing, so as not to copy its grown canvas', async () => {
        const dispatched = shownDiagram();
        extracted.svg = SVG;
        const order: string[] = [];
        extracted.onExtract = () => order.push(dispatched.some(action => action.kind === 'viewport') ? 'after the view was put back' : 'while drawing');
        const whole = pictureSvg();
        shownDiagram({ scroll: { x: -50, y: -50 }, zoom: 1, canvasBounds: canvas, children: [node(0, 0)] });
        const inView = pictureSvg();
        await Promise.all([whole, inView]);
        expect(order).toEqual(['while drawing', 'after the view was put back']);
    });
});

describe('a picture of the diagram', () => {
    it('rasters the drawn SVG from a data: URL, at the size worked out', async () => {
        extracted.svg = SVG;
        const raster = recordingRaster();
        const picture = await diagramPng({ width: 412 }, raster, undefined);
        expect(picture).toEqual({ data: 'UE5H', width: 412, height: 212 });
        expect(raster.calls).toHaveLength(1);
        expect(raster.calls[0].src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
        expect(decodeURIComponent(raster.calls[0].src.split(',').slice(1).join(','))).toContain('width="412" height="212"');
    });

    it("is the surface's own image, as it came, when a surface offers one and nobody asks a size", async () => {
        const raster = recordingRaster();
        const host = { exportsImage: () => true, exportImage: async () => pngBytes(640, 480) } as any;
        const picture = await diagramPng({}, raster, host);
        expect(picture.width).toBe(640);
        expect(picture.height).toBe(480);
        expect(atob(picture.data).charCodeAt(1)).toBe(0x50);
        expect(raster.calls).toHaveLength(0);
    });

    it("is the surface's image brought down to 2000 px on its longer side when nobody asks a size", async () => {
        const raster = recordingRaster();
        const host = { exportsImage: () => true, exportImage: async () => pngBytes(6000, 4000) } as any;
        const picture = await diagramPng({}, raster, host);
        expect(picture).toEqual({ data: 'UE5H', width: 2000, height: 1333 });
        expect(raster.calls).toHaveLength(1);
        expect(raster.calls[0].src.startsWith('data:image/png;base64,')).toBe(true);
    });

    it("is the surface's image redrawn at the size asked", async () => {
        const raster = recordingRaster();
        const host = { exportsImage: () => true, exportImage: async () => pngBytes(640, 480) } as any;
        const picture = await diagramPng({ scale: 0.5 }, raster, host);
        expect(picture).toEqual({ data: 'UE5H', width: 320, height: 240 });
        expect(raster.calls[0].src.startsWith('data:image/png;base64,')).toBe(true);
    });

    it('fails when the surface gives no PNG', async () => {
        const host = { exportsImage: () => true, exportImage: async () => new Uint8Array([1, 2, 3]) } as any;
        await expect(diagramPng({}, recordingRaster(), host)).rejects.toThrow('The surface gave no PNG image.');
    });
});

describe('the exporters GLSP asks', () => {
    it('answer the SVG drawn, as text', async () => {
        extracted.svg = SVG;
        const exporter = new DiagramSvgExporter();
        expect([exporter.format, exporter.encoding, exporter.mimeType]).toEqual(['svg', 'text', 'image/svg+xml']);
        expect(await exporter.export()).toBe(SVG);
    });

    it('answer a PNG, base64, read from the sizes asked and nothing else', async () => {
        const exporter = new DiagramPngExporter();
        expect([exporter.format, exporter.encoding, exporter.mimeType]).toEqual(['png', 'base64', 'image/png']);
        const asked: unknown[] = [];
        (exporter as any).draw = async (size: unknown) => {
            asked.push(size);
            return { data: 'UE5H', width: 1, height: 1 };
        };
        expect(await exporter.export(undefined, { width: 100, background: 'white', scale: Number.NaN } as any)).toBe('UE5H');
        expect(await exporter.export(undefined, { scale: 2 } as any)).toBe('UE5H');
        expect(asked).toEqual([
            { width: 100, height: undefined, scale: undefined },
            { width: undefined, height: undefined, scale: 2 }
        ]);
    });
});
