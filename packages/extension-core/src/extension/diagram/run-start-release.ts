/**
 * The start of a run releases the run an editor of its file asked for.
 *
 * An editor on a run the reader chose keeps asking for it: the host records
 * it as the editor's run, refreshes the editor with it, and patches the
 * file's requests with it for a moment after it was asked (the recent
 * memory). A run's own refreshes ask for it too (`runRefreshOptions`), while
 * the editor keeps it. The start of a run of the file, as the run's events
 * say it as it happens, releases that run in every editor whose document is
 * the file: the editor follows the run that started. A process that made no
 * run releases nothing, and its refreshes draw each editor on its own run.
 * An editor of another file keeps its run, whatever view it shows.
 */

/** What the host keeps of the run each editor asked for. */
export interface ChosenRunHolder {
    /** Release the run each editor of the document `sourceUri` asked for; the files those editors show. */
    releaseChosenRun(sourceUri: string): readonly string[];
    /** Forget the run the recent memory of `sourceUri` adds to its requests. */
    forgetRecentRun(sourceUri: string): void;
}

/**
 * The events that start a run: the run's own (`run.started`), and its
 * driver's word, at the end of a process whose stream never said its start
 * (a run that ends before its stream is found), that the process made a run
 * (`run.made`): a run the person starts takes the view once there is one. A
 * process that made no run (a resume the runtime refused, a program that
 * could not be run) says neither, and every editor keeps the run it showed.
 */
const RUN_STARTS = new Set<unknown>(['run.started', 'run.made']);

/** Whether a batch of a run's events has a run's start (`RUN_STARTS`). */
export function startsARun(events: readonly unknown[]): boolean {
    return events.some(event => typeof event === 'object' && event !== null && RUN_STARTS.has((event as { type?: unknown }).type));
}

/**
 * Release the run the editors of `sourceUri` asked for when `events`, a batch
 * of the file's run as it happens (never a replay of its history), start a
 * run. Returns whether they did.
 */
export function releaseChosenRunAtStart(sourceUri: string, events: readonly unknown[], holder: ChosenRunHolder): boolean {
    if (!startsARun(events)) {
        return false;
    }
    const shown = holder.releaseChosenRun(sourceUri);
    // The recent memory is kept by the file a request names: the document's,
    // and the file each released editor shows in place.
    for (const file of new Set([sourceUri, ...shown])) {
        holder.forgetRecentRun(file);
    }
    return true;
}

/**
 * The listener of a file's run events as they happen: it releases the run
 * the file's editors chose at a run's start (`releaseChosenRunAtStart`), then
 * sends the batch on (`send`), so that the run's first refresh asks for none.
 */
export function releasingAtRunStart(
    holder: ChosenRunHolder,
    send: (sourceUri: string, events: unknown[]) => void
): (sourceUri: string, events: unknown[]) => void {
    return (sourceUri, events) => {
        releaseChosenRunAtStart(sourceUri, events, holder);
        send(sourceUri, events);
    };
}

/** What an editor shows, as the host keeps it: the part a run's refresh asks for again. */
export interface RunRefreshView {
    shownSourceUri?: string;
    networkName?: string;
    navTrail?: string;
    runId?: string;
}

/**
 * The options of a run's own refresh of one editor of its file: the view the
 * editor shows (its file, workflow and trail, or the run would pull it back to
 * the root), and the run the reader chose there while the editor keeps it. A
 * run that is known released it (`releaseChosenRunAtStart`), so the refresh
 * draws the run; after a process that made no run the editor is drawn on the
 * run it showed before the press, each editor on its own.
 */
export function runRefreshOptions(
    view: RunRefreshView | undefined,
    sourceUri: string,
    kind: 'full' | 'agentContextOnly',
    networkName: string | undefined,
    queueTraceVisible: boolean
): Record<string, string | boolean> {
    return {
        sourceUri: view?.shownSourceUri ?? sourceUri,
        diagramType: 'cal-network-diagram',
        ...(kind === 'agentContextOnly' ? { agentContextOnly: true } : {}),
        queueTraceVisible,
        ...(view?.networkName
            ? { networkName: view.networkName }
            : (networkName ? { networkName } : {})),
        ...(view?.navTrail ? { 'wf:navTrail': view.navTrail } : {}),
        ...(view?.runId ? { 'wf:runId': view.runId } : {})
    };
}
