/**
 * A picture of the diagram.
 *
 * Two readers ask for one. The agent asks through the diagram's MCP tools
 * (`diagram-png`, `diagram-svg`): the GLSP server sends the client a
 * `RequestExportAction`, and the exporters below answer it. The person asks
 * from the chat, to attach the picture to a message (chat-panel-integrated.ts).
 * Both get the whole diagram, as the full-detail export saves it
 * (svg-export.ts, svg-export-command.ts): the rendered SVG with its computed
 * styles, at 1:1, with all its text, what is off screen drawn for it first;
 * or the surface's own image, where a surface is mounted and offers one.
 *
 * The whole diagram, where drawing all of it can be afforded ({@link
 * pictureKind}). A diagram of more elements than {@link
 * WHOLE_PICTURE_MAX_ELEMENTS} is pictured from what is drawn of it now, which
 * is what every picture was of before.
 *
 * GLSP's own exporters draw a hidden copy of the model instead, and load it
 * into an image through a `blob:` URL, which the webview's policy refuses: the
 * agent's every call failed. Here the SVG is loaded through a `data:` URL,
 * which the policy allows.
 */
import { injectable } from 'inversify';
import type { DiagramExporter, PngExportOptions } from '@eclipse-glsp/client';
import { extractSvg, renderedDiagram } from './svg-export';
import { mountedSurfaceHost, type DiagramSurfaceHost } from './diagram-surface-host';
import {
    PNG_SIGNATURE,
    bytesToBase64,
    diagramLabel,
    drawingEverything,
    shownDiagram,
    whenNotDrawing,
    type SvgExportContext
} from './svg-export-command';

/**
 * The longer side of a picture nobody gave a size: the diagram at 1:1, scaled
 * down to this. A vision model reads at most about this much (larger is shrunk
 * before it is read), and a picture of a large diagram at 1:1 is megabytes on
 * its way through the server.
 */
export const DEFAULT_MAX_SIDE = 2000;

/** The largest side asked for: what the MCP tool's schema allows. */
export const MAX_SIDE = 8192;

/** What a picture may be asked to be: a size, or a scale of the diagram's own. */
export interface PictureSize {
    width?: number;
    height?: number;
    /** A multiple of the diagram's size at 1:1; ignored when a width or height is given. */
    scale?: number;
}

export interface DiagramPicture {
    /** The PNG, base64. */
    data: string;
    width: number;
    height: number;
}

/**
 * The size to draw a picture of `natural` at: both sides given, as given; one,
 * the other kept in proportion; none, the diagram at `scale` (1:1 by default),
 * and with neither size nor scale, no side longer than {@link DEFAULT_MAX_SIDE}.
 * No side is longer than {@link MAX_SIDE}, nor shorter than one pixel.
 */
