/**
 * The ELK server's process: started when a layout first needs it, shared by
 * every diagram in the extension host, stopped with the extension.
 *
 * From mlir-viewer's `elk-server-manager.ts`. The server takes its port from
 * `ELK_SERVER_PORT` (it has no flag for it), so a free one is picked here, and
 * the process is ready once it prints that it is listening. A process that
 * dies, or runs out of heap (it keeps running, broken, so it is killed), is
 * started again by the next layout that asks for it. Nothing waits on a
 * server that cannot start: no Java, no jar, or no "listening" within the
 * start timeout. Without a server elkjs takes the layouts it may
 * (`ELKJS_BUDGET_MS`), and the others are refused with what the start failed
 * on ({@link ElkServerProcess.failure}).
 *
 * A layout that overflows the stack of its thread is the other failure the
 * server does not answer: it catches the error, logs it and leaves the
 * request open, so the layout would wait out its whole timeout. The threads
 * get a stack deep graphs fit in ({@link ELK_SERVER_STACK}). A server that
 * still says a layout overflowed is healthy but for that request, and is
 * shared by every diagram: it is retired, so the next layout starts another,
 * answers what else it was asked ({@link ElkServerProcess.during}), and is
 * ended when the layouts that overflowed are all it has left. Ending it is
 * what ends them, with the reason ({@link ELK_SERVER_OUT_OF_STACK}).
 *
 * A layout that ran past its time is the same to the server: nobody waits
 * for it, and the server stays on it, a core and a heap of a gigabyte for
 * minutes on a graph of thousands of nodes. It cannot be told to stop. A
 * server that had a minute or more for a layout ({@link ELK_SERVER_STUCK_MS})
 * is retired too, and ended once it has nothing else to answer. One that was
 * given less is left to finish: a short timeout is a person's wish to see
 * elkjs sooner, and a JVM that is ended at every layout never gets warm.
 */
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { ElkServerTimeoutError } from './elk-server-client';
import type { ElkServerOptions } from './elk-server-options';

/**
 * The time after which a server that has not answered a layout is taken to
 * be on it for long, and is ended when that layout times out.
 */
export const ELK_SERVER_STUCK_MS = 60_000;

/** How long a starting server has to say it is listening. */
export const ELK_SERVER_START_TIMEOUT_MS = 15_000;

const LISTENING = /listening (?:to|on) [^\s:]*:(\d+)/i;

/**
 * The stack of the server's threads, when the JVM options name none. ELK's
 * network simplex walks its spanning tree by recursion, a frame a node. On
 * the megabyte a JVM gives a thread, a warm server overflowed on a deep graph
 * of 10,000 nodes that it lays out in five seconds with this stack, as it
 * does one of 20,000. The memory is reserved, and used only as deep as a
 * layout goes.
 */
export const ELK_SERVER_STACK = '-Xss64m';

/**
 * The JVM's arguments for these options: split on whitespace, with the stack
 * the server needs unless one is named, in the options or in what the JVM
 * reads from the environment (an argument would override that one).
 */
export function jvmArguments(javaOpts: string | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
    const given = (javaOpts ?? '').split(/\s+/).filter(Boolean);
    const namesStack = (options: readonly string[]): boolean => options.some(option => /^-Xss|^-XX:ThreadStackSize=/.test(option));
    const fromEnvironment = `${env.JAVA_TOOL_OPTIONS ?? ''} ${env.JDK_JAVA_OPTIONS ?? ''}`.split(/\s+/);
    return namesStack(given) || namesStack(fromEnvironment) ? given : [ELK_SERVER_STACK, ...given];
}

/**
 * What a layout that overflowed the server's stack fails with. The JVM
 * options of the settings replace the default ones, heap included, so the
 * advice names both.
 */
export const ELK_SERVER_OUT_OF_STACK =
    'the ELK server ran out of stack on this layout (the JVM options of the layout settings give its threads more, beside the heap: -Xmx2g -Xss256m)';

