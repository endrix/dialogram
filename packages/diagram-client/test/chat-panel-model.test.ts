// @vitest-environment happy-dom
/**
 * The model picker names the model the chat is on.
 *
 * It showed the first entry of the agent's list whenever it did not know the
 * chat's model: a new chat on the agent's own default, a local model say,
 * read as a hosted one. It shows now the model the host says the chat is on
 * (`chat.sessionCreated.model`, `chat.sessionHistory.model`,
 * `chat.providerChanged` for that chat), and "Default model" while none is
 * said: never an entry of the list in its place. A model chosen in the picker
 * is shown and asked of the host as before.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'lit';
import { ChatPanel } from '../src/chat-panel-integrated';

const LIST = [{ id: 'hosted/large', name: 'Hosted Large' }, { id: 'local/small', name: 'Local Small' }];

function makePanel() {
    const sent: Array<{ type: string; data: any }> = [];
    const panel = new ChatPanel() as any;
    panel.channel = { sendToHost: (_method: string, env: any) => sent.push({ type: env.type, data: env.data }) };
    panel.show = () => undefined;
    panel.handleIncomingMessage('chat.connectionStatus', { connected: true, agent: 'agent' });
    panel.handleIncomingMessage('chat.providers', { providers: LIST });
    return { panel, sent };
}

/** The picker's entries, as [label, selected]. */
function picker(panel: any): Array<[string, boolean]> {
    const host = document.createElement('div');
    render(panel.composerTemplate(), host);
    return [...host.querySelectorAll('.chat-model-select vscode-option')].map(option => [
        option.textContent!.trim(),
        option.hasAttribute('selected')
    ]);
}

/** The entry the picker shows: the one selected, or the first. */
function shown(panel: any): string {
    const entries = picker(panel);
    return (entries.find(([, selected]) => selected) ?? entries[0])[0];
}

beforeEach(() => {
    // The composer's model select is a form-associated element: happy-dom has no ElementInternals.
    if (typeof (HTMLElement.prototype as any).attachInternals !== 'function') {
        (HTMLElement.prototype as any).attachInternals = () =>
            new Proxy({}, { get: (_target, key) => (key === 'form' || key === 'labels' ? null : () => undefined) });
    }
    (globalThis as any).requestAnimationFrame = () => 1;
    (globalThis as any).cancelAnimationFrame = () => undefined;
});

afterEach(() => {
    document.body.replaceChildren();
});

describe('the model picker', () => {
    it('shows "Default model", not the first entry of the list, while the chat\'s model is not said', () => {
        const { panel } = makePanel();
        expect(shown(panel)).toBe('Default model');
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' } });
        expect(shown(panel)).toBe('Default model');
        expect(picker(panel).map(([label]) => label)).toEqual(['Default model', 'Hosted Large', 'Local Small']);
    });

    it('shows the model a new chat is on, as the host says it', () => {
        const { panel } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' }, model: 'local/small' });
        expect(shown(panel)).toBe('Local Small');
        expect(picker(panel).map(([label]) => label)).toEqual(['Hosted Large', 'Local Small']);
    });

    it('shows the model the agent reports once the first turn says it', () => {
        const { panel } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' } });
        panel.handleIncomingMessage('chat.providerChanged', { sessionId: 'ses_1', provider: 'local/small' });
        expect(shown(panel)).toBe('Local Small');
    });

    it('does not keep the model of the chat shown before', () => {
        const { panel } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' }, model: 'hosted/large' });
        expect(shown(panel)).toBe('Hosted Large');
        // Another chat opened, whose model is not said.
        panel.loadSession('ses_2');
        panel.handleIncomingMessage('chat.sessionHistory', { sessionId: 'ses_2', messages: [] });
        expect(shown(panel)).toBe('Default model');
        panel.loadSession('ses_1');
        panel.handleIncomingMessage('chat.sessionHistory', { sessionId: 'ses_1', messages: [], model: 'hosted/large' });
        expect(shown(panel)).toBe('Hosted Large');
        // A new chat the panel asked for, whose model is not said.
        panel.createRequest = 'r2';
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_3', name: 'Session 3' }, requestId: 'r2' });
        expect(shown(panel)).toBe('Default model');
    });

    it('does not show the model told for a chat it left, and shows one the host tells for none', () => {
        const { panel } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' }, model: 'local/small' });
        panel.loadSession('ses_2');
        panel.handleIncomingMessage('chat.sessionHistory', { sessionId: 'ses_2', messages: [], model: 'hosted/large' });
        panel.handleIncomingMessage('chat.providerChanged', { sessionId: 'ses_1', provider: 'local/small' });
        expect(shown(panel)).toBe('Hosted Large');
        // The host's answer to a choice made here names no chat: it is the one shown.
        panel.handleIncomingMessage('chat.providerChanged', { provider: 'local/small' });
        expect(shown(panel)).toBe('Local Small');
    });

    it('names a model the agent says that is not in its list', () => {
        const { panel } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' }, model: 'other/model' });
        expect(picker(panel)[0]).toEqual(['other/model', true]);
    });

    it('still shows a model chosen in it, and asks it of the host', () => {
        const { panel, sent } = makePanel();
        panel.handleIncomingMessage('chat.sessionCreated', { session: { id: 'ses_1', name: 'Session 1' } });
        panel.switchProvider('local/small');
        expect(shown(panel)).toBe('Local Small');
        expect(sent.filter(m => m.type === 'chat.setProvider').map(m => m.data)).toEqual([{ providerId: 'local/small', sessionId: 'ses_1' }]);
    });
});
