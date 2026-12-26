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
 *   run has not reached the node;
 * - `loading`: the frame and "loading", while the copy is made
 *   (node-picture-thumbnails.ts);
 * - `image`, `animated`: the picture, its aspect kept, never larger than its
 *   own pixels, centred in the room; a GIF at its first frame, with a chip
 *   saying so;
 * - `video`: a film glyph and the file's name: a video is not played in
 *   the node;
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
    WorkflowDiagramMetadata,
    type NodePictureFacts,
    type NodePictureRoom
} from '@dialogram/shared';
import { thumbnailOf } from './node-picture-thumbnails';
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

/** The words under a glyph, by state. */
const WORDS: Readonly<Record<Exclude<DrawnPictureState, 'image' | 'animated'>, string>> = {
    none: 'no picture yet',
    loading: 'loading',
    video: 'video',
    missing: 'file not found',
    'too-large': 'too large to show',
    unsupported: 'not a picture',
    unreadable: 'cannot be read'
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

/**
 * The picture of a node whose room is `room`, in the node's own coordinates,
 * or nothing for a node that keeps none.
 */
export function renderNodePicture(args: Record<string, unknown> | undefined): VNode[] {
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
    const label = nodePictureLabel(state, facts, room.alt);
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
        const shown = state as Exclude<DrawnPictureState, 'image' | 'animated' | 'video'>;
        const crossed = shown === 'missing' || shown === 'unsupported' || shown === 'unreadable' || shown === 'too-large';
        const size = shown === 'too-large' && facts.width && facts.height ? [words(`${facts.width} × ${facts.height}`, 28, true)] : [];
        content = [
            frame(shown === 'none'),
            ...(shown === 'loading' ? [] : [pictureGlyph(cx, cy - 10, crossed)]),
            words(WORDS[shown], shown === 'loading' ? -6 : 14),
            ...size
        ];
    }
    return [svg('g', {
        class: { 'node-picture': true, [`node-picture-${state}`]: true },
        attrs: { role: 'img', 'aria-label': label }
    }, svg('title', {}, label), ...content)];
}
