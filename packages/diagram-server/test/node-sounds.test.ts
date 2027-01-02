/**
 * A sound in a node's body, and what an empty body says will come, on the
 * server: which nodes of a product keep a room for a sound (`kinds`), how
 * large it is, what the first bytes of a file say, and that a product that
 * gives no kinds is drawn as it was.
 */
import 'reflect-metadata';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    NodePictureRule, nodePictureLabel, sniffPicture, sniffSound, takesPictureRoom, WorkflowDiagramMetadata,
    type NodePictureSpec
} from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';
import { applyNodePictures, pictureFactsOf, picturesArrived } from '../src/server/node-picture-facts';

const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'node-sounds-')));
    dirs.push(dir);
    return dir;
}

const text = (value: string): number[] => [...value].map(char => char.charCodeAt(0));
const WAV = new Uint8Array([...text('RIFF'), 36, 0, 0, 0, ...text('WAVEfmt '), 16, 0, 0, 0]);
const FLAC = new Uint8Array([...text('fLaC'), 0, 0, 0, 34]);
const OGG = new Uint8Array([...text('OggS'), 0, 2]);
const TAGGED_MP3 = new Uint8Array([...text('ID3'), 4, 0, 0]);
const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0]);

describe('the first bytes of a sound (sniffSound)', () => {
    it('say a WAV, a FLAC, an Ogg and an MP3, with a tag or without', () => {
        expect([WAV, FLAC, OGG, TAGGED_MP3, MP3].map(sniffSound)).toEqual(['wav', 'flac', 'ogg', 'mp3', 'mp3']);
        // None of them is a picture or a video, which are looked for first.
        expect([WAV, FLAC, OGG, TAGGED_MP3, MP3].map(sniffPicture)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });

    it('are none in a text, a WebP, a UTF-16 mark, an AAC frame or a header cut short', () => {
        const none = [
            text('hello'), [...text('RIFF'), 0, 0, 0, 0, ...text('WEBP')], [0xff, 0xfe, 0x41, 0x00], [0xff, 0xf1, 0x50, 0x80],
            [0xff, 0xfb, 0xf0, 0x00], [0xff, 0xfb, 0x9c, 0x00], [0xff, 0xfb], []
        ];
        expect(none.map(bytes => sniffSound(new Uint8Array(bytes)))).toEqual(none.map(() => undefined));
    });
});

const FAMILIES = [{ annotation: 'holder', color: '#4fa97a' }, { annotation: 'display', color: '#49a6b8' }];
const PICTURES: NodePictureSpec[] = [
    { family: 'holder', from: 'argument', argument: { annotation: 'display', name: 'file' } },
    { family: 'display', from: 'inputs', portTypes: ['.png', '.mp4'] }
];
const KINDS = { video: ['.mp4'], sound: ['.wav', '.mp3'] };
const SOUNDS = PICTURES.map(spec => ({ ...spec, kinds: KINDS }));

/** One holder of `file`, and one display fed by an output of `type` and `ext`. */
function documentOf(file: string, port: { type?: string; ext?: string } = { type: 'File', ext: '.wav' }, meta?: Record<string, unknown>): PyGraphDocument {
    return {
        version: '1',
        graph: {
            id: 'g',
            nodes: [
                {
                    id: 'n:held', kind: 'task', label: 'held', type: 'Held', scope: 'root',
                    ports: [{ id: 'p:held:out', name: 'out', direction: 'out', type: 'File' }],
                    meta: { definitionAnnotations: [{ name: 'holder' }, { name: 'display', arguments: [{ name: 'file', value: `"${file}"` }] }] }
                },
                {
                    id: 'n:make', kind: 'task', label: 'make', type: 'Make', scope: 'root',
                    ports: [{ id: 'p:make:out', name: 'Out', direction: 'out', ...port }]
                },
                {
                    id: 'n:shown', kind: 'task', label: 'shown', type: 'Shown', scope: 'root',
                    ports: [{ id: 'p:shown:in', name: 'In', direction: 'in', type: 'File' }],
                    meta: { definitionAnnotations: [{ name: 'display' }], ...(meta ? { picture: meta } : {}) }
                }
            ],
            edges: [{ id: 'e1', from: 'p:make:out', to: 'p:shown:in', scope: 'root' }],
            subgraphs: [{ id: 'root', kind: 'workflow' }]
        }
    } as unknown as PyGraphDocument;
}

function drawn(doc: PyGraphDocument, specs: NodePictureSpec[], more: Record<string, unknown> = {}): { model: any; node: (name: string) => any; room: (name: string) => any } {
    const source = new GraphGModelSource({ settingsNamespace: 'x', operationPrefix: 'x', nodeFamilies: FAMILIES });
    const model = source.transform(doc, { pictures: { specs, families: FAMILIES, base: '/work', ...more } }).graph as any;
    const nodes = new Map<string, any>();
    const visit = (element: any): void => {
        const name = element?.args?.[WorkflowDiagramMetadata.ENTITY_NAME];
        if (name) nodes.set(name, element);
        (element?.children ?? []).forEach(visit);
    };
    visit(model);
    return { model, node: name => nodes.get(name), room: name => nodes.get(name).args[WorkflowDiagramMetadata.PICTURE_ROOM] };
}

describe('the room of a sound', () => {
    it('puts the port on a whole row of a normal node, so that the edge between them is straight', () => {
        const { node } = drawn(documentOf('a.txt'), SOUNDS);
        const portY = (name: string): number => (node(name).children as any[]).find(child => String(child.type).includes('port')).position.y;
        expect(Number.isInteger(portY('shown') - portY('make'))).toBe(true);
    });

    it('is kept from the first drawing where the port says a sound, low and no wider than a normal picture node', () => {
        const { node, room } = drawn(documentOf('a.txt'), SOUNDS);
        expect(room('shown')).toMatchObject({ kind: 'sound', sounds: true, inputs: ['In'], height: NodePictureRule.SOUND_HEIGHT_PX });
        expect(room('shown').width).toBeLessThanOrEqual(NodePictureRule.SOUND_WIDTH_PX);
        const cap = NodePictureRule.DEFAULT_SCALE * NodePictureRule.NORMAL_NODE_WIDTH_PX;
        expect(node('shown').size.width).toBeLessThanOrEqual(cap);
        expect(node('shown').size.height).toBeLessThan(cap);
        // In the middle, between the names' columns.
        const { x, width } = room('shown');
        expect(x).toBeGreaterThan(NodePictureRule.PADDING_PX);
        expect(x + width + NodePictureRule.PADDING_PX).toBeLessThanOrEqual(node('shown').size.width);
    });

    it('is kept for a file a node names, by the extensions the product gives', () => {
        expect(drawn(documentOf('voice.wav'), SOUNDS).room('held')).toMatchObject({ kind: 'sound', sounds: true, path: '/work/voice.wav' });
        expect(drawn(documentOf('voice.ogg'), SOUNDS).room('held')).toBeUndefined();
        const text = new Map([['/work/voice.wav', { state: 'unsupported' as const, notAFile: true as const }]]);
        expect(drawn(documentOf('voice.wav'), SOUNDS, { facts: text }).room('held')).toBeUndefined();
    });

    it('is none, and every byte of the model as it was, for a product that gives no kinds', () => {
        const { model, room } = drawn(documentOf('voice.wav'), PICTURES);
        expect(room('held')).toBeUndefined();
        expect(room('shown')).toBeUndefined();
        const clip = drawn(documentOf('a.png', { type: 'File', ext: '.mp4' }), PICTURES);
        expect(Object.keys(clip.room('shown')).sort()).toEqual(['height', 'inputs', 'width', 'x', 'y']);
        expect(JSON.stringify(model)).not.toContain('"sounds"');
    });

    it('is a picture\'s, with the kind said, for a video; and a picture says no kind', () => {
        const clip = drawn(documentOf('a.txt', { type: 'File', ext: '.mp4' }), SOUNDS).room('shown');
        const picture = drawn(documentOf('a.txt', { type: 'File(ext=".png")' }), SOUNDS).room('shown');
        expect(clip.kind).toBe('video');
        expect(picture.kind).toBeUndefined();
        expect({ width: clip.width, height: clip.height }).toEqual({ width: picture.width, height: picture.height });
    });

    it('is what a producer says of its own node', () => {
        expect(drawn(documentOf('a.txt', { type: 'File' }, { kind: 'sound' }), PICTURES).room('shown')).toMatchObject({ kind: 'sound', sounds: true });
        expect(drawn(documentOf('a.txt', { type: 'File' }, { kind: 'song' }), PICTURES).room('shown').kind).toBeUndefined();
    });

    it('is taken by a node no type of which says a sound once one reaches it', async () => {
        const dir = await tempDir();
        const file = path.join(dir, 'made.bin');
        await fs.writeFile(file, WAV);
        const doc = documentOf('a.txt', { type: 'File' });
        for (const [specs, arrives] of [[SOUNDS, true], [PICTURES, false]] as const) {
            const candidates = new Map<string, any>();
            const { model } = drawn(doc, specs, { candidates });
            const [id] = [...candidates].find(([, candidate]) => candidate.key === 'n:shown')!;
            const port = (function find(element: any): any { return element.id === id ? element : (element.children ?? []).map(find).find(Boolean); })(model).children
                .find((child: any) => child.args?.[WorkflowDiagramMetadata.PORT_NAME] === 'In');
            (function tokens(element: any): void {
                if (element.targetId === port.id) element.args = { ...element.args, [WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]: file };
                (element.children ?? []).forEach(tokens);
            })(model);
            const sounds = new Set<string>();
            expect(await picturesArrived(model, candidates, dir, undefined, sounds)).toEqual(arrives ? ['n:shown'] : []);
            expect([...sounds]).toEqual(arrives ? ['n:shown'] : []);
        }
        const grown = drawn(doc, SOUNDS, { grown: new Set(['n:shown']), grownSounds: new Set(['n:shown']) });
        expect(grown.room('shown')).toMatchObject({ kind: 'sound', height: NodePictureRule.SOUND_HEIGHT_PX });
    });
});

describe('a sound at a node\'s path', () => {
    it('is found by its bytes and handed to the host to give to the webview, only where the product shows sounds', async () => {
        const dir = await tempDir();
        const file = path.join(dir, 'made.wav');
        await fs.writeFile(file, WAV);
        expect((await pictureFactsOf(file)).state).toBe('sound');
        const model = (sounds?: true): any => ({
            id: 'root', children: [{ id: 'n', args: { [WorkflowDiagramMetadata.PICTURE_ROOM]: { x: 0, y: 0, width: 1, height: 1, path: file, ...(sounds ? { sounds } : {}) } } }]
        });
        const shows = model(true);
        expect(await applyNodePictures(shows, dir)).toEqual([file]);
        expect(shows.children[0].args[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'sound', path: file });
        const older = model();
        expect(await applyNodePictures(older, dir)).toEqual([]);
        expect(older.children[0].args[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'unsupported', path: file });
    });

    it('takes a room by the product\'s extensions alone', () => {
        expect(takesPictureRoom('/a.wav', undefined)).toBe(false);
        expect(takesPictureRoom('/a.wav', undefined, ['.wav'])).toBe(true);
        expect(takesPictureRoom('/a.wav', { state: 'sound' }, ['.wav'])).toBe(true);
        expect(takesPictureRoom('/a.txt', { state: 'sound' }, ['.wav'])).toBe(false);
        expect(takesPictureRoom('https://example.org/a.wav', undefined, ['.wav'])).toBe(false);
    });

    it.each([['no sounds', PICTURES], ['sounds', SOUNDS]])('is no picture under a picture\'s extension, and its node says so, in a product that shows %s', async (_shows, specs) => {
        const dir = await tempDir();
        const file = path.join(dir, 'made.png');
        await fs.writeFile(file, WAV);
        const facts = new Map([[file, await pictureFactsOf(file)]]);
        const { model, node, room } = drawn(documentOf(file), specs, { facts });
        expect(room('held')).toMatchObject({ path: file });
        expect(room('held').kind).toBeUndefined();
        expect(await applyNodePictures(model, dir)).toEqual([]);
        expect(node('held').args[WorkflowDiagramMetadata.PICTURE]).toMatchObject({ state: 'unsupported', path: file });
    });

    it('is said by its kind to a screen reader', () => {
        expect(nodePictureLabel('sound', { path: '/x/voice.wav' })).toBe('Sound: voice.wav');
        expect(nodePictureLabel('none', undefined, undefined, 'sound')).toBe('Sound: none yet');
        expect(nodePictureLabel('none', undefined, undefined, 'video')).toBe('Video: none yet');
        expect(nodePictureLabel('none')).toBe('Picture: none yet');
        expect(nodePictureLabel('missing', { path: '/x/voice.wav' }, undefined, 'sound')).toBe('Sound not found: voice.wav');
    });
});
