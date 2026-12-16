/**
 * Large graphs on the Java ELK server.
 *
 * The client speaks the server's framed mode only, over one connection per
 * layout, so an id with a brace in it (a label can have one) goes through.
 * The process starts when a layout first needs it and is started again after
 * it dies. The switch sends a graph to the server by size, and falls back to
 * elkjs for anything the server cannot do. The last block runs the platform's
 * own layout engine against the shipped jar, when Java is installed.
 */
import 'reflect-metadata';
import { spawn as spawnProcess, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ElkConstructor from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode } from 'elkjs';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { ElkServerTimeoutError, FRAME_HEADER_BYTES, FRAME_MAGIC, encodeFrame, layoutOnServer } from '../src/server/elk-server/elk-server-client';
import { ELK_SERVER_ENDS_WITH_HOST, ELK_SERVER_OUT_OF_STACK, ELK_SERVER_STACK, ELK_SERVER_STUCK_MS, ElkServerProcess, elkServerStart, jvmArguments, type SpawnFunction } from '../src/server/elk-server/elk-server-process';
import {
    AUTO_ELKJS_BUDGET_MS,
    ELKJS_BUDGET_MS,
    LayoutRefusedError,
    SwitchingElk,
    elkGraphSize,
    goesToServer,
    serverCanLayOut
} from '../src/server/elk-server/switching-elk';
import { estimateElkLayout, type LayoutEngineName, type LayoutRates } from '../src/server/layout-cost';
import { createElkFactory, disposeElkServers, sharedElkServerProcess } from '../src/server/elk-server/index';
import { GraphGModelSource } from '../src/model/graph-gmodel-source';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { PORT_ORDER_DECLARED, PORT_ORDER_FREE, PORT_ORDER_OPTION, WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { runBoundaryFlowLayout } from '../src/operations/boundary-flow-layout';
import { layoutFromClearedRoutes } from '../src/routing/clear-edge-routes';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { javaCommand, javaMajor } from './java-version';

const frame = (json: unknown): Buffer => {
    const body = gzipSync(Buffer.from(JSON.stringify(json)));
    const header = Buffer.alloc(FRAME_HEADER_BYTES);
    FRAME_MAGIC.copy(header);
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
};

/** A stand-in server: reads one framed request, answers with `answer(request)`, framed. */
async function fakeServer(answer: (request: any) => unknown | undefined): Promise<{ port: number; server: Server; requests: any[] }> {
    const requests: any[] = [];
    const server = createServer(socket => {
        const chunks: Buffer[] = [];
        socket.on('data', chunk => {
            chunks.push(chunk);
            const message = Buffer.concat(chunks);
            if (message.length < FRAME_HEADER_BYTES || message.length < FRAME_HEADER_BYTES + message.readUInt32BE(4)) {
                return;
            }
            const request = JSON.parse(gunzipSync(message.subarray(FRAME_HEADER_BYTES)).toString('utf8'));
            requests.push(request);
            const reply = answer(request);
            if (reply !== undefined) {
                socket.write(frame(reply));
            }
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    return { port: typeof address === 'object' && address ? address.port : 0, server, requests };
}

const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

const twoNodes = (): ElkNode => ({
    id: 'root',
    children: [{ id: 'a{1}', width: 30, height: 20 }, { id: 'b"}', width: 30, height: 20 }],
    edges: [{ id: 'e', sources: ['a{1}'], targets: ['b"}'] }]
});

describe('a layout on the ELK server', () => {
    it('is sent framed and compressed, and its answer written into the graph, braces in ids and all', async () => {
        const { port, server, requests } = await fakeServer(() => ({
            root: { position: { x: 0, y: 0 }, size: { width: 104, height: 44 } },
            'a{1}': { position: { x: 12, y: 12 } },
            'b"}': { position: { x: 62, y: 12 } },
            e: { route: [{ x: 42, y: 22 }, { x: 62, y: 22 }] }
        }));
        servers.push(server);

        const graph = await layoutOnServer(port, twoNodes(), 5000);

        expect(requests[0].children.map((c: any) => c.id)).toEqual(['a{1}', 'b"}']);
        expect(graph.width).toBe(104);
        expect(graph.children?.[1]).toMatchObject({ x: 62, y: 12 });
        expect(graph.edges?.[0].sections?.[0]).toMatchObject({ startPoint: { x: 42, y: 22 }, endPoint: { x: 62, y: 22 } });
    });

    it('compresses even a tiny request, which the server would not answer otherwise', async () => {
        const encoded = await encodeFrame('{}');

        expect(encoded.subarray(0, 4).equals(FRAME_MAGIC)).toBe(true);
        expect(gunzipSync(encoded.subarray(FRAME_HEADER_BYTES)).toString()).toBe('{}');
    });

    it('fails on the server’s error answer, and on silence past the timeout', async () => {
        const failing = await fakeServer(() => ({ message: 'boom', stack: [] }));
        const silent = await fakeServer(() => undefined);
        servers.push(failing.server, silent.server);

        await expect(layoutOnServer(failing.port, twoNodes(), 5000)).rejects.toThrow(/boom/);
        await expect(layoutOnServer(silent.port, twoNodes(), 200)).rejects.toThrow(/longer than 200 ms/);
    });
});

/** A child process that prints the server's ready line, or nothing. */
function fakeChild(ready: string | undefined): ChildProcess {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.killed = false;
    child.pid = 4242;
    child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        child.emit('exit', 0, null);
        return true;
    };
    if (ready) {
        setTimeout(() => child.stderr.write(`INFO: ${ready}\n`), 5);
    }
    return child;
}

describe('the ELK server process', () => {
    const jar = __filename; // any file that exists stands in for the jar

    it('starts once, on demand, and answers with the port it says it listens on', async () => {
        const spawned: string[][] = [];
        const streams: unknown[] = [];
        const spawn: SpawnFunction = (_command, args, options) => {
            spawned.push(args);
            streams.push(options.stdio);
            return fakeChild('ELK Gzip-Framed Server listening on /127.0.0.1:5123');
        };
        const process = new ElkServerProcess({ jar, javaOpts: '-Xmx1g' }, spawn);

        const [first, second] = await Promise.all([process.ensureStarted(), process.ensureStarted()]);

        expect(first).toBe(5123);
        expect(second).toBe(5123);
        expect(spawned).toEqual([[ELK_SERVER_STACK, '-Xmx1g', '-jar', jar, '--socket', ELK_SERVER_ENDS_WITH_HOST]]);
        // Its standard input is a pipe this process holds: the server ends
        // when the pipe closes, which is when this process is gone.
        expect(streams).toEqual([['pipe', 'pipe', 'pipe']]);
        process.dispose();
    });

    it('starts no server once it was disposed while the start looked for a port', async () => {
        const spawned: string[][] = [];
        const spawn: SpawnFunction = (_command, args) => {
            spawned.push(args);
            return fakeChild('ELK Gzip-Framed Server listening on /127.0.0.1:5123');
        };
        const process = new ElkServerProcess({ jar }, spawn);

        const starting = process.ensureStarted();
        process.dispose();

        // A server started after the dispose had nobody to end it.
        expect(await starting).toBeUndefined();
        expect(spawned).toEqual([]);
    });

    it('gives the threads of the server a deep stack, unless the JVM options or the environment name one', () => {
        expect(ELK_SERVER_STACK).toBe('-Xss64m');
        expect(jvmArguments(undefined, {})).toEqual(['-Xss64m']);
        expect(jvmArguments('  -Xmx2g   -ea ', {})).toEqual(['-Xss64m', '-Xmx2g', '-ea']);
        expect(jvmArguments('-Xmx2g -Xss8m', {})).toEqual(['-Xmx2g', '-Xss8m']);
        expect(jvmArguments('-XX:ThreadStackSize=4096', {})).toEqual(['-XX:ThreadStackSize=4096']);
        // An argument would override what the JVM reads from the environment.
        expect(jvmArguments('-Xmx2g', { JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8 -Xss512k' })).toEqual(['-Xmx2g']);
        expect(jvmArguments('-Xmx2g', { JDK_JAVA_OPTIONS: '-XX:ThreadStackSize=2048' })).toEqual(['-Xmx2g']);
        expect(jvmArguments('-Xmx2g', { JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8' })).toEqual(['-Xss64m', '-Xmx2g']);
    });

    describe('when the server says a layout overflowed its stack', () => {
        /** What java.util.logging prints for the error the server caught. */
        const OVERFLOW = 'SEVERE: [3] Error: null\njava.lang.StackOverflowError\n\tat org.eclipse.elk.alg.common.networksimplex.NetworkSimplex.tightTreeDFS(NetworkSimplex.java:412)\n';
        const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 10));
        function started(): { process: ElkServerProcess; children: any[] } {
            const children: any[] = [];
            const spawn: SpawnFunction = () => {
                const child = fakeChild(`ELK Server listening on /127.0.0.1:${5300 + children.length}`);
                children.push(child);
                return child;
            };
            return { process: new ElkServerProcess({ jar }, spawn), children };
        }
        /** A layout in flight on `child`: it ends when told to, or fails when the server is ended. */
        function inFlight(child: any): { layout: () => Promise<string>; answer: () => void } {
            let answer: () => void = () => undefined;
            const layout = (): Promise<string> =>
                new Promise<string>((resolve, reject) => {
                    answer = () => resolve('laid out');
                    child.once('exit', () => reject(new Error('the ELK server closed the connection')));
                });
            return { layout, answer: () => answer() };
        }
        let said: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        });
        afterEach(() => said.mockRestore());

        it('ends it at once when it was asked nothing else, and the next layout starts another', async () => {
            const { process, children } = started();
            expect(await process.ensureStarted()).toBe(5300);
            children[0].stderr.write(OVERFLOW);
            await settle();

            expect(children[0].killed).toBe(true);
            expect(said.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/ran out of stack on a layout/);
            expect(await process.ensureStarted()).toBe(5301);
            process.dispose();
        });

        it('lets it answer the other layouts first, then ends the one that overflowed with the reason', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;
            const deep = inFlight(children[0]);
            const other = inFlight(children[0]);
            const overflowed = process.during(port, deep.layout);
            const answered = process.during(port, other.layout);
            const outcome = overflowed.then(() => 'laid out', error => String(error.message));
            children[0].stderr.write(OVERFLOW);
            await settle();

            // Still answering the other diagram, and no longer the server new layouts go to.
            expect(children[0].killed).toBe(false);
            expect(await process.ensureStarted()).toBe(5301);
            expect(children[1].killed).toBe(false);

            other.answer();
            await expect(answered).resolves.toBe('laid out');
            await expect(outcome).resolves.toBe(ELK_SERVER_OUT_OF_STACK);
            expect(children[0].killed).toBe(true);
            expect(children[1].killed).toBe(false);
            process.dispose();
            expect(children[1].killed).toBe(true);
        });

        it('ends only a server that did not start, and not one retired before it that still answers', async () => {
            const children: any[] = [];
            // The first server listens. The one started after it never says so.
            const spawn: SpawnFunction = () => {
                const child = fakeChild(children.length === 0 ? 'ELK Server listening on /127.0.0.1:5300' : undefined);
                children.push(child);
                return child;
            };
            const process = new ElkServerProcess({ jar }, spawn, 30);
            const port = (await process.ensureStarted())!;
            const deep = inFlight(children[0]);
            const other = inFlight(children[0]);
            const overflowed = process.during(port, deep.layout).then(() => 'laid out', error => String(error.message));
            const answered = process.during(port, other.layout);
            children[0].stderr.write(OVERFLOW);
            await settle();

            // Retired, and still on the other diagram's layout.
            expect(await process.ensureStarted()).toBeUndefined();
            expect(children).toHaveLength(2);
            expect(children[1].killed).toBe(true);
            expect(children[0].killed).toBe(false);

            other.answer();
            await expect(answered).resolves.toBe('laid out');
            await expect(overflowed).resolves.toBe(ELK_SERVER_OUT_OF_STACK);
            process.dispose();
        });

        it('does not end a layout still running because the one that overflowed timed out first', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;
            const slow = inFlight(children[0]);
            const answered = process.during(port, slow.layout);
            const timedOut = process.during(port, () => new Promise<string>((_, reject) => setTimeout(() => reject(new Error('the ELK server took longer than 20 ms')), 20)));
            const outcome = timedOut.then(() => 'laid out', error => String(error.message));
            children[0].stderr.write(OVERFLOW);

            await expect(outcome).resolves.toBe('the ELK server took longer than 20 ms');
            expect(children[0].killed).toBe(false);
            slow.answer();
            await expect(answered).resolves.toBe('laid out');
            // Retired, and with nothing left to answer.
            expect(children[0].killed).toBe(true);
            process.dispose();
        });

        it('ends a server a layout timed out on, which is still on that layout, and starts another for the next', async () => {
            const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const { process, children } = started();
                const port = (await process.ensureStarted())!;
                const timedOut = process.during(port, () => Promise.reject(new ElkServerTimeoutError(120_000)));

                await expect(timedOut).rejects.toThrow('the ELK server took longer than 120000 ms');
                expect(children[0].killed).toBe(true);
                expect(warned.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/still on the layout that timed out/);
                expect(await process.ensureStarted()).toBe(5301);
                expect(children[1].killed).toBe(false);
                process.dispose();
            } finally {
                warned.mockRestore();
            }
        });

        it('lets a server a layout timed out on answer the other layouts it was asked, then ends it', async () => {
            const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            try {
                const { process, children } = started();
                const port = (await process.ensureStarted())!;
                const other = inFlight(children[0]);
                const answered = process.during(port, other.layout);
                const timedOut = process.during(port, () => Promise.reject(new ElkServerTimeoutError(120_000)));

                await expect(timedOut).rejects.toBeInstanceOf(ElkServerTimeoutError);
                // Still answering the other diagram, and no longer the server new layouts go to.
                expect(children[0].killed).toBe(false);
                expect(await process.ensureStarted()).toBe(5301);

                other.answer();
                await expect(answered).resolves.toBe('laid out');
                expect(children[0].killed).toBe(true);
                expect(children[1].killed).toBe(false);
                process.dispose();
            } finally {
                warned.mockRestore();
            }
        });

        it('leaves a server that had less than a minute for the layout: a short timeout is a wish for elkjs, and a JVM ended at every layout never gets warm', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;
            expect(ELK_SERVER_STUCK_MS).toBe(60_000);

            await expect(process.during(port, () => Promise.reject(new ElkServerTimeoutError(5000)))).rejects.toBeInstanceOf(ElkServerTimeoutError);
            expect(children[0].killed).toBe(false);
            expect(await process.ensureStarted()).toBe(port);
            process.dispose();
        });

        it('does not end a layout still asked for when the one that timed out overflows later', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;
            const other = inFlight(children[0]);
            const answered = process.during(port, other.layout);
            await expect(process.during(port, () => Promise.reject(new ElkServerTimeoutError(5000)))).rejects.toBeInstanceOf(ElkServerTimeoutError);

            // The server is still on the layout that timed out, and now says it overflowed.
            children[0].stderr.write(OVERFLOW);
            await settle();
            expect(children[0].killed).toBe(false);

            other.answer();
            await expect(answered).resolves.toBe('laid out');
            // Retired by the overflow, and with nothing left to answer.
            expect(children[0].killed).toBe(true);
            process.dispose();
        });

        it('keeps a server whose layout failed otherwise: only one still at work is ended', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;

            await expect(process.during(port, () => Promise.reject(new Error('the ELK server closed the connection')))).rejects.toThrow();
            expect(children[0].killed).toBe(false);
            expect(await process.ensureStarted()).toBe(port);
            process.dispose();
        });

        it('hears the line when the pipe hands it over in pieces, and not the word inside another line', async () => {
            const { process, children } = started();
            await process.ensureStarted();
            children[0].stderr.write('WARNING: no layout provider for node StackOverflowErrorHandler (java.lang.StackOverflowError quoted)\n');
            await settle();
            expect(children[0].killed).toBe(false);

            children[0].stderr.write('SEVERE: [3] Error: null\njava.lang.StackOverf');
            await settle();
            expect(children[0].killed).toBe(false);
            children[0].stderr.write('lowError\n\tat org.eclipse.elk');
            await settle();
            expect(children[0].killed).toBe(true);
            process.dispose();
        });

        it('still ends a server out of heap at once, whatever it was asked', async () => {
            const { process, children } = started();
            const port = (await process.ensureStarted())!;
            const asked = inFlight(children[0]);
            const outcome = process.during(port, asked.layout).then(() => 'laid out', error => String(error.message));
            children[0].stderr.write('Exception in thread "pool-1-thread-2" java.lang.OutOfMemoryError: Java heap space\n');

            await expect(outcome).resolves.toBe('the ELK server closed the connection');
            expect(children[0].killed).toBe(true);
            process.dispose();
        });
    });

    it('starts again after the process died', async () => {
        const children: ChildProcess[] = [];
        const spawn: SpawnFunction = () => {
            const child = fakeChild(`ELK Server listening on /127.0.0.1:${5200 + children.length}`);
            children.push(child);
            return child;
        };
        const process = new ElkServerProcess({ jar }, spawn);

        expect(await process.ensureStarted()).toBe(5200);
        children[0].kill();
        expect(await process.ensureStarted()).toBe(5201);
        process.dispose();
    });

    it('gives up, without throwing, when there is no jar or the server never says it listens, and says which', async () => {
        const never = new ElkServerProcess({ jar }, () => fakeChild(undefined), 50);
        const nojar = new ElkServerProcess({ jar: path.join(__dirname, 'no-such.jar') }, () => fakeChild('listening on /127.0.0.1:1'));

        expect(await never.ensureStarted()).toBeUndefined();
        expect(await nojar.ensureStarted()).toBeUndefined();
        expect(never.failure).toBe('the ELK server did not start within 50 ms (is Java 17 or later installed?)');
        expect(nojar.failure).toMatch(/^no ELK server jar at .+no-such\.jar$/);
    });

    it('says a java that is not there could not be run, at once, not that the server was slow to start', async () => {
        const missing = (): ChildProcess => {
            const child = fakeChild(undefined);
            setTimeout(() => child.emit('error', new Error('spawn /opt/none/java ENOENT')), 5);
            return child;
        };
        const process = new ElkServerProcess({ jar, javaPath: '/opt/none/java' }, missing, 60_000);

        expect(await process.ensureStarted()).toBeUndefined();
        expect(process.failure).toBe('the ELK server could not be run with /opt/none/java (spawn /opt/none/java ENOENT; is Java 17 or later installed?)');
    });

    it('says a java that ends as it starts did so, with its last word, not that the server was slow to start', async () => {
        const tooOld = (): ChildProcess => {
            const child = fakeChild(undefined);
            setTimeout(() => {
                child.stderr!.write('Error: LinkageError occurred while loading main class\n\tjava.lang.UnsupportedClassVersionError: class file version 61.0\n');
                setTimeout(() => {
                    (child as any).exitCode = 1;
                    child.emit('exit', 1, null);
                }, 5);
            }, 5);
            return child;
        };
        const process = new ElkServerProcess({ jar }, tooOld, 60_000);

        expect(await process.ensureStarted()).toBeUndefined();
        expect(process.failure).toBe(
            'the ELK server exited with code 1 as it started (java.lang.UnsupportedClassVersionError: class file version 61.0); it needs Java 17 or later'
        );
    });

    it('names the exception of a JVM that ends as it starts, not the frame under it, and Java 17 only where that is the reason', async () => {
        const ending = (said: string) => (): ChildProcess => {
            const child = fakeChild(undefined);
            setTimeout(() => {
                // The exit comes first, the words after it.
                (child as any).exitCode = 1;
                child.emit('exit', 1, null);
                child.stderr!.write(said);
            }, 5);
            return child;
        };
        const java8 = new ElkServerProcess(
            { jar },
            ending('Exception in thread "main" java.lang.UnsupportedClassVersionError: Main has been compiled by a more recent version\n\tat java.lang.ClassLoader.defineClass1(Native Method)\n'),
            60_000
        );
        expect(await java8.ensureStarted()).toBeUndefined();
        expect(java8.failure).toBe(
            'the ELK server exited with code 1 as it started (Exception in thread "main" java.lang.UnsupportedClassVersionError: Main has been compiled by a more recent version); it needs Java 17 or later'
        );

        const option = new ElkServerProcess({ jar }, ending('Unrecognized option: -Xfoo\nError: Could not create the Java Virtual Machine.\nError: A fatal exception has occurred. Program will exit.\n'), 60_000);
        expect(await option.ensureStarted()).toBeUndefined();
        expect(option.failure).toBe('the ELK server exited with code 1 as it started (Unrecognized option: -Xfoo Error: Could not create the Java Virtual Machine.)');
    });

    it('has no failure to tell once a server runs', async () => {
        const process = new ElkServerProcess({ jar }, () => fakeChild('listening on /127.0.0.1:5310'));

        expect(await process.ensureStarted()).toBe(5310);
        expect(process.failure).toBeUndefined();
        process.dispose();
    });

    it('stays stopped once disposed', async () => {
        const process = new ElkServerProcess({ jar }, () => fakeChild('listening on /127.0.0.1:5300'));
        process.dispose();

        expect(await process.ensureStarted()).toBeUndefined();
    });
});

