/**
 * Read-only "Running agents" bar — live view of a running workflow's agents.
 *
 * The host forwards a run's SSE events (agent message deltas, reasoning, tool
 * calls, lifecycle) to the diagram client through the neutral execution-overlay
 * seam (EXECUTION_OVERLAY_ACTION_KIND); that handler folds them into per-instance
 * live state and fires `dialogram.runAgents.updated`.
 * This bar listens for that event and renders the agents' streaming output. It is
 * strictly read-only and lives in its own DOM host appended to <body> — outside the
 * Sprotty SVG canvas — so it cannot affect diagram rendering.
 *
 * It takes its room from the canvas and never lies over the drawing: while a
 * run has agents it is a strip docked under the canvas, which is shorter by
 * its height (`--workflow-agents-room` and the body class
 * `workflow-agents-docked`, read by the stylesheet), and what stands at the
 * bottom of the canvas stands on it, as on the former bottom bar
 * (`--workflow-wf-nav-height`). It goes, and gives the room back, when the
 * run ends (its agents are in the chat) and while the chat shows the run.
 */
import { IDiagramStartup } from '@eclipse-glsp/client';
import { injectable } from 'inversify';
import { html, render, nothing, type TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { formatAgentOutputs } from './agent-outputs';
import { renderMarkdownSafe } from './markdown';
import { RunAgentStreamActionHandler, type LiveAgentState } from './editing-action-handlers';

/** The body class while the strip is docked: the stylesheet shortens the canvas by the room. */
export const AGENTS_DOCKED_CLASS = 'workflow-agents-docked';
/** The strip's height, set on the body while it is docked. */
export const AGENTS_ROOM_VAR = '--workflow-agents-room';

/** The strip's height in a webview `viewportHeight` pixels high: three tenths of it, from 140 to 260 pixels. */
export function agentsRoomHeight(viewportHeight: number): number {
    return Math.max(140, Math.min(260, Math.round(viewportHeight * 0.3)));
}

/** Whether `text` is an outputs object with no port in it: `{"outputs": {}}`. */
function isEmptyOutputs(text: string): boolean {
    try {
        const parsed: unknown = JSON.parse(text);
        const outputs = (parsed as { outputs?: unknown } | null)?.outputs;
        return !!outputs && typeof outputs === 'object' && !Array.isArray(outputs) && Object.keys(outputs).length === 0;
    } catch {
        return false;
    }
}

@injectable()
export class RunningAgentsBar implements IDiagramStartup {
    private host?: HTMLElement;
    private scheduled = false;
    /** The chat panel shows a running agent: one place for the run, not two. */
    private behindChat = false;

    postModelInitialization(): void {
        this.ensureHost();
        window.addEventListener('dialogram.runAgents.updated', () => this.scheduleRender());
        window.addEventListener('dialogram.chat.runView', (e) => {
            this.behindChat = Boolean((e as CustomEvent<{ visible?: boolean }>).detail?.visible);
            this.scheduleRender();
        });
        window.addEventListener('resize', () => this.dock(this.docked));
        this.scheduleRender();
        // eslint-disable-next-line no-console
        console.log('[wf-lang overlay] RunningAgentsBar mounted; listening for dialogram.runAgents.updated');
    }

    private ensureHost(): void {
        let el = document.getElementById('wf-running-agents-bar');
        if (!el) {
            el = document.createElement('div');
            el.id = 'wf-running-agents-bar';
            el.className = 'wf-running-agents-bar hidden';
            document.body.appendChild(el);
        }
        this.host = el;
    }

    private scheduleRender(): void {
        if (this.scheduled) {
            return;
        }
        this.scheduled = true;
        requestAnimationFrame(() => {
            this.scheduled = false;
            this.renderNow();
        });
    }

    private renderNow(): void {
        if (!this.host) {
            return;
        }
        const agents = RunAgentStreamActionHandler.getAgents();
        const active = RunAgentStreamActionHandler.isRunActive();
        // A run's agents, while it runs: once it ends they are read in the chat.
        const visible = !this.behindChat && active && agents.length > 0;
        // eslint-disable-next-line no-console
        console.log(`[wf-lang overlay] RunningAgentsBar render: agents=${agents.length} active=${active} visible=${visible}`);
        this.host.classList.toggle('hidden', !visible);
        this.dock(visible);
        if (!visible) {
            render(nothing, this.host);
            return;
        }
        // The outputs kept are those of the agents shown.
        for (const instance of [...this.outputsHtml.keys()]) {
            if (!agents.some(agent => agent.instance === instance)) {
                this.outputsHtml.delete(instance);
            }
        }
        render(this.template(agents, active), this.host);
        // Keep each streaming card pinned to the latest text.
        for (const box of Array.from(this.host.querySelectorAll<HTMLElement>('.wf-rab-text.stream'))) {
            box.scrollTop = box.scrollHeight;
        }
    }

    /** Whether the strip holds its room now, and how high it is. */
    private docked = false;
    private roomPx = 0;

    /**
     * Take the strip's room from the canvas, or give it back. Sprotty measures
     * its canvas again on a resize, so the canvas is told when the room
     * changes, and a fit then lays the drawing in the room left.
     */
    private dock(docked: boolean): void {
        const room = docked ? agentsRoomHeight(window.innerHeight) : 0;
        if (docked === this.docked && room === this.roomPx) {
            return;
        }
        this.docked = docked;
        this.roomPx = room;
        document.body.classList.toggle(AGENTS_DOCKED_CLASS, docked);
        if (docked) {
            document.body.style.setProperty(AGENTS_ROOM_VAR, `${room}px`);
        } else {
            document.body.style.removeProperty(AGENTS_ROOM_VAR);
        }
        window.dispatchEvent(new Event('resize'));
    }

    private template(agents: LiveAgentState[], active: boolean): TemplateResult {
        return html`
            <div class="wf-rab-head">
                <span class="codicon codicon-broadcast"></span>
                <span class="wf-rab-title">Running agents</span>
                <span class="wf-rab-count">${agents.length || ''}</span>
                ${active ? html`<span class="wf-rab-live">live</span>` : nothing}
                <button
                    class="wf-rab-close"
                    title="Hide (read-only view; clears when a new run starts)"
                    aria-label="Hide running agents"
                    @click=${() => RunAgentStreamActionHandler.reset()}
                >
                    <span class="codicon codicon-close"></span>
                </button>
            </div>
            <div class="wf-rab-body">
                ${agents.length === 0
                    ? html`<div class="wf-rab-empty">Waiting for agents…</div>`
                    : agents.map(a => this.card(a))}
            </div>
        `;
    }

    private card(a: LiveAgentState): TemplateResult {
        return html`
            <div
                class="wf-rab-card ${a.status}"
                title="Open in the chat"
                @click=${() => window.dispatchEvent(new CustomEvent('dialogram.chat.showAgent', { detail: { instance: a.instance } }))}
            >
                <div class="wf-rab-card-head">
                    <span class="wf-rab-dot ${a.status}"></span>
                    <span class="wf-rab-name" title=${a.instance}>${a.instance}</span>
                    ${a.toolCalls.length
                        ? html`<span class="wf-rab-tools" title=${a.toolCalls.join(', ')}>
                              <span class="codicon codicon-tools"></span>${a.toolCalls.length}
                          </span>`
                        : nothing}
                    <span class="wf-rab-status">${a.status === 'running' ? 'streaming…' : 'done'}</span>
                </div>
                ${a.reasoning
                    ? html`<details class="wf-rab-reasoning">
                          <summary>reasoning</summary>
                          <div class="wf-rab-text">${a.reasoning}</div>
                      </details>`
                    : nothing}
                ${this.renderText(a)}
            </div>
        `;
    }

    /** Each finished agent's outputs as HTML, for the text it was made from. */
    private readonly outputsHtml = new Map<string, { text: string; html: string | undefined }>();

    /**
     * What the agent wrote. An agent's answer is its outputs object, JSON:
     * once the agent is done it is read as the chat reads it
     * (`formatAgentOutputs`), one heading per port, from its top, and made
     * once. While it streams, it is the text as it comes, kept scrolled to
     * its end (`stream`).
     */
    private renderText(a: LiveAgentState): TemplateResult {
        const outputs = a.status !== 'running' && a.text ? this.outputsOf(a.instance, a.text) : undefined;
        if (outputs) {
            return html`<div class="wf-rab-text wf-rab-outputs chat-run-outputs">${unsafeHTML(outputs)}</div>`;
        }
        return html`<div class="wf-rab-text stream">${a.text || (a.status === 'running' ? '…' : '')}</div>`;
    }

    private outputsOf(instance: string, text: string): string | undefined {
        const kept = this.outputsHtml.get(instance);
        if (kept && kept.text === text) {
            return kept.html;
        }
        const markdown = formatAgentOutputs(text) ?? (isEmptyOutputs(text) ? '_No outputs._' : null);
        const made = markdown ? renderMarkdownSafe(markdown) : undefined;
        this.outputsHtml.set(instance, { text, html: made });
        return made;
    }
}
