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
 */
import { IDiagramStartup } from '@eclipse-glsp/client';
import { injectable } from 'inversify';
import { html, render, nothing, type TemplateResult } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { formatAgentOutputs } from './agent-outputs';
import { renderMarkdownSafe } from './markdown';
import { RunAgentStreamActionHandler, type LiveAgentState } from './editing-action-handlers';
import { FLOATING_PANELS_MOVED } from './floating-panels';
import { AGENT_STATUS_TICK_EVENT, shownStatusWords } from './agent-status-text';

/** The bar's width when nothing is in its way (the stylesheet's). */
const BAR_WIDTH_PX = 340;
/** Narrower than this, the bar does not move aside: it would show too little. */
const BAR_MIN_WIDTH_PX = 240;
const BAR_GAP_PX = 12;

/**
 * Where the bar goes, given the open panels that float in the same corner
 * (the outlines beside the button lane, bottom right): left of the leftmost,
 * as wide as the room there allows. `undefined` keeps the stylesheet's place,
 * beside the button lane: no panel is open, or the room left of them is too
 * narrow, and then the outlines cover it until they close (the bar stays under
 * the floating panels, tooltips and the canvas's issue overlay).
 */
export function agentsBarPlacement(
    openPanels: ReadonlyArray<{ left: number; width: number }>,
    viewportWidth: number,
    canvasLeft = 0
): { right: number; width: number } | undefined {
    const shown = openPanels.filter(panel => panel.width > 0);
    if (shown.length === 0) {
        return undefined;
    }
    const leftmost = Math.min(...shown.map(panel => panel.left));
    const right = Math.round(viewportWidth - leftmost + BAR_GAP_PX);
    const room = Math.floor(leftmost - BAR_GAP_PX - canvasLeft - BAR_GAP_PX);
    if (room < BAR_MIN_WIDTH_PX) {
        return undefined;
    }
    return { right, width: Math.min(BAR_WIDTH_PX, room) };
}

/** Fired when the panel is shown or hidden, or when it can be: the palette's button and the menu's entry read {@link runningAgentsPanel}. */
export const RUNNING_AGENTS_SHOWN_EVENT = 'dialogram.runAgents.shown';

/**
 * Whether the panel is shown, and whether it can be: what the panel, the
 * palette's button and the context menu's entry all read. The panel has
 * something to show while a run is active or its agents are kept; the reader
 * hides it (its Hide, the button, the menu) and shows it again, and a run
 * that starts shows it again. The chat, while it shows the run, is the one
 * place for it.
 */
const panelState = { hiddenByReader: false, behindChat: false, wasActive: false };

export interface RunningAgentsPanelState {
    /** A run is active, or its agents are kept: there is something to show. */
    readonly available: boolean;
    /** The chat shows the run's agents: the panel stays hidden. */
    readonly behindChat: boolean;
    /** The panel is on screen. */
    readonly shown: boolean;
}

export function runningAgentsPanel(): RunningAgentsPanelState {
    const active = RunAgentStreamActionHandler.isRunActive();
    if (active && !panelState.wasActive) {
        // A run that starts is shown, whatever the last one was left as.
        panelState.hiddenByReader = false;
    }
    panelState.wasActive = active;
    const available = active || RunAgentStreamActionHandler.getAgents().length > 0;
    return { available, behindChat: panelState.behindChat, shown: available && !panelState.behindChat && !panelState.hiddenByReader };
}

/** Shows the panel, or hides it: the palette's button and the menu's entry. Nothing while there is nothing to show or the chat shows the run. */
export function toggleRunningAgentsPanel(show?: boolean): void {
    const now = runningAgentsPanel();
    if (!now.available || now.behindChat) {
        return;
    }
    panelState.hiddenByReader = !(show ?? !now.shown);
    window.dispatchEvent(new CustomEvent(RUNNING_AGENTS_SHOWN_EVENT));
}

/** The words of the button and of the menu's entry for the panel as it is. */
export function runningAgentsPanelWords(state: RunningAgentsPanelState): string {
    if (state.behindChat) {
        return 'Running agents: shown in the chat';
    }
    if (!state.available) {
        return 'Running agents: no run to show';
    }
    return state.shown ? 'Hide Running Agents' : 'Show Running Agents';
}

/** Back to its start: for tests. */
export function resetRunningAgentsPanel(): void {
    panelState.hiddenByReader = false;
    panelState.behindChat = false;
    panelState.wasActive = false;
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

    postModelInitialization(): void {
        this.ensureHost();
        window.addEventListener('dialogram.runAgents.updated', () => this.scheduleRender());
        window.addEventListener(AGENT_STATUS_TICK_EVENT, () => this.countOn());
        window.addEventListener('dialogram.chat.runView', (e) => {
            // The chat panel shows a running agent: one place for the run, not two.
            panelState.behindChat = Boolean((e as CustomEvent<{ visible?: boolean }>).detail?.visible);
            window.dispatchEvent(new CustomEvent(RUNNING_AGENTS_SHOWN_EVENT));
        });
        window.addEventListener(RUNNING_AGENTS_SHOWN_EVENT, () => this.scheduleRender());
        // The outlines open in the same corner: keep clear of them.
        window.addEventListener(FLOATING_PANELS_MOVED, () => this.placeBesidePanels());
        window.addEventListener('resize', () => this.placeBesidePanels());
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
        const visible = runningAgentsPanel().shown;
        // eslint-disable-next-line no-console
        console.log(`[wf-lang overlay] RunningAgentsBar render: agents=${agents.length} active=${active} visible=${visible}`);
        this.host.classList.toggle('hidden', !visible);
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
        this.placeBesidePanels();
        // Keep each streaming card pinned to the latest text.
        for (const box of Array.from(this.host.querySelectorAll<HTMLElement>('.wf-rab-text.stream'))) {
            box.scrollTop = box.scrollHeight;
        }
    }

    /** The times counted, and nothing else: no card is scrolled for them. */
    private countOn(): void {
        if (this.host && runningAgentsPanel().shown) {
            render(this.template(RunAgentStreamActionHandler.getAgents(), RunAgentStreamActionHandler.isRunActive()), this.host);
        }
    }

    /** Beside the open outlines, not under them. */
    private placeBesidePanels(): void {
        const host = this.host;
        if (!host || host.classList.contains('hidden')) {
            return;
        }
        const open = Array.from(document.querySelectorAll<HTMLElement>('.workflow-hierarchy-outline'))
            .filter(panel => !panel.hidden)
            .map(panel => panel.getBoundingClientRect());
        // The canvas, not the window: a docked property panel takes part of the window.
        const canvas = document.querySelector<HTMLElement>('.sprotty-container')?.getBoundingClientRect();
        const place = agentsBarPlacement(open, window.innerWidth, canvas && canvas.width > 0 ? canvas.left : 0);
        host.style.right = place ? `${place.right}px` : '';
        host.style.width = place ? `${place.width}px` : '';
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
                    title="Hide (shown again by a new run, or by Show Running Agents)"
                    aria-label="Hide running agents"
                    @click=${() => toggleRunningAgentsPanel(false)}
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
        const words = shownStatusWords(a);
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
                    ${words !== undefined
                        ? html`<span class="wf-rab-status said" title=${words}>${words}</span>`
                        : html`<span class="wf-rab-status">${a.status === 'running' ? 'streaming…' : a.status}</span>`}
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