/** `count` nodes at the root, chained by edges. */
function chain(count: number): ElkNode {
    const children = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, width: 20, height: 10 }));
    const edges = children.slice(1).map((c, i) => ({ id: `e${i}`, sources: [`n${i}`], targets: [c.id] }));
    return { id: 'root', children, edges };
}

/** `count` nodes in a chain, each also read by every tenth node after it: edges that skip most of the layers. */
function longEdges(count: number): ElkNode {
    const graph = chain(count);
    for (let from = 0; from < count; from++) {
        for (let to = from + 10; to < count; to += 10) {
            graph.edges!.push({ id: `l${from}-${to}`, sources: [`n${from}`], targets: [`n${to}`] });
        }
    }
    return graph;
}

describe('the engine a graph goes to', () => {
    const elkjs = (): ELK & { calls: number } => {
        const elk: any = { calls: 0, layout: async (g: ElkNode) => { elk.calls++; return g; } };
        return elk;
    };
    const server = (port: number | undefined) => ({ starts: 0, ensureStarted: async function () { this.starts++; return port; } });

    it('counts nodes and edges at every depth', () => {
        expect(elkGraphSize({ id: 'r', children: [{ id: 'g', children: [{ id: 'x' }, { id: 'y' }], edges: [{ id: 'e', sources: ['x'], targets: ['y'] }] }] }))
            .toEqual({ nodes: 3, edges: 1 });
    });

    it('is the server for a graph elkjs is estimated to be slow on, under auto', () => {
        expect(goesToServer('auto', { elkjsMs: AUTO_ELKJS_BUDGET_MS, unpriced: 0 })).toBe(false);
        expect(goesToServer('auto', { elkjsMs: AUTO_ELKJS_BUDGET_MS + 1, unpriced: 0 })).toBe(true);
        expect(goesToServer('elk-server', { elkjsMs: 0, unpriced: 0 })).toBe(true);
        expect(goesToServer('elkjs', { elkjsMs: 3_600_000, unpriced: 0 })).toBe(false);
    });

    it('keeps the size rule for nodes the estimate has no time for, laid out by another algorithm', async () => {
        expect(goesToServer('auto', { elkjsMs: 0, unpriced: 150 })).toBe(false);
        expect(goesToServer('auto', { elkjsMs: 0, unpriced: 151 })).toBe(true);
        expect(goesToServer('elkjs', { elkjsMs: 0, unpriced: 5000 })).toBe(false);

        // A graph placed by forces, as the server has the algorithm: estimated at nothing, and large.
        const forced = (count: number): ElkNode => ({ ...chain(count), layoutOptions: { 'elk.algorithm': 'force' } });
        const js = elkjs();
        const sent: ElkNode[] = [];
        const elk = new SwitchingElk(js, server(5000), { engine: 'auto' }, async (_port, g) => { sent.push(g); return g; });
        await elk.layout(forced(100));
        await elk.layout(forced(200));

        expect(estimateElkLayout(forced(200)).elkjsMs).toBe(0);
        expect(js.calls).toBe(1);
        expect(sent.map(g => g.children!.length)).toEqual([200]);
    });

    it('keeps a small graph on elkjs and never starts the server for it', async () => {
        const js = elkjs();
        const java = server(5000);
        await new SwitchingElk(js, java, { engine: 'auto' }, async g => g).layout(chain(20));

        expect(estimateElkLayout(chain(20)).elkjsMs).toBeLessThan(AUTO_ELKJS_BUDGET_MS);
        expect(js.calls).toBe(1);
        expect(java.starts).toBe(0);
    });

    it('sends a graph elkjs would be slow on to the server', async () => {
        const js = elkjs();
        const sent: number[] = [];
        await new SwitchingElk(js, server(5000), { engine: 'auto' }, async (port, g) => { sent.push(port); return g; }).layout(longEdges(300));

        expect(estimateElkLayout(longEdges(300)).elkjsMs).toBeGreaterThan(AUTO_ELKJS_BUDGET_MS);
        expect(sent).toEqual([5000]);
        expect(js.calls).toBe(0);
    });

    it('chooses by what the graph costs, not by its size', async () => {
        // Two graphs of as many nodes and edges: one a chain, one whose edges skip most of its layers.
        const long = longEdges(300);
        const short = chain(300);
        for (let i = 0; short.edges!.length < long.edges!.length; i++) {
            short.edges!.push({ id: `s${i}`, sources: [`n${i % 299}`], targets: [`n${(i % 299) + 1}`] });
        }
        expect(elkGraphSize(short)).toEqual(elkGraphSize(long));
        expect(estimateElkLayout(long).elkjsMs).toBeGreaterThan(estimateElkLayout(short).elkjsMs * 10);
    });

    it('says what it estimated beside what the layout took', async () => {
        const said: string[] = [];
        const log = vi.spyOn(console, 'log').mockImplementation(line => void said.push(String(line)));
        try {
            await new SwitchingElk(elkjs(), server(5000), { engine: 'auto' }, async g => g).layout(chain(20));
            await new SwitchingElk(elkjs(), server(5000), { engine: 'elk-server' }, async (_port, g) => g).layout(chain(20));
        } finally {
            log.mockRestore();
        }
        expect(said[0]).toMatch(/^\[dialogram layout\] elkjs: 20 nodes, 19 edges in \d+ ms \(estimated \d+ ms\)$/);
        expect(said[1]).toMatch(/^\[dialogram layout\] ELK server: 20 nodes, 19 edges in \d+ ms \(estimated \d+ ms, elkjs \d+ ms\)$/);
    });

    it('keeps a graph on elkjs that asks for an algorithm the server has not, at any depth', async () => {
        const stress = { id: 'automaton', layoutOptions: { 'elk.algorithm': 'stress' }, children: [{ id: 'a' }, { id: 'b' }] };
        expect(serverCanLayOut(stress)).toBe(false);
        expect(serverCanLayOut({ id: 'r', children: [{ id: 'g', layoutOptions: { 'org.eclipse.elk.stress': 'x', 'elk.algorithm': 'org.eclipse.elk.stress' } }] })).toBe(false);
        expect(serverCanLayOut({ id: 'r', layoutOptions: { 'elk.algorithm': 'org.eclipse.elk.layered' }, children: [{ id: 'g', layoutOptions: { 'elk.algorithm': 'mrtree' } }] })).toBe(true);
        expect(serverCanLayOut(chain(3))).toBe(true);
        const js = elkjs();
        const java = server(5000);
        await new SwitchingElk(js, java, { engine: 'elk-server' }, async g => g).layout(stress);

        expect(js.calls).toBe(1);
        expect(java.starts).toBe(0);
    });

    it('asks the server through its process, which knows by it what the server has still to answer', async () => {
        const through: number[] = [];
        const tracking = { ...server(5000), during: async <T>(port: number, layout: () => Promise<T>): Promise<T> => { through.push(port); return layout(); } };
        const sent: ElkNode[] = [];
        await new SwitchingElk(elkjs(), tracking, { engine: 'elk-server' }, async (_port, g) => { sent.push(g); return g; }).layout(chain(3));

        expect(through).toEqual([5000]);
        expect(sent).toHaveLength(1);
    });

    it('falls back to elkjs when the server cannot start or fails, for a graph elkjs finishes in time', async () => {
        const noServer = elkjs();
        await new SwitchingElk(noServer, server(undefined), { engine: 'elk-server' }).layout(chain(3));
        const failing = elkjs();
        await new SwitchingElk(failing, server(5000), { engine: 'elk-server' }, async () => { throw new Error('down'); }).layout(chain(3));

        expect(noServer.calls).toBe(1);
        expect(failing.calls).toBe(1);
    });

    it('refuses a layout the server did not answer and elkjs would not finish within the minute', async () => {
        const js = elkjs();
        const graph = longEdges(300);
        const estimated = estimateElkLayout(graph).elkjsMs;
        const timedOut = async (): Promise<ElkNode> => { throw new Error('the ELK server took longer than 100 ms'); };
        const refused = new SwitchingElk(js, server(5000), { engine: 'auto', timeoutMs: 100 }, timedOut).layout(graph);

        await expect(refused).rejects.toBeInstanceOf(LayoutRefusedError);
        await expect(refused).rejects.toMatchObject({ estimateMs: estimated });
        await expect(refused).rejects.toThrow(/^Not laid out: the ELK server took longer than 100 ms, and elkjs would take about .+ for 300 nodes, \d+ edges, with every diagram waiting\.$/);
        expect(js.calls).toBe(0);
    });

    it('refuses it whatever the timeout of the server: a long one is no leave for elkjs to hold the host as long', async () => {
        const js = elkjs();
        const graph = longEdges(300);
        const failing = async (): Promise<ElkNode> => { throw new Error('the ELK server closed the connection'); };
        // The server had ten times what elkjs is estimated to need.
        const refused = new SwitchingElk(js, server(5000), { engine: 'auto', timeoutMs: 10 * estimateElkLayout(graph).elkjsMs }, failing).layout(graph);

        await expect(refused).rejects.toBeInstanceOf(LayoutRefusedError);
        expect(js.calls).toBe(0);
    });

    it('does not refuse by a short timeout a graph elkjs lays out within the minute', async () => {
        expect(ELKJS_BUDGET_MS).toBe(60_000);

        // The server is to hand over after 100 ms, and elkjs needs seconds.
        const js = elkjs();
        const graph = longEdges(60);
        const estimated = estimateElkLayout(graph).elkjsMs;
        expect(estimated).toBeGreaterThan(100);
        expect(estimated).toBeLessThan(ELKJS_BUDGET_MS);
        const timedOut = async (): Promise<ElkNode> => { throw new Error('the ELK server took longer than 100 ms'); };
        await new SwitchingElk(js, server(5000), { engine: 'elk-server', timeoutMs: 100 }, timedOut).layout(graph);

        expect(js.calls).toBe(1);
    });

    describe('with the rates of a product that measured its own layout', () => {
        // Its elkjs goes with the square of the nodes of a pass, where the platform's options are near linear.
        const rates: Readonly<Record<LayoutEngineName, LayoutRates>> = {
            elkjs: { msPerSpanUnit: 0, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 10 },
            'elk-server': { msPerSpanUnit: 0, msPerSpanUnitSquared: 0, msPerNode: 1, msPerNodeSquared: 0 }
        };

        it('chooses the engine by them: a chain the platform keeps on elkjs goes to the server', async () => {
            const js = elkjs();
            const sent: number[] = [];
            await new SwitchingElk(js, server(5000), { engine: 'auto', rates }, async (port, g) => { sent.push(port); return g; }).layout(chain(20));

            expect(estimateElkLayout(chain(20)).elkjsMs).toBeLessThan(AUTO_ELKJS_BUDGET_MS);
            expect(estimateElkLayout(chain(20), rates).elkjsMs).toBe(4000);
            expect(sent).toEqual([5000]);
            expect(js.calls).toBe(0);
        });

        it('refuses by them a layout the server did not answer, which the rates of the platform leave to elkjs', async () => {
            const graph = chain(100);
            expect(estimateElkLayout(graph).elkjsMs).toBeLessThan(ELKJS_BUDGET_MS);
            const timedOut = async (): Promise<ElkNode> => { throw new Error('the ELK server took longer than 100 ms'); };

            const byPlatform = elkjs();
            await new SwitchingElk(byPlatform, server(5000), { engine: 'elk-server', timeoutMs: 100 }, timedOut).layout(graph);
            const byProduct = elkjs();
            const refused = new SwitchingElk(byProduct, server(5000), { engine: 'elk-server', timeoutMs: 100, rates }, timedOut).layout(graph);

            expect(byPlatform.calls).toBe(1);
            await expect(refused).rejects.toBeInstanceOf(LayoutRefusedError);
            await expect(refused).rejects.toMatchObject({ estimateMs: 100_000 });
            await expect(refused).rejects.toThrow(/elkjs would take about 2 min for 100 nodes, 99 edges/);
            expect(byProduct.calls).toBe(0);
        });

        it('leaves a flat view of closed symbols to elkjs without Java, as large as one was measured, and no larger', async () => {
            const flat = { ...rates, elkjs: { ...rates.elkjs, unconnected: { msPerNode: 1, upTo: 1500 } } };
            const symbols = (count: number): ElkNode => ({ id: 'root', children: Array.from({ length: count }, (_, i) => ({ id: `n${i}` })) });
            const js = elkjs();
            const switching = new SwitchingElk(js, { ...server(undefined), failure: 'no Java' }, { engine: 'auto', rates: flat });

            await switching.layout(symbols(1500));
            expect(js.calls).toBe(1);
            expect(switching.serverFailure).toBe('no Java');
            await expect(switching.layout(symbols(2500))).rejects.toBeInstanceOf(LayoutRefusedError);
            await expect(new SwitchingElk(js, server(undefined), { engine: 'auto', rates }).layout(symbols(1500))).rejects.toBeInstanceOf(LayoutRefusedError);
            expect(js.calls).toBe(1);
        });

        it('says their estimate beside what the layout took', async () => {
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            try {
                await new SwitchingElk(elkjs(), server(5000), { engine: 'elk-server', rates }, async (_port, g) => g).layout(chain(20));
                expect(log.mock.calls.map(call => String(call[0])).join('\n')).toMatch(/ELK server: 20 nodes, 19 edges in \d+ ms \(estimated 20 ms, elkjs 4000 ms\)/);
            } finally {
                log.mockRestore();
            }
        });
    });

    describe('with no server to lay a graph out', () => {
        it('refuses the graph elkjs is not to take, and says why there is no server', async () => {
            const js = elkjs();
            const noJava = { ...server(undefined), failure: 'the ELK server could not be run with java (spawn java ENOENT; is Java 17 or later installed?)' };
            const refused = new SwitchingElk(js, noJava, { engine: 'auto' }).layout(longEdges(300));

            await expect(refused).rejects.toBeInstanceOf(LayoutRefusedError);
            await expect(refused).rejects.toThrow(
                /^Not laid out: the ELK server could not be run with java \(spawn java ENOENT; is Java 17 or later installed\?\), and elkjs would take about .+ for 300 nodes, \d+ edges, with every diagram waiting\.$/
            );
            expect(js.calls).toBe(0);
        });

        it('says so when the server gave no reason', async () => {
            const refused = new SwitchingElk(elkjs(), server(undefined), { engine: 'elk-server' }).layout(longEdges(300));

            await expect(refused).rejects.toThrow(/^Not laid out: the ELK server is not running, and elkjs would take about /);
        });

        it('still hands elkjs the graph it finishes in time', async () => {
            const js = elkjs();
            const graph = longEdges(60);
            expect(estimateElkLayout(graph).elkjsMs).toBeGreaterThan(AUTO_ELKJS_BUDGET_MS);
            await new SwitchingElk(js, server(undefined), { engine: 'auto' }).layout(graph);

            expect(js.calls).toBe(1);
        });
    });

    it('does not blame a choice of elkjs nobody made, for options that name no engine it knows', async () => {
        const refused = new SwitchingElk(elkjs(), server(5000), { engine: undefined as never }, async g => g).layout(longEdges(300));

        await expect(refused).rejects.toThrow(/^Not laid out: the ELK server was not asked, and elkjs would take about /);
    });

    describe('with elkjs chosen', () => {
        it('never asks for the server, and lays out what elkjs finishes in time', async () => {
            const js = elkjs();
            const java = server(5000);
            await new SwitchingElk(js, java, { engine: 'elkjs' }, async g => g).layout(longEdges(60));

            expect(js.calls).toBe(1);
            expect(java.starts).toBe(0);
        });

        it('refuses the graph elkjs would hold the host for, which is the server’s alone', async () => {
            const js = elkjs();
            const java = server(5000);
            const refused = new SwitchingElk(js, java, { engine: 'elkjs' }, async g => g).layout(longEdges(300));

            await expect(refused).rejects.toBeInstanceOf(LayoutRefusedError);
            await expect(refused).rejects.toThrow(/^Not laid out: the layout engine is set to elkjs, and elkjs would take about .+ for 300 nodes, \d+ edges, with every diagram waiting\.$/);
            expect(js.calls).toBe(0);
            expect(java.starts).toBe(0);
        });
    });

    it('refuses a graph of an algorithm the server has not when elkjs would hold the host for its layered part', async () => {
        const js = elkjs();
        const java = server(5000);
        const graph = longEdges(300);
        graph.children!.push({ id: 'automaton', layoutOptions: { 'elk.algorithm': 'stress' }, children: [{ id: 's0', width: 10, height: 10 }] });
        const refused = new SwitchingElk(js, java, { engine: 'elk-server' }, async g => g).layout(graph);

        await expect(refused).rejects.toThrow(/^Not laid out: the ELK server has not the algorithm this graph asks for, and elkjs would take about /);
        expect(java.starts).toBe(0);
    });
});