export function pictureSize(natural: { width: number; height: number }, asked: PictureSize = {}): { width: number; height: number } {
    const w = Math.max(1, natural.width);
    const h = Math.max(1, natural.height);
    let width: number;
    let height: number;
    if (asked.width !== undefined && asked.height !== undefined) {
        [width, height] = [asked.width, asked.height];
    } else if (asked.width !== undefined) {
        [width, height] = [asked.width, (asked.width * h) / w];
    } else if (asked.height !== undefined) {
        [width, height] = [(asked.height * w) / h, asked.height];
    } else {
        const scale = asked.scale ?? 1;
        [width, height] = [w * scale, h * scale];
        const longer = Math.max(width, height);
        if (asked.scale === undefined && longer > DEFAULT_MAX_SIDE) {
            [width, height] = [(width * DEFAULT_MAX_SIDE) / longer, (height * DEFAULT_MAX_SIDE) / longer];
        }
    }
    const longer = Math.max(width, height);
    if (longer > MAX_SIDE) {
        [width, height] = [(width * MAX_SIDE) / longer, (height * MAX_SIDE) / longer];
    }
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

/**
 * What is drawn of the diagram now, as an SVG document; it fails, saying why,
 * when there is none. A window the browser does not draw (minimized, or
 * nowhere on a screen) lays nothing out: its diagram measures nothing, and
 * its picture would be an empty frame.
 *
 * sprotty draws what meets the canvas only, so this is the part on screen
 * (and within a product's render budget). {@link pictureSvg} is the picture
 * of the diagram. The diagram is looked for `within` the element of one, for
 * a page that holds two; the first on the page by default.
 */
export function diagramSvg(within: ParentNode = document): string {
    const rendered = renderedDiagram(within);
    if (!rendered) {
        throw new Error('The diagram is not drawn yet.');
    }
    const box = rendered.graph.getBBox();
    if (!(box.width > 0) || !(box.height > 0)) {
        throw new Error('Nothing is drawn: the diagram is empty, or its window is not on screen.');
    }
    const extracted = extractSvg(rendered.graph, diagramLabel());
    if (!extracted) {
        throw new Error('The diagram is not drawn yet.');
    }
    return extracted.svg;
}

/**
 * The most elements of a model (its nodes, ports, labels and edges, at every
 * depth) a whole picture is drawn of. Drawing them all lifts the render
 * budget, the copy reads the computed style of each, and the page does
 * nothing else meanwhile, its canvas empty. Measured in a product on three
 * designs: 0.3 s for 300 elements, 0.6 to 0.9 s for 1000, and 2.1 to 2.8 s
 * for 3600. An agent may ask for a picture several times a turn, at moments
 * the reader does not choose, so the bound is where that passes a second or
 * so. The export a reader starts has no such bound.
 */
export const WHOLE_PICTURE_MAX_ELEMENTS = 1500;

/** What a picture is of, and why. */
export type PictureKind =
    /** The whole diagram, drawn for the picture first: the reader sees part of it, or sees it from afar. */
    | 'whole'
    /** The whole diagram, which is what is drawn now: all of it is in the window, at 1:1 or closer. */
    | 'in-view'
    /**
     * What is drawn now: the whole would be too many elements. It is the
     * part in the window with the edges that cross it, in a frame the size
     * of the diagram, since an edge is drawn whole. Not a cut to the window.
     */
    | 'as-drawn';

/** A model's element, as far as a picture reads it. */
interface Pictured {
    bounds?: { x: number; y: number; width: number; height: number };
    children?: readonly Pictured[];
}

/** The size of a model: the box around what its root holds, and how many elements it has (counted to `upTo`). */
export function modelExtent(root: Pictured | undefined, upTo = WHOLE_PICTURE_MAX_ELEMENTS + 1): { box?: { x: number; y: number; width: number; height: number }; elements: number } {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const child of root?.children ?? []) {
        const bounds = child.bounds;
        if (bounds && bounds.width > 0 && bounds.height > 0) {
            left = Math.min(left, bounds.x);
            top = Math.min(top, bounds.y);
            right = Math.max(right, bounds.x + bounds.width);
            bottom = Math.max(bottom, bounds.y + bounds.height);
        }
    }
    let elements = 0;
    const pending = [...(root?.children ?? [])];
    while (pending.length > 0 && elements < upTo) {
        const element = pending.pop()!;
        elements++;
        if (element.children?.length) {
            pending.push(...element.children);
        }
    }
    return { ...(right > left ? { box: { x: left, y: top, width: right - left, height: bottom - top } } : {}), elements };
}

/**
 * What a picture of a diagram is of ({@link PictureKind}).
 *
 * - `extent`: the size of its model ({@link modelExtent}); unknown, the
 *   whole diagram is drawn, as an export would.
 * - `view`: where the reader looks, and the canvas it is drawn on.
 *
 * A render budget leaves things out from afar only: at 1:1 or closer what is
 * in the window is drawn in full, and with all of the diagram in the window
 * there is nothing to draw for the picture. That spares the reader the moment
 * the canvas is empty while everything is drawn and copied.
 */
export function pictureKind(
    extent: { box?: { x: number; y: number; width: number; height: number }; elements: number } | undefined,
    view: { scroll?: { x: number; y: number }; zoom?: number; canvas?: { width: number; height: number } } | undefined
): PictureKind {
    if (!extent) {
        return 'whole';
    }
    if (extent.elements > WHOLE_PICTURE_MAX_ELEMENTS) {
        return 'as-drawn';
    }
    const box = extent.box;
    const { scroll, zoom, canvas } = view ?? {};
    if (box && scroll && canvas && typeof zoom === 'number' && zoom >= 1) {
        const x = (box.x - scroll.x) * zoom;
        const y = (box.y - scroll.y) * zoom;
        if (x >= 0 && y >= 0 && x + box.width * zoom <= canvas.width && y + box.height * zoom <= canvas.height) {
            return 'in-view';
        }
    }
    return 'whole';
}

/** The model of a diagram, as far as a picture reads it. */
function modelOf(diagram: SvgExportContext | undefined): (Pictured & { scroll?: { x: number; y: number }; zoom?: number; canvasBounds?: { width: number; height: number } }) | undefined {
    try {
        return diagram?.root() as ReturnType<typeof modelOf>;
    } catch {
        return undefined;
    }
}

/**
 * The picture of the diagram, as an SVG document: the whole diagram, with
 * what is off screen drawn for it first and the view the reader had put back
 * (`drawingEverything`, as the full-detail export does), or what is drawn
 * now where the whole would be too much ({@link pictureKind}). A reader who
 * asks for a picture of the diagram, and an agent the more so, means the
 * diagram and not the part the window shows of it.
 *
 * One diagram is both redrawn and copied: the last one shown, on a page that
 * holds two.
 */
