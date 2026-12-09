/**
 * The ELK server for a diagram server: one process per jar and JVM in the
 * extension host, shared by every diagram session (each session's container
 * asks for an ELK of its own, see `createWorkflowServerModules`), stopped by
 * {@link disposeElkServers} when the activations that use it end.
 */
import ElkConstructor from 'elkjs/lib/elk.bundled.js';
import type { ELK, LayoutOptions } from 'elkjs';
import { ElkServerProcess } from './elk-server-process';
import type { ElkServerOptions } from './elk-server-options';
import { SwitchingElk } from './switching-elk';

export * from './elk-server-options';
export { ELK_SERVER_ENDS_WITH_HOST, ELK_SERVER_OUT_OF_STACK, ELK_SERVER_STACK, ElkServerProcess, elkServerStart, jvmArguments } from './elk-server-process';
export {
    AUTO_ELKJS_BUDGET_MS,
    ELKJS_BUDGET_MS,
    LayoutRefusedError,
    SwitchingElk,
    elkGraphSize,
    goesToServer,
    serverCanLayOut
} from './switching-elk';
export { ElkServerTimeoutError, layoutOnServer } from './elk-server-client';

/**
 * Each process, with the activations that asked for it (`owners`), and
 * whether a caller asked for it without naming one (`unowned`). Several
 * products can run on one copy of this module: a product that ends stops the
 * processes only it used, not those of the products still running.
 */
const processes = new Map<string, { server: ElkServerProcess; owners: Set<object>; unowned: boolean }>();

/**
 * The shared process for this jar and JVM. `owner` is the activation that
 * asks for it (any object, compared by identity): {@link disposeElkServers}
 * with that owner lets it go. A process a caller asked for without an owner
 * is stopped only by {@link disposeElkServers} with none, whoever else asked
 * for it: that caller may still use it.
 */
export function sharedElkServerProcess(options: ElkServerOptions, owner?: object): ElkServerProcess {
    const key = JSON.stringify([options.jar, options.javaPath ?? '', options.javaOpts ?? '']);
    let entry = processes.get(key);
    if (!entry) {
        entry = { server: new ElkServerProcess(options), owners: new Set(), unowned: false };
        processes.set(key, entry);
    }
    if (owner) {
        entry.owners.add(owner);
    } else {
        entry.unowned = true;
    }
    return entry.server;
}

/**
 * Stop the ELK servers of an activation that ends: each process `owner`
 * asked for, once no other owner holds it and no caller without an owner
 * asked for it. Without an owner, every process this extension host started.
 */
export function disposeElkServers(owner?: object): void {
    for (const [key, entry] of processes) {
        if (owner) {
            if (!entry.owners.delete(owner) || entry.owners.size > 0 || entry.unowned) {
                continue;
            }
        }
        entry.server.dispose();
        processes.delete(key);
    }
}

/** The server of a product whose person chose elkjs: none, and none is started. */
const NO_SERVER = { ensureStarted: async (): Promise<undefined> => undefined };

/**
 * An ELK factory for the layout engine: elkjs with these defaults, behind the
 * switch when the product ships a server. The switch sends a graph to the
 * server as the options say, and keeps from elkjs what elkjs is not to take.
 */
export function createElkFactory(
    elkjsOptions: { algorithms: string[]; defaultLayoutOptions: LayoutOptions },
    server?: ElkServerOptions,
    /** The activation the server process is for ({@link sharedElkServerProcess}). */
    owner?: object
): () => ELK {
    const elkjs = (): ELK => new (ElkConstructor as any)(elkjsOptions);
    if (!server) {
        return elkjs;
    }
    // With elkjs chosen no server is ever started, and the switch still stands
    // before elkjs: it refuses the layout elkjs is not to take.
    const process = server.engine === 'elkjs' ? NO_SERVER : sharedElkServerProcess(server, owner);
    return () => new SwitchingElk(elkjs(), process, server);
}
