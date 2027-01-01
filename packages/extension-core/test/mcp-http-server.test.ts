import * as http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpHttpServer } from '../src/extension/chat/mcp-http-server';
import type { InProcessChatTool } from '../src/api';

const TOOLS: InProcessChatTool[] = [
    {
        name: 'echo',
        description: 'Echo the input back with the target file.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        handler: (file, args) => `${file}:${String(args.text)}`
    },
    {
        name: 'boom',
        description: 'Always throws.',
        inputSchema: { type: 'object', properties: {} },
        handler: () => {
            throw new Error('kaput');
        }
    }
];

async function rpc(server: McpHttpServer, file: string, body: unknown): Promise<any> {
    const res = await fetch(server.urlFor(file), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...server.headersFor(file) },
        body: JSON.stringify(body)
    });
    return res.json();
}

describe('McpHttpServer', () => {
    let server: McpHttpServer | undefined;

    afterEach(() => {
        server?.stop();
        server = undefined;
    });

    it('answers initialize with the server name', async () => {
        server = new McpHttpServer('testsrv', TOOLS);
        await server.start();
        const reply = await rpc(server, '/tmp/a.mlir', { jsonrpc: '2.0', id: 1, method: 'initialize' });
        expect(reply.result.serverInfo.name).toBe('testsrv');
        expect(reply.result.capabilities.tools).toEqual({});
    });

    it('lists tools without their handlers', async () => {
        server = new McpHttpServer('testsrv', TOOLS);
        await server.start();
        const reply = await rpc(server, '/tmp/a.mlir', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
        expect(reply.result.tools.map((t: any) => t.name)).toEqual(['echo', 'boom']);
        expect(reply.result.tools[0]).not.toHaveProperty('handler');
    });

    it('calls a tool with the file decoded from the URL', async () => {
        server = new McpHttpServer('testsrv', TOOLS);
        await server.start();
        const reply = await rpc(server, '/tmp/target file.mlir', {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'echo', arguments: { text: 'hi' } }
        });
        expect(reply.result.content[0].text).toBe('/tmp/target file.mlir:hi');
    });

    it('surfaces tool failures as text instead of crashing', async () => {
        server = new McpHttpServer('testsrv', TOOLS);
        await server.start();
        const reply = await rpc(server, '/tmp/a.mlir', {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'boom', arguments: {} }
        });
        expect(reply.result.content[0].text).toContain('kaput');
    });

    it('rejects unknown methods with -32601 and accepts notifications', async () => {
        server = new McpHttpServer('testsrv', TOOLS);
        await server.start();
        const reply = await rpc(server, '/tmp/a.mlir', { jsonrpc: '2.0', id: 5, method: 'nope' });
        expect(reply.error.code).toBe(-32601);
        const res = await fetch(server.urlFor('/tmp/a.mlir'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...server.headersFor('/tmp/a.mlir') },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
        });
        expect(res.status).toBe(202);
    });

    describe('without the key of its file', () => {
        const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit', arguments: {} } });
        const ran = vi.fn(() => 'edited');

        async function start(): Promise<McpHttpServer> {
            ran.mockClear();
            server = new McpHttpServer('testsrv', [{ name: 'edit', description: '', inputSchema: { type: 'object' }, handler: ran }]);
            await server.start();
            return server;
        }

        /** One request, its `Host` and `Origin` as given: `fetch` would not send them. */
        function send(url: string, headers: Record<string, string>, method = 'POST'): Promise<{ status: number; text: string; allowed?: string }> {
            return new Promise((resolve, reject) => {
                const req = http.request(url, { method, headers: { 'content-type': 'application/json', ...headers } }, res => {
                    let text = '';
                    res.on('data', chunk => (text += chunk));
                    res.on('end', () => resolve({ status: res.statusCode!, text, allowed: res.headers['access-control-allow-origin'] }));
                });
                req.on('error', reject);
                req.end(method === 'POST' ? call : undefined);
            });
        }

        it('runs no tool: not for a stranger, a web page, another host, nor the key of another file', async () => {
            const s = await start();
            const url = s.urlFor('/tmp/a.py');
            const key = s.headersFor('/tmp/a.py');
            const bare = url.slice(0, url.indexOf('?'));
            const answers = [
                await send(url, {}),
                await send(url, { Authorization: 'Bearer wrong' }),
                await send(url, s.headersFor('/tmp/b.py')),
                await send(bare, {}),
                await send(bare, key),
                await send(url, { 'content-type': 'text/plain', origin: 'https://example.com' }),
                await send(url, { ...key, origin: 'https://example.com' }),
                await send(url, { ...key, host: 'example.com' }),
                // A page's browser asks first whether it may send the key: it may not.
                await send(url, { origin: 'https://example.com', 'access-control-request-headers': 'authorization' }, 'OPTIONS'),
                await send(url, key, 'GET')
            ];
            expect(answers.map(answer => answer.status)).toEqual([401, 401, 401, 401, 401, 403, 403, 403, 403, 405]);
            expect(answers.every(answer => answer.allowed === undefined)).toBe(true);
            expect(ran).not.toHaveBeenCalled();
            expect((await send(url, key)).status).toBe(200);
            expect(ran).toHaveBeenCalledWith('/tmp/a.py', {});
        });

        it('has a key that is in no URL and new at each start', async () => {
            const first = await start();
            const key = first.headersFor('/tmp/a.py').Authorization.split(' ')[1];
            expect(key.length).toBeGreaterThan(40);
            expect(first.urlFor('/tmp/a.py')).not.toContain(key);
            first.stop();
            const second = await start();
            expect(second.headersFor('/tmp/a.py').Authorization).not.toContain(key);
        });
    });
});