export function pictureSvg(): Promise<string> {
    const diagram = shownDiagram();
    const within = diagram?.container?.() ?? document;
    const copy = (): string => diagramSvg(within);
    const model = modelOf(diagram);
    const kind = pictureKind(model ? modelExtent(model) : undefined, model ? { scroll: model.scroll, zoom: model.zoom, canvas: model.canvasBounds } : undefined);
    return kind === 'whole' ? drawingEverything(copy, diagram) : whenNotDrawing(copy);
}

/** The size an SVG document says it is (its root's width and height). */
export function svgSize(svg: string): { width: number; height: number } {
    const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
    const width = Number(/\swidth="([\d.]+)"/.exec(root)?.[1]);
    const height = Number(/\sheight="([\d.]+)"/.exec(root)?.[1]);
    if (!(width > 0) || !(height > 0)) {
        throw new Error('The drawn diagram has no size.');
    }
    return { width, height };
}

/** `svg` with its root drawn at `size`: its viewBox keeps what it shows. */
export function svgAtSize(svg: string, size: { width: number; height: number }): string {
    return svg.replace(/<svg\b[^>]*>/, root =>
        root.replace(/\swidth="[^"]*"/, ` width="${size.width}"`).replace(/\sheight="[^"]*"/, ` height="${size.height}"`)
    );
}

/** Draws an image (a `data:` URL) at a size, and answers the PNG, base64. */
export type Rasterize = (src: string, size: { width: number; height: number }) => Promise<string>;

/** Load `src` into an image and draw it on a canvas of `size`: the browser's own raster. */
export const rasterizeInTheBrowser: Rasterize = async (src, size) => {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('The diagram could not be drawn as an image.'));
        image.src = src;
    });
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) {
        throw new Error('No canvas to draw the diagram on.');
    }
    context.drawImage(image, 0, 0, size.width, size.height);
    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
};

/** The width and height a PNG says it is, in its header. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * A picture of the diagram, as a PNG: the surface's image where a surface
 * offers one, else the SVG of the diagram ({@link pictureSvg}), rastered. Of
 * the size asked (see {@link pictureSize}); a surface's image nobody gave a
 * size is as it came, unless it is longer than {@link DEFAULT_MAX_SIDE}.
 */
export async function diagramPng(
    asked: PictureSize = {},
    rasterize: Rasterize = rasterizeInTheBrowser,
    host: DiagramSurfaceHost | undefined = mountedSurfaceHost()
): Promise<DiagramPicture> {
    if (host?.exportsImage()) {
        const bytes = await host.exportImage();
        if (!bytes || bytes.length < 24 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)) {
            throw new Error('The surface gave no PNG image.');
        }
        const natural = pngSize(bytes);
        const data = bytesToBase64(bytes);
        const size = pictureSize(natural, asked);
        if (size.width === natural.width && size.height === natural.height) {
            return { data, ...natural };
        }
        return { data: await rasterize(`data:image/png;base64,${data}`, size), ...size };
    }
    const svg = await pictureSvg();
    const size = pictureSize(svgSize(svg), asked);
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgAtSize(svg, size))}`;
    return { data: await rasterize(src, size), ...size };
}

/** A size in the options of a request, when it is one. */
function sizeOf(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The PNG an MCP `diagram-png` call asks for, through GLSP's export: in place
 * of GLSP's default exporter (base.module.ts). The model GLSP hands over is the
 * hidden copy; the picture is of the diagram the reader has, all of it
 * ({@link pictureSvg}).
 */
@injectable()
export class DiagramPngExporter implements DiagramExporter<PngExportOptions & { scale?: number }> {
    readonly format = 'png';
    readonly mimeType = 'image/png';
    readonly encoding = 'base64';

    /** Draws the picture; a test stands one in. */
    protected draw: (asked: PictureSize) => Promise<DiagramPicture> = asked => diagramPng(asked);

    async export(_root: unknown, options: PngExportOptions & { scale?: number } = {}): Promise<string> {
        const picture = await this.draw({ width: sizeOf(options.width), height: sizeOf(options.height), scale: sizeOf(options.scale) });
        return picture.data;
    }
}

/** The SVG an MCP `diagram-svg` call asks for: the diagram as the full-detail export saves it ({@link pictureSvg}). */
@injectable()
export class DiagramSvgExporter implements DiagramExporter {
    readonly format = 'svg';
    readonly mimeType = 'image/svg+xml';
    readonly encoding = 'text';

    async export(): Promise<string> {
        return pictureSvg();
    }
}
