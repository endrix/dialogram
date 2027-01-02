// @vitest-environment happy-dom
/**
 * A sound in a node's body, played: the player's drawing and words, its
 * length read once, play and pause and the position by mouse and by keyboard,
 * one sound at a time, stopped when its node leaves the screen, when a run
 * starts and when another diagram of the window plays; and the empty body's
 * words and glyph by the kind the product gives.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EXECUTION_OVERLAY_ACTION_KIND, NODE_PICTURE_BYTES_MESSAGE, NODE_PICTURE_READ_MESSAGE, NODE_SOUND_PLAYING_MESSAGE, NODE_SOUND_STOP_MESSAGE, WorkflowDiagramMetadata,
    type NodePictureFacts, type NodePictureRoom
} from '@dialogram/shared';
import { renderNodePicture } from '../src/node-picture-view';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import {
    clock, installSoundControls, setSoundEnvironment, SOUND_ANSWER_WITHIN_MS, soundPlays, TICK_MS, type SoundEnvironment, type SoundMedia
} from '../src/node-sound-player';

const ROOM: NodePictureRoom = { x: 50, y: 40, width: 200, height: 83, inputs: ['In'], kind: 'sound', sounds: true };
const sound = (name: string, mtimeMs = 1): NodePictureFacts => ({ state: 'sound', path: `/run/${name}`, mtimeMs, bytes: 9 });
const argsOf = (node: string, facts?: NodePictureFacts, room: NodePictureRoom = ROOM): Record<string, unknown> => ({
    [WorkflowDiagramMetadata.AST_PATH]: node, [WorkflowDiagramMetadata.PICTURE_ROOM]: room, ...(facts ? { [WorkflowDiagramMetadata.PICTURE]: facts } : {})
});

/** The drawing's elements (the GLSP `svg` helper gives `{tag, props, children}` here). */
function element(vnode: any): Element {
    const made = document.createElementNS('http://www.w3.org/2000/svg', vnode.tag);
    for (const [name, value] of Object.entries(vnode.props?.attrs ?? {})) made.setAttribute(name, String(value));
    for (const [name, on] of Object.entries(vnode.props?.class ?? {})) if (on) made.classList.add(name);
    for (const child of vnode.children ?? []) made.append(typeof child === 'object' ? element(child) : document.createTextNode(String(child)));
    return made;
}
function draw(...nodes: Array<[string, NodePictureFacts]>): void {
    document.body.replaceChildren(...nodes.flatMap(([node, facts]) => renderNodePicture(argsOf(node, facts)).map(element)));
    for (const player of document.querySelectorAll('.node-sound')) {
        player.getBoundingClientRect = () => box;
        player.querySelector('[data-sound-control="seek"]')!.getBoundingClientRect = () => ({ left: 100, width: 100 }) as DOMRect;
    }
}
let box: DOMRect;

class FakeMedia implements SoundMedia {
    position = 0;
    playing = false;
    closed = false;
    ended: () => void = () => {};
    constructor(readonly ready: Promise<number | undefined>) {}
    async play(): Promise<void> { this.playing = true; }
    pause(): void { this.playing = false; }
    at(): number { return this.position; }
    seek(seconds: number): void { this.position = seconds; }
    onEnd(listener: () => void): void { this.ended = listener; }
    close(): void { this.playing = false; this.closed = true; }
}
class FakeWebview implements SoundEnvironment {
    posted: any[] = [];
    media: FakeMedia[] = [];
    seconds: number | undefined = 10;
    refuse = false;
    broken = false;
    silent = false;
    handler: (message: unknown) => void = () => {};
    post(message: any): boolean {
        this.posted.push(message);
        if (message.type === NODE_PICTURE_READ_MESSAGE && !this.silent) {
            queueMicrotask(() => this.handler({
                type: NODE_PICTURE_BYTES_MESSAGE,
                payload: { requestId: message.payload.requestId, ...(this.refuse ? { ok: false, refusal: 'missing' } : { ok: true, mimeType: 'audio/wav', bytes: new Uint8Array(9) }) }
            }));
        }
        return true;
    }
    onMessage(handler: (message: unknown) => void): () => void { this.handler = handler; return () => {}; }
    open(): SoundMedia {
        const made = new FakeMedia(this.broken ? Promise.reject(new Error('no')) : Promise.resolve(this.seconds));
        this.media.push(made);
        return made;
    }
    last(): FakeMedia { return this.media[this.media.length - 1]; }
    asked(): string[] { return this.posted.filter(each => each.type === NODE_PICTURE_READ_MESSAGE).map(each => each.payload.path); }
}

