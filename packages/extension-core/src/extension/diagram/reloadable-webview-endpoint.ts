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
 */
import {
    InitializeNotification,
    WebviewEndpoint,
    WebviewReadyNotification,
    type WebviewEndpointOptions
} from '@eclipse-glsp/vscode-integration';

/** The endpoint's class, made at its first use: GLSP's class is read then, not when this module loads. */
let endpointClass: (new (options: WebviewEndpointOptions) => WebviewEndpoint) | undefined;

/** An endpoint for `options` that answers each `ready` of its webview after the first with the diagram's identifier. */
export function reloadableWebviewEndpoint(options: WebviewEndpointOptions): WebviewEndpoint {
    endpointClass ??= class ReloadableWebviewEndpoint extends WebviewEndpoint {
        /** How many times this endpoint's webview has said `ready`. */
        private readies = 0;

        constructor(given: WebviewEndpointOptions) {
            super(given);
            this.toDispose.push(
                this.messenger.onNotification(
                    WebviewReadyNotification,
                    () => {
                        // The first is the base's: it answers once the client is hooked up.
                        if (this.readies++ > 0 && this.diagramIdentifier) {
                            this.messenger.sendNotification(InitializeNotification, this.messageParticipant, this.diagramIdentifier);
                        }
                    },
                    { sender: this.messageParticipant }
                )
            );
        }
    };
    return new endpointClass(options);
}
