// @vitest-environment happy-dom
/**
 * The running-agents bar reads an agent's answer as the chat reads it: the
 * outputs object an agent answers with, JSON, is shown one heading per
 * port, not as the JSON it streamed.
 */
import { describe, expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { RunningAgentsBar } from '../src/running-agents-bar';

const frames = () => new Promise(resolve => setTimeout(resolve, 50));

function stream(events: unknown[]): void {
    new RunAgentStreamActionHandler().handle({
        kind: EXECUTION_OVERLAY_ACTION_KIND,
        sourceUri: 'file:///w/flow.py',
        events
    } as never);
}

describe('the running-agents bar', () => {
    it('shows an outputs answer as one heading per port, and other text as it is', async () => {
        document.body.innerHTML = '';
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const bar = new RunningAgentsBar();
        bar.postModelInitialization();
        stream([
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer' },
            { type: 'agent.message.delta', instance: 'writer', delta: '{"outputs": {"Draft": "A first draft.", "Notes": {"tone": "warm"}}}' },
            { type: 'agent.message.start', instance: 'critic' },
            { type: 'agent.message.delta', instance: 'critic', delta: 'Reading the draft' }
        ]);
        await frames();

        const host = document.getElementById('wf-running-agents-bar')!;
        const writer = host.querySelector('.wf-rab-outputs');
        expect(writer).not.toBeNull();
        // Rendered Markdown, not the JSON. (happy-dom drops the tag of the
        // first element lit's unsafeHTML is given, not its text: the headings
        // are read from the text.)
        const text = writer!.textContent ?? '';
        expect(text).toContain('Draft');
        expect(text).toContain('A first draft.');
        expect(writer!.querySelector('h3')?.textContent).toBe('Notes');
        expect(writer!.querySelector('li')?.textContent).toBe('tone warm');
        expect(text).not.toContain('"outputs"');
        expect(text).not.toContain('{');
        const plain = [...host.querySelectorAll('.wf-rab-text.stream')].filter(el => !el.classList.contains('wf-rab-outputs'));
        expect(plain.map(el => el.textContent)).toEqual(['Reading the draft']);
    });
});
