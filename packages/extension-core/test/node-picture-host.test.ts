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
import { execFileSync } from 'node:child_process';
import { closeSync, constants as fsConstants, openSync } from 'node:fs';
import { NODE_PICTURE_BYTES_MESSAGE, NODE_PICTURES_VIEW_OPTION, NodePictureRule } from '@dialogram/shared';
import { NodePictureHost, nodePictureEnvironment, type PictureHandle, type PictureHostEnvironment } from '../src/extension/diagram/node-picture-host';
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
        open: file => fs.open(file, 'r'),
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

/** A FIFO at `file`, made by `mkfifo`; false where the platform has none. */
function madeFifo(file: string): boolean {
    try {
        execFileSync('mkfifo', [file], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

/**
 * `work`'s answer, or a failure after `ms`. Either way every reader left
 * blocked on the FIFO at `fifo` is let go (a writer opened and closed at
 * once, again while `work` has not settled, for at most two seconds), so
 * that a regression fails the test and holds no thread of the pool.
 */
async function boundedOnFifo<T>(fifo: string, work: Promise<T>, ms = 2000): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const settling = work.then(() => { settled = true; }, () => { settled = true; });
    try {
        return await Promise.race([work, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting on the FIFO after ${ms} ms`)), ms); })]);
    } finally {
        clearTimeout(timer);
        for (const until = Date.now() + 2000; !settled && Date.now() < until; await new Promise(resolve => setTimeout(resolve, 25))) {
            try {
                closeSync(openSync(fifo, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK));
            } catch {
                // ENXIO: no reader is waiting on it now.
            }
        }
        await Promise.race([settling, new Promise(resolve => setTimeout(resolve, 100))]);
    }
}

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

    /** The machine's files, counting the bytes read through each handle and the handles open at once. */
    function counting(trusted: boolean, folders: string[]) {
        const seen = { bytesRead: 0, open: 0, mostOpen: 0 };
        const env = environment(trusted, folders, {
            open: async file => {
                const handle = await fs.open(file, 'r');
                seen.open++;
                seen.mostOpen = Math.max(seen.mostOpen, seen.open);
                return {
                    stat: () => handle.stat(),
                    read: async (buffer, offset, length, position) => {
                        const result = await handle.read(buffer, offset, length, position);
                        seen.bytesRead += result.bytesRead;
                        return result;
                    },
                    close: async () => { seen.open--; await handle.close(); }
                } satisfies PictureHandle;
            }
        });
        return { env, seen };
    }

    it('are refused over the byte limit, without the file being read, and over the side limit', async () => {
        const { workspace } = await layout();
        const big = path.join(workspace, 'big.png');
        await fs.writeFile(big, png(16, 16));
        await fs.truncate(big, NodePictureRule.MAX_BYTES + 1);
        const { env, seen } = counting(true, [workspace]);
        const host = new NodePictureHost(env);
        host.publish('c1', [big]);
        expect(refusalOf(await host.read('c1', 'r', big))).toBe('too-large');
        expect(seen.bytesRead).toBe(0);

        const wide = path.join(workspace, 'wide.png');
        await fs.writeFile(wide, png(NodePictureRule.MAX_SIDE_PX + 1, 16));
        host.publish('c1', [wide]);
        expect(refusalOf(await host.read('c1', 'r', wide))).toBe('too-large');
    });

    it('are refused, unread, for a file swapped for a larger one after the server looked', async () => {
        const { workspace, inside } = await layout();
        const { env, seen } = counting(true, [workspace]);
        const host = new NodePictureHost(env);
        host.publish('c1', [inside]);
        const larger = path.join(workspace, 'larger.png');
        await fs.writeFile(larger, png(16, 16));
        await fs.truncate(larger, NodePictureRule.MAX_BYTES + 1024);
        await fs.rename(larger, inside);
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('too-large');
        expect(seen.bytesRead).toBe(0);
    });

    it('are refused at the first byte past the size the file had when opened: one that grows is never read whole', async () => {
        const { workspace, inside } = await layout();
        let served = 0;
        // Says 33 bytes, and has 60 MiB to give.
        const growing: PictureHandle = {
            stat: async () => ({ isFile: () => true, size: 33 }),
            read: async (buffer, offset, length) => {
                const given = Math.min(length, 60 * 1024 * 1024 - served);
                buffer.set(png(8, 8).subarray(0, Math.min(given, 33)).subarray(0, given), offset);
                served += given;
                return { bytesRead: given };
            },
            close: async () => undefined
        };
        const host = new NodePictureHost(environment(true, [workspace], { open: async () => growing }));
        host.publish('c1', [inside]);
        expect(refusalOf(await host.read('c1', 'r', inside))).toBe('unreadable');
        expect(served).toBe(34);
    });

    it(`read ${NodePictureRule.IN_FLIGHT_AT_MOST} files at most at once (NodePictureRule.IN_FLIGHT_AT_MOST), the others waiting their turn`, async () => {
        expect(NodePictureRule.IN_FLIGHT_AT_MOST).toBe(2);
        const { workspace } = await layout();
        const files: string[] = [];
        for (let i = 0; i < 20; i++) {
            files.push(path.join(workspace, `p${i}.png`));
            await fs.writeFile(files[i], png(32, 32));
        }
        const { env, seen } = counting(true, [workspace]);
        const host = new NodePictureHost(env);
        host.publish('c1', files.slice(0, 10));
        host.publish('c2', files.slice(10));
        const answers = await Promise.all(files.map((file, i) => host.read(i < 10 ? 'c1' : 'c2', `r${i}`, file)));
        expect(answers.every(answer => answer.payload.ok)).toBe(true);
        expect(seen.mostOpen).toBe(2);
        expect(host.readsNow()).toEqual({ reading: 0, waiting: 0 });
        // A refused request takes no turn, and a failed read gives its turn back.
        const failing = new NodePictureHost(environment(true, [workspace], { open: async () => { throw new Error('EIO'); } }));
        failing.publish('c1', files);
        const refused = await Promise.all(files.map((file, i) => failing.read('c1', `f${i}`, file)));
        expect(refused.map(refusalOf)).toEqual(files.map(() => 'unreadable'));
        expect(failing.readsNow()).toEqual({ reading: 0, waiting: 0 });
    });

    it('do not follow a link that is the last part of the path, once it is resolved', async () => {
        const { workspace, away } = await layout();
        // A file that turns into a link between the check and the open is not read through it.
        const env = nodePictureEnvironment({ workspace: { isTrusted: true, workspaceFolders: [] } });
        const link = path.join(workspace, 'now-a-link.png');
        await fs.symlink(away, link);
        await expect(env.open(link)).rejects.toThrow();
    });

    it('take a workspace folder that is itself a link as the folder it leads to', async () => {
        const real = await tempDir();
        const holder = await tempDir();
        const folderLink = path.join(holder, 'workspace');
        await fs.symlink(real, folderLink);
        const picture = path.join(folderLink, 'out.png');
        await fs.writeFile(picture, png(16, 16));
        const host = new NodePictureHost(environment(false, [folderLink]));
        host.publish('c1', [picture]);
        expect((await host.read('c1', 'r', picture)).payload.ok).toBe(true);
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

describe('a FIFO at a published path', () => {
    it('is refused as no picture at once, and gives its read turn back', async () => {
        const dir = await tempDir();
        const fifo = path.join(dir, 'painted.png');
        if (!madeFifo(fifo)) {
            return; // no mkfifo here (Windows): nothing to check
        }
        const host = new NodePictureHost(nodePictureEnvironment({ workspace: { isTrusted: true, workspaceFolders: [] } }));
        host.publish('c', [fifo]);
        const answers = await boundedOnFifo(fifo, Promise.all([host.read('c', 'r1', fifo), host.read('c', 'r2', fifo), host.read('c', 'r3', fifo)]));
        expect(answers.map(refusalOf)).toEqual(['not-a-picture', 'not-a-picture', 'not-a-picture']);
        expect(host.readsNow()).toEqual({ reading: 0, waiting: 0 });
    });
});
