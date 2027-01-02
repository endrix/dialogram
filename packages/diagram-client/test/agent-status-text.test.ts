// @vitest-environment happy-dom
/**
 * The words a product gives for where an agent is (`AgentStatusText`), in the
 * Running agents panel and in the chat's header and list of agents; and every
 * word as before without one.
 */
import 'reflect-metadata';
import { Container } from 'inversify';
import { TYPES } from '@eclipse-glsp/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { RunningAgentsBar, resetRunningAgentsPanel } from '../src/running-agents-bar';
import { ChatPanel } from '../src/chat-panel-integrated';
import { ExecutionOverlayMessageBridge } from '../src/execution-overlay-message-bridge';
import { AgentStatusText, countedTime, setAgentStatusText } from '../src/agent-status-text';

const send = (...events: Array<Record<string, unknown>>): void => {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events } as never);
};
const T0 = Date.UTC(2030, 0, 1);

/** A product whose agents print: the stand-in. */
const printing: AgentStatusText = event => {
    switch (event.type) {
        case 'print.warming': return { text: 'warming up', since: Number(event.at) };
        case 'print.page': return { text: `page ${String(event.page)} of 9` };
        case 'agent.message.end': return event.outcome === 'ended' ? { text: 'done, 9 pages', since: T0 } : undefined;
        default: return undefined;
    }
};

const start = { type: 'agent.message.start', instance: 'a', fire: 0 };
const warming = { type: 'print.warming', instance: 'a', at: T0 };
const row = (instance = 'a'): string => [...document.querySelectorAll<HTMLElement>('.wf-rab-card')]
    .find(card => card.querySelector('.wf-rab-name')?.textContent === instance)!.querySelector('.wf-rab-status')!.textContent!;
/** The next frame, where the panel draws, and `ms` more. */
const pass = (ms = 0): void => { vi.advanceTimersByTime(40); vi.advanceTimersByTime(ms); };

beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    new RunningAgentsBar().postModelInitialization();
});
afterEach(() => {
    RunAgentStreamActionHandler.reset();
    resetRunningAgentsPanel();
    setAgentStatusText(undefined);
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('an agent whose product says where it is', () => {
    it('says it in its row, and counts the time from when it began', () => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start);
        pass();
        expect(row()).toBe('streaming…');
        send(warming);
        pass();
        expect(row()).toBe('warming up');
        pass(1000);
        expect(row()).toBe('warming up, 1 s');
        pass(64_000);
        expect(row()).toBe('warming up, 1 min 05 s');
        send({ type: 'print.page', instance: 'a', page: 3 });
        pass();
        expect(row()).toBe('page 3 of 9');
        // An event it has no words for leaves them, and no time is counted.
        send({ type: 'print.other', instance: 'a' });
        pass(5000);
        expect(row()).toBe('page 3 of 9');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('says what its firing made at its end, uncounted, and begins anew with the next', () => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start, warming, { type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'ended' });
        pass(3000);
        expect(row()).toBe('done, 9 pages');
        // What comes late of the firing that ended says nothing of it.
        send(warming);
        pass();
        expect(row()).toBe('done, 9 pages');
        send({ ...start, fire: 1 });
        pass();
        expect(row()).toBe('streaming…');
        // The end of the earlier firing, again, is not the one running.
        send({ type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'ended' });
        pass();
        expect(row()).toBe('streaming…');
    });

    it.each([
        ['failed', { type: 'agent.message.end', instance: 'a', outcome: 'failed', error: 'No paper.' }],
        ['stopped', { type: 'agent.message.end', instance: 'a', outcome: 'stopped' }],
        ['stopped', { type: 'run.finished', status: 'stopped' }],
        ['done', { type: 'run.finished', status: 'ended' }],
        ['stopped', { type: 'run.process.ended', status: 'failed' }]
    ])('is said %s in the platform\'s words where the product has none for the end', (said, end) => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start, warming, end);
        pass(2000);
        expect(row()).toBe(said);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('leaves the other agents, and a scroll of theirs, as they are', () => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start, warming, { ...start, instance: 'b' }, { type: 'agent.message.delta', instance: 'b', delta: 'text' });
        pass();
        const text = [...document.querySelectorAll<HTMLElement>('.wf-rab-text.stream')].find(box => box.textContent === 'text')!;
        text.scrollTop = 7;
        pass(2000);
        expect(row('a')).toBe('warming up, 2 s');
        expect(row('b')).toBe('streaming…');
        expect(text.scrollTop).toBe(7);
    });

    it('is in the platform\'s words without a product\'s function', () => {
        send({ type: 'run.started' }, start, warming);
        pass(3000);
        expect(row()).toBe('streaming…');
        expect(document.querySelector('.wf-rab-status.said')).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('takes no words, a blank or a failure as none', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        for (const wrong of [() => ({ text: ' ' }), () => ({ text: 3 }), () => null, () => { throw new Error('its own'); }]) {
            setAgentStatusText(wrong as never);
            send({ type: 'run.started' }, start, warming, warming);
            pass();
            expect(row()).toBe('streaming…');
        }
        expect(warn).toHaveBeenCalledTimes(1);
    });
});

