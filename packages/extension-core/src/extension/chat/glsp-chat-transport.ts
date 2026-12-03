/**
 * GLSP messenger ↔ ChatRuntime adapter for diagram profiles. Chat travels
 * over the GLSP `vscode-messenger` channel (the diagram webview's raw
 * postMessage is owned by GLSP). The method names are a frozen wire contract
 * with `diagram-client/src/chat-panel-integrated.ts`.
 *
 * Every panel message carries `data.workflowUri` (the panel spreads it into
 * each send), which keys both runtime scoping and the reply route: the sink
 * posts to a panel of that file, the one that spoke for it last.
 */
import * as vscode from 'vscode';
import type { MessageParticipant, NotificationType } from 'vscode-messenger-common';
import type { GlspVscodeConnector } from '@eclipse-glsp/vscode-integration';
import type { ChatMessageSink, ChatPayload } from '../../api';

interface ChatEnvelope {
    type: string;
    data: any;
}
const ChatToHost: NotificationType<ChatEnvelope> = { method: 'dialogram/chat/toHost' };
const ChatToClient: NotificationType<ChatEnvelope> = { method: 'dialogram/chat/toClient' };

const CONNECTOR_RETRY_MS = 250;
const CONNECTOR_RETRY_MAX = 20;

/** What the transport forwards the panels' messages to: the chat runtime. */
export interface ChatMessageHandler {
    /**
     * `reply` comes with a message that only asks for what its own panel is
     * to show ({@link asksOnlyForItself}): the answer goes back through it,
     * to that panel, and not to the one the file's replies go to.
     */
    handleMessage(uri: string, payload: ChatPayload, reply?: (payload: ChatPayload) => void): Promise<void>;
}

export interface GlspChatTransport {
    /** Per-URI reply sink handed to the ChatRuntime constructor. */
    sink: ChatMessageSink;
    /** The sink for what is true of the agent and no answer to one panel (its
     *  status): every panel that has spoken for the file gets it. */
    sinkToEvery: ChatMessageSink;
    /** Whether a panel has spoken for `uri` on this connection, i.e. the sink
     *  can reach it: a question posted to nobody would wait for ever. */
    canReach(uri: string): boolean;
    /** Install the messenger listener and start forwarding to the runtime. */
    connect(runtime: ChatMessageHandler): void;
    dispose(): void;
}

/**
 * Whether a message only asks for what its own panel is to show: the agent's
 * models, or the file's chats with no chat named to catch up on. Every panel
 * asks both when it hears that the agent is up, and no person is behind that.
 * So such a message does not make its panel the one replies go to. Its
 * answer goes back to it, and the panel a person works in keeps the replies:
 * the answer to a message sent there went to the other panel otherwise.
 */
export function asksOnlyForItself(message: { type?: unknown; data?: any }): boolean {
    return message.type === 'chat.getProviders'
        || (message.type === 'chat.getSessions' && typeof message.data?.shown !== 'string');
}

/**
 * The ids of the webviews the messenger can still reach, or nothing when it
 * cannot say (then every panel is taken as there). The messenger drops a
 * panel's webview when the panel is disposed.
 */
function liveWebviewIds(messenger: GlspVscodeConnector['messenger']): Set<string> | undefined {
    try {
        const info = (messenger as { diagnosticApi?: () => { extensionInfo(): { webviews: Array<{ id: string }> } } })
            .diagnosticApi?.()
            .extensionInfo();
        return info ? new Set(info.webviews.map(webview => webview.id)) : undefined;
    } catch {
        return undefined;
    }
}

function webviewIdOf(participant: MessageParticipant): string | undefined {
    const id = (participant as { webviewId?: unknown }).webviewId;
    return typeof id === 'string' ? id : undefined;
}

function isLive(participant: MessageParticipant, live: Set<string>): boolean {
    const id = webviewIdOf(participant);
    return id === undefined || live.has(id);
}

function sameParticipant(a: MessageParticipant, b: MessageParticipant): boolean {
    const ida = webviewIdOf(a);
    return ida !== undefined ? ida === webviewIdOf(b) : a === b;
}

