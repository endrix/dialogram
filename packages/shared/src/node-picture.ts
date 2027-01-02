/**
 * A picture in a node's body.
 *
 * A node that stands for a picture (a file a graph is given, a file a run
 * made) can show it under its header, where its family's mark would be. The
 * product says which nodes, by family, in its profile
 * ({@link NodePictureSpec}, `storageOptions.nodePictures`); a producer can
 * say it of one node in its payload (`meta.picture`, {@link NodePictureMeta}).
 * A product that says neither is drawn as before.
 *
 * The node's size is the server's, and is decided by what is known before a
 * run: the spec, the payload, and the header of a file the graph names. A
 * picture a run makes is drawn in the room the node already has, so that
 * nothing moves while a run draws. A node waiting for its first picture has
 * that room too, empty.
 *
 * The rule of the room is here, in one place, for the server that sizes the
 * node and the client that draws in it: {@link NodePictureRule},
 * {@link pictureScale}, {@link pictureBox}, {@link fitPicture} and
 * {@link pictureNodeSize}. So is the reading of a picture's first bytes
 * ({@link sniffPicture}), for the server that says what a file is and the
 * host that hands its bytes over, and the words a screen reader is given
 * ({@link nodePictureLabel}).
 */
import type { ViewOptionGroup, ViewOptionsState } from './view-options';

/** A family of nodes that show a picture in their body (`storageOptions.nodePictures`). */
export interface NodePictureSpec {
    /** The family: a `NodeFamilySpec`'s `id`, else its annotation (as `NodeListSpec.family`). */
    family: string;
    /**
     * Where the picture comes from: a file the node's definition names
     * (`argument`), or the token the last run left on an edge into the node
     * (`inputs`), at the step of the run shown.
     */
    from: 'argument' | 'inputs';
    /**
     * With `argument`: the definition annotation argument whose value is the
     * file's path, as a string literal or bare. A relative path is read from
     * the folder {@link NodePictureBase} gives, by default the folder of the
     * file the diagram shows. The node takes a room only when that path is a
     * picture or a video: by its bytes when the file is there, by its
     * extension ({@link PICTURE_EXTENSIONS}, {@link VIDEO_EXTENSIONS}) when
     * it is not yet. A folder, a URL, a file of other bytes, or a missing
     * file of another extension leave the node as it is without pictures.
     */
    argument?: { annotation: string; name: string };
    /**
     * With `inputs`: the node keeps a room from the first drawing when the
     * type of one of its input ports, or of the output port wired to it,
     * contains one of these strings, as its producer wrote it (`.png`), or
     * the port's extension is one of them, where the producer gives it apart
     * from the type (`"type": "File", "ext": ".png"`): an extension is read
     * without case and with or without its leading dot (`.PNG`, `png`).
     * Absent or matching none: see {@link growOnFirstPicture}.
     */
    portTypes?: string[];
    /**
     * With `inputs`, for a node none of whose port types says a picture: it
     * is drawn as a normal node until a token on its inputs names a picture
     * (by the file's bytes) at the run or step shown, and then takes its
     * room, which it keeps for as long as the editor is open. `false`: such a
     * node never shows a picture. Default `true`.
     */
    growOnFirstPicture?: boolean;
    /**
     * Which port types and extensions say a video, and which a sound, matched
     * as {@link portTypes} are. A node one of whose ports matches keeps a
     * room from the first drawing, and before a run its empty body says that
     * kind ("no video yet", "no sound yet"); one that matches
     * {@link portTypes} alone says a picture. With `argument`, a file with an
     * extension of `sound` takes a room where it is a sound.
     *
     * `sound` is also what turns sounds on: a node of a spec without it shows
     * no player, and a sound that reaches it is a file it cannot show.
     */
    kinds?: { video?: string[]; sound?: string[] };
    /**
     * How large the node may grow, in normal node widths, on each side:
     * {@link NodePictureRule.MIN_SCALE} to {@link NodePictureRule.MAX_SCALE},
     * {@link NodePictureRule.DEFAULT_SCALE} when absent. A value outside is
     * clamped ({@link pictureScale}).
     */
    scale?: number;
}

