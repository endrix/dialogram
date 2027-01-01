/**
 * GLSP-MCP wiring. When the profile opts into GLSP-MCP and surfaces a loopback
 * URL, the chat runtime hands opencode the GLSP-MCP http descriptor, gated by the
 * per-user `useGlspMcp` rollback setting (`<ns>.chat`, else `dialogram.chat`). Post-0.6.0 cutover there is no
 * legacy stdio path: `mcpServersProvider` only ever yields http descriptors
 * (GLSP-MCP + in-process registry), never a `command`/`args` (stdio) descriptor.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { ChatRuntime } from '../src/extension/chat/chat-runtime';
import { McpHttpServer } from '../src/extension/chat/mcp-http-server';

function makeRuntime(config: Record<string, any> = {}): ChatRuntime {
    const memento = {
        get: <T>(_key: string, defaultValue?: T): T | undefined => defaultValue,
        update: async (): Promise<void> => undefined,
        keys: (): string[] => []
    };
    const context = { workspaceState: memento } as any;
    const fullConfig = {
        key: 'test',
        displayName: 'Test',
        settingsSection: 'test.chat',
        ...config
    } as any;
    return new ChatRuntime(context, fullConfig, () => undefined);
}

function providerOf(runtime: ChatRuntime): (file?: string) => any[] {
    return (runtime as any).acp.mcpServersProvider as (file?: string) => any[];
}

describe('ChatRuntime GLSP-MCP parallel-run', () => {
    afterEach(() => vi.restoreAllMocks());

    it('advertises the GLSP-MCP http descriptor when enabled (never a stdio descriptor)', () => {
        const runtime = makeRuntime({
            glspMcpEnabled: true,
            mcpServerUrl: 'http://127.0.0.1:9/mcp',
            mcpServerHeaders: { Authorization: 'Bearer the-key' }
        });
        const servers = providerOf(runtime)('file:///a.py');
        const glsp = servers.find(s => s.type === 'http' && s.url === 'http://127.0.0.1:9/mcp');
        expect(glsp).toBeDefined();
        expect(glsp.name).toBe('test-glsp');
        // opencode http shape: headers is an ARRAY (not a record).
        // It carries the key the server announced.
        expect(glsp.headers).toEqual([{ name: 'Authorization', value: 'Bearer the-key' }]);
        // Post-cutover: NO stdio (command/args) descriptor is ever advertised.
        expect(servers.some(s => 'command' in s)).toBe(false);
        runtime.dispose();
    });

    it("hands the product's tools over with the key of the session's file, which opens them", async () => {
        const runtime = makeRuntime({ tools: [{ name: 'which', description: '', inputSchema: { type: 'object' }, handler: (file: string) => file }] });
        await (runtime as any).ensureMcpServer();
        expect((runtime as any).mcpHttp).toBeInstanceOf(McpHttpServer);
        const ask = async (descriptor: any, key = descriptor) => {
            const answer = await fetch(descriptor.url, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...Object.fromEntries(key.headers.map((h: any) => [h.name, h.value])) },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'which', arguments: {} } })
            });
            return answer.ok ? ((await answer.json()) as any).result.content[0].text : answer.status;
        };
        const [a] = providerOf(runtime)('/tmp/a.py');
        const [b] = providerOf(runtime)('/tmp/b.py');
        expect(a).toMatchObject({ type: 'http', name: 'test' });
        expect(await ask(a)).toBe('/tmp/a.py');
        expect(await ask(b)).toBe('/tmp/b.py');
        expect(await ask(a, b)).toBe(401);
        runtime.dispose();
    });

    it('omits every descriptor when the profile did not opt in (post-cutover: empty)', () => {
        const runtime = makeRuntime({
            glspMcpEnabled: false,
            mcpServerUrl: 'http://127.0.0.1:9/mcp'
        });
        const servers = providerOf(runtime)('file:///a.py');
        expect(servers.some(s => s.type === 'http')).toBe(false);
        // No stdio fallback remains after the legacy cutover.
        expect(servers).toEqual([]);
        runtime.dispose();
    });

    it('falls back to the useGlspMcp rollback setting of the core dialogram.chat section', () => {
        // The mock answers `false` only for the core section: a reader that
        // asked the profile's own section alone would get the default and
        // keep advertising the server.
        vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(((section?: string) => ({
            get: (key: string, def?: unknown) => (section === 'dialogram.chat' && key === 'useGlspMcp' ? false : def)
        })) as any);
        const runtime = makeRuntime({
            glspMcpEnabled: true,
            mcpServerUrl: 'http://127.0.0.1:9/mcp'
        });
        const servers = providerOf(runtime)('file:///a.py');
        expect(servers.some(s => s.type === 'http')).toBe(false);
        runtime.dispose();
    });

    it('reads the product\'s own useGlspMcp first, over the core one', () => {
        // Set in both: the product's `test.chat` key decides.
        vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(((section?: string) => ({
            get: (key: string, def?: unknown) => (key !== 'useGlspMcp' ? def : section === 'test.chat' ? true : section === 'dialogram.chat' ? false : def)
        })) as any);
        const on = makeRuntime({ glspMcpEnabled: true, mcpServerUrl: 'http://127.0.0.1:9/mcp' });
        expect(providerOf(on)('file:///a.py').some(s => s.type === 'http' && s.url === 'http://127.0.0.1:9/mcp')).toBe(true);
        on.dispose();
        vi.restoreAllMocks();
        vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(((section?: string) => ({
            get: (key: string, def?: unknown) => (section === 'test.chat' && key === 'useGlspMcp' ? false : def)
        })) as any);
        const off = makeRuntime({ glspMcpEnabled: true, mcpServerUrl: 'http://127.0.0.1:9/mcp' });
        expect(providerOf(off)('file:///a.py').some(s => s.type === 'http' && s.url === 'http://127.0.0.1:9/mcp')).toBe(false);
        off.dispose();
    });

    it('does not advertise an empty GLSP-MCP url', () => {
        const runtime = makeRuntime({ glspMcpEnabled: true, mcpServerUrl: '' });
        const servers = providerOf(runtime)('file:///a.py');
        expect(servers.some(s => s.type === 'http')).toBe(false);
        runtime.dispose();
    });

});
