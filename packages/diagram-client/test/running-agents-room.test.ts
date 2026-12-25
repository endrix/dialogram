// @vitest-environment happy-dom
/**
 * The Running agents bar takes its room from the canvas: while a run's agents
 * are shown it is a strip docked under the canvas, the canvas shorter by its
 * height (`--workflow-agents-room`, body class `workflow-agents-docked`), and
 * what stands at the bottom of the canvas (the button stack, the outlines, the
 * tables, the crumbs, the status line) stands on it, as on the former bottom
 * bar (`--workflow-wf-nav-height`), and on what a page has docked there
 * itself. Nothing of it lies over the drawing. It goes, and gives the room
 * back, when the run ends, while the chat shows the run, and when it is
 * hidden; an outline that opens does not move it. It takes three tenths of
 * the webview at most, a single line under 400 pixels.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { announceFloatingPanelsMoved } from '../src/floating-panels';
import { RunningAgentsBar, agentsRoomHeight, agentsStripIsLine } from '../src/running-agents-bar';

function send(events: Array<Record<string, unknown>>): void {
    new RunAgentStreamActionHandler().handle({
        kind: EXECUTION_OVERLAY_ACTION_KIND,
        sourceUri: 'file:///w/flow.py',
        events
    } as never);
}

async function frames(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
    }
}

const room = (): string => document.body.style.getPropertyValue('--workflow-agents-room');
const docked = (): boolean => document.body.classList.contains('workflow-agents-docked');
const shown = (): boolean => !document.getElementById('wf-running-agents-bar')!.classList.contains('hidden');

function mount(height = 800): RunningAgentsBar {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
    const bar = new RunningAgentsBar();
    bar.postModelInitialization();
    return bar;
}

afterEach(() => {
    document.body.innerHTML = '';
    document.body.className = '';
    document.body.removeAttribute('style');
    document.head.querySelectorAll('style').forEach(s => s.remove());
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
});

describe('the room of the Running agents bar', () => {
    it('is a strip the canvas gives up while a run has agents, and the canvas is told', async () => {
        mount();
        const resized = vi.fn();
        window.addEventListener('resize', resized);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        window.removeEventListener('resize', resized);

        expect(shown()).toBe(true);
        expect(docked()).toBe(true);
        expect(room()).toBe(`${agentsRoomHeight(800)}px`);
        // Sprotty measures its canvas again on a resize, so that a fit lays the drawing in the room left.
        expect(resized).toHaveBeenCalled();
    });

    it('is not taken by a run with no agent yet', async () => {
        mount();
        send([{ type: 'run.started' }]);
        await frames();
        expect(shown()).toBe(false);
        expect(docked()).toBe(false);
        expect(room()).toBe('');
    });

    it('is given back when the run ends, the agents read in the chat', async () => {
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        const resized = vi.fn();
        window.addEventListener('resize', resized);
        send([{ type: 'run.finished' }]);
        await frames();
        window.removeEventListener('resize', resized);

        expect(shown()).toBe(false);
        expect(docked()).toBe(false);
        expect(room()).toBe('');
        expect(resized).toHaveBeenCalled();
    });

    it('is not taken by a diagram reopened after the run, its events replayed', async () => {
        mount();
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer' },
            { type: 'agent.message.delta', instance: 'writer', delta: '{"outputs": {}}' },
            { type: 'run.stream.closing', reason: 'finished' }
        ]);
        await frames();
        expect(shown()).toBe(false);
        expect(docked()).toBe(false);
    });

    it('is given back while the chat shows the run', async () => {
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        window.dispatchEvent(new CustomEvent('dialogram.chat.runView', { detail: { visible: true } }));
        await frames();
        expect(shown()).toBe(false);
        expect(docked()).toBe(false);
        window.dispatchEvent(new CustomEvent('dialogram.chat.runView', { detail: { visible: false } }));
        await frames();
        expect(docked()).toBe(true);
    });

    it('does not move when an outline opens: the outline stands on it', async () => {
        mount();
        const panel = document.createElement('aside');
        panel.className = 'workflow-hierarchy-outline';
        panel.getBoundingClientRect = () => ({ left: 1260, width: 380, right: 1640, top: 400, bottom: 900, height: 500, x: 1260, y: 400, toJSON: () => ({}) });
        document.body.appendChild(panel);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        announceFloatingPanelsMoved();
        const host = document.getElementById('wf-running-agents-bar')!;
        expect(host.style.right).toBe('');
        expect(host.style.width).toBe('');
        expect(docked()).toBe(true);
    });

    it('is three tenths of the webview at most, and 260 pixels at most', () => {
        for (let height = 400; height <= 2000; height += 7) {
            expect(agentsRoomHeight(height), `${height}`).toBeLessThanOrEqual(Math.round(height * 0.3));
            expect(agentsRoomHeight(height)).toBeLessThanOrEqual(260);
        }
        expect(agentsRoomHeight(800)).toBe(240);
        expect(agentsRoomHeight(1400)).toBe(260);
    });

    it('is a single line under 400 pixels of webview, never more than three tenths of one above 100', () => {
        for (let height = 100; height < 400; height += 7) {
            expect(agentsStripIsLine(height)).toBe(true);
            expect(agentsRoomHeight(height), `${height}`).toBe(30);
            expect(agentsRoomHeight(height)).toBeLessThanOrEqual(height * 0.3);
        }
        expect(agentsStripIsLine(400)).toBe(false);
    });
});

describe('the single line of a short webview', () => {
    it('shows the header and each agent as a button that opens it in the chat, no card', async () => {
        mount(300);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }, { type: 'agent.message.start', instance: 'reviewer' }]);
        await frames();
        const host = document.getElementById('wf-running-agents-bar')!;
        expect(host.classList.contains('line')).toBe(true);
        expect(room()).toBe('30px');
        expect(host.querySelector('.wf-rab-card')).toBeNull();
        const names = Array.from(host.querySelectorAll<HTMLButtonElement>('button.wf-rab-open'));
        // In the order they started.
        expect(names.map(b => b.textContent?.trim())).toEqual(['writer', 'reviewer']);
        expect(names.length).toBe(2);
        const opened = vi.fn();
        window.addEventListener('dialogram.chat.showAgent', opened);
        names[1].click();
        window.removeEventListener('dialogram.chat.showAgent', opened);
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ instance: names[1].textContent?.trim() });
    });

    it('becomes the strip again when the webview grows to 400 pixels or more', async () => {
        mount(300);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true });
        window.dispatchEvent(new Event('resize'));
        await frames();
        const host = document.getElementById('wf-running-agents-bar')!;
        expect(host.classList.contains('line')).toBe(false);
        expect(room()).toBe(`${agentsRoomHeight(700)}px`);
        expect(host.querySelector('.wf-rab-card')).not.toBeNull();
    });
});

describe('Hide', () => {
    const question = { id: 1, agent: 'writer', question: 'Which size?', choices: ['A4', 'A3'] };
    const runState = (): Record<string, unknown> => ({
        agents: RunAgentStreamActionHandler.getAgents().map(a => a.instance),
        questions: RunAgentStreamActionHandler.pendingQuestionCount(),
        active: RunAgentStreamActionHandler.isRunActive()
    });

    it('hides the strip and gives the room back, and leaves the run the chat reads as it was', async () => {
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        RunAgentStreamActionHandler.addQuestion('writer', question);
        await frames();
        const before = runState();
        expect(before).toEqual({ agents: ['writer'], questions: 1, active: true });

        document.querySelector<HTMLButtonElement>('.wf-rab-close')!.click();
        await frames();

        expect(shown()).toBe(false);
        expect(docked()).toBe(false);
        expect(room()).toBe('');
        expect(runState()).toEqual(before);
    });

    it('lasts for the rest of the run, and the next run shows the strip again', async () => {
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        document.querySelector<HTMLButtonElement>('.wf-rab-close')!.click();
        send([{ type: 'agent.message.start', instance: 'reviewer' }]);
        await frames();
        expect(shown()).toBe(false);
        expect(RunAgentStreamActionHandler.isRunActive()).toBe(true);

        send([{ type: 'run.finished' }, { type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        expect(shown()).toBe(true);
        expect(docked()).toBe(true);
    });
});

describe('the strip, to a screen reader and the keyboard', () => {
    async function twoAgents(): Promise<HTMLElement> {
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }, { type: 'agent.message.start', instance: 'reviewer' }]);
        await frames();
        return document.getElementById('wf-running-agents-bar')!;
    }

    it('is a region named Running agents, whose agents are a list, and says how they stand', async () => {
        const host = await twoAgents();
        expect(host.getAttribute('role')).toBe('region');
        expect(host.getAttribute('aria-label')).toBe('Running agents');
        const list = host.querySelector('.wf-rab-body')!;
        expect(list.getAttribute('role')).toBe('list');
        expect(list.querySelectorAll('[role="listitem"]').length).toBe(2);
        const live = host.querySelector('[aria-live="polite"]')!;
        expect(live.textContent).toMatch(/^2 running agents: (writer|reviewer) streaming, (writer|reviewer) streaming$/);
    });

    it('opens an agent in the chat from a button of its card, which the keyboard reaches', async () => {
        const host = await twoAgents();
        const open = host.querySelectorAll<HTMLElement>('.wf-rab-card .wf-rab-open');
        expect(open.length).toBe(2);
        for (const button of Array.from(open)) {
            // A button: reached by Tab, and Enter and Space press it.
            expect(button.tagName).toBe('BUTTON');
            expect(button.getAttribute('aria-label')).toMatch(/open in the chat$/);
        }
        const opened = vi.fn();
        window.addEventListener('dialogram.chat.showAgent', opened);
        open[0].click();
        window.removeEventListener('dialogram.chat.showAgent', opened);
        expect(opened).toHaveBeenCalledTimes(1);
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ instance: open[0].textContent?.trim() });
    });

    it('moves between the agents by the arrow keys, which scroll the row to the one reached', async () => {
        const host = await twoAgents();
        const open = Array.from(host.querySelectorAll<HTMLElement>('.wf-rab-card .wf-rab-open'));
        // The row, 400 pixels wide, and the second agent past its right edge.
        const row = host.querySelector<HTMLElement>('.wf-rab-body')!;
        row.style.overflowX = 'auto';
        const box = (left: number, right: number) => () => ({ left, right, width: right - left, top: 0, bottom: 20, height: 20, x: left, y: 0, toJSON: () => ({}) });
        row.getBoundingClientRect = box(0, 400);
        Object.defineProperty(row, 'clientWidth', { value: 400, configurable: true });
        open[1].getBoundingClientRect = box(650, 970);
        const focus = vi.spyOn(open[1], 'focus');
        open[0].focus({ preventScroll: true });
        open[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(open[1]);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(row.scrollLeft).toBe(570);
        open[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(document.activeElement).toBe(open[0]);
    });
});

describe('the places of the agents', () => {
    /** Two agents streaming in turn: `tokens` deltas, the strip drawn after each. */
    async function interleaved(height: number, tokens: number, each?: () => void): Promise<void> {
        mount(height);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }, { type: 'agent.message.start', instance: 'reviewer' }]);
        await frames();
        for (let i = 0; i < tokens; i++) {
            send([{ type: 'agent.message.delta', instance: i % 2 === 0 ? 'reviewer' : 'writer', delta: `t${i} ` }]);
            await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
            await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
            each?.();
        }
    }
    const names = (selector: string): string[] =>
        Array.from(document.querySelectorAll<HTMLElement>(selector)).map(b => b.textContent?.trim() ?? '');

    it('are the order the agents started in, through interleaved tokens, in the cards and the summary', async () => {
        const seen = new Set<string>();
        await interleaved(800, 40, () => {
            seen.add(JSON.stringify({ cards: names('.wf-rab-card .wf-rab-open'), summary: document.querySelector('[aria-live]')!.textContent }));
        });
        expect([...seen]).toEqual([JSON.stringify({ cards: ['writer', 'reviewer'], summary: '2 running agents: writer streaming, reviewer streaming' })]);
    });

    it('are the same on the one-line strip: a name never changes place under the pointer', async () => {
        const seen = new Set<string>();
        await interleaved(300, 40, () => seen.add(names('.wf-rab-names .wf-rab-open').join(',')));
        expect([...seen]).toEqual(['writer,reviewer']);
    });

    it('hold for the arrow keys: Right from the first agent reaches the second, whoever spoke last', async () => {
        await interleaved(800, 7);
        const open = Array.from(document.querySelectorAll<HTMLElement>('.wf-rab-card .wf-rab-open'));
        open[0].focus({ preventScroll: true });
        open[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement?.textContent?.trim()).toBe('reviewer');
    });

    it('make no announcement for a token: the live region changes when an agent starts, asks or is done', async () => {
        const changes: string[] = [];
        let observer: MutationObserver | undefined;
        await interleaved(800, 0);
        const live = document.querySelector('[aria-live]')!;
        observer = new MutationObserver(() => changes.push(live.textContent ?? ''));
        observer.observe(live, { childList: true, characterData: true, subtree: true });
        for (let i = 0; i < 40; i++) {
            send([{ type: 'agent.message.delta', instance: i % 2 === 0 ? 'reviewer' : 'writer', delta: `t${i} ` }]);
            await frames();
        }
        expect(changes).toEqual([]);
        RunAgentStreamActionHandler.addQuestion('writer', { id: 1, agent: 'writer', question: 'Which size?', choices: [] });
        await frames();
        send([{ type: 'agent.message.end', instance: 'reviewer' }]);
        await frames();
        send([{ type: 'agent.message.delta', instance: 'writer', delta: 'more' }]);
        await frames();
        observer.disconnect();
        expect(new Set(changes)).toEqual(new Set([
            '2 running agents: writer asks a question, reviewer streaming',
            '2 running agents: writer asks a question, reviewer done'
        ]));
    });
});

