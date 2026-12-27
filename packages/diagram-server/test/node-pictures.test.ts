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
import { GEdge, GModelIndex, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import {
    fitPicture,
    isAnotherMachinesPath,
    networkShareOf,
    NODE_PICTURES_VIEW_OPTION,
    NodePictureRule,
    pictureBox,
    pictureNameColumnAtMost,
    pictureScale,
    sniffPicture,
    WorkflowDiagramConstants,
    WorkflowDiagramMetadata,
    type NodePictureFacts,
    type NodePictureRoom,
    type NodePictureSpec
} from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { picturePathsOf, picturePlanOf, resolvePicturePath, type PictureOptions } from '../src/model/node-pictures';
import { __forgetPictureFacts, applyNodePictures, pictureFactsOf, picturesArrived, type PictureFileSystem } from '../src/server/node-picture-facts';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { collectNodePositions, nodeLayoutKeyOf } from '../src/server/layout-snapshot';
import { WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';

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

/** The ports of the nodes of the table: one input, one output, one of each, a long name, two inputs. */
const TABLE_PORTS: Record<string, PyGraphDocument['graph']['nodes'][number]['ports']> = {
    'one input': [{ id: 'i', name: 'In', direction: 'in', type: 'File' }],
    'one output': [{ id: 'o', name: 'Out', direction: 'out', type: 'File' }],
    'one of each': [{ id: 'i', name: 'In', direction: 'in', type: 'File' }, { id: 'o', name: 'Out', direction: 'out', type: 'File' }],
    'a long name': [{ id: 'i', name: 'reference_picture_of_the_scene', direction: 'in', type: 'File' }, { id: 'o', name: 'Out', direction: 'out', type: 'File' }],
    'two inputs': [{ id: 'i', name: 'image', direction: 'in', type: 'File' }, { id: 'j', name: 'prompt', direction: 'in', type: 'File' }]
} as any;

const TABLE_PICTURES: Record<string, { width: number; height: number } | undefined> = {
    '1:1': { width: 1024, height: 1024 },
    '16:9': { width: 1920, height: 1080 },
    '9:16': { width: 1080, height: 1920 },
    'none yet': undefined
};

/**
 * One node of the table, through the transform: its definition names
 * `p.png` of `picture`'s size (none: not known yet) at cap `k`. Its size
 * with the type line under it apart, its room, and its ports: each port's
 * dot's centre and its name's box, in the node's coordinates.
 */
function tableNode(ports: keyof typeof TABLE_PORTS | PyGraphDocument['graph']['nodes'][number]['ports'], picture: { width: number; height: number } | undefined, k: number) {
    const doc = {
        version: '1',
        graph: {
            id: 'g',
            nodes: [{
                id: 'n', kind: 'task', label: 'node', type: 'Node', scope: 'root',
                ports: typeof ports === 'string' ? TABLE_PORTS[ports] : ports,
                meta: { definitionAnnotations: [{ name: 'holder' }, { name: 'display', arguments: [{ name: 'file', value: '"p.png"' }] }] }
            }],
            edges: [],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
    const pictures: PictureOptions = {
        specs: [{ family: 'holder', from: 'argument', argument: { annotation: 'display', name: 'file' }, scale: k }],
        families: FAMILIES,
        base: '/w',
        sizes: new Map(picture ? [['/w/p.png', picture]] : [])
    };
    const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x' }).transform(doc, { pictures });
    const node: any = nodesOf(model.graph).get('node');
    const footer = WorkflowDiagramConstants.NODE_FOOTER_LABEL_HEIGHT_PX;
    return {
        size: { width: node.size.width, height: node.size.height - footer },
        room: node.args[WorkflowDiagramMetadata.PICTURE_ROOM] as { x: number; y: number; width: number; height: number },
        ports: (node.children as any[]).filter(child => String(child.type).includes('port')).map(port => {
            const label = port.children[0];
            return {
                name: port.args['cal:portName'] as string,
                east: port.args['cal:portDirection'] === 'output',
                dotY: port.position.y + port.size.height / 2,
                text: label.text as string,
                cut: (label.cssClasses as string[]).includes('port-label-cut'),
                left: port.position.x + label.position.x,
                right: port.position.x + label.position.x + label.size.width,
                top: port.position.y + label.position.y,
                bottom: port.position.y + label.position.y + label.size.height
            };
        })
    };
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

    it('gives the table of the design: 1:1, 16:9 and 9:16 at k 2 and 3, by the ports beside the picture', () => {
        // node width × height (the type line under it apart), and the picture in it.
        const table: Record<string, string> = {};
        for (const k of [2, 3]) {
            for (const [aspect, picture] of Object.entries(TABLE_PICTURES)) {
                for (const ports of Object.keys(TABLE_PORTS)) {
                    const { size, room } = tableNode(ports, picture, k);
                    table[`k ${k}, ${aspect}, ${ports}`] = `${size.width}×${size.height}, picture ${room.width}×${room.height}`;
                    // Never past k normal widths on either side.
                    expect(size.width).toBeLessThanOrEqual(k * 140);
                    expect(size.height).toBeLessThanOrEqual(k * 140);
                }
            }
        }
        expect(table).toEqual({
            'k 2, 1:1, one input': '280×276, picture 240×240',
            'k 2, 1:1, one output': '280×269, picture 233×233',
            'k 2, 1:1, one of each': '280×241, picture 205×205',
            'k 2, 1:1, a long name': '280×205, picture 169×169',
            'k 2, 1:1, two inputs': '280×248, picture 212×212',
            'k 2, 16:9, one input': '280×171, picture 240×135',
            'k 2, 16:9, one output': '280×167, picture 233×131',
            'k 2, 16:9, one of each': '280×151, picture 205×115',
            'k 2, 16:9, a long name': '280×131, picture 169×95',
            'k 2, 16:9, two inputs': '280×155, picture 212×119',
            'k 2, 9:16, one input': '177×280, picture 137×244',
            'k 2, 9:16, one output': '184×280, picture 137×244',
            'k 2, 9:16, one of each': '212×280, picture 137×244',
            'k 2, 9:16, a long name': '248×280, picture 137×244',
            'k 2, 9:16, two inputs': '205×280, picture 137×244',
            'k 2, none yet, one input': '280×276, picture 240×240',
            'k 2, none yet, one output': '280×269, picture 233×233',
            'k 2, none yet, one of each': '280×241, picture 205×205',
            'k 2, none yet, a long name': '280×205, picture 169×169',
            'k 2, none yet, two inputs': '280×248, picture 212×212',
            'k 3, 1:1, one input': '420×416, picture 380×380',
            'k 3, 1:1, one output': '420×409, picture 373×373',
            'k 3, 1:1, one of each': '420×381, picture 345×345',
            'k 3, 1:1, a long name': '420×310, picture 274×274',
            'k 3, 1:1, two inputs': '420×388, picture 352×352',
            'k 3, 16:9, one input': '420×250, picture 380×214',
            'k 3, 16:9, one output': '420×246, picture 373×210',
            'k 3, 16:9, one of each': '420×230, picture 345×194',
            'k 3, 16:9, a long name': '420×190, picture 274×154',
            'k 3, 16:9, two inputs': '420×234, picture 352×198',
            'k 3, 9:16, one input': '256×420, picture 216×384',
            'k 3, 9:16, one output': '263×420, picture 216×384',
            'k 3, 9:16, one of each': '291×420, picture 216×384',
            'k 3, 9:16, a long name': '362×420, picture 216×384',
            'k 3, 9:16, two inputs': '284×420, picture 216×384',
            'k 3, none yet, one input': '420×416, picture 380×380',
            'k 3, none yet, one output': '420×409, picture 373×373',
            'k 3, none yet, one of each': '420×381, picture 345×345',
            'k 3, none yet, a long name': '420×310, picture 274×274',
            'k 3, none yet, two inputs': '420×388, picture 352×352'
        });
    });

    it('keeps the aspect, and never scales a picture smaller than the cap up', () => {
        const frame = { top: 30, bottom: 6, left: 6, right: 6 };
        expect(fitPicture(pictureBox(2, frame), { width: 64, height: 48 })).toEqual({ width: 64, height: 48 });
        const small = tableNode('one of each', { width: 64, height: 48 }, 3);
        expect(small.room).toMatchObject({ width: 64, height: 48 });
        // A normal node's width at least, the picture centred in the width the columns leave.
        expect(small.size.width).toBe(140);
        expect(small.room.x).toBe(34 + Math.round((140 - 34 - 41 - 64) / 2));
    });

    it('keeps the room of a picture not known yet at 1:1 (NodePictureRule.EMPTY_ASPECT), filling the cap', () => {
        expect(NodePictureRule.EMPTY_ASPECT).toBe(1);
        expect(fitPicture(pictureBox(2, { top: 30, bottom: 6, left: 6, right: 6 }))).toEqual({ width: 244, height: 244 });
        expect(fitPicture(pictureBox(3, { top: 30, bottom: 6, left: 6, right: 6 }))).toEqual({ width: 384, height: 384 });
    });
});

describe('the arrangement of a picture node: the picture between the columns of the ports\' names', () => {
    const cases = Object.keys(TABLE_PORTS).flatMap(ports => Object.entries(TABLE_PICTURES).flatMap(([aspect, picture]) => [2, 3].map(k => ({ ports, aspect, picture, k }))));

    it.each(cases)('$ports, $aspect, k $k: the inputs\' names at its left, the outputs\' at its right, none above it', ({ ports, picture, k }) => {
        const node = tableNode(ports, picture, k);
        const { room } = node;
        for (const port of node.ports) {
            if (port.east) {
                expect(port.left, port.name).toBeGreaterThanOrEqual(room.x + room.width);
            } else {
                expect(port.right, port.name).toBeLessThanOrEqual(room.x);
            }
            // Beside the picture, never in a row over it.
            expect(port.top, port.name).toBeGreaterThanOrEqual(room.y);
            expect(port.bottom, port.name).toBeLessThanOrEqual(room.y + room.height);
        }
        // Each side's dots centred as a group on the picture's height: an
        // edge to a lone port arrives at the picture's mid-height.
        for (const east of [false, true]) {
            const side = node.ports.filter(port => port.east === east);
            if (side.length > 0) {
                const centre = side.reduce((sum, port) => sum + port.dotY, 0) / side.length;
                expect(Math.abs(centre - (room.y + room.height / 2))).toBeLessThanOrEqual(0.5);
            }
        }
        // Centred across between the two columns; with ports on one side,
        // in the width that is left, a padding on the other.
        const inputs = node.ports.filter(port => !port.east);
        const outputs = node.ports.filter(port => port.east);
        const leftGap = room.x - (inputs.length ? Math.max(...inputs.map(port => port.right)) : 0);
        const rightGap = (outputs.length ? Math.min(...outputs.map(port => port.left)) : node.size.width) - (room.x + room.width);
        if (inputs.length && outputs.length) {
            expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(8);
        } else if (inputs.length) {
            expect(rightGap).toBe(NodePictureRule.PADDING_PX);
        } else {
            expect(leftGap).toBe(NodePictureRule.PADDING_PX);
        }
    });

    it('cuts a long name to its column, a quarter of the cap, and says it whole', () => {
        expect(pictureNameColumnAtMost(2)).toBe(70);
        expect(pictureNameColumnAtMost(3)).toBe(105);
        expect(pictureNameColumnAtMost(1.5)).toBe(52);
        for (const k of [2, 3]) {
            const long = tableNode('a long name', TABLE_PICTURES['1:1'], k).ports.find(port => !port.east)!;
            expect(long.cut).toBe(true);
            expect(long.text.endsWith('\u2026')).toBe(true);
            expect('reference_picture_of_the_scene'.startsWith(long.text.slice(0, -1))).toBe(true);
            expect(long.name).toBe('reference_picture_of_the_scene');
            // Its column: the dot's half, the gap, the name and its padding, within the bound.
            expect(long.right + WorkflowDiagramConstants.PORT_LABEL_PADDING_PX).toBeLessThanOrEqual(pictureNameColumnAtMost(k));
        }
        expect(tableNode('a long name', TABLE_PICTURES['1:1'], 2).ports.find(port => !port.east)!.text).toBe('refere\u2026');
        expect(tableNode('a long name', TABLE_PICTURES['1:1'], 3).ports.find(port => !port.east)!.text).toBe('reference_p\u2026');
        // A name that fits is not cut.
        expect(tableNode('two inputs', TABLE_PICTURES['1:1'], 2).ports.map(port => [port.text, port.cut])).toEqual([['image', false], ['prompt', false]]);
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
        // Its output's name at its right: the picture in the width left (the table's "one output").
        expect({ width: room.width, height: room.height }).toEqual({ width: 233, height: 131 });
        // Its type line is under it, as on any node.
        expect(holder.size).toEqual({ width: 280, height: 30 + 131 + 6 + 14 });
    });

    it('keeps the 1:1 room at the cap for a node whose picture a run will make, when what it is given is a picture', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const plain = nodesOf(source.transform(documentOf()).graph);
        const nodes = nodesOf(source.transform(documentOf(), { pictures: OPTIONS() }).graph);
        const shown = nodes.get('shown');
        const room = shown.args[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        expect(room.inputs).toEqual(['In']);
        expect({ width: room.width, height: room.height }).toEqual({ width: 380, height: 380 });
        expect(shown.size).toEqual({ width: 420, height: 30 + 380 + 6 + 14 });
        // Given an HTML report, no room: drawn as before.
        expect(nodes.get('report').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        expect(nodes.get('report').size).toEqual(plain.get('report').size);
        // A node of no picture family is as it was.
        expect(nodes.get('paint').size).toEqual(plain.get('paint').size);
    });

    it('reads the extension a producer gives a port apart from its type, on the input or on the output wired to it', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const room = (doc: PyGraphDocument, label: string): NodePictureRoom | undefined =>
            nodesOf(source.transform(doc, { pictures: OPTIONS() }).graph).get(label).args[WorkflowDiagramMetadata.PICTURE_ROOM];
        const ports = (doc: PyGraphDocument, label: string): any[] => (doc.graph.nodes as any[]).find(n => n.label === label).ports;
        // `"type": "File", "ext": ".png"`: the output wired to the display says a picture.
        const wired = documentOf();
        ports(wired, 'paint')[1].type = 'File';
        ports(wired, 'paint')[1].ext = '.png';
        expect(room(wired, 'shown')?.inputs).toEqual(['In']);
        // The display's own input says it.
        const own = documentOf();
        ports(own, 'paint')[1].type = 'File';
        ports(own, 'shown')[0].ext = '.png';
        expect(room(own, 'shown')?.inputs).toEqual(['In']);
        // An extension of no picture, or none, keeps no room: drawn as a node until a picture reaches it.
        const html = documentOf();
        ports(html, 'paint')[1].type = 'File';
        ports(html, 'paint')[1].ext = '.html';
        expect(room(html, 'shown')).toBeUndefined();
        const none = documentOf();
        ports(none, 'paint')[1].type = 'File';
        expect(room(none, 'shown')).toBeUndefined();
    });

    it('reads an extension without case and with or without its leading dot, and a type as it is written', () => {
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const room = (doc: PyGraphDocument, label: string): NodePictureRoom | undefined =>
            nodesOf(source.transform(doc, { pictures: OPTIONS() }).graph).get(label).args[WorkflowDiagramMetadata.PICTURE_ROOM];
        const ports = (doc: PyGraphDocument, label: string): any[] => (doc.graph.nodes as any[]).find(n => n.label === label).ports;
        for (const ext of ['.PNG', 'png', 'PNG', '.Png']) {
            const wired = documentOf();
            ports(wired, 'paint')[1].type = 'File';
            ports(wired, 'paint')[1].ext = ext;
            expect(room(wired, 'shown')?.inputs, `wired ${ext}`).toEqual(['In']);
            const own = documentOf();
            ports(own, 'paint')[1].type = 'File';
            ports(own, 'shown')[0].ext = ext;
            expect(room(own, 'shown')?.inputs, `own ${ext}`).toEqual(['In']);
        }
        // An extension that only begins as one does is no match.
        const longer = documentOf();
        ports(longer, 'paint')[1].type = 'File';
        ports(longer, 'paint')[1].ext = '.pngx';
        expect(room(longer, 'shown')).toBeUndefined();
        // A type keeps its own rule: `.PNG` in a type is not `.png`.
        const typed = documentOf();
        ports(typed, 'paint')[1].type = 'File[.PNG]';
        expect(room(typed, 'shown')).toBeUndefined();
    });

    it('reads the producer first: `meta.picture: false` keeps none, an object asks for one at its aspect', () => {
        const doc = documentOf();
        (doc.graph.nodes[0] as any).meta.picture = false;
        (doc.graph.nodes[1] as any).meta = { picture: { aspect: 16 / 9, alt: 'the painted photo' } };
        const nodes = nodesOf(new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES })
            .transform(doc, { pictures: OPTIONS() }).graph);
        expect(nodes.get('photo').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        const room = nodes.get('paint').args[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        expect({ width: room.width, height: room.height, alt: room.alt }).toEqual({ width: 170, height: 96, alt: 'the painted photo' });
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
        expect(before).toEqual({ width: 280, height: 30 + 233 + 6 + 14 });
        // The run writes a wide picture there.
        await fs.writeFile(path.join(dir, 'photo.png'), pngHeader(1600, 400));
        expect(await sizeIn(session)).toEqual(before);
        // Another editor of the file sizes it by the picture.
        // 1600 by 400 in a room 268 wide: 268 by 67, under the header and the port's row.
        expect(await sizeIn(storageWith(dir, '', SPECS))).toEqual({ width: 280, height: 30 + 58 + 6 + 14 });
    });
});

// ── A path that is no picture takes no room ─────────────────────────────────

/** A graph of one node per path, each naming its file in its `display` annotation. */
function namingDocument(files: string[]): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: files.map((file, i) => ({
                id: `n:${i}`, kind: 'task', label: `source${i}`, type: 'Source', scope: 'root',
                ports: [{ id: `p:${i}:out`, name: 'out', direction: 'out', type: 'File' }],
                meta: { definitionAnnotations: [{ name: 'holder' }, { name: 'display', arguments: [{ name: 'file', value: JSON.stringify(file) }] }] }
            })),
            edges: [],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
}

describe('a node whose definition names a path', () => {
    it('that is a text, a folder, a URL, or a missing file of another extension: exactly as without pictures, nothing published', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'notes.txt'), 'some text');
        await fs.writeFile(path.join(dir, 'data'), 'no extension, no picture');
        await fs.mkdir(path.join(dir, 'inputs'));
        await fs.mkdir(path.join(dir, 'album.png'));
        const doc = namingDocument(['notes.txt', 'data', 'inputs', 'album.png', 'https://example.org/a.png', 'later.txt', 'later']);
        const storage = storageWith(dir, '', SPECS);
        const pictures = await storage.pictureOptionsOf(doc, path.join(dir, 'flow.src'));
        const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
        const withPictures = source.transform(doc, { pictures });
        expect(JSON.stringify(withPictures)).toBe(JSON.stringify(source.transform(doc)));
        expect(await applyNodePictures(withPictures.graph as any, dir)).toEqual([]);
    });

    it('that is a picture or a video by its bytes, or a missing file a picture\'s or a video\'s extension names: a room', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'photo'), pngHeader(64, 64));
        await fs.writeFile(path.join(dir, 'clip.mp4'), MP4);
        await fs.writeFile(path.join(dir, 'fake.png'), 'text named as a picture');
        const doc = namingDocument(['photo', 'clip.mp4', 'fake.png', 'later.png', 'later.webm']);
        const storage = storageWith(dir, '', SPECS);
        const pictures = await storage.pictureOptionsOf(doc, path.join(dir, 'flow.src'));
        const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES }).transform(doc, { pictures });
        const nodes = nodesOf(model.graph);
        for (let i = 0; i < 5; i++) {
            expect(nodes.get(`source${i}`).args[WorkflowDiagramMetadata.PICTURE_ROOM], `source${i}`).toBeDefined();
        }
        await applyNodePictures(model.graph as any, dir);
        const states = [0, 1, 2, 3, 4].map(i => (nodes.get(`source${i}`).args[WorkflowDiagramMetadata.PICTURE] as NodePictureFacts).state);
        // "not a picture" is left only for a path whose extension says a picture and whose bytes do not.
        expect(states).toEqual(['image', 'video', 'unsupported', 'missing', 'missing']);
    });
});

