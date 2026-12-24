/**
 * A picture in a node's body: the rule of its room, which nodes keep one,
 * what the server finds at a picture's path, and that a run's picture moves
 * nothing.
 *
 * The rule is shared `node-picture.ts` (`NodePictureRule`, `pictureScale`,
 * `pictureBox`, `fitPicture`, `pictureNodeSize`): the owner may change the
 * cap, the room of a picture not known yet, or what a video shows, and each
 * is held here by name.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GEdge, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import {
    fitPicture,
    isAnotherMachinesPath,
    networkShareOf,
    NODE_PICTURES_VIEW_OPTION,
    NodePictureRule,
    pictureBox,
    pictureNodeSize,
    pictureScale,
    sniffPicture,
    WorkflowDiagramMetadata,
    type NodePictureFacts,
    type NodePictureRoom,
    type NodePictureSpec
} from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { picturePathsOf, picturePlanOf, resolvePicturePath, type PictureOptions } from '../src/model/node-pictures';
import { __forgetPictureFacts, applyNodePictures, pictureFactsOf, type PictureFileSystem } from '../src/server/node-picture-facts';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const tempDirs: string[] = [];
afterEach(async () => {
    __forgetPictureFacts();
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'node-pictures-'));
    tempDirs.push(dir);
    return dir;
}

// ── The first bytes of each kind, as a file starts ──────────────────────────

const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le16 = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff];
const le24 = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff];

export function pngHeader(width: number, height: number): Uint8Array {
    return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(width), ...u32(height), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
}
function gifHeader(width: number, height: number): Uint8Array {
    return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...le16(width), ...le16(height), 0, 0, 0]);
}
function jpegHeader(width: number, height: number): Uint8Array {
    // SOI, an APP0 of 16 bytes, a DQT of 4, then SOF0.
    return new Uint8Array([
        0xff, 0xd8,
        0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
        0xff, 0xdb, 0x00, 0x04, 0x00, 0x00,
        0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0
    ]);
}
function webpLossy(width: number, height: number): Uint8Array {
    return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height), 0, 0]);
}
function webpLossless(width: number, height: number): Uint8Array {
    const w = width - 1;
    const h = height - 1;
    return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0, 0x2f,
        w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x03) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f, 0, 0, 0, 0, 0]);
}
function webpExtended(width: number, height: number): Uint8Array {
    return new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 0, 0, 0, 0, 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1), 0, 0]);
}
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

// ── The rule ─────────────────────────────────────────────────────────────────

/** A node with a header and one row of ports over its picture, nothing under it but the padding. */
const ABOVE = 24 + 26;
const BELOW = NodePictureRule.PADDING_PX;

function nodeOf(picture: { width: number; height: number }, scale: number): { width: number; height: number } {
    const fitted = fitPicture(pictureBox(scale, ABOVE, BELOW), picture);
    const { width, height } = pictureNodeSize(fitted, ABOVE, BELOW, NodePictureRule.NORMAL_NODE_WIDTH_PX);
    return { width, height };
}

