import { codiconCSSClasses } from '@eclipse-glsp/sprotty';
import { VscodeUi } from './vscode-ui';
import { exportDiagram } from './svg-export-command';
import { SURFACE_MOUNTED_EVENT, mountedSurfaceHost } from './diagram-surface-host';
import { orderHeaderTools } from './palette-buttons';
import { commandId, feedbackEdgesVisibleStorageKey, offersRun, queueTraceVisibleStorageKey, runHeaderControls, runHeaderWords, showsPaletteButton } from './profile';
import { RUN_STOP_UPDATED_EVENT, runStopState } from './run-stop-state';
import { RUNNING_AGENTS_SHOWN_EVENT, runningAgentsPanel, runningAgentsPanelWords, toggleRunningAgentsPanel } from './running-agents-bar';

/** The run's agents panel's button: pressed while it is shown, dim while there is nothing to show. */
export function sayHowTheAgentsPanelStands(icon: HTMLElement): void {
    const state = runningAgentsPanel();
    const usable = state.available && !state.behindChat;
    icon.title = runningAgentsPanelWords(state);
    icon.setAttribute('aria-label', icon.title);
    icon.setAttribute('role', 'button');
    icon.setAttribute('aria-pressed', String(state.shown));
    icon.setAttribute('aria-disabled', String(!usable));
    icon.classList.toggle('clicked', state.shown);
    icon.classList.toggle('cal-agents-panel-unavailable', !usable);
}

/** The button that shows and hides the Running agents panel, after Stop. */
export function createAgentsPanelIcon(): HTMLElement {
    const icon = createHeaderIcon('broadcast');
    icon.classList.add('cal-show-running-agents');
    const press = (): void => {
        toggleRunningAgentsPanel();
        sayHowTheAgentsPanelStands(icon);
    };
    icon.onclick = press;
    icon.addEventListener('keydown', event => {
        if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
            event.preventDefault();
            press();
        }
    });
    const update = (): void => sayHowTheAgentsPanelStands(icon);
    window.addEventListener(RUNNING_AGENTS_SHOWN_EVENT, update);
    window.addEventListener('dialogram.runAgents.updated', update);
    update();
    return icon;
}

type DiagramContext = {
    sourceUri?: string;
    workflowName?: string;
    runtimeProfile?: string;
    queueTraceVisible?: boolean;
    /** The root of the editor's hierarchy: what runs (navigation-ui `rootOfStack`). */
    rootSourceUri?: string;
    rootWorkflowName?: string;
};

const QUEUE_TRACE_VISIBLE_STORAGE_KEY = queueTraceVisibleStorageKey();

function isQueueTraceVisible(): boolean {
    try {
        const raw = globalThis.localStorage?.getItem(QUEUE_TRACE_VISIBLE_STORAGE_KEY);
        return raw !== '0';
    } catch {
        return true;
    }
}

function setQueueTraceVisible(visible: boolean): void {
    try {
        globalThis.localStorage?.setItem(QUEUE_TRACE_VISIBLE_STORAGE_KEY, visible ? '1' : '0');
    } catch {
        // ignore
    }
    document.body.classList.toggle('workflow-queue-hidden', !visible);
}

const FEEDBACK_EDGES_VISIBLE_STORAGE_KEY = feedbackEdgesVisibleStorageKey();

/**
 * Whether feedback loops are drawn apart from the other connections.
 *
 * On unless the reader turned it off — the highlight exists because a loop is
 * the thing worth spotting, and a marker nobody switches on marks nothing.
 */
function isFeedbackEdgesVisible(): boolean {
    try {
        return globalThis.localStorage?.getItem(FEEDBACK_EDGES_VISIBLE_STORAGE_KEY) !== '0';
    } catch {
        return true;
    }
}

function setFeedbackEdgesVisible(visible: boolean): void {
    try {
        globalThis.localStorage?.setItem(FEEDBACK_EDGES_VISIBLE_STORAGE_KEY, visible ? '1' : '0');
    } catch {
        // ignore
    }
    // The whole toggle: the server has already marked the edges, so this is a
    // question about looking and never needs the host.
    document.body.classList.toggle('workflow-feedback-edges', visible);
}

function getDiagramContext(): DiagramContext | undefined {
    try {
        return (globalThis as any).__calDiagramContext as DiagramContext | undefined;
    } catch {
        return undefined;
    }
}

function createHeaderIcon(codiconId: string): HTMLElement {
    const icon = document.createElement('i');
    icon.classList.add(...codiconCSSClasses(codiconId));
    icon.tabIndex = 1;
    return icon;
}

