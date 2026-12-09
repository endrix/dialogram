/**
 * `/untangle`, in every diagram chat whose diagram tools are on and whose
 * diagrams the platform's own diagram module serves: the agent lays the
 * diagram out a few ways with the untangle tools of the diagram's MCP server,
 * and puts the best try to the person. Applied, its port orders are kept with
 * the diagram's layout, or written into the source where the product's
 * producer takes them (the diagram server decides which).
 */
import * as vscode from 'vscode';
import type { DiagramProfile } from '../../api';
import type { WorkflowEditorProvider } from '../diagram/diagram-editor-provider';
import { diagramToolSession } from './diagram-tool-session';
import type { GlspMcpClient } from './glsp-mcp-client';
import { platformChatSetting } from './platform-chat-settings';
import type { ChatCommandContribution } from './slash-commands';

/**
 * What `/untangle` asks of the agent: the diagram's untangle MCP tools
 * (`untangle-start`, `untangle-try`, `untangle-propose`), Free Ports first, at most ten
 * tries, each kept only when it helps, and the best put to the person.
 * {@link untanglePrompt} names the diagram's session in it.
 */
export const UNTANGLE_PROMPT = [
    'Untangle the layout of this diagram, with the untangle tools of the diagram\'s MCP server. Look at the picture each tool answers with.',
    'This is a new untangle, whatever this chat did before: the diagram may have changed since (an Apply, an Undo, an edit). Go through every step below, and answer from what the tools say now, never from an earlier untangle.',
    '1. Call untangle-start. It lays the diagram out with Layout Diagram, the drawing to beat, and lists the definitions that have several instances.',
    '2. Call untangle-try with layout "free-ports". Free Ports orders each node\'s ports against crossings, one order for all the instances of a definition.',
    '3. Then improve on the best try, one definition at a time: where the try says what order each instance would take on its own, give the definition one of those orders (`orders`), or swap two neighbouring ports of one side. Keep a change only when the crossings drop or, within a few crossings, when the picture reads better: shorter edges, a left-to-right flow, no edge running under a node.',
    '4. You may try layout "untangled" once: it keeps every port where it is declared.',
    '5. Make at most 10 tries in all, fewer when no change helps.',
    '6. Call untangle-propose with the best try. The person applies or discards it in the chat. Then say in one line which try you proposed and why, and stop.',
    'Do not edit any file yourself and do not run any other layout.'
].join('\n');

/**
 * The prompt for the diagram of session `sessionId`: an agent whose tools'
 * schemas load on first use calls the first one with no session otherwise,
 * and a view navigated into another file's workflow is no session of the
 * chat's file for it to look up.
 */
export function untanglePrompt(sessionId: string): string {
    return `${UNTANGLE_PROMPT}\nThis diagram's session is "${sessionId}": pass it as sessionId to every untangle tool.`;
}

export interface UntangleCommandDeps {
    /** The diagram's GLSP-MCP tools, which the agent untangles with. */
    tools: Pick<GlspMcpClient, 'callTool'>;
    getEditorProvider(): WorkflowEditorProvider | undefined;
    /** The product's chat settings section (`<ns>.chat`), where `useGlspMcp` is read first. */
    chatSection?: string;
}

/**
 * The platform's own chat commands for `profile`: `/untangle` where the
 * diagram's tools are on, unless the product serves its diagrams with a
 * diagram module of its own, which binds no untangle tools (no untangle
 * Apply, no Free Ports, no layout file to keep a try in).
 */
export function platformChatCommands(
    profile: Pick<DiagramProfile, 'serverDiagramModule'> & Partial<Pick<DiagramProfile, 'settingsNamespace'>>,
    tools: UntangleCommandDeps['tools'] | undefined,
    getEditorProvider: UntangleCommandDeps['getEditorProvider']
): ChatCommandContribution[] {
    const chatSection = profile.settingsNamespace ? `${profile.settingsNamespace}.chat` : undefined;
    return tools && !profile.serverDiagramModule ? [createUntangleCommand({ tools, getEditorProvider, chatSection })] : [];
}

export function createUntangleCommand(deps: UntangleCommandDeps): ChatCommandContribution {
    return {
        command: 'untangle',
        description: 'Try layouts against edge crossings, then propose the best: its port orders kept with the layout, or written into the source where it takes them',
        modes: ['build'],
        handler: async (_args, ctx) => {
            // The per-user rollback of the diagram's tools holds for the command as for the agent.
            if (!platformChatSetting(deps.chatSection, 'useGlspMcp')) {
                return { success: false, error: "The agent untangles with the diagram's tools, which are turned off here." };
            }
            // The diagram of the editor whose panel sent the command, whatever
            // file its view draws (a workflow of another file, navigated into
            // in place); from an older panel, the file's current editor.
            const shownHere = () => ctx.diagramClientId
                ?? deps.getEditorProvider()?.getClientIdForDocumentUri?.(vscode.Uri.file(ctx.file));
            const { sessionId, error } = await diagramToolSession(deps.tools, ctx.file, shownHere(), { anyView: true });
            if (!sessionId) {
                return { success: false, error: error ?? "The diagram's tools know no open diagram of this file to untangle." };
            }
            return {
                success: true,
                prompt: untanglePrompt(sessionId),
                // A try the agent left drawn, not put to the person (it stopped
                // short, or was stopped), is drawn back as the diagram was:
                // the next node moved would save it otherwise. The session is
                // looked up again when it is gone (the editor reopened).
                afterTurn: async () => {
                    const ended = await deps.tools.callTool('untangle-end', { sessionId });
                    if (ended.ok) {
                        return;
                    }
                    const now = await diagramToolSession(deps.tools, ctx.file, shownHere(), { anyView: true });
                    if (now.sessionId && now.sessionId !== sessionId) {
                        await deps.tools.callTool('untangle-end', { sessionId: now.sessionId });
                    }
                }
            };
        }
    };
}
