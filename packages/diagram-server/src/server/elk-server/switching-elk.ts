/**
 * The ELK the layout engine calls: elkjs, or the ELK server for a graph elkjs
 * would be slow on.
 *
 * It stands where the elkjs instance stood (`ElkFactory`), so the engine, its
 * Free Ports probe and every layout command go through it unchanged. A graph
 * goes to the server when the choice is `elk-server`, or `auto` and elkjs is
 * estimated to take longer for it than the host's thread should be held
 * (`AUTO_ELKJS_BUDGET_MS`, `layout-cost.ts`): below that elkjs is done before
 * a request would be. The two engines lay a graph out alike
 * (`test/elk-server-parity.test.ts`), so which one took a graph is not seen
 * in its diagram. A graph that asks for an algorithm the server does not have
 * (`SERVER_ALGORITHMS`: an automaton placed by stress) stays on elkjs, which
 * has them all.
 *
 * elkjs takes a graph only when it is estimated to finish within a minute
 * ({@link ELKJS_BUDGET_MS}), whoever was to lay the graph out: a server that
 * was asked and did not answer, in time or at all, one that is not there (no
 * Java, no jar), or elkjs itself by the person's choice. elkjs runs on the extension host's thread, and a graph of thousands
 * of nodes holds every diagram, and the host, for minutes or for an hour.
 * Past that estimate a graph is the server's alone: without its answer the
 * layout is refused ({@link LayoutRefusedError}), with the reason the server
 * did not lay it out, and the diagram stays as it was.
 */
import type { ELK, ElkLayoutArguments, ElkNode } from 'elkjs';
import { LAYOUT_TIER_MIDDLE_NODES } from '../layout-configurator';
import { estimateElkLayout, formatLayoutMs, type LayoutEstimate } from '../layout-cost';
import { layoutOnServer } from './elk-server-client';
import type { ElkServerProcess } from './elk-server-process';
import { DEFAULT_ELK_SERVER_TIMEOUT_MS, type ElkServerOptions } from './elk-server-options';

/** The nodes and edges of an ELK graph, at every depth. */
export function elkGraphSize(graph: ElkNode): { nodes: number; edges: number } {
    let nodes = 0;
    let edges = 0;
    const visit = (node: ElkNode): void => {
        edges += node.edges?.length ?? 0;
        for (const child of node.children ?? []) {
            nodes++;
            visit(child);
        }
    };
    visit(graph);
    return { nodes, edges };
}

/**
 * The algorithms the ELK server has (`AbstractElkServer`: layered, force and
 * mrtree, and the ones ELK's core has without asking), by their short ids.
 */
const SERVER_ALGORITHMS = new Set(['layered', 'force', 'mrtree', 'box', 'fixed', 'random']);

/** Whether every algorithm a graph asks for, at any depth, is one the server has. */
export function serverCanLayOut(graph: ElkNode): boolean {
    const asks = (node: ElkNode): boolean => {
        const algorithm = node.layoutOptions?.['elk.algorithm'] ?? node.layoutOptions?.['org.eclipse.elk.algorithm'];
        if (typeof algorithm === 'string' && !SERVER_ALGORITHMS.has(algorithm.replace(/^org\.eclipse\.elk\./, ''))) {
            return false;
        }
        return (node.children ?? []).every(asks);
    };
    return asks(graph);
}

/**
 * What elkjs may take for a graph before the server takes it under `auto`: a
 * second. elkjs lays out on the extension host's thread, and for that long
 * nothing else of the host answers. Under the size rule this one replaces, a
 * graph of 150 nodes stayed on elkjs whether it took 0.7 s or 21 s.
 */
export const AUTO_ELKJS_BUDGET_MS = 1000;

/**
 * Whether a graph goes to the server under this choice, by what elkjs is
 * estimated to take for it.
 *
 * The estimate costs layered layouts alone. Nodes another algorithm lays out
 * (a force, a tree) are in no estimate, so `auto` keeps the rule it had for
 * them: past the size at which the platform's presets change
 * (`LAYOUT_TIER_MIDDLE_NODES`), such a graph goes to the server.
 */
export function goesToServer(engine: ElkServerOptions['engine'], estimate: Pick<LayoutEstimate, 'elkjsMs' | 'unpriced'>): boolean {
    if (engine === 'elk-server') {
        return true;
    }
    return engine === 'auto' && (estimate.elkjsMs > AUTO_ELKJS_BUDGET_MS || estimate.unpriced > LAYOUT_TIER_MIDDLE_NODES);
}

/**
 * What elkjs may be estimated to take for a layout, at most: a minute,
 * whoever was to lay the graph out and whatever the timeout of the server. A
 * long timeout says how long a layout may take on the server, where nothing
 * waits on it, and is no leave for elkjs to hold the host as long. The
 * estimate is good to a factor of two, so the minute is half a minute to two
 * of a host that answers nothing.
 */
