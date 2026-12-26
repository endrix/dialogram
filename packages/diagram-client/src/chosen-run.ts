/**
 * The run the reader chose for the editor, and its release when a run starts.
 *
 * The server says when the run a view shows is the one asked for
 * (`wf:selectedRunChosen`), and the bar carries that run with each navigation
 * so that the editor stays on it. A run started in the editor releases it:
 * the editor follows the run that started (the host releases the run it
 * keeps for the editor at the same start). A model drawn after the release
 * says again whether a run is chosen.
 *
 * The bar reads the chosen run when a crumb or a picker is used, not when it
 * was drawn: `chosenRunOf` gives it only when no release came after the model
 * that named it.
 */

let releases = 0;

/** How many times the chosen run was released: a model drawn now records it. */
export function chosenRunReleases(): number {
    return releases;
}

/**
 * Release the chosen run: navigations carry it no more until a model names a
 * chosen run again; the run on screen (`selectedRunId`) is kept.
 */
export function releaseChosenRun(): void {
    releases += 1;
    const context = (globalThis as { __calDiagramContext?: Record<string, unknown> }).__calDiagramContext;
    if (context && typeof context === 'object') {
        delete context.chosenRunId;
    }
}

/**
 * The chosen run of a model the bar drew: `chosenRunId`, when no release came
 * after the model (`releasesAtDraw`, `chosenRunReleases()` when it was drawn).
 * A model whose drawing did not record it is taken as drawn now.
 */
export function chosenRunOf(drawn: { chosenRunId?: string; releasesAtDraw?: number }): string | undefined {
    return (drawn.releasesAtDraw ?? releases) === releases ? drawn.chosenRunId : undefined;
}
