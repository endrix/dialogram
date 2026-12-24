/**
 * The small copies of the pictures nodes show.
 *
 * A node draws its picture from a copy at the size it is drawn, made here: the
 * host hands the picture's bytes over (`dialogram.picture.read`, answered by
 * `dialogram.picture.bytes`; extension-core `node-picture-host.ts`), and the
 * webview decodes them at that size (`createImageBitmap` with a resize) and
 * keeps the copy as a `data:` URL. The webview's content security policy
 * already allows `data:` images, so nothing is added to its resource roots,
 * and an export of the drawing carries the copies as they are.
 *
 * A copy is kept under the picture's path, modification time and size and
 * the size it is drawn at: a file that changes has another key and is read
 * again. At most {@link KEPT_AT_MOST} copies are kept, the least recently
 * drawn given up first. One picture is decoded at a time, so that a diagram
 * of many pictures holds one decoded picture at most.
 *
 * Asking is the view's (node-picture-view.ts): a copy not made yet is asked
 * for as the node is drawn, and the diagram is drawn again when it is made
 * or has failed ({@link setPictureRedraw}).
 */
import {
    isNodePictureBytesMessage,
    NODE_PICTURE_READ_MESSAGE,
    type NodePictureFacts,
    type NodePictureRefusal
} from '@dialogram/shared';
import { VscodeUi } from './vscode-ui';

/** The most copies kept. */
export const KEPT_AT_MOST = 200;
/** How long the host has to answer: an older host does not know the request, and never answers. */
export const ANSWER_WITHIN_MS = 15_000;
/** The most device pixels a copy has for each pixel it is drawn at. */
export const PIXEL_RATIO_AT_MOST = 2;

/** A copy: made (its `data:` URL), being made, or not to be made (and why). */
export type Thumbnail =
    | { state: 'ready'; src: string }
    | { state: 'loading' }
    | { state: 'failed'; reason: NodePictureRefusal | 'not-answered' | 'not-decoded' };

/** Turns a picture's bytes into a `data:` URL of `size`, or throws. */
export type PictureDecoder = (bytes: Uint8Array, mimeType: string, size: { width: number; height: number }) => Promise<string>;

