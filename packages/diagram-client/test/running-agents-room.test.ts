// @vitest-environment happy-dom
/**
 * The Running agents bar takes its room from the canvas: while a run's agents
 * are shown it is a strip docked under the canvas, the canvas shorter by its
 * height (`--workflow-agents-room`, body class `workflow-agents-docked`), and
 * what stands at the bottom of the canvas (the button stack, the outlines, the
 * tables, the crumbs, the status line) stands on it, as on the former bottom
 * bar (`--workflow-wf-nav-height`). Nothing of it lies over the drawing. It
 * goes, and gives the room back, when the run ends, and while the chat shows
 * the run; an outline that opens does not move it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { announceFloatingPanelsMoved } from '../src/floating-panels';
import { RunningAgentsBar, agentsRoomHeight } from '../src/running-agents-bar';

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

function mount(): RunningAgentsBar {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    const bar = new RunningAgentsBar();
    bar.postModelInitialization();
    return bar;
}

afterEach(() => {
    document.body.innerHTML = '';
    document.body.className = '';
    document.body.removeAttribute('style');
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

    it('is between 140 and 260 pixels, three tenths of the window', () => {
        expect(agentsRoomHeight(300)).toBe(140);
        expect(agentsRoomHeight(800)).toBe(240);
        expect(agentsRoomHeight(1400)).toBe(260);
    });
});

describe("the stylesheet's strip", () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
    const rule = (selector: string): string => {
        const at = css.indexOf(`${selector} {`);
        expect(at, selector).toBeGreaterThanOrEqual(0);
        return css.slice(at, css.indexOf('}', at));
    };

    it('shortens the canvas by the room, and stands the bottom of the canvas on it', () => {
        expect(rule('body.workflow-agents-docked .sprotty-container')).toMatch(/height:\s*calc\(100% - var\(--workflow-agents-room/);
        expect(rule('body.workflow-agents-docked')).toMatch(/--workflow-wf-nav-height:\s*var\(--workflow-agents-room/);
    });

    it('docks the bar at the bottom, as high as the room, from the property panel on', () => {
        const bar = rule('.wf-running-agents-bar');
        expect(bar).toMatch(/bottom:\s*0/);
        expect(bar).toMatch(/left:\s*0/);
        expect(bar).toMatch(/right:\s*0/);
        expect(bar).toMatch(/height:\s*var\(--workflow-agents-room/);
        expect(rule('body.workflow-properties-visible .wf-running-agents-bar')).toMatch(/left:\s*var\(--workflow-property-panel-width/);
    });
});