function fallbackUri(): string | undefined {
    const activeTab = vscode.window.tabGroups.activeTabGroup?.activeTab;
    const input = activeTab?.input as { uri?: vscode.Uri } | undefined;
    if (input?.uri) {
        return input.uri.toString();
    }
    const editor = vscode.window.activeTextEditor?.document.uri;
    return editor?.toString();
}

export function createGlspChatTransport(opts: {
    getConnector(): GlspVscodeConnector | undefined;
    log(message: string): void;
}): GlspChatTransport {
    // The panels that have spoken for each file, the last to speak last. A
    // file can have two diagram editors, each with its panel: a reply goes to
    // the one that spoke last, and to the other once that one has closed. One
    // panel per file was kept, and a reply after its editor closed went to a
    // webview that was gone, while the editor left open heard nothing. What
    // is true of the agent goes to every one of them (`sinkToEvery`): the
    // panel that had not spoken last kept "Not started" while the agent ran.
    // A panel that only asks for itself keeps its place ({@link asksOnlyForItself}).
    const participantsByUri = new Map<string, MessageParticipant[]>();
    let messenger: GlspVscodeConnector['messenger'] | undefined;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    /** The panels of `uri` whose webview is still there, the last to speak last. */
    const participantsFor = (uri: string): MessageParticipant[] => {
        const participants = participantsByUri.get(uri);
        if (!messenger || !participants || participants.length === 0) {
            return [];
        }
        const live = liveWebviewIds(messenger);
        const alive = live ? participants.filter(participant => isLive(participant, live)) : participants;
        if (alive.length === 0) {
            participantsByUri.delete(uri);
            return [];
        }
        if (alive.length !== participants.length) {
            participantsByUri.set(uri, alive);
        }
        return alive;
    };

    /** The panel of `uri` to reply to: the last to speak whose webview is still there. */
    const participantFor = (uri: string): MessageParticipant | undefined => participantsFor(uri).at(-1);

    const send = (participant: MessageParticipant, payload: ChatPayload): void => {
        messenger?.sendNotification(ChatToClient, participant, { type: payload.type, data: payload.data });
    };

    const sink: ChatMessageSink = (uri, payload) => {
        const participant = participantFor(uri);
        if (participant) {
            send(participant, payload);
        }
    };

    const sinkToEvery: ChatMessageSink = (uri, payload) => {
        for (const participant of participantsFor(uri)) {
            send(participant, payload);
        }
    };

    const wire = (runtime: ChatMessageHandler, attempt = 0): void => {
        if (disposed) {
            return;
        }
        const connector = opts.getConnector();
        if (!connector) {
            if (attempt < CONNECTOR_RETRY_MAX) {
                retryTimer = setTimeout(() => wire(runtime, attempt + 1), CONNECTOR_RETRY_MS);
                return;
            }
            opts.log('WARNING: GLSP connector not available; chat transport not wired');
            return;
        }
        messenger = connector.messenger;
        messenger.onNotification(ChatToHost, (env, sender) => {
            // The messenger API discards the listener's Disposable by design, so
            // it can't be unregistered — ignore inbound messages after dispose().
            if (disposed) {
                return;
            }
            const uri = typeof env?.data?.workflowUri === 'string' && env.data.workflowUri.length > 0
                ? env.data.workflowUri
                : fallbackUri();
            if (!uri) {
                opts.log(`chat message '${env?.type}' dropped: no workflow URI resolvable`);
                return;
            }
            const known = participantsByUri.get(uri) ?? [];
            const others = known.filter(participant => !sameParticipant(participant, sender));
            if (!asksOnlyForItself(env)) {
                participantsByUri.set(uri, [...others, sender]);
                void runtime.handleMessage(uri, { type: env.type, data: env.data });
                return;
            }
            // It is a panel of the file from now on, and takes no other's place.
            if (others.length === known.length) {
                participantsByUri.set(uri, [sender, ...known]);
            }
            void runtime.handleMessage(uri, { type: env.type, data: env.data }, payload => send(sender, payload));
        });
        opts.log('chat transport wired to GLSP connector (vscode-messenger)');
    };

    return {
        sink,
        sinkToEvery,
        canReach: (uri) => participantFor(uri) !== undefined,
        connect(runtime): void {
            wire(runtime);
        },
        dispose(): void {
            disposed = true;
            if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = undefined;
            }
            participantsByUri.clear();
        }
    };
}
