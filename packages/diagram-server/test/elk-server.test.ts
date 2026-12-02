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
import { spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ElkConstructor from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode } from 'elkjs';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { FRAME_HEADER_BYTES, FRAME_MAGIC, encodeFrame, layoutOnServer } from '../src/server/elk-server/elk-server-client';
import { ElkServerProcess, type SpawnFunction } from '../src/server/elk-server/elk-server-process';
import { AUTO_ELKJS_BUDGET_MS, LayoutRefusedError, SwitchingElk, elkGraphSize, goesToServer, serverCanLayOut } from '../src/server/elk-server/switching-elk';
import { estimateElkLayout } from '../src/server/layout-cost';
import { createElkFactory, disposeElkServers, sharedElkServerProcess } from '../src/server/elk-server/index';
import { GraphGModelSource } from '../src/model/graph-gmodel-source';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { javaMajor } from './java-version';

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
        const spawn: SpawnFunction = (_command, args) => {
            spawned.push(args);
            return fakeChild('ELK Gzip-Framed Server listening on /127.0.0.1:5123');
        };
        const process = new ElkServerProcess({ jar, javaOpts: '-Xmx1g' }, spawn);

        const [first, second] = await Promise.all([process.ensureStarted(), process.ensureStarted()]);

        expect(first).toBe(5123);
        expect(second).toBe(5123);
        expect(spawned).toEqual([['-Xmx1g', '-jar', jar, '--socket']]);
        process.dispose();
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

    it('gives up, without throwing, when there is no jar or the server never says it listens', async () => {
        const never = new ElkServerProcess({ jar }, () => fakeChild(undefined), 50);
        const nojar = new ElkServerProcess({ jar: path.join(__dirname, 'no-such.jar') }, () => fakeChild('listening on /127.0.0.1:1'));

        expect(await never.ensureStarted()).toBeUndefined();
        expect(await nojar.ensureStarted()).toBeUndefined();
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
        expect(goesToServer('auto', { elkjsMs: AUTO_ELKJS_BUDGET_MS })).toBe(false);
        expect(goesToServer('auto', { elkjsMs: AUTO_ELKJS_BUDGET_MS + 1 })).toBe(true);
        expect(goesToServer('elk-server', { elkjsMs: 0 })).toBe(true);
        expect(goesToServer('elkjs', { elkjsMs: 3_600_000 })).toBe(false);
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

    it('falls back to elkjs when the server cannot start or fails, for a graph elkjs finishes in time', async () => {
        const noServer = elkjs();
        await new SwitchingElk(noServer, server(undefined), { engine: 'elk-server' }).layout(chain(3));
        const failing = elkjs();
        await new SwitchingElk(failing, server(5000), { engine: 'elk-server' }, async () => { throw new Error('down'); }).layout(chain(3));

        expect(noServer.calls).toBe(1);
        expect(failing.calls).toBe(1);
    });

    it('refuses a layout the server did not answer and elkjs would not finish within the same time', async () => {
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

    it('leaves the same graph to elkjs when elkjs is estimated to finish within the time the server had', async () => {
        const js = elkjs();
        const graph = longEdges(300);
        const failing = async (): Promise<ElkNode> => { throw new Error('the ELK server closed the connection'); };
        await new SwitchingElk(js, server(5000), { engine: 'auto', timeoutMs: estimateElkLayout(graph).elkjsMs }, failing).layout(graph);

        expect(js.calls).toBe(1);
    });

    it('never refuses a graph when there is no server to ask: elkjs is all there is', async () => {
        const js = elkjs();
        await new SwitchingElk(js, server(undefined), { engine: 'auto', timeoutMs: 1 }).layout(longEdges(300));

        expect(js.calls).toBe(1);
    });
});

describe('the ELK factory a diagram server gets', () => {
    const defaults = { algorithms: ['layered'], defaultLayoutOptions: {} };

    it('is plain elkjs without a server, or with elkjs chosen', () => {
        expect(createElkFactory(defaults)()).not.toBeInstanceOf(SwitchingElk);
        expect(createElkFactory(defaults, { engine: 'elkjs', jar: '/x.jar' })()).not.toBeInstanceOf(SwitchingElk);
    });

    it('is the switch otherwise, every session sharing one process per jar and JVM', () => {
        const options = { engine: 'auto' as const, jar: '/x.jar', javaOpts: '-Xmx1g' };

        expect(createElkFactory(defaults, options)()).toBeInstanceOf(SwitchingElk);
        expect(sharedElkServerProcess(options)).toBe(sharedElkServerProcess({ ...options }));
        expect(sharedElkServerProcess(options)).not.toBe(sharedElkServerProcess({ ...options, javaOpts: '-Xmx4g' }));
        disposeElkServers();
    });
});

describe('a layout that was refused', () => {
    /** A chain of three tasks, as the layout engine reads a diagram. */
    function diagram(): { modelState: any; positions: () => Array<{ x: number; y: number } | undefined> } {
        const nodes = Array.from({ length: 3 }, (_, i) => ({
            id: `node:n${i}`, kind: 'task', label: `n${i}`, scope: 'root',
            ports: [{ id: `p:n${i}:in`, name: 'in', direction: 'in' }, { id: `p:n${i}:out`, name: 'out', direction: 'out' }]
        }));
        const edges = nodes.slice(1).map((_, i) => ({ id: `e${i}`, from: `p:n${i}:out`, to: `p:n${i + 1}:in`, scope: 'root' }));
        const root: any = convertToGModelRoot(new GraphGModelSource().transform({ version: '1', graph: { id: 'wf:chain', nodes, edges } } as any) as any);
        const byId = new Map<string, any>();
        const index = (e: any): void => { byId.set(e.id, e); (e.children ?? []).forEach(index); };
        index(root);
        const taskNodes = [...byId.values()].filter(e => e.type?.startsWith?.('node'));
        return {
            modelState: { root, index: { get: (id: string) => byId.get(id), findByClass: (id: string) => byId.get(id) } },
            positions: () => taskNodes.map(e => (e.position ? { ...e.position } : undefined))
        };
    }

    it('is told on the status line of the diagram, moves nothing, and fails the layout', async () => {
        const { modelState, positions } = diagram();
        const before = positions();
        const refusing: any = { layout: async () => { throw new LayoutRefusedError('Not laid out: the ELK server took longer than 100 ms.', 900_000); }, terminateWorker: () => undefined };
        const dispatched: any[] = [];
        const dispatcher: any = { dispatch: async (action: any) => void dispatched.push(action) };
        const engine = new WorkflowElkLayoutEngine(() => refusing, new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState, dispatcher);

        await expect(engine.layout()).rejects.toBeInstanceOf(LayoutRefusedError);

        expect(dispatched).toEqual([{ kind: 'status', severity: 'ERROR', message: 'Not laid out: the ELK server took longer than 100 ms.' }]);
        expect(positions()).toEqual(before);
    });

    it('says nothing on the status line for a layout that failed otherwise', async () => {
        const { modelState } = diagram();
        const failing: any = { layout: async () => { throw new Error('elk went wrong'); }, terminateWorker: () => undefined };
        const dispatched: any[] = [];
        const engine = new WorkflowElkLayoutEngine(() => failing, new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState, { dispatch: async (action: any) => void dispatched.push(action) } as any);

        await expect(engine.layout()).rejects.toThrow('elk went wrong');
        expect(dispatched).toEqual([]);
    });
});

const JAR = path.resolve(__dirname, '../resources/elk-server/elk-server-0.3.0-all.jar');
describe.skipIf(javaMajor() < 17 || !existsSync(JAR))('the shipped ELK server', () => {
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
