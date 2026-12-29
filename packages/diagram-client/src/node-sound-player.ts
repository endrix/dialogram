/**
 * The sounds nodes play.
 *
 * A node whose file is a sound draws a small player (node-picture-view.ts):
 * a button, the position on a line, the clock and the file's name. What is
 * played, and where it is, is kept here, for the page.
 *
 * The bytes come the way a picture's do (`dialogram.picture.read`, answered
 * by `dialogram.picture.bytes`; the host checks the file as it does a
 * picture) and are played from a `blob:` address, the only kind the webview's
 * policy lets media play from. A sound's length is read once, when its node is
 * first drawn, one file at a time, and the bytes are let go; they are asked
 * for again when it is played. So no more than one sound to play and one to
 * measure are held, whatever the diagram has.
 *
 * Nothing plays by itself. One sound plays at a time: starting one stops the
 * one before, in this diagram, and by the host's word in the window's others.
 * It stops, back at its start, when its node leaves the screen (panned away,
 * collapsed, its editor behind another tab, its file changed), and when a run
 * starts. A sound the browser cannot decode says so and has no button.
 *
 * While a sound plays the diagram is not drawn again: the player's own
 * elements are written ({@link paint}). They always say what this module
 * holds, so a drawing in between changes nothing.
 *
 * The controls are the webview's, not the diagram's tools': a press on one
 * selects, drags and opens nothing ({@link installSoundControls}).
 */
import {
    isNodePictureBytesMessage,
    NODE_PICTURE_READ_MESSAGE,
    NODE_SOUND_PLAYING_MESSAGE,
    NODE_SOUND_STOP_MESSAGE,
    type NodePictureFacts
} from '@dialogram/shared';
import { VscodeUi } from './vscode-ui';

/** How often a playing sound's position is drawn, and its node looked for on the screen. */
export const TICK_MS = 200;
/** How far an arrow key moves the position, in seconds. */
export const STEP_S = 5;
/** How long the host has to hand the bytes over, as for a picture. */
export const SOUND_ANSWER_WITHIN_MS = 15_000;
/** The most lengths kept. */
const LENGTHS_AT_MOST = 500;

/** On the player: which node's and which file's it is. */
export const SOUND_PLAYER_ATTR = 'data-sound-player';
/** On its two controls: `toggle` or `seek`. */
export const SOUND_CONTROL_ATTR = 'data-sound-control';

/** One sound, as the browser plays it. */
export interface SoundMedia {
    /** Resolves with its length in seconds (`undefined`: it does not say), rejects when it cannot be decoded. */
    ready: Promise<number | undefined>;
    play(): Promise<void>;
    pause(): void;
    at(): number;
    seek(seconds: number): void;
    onEnd(listener: () => void): void;
    /** Let go of the bytes. */
    close(): void;
}

/** What the module needs of the webview, for a test to stand in for. */
export interface SoundEnvironment {
    post(message: unknown): boolean;
    onMessage(handler: (message: unknown) => void): () => void;
    open(bytes: Uint8Array, mimeType: string): SoundMedia;
}

const browserSound = (bytes: Uint8Array, mimeType: string): SoundMedia => {
    const src = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeType }));
    const audio = new Audio();
    audio.preload = 'metadata';
    const ready = new Promise<number | undefined>((resolve, reject) => {
        audio.addEventListener('loadedmetadata', () => resolve(Number.isFinite(audio.duration) ? audio.duration : undefined), { once: true });
        audio.addEventListener('error', () => reject(new Error('cannot be decoded')), { once: true });
    });
    audio.src = src;
    return {
        ready,
        play: () => audio.play(),
        pause: () => audio.pause(),
        at: () => audio.currentTime,
        seek: seconds => { audio.currentTime = seconds; },
        onEnd: listener => audio.addEventListener('ended', listener),
        close: () => {
            audio.pause();
            audio.removeAttribute('src');
            URL.revokeObjectURL(src);
        }
    };
};

