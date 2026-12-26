/**
 * A product's read-only parameters of the nodes of one graph
 * (`StorageRuntimeOptions.readOnlyParameters`), read so that the product
 * cannot break the diagram:
 *
 * - the function is given a copy of the node's metadata (`structuredClone`),
 *   so a product that writes to what it is given changes nothing of the node;
 * - a function that throws, an entry it gives that throws when read, or a
 *   copy that cannot be made, leaves that node without read-only parameters,
 *   and the graph is drawn: the failures of one graph are said in one line
 *   at its end (`end`);
 * - the option is synchronous: a Promise (or any thenable) it returns gives
 *   nothing, said once for that function.
 */
import { readOnlyParameters, type ReadOnlyParameter } from '@dialogram/shared';
import type { StorageRuntimeOptions } from '../server/storage-runtime-options';

type Reader = NonNullable<StorageRuntimeOptions['readOnlyParameters']>;

/** The functions already told they returned a Promise. */
const saidAsync = new WeakSet<Reader>();

/** How many of a graph's failures the line names. */
const NAMED = 3;

export class ProductReadOnlyParameters {
    private readonly failures: string[] = [];

    constructor(
        private readonly read: Reader | undefined,
        private readonly say: (line: string) => void = line => console.warn(line)
    ) {}

    /** The node's read-only parameters; none where the product's function fails. */
    of(nodeId: string, meta: Readonly<Record<string, unknown>>): ReadOnlyParameter[] {
        const read = this.read;
        if (!read) {
            return [];
        }
        try {
            const given: unknown = read(structuredClone(meta));
            if (isThenable(given)) {
                if (!saidAsync.has(read)) {
                    saidAsync.add(read);
                    this.say('[dialogram] the product\'s readOnlyParameters returned a Promise: the option is synchronous, '
                        + 'and no read-only parameters are shown. Said once.');
                }
                return [];
            }
            return readOnlyParameters(given);
        } catch (error) {
            this.failures.push(`${nodeId}: ${describe(error)}`);
            return [];
        }
    }

    /** Says the failures of this graph, if any, in one line. */
    end(): void {
        const count = this.failures.length;
        if (count === 0) {
            return;
        }
        const named = this.failures.slice(0, NAMED).join('; ');
        const more = count > NAMED ? `; and ${count - NAMED} more` : '';
        this.say(`[dialogram] the product's readOnlyParameters failed for ${count} node${count === 1 ? '' : 's'} `
            + `(${named}${more}): ${count === 1 ? 'it is' : 'they are'} drawn without read-only parameters.`);
        this.failures.length = 0;
    }
}

function isThenable(value: unknown): boolean {
    return (typeof value === 'object' || typeof value === 'function') && value !== null
        && typeof (value as { then?: unknown }).then === 'function';
}

function describe(error: unknown): string {
    try {
        return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    } catch {
        return 'an error that cannot be shown';
    }
}