/**
 * What a producer says of one node's picture (`meta.picture`): `false`, it
 * shows none whatever its family; an object, it shows one, with what is
 * given. Read before the profile's spec.
 */
export type NodePictureMeta = false | {
    /** A file the node stands for; relative to the folder of the file the diagram shows. */
    path?: string;
    /** Width over height of the room, for a picture not known yet (a run makes it). */
    aspect?: number;
    /** As {@link NodePictureSpec.scale}. */
    scale?: number;
    /** What a screen reader says of the picture. */
    alt?: string;
    /** With no `path`: the input port whose edge carries the picture. Absent: the first that does. */
    port?: string;
    /** What it is, for the empty body before a run; `sound` is needed for a sound to be played ({@link NodePictureSpec.kinds}). Absent: a picture. */
    kind?: NodeMediaKind;
};

/** What a node's body shows. */
export type NodeMediaKind = 'picture' | 'video' | 'sound';

/**
 * The room a node keeps for its picture (`wf:pictureRoom`, set by the
 * server as it sizes the node): where in the node, and where the picture
 * comes from. Fixed for the node's model: a run changes the picture, not
 * the room.
 */
export interface NodePictureRoom {
    x: number;
    y: number;
    width: number;
    height: number;
    /** The file the definition or the producer names, resolved. */
    path?: string;
    /** The run's token on an edge into one of these ports (the model's port ids, in order). */
    inputs?: string[];
    /** What a screen reader says of it, when the producer gave it. */
    alt?: string;
    /** What will come, where the product says it is no picture: the empty body's words and glyph. */
    kind?: Exclude<NodeMediaKind, 'picture'>;
    /** The product shows sounds in this node ({@link NodePictureSpec.kinds}). */
    sounds?: true;
}

/**
 * What the picture is now:
 * - `none`: no picture yet (the run has not reached the node);
 * - `image`: a PNG, JPEG or WebP to draw;
 * - `animated`: a GIF, drawn at its first frame;
 * - `video`: a video, which the node does not play (its placeholder);
 * - `sound`: a sound, with a small player;
 * - `missing`: no file at the path;
 * - `too-large`: over {@link NodePictureRule.MAX_BYTES} or
 *   {@link NodePictureRule.MAX_SIDE_PX} on a side;
 * - `unsupported`: anything else (a URL, an SVG, a file of another kind).
 */
export type NodePictureState = 'none' | 'image' | 'animated' | 'video' | 'sound' | 'missing' | 'too-large' | 'unsupported';

/** What the server found at a picture's path (`wf:picture`). */
export interface NodePictureFacts {
    state: NodePictureState;
    path?: string;
    /** With a file: its modification time and size, which a cached copy is kept under. */
    mtimeMs?: number;
    bytes?: number;
    /** With `image`, `animated`, or a `too-large` picture whose header was read. */
    width?: number;
    height?: number;
    format?: PictureFormat;
    /** With `unsupported`: the path is there but is not a file (a folder, a device). */
    notAFile?: true;
}

/**
 * The folder a relative picture path is read from, for the file a diagram
 * shows (`file`, absolute): a path its graph names (`runFolder` absent), or
 * a token a run left (`runFolder`, the folder the run wrote its record in).
 * `undefined`, a relative path, or a folder on another machine than `file`
 * is on: the folder of `file`.
 */
export type NodePictureBase = (of: { file: string; runFolder?: string }) => string | undefined | Promise<string | undefined>;

/** The extensions a path that names a picture has, before the file is there to be read. */
export const PICTURE_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

/** The extensions a path that names a video has, before the file is there to be read. */
export const VIDEO_EXTENSIONS: readonly string[] = ['.mp4', '.m4v', '.mov', '.webm'];

/** The extensions a path that names a sound a node plays has. */
export const SOUND_EXTENSIONS: readonly string[] = ['.wav', '.mp3', '.ogg', '.flac'];

