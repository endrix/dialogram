/**
 * `resumeStepFor` reads a run's queue trace and gives a step, or why there is
 * none: no trace (`no-trace`), a trace with no step (`no-step`), or a trace
 * that cannot be read (`unreadable`): a file that is not JSON, cut short or
 * empty, a folder in its place, JSON that is not an object with a list of
 * steps, or steps that are not objects. Such a trace may hold steps; a
 * product asked whether the run resumes from its start is told which. No
 * trace throws.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resumeStepFor } from '../src/resume-at-step';

const made: string[] = [];
afterEach(() => {
    for (const dir of made.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function runWith(trace: string | 'FOLDER' | undefined): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-shapes-'));
    made.push(dir);
    const file = path.join(dir, 'run.wf-queues.json');
    if (trace === 'FOLDER') {
        fs.mkdirSync(file);
    } else if (trace !== undefined) {
        fs.writeFileSync(file, trace);
    }
    return dir;
}

describe('why a run’s trace gives no step', () => {
    it('no trace', async () => {
        const dir = runWith(undefined);
        expect(await resumeStepFor(dir, { atLastStep: true })).toEqual({ error: `The run in ${dir} has no queue trace to resume from.`, noStep: 'no-trace' });
        const gone = path.join(dir, 'no-such-run');
        expect(await resumeStepFor(gone, { atLastStep: true })).toMatchObject({ noStep: 'no-trace' });
        // A run folder that is a file holds no trace either.
        const file = path.join(dir, 'a-file');
        fs.writeFileSync(file, '');
        expect(await resumeStepFor(file, { atLastStep: true })).toMatchObject({ noStep: 'no-trace' });
    });

    it('a trace with no step', async () => {
        const dir = runWith('{"version":1,"steps":[]}');
        expect(await resumeStepFor(dir, { atLastStep: true })).toEqual({ error: `The run in ${dir} completed no step to resume from.`, noStep: 'no-step' });
    });

    const unreadable: Array<[string, string | 'FOLDER']> = [
        ['cut short, with steps', '{"version":1,"steps":[{"step":1,"journalSeq":1},{"step":2,"jour'],
        ['empty', ''],
        ['a folder', 'FOLDER'],
        ['null', 'null'],
        ['a list', '[{"step":1,"journalSeq":1}]'],
        ['steps that is an object', '{"steps":{}}'],
        ['no steps', '{"version":1}'],
        ['a byte order mark first', '\ufeff{"steps":[{"step":1,"journalSeq":1}]}'],
        ['a step that is null', '{"steps":[null]}'],
        ['a step that is a number', '{"steps":[1]}'],
        ['a step that is text', '{"steps":["a"]}'],
        ['a step that is a list', '{"steps":[[1]]}'],
        ['one good step and one null', '{"steps":[{"step":1,"journalSeq":1},null]}']
    ];
    for (const [what, trace] of unreadable) {
        it(`a trace that cannot be read: ${what}`, async () => {
            const dir = runWith(trace);
            for (const request of [{ atLastStep: true }, { atStep: 1 }, { actor: 'a' }]) {
                expect(await resumeStepFor(dir, request)).toEqual({ error: `The run in ${dir} has a queue trace that cannot be read.`, noStep: 'unreadable' });
            }
        });
    }

    it('a trace whose steps carry no journal position is not one of them: a runtime that cannot resume at a step', async () => {
        const dir = runWith('{"steps":[{"step":1,"actorInstanceName":"a"}]}');
        const found = await resumeStepFor(dir, { atLastStep: true });
        expect(found).toEqual({ error: `The run in ${dir} was made by a runtime that cannot resume at a step.` });
    });

    it('a trace with steps gives its step', async () => {
        const dir = runWith('{"steps":[{"step":1,"actorInstanceName":"a","journalSeq":1},{"step":2,"actorInstanceName":"b","journalSeq":2}]}');
        expect(await resumeStepFor(dir, { atLastStep: true })).toEqual({ step: 2 });
        expect(await resumeStepFor(dir, { actor: 'a' })).toEqual({ step: 0 });
    });
});
