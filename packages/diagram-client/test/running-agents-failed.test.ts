// @vitest-environment happy-dom
/**
 * An agent whose turn failed is said failed by the Running agents bar, in its
 * card, and stays failed through the run's end; the next run shows it running.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { RunningAgentsBar } from '../src/running-agents-bar';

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

function card(instance: string): HTMLElement {
    const found = Array.from(document.querySelectorAll<HTMLElement>('.wf-rab-card'))
        .find(c => c.querySelector('.wf-rab-name')?.textContent === instance);
    if (!found) {
        throw new Error(`no card for ${instance}`);
    }
    return found;
}

afterEach(() => {
    document.body.innerHTML = '';
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
});

describe('an agent whose turn failed', () => {
    // Without `outcome` (an older driver), `cancelled` is a firing stopped: agent-firing-outcome.test.ts.
    it('is kept failed from its end event, through the run\'s end, and said failed', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        new RunningAgentsBar().postModelInitialization();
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
        const names = ['writer', 'reviewer', 'critic'];
        expect(names.map(n => card(n).classList.contains('failed'))).toEqual([true, false, false]);
        expect(names.map(n => card(n).querySelector('.wf-rab-status')!.textContent)).toEqual(['failed', 'done', 'stopped']);
        send([{ type: 'run.finished' }]);
        await frames();
        expect(RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => a.status)).toEqual(['failed', 'done', 'stopped']);
        expect(names.map(n => card(n).querySelector('.wf-rab-status')!.textContent)).toEqual(['failed', 'done', 'stopped']);
        // A new turn of the same agent runs again.
        send([{ type: 'run.started' }, { type: 'agent.message.start', instance: 'writer' }]);
        await frames();
        expect(RunAgentStreamActionHandler.getAgentsInStartOrder().map(a => a.status)).toEqual(['running']);
    });

    it('is drawn in the red of a failed node', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'diagram-client.css'), 'utf8');
        expect(css).toMatch(/\.wf-rab-card\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
        expect(css).toMatch(/\.wf-rab-dot\.failed\s*\{[^}]*var\(--workflow-node-error-stroke\)/);
    });
});
