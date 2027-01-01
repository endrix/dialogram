/**
 * The diagram's own GLSP-MCP server, behind a key (local-server-key.ts).
 *
 * Its tools edit the diagram, and the stock launcher, which has no
 * authentication of its own, serves whoever finds its loopback port. This one
 * answers only the requests that carry the key it made, and announces the key
 * with its URL in the `headers` of the typed `initialize` result, where the
 * in-host reader takes both.
 */
import { injectable } from 'inversify';
import { McpInitializeResult, type InitializeParameters, type InitializeResult } from '@eclipse-glsp/protocol';
import type { GLSPServer } from '@eclipse-glsp/server';
import type { McpRequestHandlerOptions } from '@eclipse-glsp/server-mcp';
import { NodeMcpServerLauncher } from '@eclipse-glsp/server-mcp/lib/node';
import { newServerKey, requestRefusal, serverKeyHeaders } from './local-server-key';

@injectable()
export class KeyedMcpServerLauncher extends NodeMcpServerLauncher {
    private readonly key = newServerKey();

    /** A later `initialize` of the same server is told its URL without the endpoint's headers: they are added here, for each. */
    override async initializeServer(server: GLSPServer, params: InitializeParameters, result: InitializeResult): Promise<InitializeResult> {
        const answer = await super.initializeServer(server, params, result);
        const announced = McpInitializeResult.getServer(answer);
        if (announced) {
            announced.headers = { ...announced.headers, ...serverKeyHeaders(this.key) };
        }
        return answer;
    }

    /** The one way in: what is refused here opens no session, and its body is not read. */
    override async handleRequest(req: Request, options?: McpRequestHandlerOptions): Promise<Response> {
        const refusal = requestRefusal(this.key, {
            host: req.headers.get('host'),
            origin: req.headers.get('origin'),
            authorization: req.headers.get('authorization')
        });
        if (refusal) {
            return new Response(refusal.reason, { status: refusal.status });
        }
        return super.handleRequest(req, options);
    }
}