// ── The folder a relative path is read from ─────────────────────────────────

describe('the base of a relative path (NodePictureBase)', () => {
    async function project(): Promise<{ root: string; flow: string }> {
        const root = await tempDir();
        await fs.mkdir(path.join(root, 'src'));
        await fs.mkdir(path.join(root, 'inputs'));
        await fs.writeFile(path.join(root, 'inputs', 'photo.png'), pngHeader(800, 600));
        return { root, flow: path.join(root, 'src', 'flow.src') };
    }

    it('is the product\'s for a path the graph names: a file under src/ names a picture from the project\'s root', async () => {
        const { root, flow } = await project();
        const doc = namingDocument(['inputs/photo.png']);
        const storage = storageWith(root, '', SPECS);
        let asked: unknown;
        storage.storageOptions.nodePictureBase = (of: unknown) => { asked = of; return root; };
        const pictures = await storage.pictureOptionsOf(doc, flow);
        expect(asked).toEqual({ file: flow });
        expect(pictures.base).toBe(root);
        const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES }).transform(doc, { pictures });
        expect(await applyNodePictures(model.graph as any, root)).toEqual([path.join(root, 'inputs', 'photo.png')]);
    });

    it('is the folder of the file shown for a product that names none, or names one that will not do', async () => {
        const { root, flow } = await project();
        const doc = namingDocument(['inputs/photo.png']);
        const storage = storageWith(root, '', SPECS);
        expect((await storage.pictureOptionsOf(doc, flow)).base).toBe(path.join(root, 'src'));
        for (const given of [undefined, 'relative/folder', '//evil/share/project', () => { throw new Error('no'); }]) {
            storage.storageOptions.nodePictureBase = typeof given === 'function' ? given : async () => given;
            expect((await storage.pictureOptionsOf(doc, flow)).base, String(given)).toBe(path.join(root, 'src'));
        }
    });

    it('is the run\'s for a token: a token relative to the folder the run ran in', async () => {
        const { root, flow } = await project();
        const runFolder = path.join(root, 'runs', 'r1');
        await fs.mkdir(runFolder, { recursive: true });
        const storage = storageWith(runFolder, '', SPECS);
        storage.storageOptions.nodePictureBase = async (of: { file: string; runFolder?: string }) => (of.runFolder === runFolder ? root : undefined);
        const runBase = await storage.pictureBaseOf(flow, runFolder);
        expect(runBase).toBe(root);
        const { root: model, node } = pictureModel('inputs/photo.png');
        expect(await applyNodePictures(model as any, runBase)).toEqual([path.join(root, 'inputs', 'photo.png')]);
        expect((node.args as any)[WorkflowDiagramMetadata.PICTURE].state).toBe('image');
    });
});