describe('the ELK factory a diagram server gets', () => {
    const defaults = { algorithms: ['layered'], defaultLayoutOptions: {} };

    it('is plain elkjs for a product that ships no server', () => {
        expect(createElkFactory(defaults)()).not.toBeInstanceOf(SwitchingElk);
    });

    it('is the switch with elkjs chosen too: elkjs lays out, and what it is not to take is refused', async () => {
        const elk = createElkFactory(defaults, { engine: 'elkjs', jar: '/no/such.jar' });

        expect(elk()).toBeInstanceOf(SwitchingElk);
        // elkjs itself: with no jar at that path, a server could not have answered.
        const laidOut = await elk().layout({ id: 'root', children: [{ id: 'a', width: 10, height: 10 }] });
        expect(laidOut.children?.[0].x).toBeTypeOf('number');
        // Plain elkjs would have started on this one.
        await expect(elk().layout(longEdges(300))).rejects.toThrow(/^Not laid out: the layout engine is set to elkjs/);
    });

    it('is the switch otherwise, every session sharing one process per jar and JVM', () => {
        const options = { engine: 'auto' as const, jar: '/x.jar', javaOpts: '-Xmx1g' };

        expect(createElkFactory(defaults, options)()).toBeInstanceOf(SwitchingElk);
        expect(sharedElkServerProcess(options)).toBe(sharedElkServerProcess({ ...options }));
        expect(sharedElkServerProcess(options)).not.toBe(sharedElkServerProcess({ ...options, javaOpts: '-Xmx4g' }));
        disposeElkServers();
    });

    it('stops, when an activation ends, the processes only it used, not those of another product', () => {
        const first = {};
        const second = {};
        const own = { engine: 'auto' as const, jar: '/first.jar' };
        const shared = { engine: 'auto' as const, jar: '/shared.jar' };
        const other = { engine: 'auto' as const, jar: '/second.jar' };
        const ownProcess = sharedElkServerProcess(own, first);
        const sharedProcess = sharedElkServerProcess(shared, first);
        expect(sharedElkServerProcess(shared, second)).toBe(sharedProcess);
        const otherProcess = sharedElkServerProcess(other, second);
        const ownerless = sharedElkServerProcess({ engine: 'auto', jar: '/no-owner.jar' });
        // Asked for without an owner, then by an activation that ends: the first caller still uses it.
        const alsoOwnerless = sharedElkServerProcess({ engine: 'auto', jar: '/both.jar' });
        expect(sharedElkServerProcess({ engine: 'auto', jar: '/both.jar' }, second)).toBe(alsoOwnerless);
        const stopped = new Set<unknown>();
        for (const process of [ownProcess, sharedProcess, otherProcess, ownerless, alsoOwnerless]) {
            vi.spyOn(process, 'dispose').mockImplementation(() => void stopped.add(process));
        }

        disposeElkServers(first);
        expect([...stopped]).toEqual([ownProcess]);
        // Asked for again, it is a new process.
        const again = sharedElkServerProcess(own, first);
        expect(again).not.toBe(ownProcess);

        disposeElkServers(second);
        expect(stopped).toEqual(new Set([ownProcess, sharedProcess, otherProcess]));

        // A process a caller asked for without an owner ends only with a call that names none.
        expect(stopped.has(alsoOwnerless)).toBe(false);
        vi.spyOn(again, 'dispose').mockImplementation(() => void stopped.add(again));
        disposeElkServers();
        expect(stopped).toEqual(new Set([ownProcess, sharedProcess, otherProcess, ownerless, alsoOwnerless, again]));
    });
});

