/**
 * A diagram editor's endpoint that tells a webview loaded again which diagram
 * it shows.
 *
 * GLSP's endpoint (`WebviewEndpoint`, `@eclipse-glsp/vscode-integration`
 * 2.9.0) sends the diagram's identifier (`initialize`) once, at the webview's
 * first `ready`. A webview whose document is loaded again in the same panel
 * ("Developer: Reload Webviews", a webview process that restarts) starts its
 * client again and says `ready` again, and was never answered: the diagram
 * stayed on "Opening the diagram". This endpoint answers every later `ready`
 * of its own webview with the same identifier, so that the client starts its
 * session again under the same client id and asks for the model.
 *
 * A later `ready` is answered only once the connector has hooked the endpoint
 * up to the server's client (`initialize`), which registers the requests the
 * webview's client sends at once (`start`, `initializeServer`, ...). One that
 * comes before (a webview loaded again while the server still starts) is
 * answered by the base's own `initialize`, sent once the hook-up is made.
 */
import type { GLSPClient } from '@eclipse-glsp/protocol';
import {
    InitializeNotification,
    WebviewEndpoint,
    WebviewReadyNotification,
    type WebviewEndpointOptions
} from '@eclipse-glsp/vscode-integration';

/** The endpoint's class, made at its first use: GLSP's class is read then, not when this module loads. */
let endpointClass: (new (options: WebviewEndpointOptions) => WebviewEndpoint) | undefined;

/** What an endpoint tells its editor. */
export interface WebviewEndpointListener {
    /** The webview is loaded again, before it is answered: its client starts with no memory of the view it showed. */
    onReload?(): void;
    /** The webview listens, at each of its loads: what was posted to it before may be lost. */
    onReady?(): void;
}
const listeners = new WeakMap<WebviewEndpoint, WebviewEndpointListener>();

/**
 * An endpoint for `options` that answers each `ready` of its webview after
 * the first with the diagram's identifier, and tells `listener` of its loads.
 */
export function reloadableWebviewEndpoint(options: WebviewEndpointOptions, listener?: WebviewEndpointListener): WebviewEndpoint {
    endpointClass ??= class ReloadableWebviewEndpoint extends WebviewEndpoint {
        /** How many times this endpoint's webview has said `ready`. */
        private readies = 0;

        /** Whether the connector has hooked this endpoint up to the server's client. */
        private hooked = false;

        constructor(given: WebviewEndpointOptions) {
            super(given);
            this.toDispose.push(
                this.messenger.onNotification(
                    WebviewReadyNotification,
                    () => {
                        // The first is the base's: it answers once the endpoint is hooked up,
                        // and so does it for a later one that comes before the hook-up.
                        if (this.readies++ > 0 && this.hooked && this.diagramIdentifier) {
                            listeners.get(this)?.onReload?.();
                            this.messenger.sendNotification(InitializeNotification, this.messageParticipant, this.diagramIdentifier);
                        }
                        listeners.get(this)?.onReady?.();
                    },
                    { sender: this.messageParticipant }
                )
            );
        }

        override initialize(glspClient: GLSPClient): ReturnType<WebviewEndpoint['initialize']> {
            this.hooked = true;
            return super.initialize(glspClient);
        }
    };
    const endpoint = new endpointClass(options);
    if (listener) {
        listeners.set(endpoint, listener);
    }
    return endpoint;
}