describe("the strip's header in a narrow editor", () => {
    it('keeps its words on one line, and the names give up the room', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
        const rule = /\.wf-rab-title, \.wf-rab-count, \.wf-rab-live\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
        expect(rule).toMatch(/white-space:\s*nowrap/);
        expect(rule).toMatch(/flex:\s*none/);
        expect(/\.wf-rab-names\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/min-width:\s*0/);
    });
});

describe('an agent whose turn failed', () => {
    // Without `outcome` (an older driver), `cancelled` is a firing stopped: agent-firing-outcome.test.ts.
    it('is kept failed from its end event, through the run\'s end, and said failed', async () => {
        mount(800);
        send([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer' },
            { type: 'agent.message.start', instance: 'reviewer' },
            { type: 'agent.message.start', instance: 'critic' },
            { type: 'agent.message.end', instance: 'writer', stopReason: 'error' },
            { type: 'agent.message.end', instance: 'reviewer', stopReason: 'end_turn' },
            { type: 'agent.message.end', instance: 'critic', stopReason: 'cancelled' }
        ]);
        await frames();
        expect(RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => a.status)).toEqual(['failed', 'done', 'stopped']);
        expect(document.querySelector('[aria-live]')!.textContent).toBe('3 running agents: writer failed, reviewer done, critic stopped');
        const cards = Array.from(document.querySelectorAll<HTMLElement>('.wf-rab-card'));
        expect(cards.map(c => c.classList.contains('failed'))).toEqual([true, false, false]);
        expect(cards.map(c => c.querySelector('.wf-rab-status')!.textContent)).toEqual(['failed', 'done', 'stopped']);
        expect(cards[0].querySelector('.wf-rab-open')!.getAttribute('aria-label')).toBe('writer, failed: open in the chat');
        send([{ type: 'run.finished' }]);
        await frames();
        expect(RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => a.status)).toEqual(['failed', 'done', 'stopped']);
        // A new turn of the same agent runs again.
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        expect(RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => a.status)).toEqual(['running']);
    });

    it('is a failed name on the one-line strip', async () => {
        mount(300);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }, { type: 'agent.message.end', instance: 'writer', stopReason: 'error' }]);
        await frames();
        expect(document.querySelector('.wf-rab-names .wf-rab-open')!.classList.contains('failed')).toBe(true);
    });

    it('is drawn in the red of a failed node', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
        expect(css).toMatch(/\.wf-rab-card\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
        expect(css).toMatch(/\.wf-rab-dot\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
        expect(css).toMatch(/\.wf-rab-name-btn\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
    });
});