/** Whether a path's extension, compared without case, is one of `extensions`. */
export function hasExtension(path: string, extensions: readonly string[]): boolean {
    const lower = path.toLowerCase().replace(/[?#].*$/, '');
    return extensions.some(extension => lower.endsWith(extension));
}

/**
 * Whether a node that names the file at `path` takes a room for it, by what
 * is known of the file (`facts`, absent before it is looked at): a picture
 * or a video by its bytes, too large to draw, or missing or not read (a
 * path to another machine) with a picture's or a video's extension; or there
 * with a picture's extension and other bytes, a sound's too, to say it is
 * not a picture. A folder, a URL, a file of other bytes or a missing file of
 * another extension take none. A sound takes one where `sounds`, the
 * extensions the product shows as sounds, has the file's.
 */
export function takesPictureRoom(path: string, facts: NodePictureFacts | undefined, sounds: readonly string[] = []): boolean {
    if (isRemotePicturePath(path)) {
        return false;
    }
    const sound = hasExtension(path, sounds);
    const named = sound || hasExtension(path, PICTURE_EXTENSIONS) || hasExtension(path, VIDEO_EXTENSIONS);
    if (!facts) {
        return named;
    }
    switch (facts.state) {
        case 'image':
        case 'animated':
        case 'video':
        case 'too-large':
            return true;
        case 'sound':
            return sound || hasExtension(path, PICTURE_EXTENSIONS);
        case 'missing':
            return named;
        case 'unsupported':
            return !facts.notAFile && (facts.bytes === undefined ? named : sound || hasExtension(path, PICTURE_EXTENSIONS));
        default:
            return false;
    }
}

/** The four kinds of picture a node draws. SVG is not one: it is a document, opened in an editor. */
export type PictureFormat = 'png' | 'jpeg' | 'webp' | 'gif';

export const PICTURE_MIME_TYPES: Readonly<Record<PictureFormat, string>> = {
    png: 'image/png',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif'
};

/** The numbers of the rule, the one place they are written. */
export const NodePictureRule = {
    /** The unit of the cap: a normal node's width (graph-gmodel-source.ts, its default width). */
    NORMAL_NODE_WIDTH_PX: 140,
    /** The cap when nobody says, in normal node widths on each side. */
    DEFAULT_SCALE: 2,
    MIN_SCALE: 1.5,
    MAX_SCALE: 3,
    /** Between the picture and a side of the node with no ports, and above and below the middle. */
    PADDING_PX: 6,
    /**
     * The most a column of port names takes across, from the node's side to
     * the picture (the port, its name and the gaps), as a part of the cap
     * `k × NORMAL_NODE_WIDTH_PX`: a quarter, so the picture keeps at least
     * half the width with ports on both sides. A longer name is cut, with an
     * ellipsis, and said whole in its title.
     */
    NAME_COLUMN_SHARE: 0.25,
    /** The width over height of the room of a picture not known yet. */
    EMPTY_ASPECT: 1,
    /**
     * The room of a sound's player, or of a sound not made yet: as wide as
     * the cap leaves, and no more than this; a low node, since a player is a
     * line, a clock and a name.
     */
    SOUND_WIDTH_PX: 240,
    /** Odd, so that the middle of the room, where the node's one port is, falls on the row of a normal node's first port. */
    SOUND_HEIGHT_PX: 83,
    /** A file larger than this is not read. */
    MAX_BYTES: 50 * 1024 * 1024,
    /** A picture wider or taller than this is not decoded. */
    MAX_SIDE_PX: 8192,
    /** The most of a file read to know what it is. */
    HEADER_BYTES: 1024 * 1024,
    /**
     * The most pictures whose bytes are read, sent or waiting to be decoded
     * at once: by the host across every webview, and by each webview, which
     * asks for no more than this many at a time and keeps the rest of its
     * requests as paths. With {@link MAX_BYTES}, at most 100 MiB of picture
     * bytes are in flight on each side.
     */
    IN_FLIGHT_AT_MOST: 2,
    /** The most copies a webview keeps of the pictures it has drawn. */
    COPIES_AT_MOST: 200,
    /**
     * The most a webview's copies take, counted as the length of their
     * `data:` URLs: the least recently drawn are given up past it. A copy is
     * at most twice its drawn size on each side, 728 by 728 pixels for the
     * largest room, about 2 MiB as a PNG of a photograph.
     */
    COPIES_BYTES_AT_MOST: 64 * 1024 * 1024
} as const;

/**
 * The cap of a spec or a payload, clamped to
 * {@link NodePictureRule.MIN_SCALE}..{@link NodePictureRule.MAX_SCALE}; a
 * value that is not a finite number is the default.
 */
export function pictureScale(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return NodePictureRule.DEFAULT_SCALE;
    }
    return Math.min(NodePictureRule.MAX_SCALE, Math.max(NodePictureRule.MIN_SCALE, value));
}

/**
 * What a picture node has around its picture: `top` over the middle (its
 * header and a padding), `bottom` under it (a padding and its lines), `left`
 * and `right` beside the picture (the columns of the ports' names, or a
 * padding on a side with no ports), `minWidth` what the node needs across
 * without the picture (its name), and `middle` the least height of the
 * middle (the taller column of ports, or a normal node's body).
 */
export interface PictureFrame {
    top: number;
    bottom: number;
    left: number;
    right: number;
    minWidth: number;
    middle: number;
}

/** The most a column of port names takes across, at the cap `scale` ({@link NodePictureRule.NAME_COLUMN_SHARE}). */
export function pictureNameColumnAtMost(scale: number): number {
    return Math.floor(pictureScale(scale) * NodePictureRule.NORMAL_NODE_WIDTH_PX * NodePictureRule.NAME_COLUMN_SHARE);
}

/** The most room a picture has in a node of cap `scale` and that `frame`: the cap less what is around it. */
export function pictureBox(scale: number, frame: Pick<PictureFrame, 'top' | 'bottom' | 'left' | 'right'>): { width: number; height: number } {
    const side = pictureScale(scale) * NodePictureRule.NORMAL_NODE_WIDTH_PX;
    return {
        width: Math.max(0, side - frame.left - frame.right),
        height: Math.max(0, side - frame.top - frame.bottom)
    };
}

/**
 * A picture of `natural` size in `box`: its aspect kept, as large as fits,
 * and never larger than its own pixels unless `fill` (an aspect alone, with
 * no pixels to keep). With no size known, the room of a picture not known
 * yet: {@link NodePictureRule.EMPTY_ASPECT}, filling the box. Whole pixels.
 */
export function fitPicture(
    box: { width: number; height: number },
    natural?: { width: number; height: number },
    fill = false
): { width: number; height: number } {
    const known = natural && natural.width > 0 && natural.height > 0 && Number.isFinite(natural.width) && Number.isFinite(natural.height);
    const w = known ? natural!.width : NodePictureRule.EMPTY_ASPECT;
    const h = known ? natural!.height : 1;
    let scale = Math.min(box.width / w, box.height / h);
    if (known && !fill) {
        scale = Math.min(scale, 1);
    }
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * The node of a picture: the picture in its middle, between the column of
 * the inputs' names at its left and the outputs' at its right, centred
 * between them across and down. As wide as the two columns and the picture,
 * never narrower than `minWidth`, the picture centred in the width the
 * columns leave; as tall as what is over the middle, the middle (the
 * picture, or the taller column of ports when it is taller) and what is
 * under it. `middle` is the middle's top and height: each side's ports are
 * centred on it as a group.
 */
export function pictureNodeSize(
    picture: { width: number; height: number },
    frame: PictureFrame
): { width: number; height: number; room: { x: number; y: number; width: number; height: number }; middle: { y: number; height: number } } {
    const width = Math.max(frame.minWidth, frame.left + picture.width + frame.right);
    const middle = Math.max(picture.height, frame.middle);
    return {
        width,
        height: frame.top + middle + frame.bottom,
        room: {
            x: frame.left + Math.round((width - frame.left - frame.right - picture.width) / 2),
            y: frame.top + Math.round((middle - picture.height) / 2),
            width: picture.width,
            height: picture.height
        },
        middle: { y: frame.top, height: middle }
    };
}

/** The room of a sound in `box` ({@link NodePictureRule.SOUND_WIDTH_PX}). */
export function soundRoom(box: { width: number; height: number }): { width: number; height: number } {
    return {
        width: Math.max(1, Math.round(Math.min(box.width, NodePictureRule.SOUND_WIDTH_PX))),
        height: Math.max(1, Math.round(Math.min(box.height, NodePictureRule.SOUND_HEIGHT_PX)))
    };
}

/** The four kinds of sound a node plays. */
export type SoundFormat = 'wav' | 'mp3' | 'ogg' | 'flac';

export const SOUND_MIME_TYPES: Readonly<Record<SoundFormat, string>> = {
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    flac: 'audio/flac'
};

/**
 * What kind of sound a file is, by its first bytes: WAV (RIFF, WAVE), FLAC,
 * Ogg, and MP3 (an ID3 tag, or the header of a layer III frame).
 */
export function sniffSound(bytes: Uint8Array): SoundFormat | undefined {
    const ascii = (offset: number, text: string): boolean =>
        bytes.length >= offset + text.length && [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
    if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) {
        return 'wav';
    }
    if (ascii(0, 'fLaC')) {
        return 'flac';
    }
    if (ascii(0, 'OggS')) {
        return 'ogg';
    }
    if (ascii(0, 'ID3')) {
        return 'mp3';
    }
    // A frame's sync, a version that exists, layer III, a bit rate and a sample rate that exist.
    const frame = bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x18) !== 0x08
        && (bytes[1] & 0x06) === 0x02 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0xf0) !== 0 && (bytes[2] & 0x0c) !== 0x0c;
    return frame ? 'mp3' : undefined;
}

