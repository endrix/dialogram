/**
 * The bytes of the pictures a diagram's nodes show, handed to its webview.
 *
 * The webview asks for a picture by its path (`dialogram.picture.read`,
 * shared `node-picture.ts`); the host answers with its bytes, or with why
 * not (`dialogram.picture.bytes`). Nothing is added to the webview's
 * resource roots and its content security policy is unchanged: the webview
 * makes a small copy of the picture and draws it as a `data:` image, which
 * the policy already allows, and which an export of the drawing carries. A
 * sound is handed over the same way and played from a `blob:` address made of
 * those bytes, the one kind of address the policy lets media play from.
 *
 * The host hands over a file only when all of these hold:
 *
 * - the server published it for that webview's model, as a picture a node
 *   of it draws or a sound it plays (`NodePictureSink`): a path the webview names otherwise is
 *   refused;
 * - in a workspace that is not trusted, the file, every link on its way
 *   followed, is inside one of the workspace's folders;
 * - it is a regular file, not larger than `NodePictureRule.MAX_BYTES`;
 * - its bytes, read now, start as a PNG, a JPEG, a WebP or a GIF does, of
 *   no more than `NodePictureRule.MAX_SIDE_PX` a side, or as a WAV, an MP3,
 *   an Ogg or a FLAC does.
 *
 * The checks are made on the file as it is read, not as the server found
 * it: the file may have changed since. The file is opened once (its last
 * link not followed, where the system can say so), and its size and its
 * bytes are those of the open file: one swapped for a larger file is
 * refused by its size, and one that grows while it is read is refused at
 * the first byte past the size it had when opened, never read whole.
 *
 * At most `NodePictureRule.IN_FLIGHT_AT_MOST` files are read at once, by
 * every webview together; the others wait their turn as paths.
 */
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import {
    isDrawablePicture,
    NODE_PICTURE_BYTES_MESSAGE,
    NodePictureRule,
    PICTURE_MIME_TYPES,
    sniffPicture,
    sniffSound,
    SOUND_MIME_TYPES,
    withinPictureSides,
    type NodePictureBytesMessage,
    type NodePictureRefusal
} from '@dialogram/shared';

/** An open file, as much of `fs.promises.FileHandle` as the reader uses. */
export interface PictureHandle {
    stat(): Promise<{ isFile(): boolean; size: number }>;
    read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
    close(): Promise<void>;
}

/** What the reader needs of the machine, for a test to stand in for. */
export interface PictureHostEnvironment {
    /** Whether the workspace is trusted (`vscode.workspace.isTrusted`). */
    trusted(): boolean;
    /** The workspace's folders, as paths on disk. */
    workspaceFolders(): string[];
    realpath(file: string): Promise<string>;
    /** Open a file to read, not following a link that is its last part. */
    open(file: string): Promise<PictureHandle>;
}

/**
 * Read-only, not through a link that is the file's last part, and without
 * waiting, where the system has the flags (not on Windows): a FIFO or a
 * device put at a published path opens at once, and its `stat` refuses it
 * before any read, instead of holding a read turn until a writer comes.
 */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export const nodePictureEnvironment = (vscode: {
    workspace: { isTrusted: boolean; workspaceFolders?: readonly { uri: { scheme: string; fsPath: string } }[] };
}): PictureHostEnvironment => ({
    trusted: () => vscode.workspace.isTrusted,
    workspaceFolders: () => (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath),
    realpath: file => fs.realpath(file),
    open: file => fs.open(file, OPEN_FLAGS)
});