// ── A viewer whose port types say no picture ────────────────────────────────

/** paint -> shown, every port a plain `File`: nothing in the graph says a picture. */
function plainDocument(): PyGraphDocument {
    const doc = documentOf();
    (doc.graph.nodes[1] as any).ports[1].type = 'File';
    return doc;
}

describe('a viewer whose port types say no picture (NodePictureSpec.growOnFirstPicture)', () => {
    const source = (): GraphGModelSource => new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
    const shownOf = (model: any): any => nodesOf(model.graph).get('shown');

    /** The model with the token `token` on the edge into the viewer, as the run's overlay puts it. */
    function withToken(model: any, token: string | undefined): any {
        const shown = shownOf(model);
        const portIds = new Set((shown.children ?? []).map((child: any) => child.id));
        const visit = (element: any): void => {
            if (typeof element.targetId === 'string' && portIds.has(element.targetId)) {
                element.args = { ...(element.args ?? {}), ...(token ? { [WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]: token } : {}) };
            }
            (element.children ?? []).forEach(visit);
        };
        visit(model.graph);
        return model;
    }

    it('is a normal node before a picture reaches it, the same as without pictures, and a candidate', async () => {
        const dir = await tempDir();
        const storage = storageWith(dir, '', SPECS);
        const pictures = await storage.pictureOptionsOf(plainDocument(), path.join(dir, 'flow.src'));
        const before = source().transform(plainDocument(), { pictures });
        expect(JSON.stringify(shownOf(before))).toBe(JSON.stringify(shownOf(source().transform(plainDocument()))));
        // The report beside it, given an HTML file, is one too: it grows only if a picture reaches it.
        expect([...pictures.candidates.values()]).toEqual([{ key: 'n:shown', inputs: ['In'] }, { key: 'n:report', inputs: ['In'] }]);
    });

    it('takes its room at the step its picture arrives, keeps it at a later step with none, and a new session starts without it', async () => {
        const dir = await tempDir();
        const file = path.join(dir, 'painted.png');
        await fs.writeFile(file, pngHeader(1024, 1024));
        const flow = path.join(dir, 'flow.src');
        const storage = storageWith(dir, '', SPECS);
        const dispatched: any[] = [];
        storage.actionDispatcher = { dispatch: (action: any) => { dispatched.push(action); } };

        // The step before: no token, no room.
        let pictures = await storage.pictureOptionsOf(plainDocument(), flow);
        let model = withToken(source().transform(plainDocument(), { pictures }), undefined);
        expect(await picturesArrived(model.graph, pictures.candidates, dir)).toEqual([]);

        // The step it arrives: the load sees it, and the next drawing has the room.
        model = withToken(source().transform(plainDocument(), { pictures }), file);
        expect(await picturesArrived(model.graph, pictures.candidates, dir)).toEqual(['n:shown']);
        storage.grownRoomsOf(flow).add('n:shown');
        storage.dispatchPictureRoomRefresh('file:///x', { queueTraceStep: 4 });
        expect(dispatched[0].requestId).toMatch(/^refresh-live-overlay-pictures-/);
        expect(dispatched[0].options).toMatchObject({ queueTraceStep: 4, sourceUri: 'file:///x' });
        pictures = await storage.pictureOptionsOf(plainDocument(), flow);
        model = withToken(source().transform(plainDocument(), { pictures }), file);
        const grown = shownOf(model);
        expect(grown.args[WorkflowDiagramMetadata.PICTURE_ROOM]).toMatchObject({ inputs: ['In'], width: 380, height: 380 });
        expect(await applyNodePictures(model.graph, dir)).toEqual([file]);
        expect([...pictures.candidates.values()].map(candidate => candidate.key)).toEqual(['n:report']);

        // A later step with no picture on the edge: the room kept, no picture yet.
        pictures = await storage.pictureOptionsOf(plainDocument(), flow);
        model = withToken(source().transform(plainDocument(), { pictures }), undefined);
        expect(shownOf(model).size).toEqual(grown.size);
        await applyNodePictures(model.graph, dir);
        expect(shownOf(model).args[WorkflowDiagramMetadata.PICTURE]).toEqual({ state: 'none' });

        // A new editor: a normal node until a picture reaches it again.
        const fresh = storageWith(dir, '', SPECS);
        pictures = await fresh.pictureOptionsOf(plainDocument(), flow);
        expect(shownOf(source().transform(plainDocument(), { pictures })).args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
    });

    it('a token that is no picture does not grow it, and a spec can turn the growing off', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'notes.txt'), 'text');
        const flow = path.join(dir, 'flow.src');
        const storage = storageWith(dir, '', SPECS);
        let pictures = await storage.pictureOptionsOf(plainDocument(), flow);
        const model = withToken(source().transform(plainDocument(), { pictures }), path.join(dir, 'notes.txt'));
        expect(await picturesArrived(model.graph, pictures.candidates, dir)).toEqual([]);

        const off = storageWith(dir, '', [SPECS[0], { ...SPECS[1], growOnFirstPicture: false }]);
        pictures = await off.pictureOptionsOf(plainDocument(), flow);
        source().transform(plainDocument(), { pictures });
        expect(pictures.candidates.size).toBe(0);
        // A spec with no port types grows its nodes the same way.
        const untyped = storageWith(dir, '', [SPECS[0], { family: 'display', from: 'inputs' }]);
        pictures = await untyped.pictureOptionsOf(documentOf(), flow);
        const typedAnyway = source().transform(documentOf(), { pictures });
        expect(shownOf(typedAnyway).args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        expect(pictures.candidates.size).toBe(2);
    });
});