/** A picture's kind and size, from its first bytes. */
export interface SniffedPicture {
    format: PictureFormat;
    width: number;
    height: number;
}

/** What a file's first bytes say it is, when not a picture a node draws. */
export type SniffedOther = { format: 'video' } | undefined;

/**
 * A picture's kind and size, read from its first bytes: PNG (its IHDR), JPEG
 * (its first start-of-frame), GIF (its screen descriptor), WebP (VP8, VP8L,
 * VP8X). A file of the ISO media container (an `ftyp` box: MP4, QuickTime,
 * and the AVIF and HEIC still pictures too) or of WebM is
 * `{ format: 'video' }`, drawn as a video's placeholder; anything else, an
 * SVG and a picture whose header is cut short included, is `undefined`.
 */
export function sniffPicture(bytes: Uint8Array): SniffedPicture | SniffedOther {
    const at = (offset: number, ...expected: number[]): boolean =>
        expected.every((value, i) => bytes[offset + i] === value);
    const u16be = (o: number): number => (bytes[o] << 8) | bytes[o + 1];
    const u16le = (o: number): number => bytes[o] | (bytes[o + 1] << 8);
    const u24le = (o: number): number => bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);
    const u32be = (o: number): number => ((bytes[o] << 24) >>> 0) + (bytes[o + 1] << 16) + (bytes[o + 2] << 8) + bytes[o + 3];
    const sized = (format: PictureFormat, width: number, height: number): SniffedPicture | undefined =>
        width > 0 && height > 0 ? { format, width, height } : undefined;

    if (bytes.length >= 24 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) && at(12, 0x49, 0x48, 0x44, 0x52)) {
        return sized('png', u32be(16), u32be(20));
    }
    if (bytes.length >= 10 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) {
        return sized('gif', u16le(6), u16le(8));
    }
    if (bytes.length >= 30 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) {
        if (at(12, 0x56, 0x50, 0x38, 0x20) && at(23, 0x9d, 0x01, 0x2a)) {
            return sized('webp', u16le(26) & 0x3fff, u16le(28) & 0x3fff);
        }
        if (at(12, 0x56, 0x50, 0x38, 0x4c) && bytes[20] === 0x2f && bytes.length >= 25) {
            const b = (i: number): number => bytes[21 + i];
            return sized('webp', 1 + (((b(1) & 0x3f) << 8) | b(0)), 1 + (((b(3) & 0x0f) << 10) | (b(2) << 2) | ((b(1) & 0xc0) >> 6)));
        }
        if (at(12, 0x56, 0x50, 0x38, 0x58)) {
            return sized('webp', 1 + u24le(24), 1 + u24le(27));
        }
        return undefined;
    }
    if (bytes.length >= 4 && at(0, 0xff, 0xd8, 0xff)) {
        // The markers after the start of image, each its length after it, to
        // the first start-of-frame (C0-CF but C4, C8 and CC).
        let o = 2;
        while (o + 9 < bytes.length) {
            if (bytes[o] !== 0xff) {
                return undefined;
            }
            const marker = bytes[o + 1];
            if (marker === 0xff) {
                o += 1;
                continue;
            }
            if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
                o += 2;
                continue;
            }
            if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                return sized('jpeg', u16be(o + 7), u16be(o + 5));
            }
            if (marker === 0xd9 || marker === 0xda) {
                return undefined;
            }
            o += 2 + u16be(o + 2);
        }
        return undefined;
    }
    if (bytes.length >= 12 && at(4, 0x66, 0x74, 0x79, 0x70)) {
        return { format: 'video' };
    }
    if (bytes.length >= 4 && at(0, 0x1a, 0x45, 0xdf, 0xa3)) {
        return { format: 'video' };
    }
    return undefined;
}

