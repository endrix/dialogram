/**
 * Which nodes show a picture, where it comes from, and how large their room
 * is (shared `node-picture.ts` holds the rule; this applies it to a graph).
 *
 * A node shows one when its producer says so (`meta.picture`, an object) or
 * when it is of a family the profile lists (`storageOptions.nodePictures`),
 * unless its producer says `false`. Its room is decided here, from what is
 * known before a run: a file the graph names, whose header the storage read
 * beforehand (`sizes`), or the room of a picture not known yet. A run's
 * picture is drawn in that room (source-model-storage.ts,
 * `applyNodePictures`).
 */
import * as path from 'node:path';
import { URI } from 'vscode-uri';
import {
    fitPicture,
    isAnotherMachinesPath,
    isRemotePicturePath,
    nodeFamilyName,
    pictureBox,
    pictureNodeSize,
    type PictureFrame,
    pictureScale,
    resolveNodeFamily,
    soundRoom,
    takesPictureRoom,
    hasExtension,
    type NodeMediaKind,
    type NodeAnnotationList,
    type NodePictureFacts,
    type NodeFamilySpec,
    type NodePictureRoom,
    type NodePictureSpec
} from '@dialogram/shared';

/** What the graph transform is told of pictures. */
export interface PictureOptions {
    /** The product's spec. */
    specs: readonly NodePictureSpec[];
    /** The product's families, which a spec names. */
    families: readonly NodeFamilySpec[];
    /** The folder a relative path is relative to: `NodePictureBase`'s, by default the folder of the file the diagram shows. */
    base?: string;
    /** The sizes of the files the graph names, read before the transform ({@link picturePathsOf}). */
    sizes?: ReadonlyMap<string, { width: number; height: number }>;
    /**
     * What is at the files the graph names, read before the transform: a
     * node takes a room for one only when it is a picture or a video
     * (`takesPictureRoom`). Absent for a file: by its extension.
     */
    facts?: ReadonlyMap<string, NodePictureFacts>;
    /**
     * The graph's node ids whose inputs a picture has reached in this
     * session: an `inputs` node whose port types say no picture takes its
     * room once it is one of them (`NodePictureSpec.growOnFirstPicture`).
     */
    grown?: ReadonlySet<string>;
    /** Those of {@link PictureOptions.grown} that a sound reached first: a player's room. */
    grownSounds?: ReadonlySet<string>;
    /**
     * Filled by the transform: the model's nodes that would take a room once
     * a picture reaches their inputs, by model id, with their graph node id
     * and their input ports. The storage looks at their tokens after the
     * run's overlay ({@link PictureOptions.grown}).
     */
    candidates?: Map<string, { key: string; inputs: string[]; sounds?: true }>;
}

/** What a node's picture is, before its room is sized. */
export interface PicturePlan {
    /** The file the node stands for, resolved; a URL stays as it is (it is never read). */
    path?: string;
    /** The picture is the run's token on an edge into these ports (names, the preferred first). */
    inputs?: string[];
    /** Which input port types make an `inputs` node keep a room from the first drawing; absent (a producer's `meta.picture`), any. */
    portTypes?: readonly string[];
    /** An `inputs` node of the profile's spec whose types say no picture takes its room once one reaches it. */
    grows?: boolean;
    /** Which types and extensions say a video and a sound (`NodePictureSpec.kinds`). */
    kinds?: NodePictureSpec['kinds'];
    /** What the node will show, where it is known before the ports are read: a producer's word, or a file's extension. */
    kind?: NodeMediaKind;
    /** The product shows sounds in this node. */
    sounds?: true;
    scale: number;
    aspect?: number;
    alt?: string;
}

type PlanNode = {
    meta?: Record<string, unknown>;
    ports: Array<{ id: string; name: string; direction: 'in' | 'out'; type?: string; ext?: string }>;
};

