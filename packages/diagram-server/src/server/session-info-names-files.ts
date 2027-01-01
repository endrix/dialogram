/**
 * `session-info` that names the file each diagram session shows.
 *
 * The stock summary is `- <sessionId> (<diagramType>)`: the file is only in
 * `structuredContent`, which an agent's client may not hand to the model. With
 * several diagrams open, or a diagram type that names a language other than
 * the file's, an agent asked to edit "this file" could not tell which session
 * was the file's, and answered that it had no session for it. Each line now
 * names the file first.
 */
import { injectable } from 'inversify';
import {
    type AbstractMcpServerLauncher,
    McpHandlerMultiBinding,
    SessionInfoMcpToolHandler,
    type McpToolHandler,
    type SessionInfoRow
} from '@eclipse-glsp/server-mcp';
import { NodeMcpServerModule } from '@eclipse-glsp/server-mcp/lib/node';
import type { BindingTarget } from '@eclipse-glsp/server';
import { URI } from 'vscode-uri';
import { KeyedMcpServerLauncher } from './keyed-mcp-server-launcher';

/**
 * The file a session's source URI names, as a path where it is one. The chat
 * names its own file by the same `fsPath` (vscode-uri is VS Code's own URI
 * code), so the agent finds the line by the text it was given.
 */
export function sessionFile(sourceUri: string): string {
    if (sourceUri === '') {
        return '';
    }
    try {
        const uri = URI.parse(sourceUri);
        return uri.scheme === 'file' ? uri.fsPath : sourceUri;
    } catch {
        return sourceUri;
    }
}

/** `session-info` with each session's file in its line (see the module comment). */
@injectable()
export class FileNamingSessionInfoMcpToolHandler extends SessionInfoMcpToolHandler {
    protected override summarizeSessions(rows: SessionInfoRow[]): string {
        if (rows.length === 0) {
            return 'No active sessions.';
        }
        const lines = rows.map(row => {
            const file = sessionFile(row.sourceUri);
            const flags = [row.diagramType, row.readOnly ? 'read-only' : undefined, row.dirty ? 'dirty' : undefined]
                .filter(Boolean)
                .join(', ');
            return `- ${row.sessionId}: ${file === '' ? '(no file)' : file}${flags === '' ? '' : ` (${flags})`}`;
        });
        return `${rows.length} session(s), each with the file its diagram shows; full details in structuredContent.\n${lines.join('\n')}`;
    }
}

/** The server-scope MCP module: `session-info` names each session's file, and only the holder of its key is served (keyed-mcp-server-launcher.ts). */
export class FileNamingMcpServerModule extends NodeMcpServerModule {
    protected override bindMcpServerLauncher(): BindingTarget<AbstractMcpServerLauncher> {
        return KeyedMcpServerLauncher;
    }

    protected override configureToolHandlers(binding: McpHandlerMultiBinding<McpToolHandler>): void {
        super.configureToolHandlers(binding);
        binding.rebind(SessionInfoMcpToolHandler, FileNamingSessionInfoMcpToolHandler);
    }
}
