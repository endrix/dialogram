// @vitest-environment happy-dom
/**
 * The header's Stop while a run stopped by stages is stopping: the run driver
 * says so among the run's execution events (`RUN_STOP_EVENT_TYPE`), and Stop
 * then says what its next press does, in the product's words, until the run
 * has ended or another starts. Without such events Stop is as it was drawn.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND, RUN_STOP_EVENT_TYPE } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { applyRunStopEvent } from '../src/run-stop-state';
import { installToolPaletteHeaderControls } from '../src/tool-palette-header-controls';
import { VscodeUi } from '../src/vscode-ui';
import { EXECUTION_EVENT_REPLAY_LIMIT, ExecutionOverlayRegistry } from '../../extension-core/src/extension/diagram/execution-overlay';

let commands: string[];

beforeEach(() => {
    commands = [];
    vi.spyOn(VscodeUi.instance, 'executeCommand').mockImplementation(async (command: string) => void commands.push(command));
});

afterEach(() => {
    applyRunStopEvent({ type: RUN_STOP_EVENT_TYPE, state: 'ended' });
    RunAgentStreamActionHandler.reset();
    delete (globalThis as any).diagramIdentifier;
    localStorage.clear();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

function stopIcon(stop?: string): HTMLElement {
    (globalThis as any).diagramIdentifier = { clientBehavior: { runDriver: true, ...(stop ? { run: { stop } } : {}) } };
    document.body.innerHTML = '<div class="tool-palette"><div class="palette-header"><div class="header-tools"></div></div></div>';
    installToolPaletteHeaderControls();
    return document.querySelector<HTMLElement>('i.cal-stop-workflow')!;
}

/** A batch of execution events, as the host's bridge delivers it. */
function deliver(...events: unknown[]): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/a.flow', events } as any);
}

const said = (icon: HTMLElement) => [icon.title, icon.getAttribute('aria-label'), icon.classList.contains('cal-stop-workflow-stopping')];

describe('the Stop of a run stopped by stages', () => {
    it('says what the next press does while the run is stopping, and is itself again once it has ended', () => {
        const icon = stopIcon('Halt the run');
        expect(said(icon)).toEqual(['Halt the run', 'Halt the run', false]);

        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Stop at once' });
        expect(said(icon)).toEqual(['Stop at once (the run is stopping)', 'Stop at once (the run is stopping)', true]);
        icon.click();
        expect(commands.at(-1)).toBe('dialogram.glsp.stopWorkflow');

        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Kill the run' });
        expect(said(icon)[0]).toBe('Kill the run (the run is stopping)');

        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'ended' });
        expect(said(icon)).toEqual(['Halt the run', 'Halt the run', false]);
    });

    it('names no agent of the run', () => {
        stopIcon();
        deliver({ type: 'run.started' }, { type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Stop at once' });
        expect(RunAgentStreamActionHandler.getAgents()).toEqual([]);
        expect(RunAgentStreamActionHandler.isRunActive()).toBe(true);
    });

    it('is itself again when a new run starts', () => {
        const icon = stopIcon();
        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Stop at once' });
        deliver({ type: 'run.started' });
        expect(said(icon)).toEqual(['Stop workflow run', 'Stop workflow run', false]);
    });

    it('says its own words as stopping when the event names no next press', () => {
        const icon = stopIcon();
        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: '  ' });
        expect(said(icon)).toEqual(['Stop workflow run (the run is stopping)', 'Stop workflow run (the run is stopping)', true]);
    });

    it('is itself again when the run says it has ended, before the driver does', () => {
        for (const end of [{ type: 'run.finished' }, { type: 'run.stream.closing', reason: 'the run ended' }]) {
            const icon = stopIcon();
            deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Kill the run' });
            expect(said(icon)[2]).toBe(true);
            deliver(end);
            expect(said(icon)).toEqual(['Stop workflow run', 'Stop workflow run', false]);
            expect(RunAgentStreamActionHandler.isRunActive()).toBe(false);
        }
    });

    it('is drawn stopping when the header is drawn after the event', () => {
        deliver({ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Stop at once' });
        expect(said(stopIcon())[0]).toBe('Stop at once (the run is stopping)');
    });
});

describe('the Stop of a webview opened during a long run, or after it', () => {
    /** A run that streamed more events than the host's replay window keeps, then was stopped. */
    function stoppedChattyRun(): ExecutionOverlayRegistry {
        const reg = new ExecutionOverlayRegistry();
        reg.emitEvents('file:///w/a.flow', [{ type: 'run.started' }]);
        reg.emitEvents('file:///w/a.flow', Array.from({ length: EXECUTION_EVENT_REPLAY_LIMIT + 10 }, (_, i) => ({ type: 'agent.message.delta', instance: 'a', delta: String(i) })));
        reg.emitEvents('file:///w/a.flow', [{ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Stop at once' }]);
        reg.emitEvents('file:///w/a.flow', [{ type: RUN_STOP_EVENT_TYPE, state: 'stopping', next: 'Kill the run' }]);
        return reg;
    }

    it('says the run is stopping while it is, though the stop came past the window', () => {
        const reg = stoppedChattyRun();
        const icon = stopIcon();
        deliver(...reg.replayEvents('file:///w/a.flow'));
        expect(said(icon)).toEqual(['Kill the run (the run is stopping)', 'Kill the run (the run is stopping)', true]);
    });

    it('is itself once the run has ended, though its end came past the window', () => {
        const reg = stoppedChattyRun();
        reg.emitEvents('file:///w/a.flow', [{ type: RUN_STOP_EVENT_TYPE, state: 'ended' }]);
        const icon = stopIcon();
        deliver(...reg.replayEvents('file:///w/a.flow'));
        expect(said(icon)).toEqual(['Stop workflow run', 'Stop workflow run', false]);
    });
});