describe('the families the pictures read', () => {
    it('are the client\'s where the profile gives them, as the node list reads them', async () => {
        const dir = await tempDir();
        await fs.writeFile(path.join(dir, 'photo.png'), pngHeader(64, 64));
        const storage = storageWith(dir, '', SPECS);
        storage.storageOptions = { settingsNamespace: 'x', operationPrefix: 'x', nodePictures: SPECS, clientNodeFamilies: FAMILIES };
        const pictures = await storage.pictureOptionsOf(namingDocument(['photo.png']), path.join(dir, 'flow.src'));
        expect(pictures.families).toEqual(FAMILIES);
        const model = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x' }).transform(namingDocument(['photo.png']), { pictures });
        expect(nodesOf(model.graph).get('source0').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeDefined();
    });
});

// ── A whole load ────────────────────────────────────────────────────────────

describe('a whole load of a diagram whose viewer a picture reaches', () => {
    /** Find the gmodel node named `name`. */
    const named = (root: any, name: string): any => nodesOf(root).get(name);

    it('reads the token from the run\'s base, draws the room on the refresh it asks for, and not before', async () => {
        const dir = await tempDir();
        await fs.mkdir(path.join(dir, 'src'));
        await fs.mkdir(path.join(dir, 'out'));
        const flow = path.join(dir, 'src', 'flow.src');
        await fs.writeFile(flow, '');
        await fs.writeFile(path.join(dir, 'out', 'painted.png'), pngHeader(640, 640));
        const runFolder = path.join(dir, 'runs', 'r1');

        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.injectedModelSource = { getGraph: async () => plainDocument() };
        const asked: unknown[] = [];
        storage.storageOptions = {
            settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES, nodePictures: SPECS,
            nodePictureBase: (of: { file: string; runFolder?: string }) => { asked.push(of); return of.runFolder ? dir : undefined; }
        };
        let root: any;
        storage.modelState = { set: () => undefined, get: () => undefined, updateRoot: (r: unknown) => { root = r; }, get root() { return root; } };
        storage.layoutPersistence = { loadLayout: async () => undefined, loadEdgeRoutes: async () => undefined, loadPortBuses: async () => undefined, loadPortOrders: async () => undefined };
        storage.publishGraphDiagnostics = async () => undefined;
        storage.applyAgentContextToNodes = async () => undefined;
        storage.attachWorkflowRunHistory = async () => undefined;
        storage.getWorkflowCallerReferences = async () => [];
        // The run's overlay: the token on the edge into the viewer, relative to where the run ran.
        storage.applyViewerOverlayToEdges = async (gmodel: any) => {
            const shown = named(gmodel, 'shown');
            const ports = new Set((shown.children ?? []).map((child: any) => child.id));
            const visit = (element: any): void => {
                if (ports.has(element.targetId)) {
                    element.args = { ...(element.args ?? {}), [WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]: 'out/painted.png' };
                }
                (element.children ?? []).forEach(visit);
            };
            visit(gmodel);
            return { runId: 'r1', outDir: runFolder, tokenOf: () => undefined };
        };
        const dispatched: any[] = [];
        storage.actionDispatcher = { dispatch: (action: any) => { dispatched.push(action); } };

        await storage.loadSourceModelDocument({ options: {} }, `file://${flow}`);
        expect(named(root, 'shown').args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeUndefined();
        expect(asked).toEqual(expect.arrayContaining([{ file: flow }, { file: flow, runFolder }]));
        expect(dispatched.map(action => action.requestId)).toEqual([expect.stringMatching(/^refresh-live-overlay-pictures-/)]);

        await storage.loadSourceModelDocument(dispatched[0], `file://${flow}`);
        const shown = named(root, 'shown');
        expect(shown.args[WorkflowDiagramMetadata.PICTURE_ROOM]).toBeDefined();
        expect(shown.args[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'image', path: path.join(dir, 'out', 'painted.png') });
        // Once grown, no more refreshes.
        expect(dispatched).toHaveLength(1);
    });
});

describe('a viewer whose room grows over the node beside it', () => {
    type Point = { x: number; y: number };
    type Box = Point & { width: number; height: number };
    const boxOf = (node: any): Box => ({ ...node.position, ...node.size });
    const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const topNodes = (root: any): any[] => (root.children ?? []).filter((child: any) => child instanceof GNode);
    const overlaps = (root: any): string[] => {
        const found: string[] = [];
        const held = topNodes(root);
        held.forEach((a, i) => held.slice(i + 1).forEach(b => {
            if (overlap(boxOf(a), boxOf(b))) {
                found.push(`${a.id} / ${b.id}`);
            }
        }));
        return found;
    };

    /**
     * An editor of `flow.src` whose record holds `positions`, with the run's
     * picture on the edge into `shown`: a load finds it and asks for the
     * drawing again (`refresh`), and that drawing grows the room.
     */
    async function editor(
        dir: string, positions: Map<string, Point> | undefined, toggleLayout?: 'make-room', shownBy: string[] = ['shown'], typed = false,
        rooms?: Map<string, { width: number; height: number }>
    ) {
        const flow = path.join(dir, 'src', 'flow.src');
        const storage: any = new (WorkflowSourceModelStorage as any)();
        // Each viewer named is fed by `paint`, whose token is the picture.
        const graph = (): PyGraphDocument => {
            // Typed: `paint` says it gives a `.png`, so `shown` keeps its room from its first drawing.
            const doc = typed ? documentOf() : plainDocument();
            if (shownBy.includes('report')) {
                (doc.graph as any).edges.push({ id: 'e3', from: 'p:paint:out', to: 'p:report:in', scope: 'root' });
            }
            return doc;
        };
        storage.injectedModelSource = { getGraph: async () => graph() };
        storage.storageOptions = {
            settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES, nodePictures: SPECS,
            nodePictureBase: () => dir, ...(toggleLayout ? { toggleLayout } : {})
        };
        let root: any;
        const state = new Map<unknown, unknown>();
        const ids = (): GModelIndex => {
            const at = new GModelIndex();
            at.indexRoot(root);
            return at;
        };
        storage.modelState = {
            set: (k: unknown, v: unknown) => state.set(k, v), get: (k: unknown) => state.get(k), updateRoot: (r: unknown) => { root = r; }, get root() { return root; },
            index: { get: (id: string) => ids().find(id), find: (id: string) => ids().find(id), findByClass: (id: string) => ids().find(id) }
        };
        const written: string[] = [];
        // The rooms the record keeps (`rooms`; none, a record written before), and those a load
        // notes for the next write of the places (which writes nothing itself).
        let roomsKept: Map<string, { width: number; height: number }> | undefined;
        storage.layoutPersistence = new Proxy({
            loadPictureRooms: async () => rooms ? new Map(rooms) : undefined,
            noteDrawnRooms: (_file: string, _network: string, drawn: Map<string, { width: number; height: number }>) => {
                roomsKept = new Map(drawn);
            },
            loadLayout: async () => positions ? new Map([...positions].map(([k, v]) => [k, { ...v }])) : undefined,
            loadEdgeRoutes: async () => undefined, loadPortBuses: async () => undefined, loadPortOrders: async () => undefined, loadUnwrittenStates: async () => undefined
        } as Record<string, unknown>, { get: (target, name: string) => name in target ? target[name] : () => { written.push(name); } });
        storage.publishGraphDiagnostics = async () => undefined;
        storage.applyAgentContextToNodes = async () => undefined;
        storage.attachWorkflowRunHistory = async () => undefined;
        storage.getWorkflowCallerReferences = async () => [];
        storage.applyViewerOverlayToEdges = async (gmodel: any) => {
            const ports = new Set(shownBy.flatMap(name => (nodesOf(gmodel).get(name).children ?? []).map((child: any) => child.id)));
            const visit = (element: any): void => {
                if (ports.has(element.targetId)) {
                    element.args = { ...(element.args ?? {}), [WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]: 'out/painted.png' };
                }
                (element.children ?? []).forEach(visit);
            };
            visit(gmodel);
            return { runId: 'r1', outDir: dir, tokenOf: () => undefined };
        };
        const dispatched: any[] = [];
        storage.actionDispatcher = { dispatch: (action: any) => { dispatched.push(action); } };
        // The drawing that finds the picture, then the one it asks for.
        await storage.loadSourceModelDocument({ options: {} }, `file://${flow}`);
        const small = boxOf(nodesOf(root).get('shown'));
        if (!typed) {
            expect(dispatched).toHaveLength(1);
            await storage.loadSourceModelDocument(dispatched[0], `file://${flow}`);
        }
        return { root, small, meta: state.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as any, written, storage, roomsKept: () => roomsKept };
    }

    /** A record with `report` 64 under `shown`, as a layout stacks two nodes. */
    async function project(): Promise<{ dir: string; record: Map<string, Point> }> {
        const dir = await tempDir();
        await fs.mkdir(path.join(dir, 'src'));
        await fs.mkdir(path.join(dir, 'out'));
        await fs.writeFile(path.join(dir, 'src', 'flow.src'), '');
        await fs.writeFile(path.join(dir, 'out', 'painted.png'), pngHeader(640, 640));
        const { root, small } = await editor(dir, undefined);
        const at: Record<string, Point> = { photo: { x: 0, y: 0 }, paint: { x: 300, y: 0 }, shown: { x: 600, y: 0 }, report: { x: 600, y: small.height + 64 } };
        const record = new Map<string, Point>(topNodes(root).map(node => [nodeLayoutKeyOf(node)!, at[node.args[WorkflowDiagramMetadata.ENTITY_NAME]]]));
        return { dir, record };
    }

    it('lays the view out again, as for a new node, and saves it (relayout, the default)', async () => {
        const { dir, record } = await project();
        const { root, small, meta } = await editor(dir, record);
        const grown = boxOf(nodesOf(root).get('shown'));
        expect(grown.height).toBeGreaterThan(small.height + 64);
        // The submission's first layout runs, and saves what it draws.
        expect(meta.hasPersistedLayout).toBe(false);
        expect(meta.hasPersistedEdgeRoutes).toBe(false);
    });

    it('is laid out again and saved by the submit that follows the client\'s measuring (relayout)', async () => {
        const { WorkflowModelSubmissionHandler } = await import('../src/server/diagram-action-handlers');
        const { WorkflowElkLayoutEngine } = await import('../src/server/elk-layout-engine');
        const { WorkflowLayoutConfigurator } = await import('../src/server/layout-configurator');
        const { DefaultElementFilter } = await import('@eclipse-glsp/layout-elk');
        const ELK = (await import('elkjs/lib/elk.bundled.js')).default;
        const { ServerLayoutKind } = await import('@eclipse-glsp/server');
        const { dir, record } = await project();
        const { root, meta, storage } = await editor(dir, record);
        expect(overlaps(root)).not.toEqual([]);
        meta.hasClientBounds = true;
        const writes: Array<Map<string, Point>> = [];
        const persistence = new Proxy({ loadLayout: async () => undefined } as Record<string, unknown>, {
            get: (target, name: string) => name in target ? target[name]
                : async (...args: unknown[]) => { if (name === 'saveLayoutImmediate' || name === 'saveLayout') { writes.push(args[2] as Map<string, Point>); } }
        });
        const handler: any = new WorkflowModelSubmissionHandler();
        handler.layoutEngine = new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(), storage.modelState);
        handler.diagramConfiguration = { layoutKind: ServerLayoutKind.MANUAL, needsClientLayout: true, animatedUpdate: false };
        handler.modelState = storage.modelState;
        handler.serializer = { createSchema: () => ({}) };
        handler.commandStack = { isDirty: false };
        handler.requestModelAction = { requestId: 'r1' };
        handler.layoutPersistence = persistence;
        handler.rerouteHandler = { runReroute: async () => undefined };
        handler.agentEditSignal = { isPending: () => false, consumePending: () => false, markPending: () => undefined, noteSourceReloaded: () => undefined };
        await handler.submitModelDirectly();
        const shown = root.children.find((c: any) => c.id === nodesOf(root).get('shown').id);
        expect(boxOf(shown).height).toBeGreaterThan(300);
        expect(overlaps(storage.modelState.root)).toEqual([]);
        // Saved as drawn, once.
        expect(writes).toHaveLength(1);
        expect(writes[0]).toEqual(collectNodePositions(storage.modelState.root));
        expect(storage.modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY).didInitialLayout).toBe(true);
    });

    it('makes room for two rooms grown in one drawing, one stacked on the other (make-room), or lays out once (relayout)', async () => {
        const { dir, record } = await project();
        const two = await editor(dir, record, 'make-room', ['shown', 'report']);
        expect(boxOf(nodesOf(two.root).get('report')).height).toBeGreaterThan(300);
        expect(overlaps(two.root)).toEqual([]);
        expect(two.meta.placesMoved).toBe(true);
        const relaid = await editor(dir, record, undefined, ['shown', 'report']);
        expect(relaid.meta.hasPersistedLayout).toBe(false);
    });

    it('moves what it covers out of its way and writes the record with it (make-room), and a later opening keeps it', async () => {
        const { dir, record } = await project();
        const { root, meta, written } = await editor(dir, record, 'make-room');
        expect(overlaps(root)).toEqual([]);
        const shown = boxOf(nodesOf(root).get('shown'));
        const report = boxOf(nodesOf(root).get('report'));
        // Stacked under it, pushed down by what it grew, the gap kept; the rest where the record has them.
        expect(report.y - (shown.y + shown.height)).toBe(64);
        expect(report.x).toBe(600);
        expect(boxOf(nodesOf(root).get('paint'))).toMatchObject({ x: 300, y: 0 });
        expect(meta.hasPersistedLayout).toBe(true);
        expect(meta.placesMoved).toBe(true);
        expect(written).toEqual([]);

        // A node beside it on the right moves right by what it grew in width.
        const besideIt = new Map(record);
        const reportKey = nodeLayoutKeyOf(nodesOf(root).get('report'))!;
        besideIt.set(reportKey, { x: 600 + 140 + 40, y: 0 });
        const right = await editor(dir, besideIt, 'make-room');
        expect(overlaps(right.root)).toEqual([]);
        const grownBeside = boxOf(nodesOf(right.root).get('shown'));
        expect(boxOf(nodesOf(right.root).get('report'))).toMatchObject({ x: grownBeside.x + grownBeside.width + 40, y: 0 });

        // A node the small room already lay over, neither under it nor beside it: no column
        // moves it, and it still goes beside the grown room.
        const under = new Map(record);
        under.set(reportKey, { x: 600 + 40, y: 30 });
        const covered = await editor(dir, under, 'make-room');
        expect(overlaps(covered.root)).toEqual([]);

        // The record as the submission writes it: drawn small first, grown again, nothing moves.
        const kept = collectNodePositions(root);
        for (const mode of ['make-room', undefined] as const) {
            const later = await editor(dir, kept, mode);
            expect(collectNodePositions(later.root)).toEqual(kept);
            expect(later.meta.hasPersistedLayout).toBe(true);
            expect(later.meta.placesMoved).toBeUndefined();
        }
    });

    it('lays out again, or makes room, for a node that has its room from its first drawing and a record written before it had one', async () => {
        // The record of a drawing without pictures (an earlier version, or the pictures
        // off): `report` stacked 64 under the small `shown`.
        const { dir, record } = await project();
        const { root: before } = await editor(dir, record, undefined, ['shown'], true);
        expect(before.children.length).toBeGreaterThan(0);
        const relaid = await editor(dir, record, undefined, ['shown'], true);
        expect(relaid.meta.hasPersistedLayout).toBe(false);
        expect(relaid.meta.hasPersistedEdgeRoutes).toBe(false);
        const roomy = await editor(dir, record, 'make-room', ['shown'], true);
        expect(boxOf(nodesOf(roomy.root).get('shown')).height).toBeGreaterThan(roomy.small.height - 1);
        expect(overlaps(roomy.root)).toEqual([]);
        expect(roomy.meta.hasPersistedLayout).toBe(true);
        expect(roomy.meta.placesMoved).toBe(true);
        // A record whose places leave the room free is kept as it is.
        const kept = collectNodePositions(roomy.root);
        const again = await editor(dir, kept, undefined, ['shown'], true);
        expect(again.meta.hasPersistedLayout).toBe(true);
        expect(again.meta.placesMoved).toBeUndefined();
        expect(collectNodePositions(again.root)).toEqual(kept);
    });

    /**
     * The record the fix leaves: an old record opened under make-room (room made),
     * its places written with the rooms the load noted, as the next write of the
     * places writes them.
     */
    async function recordOfTheFix() {
        const { dir, record } = await project();
        const roomy = await editor(dir, record, 'make-room', ['shown'], true);
        const kept = collectNodePositions(roomy.root);
        const rooms = roomy.roomsKept()!;
        const again = await editor(dir, kept, undefined, ['shown'], true, rooms);
        const keyOf = (name: string): string => nodeLayoutKeyOf(nodesOf(again.root).get(name))!;
        return { dir, kept, rooms, keyOf, shown: boxOf(nodesOf(again.root).get('shown')) };
    }

    it('notes the room each picture node has for the next write of the view\'s places, and writes nothing at the load', async () => {
        const { rooms, keyOf, shown } = await recordOfTheFix();
        // `photo` (a source of a `.png`) and `shown` keep a picture; `paint` and `report` none.
        expect([...rooms.keys()].sort()).toEqual([keyOf('photo'), keyOf('shown')].sort());
        expect(rooms.get(keyOf('shown'))!.height).toBeGreaterThan(0);
        expect(rooms.get(keyOf('shown'))!.height).toBeLessThanOrEqual(shown.height);
    });

    it('keeps a node the person put over a picture node whose room is what the record says, and writes nothing', async () => {
        const { dir, kept, rooms, keyOf, shown } = await recordOfTheFix();
        // `report` dragged onto the lower half of `shown`.
        const hand = new Map(kept);
        hand.set(keyOf('report'), { x: shown.x, y: shown.y + Math.round(shown.height / 2) });
        const reopened = await editor(dir, hand, undefined, ['shown'], true, rooms);
        expect(reopened.meta.hasPersistedLayout).toBe(true);
        expect(reopened.meta.placesMoved).toBeUndefined();
        expect(collectNodePositions(reopened.root)).toEqual(hand);
        expect(overlaps(reopened.root)).toEqual(['shown / report']);
        expect(reopened.written).toEqual([]);
        // Under make-room alike.
        const roomy = await editor(dir, hand, 'make-room', ['shown'], true, rooms);
        expect(collectNodePositions(roomy.root)).toEqual(hand);
        expect(roomy.written).toEqual([]);
    });

    it('makes room for a picture node whose room grew since the record was written, from the size it had then', async () => {
        const { dir, kept, rooms, keyOf, shown } = await recordOfTheFix();
        // The record's room 100 lower than the room now, and `report` 64 under the node as it was then.
        const was = rooms.get(keyOf('shown'))!;
        const smaller = new Map(rooms);
        smaller.set(keyOf('shown'), { width: was.width, height: was.height - 100 });
        const then = new Map(kept);
        then.set(keyOf('report'), { x: shown.x, y: shown.y + shown.height - 100 + 64 });
        const relaid = await editor(dir, then, undefined, ['shown'], true, smaller);
        expect(relaid.meta.hasPersistedLayout).toBe(false);
        const roomy = await editor(dir, then, 'make-room', ['shown'], true, smaller);
        expect(overlaps(roomy.root)).toEqual([]);
        expect(roomy.meta.placesMoved).toBe(true);
        // Pushed down by what the room grew, the gap kept; the nodes beside where the record has them.
        const report = boxOf(nodesOf(roomy.root).get('report'));
        const grown = boxOf(nodesOf(roomy.root).get('shown'));
        expect(report.y - (grown.y + grown.height)).toBe(64);
        expect(report.x).toBe(then.get(keyOf('report'))!.x);
        expect(boxOf(nodesOf(roomy.root).get('photo'))).toMatchObject(then.get(keyOf('photo'))!);
        expect(boxOf(nodesOf(roomy.root).get('paint'))).toMatchObject(then.get(keyOf('paint'))!);
        // The places written next are written with the room as it is now.
        expect(roomy.roomsKept()!.get(keyOf('shown'))!.height).toBe(was.height);
        expect(roomy.written).toEqual([]);
    });

    it('leaves two nodes without a picture that overlap in a record as they are, whatever the record keeps of rooms', async () => {
        const { dir, kept, rooms, keyOf } = await recordOfTheFix();
        // `report` piled onto `paint`, neither of them a picture node.
        const paint = kept.get(keyOf('paint'))!;
        const piled = new Map(kept);
        piled.set(keyOf('report'), { x: paint.x + 10, y: paint.y + 10 });
        for (const recorded of [undefined, rooms]) {
            const reopened = await editor(dir, piled, undefined, ['shown'], true, recorded);
            expect(overlaps(reopened.root)).toEqual(['paint / report']);
            expect(reopened.meta.hasPersistedLayout).toBe(true);
            expect(collectNodePositions(reopened.root)).toEqual(piled);
        }
    });
});
