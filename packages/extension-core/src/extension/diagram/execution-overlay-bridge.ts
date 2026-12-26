/**
 * Bridge that forwards execution-overlay stream events from the neutral
 * {@link ExecutionOverlayRegistry} to the owning diagram webview.
 *
 * ROOT-CAUSE NOTE (live-smoke fix): this MUST use the connector's UNGATED
 * `sendMessageToClient`, NOT `dispatchAction`. `dispatchAction` only forwards an
 * action to the webview when the action's `kind` is present in the client's
 * advertised `clientActions` handshake list; `EXECUTION_OVERLAY_ACTION_KIND` is a
 * client-only custom kind that is not reliably advertised there, so
 * `dispatchAction` SILENTLY DROPS every batch (client is found → no warning). This
 * is the exact reason the neighbouring `showGrid` toggle sends via
 * `sendMessageToClient`. See docs/edit-backend-contract notes and the
 * smoke-events-debug report.
 */
import type { ActionMessage } from '@eclipse-glsp/protocol';
import { EXECUTION_OVERLAY_ACTION_KIND, type ExecutionNodeState, type ExecutionOverlayActionPayload } from '@dialogram/shared';

/**
 * Minimal connector seam the bridge depends on: the direct-to-webview send that
 * bypasses the `clientActions` gate (structurally a subset of
 * `GlspVscodeConnector`).
 */
export interface ExecutionOverlayWebviewSink {
    sendMessageToClient(clientId: string, message: ActionMessage): void;
}

/**
 * Forward one batch of opaque stream events to the webview owning `sourceUri`;
 * `options.replay` marks a batch of the run's history sent again (a diagram
 * that opens), which the client does not take for a run that starts now.
 *
 * @returns `true` if the batch was sent, `false` if it was dropped because no
 *   diagram is open for `sourceUri` (lossless: the SSE run stream replays full
 *   history on every (re)connect).
 */
export function forwardExecutionOverlayEvents(
    connector: ExecutionOverlayWebviewSink,
    clientId: string | undefined,
    sourceUri: string,
    events: unknown[],
    onDrop?: (reason: string) => void,
    options: { replay?: boolean } = {}
): boolean {
    if (!clientId) {
        onDrop?.(`[wf-lang [run-stream] drop: no open diagram for ${sourceUri}; history replays on reconnect`);
        return false;
    }
    const action: ExecutionOverlayActionPayload = {
        kind: EXECUTION_OVERLAY_ACTION_KIND,
        sourceUri,
        events,
        // The run's history sent again to a diagram that opens: no new run.
        ...(options.replay === true ? { replay: true } : {})
    };
    // Client-only kind → direct send (see ROOT-CAUSE NOTE above).
    const message: ActionMessage = { clientId, action: action as unknown as ActionMessage['action'] };
    connector.sendMessageToClient(clientId, message);
    // Permanent, ungated bisection log (deliverable, not debug residue): pairs with
    // the client-side `[wf-lang overlay] received …` log so a live run instantly
    // shows whether a batch left the host and whether it arrived in the webview.
    // eslint-disable-next-line no-console
    console.log(`[wf-lang overlay] sent ${events.length} events for ${sourceUri} (client ${clientId})`);
    return true;
}

/**
 * Forward one batch of a run's events to each diagram of `clientIds` (none:
 * the drop is said once). `origin` `replay` is the run's history sent again
 * to a diagram that opens, marked so (`replay`); `live`, events of now.
 */
export function forwardOverlayBatch(
    connector: ExecutionOverlayWebviewSink,
    clientIds: readonly string[],
    sourceUri: string,
    events: unknown[],
    origin: 'live' | 'replay'
): void {
    for (const clientId of clientIds.length > 0 ? clientIds : [undefined]) {
        forwardExecutionOverlayEvents(connector, clientId, sourceUri, events, reason => {
            // UNGATED on purpose: a dropped batch (no diagram registered yet for the
            // source URI when the batch is emitted) is the one place a run's events
            // can vanish silently. Keep it visible so the next live run bisects.
            // eslint-disable-next-line no-console
            console.warn(reason);
        }, { replay: origin === 'replay' });
    }
}

/**
 * Send the node states the diagram of `sourceUri` shows to the webview owning
 * it: the whole set, so an empty list takes them all off.
 *
 * The same envelope and the same ungated transport as the events (see the
 * ROOT-CAUSE NOTE above), with `states` in place of `events`. Nothing is lost
 * when no diagram is open: the registry keeps the states, and the host sends
 * them again when one registers for the source.
 *
 * @returns `true` if the states were sent, `false` if no diagram is open for `sourceUri`.
 */
export function forwardExecutionOverlayStates(
    connector: ExecutionOverlayWebviewSink,
    clientId: string | undefined,
    sourceUri: string,
    states: readonly ExecutionNodeState[]
): boolean {
    if (!clientId) {
        return false;
    }
    const action: ExecutionOverlayActionPayload = {
        kind: EXECUTION_OVERLAY_ACTION_KIND,
        sourceUri,
        states: [...states]
    };
    const message: ActionMessage = { clientId, action: action as unknown as ActionMessage['action'] };
    connector.sendMessageToClient(clientId, message);
    return true;
}