const browserEnvironment = (): SoundEnvironment => ({
    post: message => VscodeUi.instance.post(message),
    onMessage: handler => VscodeUi.instance.onMessage(handler),
    open: browserSound
});

/** What a player shows. */
export interface SoundState {
    playing: boolean;
    /** Seconds from its start. */
    at: number;
    /** Its length in seconds, once read. */
    length?: number;
    /** Why it cannot be played, where it cannot. */
    failed?: string;
}

type Length = { state: 'reading' } | { state: 'read'; seconds?: number } | { state: 'failed'; why: string };

let environment: SoundEnvironment | undefined;
let stopListening: (() => void) | undefined;
const lengths = new Map<string, Length>();
/** Files whose length is still to be read, first drawn first. */
let measuring: Promise<void> = Promise.resolve();
const asked = new Map<string, (answer: { bytes: Uint8Array; mimeType: string } | undefined) => void>();
let nextRequest = 0;
/** The sound that plays, is paused, or was asked for and is on its way: one at a time. */
let current: { player: string; media?: SoundMedia; playing: boolean; at: number; timer?: ReturnType<typeof setInterval> } | undefined;

/** Use `next` in place of the webview (tests); `undefined` puts the webview back. Forgets everything. */
export function setSoundEnvironment(next: SoundEnvironment | undefined): void {
    letGo();
    stopListening?.();
    stopListening = undefined;
    environment = next;
    lengths.clear();
    players.clear();
    playerIds.clear();
    asked.clear();
    measuring = Promise.resolve();
}

function env(): SoundEnvironment {
    environment ??= browserEnvironment();
    stopListening ??= environment.onMessage(message => {
        if ((message as { type?: unknown } | undefined)?.type === NODE_SOUND_STOP_MESSAGE) {
            stopSound();
        } else if (isNodePictureBytesMessage(message)) {
            const payload = message.payload;
            const take = asked.get(payload.requestId);
            asked.delete(payload.requestId);
            take?.(payload.ok === false ? undefined : {
                bytes: payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes as ArrayBufferLike),
                mimeType: payload.mimeType
            });
        }
    });
    return environment;
}

/** The bytes of the file at `path`, or none: refused, or not answered in time. */
function bytesOf(path: string): Promise<{ bytes: Uint8Array; mimeType: string } | undefined> {
    return new Promise(resolve => {
        const requestId = `sound-${++nextRequest}`;
        const timer = setTimeout(() => { asked.delete(requestId); resolve(undefined); }, SOUND_ANSWER_WITHIN_MS);
        asked.set(requestId, answer => { clearTimeout(timer); resolve(answer); });
        if (!env().post({ type: NODE_PICTURE_READ_MESSAGE, payload: { requestId, path } })) {
            clearTimeout(timer);
            asked.delete(requestId);
            resolve(undefined);
        }
    });
}

const fileKey = (facts: NodePictureFacts): string => [facts.path ?? '', facts.mtimeMs ?? '', facts.bytes ?? ''].join('\u0000');

/** The players drawn, by id: the file each plays. */
const players = new Map<string, { file: string; path: string }>();
const playerIds = new Map<string, string>();

/** The player of a node's sound: one for the node and its file as it is now, so a file that changes has another. */
export function soundPlayerId(node: string, facts: NodePictureFacts): string {
    const file = fileKey(facts);
    const key = `${node}\u0000${file}`;
    let id = playerIds.get(key);
    if (id === undefined) {
        id = `sound-player-${playerIds.size + 1}`;
        playerIds.set(key, id);
        players.set(id, { file, path: facts.path ?? '' });
    }
    return id;
}

function setLength(file: string, length: Length): void {
    lengths.delete(file);
    lengths.set(file, length);
    if (lengths.size > LENGTHS_AT_MOST) {
        lengths.delete(lengths.keys().next().value as string);
    }
}

