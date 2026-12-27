// @vitest-environment happy-dom
/**
 * The Running agents panel shown and hidden at will: by the palette's button
 * (after Stop) and by the context menu's entry. Nothing to show with no run;
 * shown during a run; hidden by its Hide, the button or the entry and shown
 * again by either, its agents kept; shown again by a new run; the chat, while
 * it shows the run, is the one place for it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { agentsPanelItems, TOGGLE_AGENTS_PANEL } from '../src/context-menu-service';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { RunningAgentsBar, resetRunningAgentsPanel, runningAgentsPanel } from '../src/running-agents-bar';
import { createAgentsPanelIcon } from '../src/tool-palette-header-controls';

function send(events: Array<Record<string, unknown>>): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events } as never);
}

async function frames(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
    }
}

const panel = (): HTMLElement => document.getElementById('wf-running-agents-bar')!;
const onScreen = (): boolean => !panel().classList.contains('hidden');
const said = (icon: HTMLElement) => [icon.title, icon.getAttribute('aria-pressed'), icon.getAttribute('aria-disabled')];

function setUp(): HTMLElement {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    new RunningAgentsBar().postModelInitialization();
    const icon = createAgentsPanelIcon();
    document.body.appendChild(icon);
    return icon;
}

afterEach(() => {
    document.body.innerHTML = '';
    RunAgentStreamActionHandler.reset();
    resetRunningAgentsPanel();
    vi.restoreAllMocks();
});

describe('the Running agents panel, shown at will', () => {
    it('has nothing to show with no run: the button is dim and says so, the menu has no entry', async () => {
        const icon = setUp();
        await frames();
        expect(onScreen()).toBe(false);
        expect(said(icon)).toEqual(['Running agents: no run to show', 'false', 'true']);
        icon.click();
        await frames();
        expect(onScreen()).toBe(false);
        expect(agentsPanelItems()).toEqual([]);
    });

    it('is shown during a run, hidden by its Hide and shown again by the button, its agents kept', async () => {
        const icon = setUp();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'painter' }]);
        await frames();
        expect(onScreen()).toBe(true);
        expect(said(icon)).toEqual(['Hide Running Agents', 'true', 'false']);
        (panel().querySelector('.wf-rab-close') as HTMLElement).click();
        await frames();
        expect(onScreen()).toBe(false);
        expect(said(icon)).toEqual(['Show Running Agents', 'false', 'false']);
        icon.click();
        await frames();
        expect(onScreen()).toBe(true);
        expect(panel().querySelector('.wf-rab-name')!.textContent).toBe('painter');
    });

    it('is hidden and shown by the keyboard on the button, as the other buttons are', async () => {
        const icon = setUp();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'painter' }]);
        await frames();
        expect([icon.tabIndex, icon.getAttribute('role')]).toEqual([1, 'button']);
        icon.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await frames();
        expect(onScreen()).toBe(false);
        icon.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
        await frames();
        expect(onScreen()).toBe(true);
    });

    it("is shown and hidden by the menu's entry, after the run ended too", async () => {
        setUp();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'painter' }, { type: 'agent.message.end', instance: 'painter', stopReason: 'end_turn' }, { type: 'run.finished' }]);
        await frames();
        expect(onScreen()).toBe(true);
        const [entry] = agentsPanelItems();
        expect(entry).toEqual({ label: 'Hide Running Agents', group: 'z-run', actions: [{ kind: TOGGLE_AGENTS_PANEL }] });
        const { toggleRunningAgentsPanel } = await import('../src/running-agents-bar');
        toggleRunningAgentsPanel();
        await frames();
        expect(onScreen()).toBe(false);
        expect(agentsPanelItems()[0]!.label).toBe('Show Running Agents');
        toggleRunningAgentsPanel();
        await frames();
        expect(onScreen()).toBe(true);
    });

    it('is shown again by a new run after it was hidden', async () => {
        const icon = setUp();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'painter' }, { type: 'run.finished' }]);
        await frames();
        icon.click();
        await frames();
        expect(onScreen()).toBe(false);
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'critic' }]);
        await frames();
        expect(runningAgentsPanel().shown).toBe(true);
        expect(onScreen()).toBe(true);
    });

    it('stays behind the chat while the chat shows the run: the button says where it is, no entry', async () => {
        const icon = setUp();
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'painter' }]);
        window.dispatchEvent(new CustomEvent('dialogram.chat.runView', { detail: { visible: true } }));
        await frames();
        expect(onScreen()).toBe(false);
        expect(said(icon)).toEqual(['Running agents: shown in the chat', 'false', 'true']);
        expect(agentsPanelItems()).toEqual([]);
        window.dispatchEvent(new CustomEvent('dialogram.chat.runView', { detail: { visible: false } }));
        await frames();
        expect(onScreen()).toBe(true);
    });
});
