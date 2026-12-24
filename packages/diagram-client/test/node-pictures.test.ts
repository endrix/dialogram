/**
 * A node's picture, drawn: each state with its words and its `aria-label`,
 * the picture in its room with its aspect and never larger than its pixels,
 * and the copies the webview makes of it (node-picture-thumbnails.ts): asked
 * for once, decoded one at a time, given up least recently drawn first, and
 * failed, not waited for, when the host refuses or does not answer.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    NODE_PICTURE_BYTES_MESSAGE,
    NODE_PICTURE_READ_MESSAGE,
    WorkflowDiagramMetadata,
    type NodePictureFacts,
    type NodePictureRoom
} from '@dialogram/shared';
import { renderNodePicture } from '../src/node-picture-view';
import {
    ANSWER_WITHIN_MS,
    KEPT_AT_MOST,
    picturesPending,
    setPictureRedraw,
    setThumbnailEnvironment,
    thumbnailCounts,
    thumbnailOf,
    type ThumbnailEnvironment
} from '../src/node-picture-thumbnails';

const here = path.dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(path.resolve(here, '../src/diagram-client.css'), 'utf8');
const VIEWS = readFileSync(path.resolve(here, '../src/views.ts'), 'utf8');
const EXPORT = readFileSync(path.resolve(here, '../src/svg-export-command.ts'), 'utf8');

// The GLSP `svg` helper gives `{tag, props, children}` here.
const attrsOf = (vnode: any): Record<string, any> => vnode?.props?.attrs ?? {};
const classesOf = (vnode: any): Record<string, boolean> => vnode?.props?.class ?? {};
function all(vnode: any): any[] {
    return [vnode, ...((vnode?.children ?? []) as any[]).filter(child => typeof child === 'object').flatMap(all)];
}
const textOf = (vnode: any): string => all(vnode).filter(v => v.tag === 'text').map(v => v.children.filter((c: any) => typeof c === 'string').join('')).join(' | ');

/** A stand-in webview: what is posted, the answers it gets, the decodes it makes and the timers. */
class FakeWebview implements ThumbnailEnvironment {
    posted: any[] = [];
    decodes: Array<{ size: { width: number; height: number }; resolve: (src: string) => void; reject: (e: Error) => void }> = [];
    timers: Array<{ run: () => void; ms: number; cleared: boolean }> = [];
    ratio = 1;
    private handler: ((message: unknown) => void) | undefined;