describe('the cap (NodePictureRule, pictureScale): k normal node widths on each side', () => {
    it('is counted in normal node widths of 140, 2 by default, 1.5 to 3', () => {
        expect(NodePictureRule.NORMAL_NODE_WIDTH_PX).toBe(140);
        expect(NodePictureRule.DEFAULT_SCALE).toBe(2);
        expect([NodePictureRule.MIN_SCALE, NodePictureRule.MAX_SCALE]).toEqual([1.5, 3]);
    });

    it('clamps a k outside 1.5 to 3, and takes the default for one that is not a number', () => {
        expect(pictureScale(1)).toBe(1.5);
        expect(pictureScale(0)).toBe(1.5);
        expect(pictureScale(5)).toBe(3);
        expect(pictureScale(2.5)).toBe(2.5);
        expect(pictureScale(undefined)).toBe(2);
        expect(pictureScale(Number.NaN)).toBe(2);
        expect(pictureScale('3')).toBe(2);
    });

    it('gives the table of the design: 1:1, 16:9 and 9:16 at k 2 and 3', () => {
        const square = { width: 1024, height: 1024 };
        const wide = { width: 1920, height: 1080 };
        const tall = { width: 1080, height: 1920 };
        expect(nodeOf(square, 2)).toEqual({ width: 236, height: 280 });
        expect(nodeOf(wide, 2)).toEqual({ width: 280, height: 207 });
        expect(nodeOf(tall, 2)).toEqual({ width: 140, height: 280 });
        expect(nodeOf(square, 3)).toEqual({ width: 376, height: 420 });
        expect(nodeOf(wide, 3)).toEqual({ width: 420, height: 286 });
        expect(nodeOf(tall, 3)).toEqual({ width: 217, height: 420 });
        // Never past k normal widths on either side.
        for (const picture of [square, wide, tall]) {
            for (const k of [2, 3]) {
                const node = nodeOf(picture, k);
                expect(node.width).toBeLessThanOrEqual(k * 140);
                expect(node.height).toBeLessThanOrEqual(k * 140);
            }
        }
    });

    it('keeps the aspect, and never scales a picture smaller than the cap up', () => {
        expect(fitPicture(pictureBox(2, ABOVE, BELOW), { width: 64, height: 48 })).toEqual({ width: 64, height: 48 });
        expect(nodeOf({ width: 64, height: 48 }, 3)).toEqual({ width: 140, height: ABOVE + 48 + BELOW });
    });

    it('keeps the room of a picture not known yet at 1:1 (NodePictureRule.EMPTY_ASPECT), filling the cap', () => {
        expect(NodePictureRule.EMPTY_ASPECT).toBe(1);
        expect(fitPicture(pictureBox(2, ABOVE, BELOW))).toEqual({ width: 224, height: 224 });
        expect(fitPicture(pictureBox(3, ABOVE, BELOW))).toEqual({ width: 364, height: 364 });
    });
});

