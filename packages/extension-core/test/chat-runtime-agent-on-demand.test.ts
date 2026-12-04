/**
 * The chat's agent starts when the chat is first used, not when an editor
 * opens, and is given back once the profile's last editor has closed and no
 * turn has run for a grace; the next use starts it again, with the chat
 * loaded again into it. Before, every editor's panel started its profile's
 * agent at its handshake: a product with two profiles kept two agents (two
 * processes each) from its first editors on, used or not, until the window
 * closed. `agentStart: 'eager'` keeps that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { ChatRuntime } from '../src/extension/chat/chat-runtime';
import type { AcpConnectorChange } from '../src/extension/chat/acp-connectors';
import type { ChatPayload, DiagramProfile } from '../src/api';

const glsp = vi.hoisted(() => ({ editors: undefined as undefined | { count: number; listeners: Array<(open: number) => void> } }));

vi.mock('../src/extension/diagram/glsp-activation', () => ({
    activateGlspIntegration: vi.fn(async () => ({
        connector: { messenger: { onNotification: () => undefined, sendNotification: () => undefined } },
        editorProvider: {
            get openEditorCount() {
                return glsp.editors!.count;
            },
            onDidChangeOpenEditors: (listener: (open: number) => void) => {
                glsp.editors!.listeners.push(listener);
                return { dispose: () => undefined };
            }
        },
        executionOverlay: {},
        outline: {},
        viewOptions: {},
        setRunQuestionHandler: () => undefined,
        setChatTaskHandler: () => undefined,
        setChatConfirmHandler: () => undefined,
        setDiagramChatHost: () => undefined,
        dispose: () => undefined
    }))
}));

const { activateProfileRuntime, assembleChatRuntimeConfig } = await import('../src/extension/profile-runtime');

const URI = 'file:///w/top.dsl';
const FILE = '/w/top.dsl';
/** The grace an agent is kept for once no editor is open and no turn runs. */
const GRACE_MS = 30_000;

function makeRuntime(config: Record<string, unknown> = {}) {
    // What the panels were sent. `every` marks what went to every panel of
    // the file, and not to the one that spoke last.
    const posts: Array<{ uri: string; payload: ChatPayload; every?: true }> = [];
    const context = { workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] } } as any;
    let changed: ((change: AcpConnectorChange) => void) | undefined;
    const runtime = new ChatRuntime(context, {
        key: 'test',
        displayName: 'Test',
        settingsSection: 'test.chat',
        watchAcpAgent: (listener: (change: AcpConnectorChange) => void) => {
            changed = listener;
            return { dispose: () => undefined };
        },
        ...config
    } as any, (uri, payload) => void posts.push({ uri, payload }), undefined,
    (uri, payload) => void posts.push({ uri, payload, every: true }));

    // The harness, faked on the chat's own client: what it spawns, stops,
    // loads and is prompted, in order. A start spawns its two processes (the
    // ACP process and its server), a stop ends them.
    const acp = (runtime as any).acp;
    const done: string[] = [];
    let processes = 0;
    let connected = false;
    let made = 0;
    let answer: () => Promise<void> = async () => undefined;
    let startGate: Promise<void> = Promise.resolve();
    /** The agent each start was given (its connector), in order. */
    const startedAs: unknown[] = [];
    /** The sessions the client holds: a stop keeps them, `forgetSessions` drops them. */
    const held = new Map<string, { id: string }>();
    acp.isClientConnected = () => connected;
    acp.start = async (_cwd: string, agent?: unknown) => {
        done.push('start');
        startedAs.push(agent);
        await startGate;
        processes = 2;
        connected = true;
        acp.emit('connected');
    };
    const stop = () => {
        done.push('stop');
        processes = 0;
        connected = false;
        acp.emit('disconnected');
    };
    acp.stop = stop;
    acp.stopAndWait = async () => {
        stop();
        return true;
    };
    acp.forgetSessions = () => held.clear();
    acp.createSession = async () => {
        const id = `s${++made}`;
        held.set(id, { id });
        done.push(`create ${id}`);
        return id;
    };
    acp.loadSession = async (id: string) => {
        if (!connected) throw new Error('ACP client is not connected');
        held.set(id, { id });
        done.push(`load ${id}`);
    };
    acp.deleteSession = async (id: string) => {
        if (!connected) throw new Error('ACP client is not connected');
        held.delete(id);
        done.push(`delete ${id}`);
    };
    acp.sendPrompt = async (id: string) => {
        done.push(`prompt ${id}`);
        await answer();
    };
    acp.getSession = (id: string) => held.get(id);
    acp.getAllSessions = () => [...held.values()];
    acp.getSessionMode = () => 'build';
    acp.getSessionModel = () => undefined;
    acp.setSessionMode = async () => undefined;
    acp.setProvider = async () => undefined;
    acp.getMessagesWithIds = async () => [];
    acp.getRevertState = async () => false;
    acp.warmUpModelCatalog = async () => undefined;
    acp.listProviders = async () => [{ id: 'model-a', name: 'Model A' }];
    acp.takesImages = () => undefined;

    return {
        runtime, posts, done, acp, startedAs,
        processes: () => processes,
        ready: (uri = URI) => runtime.handleMessage(uri, { type: 'chat.ready', data: {} }),
        send: (text: string, sessionId: string | null = null) =>
            runtime.handleMessage(URI, { type: 'chat.sendMessage', data: { sessionId, text, mode: 'build' } }),
        change: (change: AcpConnectorChange = 'setting') => changed!(change),
        /** Prompts from now on are answered when the returned function is called. */
        holdAnswers: () => {
            let release!: () => void;
            const answered = new Promise<void>(resolve => { release = resolve; });
            answer = () => answered;
            return release;
        },
        /** Starts from now on connect when the returned function is called. */
        holdStart: () => {
            let release!: () => void;
            startGate = new Promise<void>(resolve => { release = resolve; });
            return release;
        }
    };
}