/** The line the JVM logs for a stack overflow the server caught, or one a thread died of. */
const STACK_OVERFLOW_LINE = /^(?:Exception in thread "[^"]*" )?java\.lang\.StackOverflowError\b/;

/** One server the process started. */
interface StartedServer {
    child: cp.ChildProcess;
    /** The layouts it was asked for and has not answered ({@link ElkServerProcess.during}). */
    asked: number;
    /** How many of them it said overflowed the stack, which it will never answer. */
    overflowed: number;
    /** The layouts that timed out, which it is still on with nobody waiting. */
    abandoned: number;
    /** No longer the server new layouts go to. */
    retired: boolean;
    /** Ended because the layouts that overflowed were all it had left. */
    endedForStack: boolean;
}

/**
 * What a JVM that ended as it started said of it, for the reason. The line
 * that names an exception is the one, wherever it stands: the last line is a
 * frame of the stack as often as not. A JVM that names none (an option it
 * does not know, a heap it cannot reserve) says it in its first two lines.
 * That the server needs Java 17 is added when that is what the error says.
 */
function whyItEnded(said: string): string {
    const lines = said
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
    const named = lines.find(line => /\b[\w.$]+(Error|Exception)\b:/.test(line));
    const why = (named ?? lines.slice(0, 2).join(' ')).slice(0, 200);
    const tooOld = /UnsupportedClassVersionError/.test(said) ? '; it needs Java 17 or later' : '';
    return `${why ? ` (${why})` : ''}${tooOld}`;
}

export type SpawnFunction = (command: string, args: string[], options: cp.SpawnOptions) => cp.ChildProcess;

/**
 * The server's flag for ending with the process that started it. A socket
 * server hears nothing of that process, and one whose host was killed stayed
 * for good, with its heap. With the flag it reads its standard input to the
 * end, and the end comes when the host is gone, however it went. A jar older
 * than the flag takes no notice of it.
 */
export const ELK_SERVER_ENDS_WITH_HOST = '--end-with-stdin';

/**
 * How the server is started: its arguments, and its three streams. The
 * standard input is a pipe this process holds and never writes to, which is
 * what {@link ELK_SERVER_ENDS_WITH_HOST} reads.
 */
export function elkServerStart(jar: string, javaOpts?: string): { args: string[]; stdio: ['pipe', 'pipe', 'pipe'] } {
    return {
        args: [...jvmArguments(javaOpts), '-jar', jar, '--socket', ELK_SERVER_ENDS_WITH_HOST],
        stdio: ['pipe', 'pipe', 'pipe']
    };
}

export class ElkServerProcess {
    private child: cp.ChildProcess | undefined;
    private port: number | undefined;
    /** Every server still running, by its port: the current one, and retired ones answering what they were asked. */
    private readonly servers = new Map<number, StartedServer>();
    private starting: Promise<number | undefined> | undefined;
    private disposed = false;
    /** Why the last start failed; logged once, not on every layout. */
    private lastFailure: string | undefined;

    constructor(
        private readonly options: Pick<ElkServerOptions, 'jar' | 'javaPath' | 'javaOpts'>,
        private readonly spawn: SpawnFunction = cp.spawn,
        private readonly startTimeoutMs = ELK_SERVER_START_TIMEOUT_MS
    ) {}

    /** The port of a running server, starting one if there is none; undefined if it cannot start. */
    async ensureStarted(): Promise<number | undefined> {
        if (this.disposed) {
            return undefined;
        }
        if (this.port !== undefined && this.isRunning()) {
            return this.port;
        }
        this.starting ??= this.start().finally(() => {
            this.starting = undefined;
        });
        return this.starting;
    }

    isRunning(): boolean {
        return this.child !== undefined && this.child.exitCode === null && !this.child.killed;
    }