describe('the first bytes of a file (sniffPicture)', () => {
    it('say the kind and the size of the four kinds a node draws', () => {
        expect(sniffPicture(pngHeader(1920, 1080))).toEqual({ format: 'png', width: 1920, height: 1080 });
        expect(sniffPicture(jpegHeader(640, 480))).toEqual({ format: 'jpeg', width: 640, height: 480 });
        expect(sniffPicture(gifHeader(320, 200))).toEqual({ format: 'gif', width: 320, height: 200 });
        expect(sniffPicture(webpLossy(800, 600))).toEqual({ format: 'webp', width: 800, height: 600 });
        expect(sniffPicture(webpLossless(1000, 3000))).toEqual({ format: 'webp', width: 1000, height: 3000 });
        expect(sniffPicture(webpExtended(4096, 2160))).toEqual({ format: 'webp', width: 4096, height: 2160 });
    });

    it('say a video is one, and anything else nothing: an SVG, a header cut short, a JPEG with no frame', () => {
        expect(sniffPicture(MP4)).toEqual({ format: 'video' });
        expect(sniffPicture(SVG)).toBeUndefined();
        expect(sniffPicture(pngHeader(10, 10).subarray(0, 20))).toBeUndefined();
        expect(sniffPicture(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeUndefined();
        expect(sniffPicture(new TextEncoder().encode('hello, this is text'))).toBeUndefined();
    });
});

// ── Which nodes keep a room, and how large ──────────────────────────────────

const FAMILIES = [
    { annotation: 'holder', color: '#4fa97a' },
    { annotation: 'display', color: '#49a6b8' }
];
const SPECS: NodePictureSpec[] = [
    { family: 'holder', from: 'argument', argument: { annotation: 'display', name: 'file' } },
    { family: 'display', from: 'inputs', portTypes: ['.png'], scale: 3 }
];

/** holder -> paint -> display, and an untyped display beside. */
function documentOf(file = '"pictures/photo.png"'): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: [
                {
                    id: 'n:holder', kind: 'task', label: 'photo', type: 'Photo', scope: 'root',
                    ports: [{ id: 'p:holder:out', name: 'out', direction: 'out', type: 'File' }],
                    meta: { definitionAnnotations: [{ name: 'holder' }, { name: 'display', arguments: [{ name: 'file', value: file }] }] }
                },
                {
                    id: 'n:paint', kind: 'task', label: 'paint', type: 'Paint', scope: 'root',
                    ports: [
                        { id: 'p:paint:in', name: 'image', direction: 'in', type: 'File' },
                        { id: 'p:paint:out', name: 'image', direction: 'out', type: 'File(ext=".png")' }
                    ]
                },
                {
                    id: 'n:shown', kind: 'task', label: 'shown', type: 'Shown', scope: 'root',
                    ports: [{ id: 'p:shown:in', name: 'In', direction: 'in', type: 'File' }],
                    meta: { definitionAnnotations: [{ name: 'display' }] }
                },
                {
                    id: 'n:report', kind: 'task', label: 'report', type: 'Report', scope: 'root',
                    ports: [{ id: 'p:report:in', name: 'In', direction: 'in', type: 'File(ext=".html")' }],
                    meta: { definitionAnnotations: [{ name: 'display' }] }
                }
            ],
            edges: [
                { id: 'e1', from: 'p:holder:out', to: 'p:paint:in', scope: 'root' },
                { id: 'e2', from: 'p:paint:out', to: 'p:shown:in', scope: 'root' }
            ],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
}

function nodesOf(graph: any): Map<string, any> {
    const out = new Map<string, any>();
    const visit = (element: any): void => {
        if (element?.args?.[WorkflowDiagramMetadata.ENTITY_NAME]) {
            out.set(element.args[WorkflowDiagramMetadata.ENTITY_NAME], element);
        }
        for (const child of element?.children ?? []) {
            visit(child);
        }
    };
    visit(graph);
    return out;
}

const OPTIONS = (sizes?: Map<string, { width: number; height: number }>): PictureOptions => ({
    specs: SPECS,
    families: FAMILIES,
    base: '/work',
    ...(sizes ? { sizes } : {})
});

describe('the transform of a graph', () => {
    it('is the same, byte for byte, for a product that says nothing of pictures', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const before = JSON.stringify(source.transform(documentOf()));
        // No spec and no producer asking: the storage gives the transform nothing.
        expect(JSON.stringify(source.transform(documentOf(), {}))).toBe(before);
        // Even told of pictures, with no spec, no node is touched.
        expect(JSON.stringify(source.transform(documentOf(), { pictures: { specs: [], families: FAMILIES, base: '/work' } }))).toBe(before);
    });

    it('gives a node whose definition names a picture the room of that picture, its file resolved under the folder', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const sizes = new Map([['/work/pictures/photo.png', { width: 1920, height: 1080 }]]);
        const nodes = nodesOf(source.transform(documentOf(), { pictures: OPTIONS(sizes) }).graph);
        const holder = nodes.get('photo');
        const room = holder.args[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        expect(room.path).toBe('/work/pictures/photo.png');
        expect({ width: room.width, height: room.height }).toEqual({ width: 268, height: 151 });
        // Its type line is under it, as on any node.
        expect(holder.size).toEqual({ width: 280, height: 207 + 14 });
    });

    it('keeps the 1:1 room at the cap for a node whose picture a run will make, when what it is given is a picture', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const plain = nodesOf(source.transform(documentOf()).graph);
        const nodes = nodesOf(source.transform(documentOf(), { pictures: OPTIONS() }).graph);
        const shown = nodes.get('shown');
        const room = shown.args[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        expect(room.inputs).toEqual(['In']);
        expect({ width: room.width, height: room.height }).toEqual({ width: 364, height: 364 });
        expect(shown.size).toEqual({ width: 376, height: 420 + 14 });
        // Given an HTML report, no room: drawn as before.
        expect(nodes.get('report').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        expect(nodes.get('report').size).toEqual(plain.get('report').size);
        // A node of no picture family is as it was.
        expect(nodes.get('paint').size).toEqual(plain.get('paint').size);
    });

    it('reads the producer first: `meta.picture: false` keeps none, an object asks for one at its aspect', () => {
        const doc = documentOf();
        (doc.graph.nodes[0] as any).meta.picture = false;
        (doc.graph.nodes[1] as any).meta = { picture: { aspect: 16 / 9, alt: 'the painted photo' } };
        const nodes = nodesOf(new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES })
            .transform(doc, { pictures: OPTIONS() }).graph);
        expect(nodes.get('photo').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        const room = nodes.get('paint').args[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        expect({ width: room.width, height: room.height, alt: room.alt }).toEqual({ width: 268, height: 151, alt: 'the painted photo' });
        // Its picture is the token on its input.
        expect(room.inputs).toEqual(['image']);
    });

    it('never reads a URL a node names: it stays as written, for the facts to say it cannot be shown', () => {
        const plan = picturePlanOf(documentOf('"https://example.org/a.png"').graph.nodes[0] as any, OPTIONS());
        expect(plan?.path).toBe('https://example.org/a.png');
    });
});

// ── What is at a path ───────────────────────────────────────────────────────

describe('what the server finds at a picture path (pictureFactsOf)', () => {
    it('a PNG, a JPEG, a WebP: to draw, with their size; a GIF: animated, drawn at its first frame', async () => {
        const dir = await tempDir();
        const cases: Array<[string, Uint8Array, NodePictureFacts['state']]> = [
            ['a.png', pngHeader(512, 512), 'image'],
            ['a.jpg', jpegHeader(640, 480), 'image'],
            ['a.webp', webpLossy(800, 600), 'image'],
            ['a.gif', gifHeader(100, 50), 'animated']
        ];
        for (const [name, bytes, state] of cases) {
            await fs.writeFile(path.join(dir, name), bytes);
            const facts = await pictureFactsOf(path.join(dir, name));
            expect(facts.state, name).toBe(state);
            expect(facts.width && facts.height, name).toBeTruthy();
        }
    });

    it('a video: its placeholder; an SVG, a text, a folder: not a picture; no file: missing', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'clip.mp4'), MP4);
        await fs.writeFile(path.join(dir, 'drawing.svg'), SVG);
        await fs.writeFile(path.join(dir, 'notes.png'), 'not a png at all');
        expect((await pictureFactsOf(path.join(dir, 'clip.mp4'))).state).toBe('video');
        expect((await pictureFactsOf(path.join(dir, 'drawing.svg'))).state).toBe('unsupported');
        expect((await pictureFactsOf(path.join(dir, 'notes.png'))).state).toBe('unsupported');
        expect((await pictureFactsOf(dir)).state).toBe('unsupported');
        expect((await pictureFactsOf(path.join(dir, 'gone.png'))).state).toBe('missing');
    });

    it('a URL or a relative path: not a picture, and nothing is read', async () => {
        const untouchable: PictureFileSystem = {
            stat: () => { throw new Error('read'); },
            head: () => { throw new Error('read'); }
        };
        expect((await pictureFactsOf('https://example.org/a.png', untouchable)).state).toBe('unsupported');
        expect((await pictureFactsOf('data:image/png;base64,AAAA', untouchable)).state).toBe('unsupported');
        expect((await pictureFactsOf('relative/a.png', untouchable)).state).toBe('unsupported');
    });

    it('over the byte limit: too large, and not read; over the side limit: too large, with its size', async () => {
        let read = false;
        const huge: PictureFileSystem = {
            stat: async () => ({ isFile: () => true, size: NodePictureRule.MAX_BYTES + 1, mtimeMs: 1 }),
            head: async () => { read = true; return pngHeader(10, 10); }
        };
        expect((await pictureFactsOf('/big.png', huge)).state).toBe('too-large');
        expect(read).toBe(false);
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'wide.png'), pngHeader(NodePictureRule.MAX_SIDE_PX + 1, 10));
        const facts = await pictureFactsOf(path.join(dir, 'wide.png'));
        expect(facts).toMatchObject({ state: 'too-large', width: 8193, height: 10 });
        await fs.writeFile(path.join(dir, 'edge.png'), pngHeader(8192, 8192));
        expect((await pictureFactsOf(path.join(dir, 'edge.png'))).state).toBe('image');
    });

    it('reads a file once while it stays as it was', async () => {
        let heads = 0;
        const io: PictureFileSystem = {
            stat: async () => ({ isFile: () => true, size: 33, mtimeMs: 7 }),
            head: async () => { heads++; return pngHeader(4, 4); }
        };
        await pictureFactsOf('/same.png', io);
        await pictureFactsOf('/same.png', io);
        expect(heads).toBe(1);
    });
});

