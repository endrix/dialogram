/**
 * Transport coverage for RunEventStreamClient (Round 8).
 *
 * The extension host's @vscode/proxy-agent stalls SSE over the patched `http`
 * module (200 then zero data). The raw-socket transport bypasses it. Both
 * transports must deliver every event; the socket path must correctly de-chunk
 * an HTTP/1.1 `transfer-encoding: chunked` SSE body.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    RunEventStreamClient,
    urlForLog,
    streamLogKind,
    type RunStreamEvent,
    type RunEventStreamTransport
} from '../src/run-event-stream-client';

const HOST = '127.0.0.1';

function eventScript(): RunStreamEvent[] {
    return [
        { type: 'run.started' },
        { type: 'agent.message.start', instance: 'n1' },
        { type: 'agent.message.delta', instance: 'n1', field: 'reasoning', delta: 'Deciding…' },
        { type: 'agent.message.delta', instance: 'n1', delta: 'Emitting count ' },
        { type: 'agent.tool_call', instance: 'n1', name: 'read_config' },
        { type: 'agent.message.delta', instance: 'n1', delta: '= 3.' },
        { type: 'agent.message.end', instance: 'n1' },
        { type: 'agent.message.start', instance: 'n2' },
        { type: 'agent.message.delta', instance: 'n2', delta: 'Received value 3. ' },
        { type: 'agent.tool_call', instance: 'n2', name: 'print_output' },
        { type: 'agent.message.delta', instance: 'n2', delta: 'Printing to sink.' },
        { type: 'agent.message.end', instance: 'n2' },
        { type: 'run.finished' }
    ];
}

/** Node http SSE server → chunked transfer-encoding (exercises the de-chunker). */
function startChunkedSse(): Promise<{ port: number; emitAll: () => void; close: () => void }> {
    const clients: http.ServerResponse[] = [];
    const history: string[] = [];
    const server = http.createServer((req, res) => {
        if (!(req.url || '').startsWith('/events')) {
            res.writeHead(404).end('not found');
            return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        for (const frame of history) res.write(frame);
        clients.push(res);
        req.on('close', () => {
            const i = clients.indexOf(res);
            if (i !== -1) clients.splice(i, 1);
        });
    });
    const emit = (event: RunStreamEvent): void => {
        const frame = `data: ${JSON.stringify(event)}\n\n`;
        history.push(frame);
        for (const res of clients) res.write(frame);
    };
    return new Promise(resolve => {
        server.listen(0, HOST, () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({
                port,
                emitAll: () => { let d = 0; for (const ev of eventScript()) { setTimeout(() => emit(ev), d); d += 10; } },
                close: () => {
                    for (const res of clients.splice(0)) { try { res.end(); } catch { /* noop */ } }
                    server.close();
                }
            });
        });
    });
}

const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

async function collect(transport: RunEventStreamTransport): Promise<RunStreamEvent[]> {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-transport-'));
    const sse = await startChunkedSse();
    cleanups.push(() => sse.close());
    const discoveryFilePath = path.join(outDir, 'run.wf-stream.live.json');
    await fs.writeFile(
        discoveryFilePath,
        JSON.stringify({ host: HOST, port: sse.port, eventsUrl: `http://${HOST}:${sse.port}/events` }),
        'utf-8'
    );

    const events: RunStreamEvent[] = [];
    const client = new RunEventStreamClient({
        discoveryFilePath,
        onEvent: e => events.push(e),
        discoveryPollMs: 25,
        transport,
        stallFallbackMs: 300
    });
    cleanups.push(() => client.stop());
    client.start();
    sse.emitAll();

    const deadline = Date.now() + 5000;
    while (events.length < 13 && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 20));
    }
    return events;
}

describe('RunEventStreamClient transports', () => {
    it('http transport receives all 13 events', async () => {
        const events = await collect('http');
        expect(events.length).toBe(13);
        expect(events[0]).toMatchObject({ type: 'run.started' });
        expect(events.at(-1)).toMatchObject({ type: 'run.finished' });
    });

    it('raw-socket transport de-chunks and receives all 13 events', async () => {
        const events = await collect('socket');
        expect(events.length).toBe(13);
        expect(events[0]).toMatchObject({ type: 'run.started' });
        expect(events.at(-1)).toMatchObject({ type: 'run.finished' });
        expect(events.filter(e => e.type === 'agent.message.start').map(e => e.instance)).toEqual(['n1', 'n2']);
    });
});

describe('RunEventStreamClient stopping', () => {
    it('stops a request still waiting for its response without an uncaught error', async () => {
        // A server that takes the request and never answers: the client is
        // stopped mid-request, and destroying the request emits 'error'.
        const requests: http.IncomingMessage[] = [];
        const server = http.createServer((req) => void requests.push(req));
        await new Promise<void>((r) => server.listen(0, HOST, () => r()));
        const port = (server.address() as { port: number }).port;
        cleanups.push(() => { server.closeAllConnections(); server.close(); });
        const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-transport-'));
        const discoveryFilePath = path.join(outDir, 'run.wf-stream.live.json');
        await fs.writeFile(discoveryFilePath, JSON.stringify({ host: HOST, port }), 'utf-8');
        const disconnects = vi.fn();
        const client = new RunEventStreamClient({ discoveryFilePath, onEvent: () => {}, transport: 'http', onDisconnect: disconnects });
        client.start();
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        client.stop();
        // Vitest fails the run on an uncaught exception; give one the time to land.
        await new Promise((r) => setTimeout(r, 50));
        expect(disconnects).not.toHaveBeenCalled();
    });

    it('reports a dropped connection before trying again', async () => {
        const sse = await startChunkedSse();
        cleanups.push(() => sse.close());
        const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-transport-'));
        const discoveryFilePath = path.join(outDir, 'run.wf-stream.live.json');
        await fs.writeFile(discoveryFilePath, JSON.stringify({ host: HOST, port: sse.port }), 'utf-8');
        const disconnects = vi.fn();
        const client = new RunEventStreamClient({ discoveryFilePath, onEvent: () => {}, transport: 'http', discoveryPollMs: 25, onDisconnect: disconnects });
        cleanups.push(() => client.stop());
        client.start();
        await new Promise((r) => setTimeout(r, 100));
        sse.close();
        await vi.waitFor(() => expect(disconnects).toHaveBeenCalled());
    });
});