describe('a layout that was refused', () => {
    /** A chain of three tasks, the last reading two values, as the layout engine reads a diagram. */
    function diagram(): { modelState: any; root: any; byId: Map<string, any>; positions: () => Array<{ x: number; y: number } | undefined> } {
        const nodes = Array.from({ length: 3 }, (_, i) => ({
            id: `node:n${i}`, kind: 'task', label: `n${i}`, scope: 'root',
            ports: [
                { id: `p:n${i}:in`, name: 'in', direction: 'in' },
                ...(i === 2 ? [{ id: `p:n${i}:also`, name: 'also', direction: 'in' }] : []),
                { id: `p:n${i}:out`, name: 'out', direction: 'out' }
            ]
        }));
        const edges = [
            ...nodes.slice(1).map((_, i) => ({ id: `e${i}`, from: `p:n${i}:out`, to: `p:n${i + 1}:in`, scope: 'root' })),
            { id: 'e-also', from: 'p:n0:out', to: 'p:n2:also', scope: 'root' }
        ];
        const root: any = convertToGModelRoot(new GraphGModelSource().transform({ version: '1', graph: { id: 'wf:chain', nodes, edges } } as any) as any);
        const byId = new Map<string, any>();
        const index = (e: any): void => { byId.set(e.id, e); (e.children ?? []).forEach(index); };
        index(root);
        const taskNodes = [...byId.values()].filter(e => e.type?.startsWith?.('node'));
        return {
            modelState: { root, index: { get: (id: string) => byId.get(id), findByClass: (id: string) => byId.get(id) } },
            root,
            byId,
            positions: () => taskNodes.map(e => (e.position ? { ...e.position } : undefined))
        };
    }
    const refusal = (): LayoutRefusedError => new LayoutRefusedError('Not laid out: the ELK server took longer than 100 ms.', 900_000);
    const refusing = (): any => {
        const elk: any = { calls: 0, layout: async () => { elk.calls++; throw refusal(); }, terminateWorker: () => undefined };
        return elk;
    };
    const engineOf = (elk: any, modelState: any, dispatched: any[] = []): WorkflowElkLayoutEngine =>
        new WorkflowElkLayoutEngine(() => elk, new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState, { dispatch: async (action: any) => void dispatched.push(action) } as any);

    it('is told on the status line of the diagram, moves nothing, and fails the layout', async () => {
        const { modelState, positions } = diagram();
        const before = positions();
        const dispatched: any[] = [];

        await expect(engineOf(refusing(), modelState, dispatched).layout()).rejects.toBeInstanceOf(LayoutRefusedError);

        expect(dispatched).toEqual([{ kind: 'status', severity: 'ERROR', message: 'Not laid out: the ELK server took longer than 100 ms.' }]);
        expect(positions()).toEqual(before);
    });

    it('says nothing on the status line for a layout that failed otherwise', async () => {
        const { modelState } = diagram();
        const failing: any = { layout: async () => { throw new Error('elk went wrong'); }, terminateWorker: () => undefined };
        const dispatched: any[] = [];

        await expect(engineOf(failing, modelState, dispatched).layout()).rejects.toThrow('elk went wrong');
        expect(dispatched).toEqual([]);
    });

    it('is refused at the probe of a Free Ports layout: the engines are asked once, and the reader told once', async () => {
        const { modelState, root } = diagram();
        root.layoutOptions = { [PORT_ORDER_OPTION]: PORT_ORDER_FREE };
        const elk = refusing();
        const dispatched: any[] = [];

        await expect(engineOf(elk, modelState, dispatched).layout()).rejects.toBeInstanceOf(LayoutRefusedError);

        // The layout after the probe would wait the server's timeout a second time.
        expect(elk.calls).toBe(1);
        expect(dispatched).toHaveLength(1);
    });

    it('still lays out when the probe of a Free Ports layout fails otherwise', async () => {
        const { modelState, root } = diagram();
        root.layoutOptions = { [PORT_ORDER_OPTION]: PORT_ORDER_FREE };
        const real = new (ElkConstructor as any)({ algorithms: ['layered'] });
        let calls = 0;
        const flaky: any = { layout: async (graph: ElkNode) => { if (calls++ === 0) { throw new Error('probe went wrong'); } return real.layout(graph); }, terminateWorker: () => undefined };

        await engineOf(flaky, modelState).layout();
        expect(calls).toBe(2);
    });

    it('leaves the ports where they were drawn, when the layout was to put them back in the order of the source', async () => {
        const { modelState, root, byId } = diagram();
        // Drawn in another order than declared, as a Free Ports layout leaves them.
        const first = byId.get('n2_port_in');
        const second = byId.get('n2_port_also');
        [first.position, second.position] = [{ ...second.position }, { ...first.position }];
        const drawn = [{ ...first.position }, { ...second.position }];
        expect(drawn[0].y).toBeGreaterThan(drawn[1].y);
        root.layoutOptions = { [PORT_ORDER_OPTION]: PORT_ORDER_DECLARED };

        await expect(engineOf(refusing(), modelState).layout()).rejects.toBeInstanceOf(LayoutRefusedError);
        expect([first.position, second.position]).toEqual(drawn);

        // The layout that runs does put them back.
        await engineOf(new (ElkConstructor as any)({ algorithms: ['layered'] }), modelState).layout();
        expect(first.position.y).toBeLessThan(second.position.y);
    });

    it('leaves every edge its route, and no node the constraints of the layout that did not run', async () => {
        const { modelState, root, byId } = diagram();
        const routed = byId.get('e0');
        const manual = byId.get('e1');
        routed.routingPoints = [{ x: 10, y: 20 }, { x: 30, y: 20 }];
        manual.routingPoints = [{ x: 50, y: 60 }];
        manual.args = { ...(manual.args ?? {}), 'cal:manualRoute': true };
        const optionsBefore = JSON.stringify([...byId.values()].map(e => e.layoutOptions));

        await expect(runBoundaryFlowLayout(root, engineOf(refusing(), modelState))).rejects.toBeInstanceOf(LayoutRefusedError);

        expect(routed.routingPoints).toEqual([{ x: 10, y: 20 }, { x: 30, y: 20 }]);
        expect(manual.routingPoints).toEqual([{ x: 50, y: 60 }]);
        expect(manual.args['cal:manualRoute']).toBe(true);
        expect(byId.get('e-also').routingPoints ?? []).toEqual([]);
        expect(JSON.stringify([...byId.values()].map(e => e.layoutOptions))).toBe(optionsBefore);
    });

    it('lets a layout that runs replace the routes it cleared', async () => {
        const { root, byId } = diagram();
        const edge = byId.get('e0');
        edge.routingPoints = [{ x: 10, y: 20 }];
        edge.args = { ...(edge.args ?? {}), 'cal:manualRoute': true };

        await layoutFromClearedRoutes(root, async () => {
            expect(edge.routingPoints).toBeUndefined();
            edge.routingPoints = [{ x: 1, y: 2 }];
        });

        expect(edge.routingPoints).toEqual([{ x: 1, y: 2 }]);
        expect(edge.args['cal:manualRoute']).toBeUndefined();
    });
});

