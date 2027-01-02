/**
 * What is at a picture's path, as a node shows it (`wf:picture`), and the
 * pass that says it of every picture node of a model.
 *
 * A file is read only when it is a regular file on this machine's disk,
 * not larger than `NodePictureRule.MAX_BYTES`, and then only its first
 * `NodePictureRule.HEADER_BYTES`, for its kind and size
 * (`sniffPicture`). A URL is never read, and a path to another machine is
 * not even looked at (no `stat`) unless it is on the network share the
 * diagram's own file is on (`isAnotherMachinesPath`): opening a diagram
 * connects to no host its text names. What a file is, is kept by its
 * path, modification time and size: a run asks for the model at every
 * firing, and a picture that did not change is not read again.
 *
 * The paths found to be pictures a node draws are the only ones the host
 * hands the bytes of to the webview (`NodePictureSink`): what the server
 * publishes here is the list it reads them from.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
    hasExtension,
    isAnotherMachinesPath,
    isDrawablePicture,
    isRemotePicturePath,
    NodePictureRule,
    PICTURE_EXTENSIONS,
    sniffPicture,
    sniffSound,
    withinPictureSides,
    WorkflowDiagramMetadata,
    type NodePictureFacts,
    type NodePictureRoom
} from '@dialogram/shared';
import { filePathOfUri, type PathApi } from '../model/node-pictures';

/** The host's side: the picture files a client's model now shows (`clientId`), which it may hand the bytes of. */
export type NodePictureSink = (clientId: string, paths: string[]) => void;

export const NODE_PICTURE_SINK = Symbol('NodePictureSink');

/** The reads this module makes, for a test to stand in for. */
export interface PictureFileSystem {
    stat(file: string): Promise<{ isFile(): boolean; size: number; mtimeMs: number }>;
    /** The first `length` bytes of the file. */
    head(file: string, length: number): Promise<Uint8Array>;
}

export const nodeFileSystem: PictureFileSystem = {
    stat: file => fs.stat(file),
    async head(file, length) {
        const handle = await fs.open(file, 'r');
        try {
            const buffer = new Uint8Array(length);
            const { bytesRead } = await handle.read(buffer, 0, length, 0);
            return buffer.subarray(0, bytesRead);
        } finally {
            await handle.close();
        }
    }
};

/** What a file was found to be, by its path, modification time and size. */
const known = new Map<string, NodePictureFacts>();
const KNOWN_AT_MOST = 2000;

/** Forget what files were found to be (tests). */
export function __forgetPictureFacts(): void {
    known.clear();
}

/**
 * What is at `file`, read as little as can be. `base` is the folder of the
 * file the diagram shows: a network path not on its share is refused before
 * anything touches it, and so is any network path when `base` is not given.
 */
export async function pictureFactsOf(
    file: string,
    io: PictureFileSystem = nodeFileSystem,
    base?: string,
    paths: Pick<PathApi, 'isAbsolute'> = path
): Promise<NodePictureFacts> {
    if (isRemotePicturePath(file) || isAnotherMachinesPath(file, base) || !paths.isAbsolute(file)) {
        return { state: 'unsupported', path: file };
    }
    let stat: { isFile(): boolean; size: number; mtimeMs: number };
    try {
        stat = await io.stat(file);
    } catch {
        return { state: 'missing', path: file };
    }
    const at = { path: file, mtimeMs: stat.mtimeMs, bytes: stat.size };
    if (!stat.isFile()) {
        return { state: 'unsupported', ...at, notAFile: true };
    }
    if (stat.size > NodePictureRule.MAX_BYTES) {
        return { state: 'too-large', ...at };
    }
    const key = `${file}\u0000${stat.mtimeMs}\u0000${stat.size}`;
    const kept = known.get(key);
    if (kept) {
        return kept;
    }
    let facts: NodePictureFacts;
    try {
        const head = await io.head(file, Math.min(stat.size, NodePictureRule.HEADER_BYTES));
        const sniffed = sniffPicture(head);
        if (!sniffed) {
            facts = { state: sniffSound(head) ? 'sound' : 'unsupported', ...at };
        } else if (!isDrawablePicture(sniffed)) {
            facts = { state: 'video', ...at };
        } else {
            const sized = { ...at, width: sniffed.width, height: sniffed.height, format: sniffed.format };
            facts = !withinPictureSides(sniffed)
                ? { state: 'too-large', ...sized }
                : { state: sniffed.format === 'gif' ? 'animated' : 'image', ...sized };
        }
    } catch {
        facts = { state: 'missing', ...at };
    }
    if (known.size >= KNOWN_AT_MOST) {
        known.delete(known.keys().next().value as string);
    }
    known.set(key, facts);
    return facts;
}

/** The sizes of the pictures at `files` that have one, for the rooms of the nodes that name them. */
export async function pictureSizesOf(
    files: readonly string[],
    base: string | undefined,
    io: PictureFileSystem = nodeFileSystem
): Promise<Map<string, { width: number; height: number }>> {
    const sizes = new Map<string, { width: number; height: number }>();
    for (const [file, facts] of await pictureFactsOfAll(files, base, io)) {
        if (facts.width && facts.height) {
            sizes.set(file, { width: facts.width, height: facts.height });
        }
    }
    return sizes;
}

/** What is at each of `files`, by path: for the room of each node that names one, and its size. */
export async function pictureFactsOfAll(
    files: readonly string[],
    base: string | undefined,
    io: PictureFileSystem = nodeFileSystem
): Promise<Map<string, NodePictureFacts>> {
    const all = new Map<string, NodePictureFacts>();
    await Promise.all(files.map(async file => {
        all.set(file, await pictureFactsOf(file, io, base));
    }));
    return all;
}