/** Whether a sniffed file is a picture a node can draw, its size within the limits. */
export function isDrawablePicture(sniffed: SniffedPicture | SniffedOther): sniffed is SniffedPicture {
    return !!sniffed && sniffed.format !== 'video';
}

/** Whether a picture's sides are within {@link NodePictureRule.MAX_SIDE_PX}. */
export function withinPictureSides(picture: { width: number; height: number }): boolean {
    return picture.width <= NodePictureRule.MAX_SIDE_PX && picture.height <= NodePictureRule.MAX_SIDE_PX;
}

/**
 * The network share a path is on, as `host\share` in lower case: a Windows
 * path to another machine (`\\host\share\a.png`, `//host/share/a.png`,
 * `\\?\UNC\host\share\a.png`), and the path a `file:` URI with a host is
 * made into. `''` for a device path (`\\.\pipe\x`) or a host named without
 * a share; `undefined` for a path on this machine, a long Windows path to a
 * drive (`\\?\C:\a.png`) included.
 */
export function networkShareOf(path: string): string | undefined {
    const long = /^[\\/]{2}([?.])[\\/](.*)$/.exec(path);
    if (long) {
        if (long[1] === '.') {
            return '';
        }
        const unc = /^UNC[\\/]+([^\\/]+)(?:[\\/]+([^\\/]+))?/i.exec(long[2]);
        if (unc) {
            return unc[2] ? `${unc[1]}\\${unc[2]}`.toLowerCase() : '';
        }
        return /^[a-zA-Z]:/.test(long[2]) ? undefined : '';
    }
    const share = /^[\\/]{2}([^\\/]+)(?:[\\/]+([^\\/]+))?/.exec(path);
    if (!share) {
        return undefined;
    }
    return share[2] ? `${share[1]}\\${share[2]}`.toLowerCase() : '';
}