/** A value as an annotation argument carries it: a string literal's quotes taken off. */
function unquoted(value: string): string {
    const trimmed = value.trim();
    return /^(["']).*\1$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

/** The path functions of a platform: this machine's, or `path.win32` in a test. */
export type PathApi = Pick<typeof path, 'isAbsolute' | 'resolve'>;

/**
 * The path a `file:` URI names. One with a host (`file://host/share/a.png`)
 * is the network path `//host/share/a.png`, on every platform, so that the
 * rule of another machine's path ({@link isAnotherMachinesPath}) sees it:
 * it is never the local `/share/a.png`.
 */
export function filePathOfUri(value: string): string | undefined {
    try {
        const uri = URI.parse(value);
        if (uri.scheme !== 'file') {
            return undefined;
        }
        if (uri.authority !== '' && uri.authority.toLowerCase() !== 'localhost') {
            return `//${uri.authority}${uri.path}`;
        }
        return URI.from({ scheme: 'file', path: uri.path }).fsPath;
    } catch {
        return undefined;
    }
}

/**
 * A path as a node names it, made absolute against `base`: a `file:` URI is
 * its path ({@link filePathOfUri}), a URL is left as it is (never read), a
 * relative path is under `base`. A path to another machine than the one
 * `base` is on is given as it is written, and never read
 * ({@link isAnotherMachinesPath}; `pictureFactsOf` refuses it and
 * {@link picturePathsOf} leaves it out).
 */
export function resolvePicturePath(raw: string, base: string | undefined, paths: PathApi = path): string | undefined {
    const value = unquoted(raw);
    if (value === '') {
        return undefined;
    }
    if (/^file:/i.test(value)) {
        return filePathOfUri(value);
    }
    if (isRemotePicturePath(value) || isAnotherMachinesPath(value, base) || paths.isAbsolute(value)) {
        return value;
    }
    return base ? paths.resolve(base, value) : undefined;
}

/** The node's picture as its producer and the profile say it, or none. */
export function picturePlanOf(node: PlanNode, options: PictureOptions | undefined): PicturePlan | undefined {
    const meta = node.meta?.['picture'];
    if (meta === false) {
        return undefined;
    }
    const inputNames = node.ports.filter(p => p.direction === 'in').map(p => p.name);
    if (meta && typeof meta === 'object') {
        const given = meta as Record<string, unknown>;
        const alt = typeof given.alt === 'string' && given.alt.trim() !== '' ? given.alt.trim() : undefined;
        const aspect = typeof given.aspect === 'number' && Number.isFinite(given.aspect) && given.aspect > 0 ? given.aspect : undefined;
        const scale = pictureScale(given.scale);
        const kind: NodeMediaKind | undefined = given.kind === 'video' || given.kind === 'sound' ? given.kind : undefined;
        const said = { ...(kind ? { kind } : {}), ...(kind === 'sound' ? { sounds: true as const } : {}) };
        if (typeof given.path === 'string' && given.path.trim() !== '') {
            return { path: resolvePicturePath(given.path, options?.base), scale, aspect, alt, ...said };
        }
        const port = typeof given.port === 'string' ? given.port : undefined;
        const inputs = port && inputNames.includes(port) ? [port, ...inputNames.filter(name => name !== port)] : inputNames;
        return { inputs, scale, aspect, alt, ...said };
    }
    if (!options || options.specs.length === 0) {
        return undefined;
    }
    const annotations = node.meta?.['definitionAnnotations'] as NodeAnnotationList | undefined;
    const family = resolveNodeFamily(annotations, options.families);
    if (!family) {
        return undefined;
    }
    const name = nodeFamilyName(family);
    const spec = options.specs.find(candidate => candidate?.family === name);
    if (!spec) {
        return undefined;
    }
    const scale = pictureScale(spec.scale);
    const kinds = { ...(spec.kinds ? { kinds: spec.kinds } : {}), ...(spec.kinds?.sound?.length ? { sounds: true as const } : {}) };
    if (spec.from === 'argument') {
        const annotation = (Array.isArray(annotations) ? annotations : []).find(a => a?.name === spec.argument?.annotation);
        const value = annotation?.arguments?.find(arg => arg?.name === spec.argument?.name)?.value;
        const file = typeof value === 'string' ? resolvePicturePath(value, options.base) : undefined;
        const sound = !!file && hasExtension(file, spec.kinds?.sound ?? []);
        return { path: file, scale, ...kinds, ...(sound ? { kind: 'sound' as const } : {}) };
    }
    if (spec.from === 'inputs') {
        return { inputs: inputNames, portTypes: spec.portTypes ?? [], grows: spec.growOnFirstPicture !== false, scale, ...kinds };
    }
    return undefined;
}

/** A port's type and the extension its producer gives apart from it. */
export type PortTyping = { type?: string; ext?: string };

/** An extension as a producer may write it (`.PNG`, `png`), as one form: no leading dot, lower case. */
function extensionForm(text: string): string {
    return text.replace(/^\./, '').toLowerCase();
}

/**
 * Whether an `inputs` node keeps a room from the first drawing: with
 * `portTypes`, when the type of one of its input ports, or of an output
 * port wired to one, contains one of them, or the extension the producer
 * gives such a port apart from its type (`ext`) is one of them, read
 * without case and with or without its leading dot (`.PNG`, `png` and
 * `.png` alike; a type is matched as it is written); an empty list matches
 * nothing; absent (a producer's `meta.picture`), always. `feeding(portId)`
 * gives the typing of the ports wired to an input.
 */
export function typedForPicture(
    node: PlanNode,
    portTypes: readonly string[] | undefined,
    feeding: (portId: string) => readonly PortTyping[]
): boolean {
    if (!portTypes) {
        return true;
    }
    const wanted = portTypes.filter(type => type !== '');
    const extensions = new Set(wanted.map(extensionForm).filter(form => form !== ''));
    const matches = ({ type, ext }: PortTyping): boolean =>
        (typeof type === 'string' && wanted.some(form => type.includes(form)))
        || (typeof ext === 'string' && extensions.has(extensionForm(ext)));
    return node.ports.some(port => port.direction === 'in' && (matches(port) || feeding(port.id).some(matches)));
}

/**
 * What an `inputs` node will show, by its ports' types, or none that says a
 * room from the first drawing: the kind of the first input, in the ports'
 * order, that says one ({@link typedForPicture} for how a port is matched).
 * A producer's own word (`meta.picture`) needs no type.
 */
export function kindForPicture(
    node: PlanNode,
    plan: Pick<PicturePlan, 'portTypes' | 'kinds' | 'kind'>,
    feeding: (portId: string) => readonly PortTyping[]
): NodeMediaKind | undefined {
    if (!plan.portTypes) {
        return plan.kind ?? 'picture';
    }
    for (const port of node.ports.filter(each => each.direction === 'in')) {
        const one = { ...node, ports: [port] };
        for (const kind of ['sound', 'video'] as const) {
            if (typedForPicture(one, plan.kinds?.[kind] ?? [], feeding)) {
                return kind;
            }
        }
        if (typedForPicture(one, plan.portTypes, feeding)) {
            return 'picture';
        }
    }
    return undefined;
}

/** The files the graph's nodes name for a picture, for the storage to read their headers before the transform. */
export function picturePathsOf(nodes: readonly PlanNode[], options: PictureOptions | undefined): string[] {
    const paths = new Set<string>();
    for (const node of nodes) {
        const plan = picturePlanOf(node, options);
        if (plan?.path && !isRemotePicturePath(plan.path) && !isAnotherMachinesPath(plan.path, options?.base)) {
            paths.add(plan.path);
        }
    }
    return [...paths];
}

/**
 * A picture node's size and room: the picture of the file the graph names
 * where its size is known, else the room of one not known yet, at the
 * producer's aspect or `NodePictureRule.EMPTY_ASPECT`, in the middle of the
 * node between the columns of its ports' names (`frame`, shared
 * `PictureFrame`). A sound's room is its player's (`soundRoom`). `middle` is where each side's ports are centred.
 */
export function pictureRoomOf(
    plan: PicturePlan,
    frame: PictureFrame,
    sizes?: ReadonlyMap<string, { width: number; height: number }>
): { width: number; height: number; room: NodePictureRoom; middle: { y: number; height: number } } {
    const box = pictureBox(plan.scale, frame);
    const known = plan.path ? sizes?.get(plan.path) : undefined;
    const picture = plan.kind === 'sound' && !plan.aspect
        ? soundRoom(box)
        : known
        ? fitPicture(box, known)
        : fitPicture(box, plan.aspect ? { width: plan.aspect, height: 1 } : undefined, true);
    const sized = pictureNodeSize(picture, frame);
    return {
        width: sized.width,
        height: sized.height,
        middle: sized.middle,
        room: {
            ...sized.room,
            ...(plan.path ? { path: plan.path } : {}),
            ...(plan.inputs ? { inputs: plan.inputs } : {}),
            ...(plan.alt ? { alt: plan.alt } : {}),
            ...(plan.kind && plan.kind !== 'picture' ? { kind: plan.kind } : {}),
            ...(plan.sounds ? { sounds: true as const } : {})
        }
    };
}

