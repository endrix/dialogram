// Where a chat reply goes when a file has two diagram editors, each with its
// chat panel. The transport kept one panel per file, the last to speak: when
// that editor closed, replies went to a webview that was gone, and the editor
// left open heard nothing until its panel spoke again.
import { describe, expect, it } from 'vitest';
import { createGlspChatTransport } from '../src/extension/chat/glsp-chat-transport';

const FILE = 'file:///w/top.dsl';

function makeTransport() {
    const live = new Set<string>();
    const sent: Array<{ to: string; type: string }> = [];
    let toHost: ((env: any, sender: any) => void) | undefined;
    const messenger = {
        onNotification: (_type: unknown, handler: (env: any, sender: any) => void) => { toHost = handler; },
        sendNotification: (_type: unknown, participant: { webviewId: string }, payload: { type: string }) => {
            sent.push({ to: participant.webviewId, type: payload.type });
        },
        diagnosticApi: () => ({ extensionInfo: () => ({ webviews: [...live].map(id => ({ id, type: 'fixture.diagram' })) }) })
    };
    const transport = createGlspChatTransport({ getConnector: () => ({ messenger }) as any, log: () => undefined });
    const handled: string[] = [];
    /** The way back each message came with, or none: by message type, the last one. */
    const replies = new Map<string, ((payload: { type: string }) => void) | undefined>();
    transport.connect({
        handleMessage: async (uri: string, payload: { type: string }, reply?: (payload: { type: string }) => void) => {
            handled.push(uri);
            replies.set(payload.type, reply);
        }
    });
    /** A panel says something: its webview is there. */
    const say = (webviewId: string, type: string, data: Record<string, unknown> = {}): void => {
        live.add(webviewId);
        toHost!({ type, data: { workflowUri: FILE, ...data } }, { type: 'webview', webviewId });
    };
    /** A panel speaks as a person's action does: it is the panel replies go to. */
    const speak = (webviewId: string): void => say(webviewId, 'chat.ready');
    const close = (webviewId: string): void => { live.delete(webviewId); };
    return { transport, sent, speak, say, close, handled, replies };
}

describe('a chat reply for a file with two editors', () => {
    it('goes to the panel that spoke last', () => {
        const { transport, sent, speak } = makeTransport();
        speak('panel-a');
        speak('panel-b');

        transport.sink(FILE, { type: 'chat.sessions' });

        expect(sent).toEqual([{ to: 'panel-b', type: 'chat.sessions' }]);
    });

    it('goes to the other panel once that one\'s editor has closed', () => {
        const { transport, sent, speak, close } = makeTransport();
        speak('panel-a');
        speak('panel-b');
        close('panel-b');

        transport.sink(FILE, { type: 'chat.message' });

        expect(sent).toEqual([{ to: 'panel-a', type: 'chat.message' }]);
        expect(transport.canReach(FILE)).toBe(true);
    });

    it('goes nowhere, and says so, once both have closed', () => {
        const { transport, sent, speak, close } = makeTransport();
        speak('panel-a');
        close('panel-a');

        transport.sink(FILE, { type: 'chat.message' });

        expect(sent).toEqual([]);
        expect(transport.canReach(FILE)).toBe(false);
    });

    it('is the same panel as before for a file with one editor, however often it speaks', () => {
        const { transport, sent, speak } = makeTransport();
        speak('panel-a');
        speak('panel-a');

        transport.sink(FILE, { type: 'chat.turnEnd' });

        expect(sent).toEqual([{ to: 'panel-a', type: 'chat.turnEnd' }]);
    });
});

