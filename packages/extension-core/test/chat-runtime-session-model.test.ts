/**
 * The model a new chat is on, told to its panel.
 *
 * `chat.sessionCreated` said nothing of the session's model, so a panel
 * showed the first entry of the agent's list, whatever model the chat ran on.
 * It carries now the model the agent said in its answer to `session/new`, or
 * the one chosen and applied before the panel was told; and a model the agent
 * reports later (`config_option_update`, at the first turn or at any change)
 * is told as `chat.providerChanged`, as is one its answer to loading the
 * chat or to a change of mode names. An agent that says nothing of its model
 * leaves it unsaid, and the panel shows "Default model".
 */
import { describe, expect, it } from 'vitest';
import { ChatRuntime } from '../src/extension/chat/chat-runtime';
import type { ChatPayload } from '../src/api';

const URI = 'file:///tmp/example.mlir';

/** The `model` option of an agent's answer, on `model`; none when it names none. */
function options(model?: string): any[] {
    const mode = { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build' }, { value: 'plan' }] };
    return model === undefined
        ? [mode]
        : [mode, { id: 'model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'local/small' }, { value: 'hosted/large' }] }];
}

/**
 * A runtime whose agent answers `session/new` with `said` as its model, a
 * change of model with the one asked, `session/load` with `onLoad`, and a
 * change to the mode plan with `ofPlan`, where given.
 */
function makeRuntime(said?: string, { onLoad, ofPlan }: { onLoad?: string; ofPlan?: string } = {}) {
    const posts: ChatPayload[] = [];
    const state = new Map<string, unknown>();
    const memento = {
        get: <T>(key: string, defaultValue?: T): T | undefined => (state.has(key) ? (state.get(key) as T) : defaultValue),
        update: async (key: string, value: unknown): Promise<void> => void state.set(key, value),
        keys: (): string[] => [...state.keys()]
    };
    const runtime = new ChatRuntime({ workspaceState: memento } as any, { key: 't', displayName: 'T', settingsSection: 't.chat' } as any, (_uri, payload) =>
        posts.push(payload)
    );
    const acp = (runtime as any).acp;
    acp.isClientConnected = () => true;
    acp.start = async () => undefined;
    acp.setMcpServersProvider(() => []);
    acp.sendPrompt = async () => undefined;
    let model = said;
    acp.connection = {
        newSession: async () => ({ sessionId: 'ses_1', configOptions: options(model) }),
        loadSession: async () => ({ configOptions: options(onLoad) }),
        listSessions: async () => ({ sessions: [] }),
        setSessionConfigOption: async ({ configId, value }: { configId: string; value: string }) => {
            if (configId === 'model') model = value;
            if (configId === 'mode' && value === 'plan' && ofPlan) model = ofPlan;
            return { configOptions: options(model) };
        }
    };
    const send = (type: string, data?: unknown) => runtime.handleMessage(URI, { type, data } as any);
    const last = (type: string) => posts.filter(p => p.type === type).pop() as any;
    /** The agent reports the session's options during the session. */
    const report = (model: string) =>
        acp.createClientHandler({}).sessionUpdate({
            sessionId: 'ses_1',
            update: { sessionUpdate: 'config_option_update', configOptions: options(model) }
        });
    return { runtime, acp, posts, send, last, report };
}

describe('the model of a new chat', () => {
    it('is the one the agent said, when the panel is told of the chat', async () => {
        const w = makeRuntime('local/small');
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        expect(w.last('chat.sessionCreated').data).toMatchObject({ session: { id: 'ses_1' }, requestId: 'r1', model: 'local/small' });
    });

    it('is the one chosen before the chat existed, once applied', async () => {
        const w = makeRuntime('local/small');
        await w.send('chat.setProvider', { providerId: 'hosted/large' });
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        expect(w.last('chat.sessionCreated').data.model).toBe('hosted/large');
    });

    it('is the one the agent said, when something after the chat was made failed', async () => {
        const w = makeRuntime('local/small');
        (w.runtime as any).applyPending = async () => {
            throw new Error('the mode could not be set');
        };
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        expect(w.last('chat.sessionCreated').data).toMatchObject({ session: { id: 'ses_1' }, requestId: 'r1', model: 'local/small' });
        expect(w.last('chat.error').data.message).toMatch(/the mode could not be set/);
    });

    it('is the one the agent said, for a chat made by a message sent with none open', async () => {
        const w = makeRuntime('local/small');
        await w.send('chat.sendMessage', { sessionId: null, text: 'hello', mode: 'build' });
        expect(w.last('chat.sessionCreated').data).toMatchObject({ session: { id: 'ses_1' }, model: 'local/small' });
    });

    it('is unsaid while the agent has not said it, and told once the first turn says it', async () => {
        const w = makeRuntime();
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        expect(w.last('chat.sessionCreated').data.model).toBeUndefined();
        expect(w.last('chat.providerChanged')).toBeUndefined();

        await w.report('local/small');
        expect(w.last('chat.providerChanged').data).toEqual({ sessionId: 'ses_1', provider: 'local/small' });
        // A change the agent reports later is told too.
        await w.report('hosted/large');
        expect(w.last('chat.providerChanged').data).toEqual({ sessionId: 'ses_1', provider: 'hosted/large' });
    });
});

describe('the model of an open chat', () => {
    it('is told when the agent\'s answer to a change of mode names another', async () => {
        const w = makeRuntime('local/small', { ofPlan: 'hosted/large' });
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        await w.send('chat.setMode', { mode: 'plan', sessionId: 'ses_1' });
        expect(w.acp.getSessionModel('ses_1')).toBe('hosted/large');
        expect(w.last('chat.providerChanged').data).toEqual({ sessionId: 'ses_1', provider: 'hosted/large' });
    });

    it('is told when a message after a change of agent loads the chat, and the agent names it on load and at the turn', async () => {
        const w = makeRuntime('local/small', { onLoad: 'hosted/large' });
        await w.send('chat.createSession', { mode: 'build', ask: false, requestId: 'r1' });
        w.acp.forgetSessions();
        const before = w.posts.length;
        await w.send('chat.sendMessage', { sessionId: 'ses_1', text: 'hello', mode: 'build' });
        await w.report('hosted/large');
        const told = w.posts.slice(before).filter(p => p.type === 'chat.providerChanged').map(p => p.data);
        expect(told).toEqual([{ sessionId: 'ses_1', provider: 'hosted/large' }]);
    });
});
