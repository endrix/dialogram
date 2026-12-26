// @vitest-environment happy-dom
/**
 * An agent whose turn failed (its end event's `stopReason` is `error`) is
 * said failed in the chat's run view: in the agent list and at the head of
 * its transcript, in the red of a failed node.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';
import { ChatPanel } from '../src/chat-panel-integrated';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';

afterEach(() => RunAgentStreamActionHandler.reset());

/** Every string a template holds, its nested templates and lists included. */
function texts(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(texts);
    if (value && typeof value === 'object' && 'values' in value) return texts((value as { values: unknown[] }).values);
    return [];
}

describe("an agent whose turn failed, in the chat's run view", () => {
    it('is said failed in the agent list and in its transcript, in the red of a failed node', () => {
        const panel = new ChatPanel();
        new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/flow.py', events: [
            { type: 'run.started' },
            { type: 'agent.message.start', instance: 'writer' },
            { type: 'agent.message.end', instance: 'writer', stopReason: 'error' }
        ] } as never);
        const host = document.createElement('div');
        render((panel as any).agentTranscriptTemplate('writer'), host);
        const head = host.querySelector('.chat-run-agent-head')!;
        expect(head.classList.contains('failed')).toBe(true);
        expect(head.querySelector('.chat-run-dot')!.classList.contains('failed')).toBe(true);
        expect(head.querySelector('.chat-run-status')!.textContent).toBe('failed');
        // The list's labels, read from the template (its select is a web component happy-dom cannot build).
        expect(texts((panel as any).agentSelectTemplate('writer'))).toContain('writer (failed)');
        const css = readFileSync(join(__dirname, '..', 'src', 'chat-panel.css'), 'utf8');
        expect(css).toMatch(/\.chat-run-dot\.failed\s*\{[^}]*--workflow-node-error-stroke/);
    });
});
