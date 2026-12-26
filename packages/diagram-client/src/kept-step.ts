/**
 * The step of the queue trace a navigation keeps.
 *
 * The stepper shows one step of a run's trace, and every view of the
 * editor's hierarchy is drawn from the same run. A step into a nested view,
 * or a crumb back out, asked for no step, and the server drew the run's last
 * one: the reader was at step 1 and was shown another moment of the run with
 * no word. A navigation within the hierarchy now asks for the step on screen,
 * and names the run it is a step of (`queueTraceStepRun`): the server draws
 * that step where the view shows the same run, and the last step of any
 * other, since a step of one run's trace says nothing of another's.
 *
 * Every way into a view of the same hierarchy keeps it, and the run the
 * reader chose (`keptRunOptions`): a double click on an instance, a crumb,
 * a row of the outline, Go to Error, a node's view (its synthesis, say). A
 * picker that changes the root asks for neither.
 *
 * The bar records the step drawn in the diagram's context
 * (`__calDiagramContext`) when it draws a model with the stepper shown, and
 * only then: with the trace hidden, a navigation asks for no step.
 */

/** The step on screen and the run it is a step of. */
export interface ShownStep {
    queueTraceStep: number;
    queueTraceStepRun: string;
}

function context(): Record<string, unknown> | undefined {
    const value = (globalThis as { __calDiagramContext?: unknown }).__calDiagramContext;
    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

/** The step the diagram shows, when the stepper is shown and the model names its run. */
export function shownStep(): ShownStep | undefined {
    const shown = context();
    const step = shown?.queueTraceStep;
    const run = shown?.queueTraceStepRun;
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 0 || typeof run !== 'string' || run.trim() === '') {
        return undefined;
    }
    return { queueTraceStep: step, queueTraceStepRun: run.trim() };
}

/** The options of a model request that keep the step on screen; none when no step is shown. */
export function keptStepOptions(): Partial<ShownStep> {
    return shownStep() ?? {};
}

/**
 * The options of a model request that keep the run the reader chose
 * (`wf:runId`): none where the latest run is shown, or the choice was
 * released by a run's start (`chosen-run.ts`).
 */
export function keptRunOptions(): { 'wf:runId'?: string } {
    const run = context()?.chosenRunId;
    return typeof run === 'string' && run.trim() !== '' ? { 'wf:runId': run.trim() } : {};
}