/** Read the length of a sound drawn for the first time, after those drawn before it. */
function measure(file: string, path: string): void {
    setLength(file, { state: 'reading' });
    measuring = measuring.then(async () => {
        const answer = await bytesOf(path);
        let length: Length = { state: 'failed', why: 'cannot be read' };
        if (answer) {
            const media = env().open(answer.bytes, answer.mimeType);
            try {
                length = { state: 'read', seconds: await media.ready };
            } catch {
                length = { state: 'failed', why: 'cannot be played here' };
            } finally {
                media.close();
            }
        }
        setLength(file, length);
        paintAll();
    });
}

/** What the player of `facts` in `node` shows now; its length is asked for when it was not yet. */
export function soundStateOf(node: string, facts: NodePictureFacts): SoundState {
    const file = fileKey(facts);
    if (!lengths.has(file) && facts.path) {
        measure(file, facts.path);
    }
    return stateOf(soundPlayerId(node, facts));
}

function stateOf(player: string): SoundState {
    const length = lengths.get(players.get(player)?.file ?? '');
    const mine = current?.player === player ? current : undefined;
    return {
        playing: mine?.playing === true,
        at: mine?.at ?? 0,
        ...(length?.state === 'read' && length.seconds !== undefined ? { length: length.seconds } : {}),
        ...(length?.state === 'failed' ? { failed: length.why } : {})
    };
}

/** `0:07`, `12:03`, `1:02:03`. */
export function clock(seconds: number): string {
    const whole = Math.max(0, Math.floor(seconds));
    const two = (value: number): string => String(value).padStart(2, '0');
    const minutes = Math.floor(whole / 60);
    return minutes < 60 ? `${minutes}:${two(whole % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(whole % 60)}`;
}

/** A length is rounded up to a second, so that a sound of half a second is not one of none. */
const lengthClock = (seconds: number): string => clock(seconds > 0 && seconds < 1 ? 1 : Math.round(seconds));

/** The clock's words: the position and the length, or why there are none. */
export function soundWords(state: SoundState): string {
    return state.failed ?? (state.length === undefined ? clock(state.at) : `${clock(Math.min(state.at, state.length))} / ${lengthClock(state.length)}`);
}

/** How far a sound is, from 0 to 1. */
export function soundProgress(state: SoundState): number {
    return state.length ? Math.min(1, Math.max(0, state.at / state.length)) : 0;
}

/** What a screen reader is told of the position. */
export function soundValueText(state: SoundState): string {
    return state.length === undefined ? clock(state.at) : `${clock(Math.min(state.at, state.length))} of ${lengthClock(state.length)}`;
}

/** The button's name. */
export function soundButtonLabel(state: SoundState, name: string): string {
    return state.playing ? `Pause ${name}` : `Play ${name}`;
}

const elementsOf = (player: string): Element[] =>
    typeof document === 'undefined' ? [] : [...document.querySelectorAll(`[${SOUND_PLAYER_ATTR}]`)].filter(element => element.getAttribute(SOUND_PLAYER_ATTR) === player);

/** The text of an element, written in the text node the drawing made: replacing the node would lose it to the next drawing. */
function write(element: Element | null, text: string): void {
    const first = element?.firstChild;
    if (first && first.nodeType === 3) {
        if ((first as Text).data !== text) {
            (first as Text).data = text;
        }
    } else if (element) {
        element.textContent = text;
    }
}

/** Say on a drawn player what its sound does now. */
function paint(element: Element): void {
    const player = element.getAttribute(SOUND_PLAYER_ATTR)!;
    const state = stateOf(player);
    element.classList.toggle('playing', state.playing);
    element.classList.toggle('failed', state.failed !== undefined);
    write(element.querySelector('.node-sound-clock'), soundWords(state));
    const button = element.querySelector(`[${SOUND_CONTROL_ATTR}="toggle"]`);
    button?.setAttribute('aria-label', soundButtonLabel(state, button.getAttribute('data-sound-name') ?? ''));
    button?.setAttribute('aria-disabled', String(state.failed !== undefined));
    const line = element.querySelector(`[${SOUND_CONTROL_ATTR}="seek"]`);
    const width = Number(line?.getAttribute('data-sound-width') ?? 0);
    line?.setAttribute('aria-valuemax', String(Math.round(state.length ?? 0)));
    line?.setAttribute('aria-valuenow', String(Math.floor(state.at)));
    line?.setAttribute('aria-valuetext', soundValueText(state));
    line?.setAttribute('aria-disabled', String(state.length === undefined));
    const x = String(Math.round(soundProgress(state) * width * 10) / 10);
    element.querySelector('.node-sound-done')?.setAttribute('width', x);
    element.querySelector('.node-sound-thumb')?.setAttribute('cx', x);
}