let webview: FakeWebview;
let uninstall: () => void;
const flush = (): Promise<void> => vi.advanceTimersByTimeAsync(0) as unknown as Promise<void>;
const player = (at = 0): Element => document.querySelectorAll('.node-sound')[at];
const button = (at = 0): Element => player(at).querySelector('[data-sound-control="toggle"]')!;
const line = (at = 0): Element => player(at).querySelector('[data-sound-control="seek"]')!;
const said = (at = 0): string => player(at).querySelector('.node-sound-clock')!.textContent!;
const press = async (target: Element, type = 'click', more: MouseEventInit = {}): Promise<MouseEvent> => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...more });
    target.dispatchEvent(event);
    await flush();
    return event;
};
const key = async (target: Element, name: string): Promise<void> => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    await flush();
};

beforeEach(async () => {
    vi.useFakeTimers();
    box = { left: 0, top: 0, right: 100, bottom: 50 } as DOMRect;
    webview = new FakeWebview();
    setSoundEnvironment(webview);
    uninstall = installSoundControls();
    draw(['a', sound('one.wav')], ['b', sound('two.wav')]);
    await flush();
});
afterEach(() => {
    uninstall();
    setSoundEnvironment(undefined);
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('a sound\'s player', () => {
    it('is a group with the file\'s name, a button and a position, each named and reached by the keyboard', () => {
        expect(player().getAttribute('role')).toBe('group');
        expect(player().getAttribute('aria-label')).toBe('Sound: one.wav');
        expect(player().querySelector('title')!.textContent).toBe('Sound: one.wav');
        expect([button().getAttribute('role'), button().getAttribute('tabindex'), button().getAttribute('aria-label')]).toEqual(['button', '0', 'Play one.wav']);
        expect([line().getAttribute('role'), line().getAttribute('tabindex'), line().getAttribute('aria-valuetext')]).toEqual(['slider', '0', '0:00 of 0:10']);
        expect([...player().querySelectorAll('text')].map(each => each.textContent)).toEqual(['0:00 / 0:10', 'one.wav']);
    });

    it('is inside the room, whatever its size, and in the middle of a larger one', () => {
        for (const room of [ROOM, { ...ROOM, width: 140 }, { ...ROOM, width: 260, height: 260 }]) {
            const [group] = renderNodePicture(argsOf('a', sound('one.wav'), room)).map(element);
            const frame = group.querySelector('.node-picture-frame')!;
            const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => Number(frame.getAttribute(name)));
            // On whole pixels: at most half a one off.
            expect(Math.abs(x + width / 2 - room.x - room.width / 2)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(y + height / 2 - room.y - room.height / 2)).toBeLessThanOrEqual(0.5);
            expect(width).toBeLessThanOrEqual(room.width);
            expect(height).toBeLessThanOrEqual(83);
        }
    });

    it('is drawn where it is seen only, not in the render that measures the nodes', () => {
        expect(renderNodePicture(argsOf('a', sound('rain.wav')), 'hidden')).toEqual([]);
        expect(renderNodePicture(argsOf('a', sound('rain.wav')), 'main')).toHaveLength(1);
    });

    it('keeps its clock as far out as a body says its state, and its name as far as a picture does', () => {
        const [group] = renderNodePicture(argsOf('a', sound('rain.wav'))).map(element);
        const [clock, name] = [...group.querySelectorAll('text')].map(each => [...each.classList]);
        expect(clock).toEqual(expect.arrayContaining(['node-sound-clock', 'zoom-name']));
        expect(clock).not.toContain('zoom-detail');
        expect(name).toContain('zoom-detail');
    });

    it('keeps a long name in its frame, its extension with it, and says it whole in its title', () => {
        const long = 'the_sound_of_a_fox_that_walks_over_dry_leaves_in_the_evening__0.wav';
        const [group] = renderNodePicture(argsOf('a', sound(long))).map(element);
        const shown = [...group.querySelectorAll('text')].pop()!.textContent!;
        expect(shown.length).toBeLessThan(32);
        expect(shown).toMatch(/^the_sound_of.*….*__0\.wav$/);
        expect(group.querySelector('title')!.textContent).toBe(`Sound: ${long}`);
    });

    it('plays nothing by itself: its length is read once, one file at a time, and the bytes let go', async () => {
        expect(webview.asked()).toEqual(['/run/one.wav', '/run/two.wav']);
        expect(webview.media.map(media => [media.playing, media.closed])).toEqual([[false, true], [false, true]]);
        draw(['a', sound('one.wav')], ['b', sound('two.wav')], ['c', sound('one.wav')]);
        await flush();
        expect(webview.asked()).toHaveLength(2);
        // A file that changed is another sound.
        draw(['a', sound('one.wav', 2)]);
        await flush();
        expect(webview.asked()).toHaveLength(3);
    });

    it('plays and pauses at its button, its clock and its line following, and the diagram is not drawn for it', async () => {
        await press(button());
        expect(webview.last().playing).toBe(true);
        expect(player().classList.contains('playing')).toBe(true);
        expect(button().getAttribute('aria-label')).toBe('Pause one.wav');
        webview.last().position = 5;
        await vi.advanceTimersByTimeAsync(TICK_MS);
        expect(said()).toBe('0:05 / 0:10');
        const width = Number(line().getAttribute('data-sound-width'));
        expect(Number(player().querySelector('.node-sound-done')!.getAttribute('width'))).toBeCloseTo(width / 2, 0);
        expect([line().getAttribute('aria-valuenow'), line().getAttribute('aria-valuemax'), line().getAttribute('aria-valuetext')]).toEqual(['5', '10', '0:05 of 0:10']);
        await press(button());
        expect(webview.last().playing).toBe(false);
        expect(said()).toBe('0:05 / 0:10');
        // A drawing in between says the same.
        draw(['a', sound('one.wav')], ['b', sound('two.wav')]);
        expect(said()).toBe('0:05 / 0:10');
        await press(button());
        expect(webview.last().position).toBe(5);
        webview.last().ended();
        expect([said(), player().classList.contains('playing'), soundPlays()]).toEqual(['0:00 / 0:10', false, false]);
    });

    it('is one at a time: another one\'s press stops it, and the host is told for the window\'s other diagrams', async () => {
        await press(button(0));
        const first = webview.last();
        await press(button(1));
        expect([first.playing, first.closed]).toEqual([false, true]);
        expect([player(0).classList.contains('playing'), player(1).classList.contains('playing')]).toEqual([false, true]);
        expect(webview.posted.filter(each => each.type === NODE_SOUND_PLAYING_MESSAGE)).toHaveLength(2);
        webview.handler({ type: NODE_SOUND_STOP_MESSAGE });
        expect(soundPlays()).toBe(false);
    });

    it.each<[string, () => void]>([
        ['is panned off the screen', () => { box = { left: -200, top: 0, right: -100, bottom: 50 } as DOMRect; }],
        ['is drawn no more', () => document.body.replaceChildren()],
        ['has another file', () => draw(['a', sound('one.wav', 2)], ['b', sound('two.wav')])]
    ])('stops when its node %s', async (_what, gone) => {
        await press(button());
        const media = webview.last();
        gone();
        await vi.advanceTimersByTimeAsync(TICK_MS);
        expect([media.playing, media.closed, soundPlays()]).toEqual([false, true, false]);
    });

    it('stops when a run starts', async () => {
        await press(button());
        new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, events: [{ type: 'run.started', runId: 'r2' }] } as any);
        expect([soundPlays(), said()]).toEqual([false, '0:00 / 0:10']);
    });

    it('is moved by a press and a drag on its line, playing or not', async () => {
        await press(line(), 'mousedown', { clientX: 130 });
        expect([webview.last().position, webview.last().playing, said()]).toEqual([3, false, '0:03 / 0:10']);
        await press(document.body, 'mousemove', { clientX: 170 });
        expect(webview.last().position).toBe(7);
        await press(document.body, 'mouseup', { clientX: 170 });
        await press(document.body, 'mousemove', { clientX: 190 });
        expect(webview.last().position).toBe(7);
        await press(button());
        expect([webview.last().position, webview.last().playing]).toEqual([7, true]);
    });

    it('is worked by the keyboard: Enter and Space on the button, the arrows, Home and End on the line', async () => {
        await key(button(), 'Enter');
        expect(soundPlays()).toBe(true);
        await key(button(), ' ');
        expect(soundPlays()).toBe(false);
        for (const [name, at] of [['ArrowRight', 5], ['ArrowLeft', 0], ['End', 10], ['ArrowRight', 10], ['Home', 0]] as const) {
            await key(line(), name);
            expect(webview.last().position, name).toBe(at);
        }
    });

    it('keeps its events from the diagram\'s tools, and no other', async () => {
        const seen: string[] = [];
        for (const type of ['mousedown', 'click', 'dblclick', 'keydown']) document.body.addEventListener(type, event => void seen.push(event.type), { once: false });
        for (const type of ['mousedown', 'click', 'dblclick']) await press(button(), type);
        await key(button(), 'Enter');
        expect(seen).toEqual([]);
        // The rest of the body opens the file as it does for a picture.
        await press(player().querySelector('.node-picture-frame')!, 'dblclick');
        await key(button(), 'Delete');
        expect(seen).toEqual(['dblclick', 'keydown']);
    });

    it.each<[string, (view: FakeWebview) => void, string]>([
        ['the host refuses it', view => { view.refuse = true; }, 'cannot be read'],
        ['the browser cannot decode it', view => { view.broken = true; }, 'cannot be played here'],
        ['the host does not answer', view => { view.silent = true; }, 'cannot be read']
    ])('says why, and has no button to press, where %s', async (_what, set, words) => {
        set(webview);
        draw(['c', sound('three.wav')]);
        await vi.advanceTimersByTimeAsync(SOUND_ANSWER_WITHIN_MS);
        expect([said(), button().getAttribute('aria-disabled')]).toEqual([words, 'true']);
        const asked = webview.asked().length;
        await press(button());
        expect([soundPlays(), webview.asked().length]).toEqual([false, asked]);
    });

    it('says its position alone where the file does not say its length', async () => {
        webview.seconds = undefined;
        draw(['c', sound('live.ogg')]);
        await flush();
        expect(said()).toBe('0:00');
        expect(line().getAttribute('aria-disabled')).toBe('true');
    });

    it('has a clock of minutes, and of hours past one', () => {
        expect([0, 7.9, 65, 3599, 3723].map(clock)).toEqual(['0:00', '0:07', '1:05', '59:59', '1:02:03']);
    });
});

describe('an empty body', () => {
    const empty = (kind?: 'video' | 'sound'): { words: string; label: string; shapes: string } => {
        const { kind: _, sounds: __, ...room } = ROOM;
        const [group] = renderNodePicture(argsOf('a', undefined, { ...room, ...(kind ? { kind } : {}) })).map(element);
        expect(group.querySelector('.node-picture-frame-empty')).not.toBeNull();
        return { words: group.querySelector('text')!.textContent!, label: group.getAttribute('aria-label')!, shapes: group.querySelector('.node-picture-glyph')!.innerHTML };
    };

    it('says what will come, by the kind the product gives, each with its own glyph', () => {
        expect([empty(), empty('video'), empty('sound')].map(({ words, label }) => [words, label])).toEqual([
            ['no picture yet', 'Picture: none yet'], ['no video yet', 'Video: none yet'], ['no sound yet', 'Sound: none yet']
        ]);
        expect(new Set([empty(), empty('video'), empty('sound')].map(({ shapes }) => shapes)).size).toBe(3);
    });
});