/** What the module needs of the webview, for a test to stand in for. */
export interface ThumbnailEnvironment {
    post(message: unknown): boolean;
    onMessage(handler: (message: unknown) => void): () => void;
    decode: PictureDecoder;
    pixelRatio(): number;
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

/**
 * The browser's own decoding, at the size asked: `createImageBitmap` with
 * `resizeWidth` and `resizeHeight` (a GIF at its first frame), drawn on a
 * canvas and kept as a PNG `data:` URL.
 */
export const browserDecoder: PictureDecoder = async (bytes, mimeType, size) => {
    const blob = new Blob([bytes as BlobPart], { type: mimeType });
    const bitmap = await createImageBitmap(blob, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' });
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        if (!context) {
            throw new Error('no 2d context');
        }
        context.drawImage(bitmap, 0, 0);
        return canvas.toDataURL('image/png');
    } finally {
        bitmap.close();
    }
};

const browserEnvironment = (): ThumbnailEnvironment => ({
    post: message => VscodeUi.instance.post(message),
    onMessage: handler => VscodeUi.instance.onMessage(handler),
    decode: browserDecoder,
    pixelRatio: () => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
});

type Pending = { key: string; size: { width: number; height: number }; timer: unknown };

let environment: ThumbnailEnvironment | undefined;
let stopListening: (() => void) | undefined;
const copies = new Map<string, Thumbnail>();
const pending = new Map<string, Pending>();
let decoding: Promise<void> = Promise.resolve();
let redraw: (() => void) | undefined;
let nextRequest = 0;
const settledListeners = new Set<() => void>();

/** Draw the diagram again when a copy is made or has failed (the container's dispatcher, once there is one). */
export function setPictureRedraw(next: (() => void) | undefined): void {
    redraw = next;
}

/** Use `next` in place of the webview (tests); `undefined` puts the webview back. Forgets every copy. */
export function setThumbnailEnvironment(next: ThumbnailEnvironment | undefined): void {
    stopListening?.();
    stopListening = undefined;
    environment = next;
    copies.clear();
    for (const request of pending.values()) {
        next?.clearTimeout(request.timer);
    }
    pending.clear();
    decoding = Promise.resolve();
}

function env(): ThumbnailEnvironment {
    if (!environment) {
        environment = browserEnvironment();
    }
    if (!stopListening) {
        stopListening = environment.onMessage(answer);
    }
    return environment;
}

/** The size of a copy drawn at `drawn`: in device pixels, never more than the picture's own. */
export function copySize(drawn: { width: number; height: number }, picture: { width?: number; height?: number }): { width: number; height: number } {
    const ratio = Math.min(PIXEL_RATIO_AT_MOST, Math.max(1, env().pixelRatio()));
    let width = Math.max(1, Math.round(drawn.width * ratio));
    let height = Math.max(1, Math.round(drawn.height * ratio));
    if (picture.width && picture.height && (width > picture.width || height > picture.height)) {
        width = picture.width;
        height = picture.height;
    }
    return { width, height };
}

/** The key a copy is kept under. */
function keyOf(facts: NodePictureFacts, size: { width: number; height: number }): string {
    return [facts.path ?? '', facts.mtimeMs ?? '', facts.bytes ?? '', size.width, size.height].join('\u0000');
}

function keep(key: string, thumbnail: Thumbnail): void {
    copies.delete(key);
    copies.set(key, thumbnail);
    while (copies.size > KEPT_AT_MOST) {
        copies.delete(copies.keys().next().value as string);
    }
}

function settled(): void {
    redraw?.();
    if (pending.size === 0) {
        for (const listener of [...settledListeners]) {
            listener();
        }
    }
}

/**
 * The copy of the picture `facts` names, drawn at `drawn`: ready, being made
 * (and asked for now, if it was not), or failed. Only a picture the server
 * found to be one (`image`, `animated`) is asked for.
 */
export function thumbnailOf(facts: NodePictureFacts, drawn: { width: number; height: number }): Thumbnail {
    if ((facts.state !== 'image' && facts.state !== 'animated') || !facts.path) {
        return { state: 'failed', reason: 'not-a-picture' };
    }
    const size = copySize(drawn, facts);
    const key = keyOf(facts, size);
    const known = copies.get(key);
    if (known) {
        // Recently drawn: the last to be given up.
        copies.delete(key);
        copies.set(key, known);
        return known;
    }
    const requestId = `picture-${++nextRequest}`;
    const environment = env();
    const timer = environment.setTimeout(() => {
        if (pending.delete(requestId)) {
            keep(key, { state: 'failed', reason: 'not-answered' });
            settled();
        }
    }, ANSWER_WITHIN_MS);
    pending.set(requestId, { key, size, timer });
    keep(key, { state: 'loading' });
    if (!environment.post({ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId, path: facts.path } })) {
        environment.clearTimeout(timer);
        pending.delete(requestId);
        keep(key, { state: 'failed', reason: 'not-answered' });
    }
    return copies.get(key)!;
}

function answer(message: unknown): void {
    if (!isNodePictureBytesMessage(message)) {
        return;
    }
    const payload = message.payload;
    const request = pending.get(payload.requestId);
    if (!request) {
        return;
    }
    env().clearTimeout(request.timer);
    if (payload.ok === false) {
        pending.delete(payload.requestId);
        keep(request.key, { state: 'failed', reason: payload.refusal });
        settled();
        return;
    }
    const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes as ArrayBufferLike);
    // One at a time: each waits for the one before.
    decoding = decoding.then(async () => {
        try {
            const src = await env().decode(bytes, payload.mimeType, request.size);
            keep(request.key, { state: 'ready', src });
        } catch {
            keep(request.key, { state: 'failed', reason: 'not-decoded' });
        } finally {
            pending.delete(payload.requestId);
            settled();
        }
    });
}

/**
 * Resolves once no copy is being made, or after `withinMs`: an export waits
 * for the copies its drawing asked for, and not for ever.
 */
export function whenPicturesSettled(withinMs = 5000): Promise<void> {
    if (pending.size === 0) {
        return Promise.resolve();
    }
    return new Promise(resolve => {
        const done = (): void => {
            settledListeners.delete(done);
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(done, withinMs);
        settledListeners.add(done);
    });
}

/** How many copies are kept and asked for (tests). */
export function thumbnailCounts(): { kept: number; pending: number } {
    return { kept: copies.size, pending: pending.size };
}

/**
 * Whether copies were being made, once they are made (or after `withinMs`):
 * an export draws again then, with them.
 */
export async function picturesPending(withinMs = 5000): Promise<boolean> {
    if (pending.size === 0) {
        return false;
    }
    await whenPicturesSettled(withinMs);
    return true;
}