function paintPlayer(player: string): void {
    elementsOf(player).forEach(paint);
}

function paintAll(): void {
    if (typeof document !== 'undefined') {
        document.querySelectorAll(`[${SOUND_PLAYER_ATTR}]`).forEach(paint);
    }
}

/** Whether a drawn player is on the screen. */
function onScreen(player: string): boolean {
    return document.visibilityState !== 'hidden' && elementsOf(player).some(element => {
        const box = element.getBoundingClientRect();
        return box.right > 0 && box.bottom > 0 && box.left < window.innerWidth && box.top < window.innerHeight;
    });
}

/** The sound held now is let go: silent, its bytes given up. */
function letGo(): void {
    const gone = current;
    current = undefined;
    if (gone) {
        clearInterval(gone.timer);
        gone.media?.close();
        paintPlayer(gone.player);
    }
}

/** Stop what plays, back at its start. Nothing playing: nothing happens. */
export function stopSound(): void {
    letGo();
}

/** Whether a sound is playing (tests). */
export function soundPlays(): boolean {
    return current?.playing === true;
}

function tick(): void {
    if (!current?.media) {
        return;
    }
    if (!onScreen(current.player)) {
        letGo();
        return;
    }
    if (current.playing) {
        current.at = current.media.at();
        paintPlayer(current.player);
    }
}

/** Hold `player`'s sound, asked for from the host, in place of the one held before; `undefined` when it is another's turn by then, or it cannot be played. */
async function hold(player: string, playing: boolean): Promise<NonNullable<typeof current> | undefined> {
    const { file, path } = players.get(player) ?? { file: '', path: '' };
    letGo();
    const mine: NonNullable<typeof current> = { player, playing, at: 0 };
    current = mine;
    paintPlayer(player);
    const answer = await bytesOf(path);
    if (current !== mine) {
        return undefined;
    }
    const media = answer ? env().open(answer.bytes, answer.mimeType) : undefined;
    mine.media = media;
    try {
        if (!media) {
            throw new Error('cannot be read');
        }
        await media.ready;
    } catch {
        if (current === mine) {
            setLength(file, { state: 'failed', why: media ? 'cannot be played here' : 'cannot be read' });
            letGo();
        }
        return undefined;
    }
    if (current !== mine) {
        return undefined;
    }
    media.onEnd(() => {
        if (current === mine) {
            letGo();
        }
    });
    mine.timer = setInterval(tick, TICK_MS);
    return mine;
}

async function start(mine: NonNullable<typeof current>): Promise<void> {
    mine.playing = true;
    env().post({ type: NODE_SOUND_PLAYING_MESSAGE });
    try {
        await mine.media!.play();
    } catch {
        // Paused, or let go, before it began.
        if (current === mine) {
            mine.playing = false;
        }
    }
    paintPlayer(mine.player);
}

/** Play the player's sound, or pause it where it plays. */
export async function toggleSound(player: string): Promise<void> {
    if (stateOf(player).failed !== undefined) {
        return;
    }
    if (current?.player === player) {
        const mine = current;
        if (mine.playing) {
            mine.playing = false;
            mine.media?.pause();
            if (mine.media) {
                mine.at = mine.media.at();
            }
            paintPlayer(player);
        } else if (mine.media) {
            await start(mine);
        } else {
            mine.playing = true; // Pressed again before its bytes came.
            paintPlayer(player);
        }
        return;
    }
    const mine = await hold(player, true);
    if (mine?.playing) {
        await start(mine);
    }
}

