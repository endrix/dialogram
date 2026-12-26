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
 * It stands on what a page has already docked at the bottom
 * (`--workflow-wf-nav-height`), and the canvas loses both heights; the
 * panels at the bottom of the canvas stand on the sum of the two. Under 400
 * pixels of webview it is a single line, the agents' names.
 *
 * Its agents keep their places: in the order each started, which no token
 * changes, so that nothing moves under the pointer or the arrow keys. Its
 * live region says a change of state (an agent starts, asks, is done),
 * never a token.
 */
import { IDiagramStartup } from '@eclipse-glsp/client';
import { injectable } from 'inversify';
import { html, render, nothing, type TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { formatAgentOutputs } from './agent-outputs';
import { focusInSight } from './in-sight';
import { watchOverflow } from './overflow-cues';
import { renderMarkdownSafe } from './markdown';
import { RunAgentStreamActionHandler, type LiveAgentState } from './editing-action-handlers';

/** The body class while the strip is docked: the stylesheet shortens the canvas by the room. */
export const AGENTS_DOCKED_CLASS = 'workflow-agents-docked';
/** The strip's height, set on the body while it is docked. */
export const AGENTS_ROOM_VAR = '--workflow-agents-room';

/** Under this webview height the strip is a single line: the header, with each agent's name; the agents are read in the chat. */
export const AGENTS_LINE_BELOW_PX = 400;
/** The single line's height. */
export const AGENTS_LINE_PX = 30;
/** The most of the webview's height the strip takes. */
export const AGENTS_ROOM_SHARE = 0.3;
/** The most the strip takes, however high the webview. */
export const AGENTS_ROOM_MAX_PX = 260;

/**
 * The strip's height in a webview `viewportHeight` pixels high: three tenths
 * of it, 260 pixels at most; under 400 pixels a single line of 30. It never
 * takes more than three tenths of the webview above 100 pixels.
 */
export function agentsRoomHeight(viewportHeight: number): number {
    return agentsStripIsLine(viewportHeight)
        ? AGENTS_LINE_PX
        : Math.min(AGENTS_ROOM_MAX_PX, Math.round(viewportHeight * AGENTS_ROOM_SHARE));
}

/** Whether the strip of a webview `viewportHeight` pixels high is a single line. */
export function agentsStripIsLine(viewportHeight: number): boolean {
    return viewportHeight < AGENTS_LINE_BELOW_PX;
}

/** How an agent stands, in a word or three: what the live region says of it. */
function agentState(agent: Pick<LiveAgentState, 'status' | 'pendingQuestions'>): string {
    if (agent.pendingQuestions > 0) {
        return 'asks a question';
    }
    return agent.status === 'running' ? 'streaming' : agent.status;
}

/**
 * What a button that opens an agent says to a screen reader: its name, how it
 * stands (failed and stopped in words, not only in colour) and, for a firing
 * that failed or was stopped, its error's first line.
 */
export function agentButtonLabel(agent: Pick<LiveAgentState, 'instance' | 'status' | 'pendingQuestions' | 'error'>): string {
    if (!agent.error || agent.pendingQuestions > 0) {
        return `${agent.instance}, ${agentState(agent)}: open in the chat`;
    }
    // An error that ends its own sentence (a full stop, an ellipsis, `!`, `?`, `:`) takes no other stop.
    const stop = /[.!?:\u2026]$/.test(agent.error) ? '' : '.';
    return `${agent.instance}, ${agentState(agent)}: ${agent.error}${stop} Open in the chat`;
}

/**
 * What the strip says to a screen reader (`aria-live`): how many agents, and
 * how each stands, in the order they started. It changes when an agent
 * starts, asks or is done, and with no token: a token changes neither.
 */
export function agentsSummary(agents: ReadonlyArray<Pick<LiveAgentState, 'instance' | 'status' | 'pendingQuestions'>>): string {
    const each = agents.map(a => `${a.instance} ${agentState(a)}`);
    return `${agents.length} running agent${agents.length === 1 ? '' : 's'}: ${each.join(', ')}`;
}

function openInChat(instance: string): void {
    window.dispatchEvent(new CustomEvent('dialogram.chat.showAgent', { detail: { instance } }));
}

/** Arrow keys move between the agents of the strip, whose row scrolls to the one reached (`focusInSight`: the page itself stays). */
function moveAmongAgents(event: KeyboardEvent): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
        return;
    }
    const target = event.currentTarget as HTMLElement;
    const all = Array.from(target.closest('.wf-running-agents-bar')?.querySelectorAll<HTMLElement>('.wf-rab-open') ?? []);
    const next = all[all.indexOf(target) + (event.key === 'ArrowRight' ? 1 : -1)];
    if (next) {
        event.preventDefault();
        focusInSight(next);
    }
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
    /** The run whose strip was hidden (its `runStartCount`): hidden until the next run starts. */
    private hiddenRun: number | undefined;

    postModelInitialization(): void {
        this.ensureHost();
        window.addEventListener('dialogram.runAgents.updated', () => this.scheduleRender());
        window.addEventListener('dialogram.chat.runView', (e) => {
            this.behindChat = Boolean((e as CustomEvent<{ visible?: boolean }>).detail?.visible);
            this.scheduleRender();
        });
        // The room, and whether the strip is a single line, follow the webview's height.
        window.addEventListener('resize', () => {
            if (this.docked && (agentsStripIsLine(window.innerHeight) !== this.host?.classList.contains('line'))) {
                this.scheduleRender();
            }
            this.dock(this.docked);
        });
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
            el.setAttribute('role', 'region');
            el.setAttribute('aria-label', 'Running agents');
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
        // In the order they started: a token moves no agent (getAgents puts the latest first).
        const agents = RunAgentStreamActionHandler.getAgentsInStartOrder();
        const active = RunAgentStreamActionHandler.isRunActive();
        // A run's agents, while it runs: once it ends they are read in the chat.
        const visible = !this.behindChat && active && agents.length > 0
            && this.hiddenRun !== RunAgentStreamActionHandler.runStartCount();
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
        const line = agentsStripIsLine(window.innerHeight);
        this.host.classList.toggle('line', line);
        render(this.template(agents, active, line), this.host);
        // The line's names, wider than the strip: a fade at the edge that holds more, and a vertical wheel scrolls them.
        const names = this.host.querySelector<HTMLElement>('.wf-rab-names');
        if (names) {
            watchOverflow(names, 'x');
        }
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

    /**
     * Hide the strip and give its room back, until the next run starts.
     * Nothing of the run changes: its agents, their questions and whether it
     * runs are the chat's to read as before.
     */
    private hide(): void {
        this.hiddenRun = RunAgentStreamActionHandler.runStartCount();
        this.scheduleRender();
    }

    private template(agents: LiveAgentState[], active: boolean, line: boolean): TemplateResult {
        return html`
            <div class="wf-rab-head">
                <span class="codicon codicon-broadcast" aria-hidden="true"></span>
                <span class="wf-rab-title">Running agents</span>
                <span class="wf-rab-count" aria-hidden="true">${agents.length || ''}</span>
                ${active ? html`<span class="wf-rab-live" aria-hidden="true">live</span>` : nothing}
                ${line
                    ? html`<span class="wf-rab-names" role="list" aria-label="Agents">
                          ${agents.map(a => html`<span role="listitem"><button
                              class="wf-rab-open wf-rab-name-btn ${a.status}"
                              title="Open ${a.instance} in the chat"
                              aria-label=${agentButtonLabel(a)}
                              @click=${() => openInChat(a.instance)}
                              @keydown=${moveAmongAgents}
                          >${a.instance}</button></span>`)}
                      </span>`
                    : nothing}
                <button
                    class="wf-rab-close"
                    title="Hide until the next run (the agents stay in the chat)"
                    aria-label="Hide running agents until the next run"
                    @click=${() => this.hide()}
                >
                    <span class="codicon codicon-close" aria-hidden="true"></span>
                </button>
            </div>
            <span class="wf-rab-sr" role="status" aria-live="polite">${agentsSummary(agents)}</span>
            ${line
                ? nothing
                : html`<div class="wf-rab-body" role="list" aria-label="Agents">${agents.map(a => this.card(a))}</div>`}
        `;
    }

    private card(a: LiveAgentState): TemplateResult {
        return html`
            <div class="wf-rab-card ${a.status}" role="listitem" @click=${() => openInChat(a.instance)}>
                <div class="wf-rab-card-head">
                    <span class="wf-rab-dot ${a.status}" aria-hidden="true"></span>
                    <button
                        class="wf-rab-open wf-rab-name"
                        title="Open ${a.instance} in the chat"
                        aria-label=${agentButtonLabel(a)}
                        @click=${(e: Event) => { e.stopPropagation(); openInChat(a.instance); }}
                        @keydown=${moveAmongAgents}
                    >${a.instance}</button>
                    ${a.toolCalls.length
                        ? html`<span class="wf-rab-tools" title=${a.toolCalls.join(', ')}>
                              <span class="codicon codicon-tools" aria-hidden="true"></span>${a.toolCalls.length}
                          </span>`
                        : nothing}
                    <span class="wf-rab-status">${a.status === 'running' ? 'streaming…' : a.status}</span>
                </div>
                ${a.error ? html`<div class="wf-rab-error" title=${a.error}>${a.error}</div>` : nothing}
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