// ── A run's picture on the model ────────────────────────────────────────────

/** A node with a picture room fed by one edge, positioned and sized. */
function pictureModel(token?: string): { root: GModelRoot; node: GNode } {
    const root = new GModelRoot();
    root.id = 'root';
    const node = new GNode();
    node.id = 'shown';
    node.position = { x: 300, y: 40 };
    node.size = { width: 376, height: 434 };
    node.args = { [WorkflowDiagramMetadata.PICTURE_ROOM]: { x: 6, y: 50, width: 364, height: 364, inputs: ['In'] } as any };
    const port = new GPort();
    port.id = 'shown_port_In';
    port.args = { [WorkflowDiagramMetadata.PORT_NAME]: 'In', [WorkflowDiagramMetadata.PORT_DIRECTION]: 'input' };
    node.children = [port];
    const edge = new GEdge();
    edge.id = 'e';
    edge.sourceId = 'paint_port_image';
    edge.targetId = 'shown_port_In';
    edge.args = token ? { [WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]: token } : {};
    root.children = [node, edge];
    return { root, node };
}

describe('the picture of a run on the model (applyNodePictures)', () => {
    it('is the file the token on the edge into the node names; with none, no picture yet', async () => {
        const dir = await tempDir();
        const file = path.join(dir, 'out.png');
        await fs.writeFile(file, pngHeader(1024, 1024));
        const reached = pictureModel(file);
        expect(await applyNodePictures(reached.root as any, dir)).toEqual([file]);
        expect((reached.node.args as any)[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'image', path: file, width: 1024 });

        const waiting = pictureModel();
        expect(await applyNodePictures(waiting.root as any, dir)).toEqual([]);
        expect((waiting.node.args as any)[WorkflowDiagramMetadata.PICTURE]).toEqual({ state: 'none' });
    });

    it('resolves a relative token under the folder, and a file: URI to its path', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'rel.png'), pngHeader(8, 8));
        const relative = pictureModel('rel.png');
        expect(await applyNodePictures(relative.root as any, dir)).toEqual([path.join(dir, 'rel.png')]);
        const uri = pictureModel(`file://${path.join(dir, 'rel.png')}`);
        expect(await applyNodePictures(uri.root as any, dir)).toEqual([path.join(dir, 'rel.png')]);
    });

    it('changes no size and no place: a run draws into the room the node already has', async () => {
        const dir = await tempDir();
        const file = path.join(dir, 'wide.png');
        await fs.writeFile(file, pngHeader(1920, 1080));
        const { root, node } = pictureModel(file);
        const before = { position: { ...node.position }, size: { ...node.size }, room: { ...(node.args as any)[WorkflowDiagramMetadata.PICTURE_ROOM] } };
        await applyNodePictures(root as any, dir);
        expect({ position: node.position, size: node.size, room: (node.args as any)[WorkflowDiagramMetadata.PICTURE_ROOM] }).toEqual(before);
    });

    it('publishes only the pictures a node draws: not a video, a missing file or a URL', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'clip.mp4'), MP4);
        for (const token of [path.join(dir, 'clip.mp4'), path.join(dir, 'none.png'), 'https://example.org/x.png']) {
            const { root } = pictureModel(token);
            expect(await applyNodePictures(root as any, dir), token).toEqual([]);
        }
    });
});

