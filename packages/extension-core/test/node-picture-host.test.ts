/**
 * The host hands a webview the bytes of a node's picture only when the server
 * published that file for that webview's model, and only when the file, read
 * now, is a picture within the limits; in a workspace that is not trusted,
 * only a file inside the workspace's folders, links followed
 * (node-picture-host.ts). Each refusal is held here with the answer the
 * webview gets, which is what the node then shows (diagram-client
 * node-picture-view.ts: "cannot be read").
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { NODE_PICTURE_BYTES_MESSAGE, NODE_PICTURES_VIEW_OPTION, NodePictureRule } from '@dialogram/shared';
import { NodePictureHost, type PictureHostEnvironment } from '../src/extension/diagram/node-picture-host';
import { viewOptionsOfProfile } from '../src/extension/diagram/view-options-host';

const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'picture-host-')));
    dirs.push(dir);
    return dir;
}

const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const png = (width: number, height: number): Uint8Array =>
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(width), ...u32(height), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 10, 0, 0, 0, 0]);

/** The machine as it is, but for the trust and the folders, which the test says. */
function environment(trusted: boolean, folders: string[], over: Partial<PictureHostEnvironment> = {}): PictureHostEnvironment {
    return {
        trusted: () => trusted,
        workspaceFolders: () => folders,
        realpath: file => fs.realpath(file),
        stat: file => fs.stat(file),
        readFile: async file => new Uint8Array(await fs.readFile(file)),
        ...over
    };
}

/** A workspace with a picture in it, and a folder outside it with another. */
async function layout(): Promise<{ workspace: string; outside: string; inside: string; away: string }> {
    const workspace = await tempDir();
    const outside = await tempDir();
    const inside = path.join(workspace, 'out.png');
    const away = path.join(outside, 'secret.png');
    await fs.writeFile(inside, png(64, 64));
    await fs.writeFile(away, png(64, 64));
    return { workspace, outside, inside, away };
}

const refusalOf = (answer: any): string | undefined => (answer.payload.ok ? undefined : answer.payload.refusal);

