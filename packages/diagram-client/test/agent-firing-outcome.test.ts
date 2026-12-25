// @vitest-environment happy-dom
/**
 * A firing of an agent that failed or was stopped is shown as such, never as
 * done, wherever its state is shown: the agents bar (each card, the one-line
 * strip, the line a screen reader is read) and the chat's run view (its list
 * of agents, the head of an agent's transcript).
 *
 * A run driver ends a firing with `agent.message.end`. With `outcome`
 * (`ended`, `failed`, `stopped`) the outcome decides; without it (an older
 * driver), `stopReason` `error` is failed, `cancelled` stopped, anything else
 * or none done. `error` is the first line of the firing's error, shown as
 * text. A later firing of the node replaces the outcome, a run that starts
 * again clears it, and a firing still running when the run ends otherwise
 * than done (`run.finished` `failed` or `stopped`, or the stream closing
 * without the run's end) is left stopped: its outcome never came, and it did
 * not end well.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { render } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { ChatPanel } from '../src/chat-panel-integrated';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { RunningAgentsBar } from '../src/running-agents-bar';

type Event = Record<string, unknown>;

function send(events: Event[]): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events } as never);
}

const agent = (instance: string) => RunAgentStreamActionHandler.getAgent(instance);
const statuses = () => RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => [a.instance, a.status, a.error]);

async function frames(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
    }
}

function mountBar(height = 800): void {
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
    new RunningAgentsBar().postModelInitialization();
}

/** Every string a template holds, its nested templates and lists included. */
function texts(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(texts);
    if (value && typeof value === 'object' && 'values' in value) return texts((value as { values: unknown[] }).values);
    return [];
}

afterEach(() => {
    document.body.innerHTML = '';
    document.body.className = '';
    document.body.removeAttribute('style');
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
});

const end = (fields: Event): Event[] => [
    { type: 'run.started' },
    { type: 'agent.message.start', instance: 'a', fire: 0 },
    { type: 'agent.message.end', instance: 'a', fire: 0, ...fields }
];

describe("a firing's end, with the outcome", () => {
    it.each([
        ['ended', 'end_turn', 'done'],
        ['failed', 'error', 'failed'],
        ['stopped', 'cancelled', 'stopped'],
        // The outcome decides over the reason the agent's protocol gave.
        ['failed', 'end_turn', 'failed'],
        ['stopped', 'end_turn', 'stopped'],
        ['ended', 'max_tokens', 'done']
    ])('outcome %s, stopReason %s: %s', (outcome, stopReason, status) => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome, stopReason }));
        expect(agent('a')?.status).toBe(status);
    });

    it("keeps the error's first line, as text", () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome: 'failed', stopReason: 'error', error: 'Port Out: <b>not</b> well formed\nTraceback (most recent call last):' }));
        expect(agent('a')?.error).toBe('Port Out: <b>not</b> well formed');
    });

    it('has no error where none is given, or where it is not text', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome: 'failed', stopReason: 'error', error: 42 }));
        expect(agent('a')?.error).toBeUndefined();
        send(end({ outcome: 'stopped', stopReason: 'cancelled' }));
        expect(agent('a')?.error).toBeUndefined();
    });
});

describe("a firing's end, without the outcome (an older driver)", () => {
    it.each([
        ['error', 'failed'],
        ['cancelled', 'stopped'],
        ['end_turn', 'done'],
        ['max_tokens', 'done'],
        ['refusal', 'done'],
        [undefined, 'done']
    ])('stopReason %s: %s', (stopReason, status) => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end(stopReason === undefined ? {} : { stopReason }));
        expect(agent('a')?.status).toBe(status);
    });

    it('reads an outcome it does not know by the stopReason', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome: 'paused', stopReason: 'error' }));
        expect(agent('a')?.status).toBe('failed');
    });
});