describe('RunEventStreamClient keeping to its run', () => {
    async function discovery(fields: Record<string, unknown>): Promise<string> {
        const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-transport-'));
        const file = path.join(outDir, 'run.wf-stream.live.json');
        await fs.writeFile(file, JSON.stringify(fields), 'utf-8');
        return file;
    }

    it('keeps to the run it heard from: a new run in the file is not read as it', async () => {
        const first = await startChunkedSse();
        cleanups.push(() => first.close());
        const file = await discovery({ runId: 'r1', host: HOST, port: first.port });
        const events: RunStreamEvent[] = [];
        const client = new RunEventStreamClient({ discoveryFilePath: file, onEvent: e => events.push(e), transport: 'http', discoveryPollMs: 25 });
        cleanups.push(() => client.stop());
        client.start();
        first.emitAll();
        await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));

        const second = await startChunkedSse();
        cleanups.push(() => second.close());
        await fs.writeFile(file, JSON.stringify({ runId: 'r2', host: HOST, port: second.port }), 'utf-8');
        first.close();
        const before = events.length;
        second.emitAll();
        await new Promise(r => setTimeout(r, 400));
        expect(events.length).toBe(before);
    });

    it('is not held by the file a dead run left: it reads the run that comes after', async () => {
        const dead = await startChunkedSse();
        const deadPort = dead.port;
        dead.close();
        const file = await discovery({ runId: 'r0', host: HOST, port: deadPort });
        const events: RunStreamEvent[] = [];
        const client = new RunEventStreamClient({ discoveryFilePath: file, onEvent: e => events.push(e), transport: 'http', discoveryPollMs: 25 });
        cleanups.push(() => client.stop());
        client.start();
        await new Promise(r => setTimeout(r, 150));

        const live = await startChunkedSse();
        cleanups.push(() => live.close());
        await fs.writeFile(file, JSON.stringify({ runId: 'r1', host: HOST, port: live.port }), 'utf-8');
        live.emitAll();
        await vi.waitFor(() => expect(events.length).toBe(13), { timeout: 5000 });
    });
});

describe('the run stream log', () => {
    it('writes the URL without the run token', () => {
        expect(urlForLog('http://127.0.0.1:4100/events?token=abc%2Fdef')).toBe('http://127.0.0.1:4100/events?token=***');
        expect(urlForLog('/events?run=r1&token=abc&x=1')).toBe('/events?run=r1&token=***&x=1');
        expect(urlForLog('http://127.0.0.1:4100/events')).toBe('http://127.0.0.1:4100/events');
    });

    it('tells a failure from a connect and a breadcrumb, by its own phrases', () => {
        expect(streamLogKind('[run-stream] connect error: ECONNREFUSED; will retry')).toBe('failure');
        expect(streamLogKind('[run-stream] non-200 (401); will retry')).toBe('failure');
        expect(streamLogKind('[run-stream] raw socket error: EPIPE; will retry')).toBe('failure');
        expect(streamLogKind('[run-stream] malformed chunk size; will retry')).toBe('failure');
        expect(streamLogKind('[run-stream] response aborted')).toBe('failure');
        expect(streamLogKind('[run-stream] connected but no data after 1500ms — switching to raw socket transport')).toBe('failure');
        expect(streamLogKind('[run-stream] connected (200, http); streaming events from http://h/events?token=***')).toBe('connected');
        expect(streamLogKind('[run-stream] connected (200, raw socket); streaming events')).toBe('connected');
        expect(streamLogKind('[run-stream] connecting (http) to http://127.0.0.1:4100/events?token=***')).toBe('breadcrumb');
        expect(streamLogKind('[run-stream] discovery names run error-handling-3, not r1; not connecting')).toBe('breadcrumb');
        expect(streamLogKind('[run-stream] discovery file not present yet; will keep polling')).toBe('breadcrumb');
    });

    for (const transport of ['http', 'socket'] as RunEventStreamTransport[]) {
        it(`never logs the token of a run it connects to (${transport})`, async () => {
            const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-transport-'));
            const sse = await startChunkedSse();
            cleanups.push(() => sse.close());
            const discoveryFilePath = path.join(outDir, 'run.wf-stream.live.json');
            await fs.writeFile(
                discoveryFilePath,
                JSON.stringify({ host: HOST, port: sse.port, eventsUrl: `http://${HOST}:${sse.port}/events`, token: 'sekrit-run-token' }),
                'utf-8'
            );
            const logs: string[] = [];
            const events: RunStreamEvent[] = [];
            const client = new RunEventStreamClient({
                discoveryFilePath,
                onEvent: e => events.push(e),
                onLog: m => logs.push(m),
                discoveryPollMs: 25,
                transport,
                stallFallbackMs: 300
            });
            cleanups.push(() => client.stop());
            client.start();
            sse.emitAll();
            const deadline = Date.now() + 5000;
            while (events.length < 13 && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 20));
            }
            expect(events.length).toBe(13);
            expect(logs.some(line => line.includes('token=***'))).toBe(true);
            expect(logs.filter(line => line.includes('sekrit-run-token'))).toEqual([]);
        });
    }
});
