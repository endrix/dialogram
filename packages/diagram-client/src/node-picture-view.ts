/**
 * A node's picture, drawn in the room the server kept for it
 * (`wf:pictureRoom`, shared `node-picture.ts`) from what the server found at
 * its path (`wf:picture`).
 *
 * What is drawn, by state, each a group `node-picture node-picture-<state>`
 * with `role="img"`, an `aria-label` and a `<title>` saying the same
 * (`nodePictureLabel`):
 *
 * - `none`: an empty dashed frame, a picture glyph and "no picture yet": the
 *   run has not reached the node; a video's or a sound's glyph and words
 *   where the product says that is what will come (`NodePictureSpec.kinds`);
 * - `loading`: the frame and "loading", while the copy is made
 *   (node-picture-thumbnails.ts);
 * - `image`, `animated`: the picture, its aspect kept, never larger than its
 *   own pixels, centred in the room; a GIF at its first frame, with a chip
 *   saying so;
 * - `video`: a film glyph and the file's name: a video is not played in
 *   the node;
 * - `sound`: a small player (node-sound-player.ts): a button, the position on
 *   a line, the clock and the file's name; `role="group"`, its button and its
 *   line each reached by the keyboard;
 * - `too-large`, `missing`, `unsupported` and `unreadable` (the host would
 *   not hand it over, or it did not decode): a glyph and the reason.
 *
 * Every colour is the stylesheet's (`diagram-client.css`, `.node-picture`),
 * so the dark, light and high-contrast themes each draw it in their own.
 */
import type { VNode } from 'snabbdom';
import { svg } from '@eclipse-glsp/client';
import {
    fitPicture,
    nodePictureLabel,
    soundRoom,
    WorkflowDiagramMetadata,
    type NodeMediaKind,
    type NodePictureFacts,
    type NodePictureRoom
} from '@dialogram/shared';
import { thumbnailOf } from './node-picture-thumbnails';
import {
    SOUND_CONTROL_ATTR, SOUND_PLAYER_ATTR, soundButtonLabel, soundPlayerId, soundProgress, soundStateOf, soundValueText, soundWords
} from './node-sound-player';
import { ZOOM_TEXT_CLASSES } from './zoom-detail';

/** What the node shows, as drawn: the server's states, and the client's own two. */
export type DrawnPictureState = NodePictureFacts['state'] | 'loading' | 'unreadable';

/** The room a node keeps for its picture, or none. */
export function pictureRoomOf(args: Record<string, unknown> | undefined): NodePictureRoom | undefined {
    const room = args?.[WorkflowDiagramMetadata.PICTURE_ROOM] as NodePictureRoom | undefined;
    return room && typeof room === 'object' && room.width > 0 && room.height > 0 ? room : undefined;
}

/** What the server found at the picture's path; with none said, no picture yet. */
export function pictureFactsOf(args: Record<string, unknown> | undefined): NodePictureFacts {
    const facts = args?.[WorkflowDiagramMetadata.PICTURE] as NodePictureFacts | undefined;
    return facts && typeof facts === 'object' && typeof facts.state === 'string' ? facts : { state: 'none' };
}

/** The words under a glyph, by state, for a picture; a sound's and a video's own after them. */
const WORDS: Readonly<Record<Exclude<DrawnPictureState, 'image' | 'animated' | 'sound'>, string>> = {
    none: 'no picture yet',
    loading: 'loading',
    video: 'video',
    missing: 'file not found',
    'too-large': 'too large to show',
    unsupported: 'not a picture',
    unreadable: 'cannot be read'
};
const WORDS_OF: Readonly<Partial<Record<NodeMediaKind, Partial<typeof WORDS>>>> = {
    video: { none: 'no video yet' },
    sound: { none: 'no sound yet', 'too-large': 'too large to play here', unsupported: 'not a sound' }
};

function fileName(path: string | undefined): string {
    return path ? path.split(/[\\/]/).pop() || path : '';
}