describe('the order of the events', () => {
    it('a second firing replaces the first one\'s outcome: running again, then its own', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome: 'failed', stopReason: 'error', error: 'the first failed' }));
        send([{ type: 'agent.message.start', instance: 'a', fire: 1 }]);
        expect(statuses()).toEqual([['a', 'running', undefined]]);
        send([{ type: 'agent.message.end', instance: 'a', fire: 1, outcome: 'ended', stopReason: 'end_turn' }]);
        expect(statuses()).toEqual([['a', 'done', undefined]]);
    });

    it("an earlier firing's end that comes after the next one started is not the node's state", () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'agent.message.start', instance: 'a', fire: 1 },
            { type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'failed', stopReason: 'error', error: 'late' }
        ]);
        expect(statuses()).toEqual([['a', 'running', undefined]]);
    });

    it("a further turn of the same firing runs again, and the firing's one end decides", () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'agent.message.start', instance: 'a', fire: 0, turn: 2 }
        ]);
        expect(agent('a')?.status).toBe('running');
        send([{ type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'failed', stopReason: 'error', error: 'refused' }]);
        expect(statuses()).toEqual([['a', 'failed', 'refused']]);
    });

    it('two agents at once keep each its own outcome', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'agent.message.start', instance: 'b', fire: 0 },
            { type: 'agent.message.delta', instance: 'a', delta: 'x' },
            { type: 'agent.message.end', instance: 'b', fire: 0, outcome: 'stopped', stopReason: 'cancelled', error: 'stopped by the run' },
            { type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'failed', stopReason: 'error', error: 'boom' }
        ]);
        expect(statuses()).toEqual([['a', 'failed', 'boom'], ['b', 'stopped', 'stopped by the run']]);
    });

    it('a run that starts again clears them', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send(end({ outcome: 'failed', stopReason: 'error', error: 'x' }));
        send([{ type: 'run.started' }]);
        expect(statuses()).toEqual([]);
    });
});

describe('a firing still running when the run ends', () => {
    it.each([
        [{ type: 'run.finished', status: 'failed' }, 'stopped'],
        [{ type: 'run.finished', status: 'stopped' }, 'stopped'],
        [{ type: 'run.stream.closing', reason: 'the run ended' }, 'stopped'],
        // As before: a run that ended well, or a driver that says no status.
        [{ type: 'run.finished', status: 'done' }, 'done'],
        [{ type: 'run.finished' }, 'done']
    ])('%j leaves it %s, and an ended firing as it ended', (last, status) => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'agent.message.start', instance: 'b', fire: 0 },
            { type: 'agent.message.end', instance: 'b', fire: 0, outcome: 'failed', stopReason: 'error', error: 'boom' },
            last
        ]);
        expect(statuses()).toEqual([['a', status, undefined], ['b', 'failed', 'boom']]);
    });
});