describe('the bytes of a node picture (NodePictureHost)', () => {
    it('are handed over for a published picture, with its type and every byte', async () => {
        const { workspace, inside } = await layout();
        const host = new NodePictureHost(environment(false, [workspace]));
        host.publish('c1', [inside]);
        const answer = await host.read('c1', 'r1', inside);
        expect(answer.type).toBe(NODE_PICTURE_BYTES_MESSAGE);
        expect(answer.payload).toMatchObject({ requestId: 'r1', ok: true, mimeType: 'image/png' });
        expect(Array.from((answer.payload as any).bytes)).toEqual(Array.from(png(64, 64)));
    });

    it('are refused for a path the server did not publish, or published for another webview', async () => {
        const { workspace, inside } = await layout();
        const host = new NodePictureHost(environment(true, [workspace]));
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('not-published');
        host.publish('c2', [inside]);
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('not-published');
        expect(refusalOf(await host.read('c1', 'r', 42))).toBe('not-published');
        // Published, then no more: the model changed.
        host.publish('c1', [inside]);
        host.publish('c1', []);
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('not-published');
        // A closed editor's pictures go with it.
        host.forget('c2');
        expect(refusalOf(await host.read('c2', 'r', inside))).toBe('not-published');
    });

    it('are refused for a URL, which the server never publishes', async () => {
        const host = new NodePictureHost(environment(true, []));
        for (const url of ['https://example.org/a.png', 'data:image/png;base64,iVBORw0KGgo=', 'file:///etc/passwd']) {
            expect(refusalOf(await host.read('c1', 'r', url)), url).toBe('not-published');
        }
    });

    it('are refused outside the workspace when it is not trusted, and handed over when it is', async () => {
        const { workspace, away } = await layout();
        const untrusted = new NodePictureHost(environment(false, [workspace]));
        untrusted.publish('c1', [away]);
        expect(refusalOf(await untrusted.read('c1', 'r', away))).toBe('outside-workspace');
        const trusted = new NodePictureHost(environment(true, [workspace]));
        trusted.publish('c1', [away]);
        expect((await trusted.read('c1', 'r', away)).payload.ok).toBe(true);
        // No folder open: nothing is inside.
        const none = new NodePictureHost(environment(false, []));
        none.publish('c1', [away]);
        expect(refusalOf(await none.read('c1', 'r', away))).toBe('outside-workspace');
    });

    it('are refused for a link inside the workspace to a file outside it, when it is not trusted', async () => {
        const { workspace, away } = await layout();
        const link = path.join(workspace, 'looks-inside.png');
        await fs.symlink(away, link);
        const folderLink = path.join(workspace, 'elsewhere');
        await fs.symlink(path.dirname(away), folderLink);
        const viaFolder = path.join(folderLink, 'secret.png');
        const host = new NodePictureHost(environment(false, [workspace]));
        host.publish('c1', [link, viaFolder]);
        expect(refusalOf(await host.read('c1', 'r', link))).toBe('outside-workspace');
        expect(refusalOf(await host.read('c1', 'r', viaFolder))).toBe('outside-workspace');
        // A sibling folder whose name starts as the workspace's is not inside it.
        const sibling = `${workspace}-other`;
        dirs.push(sibling);
        await fs.mkdir(sibling);
        await fs.writeFile(path.join(sibling, 'a.png'), png(4, 4));
        host.publish('c1', [path.join(sibling, 'a.png')]);
        expect(refusalOf(await host.read('c1', 'r', path.join(sibling, 'a.png')))).toBe('outside-workspace');
    });

    it('are refused for an SVG, a text, a video or a file whose bytes are no picture, whatever its name', async () => {
        const { workspace } = await layout();
        const files: Record<string, Uint8Array | string> = {
            'drawing.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            'drawing.png': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            'notes.png': 'plain text',
            'clip.mp4': new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])
        };
        const host = new NodePictureHost(environment(true, [workspace]));
        for (const [name, bytes] of Object.entries(files)) {
            const file = path.join(workspace, name);
            await fs.writeFile(file, bytes);
            host.publish('c1', [file]);
            expect(refusalOf(await host.read('c1', 'r', file)), name).toBe('not-a-picture');
        }
        // A folder named as a picture.
        await fs.mkdir(path.join(workspace, 'folder.png'));
        host.publish('c1', [path.join(workspace, 'folder.png')]);
        expect(refusalOf(await host.read('c1', 'r', path.join(workspace, 'folder.png')))).toBe('not-a-picture');
    });

    it('are read now: a picture replaced since the server looked is checked as it is', async () => {
        const { workspace, inside } = await layout();
        const host = new NodePictureHost(environment(true, [workspace]));
        host.publish('c1', [inside]);
        await fs.writeFile(inside, '<svg/>');
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('not-a-picture');
        await fs.rm(inside);
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('missing');
    });

    it('are refused over the byte limit, without the file being read, and over the side limit', async () => {
        const { workspace, inside } = await layout();
        let read = false;
        const big = new NodePictureHost(environment(true, [workspace], {
            stat: async () => ({ isFile: () => true, size: NodePictureRule.MAX_BYTES + 1 }),
            readFile: async () => { read = true; return png(4, 4); }
        }));
        big.publish('c1', [inside]);
        expect(refusalOf(await big.read('c1', 'r', inside))).toBe('too-large');
        expect(read).toBe(false);

        const wide = path.join(workspace, 'wide.png');
        await fs.writeFile(wide, png(NodePictureRule.MAX_SIDE_PX + 1, 16));
        const host = new NodePictureHost(environment(true, [workspace]));
        host.publish('c1', [wide]);
        expect(refusalOf(await host.read('c1', 'r', wide))).toBe('too-large');
    });

    it('hands a GIF over as a GIF, for its first frame to be drawn', async () => {
        const { workspace } = await layout();
        const file = path.join(workspace, 'loop.gif');
        await fs.writeFile(file, gif);
        const host = new NodePictureHost(environment(false, [workspace]));
        host.publish('c1', [file]);
        expect((await host.read('c1', 'r', file)).payload).toMatchObject({ ok: true, mimeType: 'image/gif' });
    });
});

describe('the view option of the pictures', () => {
    const Service = class {} as any;

    it('is added after the profile\'s own groups when its nodes show pictures, checked', () => {
        const own = [{ id: 'mine', label: 'Mine', items: [{ id: 'a', label: 'A', checked: true }] }];
        const taken = viewOptionsOfProfile({
            viewOptions: { groups: own },
            storageOptions: { keepLayoutRecord: false, nodePictures: [{ family: 'x', from: 'inputs' }] }
        }, Service);
        expect(taken.groups?.map(group => group.id)).toEqual(['mine', NODE_PICTURES_VIEW_OPTION.id]);
        expect(taken.groups?.[1].items[0]).toMatchObject({ id: 'on-nodes', label: 'Pictures on nodes', checked: true });
    });

    it('is not there for a profile whose nodes show none: the groups are the profile\'s, as before', () => {
        const own = [{ id: 'mine', label: 'Mine', items: [] }];
        expect(viewOptionsOfProfile({ viewOptions: { groups: own }, storageOptions: { keepLayoutRecord: false } }, Service).groups).toBe(own);
        expect(viewOptionsOfProfile({ storageOptions: { keepLayoutRecord: false, nodePictures: [] } }, Service).groups).toBeUndefined();
    });
});