export const ELKJS_BUDGET_MS = 60_000;

/**
 * A layout that was not run: the server did not lay it out, and elkjs would
 * hold the host for longer than a layout may take.
 */
export class LayoutRefusedError extends Error {
    constructor(
        message: string,
        /** What elkjs is estimated to take for the graph, in milliseconds. */
        readonly estimateMs: number
    ) {
        super(message);
        this.name = 'LayoutRefusedError';
    }
}

/** What `ELK.layout` answers a graph of type `T` with: the graph, laid out (elkjs's own declaration). */
type LaidOut<T extends ElkNode> = Awaited<ReturnType<ELK['layout']>> & Omit<T, 'children'>;

export class SwitchingElk implements ELK {
    constructor(
        private readonly elkjs: ELK,
        private readonly server: Pick<ElkServerProcess, 'ensureStarted'> & Partial<Pick<ElkServerProcess, 'during' | 'failure'>>,
        private readonly options: Pick<ElkServerOptions, 'engine' | 'timeoutMs' | 'rates'>,
        private readonly layoutOnPort: typeof layoutOnServer = layoutOnServer
    ) {}

    /**
     * Why the server could not be started when it was last asked for, so that
     * elkjs lays out what it may. Nothing while it runs, or was never asked:
     * an estimate shown before a layout prices the engine that will run it.
     */
    get serverFailure(): string | undefined {
        return this.server.failure;
    }

    async layout<T extends ElkNode>(graph: T, args?: ElkLayoutArguments): Promise<LaidOut<T>> {
        const size = elkGraphSize(graph);
        // By the rates of the product when it measured its own, else by those of the preset the graph asks for.
        const estimate = estimateElkLayout(graph, this.options.rates);
        const what = `${size.nodes} nodes, ${size.edges} edges`;
        const timeoutMs = this.options.timeoutMs ?? DEFAULT_ELK_SERVER_TIMEOUT_MS;
        /** Why the server does not lay this graph out: what a refusal says, when elkjs may not take it either. */
        let reason: string;
        if (!goesToServer(this.options.engine, estimate)) {
            // Under `auto` this is a graph elkjs is quick on: only a person's choice of elkjs keeps a slow one here.
            reason = this.options.engine === 'elkjs' ? 'the layout engine is set to elkjs' : 'the ELK server was not asked';
        } else if (!serverCanLayOut(graph)) {
            reason = 'the ELK server has not the algorithm this graph asks for';
        } else {
            const port = await this.server.ensureStarted();
            if (port === undefined) {
                reason = this.server.failure ?? 'the ELK server is not running';
            } else {
                const started = Date.now();
                try {
                    // The server's layout is written into the graph it was given, as elkjs's is.
                    // Through the process, which knows by it what its server has still to answer.
                    const onServer = (): Promise<ElkNode> => this.layoutOnPort(port, graph, timeoutMs);
                    const result = await (this.server.during ? this.server.during(port, onServer) : onServer());
                    console.log(`[dialogram layout] ELK server: ${what} in ${Date.now() - started} ms (estimated ${estimate.serverMs} ms, elkjs ${estimate.elkjsMs} ms)`);
                    return result as LaidOut<T>;
                } catch (error) {
                    reason = error instanceof Error ? error.message : String(error);
                    if (estimate.elkjsMs <= ELKJS_BUDGET_MS) {
                        console.warn(`[dialogram layout] ${reason}; laying out with elkjs`);
                    }
                }
            }
        }
        // Past what elkjs may take, a graph is the server's alone.
        if (estimate.elkjsMs > ELKJS_BUDGET_MS) {
            throw new LayoutRefusedError(
                `Not laid out: ${reason}, and elkjs would take about ${formatLayoutMs(estimate.elkjsMs)} for ${what}, with every diagram waiting.`,
                estimate.elkjsMs
            );
        }
        const started = Date.now();
        const result = await this.elkjs.layout(graph, args);
        console.log(`[dialogram layout] elkjs: ${what} in ${Date.now() - started} ms (estimated ${estimate.elkjsMs} ms)`);
        return result;
    }

    knownLayoutAlgorithms(): ReturnType<ELK['knownLayoutAlgorithms']> {
        return this.elkjs.knownLayoutAlgorithms();
    }

    knownLayoutOptions(): ReturnType<ELK['knownLayoutOptions']> {
        return this.elkjs.knownLayoutOptions();
    }

    knownLayoutCategories(): ReturnType<ELK['knownLayoutCategories']> {
        return this.elkjs.knownLayoutCategories();
    }

    terminateWorker(): void {
        this.elkjs.terminateWorker();
    }
}
