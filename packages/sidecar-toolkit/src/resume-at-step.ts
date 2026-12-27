import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { PRODUCT_LINE_MAX, oneLine } from '@dialogram/shared';

/** Which step of a run to resume at: one the stepper shows, or the step before a node's last firing. */
export interface ResumeRequest {
    /** A step of the run's queue trace, as the stepper numbers it (1 is the first; 0 starts over). */
    atStep?: number;
    /** A node: resume at the step before its last firing, so that firing happens again. */
    actor?: string;
    /** The run's last completed step: where it stopped, every firing before replayed. */
    atLastStep?: boolean;
}

/**
 * Why a run's queue trace gives no step at all: there is no trace
 * (`no-trace`), the trace has no step (`no-step`), or the trace cannot be
 * read (`unreadable`: not JSON, cut short, empty, a folder, JSON that is not
 * an object with a list of steps, or a step that is not an object), which may
 * hold steps all the same. A product asked how such a run is resumed
 * (`cliResumeHow`) is given it.
 */
export type NoStepReason = 'no-trace' | 'no-step' | 'unreadable';

/**
 * A step to resume at, or why there is none. `noStep` marks a run whose
 * queue trace gives no step at all, and says why. Such a run may still be
 * resumed where its product says how (`productResumeHow`).
 */
export type ResumeStep = { step: number } | { error: string; noStep?: NoStepReason };

/** Whether `value` is an object that is not a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The step a resume of the run in `runDir` starts from.
 *
 * Read from the run's queue trace, the same file the stepper reads, so the
 * numbers agree with what the person sees. A trace whose steps carry no
 * journal position was written by a runtime that cannot replay one, and is
 * refused here rather than by the runtime after a process start.
 */
export async function resumeStepFor(runDir: string, request: ResumeRequest): Promise<ResumeStep> {
    let text: string;
    try {
        text = await fs.readFile(path.join(runDir, 'run.wf-queues.json'), 'utf-8');
    } catch (error) {
        // A trace that is there but cannot be read as a file (a folder in its place) may hold steps.
        return (error as NodeJS.ErrnoException)?.code === 'ENOENT' || (error as NodeJS.ErrnoException)?.code === 'ENOTDIR'
            ? { error: `The run in ${runDir} has no queue trace to resume from.`, noStep: 'no-trace' }
            : unreadable(runDir);
    }
    let steps: Array<{ step?: number; actorInstanceName?: string; journalSeq?: number }>;
    try {
        const trace: unknown = JSON.parse(text);
        if (!isRecord(trace) || !Array.isArray(trace.steps) || !trace.steps.every(isRecord)) {
            return unreadable(runDir);
        }
        steps = trace.steps;
    } catch {
        return unreadable(runDir);
    }
    if (steps.length === 0) {
        return { error: `The run in ${runDir} completed no step to resume from.`, noStep: 'no-step' };
    }
    if (!steps.every(step => typeof step.journalSeq === 'number')) {
        return { error: `The run in ${runDir} was made by a runtime that cannot resume at a step.` };
    }

    if (request.atLastStep) {
        return { step: steps.length };
    }

    if (request.actor !== undefined) {
        // The last step at which it fired; resuming at the step before runs it again.
        for (let i = steps.length - 1; i >= 0; i--) {
            if (steps[i].actorInstanceName === request.actor) {
                return { step: i };
            }
        }
        return { error: `${request.actor} did not fire in the run in ${runDir}.` };
    }

    const step = request.atStep;
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 0 || step > steps.length) {
        return { error: `The run in ${runDir} has no step ${String(step)}; its steps are 1 to ${steps.length}.` };
    }
    return { step };
}

/** A queue trace that cannot be read. */
function unreadable(runDir: string): ResumeStep {
    return { error: `The run in ${runDir} has a queue trace that cannot be read.`, noStep: 'unreadable' };
}

export { PRODUCT_LINE_MAX, oneLine };

/**
 * What the platform asks a product about a resume of a run (`cliResumeHow`):
 * the step it read from the run's queue trace (`step`: the trace's last step
 * for a resume where the run ended, the stepper's step, or the step before a
 * node's last firing for "Rerun from Here"), or, for a resume where the run
 * ended whose trace gives no step, why it gives none (`noStep`).
 *
 * `chosen` is `true` where the person chose the step (the stepper's, "Rerun
 * from Here"), whatever step it is, the trace's last included, and absent
 * where the platform took the trace's last step for a resume where the run
 * ended: a product that tells running a run again at a step from going on
 * where it ended reads it.
 */
