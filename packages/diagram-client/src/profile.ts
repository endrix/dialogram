import type { AcpConnectorInfo, DiagramClientBehavior, DiagramCommandIds, DiagramOperationKinds } from '@dialogram/shared';

export type { AcpConnectorInfo, DiagramClientBehavior };

type DiagramIdentifier = {
    commandIds?: Partial<DiagramCommandIds>;
    operationKinds?: Partial<DiagramOperationKinds>;
    settingsNamespace?: string;
    clientBehavior?: DiagramClientBehavior;
};

/** The commands the webview itself runs; the rest the host registers for its own menus. */
export type DiagramCommandKey = 'fitToScreen' | 'runWorkflow' | 'stopWorkflow' | 'setQueueTraceVisible' | 'setAgentToolConfig' | 'getAgentToolConfig';
export type DiagramOperationKey = keyof Required<DiagramOperationKinds>;

const DEFAULT_COMMAND_IDS: Record<DiagramCommandKey, string> = {
    fitToScreen: 'dialogram.glsp.fitToScreen',
    runWorkflow: 'dialogram.glsp.runWorkflow',
    stopWorkflow: 'dialogram.glsp.stopWorkflow',
    setQueueTraceVisible: 'dialogram.glsp.setQueueTraceVisible',
    setAgentToolConfig: 'dialogram.glsp.setAgentToolConfig',
    getAgentToolConfig: 'dialogram.glsp.getAgentToolConfig'
};

function getDiagramIdentifier(): DiagramIdentifier {
    const raw = (globalThis as any)?.diagramIdentifier;
    if (!raw || typeof raw !== 'object') {
        return {};
    }
    return raw as DiagramIdentifier;
}

export function commandId(key: DiagramCommandKey): string {
    const configured = getDiagramIdentifier().commandIds?.[key];
    if (typeof configured === 'string' && configured.trim() !== '') {
        return configured;
    }
    return DEFAULT_COMMAND_IDS[key];
}

export function operationKind(key: DiagramOperationKey): string | undefined {
    const configured = getDiagramIdentifier().operationKinds?.[key];
    if (typeof configured === 'string' && configured.trim() !== '') {
        return configured;
    }
    return undefined;
}

export function settingsNamespace(): string {
    const configured = getDiagramIdentifier().settingsNamespace;
    if (typeof configured === 'string' && configured.trim() !== '') {
        return configured;
    }
    return 'dialogram';
}

export function queueTraceVisibleStorageKey(): string {
    return `${settingsNamespace()}.queueTraceVisible`;
}

/**
 * Where the feedback-loop highlight remembers its state.
 *
 * Namespaced like the queue key, so each profile keeps its own answer rather
 * than one product's choice following the reader into another.
 */
export function feedbackEdgesVisibleStorageKey(): string {
    return `${settingsNamespace()}.feedbackEdgesVisible`;
}

/**
 * Neutral, host-supplied client behavior flags. The webview consults these
 * instead of comparing a product-identity string to a literal. Returns an empty
 * object when nothing was injected (dev/standalone), which reads as all flags off.
 */
export function clientBehavior(): DiagramClientBehavior {
    const configured = getDiagramIdentifier().clientBehavior;
    return configured && typeof configured === 'object' ? configured : {};
}

let warnedFitMaxZoom = false;

/**
 * The largest zoom a fit naming none takes (`clientBehavior.fitMaxZoom`), when
 * the profile sets a valid one. One that is not a positive, finite number is
 * ignored, with a warning the first time.
 */
export function fitMaxZoom(warn: (message: string) => void = message => console.warn(message)): number | undefined {
    const cap: unknown = clientBehavior().fitMaxZoom;
    if (cap === undefined) {
        return undefined;
    }
    if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) {
        return cap;
    }
    if (!warnedFitMaxZoom) {
        warnedFitMaxZoom = true;
        warn(`[dialogram] clientBehavior.fitMaxZoom ${typeof cap === 'string' ? JSON.stringify(cap) : String(cap)} ignored: it must be a positive, finite zoom`);
    }
    return undefined;
}

/**
 * Whether the diagram offers what drives a run: Run, Stop, the toggle for what
 * a run puts on the edges, and the agent-tool switches the run driver serves.
 * Yes unless the host says no run driver is behind it; a webview the host did
 * not describe (dev, standalone) keeps them, as before.
 */
export function offersRun(): boolean {
    return clientBehavior().runDriver !== false;
}

/** A button of the palette's header the product may leave out (`clientBehavior.paletteButtons`). */
export type StockPaletteButton = keyof NonNullable<DiagramClientBehavior['paletteButtons']>;

const STOCK_PALETTE_BUTTONS = Object.keys({
    run: true, stop: true, feedback: true, fit: true, export: true, find: true,
    select: true, eraser: true, marquee: true, validate: true, grid: true, debug: true
} satisfies Record<StockPaletteButton, true>);

const warnedPaletteButtons = new Set<string>();

/**
 * Whether the palette's header has one of the platform's buttons: yes, unless
 * the product leaves it out. A name in the product's choice that is none of
 * them is ignored, with a warning the first time.
 */
export function showsPaletteButton(name: StockPaletteButton, warn: (message: string) => void = message => console.warn(message)): boolean {
    const said: unknown = clientBehavior().paletteButtons;
    if (!said || typeof said !== 'object') {
        return true;
    }
    for (const other of Object.keys(said)) {
        if (!STOCK_PALETTE_BUTTONS.includes(other) && !warnedPaletteButtons.has(other)) {
            warnedPaletteButtons.add(other);
            warn(`[dialogram] clientBehavior.paletteButtons ${JSON.stringify(other)} ignored: the palette's header has no such button, but ${STOCK_PALETTE_BUTTONS.join(', ')}`);
        }
    }
    return (said as Record<string, unknown>)[name] !== false;
}

/** The run controls the palette header adds, by {@link offersRun}, less those the product leaves out. */
export function runHeaderControls(): { run: boolean; stop: boolean; edgeToggle: boolean } {
    const runs = offersRun();
    return {
        run: runs && showsPaletteButton('run'),
        stop: runs && showsPaletteButton('stop'),
        edgeToggle: runs && clientBehavior().run?.edgeToggle !== false
    };
}

/** What the Run and Stop icons say: the product's words (`clientBehavior.run`), else the platform's. */
export function runHeaderWords(): { start: string; stop: string } {
    const words = clientBehavior().run;
    const or = (word: unknown, stock: string): string => (typeof word === 'string' && word.trim() !== '' ? word : stock);
    return { start: or(words?.start, 'Run workflow'), stop: or(words?.stop, 'Stop workflow run') };
}

/**
 * The host resolves part of the behavior after the webview is up (what depends
 * on the machine or the workspace, e.g. the ACP connectors the runtime knows)
 * and posts it as `dialogram.clientBehavior.merge`; it is folded into the
 * injected identifier so every later {@link clientBehavior} call sees it.
 */
export function mergeClientBehavior(extras: Partial<DiagramClientBehavior>): void {
    const g = globalThis as any;
    if (!g.diagramIdentifier || typeof g.diagramIdentifier !== 'object') {
        g.diagramIdentifier = {};
    }
    g.diagramIdentifier.clientBehavior = { ...(g.diagramIdentifier.clientBehavior ?? {}), ...extras };
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('message', (event: MessageEvent) => {
        const data = event.data as { type?: string; payload?: unknown } | undefined;
        if (data?.type === 'dialogram.clientBehavior.merge' && data.payload && typeof data.payload === 'object') {
            mergeClientBehavior(data.payload as Partial<DiagramClientBehavior>);
        }
    });
}