async function exec(command: string, args: unknown[] = []): Promise<void> {
    const res: any = await VscodeUi.instance.executeCommand(command, args);
    // `told`: the command has told the person already (a failed run's own
    // message, with its buttons). One failure, one message.
    if (res && typeof res === 'object' && typeof res.error === 'string' && res.told !== true) {
        VscodeUi.instance.errorMessage(res.error);
    }
}

function patchHeaderTools(headerTools: HTMLElement): void {
    const offered = runHeaderControls();
    const words = runHeaderWords();
    // 1) Replace reset-viewport behavior: screen-normal -> fit + center
    const resetIcon = headerTools.querySelector(':scope > i.codicon.codicon-screen-normal, :scope > .palette-header-row > i.codicon.codicon-screen-normal') as HTMLElement | null;
    if (resetIcon) {
        resetIcon.title = 'Fit diagram into view (and center)';
        resetIcon.setAttribute('aria-label', resetIcon.title);
        resetIcon.onclick = () => {
            void (async () => {
                await exec(commandId('fitToScreen'));
                resetIcon.focus({ preventScroll: true });
            })();
        };
    }

    // 2) Add Run button as first header tool, when something runs the diagram.
    if (offered.run && !headerTools.querySelector('i.codicon.codicon-play.cal-run-workflow')) {
        const runIcon = createHeaderIcon('play');
        runIcon.classList.add('cal-run-workflow');
        runIcon.title = words.start;
        runIcon.setAttribute('aria-label', runIcon.title);
        runIcon.onclick = () => {
            void (async () => {
                const ctx = getDiagramContext();
                if (ctx?.sourceUri && ctx?.workflowName) {
                    // The root of the hierarchy runs, not the nested view on screen.
                    await exec(commandId('runWorkflow'), [{
                        ...ctx,
                        sourceUri: ctx.rootSourceUri ?? ctx.sourceUri,
                        workflowName: ctx.rootWorkflowName ?? ctx.workflowName
                    }]);
                } else {
                    // Fallback: host command uses active diagram tab.
                    await exec(commandId('runWorkflow'));
                }
                runIcon.focus({ preventScroll: true });
            })();
        };

        headerTools.insertBefore(runIcon, headerTools.firstChild);
    }

    // 3) Add Stop button to cancel an active workflow run, under the same condition.
    if (offered.stop && !headerTools.querySelector('i.codicon.codicon-debug-stop.cal-stop-workflow')) {
        const stopIcon = createHeaderIcon('debug-stop');
        stopIcon.classList.add('cal-stop-workflow');
        stopIcon.title = words.stop;
        stopIcon.setAttribute('aria-label', stopIcon.title);
        stopIcon.onclick = () => {
            void (async () => {
                await exec(commandId('stopWorkflow'));
                stopIcon.focus({ preventScroll: true });
            })();
        };

        headerTools.insertBefore(stopIcon, headerTools.firstChild);
        sayHowTheStopStands(stopIcon, words.stop);
        window.addEventListener(RUN_STOP_UPDATED_EVENT, () => sayHowTheStopStands(stopIcon, words.stop));
    }

    // 3b) The Running agents panel, shown and hidden at will, where the diagram runs.
    if (offered.run && !headerTools.querySelector('i.codicon.cal-show-running-agents')) {
        headerTools.insertBefore(createAgentsPanelIcon(), headerTools.firstChild);
    }

    // 4) Add queue visibility toggle icon: what a run puts on the edges, so only where something runs.
    if (offered.edgeToggle && !headerTools.querySelector('i.cal-toggle-queues')) {
        const queueIcon = createHeaderIcon('eye');
        queueIcon.classList.add('cal-toggle-queues');

        const applyIconState = (visible: boolean): void => {
            queueIcon.classList.toggle('codicon-eye', visible);
            queueIcon.classList.toggle('codicon-eye-closed', !visible);
            queueIcon.classList.toggle('cal-queue-hidden-icon', !visible);
            queueIcon.title = visible ? 'Hide what the run put on the edges (tokens, queue sizes)' : 'Show what the run put on the edges (tokens, queue sizes)';
            queueIcon.setAttribute('aria-label', queueIcon.title);
        };

        const initialVisible = isQueueTraceVisible();
        setQueueTraceVisible(initialVisible);
        applyIconState(initialVisible);
        const ctx = getDiagramContext();
        void exec(commandId('setQueueTraceVisible'), [{
            visible: initialVisible,
            sourceUri: ctx?.sourceUri,
            workflowName: ctx?.workflowName
        }]);

        queueIcon.onclick = () => {
            void (async () => {
                const visible = !isQueueTraceVisible();
                setQueueTraceVisible(visible);
                applyIconState(visible);

                const ctx = getDiagramContext();
                await exec(commandId('setQueueTraceVisible'), [{
                    visible,
                    sourceUri: ctx?.sourceUri,
                    workflowName: ctx?.workflowName
                }]);

                queueIcon.focus({ preventScroll: true });
            })();
        };

        headerTools.insertBefore(queueIcon, headerTools.firstChild);
    } else if (offersRun() && !offered.edgeToggle) {
        // A product that leaves the eye out: what it would hide is shown. A
        // reader who hid it while there was an eye has no other way back.
        setQueueTraceVisible(true);
        const ctx = getDiagramContext();
        void exec(commandId('setQueueTraceVisible'), [{ visible: true, sourceUri: ctx?.sourceUri, workflowName: ctx?.workflowName }]);
    }

    // 5) Add the feedback-loop highlight toggle.
    if (!showsPaletteButton('feedback')) {
        // As for the eye: a reader who turned the highlight off has no other way back.
        setFeedbackEdgesVisible(true);
    } else if (!headerTools.querySelector('i.cal-toggle-feedback-edges')) {
        const loopIcon = createHeaderIcon('debug-step-back');
        loopIcon.classList.add('cal-toggle-feedback-edges');

        const applyIconState = (visible: boolean): void => {
            loopIcon.classList.toggle('cal-feedback-hidden-icon', !visible);
            loopIcon.title = visible
                ? 'Hide the feedback-loop highlight'
                : 'Highlight the connections that run back on a feedback loop';
            loopIcon.setAttribute('aria-label', loopIcon.title);
            loopIcon.setAttribute('aria-pressed', String(visible));
        };

        const initialVisible = isFeedbackEdgesVisible();
        setFeedbackEdgesVisible(initialVisible);
        applyIconState(initialVisible);

        loopIcon.onclick = () => {
            const visible = !isFeedbackEdgesVisible();
            setFeedbackEdgesVisible(visible);
            applyIconState(visible);
            loopIcon.focus({ preventScroll: true });
        };

        headerTools.insertBefore(loopIcon, headerTools.firstChild);
    }

    // 5b) Export the rendered diagram as an SVG file (svg-export.ts), or a
    // mounted surface's image as a PNG (svg-export-command.ts).
    if (showsPaletteButton('export')) {
        addExportButton(headerTools);
    }

    // 6) Normalize icon order + visual grouping separators.
    orderHeaderTools(headerTools);
}

