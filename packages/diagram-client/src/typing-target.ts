/**
 * What a person types into, and the undo that is the field's own.
 *
 * VS Code's script in a webview hears every `keydown` on the window, prevents
 * the browser's undo and redo, and sends the key to the host. A product's
 * keybinding there knows the active editor and not the focus, so Ctrl+Z in
 * the chat or in a field of the panel took back the last edit of the drawing.
 */

/** A key a person types into: Escape there is the field's, not the diagram's. */
export function isTypingTarget(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    if (!element || typeof element.closest !== 'function') {
        return false;
    }
    return element.isContentEditable
        || !!element.closest('input, textarea, select, [contenteditable="true"], .workflow-chat-panel, .monaco-editor');
}

/** The inputs that hold text, and so an undo of their own: not a box to tick, a slider or a date. */
const TEXT_INPUTS: ReadonlySet<string> = new Set(['text', 'search', 'number', 'email', 'url', 'tel', 'password']);

/** Whether `target` is a text field that can be typed into now: of the typing targets, not a button, a list, or a field read-only or disabled. */
function isEditableText(target: EventTarget | null): boolean {
    if (!isTypingTarget(target)) {
        return false;
    }
    const field = target as HTMLInputElement;
    if (field.matches('textarea') || (field.matches('input') && TEXT_INPUTS.has(field.type))) {
        return !field.readOnly && !field.disabled;
    }
    return field.isContentEditable;
}

/** Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z, and the same with Cmd; by the key codes VS Code's script goes by, or the letter. AltGr (Ctrl+Alt) types a character. */
function isUndoOrRedo(event: KeyboardEvent): boolean {
    return (event.ctrlKey || event.metaKey) && !event.altKey
        && ([90, 89].includes(event.keyCode) || ['z', 'y'].includes(event.key.toLowerCase()));
}

/** Stops the key on the document, the last stop before the window: the field, what is around it and the page's own listeners have heard it. */
function keepUndoInTheField(event: KeyboardEvent): void {
    // The field itself, where it is inside a component of the page.
    if (isUndoOrRedo(event) && isEditableText(event.composedPath()[0] ?? event.target)) {
        event.stopPropagation();
    }
}

/**
 * Leave undo and redo pressed in a text field to the field: the browser takes
 * back what was typed there, and the host hears nothing. Every diagram's page
 * does (`createDiagramContainer`); asked again, it does nothing more.
 */
export function keepUndoInTextFields(): void {
    if (typeof document !== 'undefined') {
        document.addEventListener('keydown', keepUndoInTheField);
    }
}
