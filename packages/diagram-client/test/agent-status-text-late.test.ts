// @vitest-environment happy-dom
/**
 * A diagram opened during a run: the run's history comes as the page
 * registers, before the container hands over the function a product bound. A
 * file of its own, since the function is unknown only until it is handed over.
 */
import 'reflect-metadata';
import { Container } from 'inversify';
import { TYPES } from '@eclipse-glsp/client';
import { expect, it, vi } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { ExecutionOverlayMessageBridge } from '../src/execution-overlay-message-bridge';
import { AgentStatusText } from '../src/agent-status-text';

it('asks the product for the events that came before its function', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const at = (instance: string, page: number): Record<string, unknown> => ({ type: 'print.page', instance, page });
    new RunAgentStreamActionHandler().handle({
        kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', replay: true,
        events: [
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'a', fire: 0 }, at('a', 1),
            // Its next firing: nothing of the one before is said of it.
            { type: 'agent.message.start', instance: 'a', fire: 1 }, at('a', 2), at('a', 3),
            { type: 'agent.message.start', instance: 'b', fire: 0 }, at('b', 9),
            { type: 'agent.message.end', instance: 'b', fire: 0, outcome: 'ended' }
        ]
    } as never);
    const agents = () => Object.fromEntries(RunAgentStreamActionHandler.getAgents().map(agent => [agent.instance, agent.words?.text]));
    expect(agents()).toEqual({ a: undefined, b: undefined });

    const asked: unknown[] = [];
    const container = new Container();
    container.bind(TYPES.IActionDispatcher).toConstantValue({});
    container.bind<AgentStatusText>(AgentStatusText).toConstantValue(event => {
        asked.push(event.page ?? event.type);
        return event.type === 'print.page' ? { text: `page ${String(event.page)}` } : event.type === 'agent.message.end' ? { text: 'printed' } : undefined;
    });
    container.bind(ExecutionOverlayMessageBridge).toSelf();
    const drawn = vi.fn();
    window.addEventListener('dialogram.runAgents.updated', drawn);
    container.get(ExecutionOverlayMessageBridge).postModelInitialization();
    expect(agents()).toEqual({ a: 'page 3', b: 'printed' });
    expect(asked).not.toContain(1);
    expect(drawn).toHaveBeenCalledTimes(1);

    // From now on each event is asked as it comes, and none twice.
    const before = asked.length;
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events: [at('a', 4)] } as never);
    expect(agents().a).toBe('page 4');
    expect(asked.length).toBe(before + 1);
});
