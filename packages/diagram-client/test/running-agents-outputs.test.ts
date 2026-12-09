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
            { type: 'agent.message.end', instance: 'writer' },
            { type: 'agent.message.start', instance: 'silent' },
            { type: 'agent.message.delta', instance: 'silent', delta: '{"outputs": {}}' },
            { type: 'agent.message.end', instance: 'silent' },
            { type: 'agent.message.start', instance: 'drafter' },
            { type: 'agent.message.delta', instance: 'drafter', delta: '{"outputs": {"Draft": "Half' },
            { type: 'agent.message.start', instance: 'critic' },
            { type: 'agent.message.delta', instance: 'critic', delta: 'Reading the draft' }
        ]);
        await frames();

        const host = document.getElementById('wf-running-agents-bar')!;
        // Each card found by its agent's name: the bar puts the agent updated
        // last first, and two agents streamed in one millisecond or in two
        // come in either order.
        const outputsOf = (instance: string) =>
            [...host.querySelectorAll('.wf-rab-card')]
                .find(card => card.querySelector('.wf-rab-name')?.textContent === instance)
                ?.querySelector('.wf-rab-outputs');
        const [writer, silent] = [outputsOf('writer'), outputsOf('silent')];
        expect(silent?.textContent?.trim()).toBe('No outputs.');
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
        // Read from its top: not the streaming box the bar keeps scrolled to its end.
        expect(writer!.classList.contains('stream')).toBe(false);
        // Still streaming, an answer is the text as it comes, and so is any other text.
        const streaming = [...host.querySelectorAll('.wf-rab-text.stream')].map(el => el.textContent);
        expect(streaming.sort()).toEqual(['Reading the draft', '{"outputs": {"Draft": "Half']);
    });
});