/**
 * Whether a picture path names another machine than the file the diagram
 * shows (`base`, its folder) is on: a network path is read only when it is
 * on the share that file is on, so that opening a diagram never connects to
 * a host the diagram's text chose. A workspace opened from a share draws the
 * pictures on that share.
 */
export function isAnotherMachinesPath(path: string, base: string | undefined): boolean {
    const share = networkShareOf(path);
    if (share === undefined) {
        return false;
    }
    return share === '' || share !== networkShareOf(base ?? '');
}

/** A locator that names something not on this machine's disk, which is never read: it has a scheme other than `file`. */
export function isRemotePicturePath(path: string): boolean {
    return /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(path) && !/^file:/i.test(path);
}

/** The last segment of a path, for the words. */
function fileNameOf(path: string | undefined): string {
    if (!path) {
        return '';
    }
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || path;
}

/**
 * What a screen reader is told of a node's picture, and what its tooltip
 * says: the producer's words (`alt`) where it gave them, else what the
 * picture is and its file's name. `loading` is the client's: the picture is
 * known and its copy not made yet; `unreadable`, the host would not hand it
 * over or it did not decode.
 */
export function nodePictureLabel(
    state: NodePictureState | 'loading' | 'unreadable',
    facts?: Pick<NodePictureFacts, 'path' | 'width' | 'height'>,
    alt?: string,
    kind: NodeMediaKind = 'picture'
): string {
    const name = fileNameOf(facts?.path);
    const size = facts?.width && facts?.height ? `, ${facts.width} by ${facts.height} pixels` : '';
    const named = (what: string): string => (name ? `${what}: ${name}` : what);
    if (kind === 'sound') {
        switch (state) {
            case 'missing':
                return named('Sound not found');
            case 'too-large':
                return named('Sound too large to play here');
            case 'unsupported':
                return named('Not a sound that can be played');
            case 'unreadable':
                return named('Sound could not be read');
        }
    }
    switch (state) {
        case 'none':
            return kind === 'video' ? 'Video: none yet' : kind === 'sound' ? 'Sound: none yet' : 'Picture: none yet';
        case 'sound':
            return alt ? `Sound: ${alt}` : named('Sound');
        case 'loading':
            return named('Picture loading');
        case 'image':
            return alt ? `Picture: ${alt}` : `${named('Picture')}${size}`;
        case 'animated':
            return alt ? `Animated picture: ${alt}` : `${named('Animated picture, first frame')}${size}`;
        case 'video':
            return named('Video, not played here');
        case 'missing':
            return named('Picture not found');
        case 'too-large':
            return `${named('Picture too large to show')}${size}`;
        case 'unsupported':
            return named('Not a picture that can be shown');
        case 'unreadable':
            return named('Picture could not be read');
    }
}

