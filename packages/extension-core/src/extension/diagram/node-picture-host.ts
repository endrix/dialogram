/**
 * The bytes of the pictures a diagram's nodes show, handed to its webview.
 *
 * The webview asks for a picture by its path (`dialogram.picture.read`,
 * shared `node-picture.ts`); the host answers with its bytes, or with why
 * not (`dialogram.picture.bytes`). Nothing is added to the webview's
 * resource roots and its content security policy is unchanged: the webview
 * makes a small copy of the picture and draws it as a `data:` image, which
 * the policy already allows, and which an export of the drawing carries.
 *
 * The host hands over a file only when all of these hold:
 *
 * - the server published it for that webview's model, as a picture a node
 *   of it draws (`NodePictureSink`): a path the webview names otherwise is
 *   refused;
 * - in a workspace that is not trusted, the file, every link on its way
 *   followed, is inside one of the workspace's folders;
 * - it is a regular file, not larger than `NodePictureRule.MAX_BYTES`;
 * - its bytes, read now, start as a PNG, a JPEG, a WebP or a GIF does, of
 *   no more than `NodePictureRule.MAX_SIDE_PX` a side.
 *
 * The checks are made on the file as it is read, not as the server found
 * it: the file may have changed since.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
    isDrawablePicture,
    NODE_PICTURE_BYTES_MESSAGE,
    NodePictureRule,
    PICTURE_MIME_TYPES,
    sniffPicture,
    withinPictureSides,
    type NodePictureBytesMessage,
    type NodePictureRefusal
} from '@dialogram/shared';

/** What the reader needs of the machine, for a test to stand in for. */
export interface PictureHostEnvironment {
    /** Whether the workspace is trusted (`vscode.workspace.isTrusted`). */
    trusted(): boolean;
    /** The workspace's folders, as paths on disk. */
    workspaceFolders(): string[];
    realpath(file: string): Promise<string>;
    stat(file: string): Promise<{ isFile(): boolean; size: number }>;
    readFile(file: string): Promise<Uint8Array>;
}

export const nodePictureEnvironment = (vscode: {
    workspace: { isTrusted: boolean; workspaceFolders?: readonly { uri: { scheme: string; fsPath: string } }[] };
}): PictureHostEnvironment => ({
    trusted: () => vscode.workspace.isTrusted,
    workspaceFolders: () => (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath),
    realpath: file => fs.realpath(file),
    stat: file => fs.stat(file),
    readFile: async file => new Uint8Array(await fs.readFile(file))
});

/** Whether `file` is `folder` or under it. */
function isInside(file: string, folder: string): boolean {
    const relative = path.relative(folder, file);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The pictures each client's model shows, as the server published them, and the reading of their bytes. */
export class NodePictureHost {
    private readonly published = new Map<string, Set<string>>();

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

    /** The answer to a client's request for the picture at `file`. */
    async read(clientId: string, requestId: string, file: unknown): Promise<NodePictureBytesMessage> {
        const refuse = (refusal: NodePictureRefusal): NodePictureBytesMessage => ({
            type: NODE_PICTURE_BYTES_MESSAGE,
            payload: { requestId, ok: false, refusal }
        });
        if (typeof file !== 'string' || !this.published.get(clientId)?.has(file)) {
            return refuse('not-published');
        }
        let real: string;
        try {
            real = await this.environment.realpath(file);
        } catch {
            return refuse('missing');
        }
        if (!this.environment.trusted()) {
            const folders = this.environment.workspaceFolders();
            const realFolders = await Promise.all(folders.map(folder => this.environment.realpath(folder).catch(() => folder)));
            if (!realFolders.some(folder => isInside(real, folder))) {
                return refuse('outside-workspace');
            }
        }
        try {
            const stat = await this.environment.stat(real);
            if (!stat.isFile()) {
                return refuse('not-a-picture');
            }
            if (stat.size > NodePictureRule.MAX_BYTES) {
                return refuse('too-large');
            }
            const bytes = await this.environment.readFile(real);
            if (bytes.length > NodePictureRule.MAX_BYTES) {
                return refuse('too-large');
            }
            const sniffed = sniffPicture(bytes.subarray(0, NodePictureRule.HEADER_BYTES));
            if (!isDrawablePicture(sniffed)) {
                return refuse('not-a-picture');
            }
            if (!withinPictureSides(sniffed)) {
                return refuse('too-large');
            }
            return {
                type: NODE_PICTURE_BYTES_MESSAGE,
                payload: { requestId, ok: true, mimeType: PICTURE_MIME_TYPES[sniffed.format], bytes }
            };
        } catch {
            return refuse('unreadable');
        }
    }
}