/** The connection statuses the panels were sent, in order; those of one panel when `uri` is given. */
const statuses = (posts: Array<{ uri: string; payload: ChatPayload; every?: true }>, uri?: string) =>
    posts.filter(p => p.payload.type === 'chat.connectionStatus' && (!uri || p.uri === uri)).map(p => p.payload.data as any);

/** A second editor of the profile. */
const OTHER = 'file:///w/other.dsl';

/** Let the work started settle, I/O included, until `done` holds (3 s of real time at most). */
async function until(done: () => boolean): Promise<void> {
    const giveUpAt = Date.now() + 3_000;
    while (!done()) {
        if (Date.now() > giveUpAt) throw new Error('until: the work did not get there in 3 s');
        await new Promise(resolve => setImmediate(resolve));
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    glsp.editors = { count: 0, listeners: [] };
});
afterEach(() => vi.useRealTimers());

describe('the chat\'s agent, started on demand', () => {
    it('is not started when an editor opens: its panel\'s handshake and its model list spawn nothing, and the panel is told so', async () => {
        const t = makeRuntime();
        await t.ready();
        await t.runtime.handleMessage(URI, { type: 'chat.getProviders' });
        await t.runtime.handleMessage(URI, { type: 'chat.getSessions' });
        await t.runtime.handleMessage(URI, { type: 'chat.getCommands', data: { mode: 'build' } });

        expect(t.done).toEqual([]);
        expect(t.processes()).toBe(0);
        expect(statuses(t.posts)).toEqual([expect.objectContaining({ connected: false, notStarted: true })]);
        expect(t.posts.find(p => p.payload.type === 'chat.providers')?.payload.data).toEqual({ providers: [] });
    });

    it('is started by the chat\'s first use, with "Connecting…" until it is up', async () => {
        const t = makeRuntime();
        await t.ready();
        expect(t.done).toEqual([]);

        await t.send('hello');

        expect(t.done).toEqual(['start', 'create s1', 'prompt s1']);
        expect(statuses(t.posts).slice(1)).toEqual([
            { connected: false, connecting: true },
            expect.objectContaining({ connected: true })
        ]);
    });

    it('is given back once the last editor has closed and the grace has passed', async () => {
        const t = makeRuntime();
        t.runtime.setOpenEditors(1);
        await t.ready();
        await t.send('hello');
        expect(t.processes()).toBe(2);

        t.runtime.setOpenEditors(0);
        await vi.advanceTimersByTimeAsync(GRACE_MS - 1_000);
        expect(t.processes()).toBe(2);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(t.processes()).toBe(0);
        expect(t.done.at(-1)).toBe('stop');
        // Stopped on purpose: not said to any panel as the agent going away.
        expect(statuses(t.posts).some(s => /disconnected/.test(s.reason ?? ''))).toBe(false);
    });

    it('is kept when an editor opens again within the grace', async () => {
        const t = makeRuntime();
        t.runtime.setOpenEditors(1);
        await t.ready();
        await t.send('hello');

        t.runtime.setOpenEditors(0);
        await vi.advanceTimersByTimeAsync(GRACE_MS / 2);
        t.runtime.setOpenEditors(1);
        await vi.advanceTimersByTimeAsync(10 * GRACE_MS);

        expect(t.processes()).toBe(2);
        expect(t.done).not.toContain('stop');
    });

    it('is not given back while a turn runs; the grace begins when it ends', async () => {
        const t = makeRuntime();
        t.runtime.setOpenEditors(1);
        await t.ready();
        const answer = t.holdAnswers();
        const sending = t.send('a long one');
        await until(() => t.done.includes('prompt s1'));

        t.runtime.setOpenEditors(0);
        await vi.advanceTimersByTimeAsync(5 * GRACE_MS);
        expect(t.processes()).toBe(2);

        answer();
        await sending;
        await vi.advanceTimersByTimeAsync(GRACE_MS - 1_000);
        expect(t.processes()).toBe(2);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(t.processes()).toBe(0);
    });

    it('is started again by the next use, with the chat loaded again into it', async () => {
        const t = makeRuntime();
        t.runtime.setOpenEditors(1);
        await t.ready();
        await t.send('hello');
        t.runtime.setOpenEditors(0);
        await vi.advanceTimersByTimeAsync(GRACE_MS);
        expect(t.processes()).toBe(0);

        // An editor opens again: its panel says the agent is not started.
        t.runtime.setOpenEditors(1);
        await t.ready();
        expect(t.processes()).toBe(0);
        expect(statuses(t.posts).at(-1)).toEqual(expect.objectContaining({ connected: false, notStarted: true }));

        // The chat picked from the list: the agent starts, and holds it again.
        t.done.length = 0;
        await t.runtime.handleMessage(URI, { type: 'chat.loadSession', data: { sessionId: 's1' } });
        expect(t.done).toEqual(['start', 'load s1']);
        const history = t.posts.filter(p => p.payload.type === 'chat.sessionHistory').at(-1)!.payload.data as any;
        expect(history.sessionId).toBe('s1');
        expect(history.messages.map((m: any) => m.content)).toContain('hello');

        await t.send('and again', 's1');
        expect(t.done).toEqual(['start', 'load s1', 'prompt s1']);
    });

    it('is not started by a change of its connector, before any use', async () => {
        const t = makeRuntime({ acpAgent: async () => ({ name: 'claude', argv: ['claude-acp'] }) });
        await t.ready();

        t.change();
        await vi.advanceTimersByTimeAsync(400);

        expect(t.done).toEqual([]);
        expect(statuses(t.posts).at(-1)).toEqual(expect.objectContaining({ connected: false, notStarted: true }));
    });

    it('is started to delete a chat in the agent as well, when that is the first use', async () => {
        const t = makeRuntime();
        // A chat kept from an earlier window.
        await (t.runtime as any).sessions.store.create({
            id: 's7', name: 'Kept', workflowFile: FILE, createdAt: 1, updatedAt: 1, mode: 'build', messages: []
        });
        await t.ready();
        const confirm = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue('Delete' as any);
        try {
            await t.runtime.handleMessage(URI, { type: 'chat.deleteSession', data: { sessionId: 's7' } });
        } finally {
            confirm.mockRestore();
        }
        await until(() => t.done.includes('delete s7'));

        expect(t.done).toEqual(['start', 'delete s7']);
        expect(t.posts.find(p => p.payload.type === 'chat.sessionDeleted')?.payload.data).toEqual(expect.objectContaining({ sessionId: 's7' }));
    });

    it('does not keep a delete waiting for its start: the chat goes at once, and from the agent when it is up', async () => {
        const t = makeRuntime();
        await (t.runtime as any).sessions.store.create({
            id: 's7', name: 'Kept', workflowFile: FILE, createdAt: 1, updatedAt: 1, mode: 'build', messages: []
        });
        await t.ready();
        // A start that does not settle: the delete waited for it without end.
        const connect = t.holdStart();
        const confirm = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue('Delete' as any);
        const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            await t.runtime.handleMessage(URI, { type: 'chat.deleteSession', data: { sessionId: 's7' } });

            // The delete has answered while the agent is still starting.
            expect(t.done).toEqual(['start']);
            expect(t.posts.find(p => p.payload.type === 'chat.sessionDeleted')?.payload.data).toEqual(expect.objectContaining({ sessionId: 's7' }));
            const listed = t.posts.filter(p => p.payload.type === 'chat.sessions').at(-1)?.payload.data as { sessions: Array<{ id: string }> };
            expect(listed.sessions.map(session => session.id)).not.toContain('s7');
            expect(await (t.runtime as any).sessions.store.read(FILE, 's7')).toBeUndefined();
            // No delete was tried on an agent that is not there.
            expect(failed).not.toHaveBeenCalled();

            connect();
            await until(() => t.done.includes('delete s7'));
            expect(t.done).toEqual(['start', 'delete s7']);
        } finally {
            confirm.mockRestore();
            failed.mockRestore();
        }
    });

    it('leaves a deleted chat in an agent that cannot be started, and the output says so', async () => {
        const t = makeRuntime();
        await (t.runtime as any).sessions.store.create({
            id: 's7', name: 'Kept', workflowFile: FILE, createdAt: 1, updatedAt: 1, mode: 'build', messages: []
        });
        await t.ready();
        t.acp.start = async () => {
            t.done.push('start');
            throw new Error('the agent is not on the PATH');
        };
        const said: string[] = [];
        (t.runtime as any).output.appendLine = (line: string) => void said.push(line);
        const confirm = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue('Delete' as any);
        try {
            await t.runtime.handleMessage(URI, { type: 'chat.deleteSession', data: { sessionId: 's7' } });
            await until(() => said.some(line => line.includes('s7')));
        } finally {
            confirm.mockRestore();
        }

        expect(t.done).toEqual(['start']);
        expect(t.posts.find(p => p.payload.type === 'chat.sessionDeleted')?.payload.data).toEqual(expect.objectContaining({ sessionId: 's7' }));
        expect(said.find(line => line.includes('s7'))).toContain('stays in it until it is started');
    });

    it('tells every panel of a file the status of its agent, and answers a panel that asks for itself alone', async () => {
        const t = makeRuntime();
        // The handshake of a panel is answered to that panel: "Not started".
        await t.ready();
        const handshake = t.posts.length;
        await t.send('hello');

        // "Connecting…", then connected: every panel of the file hears them,
        // and not the one that spoke last alone.
        const since = t.posts.slice(handshake);
        const heardByEvery = statuses(since.filter(p => p.every));
        expect(heardByEvery[0]).toEqual({ connected: false, connecting: true });
        expect(heardByEvery.some(status => status.connected)).toBe(true);

        // A panel that hears it asks for the models and the file's chats.
        // The answer is its own: no other panel gets it.
        const before = t.posts.length;
        const answered: ChatPayload[] = [];
        await t.runtime.handleMessage(URI, { type: 'chat.getProviders', data: {} }, payload => void answered.push(payload));
        await t.runtime.handleMessage(URI, { type: 'chat.getSessions', data: {} }, payload => void answered.push(payload));
        expect(answered.map(payload => payload.type)).toEqual(['chat.providers', 'chat.sessions']);
        expect((answered[0].data as { providers: unknown[] }).providers).toEqual([{ id: 'model-a', name: 'Model A' }]);
        expect(t.posts.slice(before)).toEqual([]);
    });

    it('answers the models of an agent not started, and of one still starting, to the panel that asked', async () => {
        const t = makeRuntime();
        await t.ready();
        const before = t.posts.length;
        const answered: ChatPayload[] = [];
        const ask = () => t.runtime.handleMessage(URI, { type: 'chat.getProviders', data: {} }, payload => void answered.push(payload));

        // Not started: no model, and no start for the question.
        await ask();
        expect(answered).toEqual([{ type: 'chat.providers', data: { providers: [] } }]);
        expect(t.done).toEqual([]);

        // Starting: its status when it is up, then its models.
        const connect = t.holdStart();
        const sending = t.send('hello');
        const asking = ask();
        connect();
        await Promise.all([sending, asking]);
        expect(answered.slice(1).map(payload => payload.type)).toEqual(['chat.connectionStatus', 'chat.providers']);
        expect(t.posts.slice(before).filter(p => p.payload.type === 'chat.providers')).toEqual([]);
    });

    it('is started by the model list opened, and answers it the models', async () => {
        const t = makeRuntime();
        await t.ready();
        const answered: ChatPayload[] = [];
        await t.runtime.handleMessage(URI, { type: 'chat.getProviders', data: { start: true } }, payload => void answered.push(payload));

        expect(t.done).toEqual(['start']);
        expect(statuses(t.posts).slice(1)[0]).toEqual({ connected: false, connecting: true });
        expect(answered.map(payload => payload.type)).toEqual(['chat.connectionStatus', 'chat.providers']);
        expect((answered[1].data as any).providers).toEqual([{ id: 'model-a', name: 'Model A' }]);
    });

    it('asks one panel of a file for a permission, and tells one of an error', async () => {
        const t = makeRuntime();
        await t.ready();
        await t.send('hello');
        const before = t.posts.length;

        t.acp.emit('permissionRequest', { id: 'p1', toolCall: { title: 'write' } });
        t.acp.emit('error', new Error('the agent stumbled'));

        // Asked in every panel of a file, a permission is answered in one,
        // and the other keeps its card.
        const raised = t.posts.slice(before);
        expect(raised.map(p => p.payload.type)).toEqual(['chat.permissionRequest', 'chat.error']);
        expect(raised.map(p => p.every)).toEqual([undefined, undefined]);
    });

    it('tells every panel why an agent started with the panel did not start', async () => {
        const t = makeRuntime({ agentStart: 'eager' });
        t.acp.start = async () => {
            t.done.push('start');
            throw new Error('the agent is not on the PATH');
        };
        await t.ready();

        const toEvery = t.posts.filter(p => p.every && p.payload.type === 'chat.connectionStatus').map(p => p.payload.data as { reason?: string });
        expect(toEvery).toHaveLength(1);
        expect(toEvery[0].reason).toContain('not on the PATH');
    });

    it('deletes a chat from the agent at its next start, when the start it was deleted at failed', async () => {
        const t = makeRuntime();
        await (t.runtime as any).sessions.store.create({
            id: 's7', name: 'Kept', workflowFile: FILE, createdAt: 1, updatedAt: 1, mode: 'build', messages: []
        });
        await t.ready();
        const start = t.acp.start;
        t.acp.start = async () => {
            t.done.push('start');
            throw new Error('the agent is not on the PATH');
        };
        const said: string[] = [];
        (t.runtime as any).output.appendLine = (line: string) => void said.push(line);
        const confirm = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue('Delete' as any);
        try {
            await t.runtime.handleMessage(URI, { type: 'chat.deleteSession', data: { sessionId: 's7' } });
            await until(() => said.some(line => line.includes('s7')));
        } finally {
            confirm.mockRestore();
        }
        expect(t.done).toEqual(['start']);

        // The agent is there again, and the chat's next use starts it.
        t.acp.start = start;
        await t.send('hello');
        await until(() => t.done.includes('delete s7'));

        expect(t.done.filter(step => step === 'delete s7')).toHaveLength(1);
        // Once: a later start has nothing left to delete.
        t.acp.stop();
        (t.runtime as any).started = false;
        (t.runtime as any).startPromise = undefined;
        await t.send('again', 's1');
        expect(t.done.filter(step => step === 'delete s7')).toHaveLength(1);
    });

    it('reads "Connecting…" in an editor opened while it starts, as in the one that started it', async () => {
        const t = makeRuntime();
        const connect = t.holdStart();
        await t.ready();
        const sending = t.send('hello');
        await until(() => t.done.includes('start'));

        const other = t.ready(OTHER);
        await until(() => statuses(t.posts, OTHER).length > 0);
        expect(statuses(t.posts, OTHER)[0]).toEqual({ connected: false, connecting: true });

        connect();
        await Promise.all([sending, other]);
        expect(statuses(t.posts, OTHER).at(-1)).toEqual(expect.objectContaining({ connected: true }));
    });

    it('arms the connect watchdog when its start begins: a start that never connects is said after 30 s', async () => {
        const t = makeRuntime();
        t.holdStart();
        const warn = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);
        try {
            await t.ready();
            void t.send('hello');
            await until(() => t.done.includes('start'));
            await vi.advanceTimersByTimeAsync(29_000);
            expect(warn).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0][0])).toContain('within 30 seconds');
        } finally {
            warn.mockRestore();
        }
    });

    it('says a start that failed to every open panel, not only to the one that used the chat', async () => {
        const t = makeRuntime();
        t.acp.start = async () => {
            t.done.push('start');
            throw new Error('the agent is not on the PATH');
        };
        await t.ready();
        await t.ready(OTHER);
        await t.send('hello');

        expect(t.done).toEqual(['start']);
        expect(statuses(t.posts, OTHER)).toEqual([
            expect.objectContaining({ connected: false, notStarted: true }),
            { connected: false, connecting: true },
            expect.objectContaining({ connected: false, reason: expect.stringContaining('the agent is not on the PATH') })
        ]);
    });

    it('is switched when its connector changes while it runs', async () => {
        const OPENCODE = { name: 'opencode', argv: ['opencode', 'acp'] };
        const CLAUDE = { name: 'claude', argv: ['claude-acp'] };
        let named: unknown = OPENCODE;
        const t = makeRuntime({ acpAgent: async () => named });
        t.runtime.setOpenEditors(1);
        await t.ready();
        await t.send('hello');
        expect(t.startedAs).toEqual([OPENCODE]);

        named = CLAUDE;
        t.change();
        await vi.advanceTimersByTimeAsync(400);
        await until(() => t.startedAs.length === 2);

        expect(t.done.slice(-2)).toEqual(['stop', 'start']);
        expect(t.startedAs).toEqual([OPENCODE, CLAUDE]);
        expect(t.processes()).toBe(2);
    });

    it('is given back after a return from its CLI that outlasted the grace, once the return has ended', async () => {
        const t = makeRuntime();
        Object.defineProperty(t.acp, 'resumeTemplate', { get: () => 'agent resume {sessionId}', configurable: true });
        t.acp.sessionCwd = () => undefined;
        t.runtime.setOpenEditors(1);
        await t.ready();
        await t.send('hello');
        // The chat handed over to the agent's own CLI: the agent is stopped.
        await t.runtime.handleMessage(URI, { type: 'chat.openSessionNatively', data: { sessionId: 's1' } });
        expect(t.processes()).toBe(0);
        t.runtime.setOpenEditors(0);

        // The return starts the agent again; loading the session takes longer than the grace.
        let loaded!: () => void;
        const loading = new Promise<void>(resolve => { loaded = resolve; });
        const load = t.acp.loadSession;
        t.acp.loadSession = async (...args: unknown[]) => {
            await loading;
            return load(...args);
        };
        const returning = t.runtime.handleMessage(URI, { type: 'chat.returnToChat' });
        await until(() => t.processes() === 2);
        await vi.advanceTimersByTimeAsync(GRACE_MS);
        expect(t.processes()).toBe(2);

        loaded();
        await vi.advanceTimersByTimeAsync(1_000);
        await returning;
        expect(t.posts.some(p => p.payload.type === 'chat.returnedToChat')).toBe(true);
        expect(t.processes()).toBe(2);
        await vi.advanceTimersByTimeAsync(GRACE_MS);
        expect(t.processes()).toBe(0);
    });

    it('hears how many of the profile\'s editors are open', async () => {
        const setOpenEditors = vi.spyOn(ChatRuntime.prototype, 'setOpenEditors');
        try {
            glsp.editors!.count = 1;
            const context = { subscriptions: [] as Array<{ dispose(): void }>, workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined } } as any;
            await activateProfileRuntime(context, {
                key: 'diag', displayName: 'Diagram', settingsNamespace: 'diag', chat: { fullName: 'Diagram' }
            } as unknown as DiagramProfile);
            expect(setOpenEditors.mock.calls).toEqual([[1]]);

            glsp.editors!.listeners.forEach(listener => listener(0));
            expect(setOpenEditors.mock.calls).toEqual([[1], [0]]);
            context.subscriptions.forEach((s: { dispose(): void }) => s.dispose());
        } finally {
            setOpenEditors.mockRestore();
        }
    });
});

describe('the chat\'s agent, started eagerly', () => {
    it('is the profile\'s choice', () => {
        const profile = { key: 'diag', displayName: 'Diagram', settingsNamespace: 'diag', chat: { fullName: 'Diagram', agentStart: 'eager' } };
        expect(assembleChatRuntimeConfig(profile as unknown as DiagramProfile, undefined).agentStart).toBe('eager');
    });

    it('starts when an editor\'s panel opens and is kept after the last editor closes, as before', async () => {
        const t = makeRuntime({ agentStart: 'eager' });
        t.runtime.setOpenEditors(1);
        await t.ready();
        expect(t.done).toEqual(['start']);

        t.runtime.setOpenEditors(0);
        await vi.advanceTimersByTimeAsync(20 * GRACE_MS);

        expect(t.processes()).toBe(2);
        expect(t.done).toEqual(['start']);
    });
});