type Element = {
    id?: string;
    type?: string;
    args?: Record<string, unknown>;
    children?: Element[];
    sourceId?: string;
    targetId?: string;
};

/** A token as the path of a file: a string, or the last string of a list; a relative one under `base`. */
function tokenPath(token: unknown, base: string | undefined): string | undefined {
    const value = typeof token === 'string' ? token
        : Array.isArray(token) && typeof token[token.length - 1] === 'string' ? token[token.length - 1] as string
            : undefined;
    const trimmed = value?.trim();
    if (!trimmed) {
        return undefined;
    }
    if (/^file:/i.test(trimmed)) {
        return filePathOfUri(trimmed);
    }
    if (isRemotePicturePath(trimmed) || isAnotherMachinesPath(trimmed, base) || path.isAbsolute(trimmed)) {
        return trimmed;
    }
    return base ? path.resolve(base, trimmed) : undefined;
}

/** The nodes of `root` by id, and the token the run left on the edge into each port (`cal:viewerLastToken`). */
function walk(root: Element): { byId: Map<string, Element>; tokenInto: Map<string, unknown> } {
    const byId = new Map<string, Element>();
    const tokenInto = new Map<string, unknown>();
    const visit = (element: Element): void => {
        if (typeof element.id === 'string') {
            byId.set(element.id, element);
        }
        if (typeof element.targetId === 'string' && element.args && WorkflowDiagramMetadata.VIEWER_LAST_TOKEN in element.args) {
            if (!tokenInto.has(element.targetId)) {
                tokenInto.set(element.targetId, element.args[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN]);
            }
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
    return { byId, tokenInto };
}

/** The file named by the token on the first of `inputs` (port names, in order) that holds one. */
function tokenFileInto(node: Element, inputs: readonly string[], tokenInto: Map<string, unknown>, base: string | undefined): string | undefined {
    const ports = (node.children ?? []).filter(child => typeof child.args?.[WorkflowDiagramMetadata.PORT_NAME] === 'string');
    for (const name of inputs) {
        const port = ports.find(candidate => candidate.args![WorkflowDiagramMetadata.PORT_NAME] === name
            && candidate.args![WorkflowDiagramMetadata.PORT_DIRECTION] !== 'output');
        const found = port?.id !== undefined ? tokenPath(tokenInto.get(port.id), base) : undefined;
        if (found) {
            return found;
        }
    }
    return undefined;
}

/**
 * Of the nodes that take a room only once a picture reaches them
 * (`candidates`: model node id to the key the storage keeps it under and its
 * input ports), the keys of those whose inputs hold a token that names a
 * picture or a video now, by the file's bytes, or a sound where the product
 * shows sounds in the node; `sounds` is given the keys of those.
 */
export async function picturesArrived(
    root: Element,
    candidates: ReadonlyMap<string, { key: string; inputs: readonly string[]; sounds?: true }>,
    base: string | undefined,
    io: PictureFileSystem = nodeFileSystem,
    sounds?: Set<string>
): Promise<string[]> {
    if (candidates.size === 0) {
        return [];
    }
    const { byId, tokenInto } = walk(root);
    const arrived: string[] = [];
    await Promise.all([...candidates].map(async ([id, candidate]) => {
        const node = byId.get(id);
        const file = node ? tokenFileInto(node, candidate.inputs, tokenInto, base) : undefined;
        if (!file) {
            return;
        }
        const facts = await pictureFactsOf(file, io, base);
        if (facts.state === 'image' || facts.state === 'animated' || facts.state === 'video' || (facts.state === 'too-large' && facts.width)) {
            arrived.push(candidate.key);
        } else if (facts.state === 'sound' && candidate.sounds) {
            sounds?.add(candidate.key);
            arrived.push(candidate.key);
        }
    }));
    return arrived;
}

/**
 * Say, on every node of `root` that keeps a room for a picture, what its
 * picture is now (`wf:picture`): the file it names, or the token the run left
 * on an edge into its ports (`cal:viewerLastToken`, which the run's overlay
 * put there at the step shown; `applyViewerOverlayToEdges`). Nothing else of
 * the model changes: not a size, not a place. Returns the files found to be
 * pictures a node draws or sounds it plays.
 */
export async function applyNodePictures(root: Element, base: string | undefined, io: PictureFileSystem = nodeFileSystem): Promise<string[]> {
    const { byId, tokenInto } = walk(root);
    const nodes = [...byId.values()].filter(element => element.args?.[WorkflowDiagramMetadata.PICTURE_ROOM]);
    const shown = new Set<string>();
    await Promise.all(nodes.map(async node => {
        const room = node.args![WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom;
        let file = room.path;
        if (!file && Array.isArray(room.inputs)) {
            file = tokenFileInto(node, room.inputs, tokenInto, base);
        }
        const found: NodePictureFacts = file ? await pictureFactsOf(file, io, base) : { state: 'none' };
        // A sound in a node whose product shows none, or in a file named as a picture: a file it cannot show, as it was.
        const plays = room.sounds && (room.kind === 'sound' || !hasExtension(room.path ?? '', PICTURE_EXTENSIONS));
        const facts: NodePictureFacts = found.state === 'sound' && !plays ? { ...found, state: 'unsupported' } : found;
        node.args![WorkflowDiagramMetadata.PICTURE] = facts as any;
        if ((facts.state === 'image' || facts.state === 'animated' || facts.state === 'sound') && facts.path) {
            shown.add(facts.path);
        }
    }));
    return [...shown];
}