/** A picture's glyph: a frame with a sun and a hill; crossed for a picture that cannot be shown. */
function pictureGlyph(cx: number, cy: number, crossed: boolean): VNode {
    const x = cx - 20;
    const y = cy - 16;
    return svg('g', { class: { 'node-picture-glyph': true }, attrs: { transform: `translate(${x}, ${y})` } },
        svg('rect', { attrs: { x: 0, y: 0, width: 40, height: 32, rx: 3 } }),
        svg('circle', { attrs: { cx: 28, cy: 10, r: 4 } }),
        svg('path', { attrs: { d: 'M3,29 L15,15 L24,24 L29,19 L37,29' } }),
        ...(crossed ? [svg('path', { class: { 'node-picture-cross': true }, attrs: { d: 'M-4,-4 L44,36' } })] : [])
    );
}

/** A video's glyph: a strip of film. */
function filmGlyph(cx: number, cy: number): VNode {
    const x = cx - 20;
    const y = cy - 15;
    const holes = [4, 13, 22, 31].flatMap(hx => [
        svg('rect', { class: { 'node-picture-hole': true }, attrs: { x: hx, y: 3, width: 5, height: 4 } }),
        svg('rect', { class: { 'node-picture-hole': true }, attrs: { x: hx, y: 23, width: 5, height: 4 } })
    ]);
    return svg('g', { class: { 'node-picture-glyph': true }, attrs: { transform: `translate(${x}, ${y})` } },
        svg('rect', { attrs: { x: 0, y: 0, width: 40, height: 30, rx: 2 } }),
        ...holes,
        svg('path', { attrs: { d: 'M16,10 L26,15 L16,20 Z' } })
    );
}

/** A sound's glyph: a loudspeaker and its waves; crossed for a sound that cannot be played. */
function soundGlyph(cx: number, cy: number, crossed: boolean): VNode {
    const x = cx - 20;
    const y = cy - 16;
    return svg('g', { class: { 'node-picture-glyph': true }, attrs: { transform: `translate(${x}, ${y})` } },
        svg('path', { attrs: { d: 'M4,11 L11,11 L20,4 L20,28 L11,21 L4,21 Z' } }),
        svg('path', { attrs: { d: 'M26,11 Q29,16 26,21' } }),
        svg('path', { attrs: { d: 'M31,7 Q37,16 31,25' } }),
        ...(crossed ? [svg('path', { class: { 'node-picture-cross': true }, attrs: { d: 'M-4,-4 L44,36' } })] : [])
    );
}

/** Beside the player's button and line, inside its frame. */
const PLAYER_MARGIN_PX = 12;
const PLAYER_BUTTON_R_PX = 14;
/** About a character's width in the words' type, for a name to stay in the frame. */
const PLAYER_CHAR_PX = 6.2;

/** A name of at most `most` characters, cut in its middle so that its extension stays; the title says it whole. */
function cutName(name: string, most: number): string {
    if (name.length <= most) {
        return name;
    }
    const end = Math.floor((most - 1) / 2);
    return `${name.slice(0, most - 1 - end)}…${name.slice(name.length - end)}`;
}

/**
 * A sound's player in the middle of `room`: the button and the line on one
 * row, the clock under the line, the file's name under both. Zoomed out, the
 * clock stays as long as a picture's state does, and the name goes with a
 * picture's. What it says is
 * the sound's state now; while the sound plays, node-sound-player.ts writes
 * it on the elements themselves.
 */
