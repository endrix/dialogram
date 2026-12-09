/**
 * How the platform registers its diagram editors with VS Code: in a module of
 * its own, with no import, so that the light entry (`../lazy`) registers its
 * stand-in editor with the same options without loading the editor provider.
 * VS Code reads them once, at registration, and the stand-in is the editor
 * VS Code knows.
 */
export const DIAGRAM_EDITOR_OPTIONS = {
    webviewOptions: {
        // A diagram keeps its state (the view, the chat, a run's glow) in its
        // webview: a hidden tab keeps it rather than draw it all again.
        retainContextWhenHidden: true
    },
    supportsMultipleEditorsPerDocument: false
} as const;