/** The view option group that turns pictures off for a file; declared by the platform when a profile has `nodePictures`, and drawn as a toggle in the palette's header. */
export const NODE_PICTURES_VIEW_OPTION: Readonly<ViewOptionGroup> = {
    id: 'dialogram.pictures',
    label: 'Pictures',
    items: [{ id: 'on-nodes', label: 'Pictures on nodes', checked: true }],
    reload: true,
    header: { icon: 'file-media' }
};

/** Whether a file's view options leave pictures on: they do unless the reader unchecked the line. */
export function picturesShown(groups: readonly ViewOptionGroup[] | undefined, chosen?: ViewOptionsState): boolean {
    const item = NODE_PICTURES_VIEW_OPTION.items[0].id;
    const fromChoice = chosen?.[NODE_PICTURES_VIEW_OPTION.id]?.[item];
    if (typeof fromChoice === 'boolean') {
        return fromChoice;
    }
    const group = (groups ?? []).find(candidate => candidate?.id === NODE_PICTURES_VIEW_OPTION.id);
    const line = group?.items?.find(candidate => candidate?.id === item);
    return line?.checked !== false;
}

/** Webview to host: a node of this diagram began to play its sound. */
export const NODE_SOUND_PLAYING_MESSAGE = 'dialogram.sound.playing';
/** Host to the window's other diagrams: a sound plays elsewhere, stop yours. One sound at a time. */
export const NODE_SOUND_STOP_MESSAGE = 'dialogram.sound.stop';

/** Webview to host: the bytes of a picture, or of a sound, the server published. */
export const NODE_PICTURE_READ_MESSAGE = 'dialogram.picture.read';
/** Host to webview: the answer. */
export const NODE_PICTURE_BYTES_MESSAGE = 'dialogram.picture.bytes';

export interface NodePictureReadMessage {
    type: typeof NODE_PICTURE_READ_MESSAGE;
    payload: { requestId: string; path: string };
}

/** Why a host did not hand a picture's bytes over. */
export type NodePictureRefusal =
    | 'not-published'
    | 'outside-workspace'
    | 'missing'
    | 'not-a-picture'
    | 'too-large'
    | 'unreadable';

export interface NodePictureBytesMessage {
    type: typeof NODE_PICTURE_BYTES_MESSAGE;
    payload:
        | { requestId: string; ok: true; mimeType: string; bytes: Uint8Array }
        | { requestId: string; ok: false; refusal: NodePictureRefusal };
}

/** Whether a value posted to the webview is a {@link NodePictureBytesMessage}. */
export function isNodePictureBytesMessage(value: unknown): value is NodePictureBytesMessage {
    const message = value as { type?: unknown; payload?: { requestId?: unknown; ok?: unknown } } | null | undefined;
    return !!message && message.type === NODE_PICTURE_BYTES_MESSAGE
        && typeof message.payload?.requestId === 'string' && typeof message.payload.ok === 'boolean';
}