    post(message: unknown): boolean {
        this.posted.push(message);
        return true;
    }
    onMessage(handler: (message: unknown) => void): () => void {
        this.handler = handler;
        return () => { this.handler = undefined; };
    }
    decode(_bytes: Uint8Array, _mime: string, size: { width: number; height: number }): Promise<string> {
        return new Promise((resolve, reject) => this.decodes.push({ size, resolve, reject }));
    }
    pixelRatio(): number {
        return this.ratio;
    }
    setTimeout(run: () => void, ms: number): unknown {
        const timer = { run, ms, cleared: false };
        this.timers.push(timer);
        return timer;
    }
    clearTimeout(handle: unknown): void {
        (handle as { cleared: boolean }).cleared = true;
    }
    answer(requestId: string, answer: Record<string, unknown>): void {
        this.handler?.({ type: NODE_PICTURE_BYTES_MESSAGE, payload: { requestId, ...answer } });
    }
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const ROOM: NodePictureRoom = { x: 6, y: 50, width: 364, height: 364, inputs: ['In'] };
const argsOf = (facts?: NodePictureFacts, room: NodePictureRoom = ROOM): Record<string, unknown> => ({
    [WorkflowDiagramMetadata.PICTURE_ROOM]: room,
    ...(facts ? { [WorkflowDiagramMetadata.PICTURE]: facts } : {})
});
const PHOTO: NodePictureFacts = { state: 'image', path: '/run/out/photo.png', mtimeMs: 1, bytes: 10, width: 1920, height: 1080, format: 'png' };

let webview: FakeWebview;
let redraws = 0;
beforeEach(() => {
    webview = new FakeWebview();
    setThumbnailEnvironment(webview);
    redraws = 0;
    setPictureRedraw(() => { redraws++; });
});
afterEach(() => {
    setPictureRedraw(undefined);
    setThumbnailEnvironment(undefined);
});

describe('a node picture, drawn', () => {
    it('is nothing for a node that keeps no room: such a node is drawn as before', () => {
        expect(renderNodePicture(undefined)).toEqual([]);
        expect(renderNodePicture({})).toEqual([]);
        expect(renderNodePicture({ [WorkflowDiagramMetadata.PICTURE]: PHOTO })).toEqual([]);
        // The family's mark is left out only where a picture is drawn in its place.
        expect(VIEWS).toMatch(/\.\.\.\(marked && !pictured && family\?\.icon/);
        expect(VIEWS).toMatch(/\.\.\.\(marked && !pictured && family\?\.image/);
    });

    it('before the run reaches the node: the empty dashed frame of the whole room, and words that say so', () => {
        const [group] = renderNodePicture(argsOf()) as any[];
        expect(classesOf(group)).toMatchObject({ 'node-picture': true, 'node-picture-none': true });
        expect(attrsOf(group)).toMatchObject({ role: 'img', 'aria-label': 'Picture: none yet' });
        const frame = all(group).find(v => classesOf(v)['node-picture-frame']);
        expect(classesOf(frame)['node-picture-frame-empty']).toBe(true);
        expect(attrsOf(frame)).toMatchObject({ x: 6, y: 50, width: 364, height: 364 });
        expect(textOf(group)).toBe('no picture yet');
        // The same words for a screen reader, as a tooltip.
        expect(all(group).find(v => v.tag === 'title').children).toEqual(['Picture: none yet']);
    });

    it('while its copy is made: loading, and the copy is asked for once', () => {
        const [group] = renderNodePicture(argsOf(PHOTO)) as any[];
        expect(classesOf(group)['node-picture-loading']).toBe(true);
        expect(attrsOf(group)['aria-label']).toBe('Picture loading: photo.png');
        renderNodePicture(argsOf(PHOTO));
        expect(webview.posted).toEqual([{ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId: expect.any(String), path: '/run/out/photo.png' } }]);
    });

    it('once made: the picture at its aspect, centred in the room, and the diagram drawn again', async () => {
        renderNodePicture(argsOf(PHOTO));
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        await flush();
        // A 16:9 picture in a 364 square room: 364 by 205, the copy that size.
        expect(webview.decodes[0].size).toEqual({ width: 364, height: 205 });
        webview.decodes[0].resolve('data:image/png;base64,AAAA');
        await flush();
        expect(redraws).toBe(1);
        const [group] = renderNodePicture(argsOf(PHOTO)) as any[];
        expect(classesOf(group)['node-picture-image']).toBe(true);
        expect(attrsOf(group)['aria-label']).toBe('Picture: photo.png, 1920 by 1080 pixels');
        const image = all(group).find(v => v.tag === 'image');
        expect(attrsOf(image)).toMatchObject({ href: 'data:image/png;base64,AAAA', x: 6, y: 50 + 80, width: 364, height: 205 });
    });

    it('a picture smaller than the room is drawn at its own size, not scaled up', async () => {
        const small = { ...PHOTO, path: '/run/out/icon.png', width: 64, height: 48 };
        renderNodePicture(argsOf(small));
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        await flush();
        expect(webview.decodes[0].size).toEqual({ width: 64, height: 48 });
        webview.decodes[0].resolve('data:image/png;base64,BBBB');
        await flush();
        const image = all(renderNodePicture(argsOf(small))[0]).find(v => v.tag === 'image');
        expect(attrsOf(image)).toMatchObject({ width: 64, height: 48, x: 6 + 150, y: 50 + 158 });
    });

    it('the producer\'s words for it are its label', async () => {
        renderNodePicture(argsOf(PHOTO, { ...ROOM, alt: 'the painted photo' }));
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        await flush();
        webview.decodes[0].resolve('data:image/png;base64,AAAA');
        await flush();
        expect(attrsOf(renderNodePicture(argsOf(PHOTO, { ...ROOM, alt: 'the painted photo' }))[0])['aria-label']).toBe('Picture: the painted photo');
    });

    it('a GIF: its first frame, with a chip that says it is one', async () => {
        const loop: NodePictureFacts = { ...PHOTO, state: 'animated', path: '/run/out/loop.gif', format: 'gif', width: 100, height: 100 };
        renderNodePicture(argsOf(loop));
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/gif', bytes: new Uint8Array([1]) });
        await flush();
        webview.decodes[0].resolve('data:image/png;base64,CCCC');
        await flush();
        const [group] = renderNodePicture(argsOf(loop)) as any[];
        expect(classesOf(group)['node-picture-animated']).toBe(true);
        expect(attrsOf(group)['aria-label']).toBe('Animated picture, first frame: loop.gif, 100 by 100 pixels');
        expect(textOf(group)).toBe('GIF');
    });

    it('a video: its placeholder and its name, and nothing is asked of the host', () => {
        const [group] = renderNodePicture(argsOf({ state: 'video', path: '/run/out/clip.mp4' })) as any[];
        expect(classesOf(group)['node-picture-video']).toBe(true);
        expect(attrsOf(group)['aria-label']).toBe('Video, not played here: clip.mp4');
        expect(textOf(group)).toBe('video | clip.mp4');
        expect(webview.posted).toEqual([]);
    });

    it('too large, missing, not a picture: a crossed glyph and the reason, and nothing is asked of the host', () => {
        const cases: Array<[NodePictureFacts, string, string]> = [
            [{ state: 'too-large', path: '/a/huge.png', width: 9000, height: 9000 }, 'too large to show | 9000 × 9000', 'Picture too large to show: huge.png, 9000 by 9000 pixels'],
            [{ state: 'missing', path: '/a/gone.png' }, 'file not found', 'Picture not found: gone.png'],
            [{ state: 'unsupported', path: '/a/drawing.svg' }, 'not a picture', 'Not a picture that can be shown: drawing.svg']
        ];
        for (const [facts, words, label] of cases) {
            const [group] = renderNodePicture(argsOf(facts)) as any[];
            expect(classesOf(group)[`node-picture-${facts.state}`], facts.state).toBe(true);
            expect(attrsOf(group)['aria-label']).toBe(label);
            expect(textOf(group)).toBe(words);
            expect(all(group).some(v => classesOf(v)['node-picture-cross'])).toBe(true);
        }
        expect(webview.posted).toEqual([]);
    });

    it('refused by the host, or not decoded: cannot be read', async () => {
        renderNodePicture(argsOf(PHOTO));
        webview.answer(webview.posted[0].payload.requestId, { ok: false, refusal: 'outside-workspace' });
        await flush();
        expect(redraws).toBe(1);
        const [refused] = renderNodePicture(argsOf(PHOTO)) as any[];
        expect(classesOf(refused)['node-picture-unreadable']).toBe(true);
        expect(attrsOf(refused)['aria-label']).toBe('Picture could not be read: photo.png');
        expect(textOf(refused)).toBe('cannot be read');

        const other = { ...PHOTO, path: '/run/out/broken.png' };
        renderNodePicture(argsOf(other));
        webview.answer(webview.posted[1].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        await flush();
        webview.decodes[0].reject(new Error('The source image could not be decoded.'));
        await flush();
        expect(classesOf(renderNodePicture(argsOf(other))[0])['node-picture-unreadable']).toBe(true);
    });

    it('from a host that does not answer (one older than the request): cannot be read, after a bound', () => {
        renderNodePicture(argsOf(PHOTO));
        expect(webview.timers[0].ms).toBe(ANSWER_WITHIN_MS);
        webview.timers[0].run();
        expect(redraws).toBe(1);
        expect(classesOf(renderNodePicture(argsOf(PHOTO))[0])['node-picture-unreadable']).toBe(true);
    });
});

describe('the copies', () => {
    it('are decoded one at a time', async () => {
        const a = { ...PHOTO, path: '/a.png' };
        const b = { ...PHOTO, path: '/b.png' };
        thumbnailOf(a, { width: 100, height: 100 });
        thumbnailOf(b, { width: 100, height: 100 });
        for (const posted of webview.posted) {
            webview.answer(posted.payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        }
        await flush();
        expect(webview.decodes).toHaveLength(1);
        webview.decodes[0].resolve('data:,a');
        await flush();
        expect(webview.decodes).toHaveLength(2);
        webview.decodes[1].resolve('data:,b');
        await flush();
        expect(thumbnailOf(b, { width: 100, height: 100 })).toEqual({ state: 'ready', src: 'data:,b' });
    });

    it(`are kept ${KEPT_AT_MOST} at most, the least recently drawn given up first`, () => {
        for (let i = 0; i <= KEPT_AT_MOST; i++) {
            thumbnailOf({ ...PHOTO, path: `/p${i}.png` }, { width: 10, height: 10 });
        }
        expect(thumbnailCounts().kept).toBe(KEPT_AT_MOST);
        const asked = webview.posted.length;
        // The first was given up: drawn again, it is asked for again.
        thumbnailOf({ ...PHOTO, path: '/p0.png' }, { width: 10, height: 10 });
        expect(webview.posted.length).toBe(asked + 1);
    });

    it('are of the drawn size in device pixels, two at most, and never past the picture\'s own', () => {
        webview.ratio = 3;
        thumbnailOf(PHOTO, { width: 200, height: 100 });
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        return flush().then(() => {
            expect(webview.decodes[0].size).toEqual({ width: 400, height: 200 });
        });
    });

    it('a file changed since: another copy', () => {
        thumbnailOf(PHOTO, { width: 10, height: 10 });
        thumbnailOf({ ...PHOTO, mtimeMs: 2 }, { width: 10, height: 10 });
        expect(webview.posted).toHaveLength(2);
    });

    it('an export waits for the copies its drawing asked for', async () => {
        expect(await picturesPending()).toBe(false);
        thumbnailOf(PHOTO, { width: 10, height: 10 });
        let done = false;
        const waiting = picturesPending().then(value => { done = true; return value; });
        await flush();
        expect(done).toBe(false);
        webview.answer(webview.posted[0].payload.requestId, { ok: true, mimeType: 'image/png', bytes: new Uint8Array([1]) });
        await flush();
        webview.decodes[0].resolve('data:,x');
        expect(await waiting).toBe(true);
        // And draws again then, before the copy of the drawing.
        expect(EXPORT).toMatch(/if \(await picturesPending\(\)\) \{\s*await nextRender\(\);\s*\}\s*return run\(\);/);
    });
});

describe('the stylesheet of the pictures', () => {
    const rules = CSS.slice(CSS.indexOf('/* ── A node\'s picture'), CSS.indexOf('/* External actor node styles'));

    it('gives every colour from a theme variable, so dark, light and high contrast each draw it in their own', () => {
        expect(rules.length).toBeGreaterThan(100);
        for (const declaration of rules.match(/(?:fill|stroke|color|background)\s*:\s*[^;]+;/g) ?? []) {
            const value = declaration.split(':').slice(1).join(':').trim();
            expect(value, declaration).toMatch(/^(none;|var\(--)/);
        }
        expect(rules).toMatch(/body\.vscode-high-contrast \.node-picture-frame/);
        expect(rules).toMatch(/body\.vscode-high-contrast-light \.node-picture-frame/);
    });
});
