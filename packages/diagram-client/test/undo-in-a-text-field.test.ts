// @vitest-environment happy-dom
/**
 * Undo and redo pressed in a text field stay there (typing-target.ts).
 *
 * The window's listener below is VS Code's webview script, in short: it
 * prevents the browser's undo and sends every key to the host, where a
 * product's keybinding undid the last edit of the drawing. The page's part is
 * installed by `createDiagramContainer`, with no stock feature: the stock
 * client and a product's own bundle make their container with it.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiagramContainer } from '../src/container';

/** The keys the host was sent, and whether the last one was kept from the browser. */
let sent: string[];
let prevented: boolean;
const script = (event: KeyboardEvent): void => {
    if ((event.ctrlKey || event.metaKey) && [90, 89].includes(event.keyCode)) {
        event.preventDefault();
    }
    sent.push(`${event.type}:${event.key}`);
};

beforeEach(() => {
    sent = [];
    window.addEventListener('keydown', script);
    // Twice, as a page of two diagrams does.
    createDiagramContainer({ clientId: 'own_0', features: [] });
    createDiagramContainer({ clientId: 'own_1', features: [] });
});

afterEach(() => {
    window.removeEventListener('keydown', script);
    document.body.innerHTML = '';
});

const CODES: Record<string, number> = { z: 90, Z: 90, y: 89, s: 83, v: 86, Enter: 13 };

function press(on: Element, key: string, modifiers: KeyboardEventInit = {}): void {
    const event = new KeyboardEvent('keydown', { key, keyCode: CODES[key] ?? 0, bubbles: true, cancelable: true, composed: true, ...modifiers } as KeyboardEventInit);
    on.dispatchEvent(event);
    prevented = event.defaultPrevented;
}

function add(html: string): HTMLElement {
    document.body.innerHTML = html;
    return document.body.firstElementChild!.querySelector<HTMLElement>('.it') ?? (document.body.firstElementChild as HTMLElement);
}

const UNDO_AND_REDO: Array<[string, KeyboardEventInit]> = [
    ['z', { ctrlKey: true }],
    ['y', { ctrlKey: true }],
    ['Z', { ctrlKey: true, shiftKey: true }],
    ['z', { metaKey: true }],
    ['Z', { metaKey: true, shiftKey: true }]
];

describe('undo and redo pressed in a text field', () => {
    it.each([
        ['the chat\'s input', '<div class="workflow-chat-panel"><textarea class="it"></textarea></div>'],
        ['a field of the panel', '<div id="property-panel"><input class="it" /></div>'],
        ['a search field', '<input type="search" />'],
        ['a number', '<input type="number" />'],
        ['an editable element', '<div contenteditable="true"></div>']
    ])('are the field\'s: %s', (_what, html) => {
        const field = add(html);
        for (const [key, modifiers] of UNDO_AND_REDO) {
            press(field, key, modifiers);
            expect([key, sent, prevented]).toEqual([key, [], false]);
        }
    });

    it('are the field\'s when it is inside a component of the page', () => {
        const host = add('<div></div>');
        const field = document.createElement('input');
        host.attachShadow({ mode: 'open' }).appendChild(field);
        press(field, 'z', { ctrlKey: true });
        expect(sent).toEqual([]);
    });

    it('are heard by the field, what is around it and the document', () => {
        const field = add('<div><input class="it" /></div>');
        const heard: string[] = [];
        const onDocument = (): void => void heard.push('document');
        field.addEventListener('keydown', () => heard.push('field'));
        field.parentElement!.addEventListener('keydown', () => heard.push('around'));
        document.addEventListener('keydown', onDocument);
        press(field, 'z', { ctrlKey: true });
        document.removeEventListener('keydown', onDocument);
        expect(heard).toEqual(['field', 'around', 'document']);
        expect(sent).toEqual([]);
    });
});

describe('every other key', () => {
    it('reaches the host from a text field as before', () => {
        const field = add('<textarea></textarea>');
        press(field, 'z');
        press(field, 's', { ctrlKey: true });
        press(field, 'v', { ctrlKey: true });
        press(field, 'Enter');
        // AltGr and Z, which types a letter on a Polish keyboard.
        press(field, 'ż', { ctrlKey: true, altKey: true, keyCode: 90 } as KeyboardEventInit);
        expect(sent).toEqual(['keydown:z', 'keydown:s', 'keydown:v', 'keydown:Enter', 'keydown:ż']);
    });

    it.each([
        ['the canvas', '<div id="own_0_container" tabindex="0"><svg></svg></div>'],
        ['a read-only field', '<input readonly />'],
        ['a disabled field', '<textarea disabled></textarea>'],
        ['a button of the chat', '<div class="workflow-chat-panel"><button class="it">Send</button></div>'],
        ['a box to tick', '<input type="checkbox" />'],
        ['a list', '<select></select>']
    ])('is the host\'s, undo and redo too, on %s', (_what, html) => {
        const element = add(html);
        press(element, 'z', { ctrlKey: true });
        press(element, 'y', { metaKey: true });
        expect(sent).toEqual(['keydown:z', 'keydown:y']);
        expect(prevented).toBe(true);
    });
});