const JAR = path.resolve(__dirname, '../resources/elk-server/elk-server-0.4.0-all.jar');
describe.skipIf(javaMajor() < 17 || !existsSync(JAR))('the shipped ELK server', () => {
    // A socket server hears nothing of the process that started it. One
    // whose host was killed (a window that crashed, an extension host ended
    // by force) stayed for good, with its heap.
    it('ends when the process that started it is killed, and stays while that one lives', async () => {
        const port = await new Promise<number>((resolve, reject) => {
            const probe = createServer();
            probe.once('error', reject);
            probe.listen(0, '127.0.0.1', () => {
                const address = probe.address();
                probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
            });
        });
        // A host of its own, to kill: it starts the server as the platform
        // does, says the server's pid once it listens, and stays.
        const host = spawnProcess(process.execPath, ['-e', `
            const cp = require('node:child_process');
            const { java, args, stdio, port } = JSON.parse(process.argv[1]);
            const child = cp.spawn(java, args, { env: { ...process.env, ELK_SERVER_HOST: '127.0.0.1', ELK_SERVER_PORT: String(port) }, stdio });
            let said = false;
            child.stderr.on('data', data => {
                if (!said && /listening/.test(String(data))) { said = true; process.stdout.write('ready ' + child.pid + '\\n'); }
            });
            child.stdout.on('data', () => undefined);
            setInterval(() => undefined, 1000);
        `, JSON.stringify({ java: javaCommand(), ...elkServerStart(JAR, '-Xmx256m'), port })], { stdio: ['ignore', 'pipe', 'inherit'] });
        // The server is nobody's child once its host is killed. Where nothing
        // takes such a process over (a container with no init), it stays in
        // the table as ended and not collected, which is gone all the same.
        const runs = (pid: number): boolean => {
            try {
                process.kill(pid, 0);
            } catch {
                return false;
            }
            try {
                return !/^\d+ \(.*\) Z /s.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
            } catch {
                return true;
            }
        };
        let server: number | undefined;
        try {
            server = await new Promise<number>((resolve, reject) => {
                const late = setTimeout(() => reject(new Error('the server did not start in 30 s')), 30_000);
                host.stdout!.on('data', data => {
                    const said = /ready (\d+)/.exec(String(data));
                    if (said) {
                        clearTimeout(late);
                        resolve(Number(said[1]));
                    }
                });
                host.once('exit', code => reject(new Error(`the host ended with ${code} before the server started`)));
            });
            await new Promise(resolve => setTimeout(resolve, 500));
            expect(runs(server)).toBe(true);

            host.kill('SIGKILL');

            const pid = server;
            await vi.waitFor(() => expect(runs(pid)).toBe(false), { timeout: 10_000, interval: 100 });
        } finally {
            host.kill('SIGKILL');
            if (server !== undefined && runs(server)) {
                process.kill(server, 'SIGKILL');
            }
        }
    }, 60_000);

    it('lays out a diagram through the platform’s layout engine', async () => {
        // Braces in every id, which the server's plain mode would hang on.
        const nodes = Array.from({ length: 12 }, (_, i) => ({
            id: `node:n{${i}}`, kind: 'task', label: `n{${i}}`, scope: 'root',
            ports: [{ id: `p:n{${i}}:in`, name: 'in', direction: 'in' }, { id: `p:n{${i}}:out`, name: 'out', direction: 'out' }]
        }));
        const edges = nodes.slice(1).map((n, i) => ({ id: `e{${i}}`, from: `p:n{${i}}:out`, to: `p:n{${i + 1}}:in`, scope: 'root' }));
        const root: any = convertToGModelRoot(new GraphGModelSource().transform({ version: '1', graph: { id: 'wf:chain', nodes, edges } } as any) as any);
        const byId = new Map<string, any>();
        const index = (e: any): void => { byId.set(e.id, e); (e.children ?? []).forEach(index); };
        index(root);
        const modelState: any = { root, index: { get: (id: string) => byId.get(id), findByClass: (id: string) => byId.get(id) } };
        const process = new ElkServerProcess({ jar: JAR, javaOpts: '-Xmx512m' });
        const elkjs = new (ElkConstructor as any)({ algorithms: ['layered'] });
        let elkjsCalls = 0;
        const counted = { ...elkjs, layout: (g: ElkNode, a?: any) => { elkjsCalls++; return elkjs.layout(g, a); }, terminateWorker: () => elkjs.terminateWorker() };
        const engine = new WorkflowElkLayoutEngine(
            () => new SwitchingElk(counted, process, { engine: 'elk-server' }),
            new DefaultElementFilter(),
            new WorkflowLayoutConfigurator(),
            modelState
        );
        try {
            await engine.layout();
        } finally {
            process.dispose();
        }

        const xs = [...byId.values()].filter(e => e.type?.startsWith?.('node')).map(e => e.position?.x ?? 0);
        // Laid out left to right along the chain, by the server alone.
        expect(elkjsCalls).toBe(0);
        expect(new Set(xs).size).toBe(12);
        expect(Math.max(...xs)).toBeGreaterThan(Math.min(...xs));
    }, 60_000);
});