// ── The storage: a run refreshes the model, the stepper shows a step ────────

async function runDir(picture: string): Promise<string> {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'run.wf-queues.json'), JSON.stringify({
        version: 1,
        steps: [
            { step: 1, actorInstanceName: 'paint', queueSizes: [{ scope: 'flow', queueId: 'e', overlayAstPath: 'e', size: 0 }] },
            { step: 2, actorInstanceName: 'paint', queueSizes: [{ scope: 'flow', queueId: 'e', overlayAstPath: 'e', size: 1, lastToken: picture }] }
        ]
    }));
    return dir;
}

function storageWith(dir: string, picture: string, nodePictures?: NodePictureSpec[]): any {
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES, ...(nodePictures ? { nodePictures } : {}) };
    storage.isLiveExecutionGlowEnabled = async () => true;
    storage.tryLoadLatestViewerOverlay = async () => ({ runId: 'r', outDir: dir, running: true, active: [], edges: { e: { lastToken: picture } } });
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: (args: any) => (args?.astPath ? [args.astPath] : []),
            buildOverlaySignatureCandidates: () => [],
            buildOverlayNodeIdentityCandidates: () => [],
            resolveOverlayActiveEntityName: () => undefined
        }
    });
    return storage;
}

describe('the storage', () => {
    it('shows at a step of the stepper the picture that had reached the node then, the room unchanged', async () => {
        const pictures = await tempDir();
        const file = path.join(pictures, 'painted.png');
        await fs.writeFile(file, pngHeader(640, 480));
        const dir = await runDir(file);
        const storage = storageWith(dir, file, SPECS);
        const at = async (step: number) => {
            const { root, node } = pictureModel();
            (root.children[1] as GEdge).args = { astPath: 'e' };
            await storage.applyViewerOverlayToEdges(root, '/w/flow.src', 'flow', [], ['flow'], step, true, ['/w/flow.src']);
            await applyNodePictures(root as any, pictures);
            return node;
        };
        const early = await at(0);
        expect((early.args as any)[WorkflowDiagramMetadata.PICTURE]).toEqual({ state: 'none' });
        const later = await at(1);
        expect((later.args as any)[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'image', path: file });
        expect(later.size).toEqual(early.size);
        expect(later.position).toEqual(early.position);
    });

    it('tells the transform nothing for a product that says nothing, or when the reader turned pictures off', async () => {
        const storage = storageWith('/nowhere', '/nowhere/x.png');
        expect(await storage.pictureOptionsOf(documentOf(), '/work/flow.src')).toBeUndefined();
        const withSpecs = storageWith('/nowhere', '/nowhere/x.png', SPECS);
        expect(await withSpecs.pictureOptionsOf(documentOf(), '/work/flow.src')).toMatchObject({ specs: SPECS, base: '/work' });
        const off = { ...documentOf(), viewOptions: [{ ...NODE_PICTURES_VIEW_OPTION, items: [{ ...NODE_PICTURES_VIEW_OPTION.items[0], checked: false }] }] };
        expect(await withSpecs.pictureOptionsOf(off, '/work/flow.src')).toBeUndefined();
    });

    it('turned off, draws every node at its normal size', async () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const storage = storageWith('/nowhere', '/nowhere/x.png', SPECS);
        const off = { ...documentOf(), viewOptions: [{ ...NODE_PICTURES_VIEW_OPTION, items: [{ ...NODE_PICTURES_VIEW_OPTION.items[0], checked: false }] }] };
        const pictures = await storage.pictureOptionsOf(off, '/work/flow.src');
        expect(JSON.stringify(source.transform(off as any, pictures ? { pictures } : {}))).toBe(JSON.stringify(source.transform(off as any)));
    });

    it('tells the host the pictures its client shows, and that there are none any more', async () => {
        const told: Array<[string, string[]]> = [];
        const storage = storageWith('/nowhere', '/nowhere/x.png', SPECS);
        storage.pictureSink = (clientId: string, paths: string[]) => told.push([clientId, paths]);
        storage.clientId = 'client-1';
        storage.tellPictures(['/a.png']);
        storage.tellPictures([]);
        expect(told).toEqual([['client-1', ['/a.png']], ['client-1', []]]);
    });
});