describe('the agents bar', () => {
    const run = (): Event[] => [
        { type: 'run.started' },
        { type: 'agent.message.start', instance: 'writer', fire: 0 },
        { type: 'agent.message.start', instance: 'reviewer', fire: 0 },
        { type: 'agent.message.start', instance: 'critic', fire: 0 },
        { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error', error: 'Port Out: <img src=x onerror=alert(1)> refused\nmore' },
        { type: 'agent.message.end', instance: 'reviewer', fire: 0, outcome: 'ended', stopReason: 'end_turn' },
        { type: 'agent.message.end', instance: 'critic', fire: 0, outcome: 'stopped', stopReason: 'cancelled' }
    ];

    it("draws each card's outcome, its word and its error's first line as text", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        mountBar(800);
        send(run());
        await frames();
        const cards = Array.from(document.querySelectorAll<HTMLElement>('.wf-rab-card'));
        expect(cards.map(c => [...c.classList].filter(k => ['running', 'done', 'failed', 'stopped'].includes(k)))).toEqual([['failed'], ['done'], ['stopped']]);
        expect(cards.map(c => c.querySelector('.wf-rab-dot')!.classList.contains(c.classList.contains('failed') ? 'failed' : c.classList.contains('stopped') ? 'stopped' : 'done'))).toEqual([true, true, true]);
        expect(cards.map(c => c.querySelector('.wf-rab-status')!.textContent)).toEqual(['failed', 'done', 'stopped']);
        const error = cards[0].querySelector('.wf-rab-error')!;
        expect(error.textContent).toBe('Port Out: <img src=x onerror=alert(1)> refused');
        expect(error.querySelector('img')).toBeNull();
        expect(cards[1].querySelector('.wf-rab-error')).toBeNull();
        expect(cards[2].querySelector('.wf-rab-error')).toBeNull();
    });

    it('says the outcome to a screen reader, not only in colour', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        mountBar(800);
        send(run());
        await frames();
        expect(document.querySelector('[aria-live]')!.textContent).toBe('3 running agents: writer failed, reviewer done, critic stopped');
        const labels = Array.from(document.querySelectorAll('.wf-rab-card .wf-rab-open')).map(b => b.getAttribute('aria-label'));
        expect(labels).toEqual([
            'writer, failed: Port Out: <img src=x onerror=alert(1)> refused. Open in the chat',
            'reviewer, done: open in the chat',
            'critic, stopped: open in the chat'
        ]);
    });

    it("ends the error's sentence once", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        mountBar(800);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'agent.message.end', instance: 'a', fire: 0, outcome: 'failed', stopReason: 'error', error: 'Unclosed tags: a.' }
        ]);
        await frames();
        expect(document.querySelector('.wf-rab-card .wf-rab-open')!.getAttribute('aria-label')).toBe('a, failed: Unclosed tags: a. Open in the chat');
    });

    it('marks each name of the one-line strip, and says its outcome', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        mountBar(300);
        send(run());
        await frames();
        const names = Array.from(document.querySelectorAll<HTMLElement>('.wf-rab-names .wf-rab-open'));
        expect(names.map(n => [n.classList.contains('failed'), n.classList.contains('stopped')])).toEqual([[true, false], [false, false], [false, true]]);
        expect(names.map(n => n.getAttribute('aria-label'))).toEqual([
            'writer, failed: Port Out: <img src=x onerror=alert(1)> refused. Open in the chat',
            'reviewer, done: open in the chat',
            'critic, stopped: open in the chat'
        ]);
    });

    it('draws a failed firing in the red of a failed node, a stopped one in the colour of a run stopping', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
        expect(css).toMatch(/\.wf-rab-card\.stopped\s*\{[^}]*var\(--vscode-editorWarning-foreground/);
        expect(css).toMatch(/\.wf-rab-dot\.stopped\s*\{[^}]*var\(--vscode-editorWarning-foreground/);
        expect(css).toMatch(/\.wf-rab-name-btn\.stopped\s*\{[^}]*var\(--vscode-editorWarning-foreground/);
        expect(css).toMatch(/\.wf-rab-card\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
        expect(css).toMatch(/\.wf-rab-error\s*\{[^}]*var\(--vscode-errorForeground/);
    });
});

describe("the chat's list of agents, while it is shown", () => {
    it("gives an option a new text when its agent's outcome comes, so that the list reads it again", async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const panel = new ChatPanel();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer', fire: 0 }]);
        const host = document.createElement('div');
        document.body.append(host);
        render((panel as any).agentOptionsTemplate('writer'), host);
        const option = host.querySelector('vscode-option')!;
        expect(option.textContent).toBe('writer (streaming…)');
        // The list reads an option's label when the option's nodes change (its slot's
        // slotchange), not when a text node's characters do.
        const changes: MutationRecord[] = [];
        const watch = new MutationObserver(records => changes.push(...records));
        watch.observe(option, { childList: true });
        send([{ type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error', error: 'boom' }]);
        render((panel as any).agentOptionsTemplate('writer'), host);
        await Promise.resolve();
        watch.disconnect();
        expect(option.textContent).toBe('writer (failed)');
        expect(changes.some(r => r.addedNodes.length > 0)).toBe(true);
    });
});

describe("the chat's run view", () => {
    it('says the outcome in its list and at the head of the transcript, with the error as text', () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const panel = new ChatPanel();
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer', fire: 0 },
            { type: 'agent.message.start', instance: 'critic', fire: 0 },
            { type: 'agent.message.end', instance: 'writer', fire: 0, outcome: 'failed', stopReason: 'error', error: '<b>refused</b>' },
            { type: 'agent.message.end', instance: 'critic', fire: 0, outcome: 'stopped', stopReason: 'cancelled' }
        ]);
        expect(texts((panel as any).agentSelectTemplate('writer'))).toEqual(expect.arrayContaining(['writer (failed)', 'critic (stopped)']));
        const host = document.createElement('div');
        render((panel as any).agentTranscriptTemplate('writer'), host);
        const head = host.querySelector('.chat-run-agent-head')!;
        expect(head.classList.contains('failed')).toBe(true);
        expect(head.querySelector('.chat-run-status')!.textContent).toBe('failed');
        const error = host.querySelector('.chat-run-error')!;
        expect(error.textContent).toBe('<b>refused</b>');
        expect(error.querySelector('b')).toBeNull();
        render((panel as any).agentTranscriptTemplate('critic'), host);
        const stopped = host.querySelector('.chat-run-agent-head')!;
        expect([stopped.classList.contains('stopped'), stopped.querySelector('.chat-run-dot')!.classList.contains('stopped')]).toEqual([true, true]);
        expect(stopped.querySelector('.chat-run-status')!.textContent).toBe('stopped');
        expect(host.querySelector('.chat-run-error')).toBeNull();
        const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'chat-panel.css'), 'utf8');
        expect(css).toMatch(/\.chat-run-dot\.stopped\s*\{[^}]*var\(--vscode-editorWarning-foreground/);
        expect(css).toMatch(/\.chat-run-error\s*\{[^}]*var\(--vscode-errorForeground/);
    });
});
