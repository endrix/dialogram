// The key of the platform's local tool servers, and the diagram's own GLSP-MCP
// server behind it, over real HTTP: whoever finds the port without the key is
// told no, and nothing of it runs.
import 'reflect-metadata';
import * as http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Container, ContainerModule } from 'inversify';
import { GLSPClientProxy } from '@eclipse-glsp/server';
import { McpInitializeResult, type InitializeParameters, type InitializeResult } from '@eclipse-glsp/protocol';
import { initializeContainer } from '@eclipse-glsp/protocol/lib/di/container-configuration';
import { AbstractMcpServerLauncher } from '@eclipse-glsp/server-mcp';
import { newServerKey, requestRefusal, scopedServerKey, serverKeyHeaders } from '../src/server/local-server-key';
import { KeyedMcpServerLauncher } from '../src/server/keyed-mcp-server-launcher';
import { createWorkflowServerModules } from '../src/server/server-module';

describe('the key of a local server', () => {
    const key = newServerKey();
    const good = { host: '127.0.0.1:4321', authorization: `Bearer ${key}` };

    it('is long, new each time, and goes in a header', () => {
        expect(Buffer.from(key, 'base64url')).toHaveLength(32);
        expect(newServerKey()).not.toBe(key);
        expect(serverKeyHeaders(key)).toEqual({ Authorization: `Bearer ${key}` });
    });

    it('serves the request that carries it, on either name of this machine', () => {
        expect(requestRefusal(key, good)).toBeUndefined();
        expect(requestRefusal(key, { ...good, host: 'localhost:4321' })).toBeUndefined();
        expect(requestRefusal(key, { ...good, origin: null })).toBeUndefined();
        expect(requestRefusal(key, { ...good, authorization: `bearer ${key}` })).toBeUndefined();
    });

    it.each([
        ['none', undefined],
        ['an empty one', ''],
        ['another', `Bearer ${newServerKey()}`],
        ['the start of it', `Bearer ${key.slice(0, -1)}`],
        ['more than it', `Bearer ${key}x`],
        ['it under another scheme', `Basic ${key}`],
        ['it bare', key]
    ])('refuses a request with %s', (_what, authorization) => {
        expect(requestRefusal(key, { ...good, authorization })?.status).toBe(401);
    });

    it('refuses a web page and another host, even with the key', () => {
        for (const origin of ['https://example.com', 'http://localhost:3000', 'null', '']) {
            expect(requestRefusal(key, { ...good, origin })?.status).toBe(403);
        }
        for (const host of ['example.com:4321', '127.0.0.1.example.com', undefined, '', 'a b']) {
            expect(requestRefusal(key, { ...good, host })?.status).toBe(403);
        }
    });

    it('never says the key in a refusal', () => {
        expect(JSON.stringify(requestRefusal(key, { ...good, authorization: `Bearer ${key}x` }))).not.toContain(key);
    });

    it('a scoped key opens its own scope alone, and is not the key it was made from', () => {
        const a = scopedServerKey(key, 'a');
        expect(scopedServerKey(key, 'a')).toBe(a);
        expect(new Set([key, a, scopedServerKey(key, 'b'), scopedServerKey(newServerKey(), 'a')]).size).toBe(4);
    });
});

describe("the diagram's GLSP-MCP server", () => {
    let launcher: AbstractMcpServerLauncher | undefined;
    afterEach(() => {
        launcher?.dispose();
        launcher = undefined;
        vi.restoreAllMocks();
    });

    const params = { applicationId: 'test', protocolVersion: '1.0.0', mcpServer: { name: 'glsp-test' } } as unknown as InitializeParameters;
    const plain = () => ({ protocolVersion: '1.0.0', serverActions: {} }) as InitializeResult;

    async function start() {
        const container = new Container();
        initializeContainer(
            container,
            ...(createWorkflowServerModules({ modelSourceFactory: () => ({ getGraph: async () => undefined }), mcp: { enabled: true } }) as unknown as ContainerModule[]),
            new ContainerModule(bind => bind(GLSPClientProxy).toConstantValue({ process: () => undefined } as never))
        );
        launcher = container.get<AbstractMcpServerLauncher>(AbstractMcpServerLauncher);
        const announced = McpInitializeResult.getServer(await launcher.initializeServer({} as never, params, plain()))!;
        return { launcher, url: announced.url, headers: announced.headers! };
    }

    /** One request, its `Host` and `Origin` as given: `fetch` would not send them. */
    function send(url: string, headers: Record<string, string>, method = 'POST'): Promise<{ status: number; session?: string; text: string; allowed?: string }> {
        return new Promise((resolve, reject) => {
            const req = http.request(url, { method, headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers } }, res => {
                let text = '';
                res.on('data', chunk => (text += chunk));
                res.on('end', () => resolve({
                    status: res.statusCode!, text,
                    session: res.headers['mcp-session-id'] as string | undefined,
                    allowed: res.headers['access-control-allow-origin']
                }));
            });
            req.on('error', reject);
            req.end(method === 'POST' ? JSON.stringify({
                jsonrpc: '2.0', id: 1, method: 'initialize',
                params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
            }) : undefined);
        });
    }

    it('is the keyed one, and opens a session for the holder of the key it announced', async () => {
        const { url, headers } = await start();
        expect(launcher).toBeInstanceOf(KeyedMcpServerLauncher);
        expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
        const answer = await send(url, headers);
        expect(answer.status).toBe(200);
        expect(answer.session).toBeTruthy();
    });

    it('opens none for anybody else, nor speaks to a session that is open', async () => {
        const { url, headers } = await start();
        const { session } = await send(url, headers);
        const sessions = (launcher as unknown as { sessions: Map<string, unknown> }).sessions;
        expect(sessions.size).toBe(1);
        const text = { 'content-type': 'text/plain' };
        const refused = [
            await send(url, {}),
            await send(url, { Authorization: `Bearer ${newServerKey()}` }),
            await send(url, { ...text, origin: 'https://example.com' }),
            await send(url, { ...headers, origin: 'https://example.com' }),
            await send(url, { ...headers, host: 'example.com' }),
            await send(url, { 'mcp-session-id': session! }),
            await send(url, { 'mcp-session-id': session! }, 'GET'),
            await send(url, { 'mcp-session-id': session! }, 'DELETE'),
            // A page's browser asks first whether it may send the key: it may not.
            await send(url, { origin: 'https://example.com', 'access-control-request-headers': 'authorization' }, 'OPTIONS')
        ];
        expect(refused.map(answer => answer.status)).toEqual([401, 401, 403, 403, 403, 401, 401, 401, 403]);
        expect(refused.every(answer => answer.session === undefined && answer.allowed === undefined)).toBe(true);
        expect(sessions.size).toBe(1);
    });

    it('announces the key to a later initialize too, makes another for another server, and logs none', async () => {
        const said: string[] = [];
        for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
            vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void said.push(args.map(String).join(' ')));
        }
        const first = await start();
        const again = McpInitializeResult.getServer(await first.launcher.initializeServer({} as never, params, plain()))!;
        expect(again.url).toBe(first.url);
        expect(again.headers).toEqual(first.headers);
        await send(first.url, {});
        first.launcher.dispose();
        const other = await start();
        expect(other.headers.Authorization).not.toBe(first.headers.Authorization);
        const key = first.headers.Authorization.split(' ')[1];
        expect(said.join('\n')).toContain(first.url);
        expect(said.join('\n')).not.toContain(key);
    });
});
