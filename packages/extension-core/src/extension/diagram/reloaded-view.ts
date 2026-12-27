/**
 * The model request of a diagram whose webview was loaded again: the view its
 * editor showed, which the host holds (`DiagramViewRecord`), asked for in
 * place of the client's default view.
 */
import type { DiagramViewRecord } from './diagram-editor-provider';

/** The request option that carries a view's crumbs (`wf:navTrail`). */
const NAV_TRAIL_ARG = 'wf:navTrail';
/** The request option that names the run a view draws. */
const RUN_ID_ARG = 'wf:runId';

/**
 * A model request's options with the view `view` records in place of what it
 * asks: the file shown, the graph, the crumbs and the run, each where the
 * record has it. What the request asks of a view (`networkName`, the trail,
 * the run, the file) is replaced; every other option is kept.
 */
export function requestOfView(options: unknown, view: DiagramViewRecord): Record<string, unknown> {
    const asked = { ...((options ?? {}) as Record<string, unknown>) };
    if (view.shownSourceUri) {
        asked.sourceUri = view.shownSourceUri;
    }
    if (view.networkName) {
        asked.networkName = view.networkName;
    }
    if (view.navTrail) {
        asked[NAV_TRAIL_ARG] = view.navTrail;
    }
    if (view.runId) {
        asked[RUN_ID_ARG] = view.runId;
    }
    return asked;
}
