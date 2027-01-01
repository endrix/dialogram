/**
 * Read the in-host GLSP-MCP loopback server's URL and key from the GLSP `initialize` handshake.
 *
 * The GLSP server runs inside the extension host, so we read what it announced from the
 * TYPED initialize result (`McpInitializeResult.getServer`), never by parsing the server's
 * stdout. extension-core surfaces both on the activation handle so the agent
 * clients (opencode / ACP session manager) can hand them to agents.
 */
import { McpInitializeResult, type InitializeResult } from '@eclipse-glsp/protocol';

/**
 * Minimal structural view of the GLSP VS Code server this reader needs: the promise
 * resolving to the `initialize` result. Kept structural so activation passes the real
 * `NodeGlspVscodeServer` and tests can supply a stub.
 */
export interface McpInitializeResultSource {
    readonly initializeResult: Promise<InitializeResult>;
}

/** Where the diagram's tools are served, and the headers each request carries: the server's key. */
export interface AnnouncedMcpServer {
    url: string;
    headers: Record<string, string>;
}

/**
 * Resolve the announced GLSP-MCP loopback server, or `undefined` when unavailable.
 *
 * When `enabled` is `false` the initialize result is NOT awaited — an in-host server with
 * MCP off may never populate the MCP field, and awaiting it would stall activation. When
 * the server announced no MCP endpoint the result narrows to a plain `InitializeResult`
 * and this returns `undefined`.
 */
export async function readMcpServer(
    server: McpInitializeResultSource,
    enabled: boolean
): Promise<AnnouncedMcpServer | undefined> {
    if (!enabled) {
        return undefined;
    }
    const result = await server.initializeResult;
    const announced = McpInitializeResult.getServer(result);
    return announced && { url: announced.url, headers: { ...announced.headers } };
}