/** Whether `file` is `folder` or under it. */
function isInside(file: string, folder: string): boolean {
    const relative = path.relative(folder, file);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The bytes of an open file of `size` bytes, as it said when opened, or
 * `undefined` when it holds more than that or more than `limit`: no more
 * than `min(size, limit) + 1` bytes are ever read.
 */
export async function readBounded(handle: PictureHandle, size: number, limit: number): Promise<Uint8Array | undefined> {
    const expected = Math.min(size, limit);
    const buffer = new Uint8Array(expected);
    let total = 0;
    while (total < expected) {
        const { bytesRead } = await handle.read(buffer, total, expected - total, total);
        if (bytesRead === 0) {
            break;
        }
        total += bytesRead;
    }
    // A byte past the size it said: it grew since it was opened.
    const { bytesRead: past } = await handle.read(new Uint8Array(1), 0, 1, total);
    if (past > 0) {
        return undefined;
    }
    return total === expected ? buffer : buffer.slice(0, total);
}

/** The pictures each client's model shows, as the server published them, and the reading of their bytes. */
export class NodePictureHost {
    private readonly published = new Map<string, Set<string>>();
    private reading = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(private readonly environment: PictureHostEnvironment) {}

    /** What the server says a client's model shows now (`NodePictureSink`); it replaces what it said before. */
    publish(clientId: string, paths: readonly string[]): void {
        if (paths.length === 0) {
            this.published.delete(clientId);
        } else {
            this.published.set(clientId, new Set(paths));
        }
    }

    /** A client gone: nothing of it is handed over any more. */
    forget(clientId: string): void {
        this.published.delete(clientId);
    }

    /** How many files are being read now, and how many requests wait for their turn (tests). */
    readsNow(): { reading: number; waiting: number } {
        return { reading: this.reading, waiting: this.waiting.length };
    }

    /** The answer to a client's request for the picture at `file`. */
    async read(clientId: string, requestId: string, file: unknown): Promise<NodePictureBytesMessage> {
        const refuse = (refusal: NodePictureRefusal): NodePictureBytesMessage => ({
            type: NODE_PICTURE_BYTES_MESSAGE,
            payload: { requestId, ok: false, refusal }
        });
        if (typeof file !== 'string' || !this.published.get(clientId)?.has(file)) {
            return refuse('not-published');
        }
        await this.turn();
        try {
            const answer = await this.readNow(file);
            return typeof answer === 'string'
                ? refuse(answer)
                : { type: NODE_PICTURE_BYTES_MESSAGE, payload: { requestId, ok: true, ...answer } };
        } finally {
            this.done();
        }
    }

    /** Wait until fewer than `IN_FLIGHT_AT_MOST` files are being read. */
    private turn(): Promise<void> {
        if (this.reading < NodePictureRule.IN_FLIGHT_AT_MOST) {
            this.reading++;
            return Promise.resolve();
        }
        return new Promise(resolve => this.waiting.push(resolve));
    }

    /** A read is over: the next waiting one takes its place. */
    private done(): void {
        const next = this.waiting.shift();
        if (next) {
            next();
        } else {
            this.reading--;
        }
    }

    private async readNow(file: string): Promise<{ mimeType: string; bytes: Uint8Array } | NodePictureRefusal> {
        let real: string;
        try {
            real = await this.environment.realpath(file);
        } catch {
            return 'missing';
        }
        if (!this.environment.trusted()) {
            const folders = this.environment.workspaceFolders();
            const realFolders = await Promise.all(folders.map(folder => this.environment.realpath(folder).catch(() => folder)));
            if (!realFolders.some(folder => isInside(real, folder))) {
                return 'outside-workspace';
            }
        }
        let handle: PictureHandle;
        try {
            handle = await this.environment.open(real);
        } catch {
            return 'unreadable';
        }
        try {
            const stat = await handle.stat();
            if (!stat.isFile()) {
                return 'not-a-picture';
            }
            if (stat.size > NodePictureRule.MAX_BYTES) {
                return 'too-large';
            }
            const bytes = await readBounded(handle, stat.size, NodePictureRule.MAX_BYTES);
            if (!bytes) {
                // It grew while it was read: it is being written, and the
                // server's next look at it asks again.
                return 'unreadable';
            }
            const head = bytes.subarray(0, NodePictureRule.HEADER_BYTES);
            const sniffed = sniffPicture(head);
            const sound = sniffed ? undefined : sniffSound(head);
            if (sound) {
                return { mimeType: SOUND_MIME_TYPES[sound], bytes };
            }
            if (!isDrawablePicture(sniffed)) {
                return 'not-a-picture';
            }
            if (!withinPictureSides(sniffed)) {
                return 'too-large';
            }
            return { mimeType: PICTURE_MIME_TYPES[sniffed.format], bytes };
        } catch {
            return 'unreadable';
        } finally {
            await handle.close().catch(() => undefined);
        }
    }
}