    /**
     * Runs one layout on the server at `port`, so that the process knows what
     * that server has still to answer. A server that said a layout overflowed
     * its stack is ended once the layouts it cannot answer are all it has
     * left, and those fail with the reason, not with the closed connection.
     * A server a layout timed out on is still working on it: it is ended once
     * it has nothing else to answer, and the next layout starts another.
     */
    async during<T>(port: number, layout: () => Promise<T>): Promise<T> {
        const server = this.servers.get(port);
        if (!server) {
            return layout();
        }
        server.asked++;
        try {
            return await layout();
        } catch (error) {
            if (server.endedForStack) {
                throw new Error(ELK_SERVER_OUT_OF_STACK);
            }
            // A layout that fails on a server with an overflow to its name,
            // by its timeout say, is taken for the one that overflowed.
            if (server.overflowed > 0) {
                server.overflowed--;
            } else if (error instanceof ElkServerTimeoutError) {
                // Still on it: an overflow it says later is this layout's, not one of those still waited for.
                server.abandoned++;
                if (error.timeoutMs >= ELK_SERVER_STUCK_MS && !server.retired) {
                    console.warn('[dialogram layout] the ELK server is still on the layout that timed out; the next layout starts another server');
                    this.retire(server);
                }
            }
            throw error;
        } finally {
            server.asked--;
            this.endWhenDone(server);
        }
    }

    /** No new layout goes to `server`: the next one starts another. */
    private retire(server: StartedServer): void {
        server.retired = true;
        if (this.child === server.child) {
            this.child = undefined;
            this.port = undefined;
        }
    }

    /** Ends a retired server that has nothing left it can answer. */
    private endWhenDone(server: StartedServer): void {
        if (!server.retired || server.asked > server.overflowed || server.child.exitCode !== null || server.child.killed) {
            return;
        }
        server.endedForStack = server.overflowed > 0;
        server.child.kill('SIGKILL');
    }

    /** What a server says on its error stream, a whole line at a time. */
    private heard(server: StartedServer, line: string): void {
        if (/OutOfMemoryError|Java heap space/.test(line)) {
            // It keeps running, broken: nothing it was asked will be answered.
            console.error('[dialogram layout] the ELK server ran out of heap; it restarts with the next layout (raise -Xmx in the layout settings)');
            server.child.kill('SIGKILL');
        } else if (STACK_OVERFLOW_LINE.test(line)) {
            console.error('[dialogram layout] the ELK server ran out of stack on a layout; the next layout starts another server');
            if (server.abandoned > 0) {
                // The layout nobody waits for any more: no layout still asked is ended for it.
                server.abandoned--;
            } else {
                server.overflowed++;
            }
            this.retire(server);
            this.endWhenDone(server);
        }
    }

    /** Stop the process for good; later layouts find no server. */
    dispose(): void {
        this.disposed = true;
        this.stop();
    }

    private stop(): void {
        const children = new Set([...(this.child ? [this.child] : []), ...[...this.servers.values()].map(server => server.child)]);
        this.child = undefined;
        this.port = undefined;
        this.servers.clear();
        for (const child of children) {
            this.end(child);
        }
    }

    /** Ends one server: asked to first, and by force when it has not gone in five seconds. */
    private end(child: cp.ChildProcess): void {
        if (child.exitCode !== null) {
            return;
        }
        child.kill('SIGTERM');
        const escalate = setTimeout(() => {
            if (child.exitCode === null) {
                child.kill('SIGKILL');
            }
        }, 5000);
        escalate.unref?.();
    }