function renderPlayer(room: NodePictureRoom, node: string, facts: NodePictureFacts, label: string): VNode {
    const size = soundRoom(room);
    const x = room.x + Math.round((room.width - size.width) / 2);
    const y = room.y + Math.round((room.height - size.height) / 2);
    const name = fileName(facts.path);
    const state = soundStateOf(node, facts);
    const row = y + 28;
    const lineX = x + PLAYER_MARGIN_PX + 2 * PLAYER_BUTTON_R_PX + PLAYER_MARGIN_PX;
    const lineWidth = Math.max(20, x + size.width - PLAYER_MARGIN_PX - 5 - lineX);
    const done = Math.round(soundProgress(state) * lineWidth * 10) / 10;
    const words = (text: string, at: { x: number; y: number; anchor: string }, zoom: string, clock = false): VNode => svg('text', {
        class: { 'node-picture-words': true, [zoom]: true, 'node-sound-clock': clock },
        // Inline: the stock `text` rule centres every text.
        style: { 'text-anchor': at.anchor },
        attrs: { x: at.x, y: at.y, 'text-anchor': at.anchor, 'dominant-baseline': 'hanging' }
    }, text);
    return svg('g', {
        class: { 'node-picture': true, 'node-picture-sound': true, 'node-sound': true, playing: state.playing, failed: state.failed !== undefined },
        attrs: { role: 'group', 'aria-label': label, [SOUND_PLAYER_ATTR]: soundPlayerId(node, facts) }
    },
    svg('title', {}, label),
    svg('rect', { class: { 'node-picture-frame': true }, attrs: { x, y, width: size.width, height: size.height, rx: 2 } }),
    svg('g', {
        class: { 'node-sound-button': true },
        attrs: {
            transform: `translate(${x + PLAYER_MARGIN_PX + PLAYER_BUTTON_R_PX}, ${row})`,
            role: 'button', tabindex: 0, 'aria-label': soundButtonLabel(state, name), 'aria-disabled': String(state.failed !== undefined),
            [SOUND_CONTROL_ATTR]: 'toggle', 'data-sound-name': name
        }
    },
    svg('circle', { attrs: { r: PLAYER_BUTTON_R_PX } }),
    svg('path', { class: { 'node-sound-play': true }, attrs: { d: 'M-4,-6.5 L7,0 L-4,6.5 Z' } }),
    svg('path', { class: { 'node-sound-pause': true }, attrs: { d: 'M-5,-6 h3.5 v12 h-3.5 Z M1.5,-6 h3.5 v12 h-3.5 Z' } })),
    svg('g', {
        class: { 'node-sound-line': true },
        attrs: {
            transform: `translate(${lineX}, ${row})`,
            role: 'slider', tabindex: 0, 'aria-label': `Position in ${name}`,
            'aria-valuemin': 0, 'aria-valuemax': Math.round(state.length ?? 0), 'aria-valuenow': Math.floor(state.at),
            'aria-valuetext': soundValueText(state), 'aria-disabled': String(state.length === undefined),
            [SOUND_CONTROL_ATTR]: 'seek', 'data-sound-width': lineWidth
        }
    },
    // As tall as a pointer needs, seen or not; as wide as the line, which a press is measured on.
    svg('rect', { class: { 'node-sound-reach': true }, attrs: { x: 0, y: -9, width: lineWidth, height: 18 } }),
    svg('rect', { class: { 'node-sound-track': true }, attrs: { x: 0, y: -1.5, width: lineWidth, height: 3, rx: 1.5 } }),
    svg('rect', { class: { 'node-sound-done': true }, attrs: { x: 0, y: -1.5, width: done, height: 3, rx: 1.5 } }),
    svg('circle', { class: { 'node-sound-thumb': true }, attrs: { cx: done, cy: 0, r: 5 } })),
    words(soundWords(state), { x: lineX, y: row + 11, anchor: 'start' }, ZOOM_TEXT_CLASSES.name, true),
    words(cutName(name, Math.floor((size.width - 2 * PLAYER_MARGIN_PX) / PLAYER_CHAR_PX)), { x: x + size.width / 2, y: y + size.height - 21, anchor: 'middle' }, ZOOM_TEXT_CLASSES.detail));
}

/**
 * The picture of a node whose room is `room`, in the node's own coordinates,
 * or nothing for a node that keeps none. The render that only measures the
 * nodes (`hidden`) draws no player: no one sees it, and the Tab key and a
 * screen reader would find every sound twice.
 */