describe('the chat, showing the agent', () => {
    // happy-dom has no form internals, which the chat's list asks for.
    beforeEach(() => {
        const element = HTMLElement.prototype as unknown as { attachInternals?: unknown };
        element.attachInternals ??= () => new Proxy({}, { get: () => () => undefined });
    });
    const open = (): ChatPanel => {
        const panel = new ChatPanel();
        panel.postModelInitialization?.();
        panel.showAgent('a');
        return panel;
    };
    const header = (): string => document.querySelector('.chat-run-status')!.textContent!;
    const list = (): string[] => [...document.querySelectorAll('.chat-agent-select vscode-option')].map(each => each.textContent!.trim());

    it('says the words in its header and in its list, and counts them', () => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start, warming, { ...start, instance: 'b' });
        open();
        pass(2000);
        expect(header()).toBe('warming up, 2 s');
        expect([...list()].sort()).toEqual(['a (warming up, 2 s)', 'b (streaming…)']);
        // Not under a reader who has the list open.
        (document.querySelector('.chat-agent-select') as HTMLElement & { open: boolean }).open = true;
        pass(3000);
        expect(list()).toContain('a (warming up, 2 s)');
    });

    it('says a question that waits first', () => {
        setAgentStatusText(printing);
        send({ type: 'run.started' }, start, warming);
        RunAgentStreamActionHandler.addQuestion('a', { id: 1, agent: 'a', question: 'Which?', choices: [] });
        open();
        pass();
        expect(header()).toBe('asking…');
        expect(list()).toEqual(['a (asking…)']);
    });

    it('has the platform\'s words without a product\'s function', () => {
        send({ type: 'run.started' }, start, warming, { ...start, instance: 'b' }, { type: 'agent.message.end', instance: 'b', outcome: 'ended' });
        open();
        pass(3000);
        expect(header()).toBe('streaming…');
        expect([...list()].sort()).toEqual(['a (streaming…)', 'b (done)']);
    });
});

describe('the binding', () => {
    it('is the last bound, handed over as the diagram starts', () => {
        const container = new Container();
        container.bind(TYPES.IActionDispatcher).toConstantValue({});
        container.bind<AgentStatusText>(AgentStatusText).toConstantValue(() => ({ text: 'first' }));
        container.bind<AgentStatusText>(AgentStatusText).toConstantValue(() => ({ text: 'last' }));
        container.bind(ExecutionOverlayMessageBridge).toSelf();
        container.get(ExecutionOverlayMessageBridge).postModelInitialization();
        send({ type: 'run.started' }, start);
        pass();
        expect(row()).toBe('last');
    });

    it('says a time in seconds, minutes and hours', () => {
        expect([999, 1000, 59_999, 60_000, 3_725_000].map(countedTime)).toEqual(['0 s', '1 s', '59 s', '1 min 00 s', '1 h 02 min']);
    });
});
