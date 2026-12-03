/**
 * The ELK server for a diagram server: one process per extension host, shared
 * by every diagram session (each session's container asks for an ELK of its
 * own, see `createWorkflowServerModules`), stopped by {@link disposeElkServers}
 * when the extension deactivates.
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

const processes = new Map<string, ElkServerProcess>();

/** The shared process for this jar and JVM. */
export function sharedElkServerProcess(options: ElkServerOptions): ElkServerProcess {
    const key = JSON.stringify([options.jar, options.javaPath ?? '', options.javaOpts ?? '']);
    let server = processes.get(key);
    if (!server) {
        server = new ElkServerProcess(options);
        processes.set(key, server);
    }
    return server;
}

/** Stop every ELK server this extension host started. */
export function disposeElkServers(): void {
    for (const server of processes.values()) {
        server.dispose();
    }
    processes.clear();
}

/** The server of a product whose person chose elkjs: none, and none is started. */
const NO_SERVER = { ensureStarted: async (): Promise<undefined> => undefined };

/**
 * An ELK factory for the layout engine: elkjs with these defaults, behind the
 * switch when the product ships a server. The switch sends a graph to the
 * server as the options say, and keeps from elkjs what elkjs is not to take.
 */
export function createElkFactory(elkjsOptions: { algorithms: string[]; defaultLayoutOptions: LayoutOptions }, server?: ElkServerOptions): () => ELK {
    const elkjs = (): ELK => new (ElkConstructor as any)(elkjsOptions);
    if (!server) {
        return elkjs;
    }
    // With elkjs chosen no server is ever started, and the switch still stands
    // before elkjs: it refuses the layout elkjs is not to take.
    const process = server.engine === 'elkjs' ? NO_SERVER : sharedElkServerProcess(server);
    return () => new SwitchingElk(elkjs(), process, server);
}