describe('what is true of the agent, for a file with two editors', () => {
    it('goes to every panel that has spoken for the file, where a reply goes to the last', () => {
        const { transport, sent, speak } = makeTransport();
        speak('panel-a');
        speak('panel-b');

        transport.sinkToEvery(FILE, { type: 'chat.connectionStatus' });
        transport.sink(FILE, { type: 'chat.sessions' });

        expect(sent).toEqual([
            { to: 'panel-a', type: 'chat.connectionStatus' },
            { to: 'panel-b', type: 'chat.connectionStatus' },
            { to: 'panel-b', type: 'chat.sessions' }
        ]);
    });

    it('goes to each panel once, however often it has spoken', () => {
        const { transport, sent, speak } = makeTransport();
        speak('panel-a');
        speak('panel-b');
        speak('panel-a');

        transport.sinkToEvery(FILE, { type: 'chat.providers' });

        expect(sent.map(message => message.to).sort()).toEqual(['panel-a', 'panel-b']);
    });

    it('skips a panel whose editor has closed, and goes nowhere once both have', () => {
        const { transport, sent, speak, close } = makeTransport();
        speak('panel-a');
        speak('panel-b');
        close('panel-a');

        transport.sinkToEvery(FILE, { type: 'chat.connectionStatus' });
        expect(sent).toEqual([{ to: 'panel-b', type: 'chat.connectionStatus' }]);

        close('panel-b');
        transport.sinkToEvery(FILE, { type: 'chat.connectionStatus' });
        expect(sent).toHaveLength(1);
    });

    it('goes nowhere for a file no panel has spoken for', () => {
        const { transport, sent } = makeTransport();

        transport.sinkToEvery('file:///w/unseen.dsl', { type: 'chat.connectionStatus' });

        expect(sent).toEqual([]);
    });
});

// Every panel asks for the models and the file's chats when it hears that the
// agent is up. Taking the replies for that, the panel nobody works in took the
// answer to a message sent in the other.
describe('a panel that only asks for what it is to show', () => {
    it('does not become the panel replies go to, and is answered itself', () => {
        const { transport, sent, speak, say, replies } = makeTransport();
        speak('panel-b');
        speak('panel-a');

        say('panel-b', 'chat.getProviders');
        say('panel-b', 'chat.getSessions');
        replies.get('chat.getProviders')!({ type: 'chat.providers' });
        replies.get('chat.getSessions')!({ type: 'chat.sessions' });
        transport.sink(FILE, { type: 'chat.sessionUpdate' });

        expect(sent).toEqual([
            { to: 'panel-b', type: 'chat.providers' },
            { to: 'panel-b', type: 'chat.sessions' },
            { to: 'panel-a', type: 'chat.sessionUpdate' }
        ]);
    });

    it('becomes it when it names the chat it shows: a person came back to it', () => {
        const { transport, sent, speak, say, replies } = makeTransport();
        speak('panel-b');
        speak('panel-a');

        say('panel-b', 'chat.getSessions', { shown: 's1' });
        transport.sink(FILE, { type: 'chat.sessionAppend' });

        expect(replies.get('chat.getSessions')).toBeUndefined();
        expect(sent).toEqual([{ to: 'panel-b', type: 'chat.sessionAppend' }]);
    });

    it('is a panel of the file from then on, behind the one that spoke', () => {
        const { transport, sent, speak, say } = makeTransport();
        speak('panel-a');

        say('panel-b', 'chat.getProviders');
        transport.sinkToEvery(FILE, { type: 'chat.connectionStatus' });
        transport.sink(FILE, { type: 'chat.message' });

        expect(sent).toEqual([
            { to: 'panel-b', type: 'chat.connectionStatus' },
            { to: 'panel-a', type: 'chat.connectionStatus' },
            { to: 'panel-a', type: 'chat.message' }
        ]);
    });

    it('is the panel replies go to when it is the only one', () => {
        const { transport, sent, say } = makeTransport();

        say('panel-a', 'chat.getProviders');
        transport.sink(FILE, { type: 'chat.message' });

        expect(sent).toEqual([{ to: 'panel-a', type: 'chat.message' }]);
        expect(transport.canReach(FILE)).toBe(true);
    });

    it('gives no way back with any other message', () => {
        const { speak, say, replies } = makeTransport();
        speak('panel-a');
        say('panel-a', 'chat.sendMessage', { text: 'hello' });
        say('panel-a', 'chat.getCommands', { mode: 'build' });

        expect(replies.get('chat.ready')).toBeUndefined();
        expect(replies.get('chat.sendMessage')).toBeUndefined();
        expect(replies.get('chat.getCommands')).toBeUndefined();
    });
});