describe("the stylesheet's strip", () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
    const rule = (selector: string): string => {
        const at = css.indexOf(`${selector} {`);
        expect(at, selector).toBeGreaterThanOrEqual(0);
        return css.slice(at, css.indexOf('}', at));
    };

    it('makes each card a column whose text takes the room left, with no cap of its own', () => {
        const card = rule('.wf-rab-card');
        expect(card).toMatch(/display:\s*flex/);
        expect(card).toMatch(/flex-direction:\s*column/);
        const text = rule('.wf-rab-card > .wf-rab-text');
        expect(text).toMatch(/flex:\s*1 1 auto/);
        expect(text).toMatch(/min-height:\s*0/);
        expect(text).toMatch(/overflow-y:\s*auto/);
        // A cap of its own puts the text's end, kept in sight, below the card's fold in a short strip.
        const strip = css.slice(css.indexOf('Read-only live "Running agents" bar'));
        expect(strip).not.toMatch(/\.wf-rab-text[^{]*\{[^}]*max-height/);
        expect(rule('.wf-rab-card-head')).toMatch(/flex:\s*none/);
    });

    it('shortens the canvas by both strips, and leaves the bottom variable to the page', () => {
        expect(rule('body.workflow-agents-docked .sprotty-container')).toMatch(
            /max-height:\s*calc\(100% - var\(--workflow-wf-nav-height, 0px\) - var\(--workflow-agents-room, 0px\)\)/
        );
        expect(css).not.toMatch(/body\.workflow-agents-docked\s*\{/);
    });

    it('docks the bar on what the page docked, as high as the room, from the property panel on', () => {
        const bar = rule('.wf-running-agents-bar');
        expect(bar).toMatch(/bottom:\s*var\(--workflow-wf-nav-height, 0px\)/);
        expect(bar).toMatch(/left:\s*0/);
        expect(bar).toMatch(/right:\s*0/);
        expect(bar).toMatch(/height:\s*var\(--workflow-agents-room/);
        expect(rule('body.workflow-properties-visible .wf-running-agents-bar')).toMatch(/left:\s*var\(--workflow-property-panel-width/);
    });

    it('stands everything at the bottom of the canvas on both strips', () => {
        const dir = path.join(__dirname, '..', 'src');
        const found: string[] = [];
        for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.css'))) {
            const text = fs.readFileSync(path.join(dir, file), 'utf8');
            for (const m of text.matchAll(/(bottom:|translate\()[^;]*var\(--workflow-wf-nav-height[^;]*;/g)) {
                // The strip itself stands on the page's own bottom strip alone.
                if (/^bottom:\s*var\(--workflow-wf-nav-height, 0px\);$/.test(m[0])) {
                    continue;
                }
                found.push(m[0]);
                expect(m[0], file).toContain('var(--workflow-agents-room, 0px)');
            }
        }
        expect(found.length).toBeGreaterThanOrEqual(9);
    });
});

describe('a page that docks a pane of its own at the bottom', () => {
    // diagram-client.css as the webview has it, its @imports inlined.
    const dir = path.join(__dirname, '..', 'src');
    const sheet = fs.readFileSync(path.join(dir, 'diagram-client.css'), 'utf8').replace(
        /@import\s+(?:url\()?['"]\.\/([^'"]+)['"]\)?\s*;/g,
        (_m, file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
    );

    async function page(): Promise<{ bar: HTMLElement; canvas: HTMLElement; stack: HTMLElement }> {
        const style = document.createElement('style');
        // The page's pane, 120 pixels, docked as a product docks one: the bottom variable and its canvas's height.
        style.textContent = `${sheet}
            body.product-pane-open { --workflow-wf-nav-height: 120px; }
            body.product-pane-open .sprotty-container { height: calc(100% - 120px); }`;
        document.head.appendChild(style);
        document.body.classList.add('product-pane-open');
        const canvas = document.createElement('div');
        canvas.className = 'sprotty-container';
        const stack = document.createElement('div');
        stack.className = 'workflow-fab-stack';
        document.body.append(canvas, stack);
        mount();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        return { bar: document.getElementById('wf-running-agents-bar')!, canvas, stack };
    }

    it('has the strip stand on the pane, and the canvas lose both heights', async () => {
        const { bar, canvas, stack } = await page();
        expect(docked()).toBe(true);
        // The pane's variable is the page's: the strip does not replace it.
        expect(getComputedStyle(document.body).getPropertyValue('--workflow-wf-nav-height').trim()).toBe('120px');
        expect(getComputedStyle(bar).bottom).toBe('120px');
        expect(getComputedStyle(bar).height).toBe('240px');
        // The page's own height stays, and a bound takes the strip off it too.
        expect(getComputedStyle(canvas).height).toBe('calc(100% - 120px)');
        expect(getComputedStyle(canvas).maxHeight).toBe('calc(100% - 120px - 240px)');
        expect(getComputedStyle(stack).bottom).toBe('calc(120px + 240px + 16px)');
    });
});