/**
 * Stop as the stop of the run stands: its own words, or, while a run stopped
 * by stages is stopping, what its next press does (run-stop-state.ts).
 */
function sayHowTheStopStands(stopIcon: HTMLElement, stopWords: string): void {
    const { stopping, next } = runStopState();
    const said = stopping ? `${next ?? stopWords} (the run is stopping)` : stopWords;
    stopIcon.classList.toggle('cal-stop-workflow-stopping', stopping);
    if (stopIcon.title !== said) {
        stopIcon.title = said;
        stopIcon.setAttribute('aria-label', said);
    }
}

function addExportButton(headerTools: HTMLElement): void {
    let exportIcon = headerTools.querySelector('i.codicon.codicon-export.cal-export-svg') as HTMLElement | null;
    if (!exportIcon) {
        const icon = createHeaderIcon('export');
        icon.classList.add('cal-export-svg');
        icon.onclick = () => {
            void exportDiagram(undefined, icon);
            icon.focus({ preventScroll: true });
        };
        headerTools.appendChild(icon);
        exportIcon = icon;
        // A surface mounts after the palette is drawn: the tooltip says what the export is then.
        document.addEventListener(SURFACE_MOUNTED_EVENT, () => sayWhatOf(icon));
    }
    // Said again before the tooltip shows, in case.
    const icon = exportIcon;
    const sayWhat = () => sayWhatOf(icon);
    sayWhat();
    icon.onmouseenter = sayWhat;
    icon.onfocus = sayWhat;
}

/** The export button's tooltip: a mounted surface's image is a PNG, the diagram an SVG. */
function sayWhatOf(icon: HTMLElement): void {
    const title = mountedSurfaceHost()?.exportsImage() ? 'Export diagram as PNG' : 'Export diagram as SVG';
    if (icon.title !== title) {
        icon.title = title;
        icon.setAttribute('aria-label', title);
    }
}

export function installToolPaletteHeaderControls(): void {
    const tryPatch = (): boolean => {
        const headerTools = document.querySelector('.tool-palette .palette-header .header-tools') as HTMLElement | null;
        if (!headerTools) {
            return false;
        }
        patchHeaderTools(headerTools);
        return true;
    };

    if (tryPatch()) {
        return;
    }

    const observer = new MutationObserver(() => {
        if (tryPatch()) {
            observer.disconnect();
        }
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
}
