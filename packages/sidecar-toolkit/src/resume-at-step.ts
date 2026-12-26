import { promises as fs } from 'node:fs';
import * as path from 'node:path';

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
 * hold steps all the same. A product asked whether such a run is resumed from
 * its start (`cliResumeFromStart`) is given it.
 */
export type NoStepReason = 'no-trace' | 'no-step' | 'unreadable';

/**
 * A step to resume at, or why there is none. `noStep` marks a run whose
 * queue trace gives no step at all, and says why. Such a run may still be
 * resumed from its start where its product says so
 * (`productResumeFromStart`).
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

/**
 * A product's answer to the step a resume starts at (`cliResumeStep`): the
 * step, no later than the one the platform picked, and one line for the
 * person, if any.
 */
export interface ResumeStepAnswer {
    step: number;
    line?: string;
}

/** The most characters of a product's line the run's output takes: a longer line is cut there, and ends in `…`. */
export const PRODUCT_LINE_MAX = 500;

/**
 * A terminal's escape sequence, whole: a CSI (`ESC [` or U+009B, then its
 * parameter bytes 0x30-0x3F, its intermediate bytes 0x20-0x2F and its final
 * byte 0x40-0x7E) or an OSC (`ESC ]` or U+009D, then anything but a control
 * up to its end: BEL, `ESC \` or U+009C). A sequence that is not whole is not
 * matched: its introducer is a control like any other.
 */
// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]|(?:\u001b\]|\u009d)[^\u0000-\u001f\u007f-\u009f]*(?:\u0007|\u001b\\|\u009c)/g;

/**
 * A line break or another control character: C0, DEL, C1, the line and
 * paragraph separators, and the bidirectional controls (the Arabic letter
 * mark, the left-to-right and right-to-left marks, the embeddings,
 * overrides and their pop, the isolates and theirs).
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * `text` as one line of the run's output: each escape sequence of a terminal
 * taken out whole (`ESCAPE_SEQUENCE`), each line break and other control
 * character a space, runs of spaces kept, cut at `PRODUCT_LINE_MAX`
 * characters (never inside one) with `…` after. Undefined where that is
 * spaces alone.
 */
export function oneLine(text: string): string | undefined {
    const chars = Array.from(text.replace(ESCAPE_SEQUENCE, '').replace(CONTROL, ' '));
    const line = chars.length > PRODUCT_LINE_MAX ? chars.slice(0, PRODUCT_LINE_MAX).join('') + '…' : chars.join('');
    return line.trim() === '' ? undefined : line;
}

/**
 * The step a resume of the run in `runDir` starts at, and the product's line:
 * `picked`, the step the platform read from the run's queue trace, unless the
 * product (`ask`) answers an earlier one. An answer without a `step` that is a
 * whole number from 0 to `picked` (none, a number alone, a list), one whose
 * `line` is given and is not text, a thenable (refused, and a rejection of it
 * handled), or a throw anywhere in the call or in the reading of the answer,
 * leaves `picked` and no line: the seam never fails a resume. The line is
 * made one line (`oneLine`); a line that is then spaces alone is no line. A
 * step of -0 is 0.
 */
export function productResumeStep(
    runDir: string,
    picked: number,
    ask: ((runDir: string, step: number) => unknown) | undefined
): ResumeStepAnswer {
    try {
        return readAnswer(ask?.(runDir, picked), picked);
    } catch {
        return { step: picked };
    }
}

/** The answer read, each field once; it may throw, and the caller gives `picked` then. */
function readAnswer(answer: unknown, picked: number): ResumeStepAnswer {
    if (!answer || typeof answer !== 'object') {
        return { step: picked };
    }
    const then = (answer as { then?: unknown }).then;
    if (typeof then === 'function') {
        // A promise is no answer: the step is needed now. Its rejection is
        // handled, so that the host logs no unhandled one.
        then.call(answer, undefined, () => undefined);
        return { step: picked };
    }
    const { step, line } = answer as { step?: unknown; line?: unknown };
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 0 || step > picked) {
        return { step: picked };
    }
    const at = step === 0 ? 0 : step;
    if (line === undefined) {
        return { step: at };
    }
    if (typeof line !== 'string') {
        return { step: picked };
    }
    const said = oneLine(line);
    return { step: at, ...(said !== undefined ? { line: said } : {}) };
}

/**
 * A product's answer to whether a run whose queue trace gives no step can be
 * resumed from its start (`cliResumeFromStart`): `fromStart: true`, and one
 * line for the person, if any.
 */
export interface ResumeFromStartAnswer {
    fromStart: true;
    line?: string;
}

/**
 * Whether the run in `runDir`, whose queue trace gives no step for `reason`,
 * is resumed from its start, as its product (`ask`, given both) says: step 0 and the product's line
 * where the answer is `fromStart: true` with a `line` that is text or none,
 * the line made one line as `productResumeStep` makes it. Anything else (no
 * product, no answer, a thenable, whose rejection is handled, a throw
 * anywhere in the call or in the reading of the answer) is undefined: the
 * run is not resumed, and nothing fails.
 */
export function productResumeFromStart(
    runDir: string,
    reason: NoStepReason,
    ask: ((runDir: string, reason: NoStepReason) => unknown) | undefined
): ResumeStepAnswer | undefined {
    try {
        return readFromStart(ask?.(runDir, reason));
    } catch {
        return undefined;
    }
}

/** The answer read, each field once; it may throw, and the caller gives undefined then. */
function readFromStart(answer: unknown): ResumeStepAnswer | undefined {
    if (!answer || typeof answer !== 'object') {
        return undefined;
    }
    const then = (answer as { then?: unknown }).then;
    if (typeof then === 'function') {
        // A promise is no answer: the notice is shown now. Its rejection is
        // handled, so that the host logs no unhandled one.
        then.call(answer, undefined, () => undefined);
        return undefined;
    }
    const { fromStart, line } = answer as { fromStart?: unknown; line?: unknown };
    if (fromStart !== true) {
        return undefined;
    }
    if (line === undefined) {
        return { step: 0 };
    }
    if (typeof line !== 'string') {
        return undefined;
    }
    const said = oneLine(line);
    return { step: 0, ...(said !== undefined ? { line: said } : {}) };
}