/** Put the player's sound at `seconds`: one that plays goes on from there, one that does not waits there. */
export async function seekSound(player: string, seconds: number): Promise<void> {
    const length = stateOf(player).length;
    if (length === undefined) {
        return;
    }
    const to = Math.min(Math.max(0, seconds), length);
    const mine = current?.player === player ? current : await hold(player, false);
    if (mine && current === mine && mine.media) {
        mine.media.seek(to);
        mine.at = to;
        paintPlayer(player);
    }
}

/** The control an event is on, and its player. */
function controlOf(event: Event): { element: Element; control: string; player: string } | undefined {
    const target = event.target as Element | null;
    const element = typeof target?.closest === 'function' ? target.closest(`[${SOUND_CONTROL_ATTR}]`) : null;
    const player = element?.closest(`[${SOUND_PLAYER_ATTR}]`)?.getAttribute(SOUND_PLAYER_ATTR);
    return element && player ? { element, control: element.getAttribute(SOUND_CONTROL_ATTR)!, player } : undefined;
}

/**
 * The players' controls, by mouse and by keyboard: Enter and Space on the
 * button; on the line, the arrows ({@link STEP_S} seconds), Home and End.
 * Ahead of the diagram's tools, which see nothing of an event on a control.
 */
export function installSoundControls(page: Document = document): () => void {
    const mine = (event: Event): void => {
        event.stopImmediatePropagation();
    };
    const seekTo = (line: Element, player: string, clientX: number): void => {
        const box = line.getBoundingClientRect();
        const length = stateOf(player).length;
        if (length !== undefined && box.width > 0) {
            void seekSound(player, ((clientX - box.left) / box.width) * length);
        }
    };
    const onPress = (event: Event): void => {
        const on = controlOf(event);
        if (!on) {
            return;
        }
        mine(event);
        const mouse = event as MouseEvent;
        if (event.type === 'mousedown' && mouse.button === 0 && on.control === 'seek') {
            seekTo(on.element, on.player, mouse.clientX);
            const move = (moved: Event): void => {
                moved.stopImmediatePropagation();
                seekTo(on.element, on.player, (moved as MouseEvent).clientX);
            };
            const up = (released: Event): void => {
                released.stopImmediatePropagation();
                page.removeEventListener('mousemove', move, true);
                page.removeEventListener('mouseup', up, true);
            };
            page.addEventListener('mousemove', move, true);
            page.addEventListener('mouseup', up, true);
        } else if (event.type === 'click' && on.control === 'toggle') {
            void toggleSound(on.player);
        }
    };
    const onKey = (event: Event): void => {
        const on = controlOf(event);
        const key = event as KeyboardEvent;
        if (!on || key.ctrlKey || key.metaKey || key.altKey) {
            return;
        }
        const state = stateOf(on.player);
        const to = ({
            ArrowLeft: state.at - STEP_S, ArrowDown: state.at - STEP_S, ArrowRight: state.at + STEP_S, ArrowUp: state.at + STEP_S,
            Home: 0, End: state.length ?? 0
        } as Record<string, number>)[key.key];
        if (on.control === 'toggle' && (key.key === 'Enter' || key.key === ' ')) {
            void toggleSound(on.player);
        } else if (on.control === 'seek' && to !== undefined) {
            void seekSound(on.player, to);
        } else {
            return;
        }
        event.preventDefault();
        mine(event);
    };
    const onHidden = (): void => {
        if (page.visibilityState === 'hidden') {
            stopSound();
        }
    };
    const presses = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
    presses.forEach(type => page.addEventListener(type, onPress, true));
    page.addEventListener('keydown', onKey, true);
    page.addEventListener('visibilitychange', onHidden);
    return () => {
        presses.forEach(type => page.removeEventListener(type, onPress, true));
        page.removeEventListener('keydown', onKey, true);
        page.removeEventListener('visibilitychange', onHidden);
    };
}