    private async start(): Promise<number | undefined> {
        if (!fs.existsSync(this.options.jar)) {
            return this.failed(`no ELK server jar at ${this.options.jar}`);
        }
        const port = await freePort();
        // Disposed while the port was looked for: a server started now would
        // have nobody to end it for as long as this process lives.
        if (this.disposed) {
            return undefined;
        }
        const { args, stdio } = elkServerStart(this.options.jar, this.options.javaOpts);
        let child: cp.ChildProcess;
        try {
            child = this.spawn(this.javaPath(), args, {
                cwd: path.dirname(this.options.jar),
                env: { ...process.env, ELK_SERVER_HOST: '127.0.0.1', ELK_SERVER_PORT: String(port) },
                stdio
            });
        } catch (error) {
            return this.failed(`could not run ${this.javaPath()}: ${String(error)}`);
        }
        // Held open and never written to. A server that ended has closed its
        // end, and that is no error of this process.
        child.stdin?.on('error', () => undefined);
        this.child = child;
        const server: StartedServer = { child, asked: 0, overflowed: 0, abandoned: 0, retired: false, endedForStack: false };
        child.on('exit', () => {
            for (const [port, started] of this.servers) {
                if (started === server) {
                    this.servers.delete(port);
                }
            }
            if (this.child === child) {
                this.child = undefined;
                this.port = undefined;
            }
        });
        // Read by the line: a pipe hands a line over in pieces, and a word in
        // the middle of one (an id the server quotes) is no error of the JVM.
        let unfinished = '';
        child.stderr?.on('data', data => {
            const lines = (unfinished + String(data)).split('\n');
            unfinished = (lines.pop() ?? '').slice(-8192);
            for (const line of lines) {
                this.heard(server, line.trim());
            }
        });

        // A `java` that is not there is an error of the spawn, and one that is
        // too old ends at once with its reason on stderr: neither is a server
        // that is slow to start, and a refused layout says which it was.
        let notRun: Error | undefined;
        let ended: string | undefined;
        let said = '';
        child.once('error', error => {
            notRun = error;
        });
        child.once('exit', (code, signal) => {
            ended = signal ? `was ended by ${signal}` : `exited with code ${code}`;
        });
        child.stderr?.on('data', data => {
            said = (said + String(data)).slice(-8192);
        });
        const listening = await this.waitForListening(child);
        if (listening === undefined) {
            if (ended) {
                // The exit can come before the last words on the error stream are read.
                await new Promise(resolve => setImmediate(resolve));
            }
            // Read before the process is stopped: stopping it is an exit too.
            const reason = notRun
                ? `the ELK server could not be run with ${this.javaPath()} (${notRun.message}; is Java 17 or later installed?)`
                : ended
                  ? `the ELK server ${ended} as it started${whyItEnded(said)}`
                  : `the ELK server did not start within ${this.startTimeoutMs} ms (is Java 17 or later installed?)`;
            // Only the server that did not start: one retired before it may
            // still be answering what it was asked.
            if (this.child === child) {
                this.child = undefined;
                this.port = undefined;
            }
            this.end(child);
            return this.failed(reason);
        }
        this.port = listening;
        this.servers.set(listening, server);
        this.lastFailure = undefined;
        console.log(`[dialogram layout] ELK server listening on port ${listening} (pid ${child.pid})`);
        return listening;
    }

    private waitForListening(child: cp.ChildProcess): Promise<number | undefined> {
        return new Promise(resolve => {
            let output = '';
            const done = (port: number | undefined): void => {
                clearTimeout(timer);
                child.stdout?.off('data', onData);
                child.stderr?.off('data', onData);
                child.off('exit', onExit);
                child.off('error', onExit);
                resolve(port);
            };
            const onData = (data: Buffer | string): void => {
                output += String(data);
                const match = LISTENING.exec(output);
                if (match) {
                    done(Number(match[1]));
                }
            };
            const onExit = (): void => done(undefined);
            const timer = setTimeout(() => done(undefined), this.startTimeoutMs);
            child.stdout?.on('data', onData);
            child.stderr?.on('data', onData);
            child.once('exit', onExit);
            child.once('error', onExit);
        });
    }

    private javaPath(): string {
        if (this.options.javaPath) {
            return this.options.javaPath;
        }
        const home = process.env.JAVA_HOME;
        if (home) {
            const java = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
            if (fs.existsSync(java)) {
                return java;
            }
        }
        return 'java';
    }

    /** Why the server is not running, after a start that failed: what a refused layout says. */
    get failure(): string | undefined {
        return this.lastFailure;
    }

    private failed(reason: string): undefined {
        if (reason !== this.lastFailure) {
            console.warn(`[dialogram layout] ${reason}; elkjs lays out what it can`);
            this.lastFailure = reason;
        }
        return undefined;
    }
}

/** A port nothing listens on, from the OS. */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => (port ? resolve(port) : reject(new Error('no free port for the ELK server'))));
        });
    });
}
