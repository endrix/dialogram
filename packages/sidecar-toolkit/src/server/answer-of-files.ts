/**
 * A producer's answer, and the files it was made from.
 *
 * A producer reads its files while it answers, and one of them can be written
 * meanwhile: by an editor, by an agent, by the producer's own next edit. What
 * it then says is of the text before the write, of the one after it, or of
 * some of each, and the answer does not say which. Kept under the text the
 * file has by then, it would be shown for that text for as long as the file
 * stays as it is.
 *
 * So an answer is kept under the files it was made from, and is known to be
 * theirs only where every one of them reads, once the producer has answered, as
 * it read before the producer was asked. Where one does not, the producer is
 * asked again; a file that is written all the time holds nobody, since the last
 * answer is then given as it is, and is not one to keep.
 */
import { promises as fs } from 'node:fs';
import { parseSourceRevisions } from '@dialogram/shared';

/** How often one load asks the producer, at most, while its files are written. */
export const MOST_ASKED = 3;

export interface AnswerOfFiles<T> {
    answer: T;
    /** Whether the answer is of the files as they read: one to keep under `hashes`. */
    whole: boolean;
    /** How each file the answer was made from reads, once it was given. */
    hashes: Map<string, string | undefined>;
}

/**
 * The producer's answer (`ask`), asked for again, `MOST_ASKED` times at most,
 * while a file it was made from was written as it answered. `madeFrom` reads
 * the files from the answer, and whether it says one text of each
 * (`saysOneText`); nothing for an answer that is none (the producer failed),
 * which is held to the files `known` before it: those of the answer before this
 * one, and the file that is asked for itself.
 *
 * A file that is learned from the answer alone has no reading from before. It
 * is held to the time it was last written, and is known if it is asked again.
 */
export async function answerOfFiles<T>(
    ask: () => Promise<T>,
    madeFrom: (answer: T) => { files: Iterable<string>; oneText?: boolean } | undefined,
    known: Iterable<string>,
    hash: (filePath: string) => Promise<string | undefined>
): Promise<AnswerOfFiles<T>> {
    const files = new Set(known);
    for (let asked = 1; ; asked++) {
        const before = await hashesOf(files, hash);
        const began = Date.now();
        const answer = await ask();
        const made = madeFrom(answer);
        const hashes = await hashesOf(new Set(made?.files ?? files), hash);
        let whole = made?.oneText ?? true;
        for (const [file, now] of hashes) {
            const asItWas = before.has(file) ? before.get(file) === now : !(await writtenAfter(file, began));
            whole = whole && asItWas;
            files.add(file);
        }
        if (whole || asked === MOST_ASKED) {
            return { answer, whole, hashes };
        }
    }
}

/** Whether every file reads as `hashes` has it. */
export async function readsAs(
    hashes: ReadonlyMap<string, string | undefined>, hash: (filePath: string) => Promise<string | undefined>
): Promise<boolean> {
    for (const [file, was] of hashes) {
        if ((await hash(file)) !== was) {
            return false;
        }
    }
    return true;
}

/**
 * Whether the documents of one answer say one version of each file
 * (`graph.meta.sourceRevisions`, each nested graph's its own). Two words for
 * one file are two texts: the producer read it again after a write.
 */
export function saysOneText(documents: Iterable<unknown>): boolean {
    const said = new Map<string, string>();
    for (const document of documents) {
        const meta = (document as { graph?: { meta?: { sourceRevisions?: unknown } } } | undefined)?.graph?.meta;
        for (const [file, word] of Object.entries(parseSourceRevisions(meta?.sourceRevisions) ?? {})) {
            if ((said.get(file) ?? word) !== word) {
                return false;
            }
            said.set(file, word);
        }
    }
    return true;
}

async function hashesOf(
    files: Iterable<string>, hash: (filePath: string) => Promise<string | undefined>
): Promise<Map<string, string | undefined>> {
    const hashes = new Map<string, string | undefined>();
    for (const file of files) {
        hashes.set(file, await hash(file));
    }
    return hashes;
}

/**
 * Whether a file was written, or put in the place of another, after `began`
 * (ms). One written in that same millisecond, or so soon after it that the file
 * system's clock had not moved on, was there before the producer could read it.
 * A file that cannot be asked says nothing.
 */
async function writtenAfter(filePath: string, began: number): Promise<boolean> {
    try {
        const { mtimeMs, ctimeMs } = await fs.stat(filePath);
        return Math.floor(Math.max(mtimeMs, ctimeMs)) > began;
    } catch {
        return false;
    }
}
