/**
 * Workflow GLSP VS Code Server
 * 
 * Provides the GLSP server integration for VS Code using NodeGlspVscodeServer.
 * This handles the communication between the VS Code extension and the GLSP server.
 */

import 'reflect-metadata';

// @ts-ignore - Module resolution issue with Node16, but works at runtime
import { NodeGlspVscodeServer, NodeGlspVscodeServerOptions } from '@eclipse-glsp/vscode-integration/node';
import type { BaseGLSPClient } from '@eclipse-glsp/protocol';
import type { ContainerModule } from 'inversify';
import { createWorkflowServerModules } from './server-module';
import { createSessionGatedGlspClient } from './session-gated-glsp-client';
import type { EditStrategy, DiagramModelSource, LoadPhaseWords } from '@dialogram/shared';
import type { StorageRuntimeOptions } from './storage-runtime-options';
import type { ElkServerOptions } from './elk-server/index';
import type { McpServerModuleOptions } from './mcp-diagram-module';
import type { LoadProgressSink } from './load-progress';
import type { NodePictureSink } from './node-picture-facts';
import type { DiagramChatHost } from './diagram-chat-host';
import type { OutOfBandWriteSink } from './out-of-band-writes';

/**
 * NodeGlspVscodeServer that gates client→server forwarding on the per-client
 * session. It wraps the in-process GLSP client so an action forwarded before its
 * `initializeClientSession` completes is buffered and flushed (in order) once the
 * session exists, instead of being dropped by the server's
 * "No client session has been initialized" throw. See
 * {@link createSessionGatedGlspClient} for the full rationale.
 */
class SessionGatedNodeGlspVscodeServer extends NodeGlspVscodeServer {
    override createGLSPClient(): BaseGLSPClient {
        return createSessionGatedGlspClient(super.createGLSPClient());
    }
}

/**
 * Options for creating the Workflow GLSP VS Code server
 */
export interface WorkflowGlspVscodeServerOptions extends Partial<Omit<NodeGlspVscodeServerOptions, 'serverModules'>> {
    /** Factory for the graph model source; supplied by the consuming extension (product-neutral core). */
    modelSourceFactory?: () => DiagramModelSource;
    /** Neutral storage runtime options (settings namespace + operation-prefix). */
    storageOptions?: StorageRuntimeOptions;
    /** DI modules the consuming extension contributes (e.g. the language toolkit's model module). */
    additionalServerModules?: ContainerModule[];
    /** Edit strategy passthrough (`read-only` disables writes; an editable strategy carries the
     *  consumer-supplied operation modules that register the source-editing handlers). */
    edits?: EditStrategy;
    /** Build-time library seam: factory for the consumer's OWN GLSP DiagramModule, replacing the
     *  stock one. Valid only in single-bundle (library) consumption — see the field's JSDoc in
     *  server-module.ts and `DiagramProfile.serverDiagramModule`. */
    diagramModuleFactory?: () => unknown;
    /** GLSP-MCP loopback-server opt-in. Absent or `{ enabled:false }` keeps the legacy path
     *  byte-identical; `{ enabled:true }` loads the MCP DI modules (see server-module.ts). The
     *  wire-level `mcpServer` config that actually starts the listener is a separate option
     *  (inherited from `NodeGlspVscodeServerOptions`), threaded by the extension host. */
    mcp?: McpServerModuleOptions;
    /** Large graphs on the Java ELK server; absent, elkjs lays out everything (see server-module.ts). */
    elkServer?: ElkServerOptions;
    /** What each client's load is doing, for the host to post to its diagram (see load-progress.ts). */
    loadProgress?: LoadProgressSink;
    /** Which picture files each client's model shows, for the host to hand over those alone (see node-picture-facts.ts). */
    nodePictures?: NodePictureSink;
    /** The chat of each diagram, for a session to put a card or a message to the person (see diagram-chat-host.ts). */
    chatHost?: DiagramChatHost;
    /** Which files an edit's producer wrote itself, for the host to reload what they affect (see out-of-band-writes.ts). */
    outOfBandWrites?: OutOfBandWriteSink;
    /** The product's words for the platform's steps of a load; absent, the platform's (see load-progress.ts). */
    loadPhaseWords?: LoadPhaseWords;
    /** The name the Problems panel gives a graph diagnostic's source; absent, `workflow` (see graph-diagnostics.ts). */
    diagnosticSource?: string;
    /** The Problems collection of the product's graph diagnostics; absent, `workflow-graph` (see graph-diagnostics.ts). */
    diagnosticCollection?: string;
    /** The activation the ELK servers and layout saves belong to; absent, none (see server-module.ts). */
    owner?: object;
}

/**
 * Default options for the Workflow GLSP VS Code server
 */
export const DEFAULT_WORKFLOW_SERVER_OPTIONS: Partial<WorkflowGlspVscodeServerOptions> = {
    clientId: 'glsp.workflow',
    clientName: 'workflow'
};

/**
 * Create a Workflow GLSP VS Code server instance.
 * 
 * This creates a NodeGlspVscodeServer configured with the Workflow diagram module,
 * ready to handle GLSP protocol communication within the VS Code extension.
 * 
 * @param options - Server options (clientId, clientName, etc.)
 * @returns Configured NodeGlspVscodeServer
 */
export function createWorkflowGlspVscodeServer(
    options: WorkflowGlspVscodeServerOptions = {}
): NodeGlspVscodeServer {
    const mergedOptions = {
        ...DEFAULT_WORKFLOW_SERVER_OPTIONS,
        ...options
    };

    const server = new SessionGatedNodeGlspVscodeServer({
        clientId: mergedOptions.clientId!,
        clientName: mergedOptions.clientName!,
        // Wire-level MCP config carried on the GLSP `initialize` request. Its presence is
        // what actually starts the loopback HTTP listener (the `mcp` DI option below only
        // decides whether the DI wiring is present to serve it). Absent = legacy path.
        mcpServer: mergedOptions.mcpServer,
        serverModules: createWorkflowServerModules({
            modelSourceFactory: mergedOptions.modelSourceFactory,
            storageOptions: mergedOptions.storageOptions,
            additionalServerModules: mergedOptions.additionalServerModules,
            edits: mergedOptions.edits,
            diagramModuleFactory: mergedOptions.diagramModuleFactory,
            mcp: mergedOptions.mcp,
            elkServer: mergedOptions.elkServer,
            loadProgress: mergedOptions.loadProgress,
            nodePictures: mergedOptions.nodePictures,
            chatHost: mergedOptions.chatHost,
            outOfBandWrites: mergedOptions.outOfBandWrites,
            loadPhaseWords: mergedOptions.loadPhaseWords,
            diagnosticSource: mergedOptions.diagnosticSource,
            diagnosticCollection: mergedOptions.diagnosticCollection,
            owner: mergedOptions.owner
        })
    });
    return server;
}

export { NodeGlspVscodeServer };