// ── Another machine's path ──────────────────────────────────────────────────

/** A file system that fails the test if anything is looked at. */
const UNTOUCHABLE: PictureFileSystem = {
    stat: () => { throw new Error('stat called'); },
    head: () => { throw new Error('head called'); }
};

describe('a path to another machine (networkShareOf, isAnotherMachinesPath)', () => {
    it('is known by its share in every Windows form, and a path on this machine by none', () => {
        expect(networkShareOf('\\\\host\\share\\a.png')).toBe('host\\share');
        expect(networkShareOf('//HOST/Share/a.png')).toBe('host\\share');
        expect(networkShareOf('\\\\?\\UNC\\host\\share\\a.png')).toBe('host\\share');
        expect(networkShareOf('\\\\.\\pipe\\x')).toBe('');
        expect(networkShareOf('\\\\host')).toBe('');
        expect(networkShareOf('\\\\?\\C:\\a.png')).toBeUndefined();
        expect(networkShareOf('C:\\w\\a.png')).toBeUndefined();
        expect(networkShareOf('/home/w/a.png')).toBeUndefined();
    });

    it('is read only on the share of the diagram\'s own file', () => {
        expect(isAnotherMachinesPath('\\\\fs\\proj\\pics\\a.png', '\\\\FS\\Proj\\flows')).toBe(false);
        expect(isAnotherMachinesPath('\\\\fs\\other\\a.png', '\\\\fs\\proj\\flows')).toBe(true);
        expect(isAnotherMachinesPath('\\\\evil\\share\\a.png', 'C:\\w')).toBe(true);
        expect(isAnotherMachinesPath('\\\\.\\pipe\\x', '\\\\fs\\proj')).toBe(true);
        expect(isAnotherMachinesPath('\\\\evil\\share\\a.png', undefined)).toBe(true);
        expect(isAnotherMachinesPath('C:\\w\\a.png', 'C:\\w')).toBe(false);
    });
});