export function renderNodePicture(args: Record<string, unknown> | undefined, targetKind?: string): VNode[] {
    const room = pictureRoomOf(args);
    if (!room) {
        return [];
    }
    const facts = pictureFactsOf(args);
    let state: DrawnPictureState = facts.state;
    let src: string | undefined;
    let drawn = { width: room.width, height: room.height };
    if (facts.state === 'image' || facts.state === 'animated') {
        drawn = fitPicture(room, facts.width && facts.height ? { width: facts.width, height: facts.height } : undefined);
        const copy = thumbnailOf(facts, drawn);
        if (copy.state === 'ready') {
            src = copy.src;
        } else {
            state = copy.state === 'loading' ? 'loading' : 'unreadable';
        }
    }
    const kind = room.kind ?? 'picture';
    const label = nodePictureLabel(state, facts, room.alt, kind);
    if (state === 'sound') {
        return targetKind === 'hidden' ? [] : [renderPlayer(room, String(args![WorkflowDiagramMetadata.AST_PATH] ?? ''), facts, label)];
    }
    const cx = room.x + room.width / 2;
    const cy = room.y + room.height / 2;
    const frame = (dashed: boolean): VNode => svg('rect', {
        class: { 'node-picture-frame': true, 'node-picture-frame-empty': dashed },
        attrs: { x: room.x, y: room.y, width: room.width, height: room.height, rx: 2 }
    });
    const words = (text: string, dy: number, detail = false): VNode => svg('text', {
        class: { 'node-picture-words': true, [detail ? ZOOM_TEXT_CLASSES.detail : ZOOM_TEXT_CLASSES.name]: true },
        attrs: { x: cx, y: cy + dy, 'text-anchor': 'middle', 'dominant-baseline': 'hanging' }
    }, text);
    let content: VNode[];
    if (src) {
        const x = room.x + Math.round((room.width - drawn.width) / 2);
        const y = room.y + Math.round((room.height - drawn.height) / 2);
        content = [
            svg('image', {
                class: { 'node-picture-image': true },
                attrs: { href: src, x, y, width: drawn.width, height: drawn.height, preserveAspectRatio: 'xMidYMid meet' }
            }),
            svg('rect', { class: { 'node-picture-border': true }, attrs: { x, y, width: drawn.width, height: drawn.height } }),
            ...(state === 'animated'
                ? [svg('g', { class: { 'node-picture-chip': true } },
                    svg('rect', { attrs: { x: x + drawn.width - 30, y: y + 4, width: 26, height: 14, rx: 3 } }),
                    svg('text', { attrs: { x: x + drawn.width - 17, y: y + 11, 'text-anchor': 'middle', 'dominant-baseline': 'central' } }, 'GIF'))]
                : [])
        ];
    } else if (state === 'video') {
        content = [frame(false), filmGlyph(cx, cy - 10), words(WORDS.video, 14), ...(facts.path ? [words(fileName(facts.path), 28, true)] : [])];
    } else {
        const shown = state as Exclude<DrawnPictureState, 'image' | 'animated' | 'video' | 'sound'>;
        const crossed = shown === 'missing' || shown === 'unsupported' || shown === 'unreadable' || shown === 'too-large';
        const size = shown === 'too-large' && facts.width && facts.height ? [words(`${facts.width} × ${facts.height}`, 28, true)] : [];
        content = [
            frame(shown === 'none'),
            ...(shown === 'loading' ? []
                : [kind === 'sound' ? soundGlyph(cx, cy - 10, crossed)
                    : kind === 'video' && shown === 'none' ? filmGlyph(cx, cy - 10) : pictureGlyph(cx, cy - 10, crossed)]),
            words(WORDS_OF[kind]?.[shown] ?? WORDS[shown], shown === 'loading' ? -6 : 14),
            ...size
        ];
    }
    return [svg('g', {
        class: { 'node-picture': true, [`node-picture-${state}`]: true },
        attrs: { role: 'img', 'aria-label': label }
    }, svg('title', {}, label), ...content)];
}