export type ResumeQuestion = { step: number; chosen?: true } | { noStep: NoStepReason };

/**
 * A product's answer to how a run is resumed (`cliResumeHow`), one of four,
 * each with one line for the person if the product gives one:
 *
 * - `at-step`: at `step`, a whole number from 0 to the step asked about
 *   (never later): the runtime replays the firings up to it and runs the
 *   rest. Only for a question with a step.
 * - `from-start`: from its start; the product's tool is given step 0.
 * - `by-tool`: by the product's tool, as it resumes the run, with no step the
 *   platform names: it says no word of its own about where the run restarts
 *   or what is replayed, and the product's line says it.
 * - `none`: not at all: no Resume is offered, and the line, if any, says why.
 */
export type ResumeAnswer =
    | { resume: 'at-step'; step: number; line?: string }
    | { resume: 'from-start'; line?: string }
    | { resume: 'by-tool'; line?: string }
    | { resume: 'none'; line?: string };

/** The four ways of an answer. */
export type ResumeWay = ResumeAnswer['resume'];

/**
 * An answer as the platform takes it. `own` where the product gave none the
 * platform takes (no field, nothing, a throw, a promise, a malformed answer):
 * the platform's own rule from the trace then stands, as without the field: a
 * run with a step is resumed at that step, one without is not resumed.
 */
export type ResumeHow = ResumeAnswer & { own?: true };

/** The platform's own rule: at the step the trace gives, or not at all. */
function ownRule(question: ResumeQuestion): ResumeHow {
    return 'step' in question ? { resume: 'at-step', step: question.step, own: true } : { resume: 'none', own: true };
}

/**
 * How the run in `runDir` is resumed, as its product (`ask`) answers
 * `question` (`ResumeAnswer`), read each field once: the line made one line
 * (`oneLine`; a line that is then spaces alone is no line), a step of -0
 * read as 0. No product, no answer, a thenable (refused, and a rejection of
 * it handled), a throw anywhere in the call or in the reading, a way that is
 * not one of the four, an `at-step` without a whole step from 0 to the step
 * asked about or for a question with no step, or a `line` that is not text:
 * the platform's own rule (`own`), and nothing fails. The product is given a
 * question of its own, so that what it does to it changes nothing here.
 */
export function productResumeHow(
    runDir: string,
    question: ResumeQuestion,
    ask: ((runDir: string, question: ResumeQuestion) => unknown) | undefined
): ResumeHow {
    if (!ask) {
        return ownRule(question);
    }
    try {
        const given: ResumeQuestion = 'step' in question
            ? { step: question.step, ...(question.chosen === true ? { chosen: true as const } : {}) }
            : { noStep: question.noStep };
        return readHow(ask(runDir, given), question) ?? ownRule(question);
    } catch {
        return ownRule(question);
    }
}

/** The answer read, each field once; undefined where it is none the platform takes. It may throw. */
function readHow(answer: unknown, question: ResumeQuestion): ResumeHow | undefined {
    if (!answer || typeof answer !== 'object') {
        return undefined;
    }
    const then = (answer as { then?: unknown }).then;
    if (typeof then === 'function') {
        // A promise is no answer: the notice is shown, or the run started,
        // now. Its rejection is handled, so that the host logs no unhandled one.
        then.call(answer, undefined, () => undefined);
        return undefined;
    }
    const { resume, step, line } = answer as { resume?: unknown; step?: unknown; line?: unknown };
    if (line !== undefined && typeof line !== 'string') {
        return undefined;
    }
    const said = typeof line === 'string' ? oneLine(line) : undefined;
    const withLine = said !== undefined ? { line: said } : {};
    switch (resume) {
        case 'at-step':
            if (!('step' in question) || typeof step !== 'number' || !Number.isInteger(step) || step < 0 || step > question.step) {
                return undefined;
            }
            return { resume, step: step === 0 ? 0 : step, ...withLine };
        case 'from-start':
        case 'by-tool':
        case 'none':
            return { resume, ...withLine };
        default:
            return undefined;
    }
}