describe('a picture path to another machine, on Windows (path.win32)', () => {
    const forms = ['\\\\evil\\share\\a.png', '//evil/share/a.png', '\\\\?\\UNC\\evil\\share\\a.png', '\\\\.\\pipe\\a.png', '\\\\evil\\share'];

    it('is not looked at: no stat, no read, and the node says it is not drawn', async () => {
        for (const file of forms) {
            expect(await pictureFactsOf(file, UNTOUCHABLE, 'C:\\work', path.win32), file).toEqual({ state: 'unsupported', path: file });
            // With no folder to compare with, no network path is looked at.
            expect((await pictureFactsOf(file, UNTOUCHABLE, undefined, path.win32)).state, file).toBe('unsupported');
        }
    });

    it('is looked at when it is on the share the diagram\'s file is on: a workspace opened from a share', async () => {
        let stats = 0;
        const io: PictureFileSystem = { stat: async () => { stats++; throw new Error('ENOENT'); }, head: UNTOUCHABLE.head };
        expect((await pictureFactsOf('\\\\fs\\proj\\pics\\a.png', io, '\\\\fs\\proj\\flows', path.win32)).state).toBe('missing');
        expect(stats).toBe(1);
    });

    it('is kept as written by the resolution, and left out of the files read before the transform', () => {
        for (const file of forms) {
            expect(resolvePicturePath(`"${file}"`, 'C:\\work', path.win32), file).toBe(file);
        }
        // A relative path from a diagram on a share stays on that share.
        expect(resolvePicturePath('pics\\a.png', '\\\\fs\\proj', path.win32)).toBe('\\\\fs\\proj\\pics\\a.png');
        const nodes = forms.map((file, i) => ({ meta: { picture: { path: file } }, ports: [], id: `n${i}` }));
        expect(picturePathsOf(nodes as any, { specs: [], families: [], base: 'C:\\work' })).toEqual([]);
    });
});

describe('a file: URI with a host', () => {
    it('is the network path it names, never a local path: refused unread', async () => {
        expect(resolvePicturePath('"file://evil/share/a.png"', '/work')).toBe('//evil/share/a.png');
        expect(resolvePicturePath('"file://localhost/work/a.png"', '/work')).toBe('/work/a.png');
        expect(resolvePicturePath('"file:///work/a.png"', '/work')).toBe('/work/a.png');
        expect(await pictureFactsOf('//evil/share/a.png', UNTOUCHABLE, '/work')).toEqual({ state: 'unsupported', path: '//evil/share/a.png' });
    });

    it('as a run\'s token, is not looked at either', async () => {
        const { root, node } = pictureModel('file://evil/share/out.png');
        expect(await applyNodePictures(root as any, '/work', UNTOUCHABLE)).toEqual([]);
        expect((node.args as any)[WorkflowDiagramMetadata.PICTURE]).toEqual({ state: 'unsupported', path: '//evil/share/out.png' });
        const unc = pictureModel('\\\\evil\\share\\out.png');
        // On this machine a path with backslashes is a relative file name; on Windows the rule refuses it before the stat.
        expect(await applyNodePictures(unc.root as any, 'C:\\work', UNTOUCHABLE)).toEqual([]);
        expect((unc.node.args as any)[WorkflowDiagramMetadata.PICTURE].state).toBe('unsupported');
    });
});

// ── A named file a run writes ───────────────────────────────────────────────

describe('a node whose definition names a file that is not there yet', () => {
    it('keeps the square room it had at its first drawing for the session, and a new session sizes it by the file', async () => {
        const dir = await tempDir();
        const flow = path.join(dir, 'flow.src');
        const doc = documentOf(`"${path.join(dir, 'photo.png')}"`);
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const sizeIn = async (storage: any) => {
            const pictures = await storage.pictureOptionsOf(doc, flow);
            return nodesOf(source.transform(doc, { pictures }).graph).get('photo').size;
        };
        const session = storageWith(dir, '', SPECS);
        const before = await sizeIn(session);
        expect(before).toEqual({ width: 236, height: 280 + 14 });
        // The run writes a wide picture there.
        await fs.writeFile(path.join(dir, 'photo.png'), pngHeader(1600, 400));
        expect(await sizeIn(session)).toEqual(before);
        // Another editor of the file sizes it by the picture.
        // 1600 by 400 in a room 268 wide: 268 by 67, under the header and the port's row.
        expect(await sizeIn(storageWith(dir, '', SPECS))).toEqual({ width: 280, height: 50 + 67 + 6 + 14 });
    });
});
