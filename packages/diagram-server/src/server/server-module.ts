/**
 * Workflow GLSP Server Module
 * 
 * Server-level DI configuration for the Workflow GLSP server.
 * Extends the GLSP ServerModule to provide Workflow-specific server configuration.
 */

import 'reflect-metadata';

import {
    ServerModule,
    Logger,
    LoggerFactory,
    LogLevel,
    ConsoleLogger,
    getRequestParentName,
    LayoutEngine,
    ActionDispatcher,
    ModelState,
    DiagramModule,
    ActionDispatchScope,
    InjectionContainer
} from '@eclipse-glsp/server';
import { NodeActionDispatchScope } from '@eclipse-glsp/server/node';
import { configureELKLayoutModule, ElkFactory, ElementFilter, LayoutConfigurator, GlspElkLayoutEngine } from '@eclipse-glsp/layout-elk';
import { FileNamingMcpServerModule } from './session-info-names-files';
import { ContainerModule, interfaces } from 'inversify';
import type { EditStrategy, DiagramModelSource, LoadPhaseWords } from '@dialogram/shared';
import { WorkflowDiagramModule } from './diagram-glsp-module';
import { DiagramMcpModule } from './mcp-diagram-module';
import type { McpServerModuleOptions } from './mcp-diagram-module';
import { WorkflowLayoutConfigurator } from './layout-configurator';
import { WorkflowElkLayoutEngine } from './elk-layout-engine';
import { LayoutPersistenceService } from '../services/layout-persistence-service';
import { AgentStructuralEditSignal } from './agent-structural-edit-signal';
import { AgentCreateNodeOutcomeSink } from './agent-create-node-outcome';
import { AgentEditOutcomeSink } from './agent-edit-outcome';
import { EditOutcomeReceipts } from './edit-outcome-receipts';
import { WorkflowRerouteEdgesAvoidOverlapsOperationHandler } from '../operations/reroute-edges-avoid-overlaps-handler';
import { WorkflowLayoutBoundaryFlowOperationHandler } from '../operations/layout-boundary-flow-handler';
import { DIAGRAM_MODEL_SOURCE } from './model-source-token';
import { STORAGE_RUNTIME_OPTIONS, type StorageRuntimeOptions } from './storage-runtime-options';
import { LOAD_PHASE_WORDS, LOAD_PROGRESS_SINK, LoadProgressReporter, type LoadProgressSink } from './load-progress';
import { NODE_PICTURE_SINK, type NodePictureSink } from './node-picture-facts';
import { LayoutPreview } from '../operations/layout-preview';
import { DIAGRAM_CHAT_HOST, type DiagramChatHost } from './diagram-chat-host';
import { OUT_OF_BAND_WRITE_SINK, type OutOfBandWriteSink } from './out-of-band-writes';
import { LoadCancellation } from './load-cancellation';
import { DIAGNOSTIC_COLLECTION, DIAGNOSTIC_SOURCE } from './graph-diagnostics';
import { createElkFactory, type ElkServerOptions } from './elk-server/index';
import { WorkflowServerLogger } from './disposed-request-logger';

/**
 * App-level module: dialogram's minimal stand-in for GLSP's node `createAppModule`.
 * Provides a warn-level `ConsoleLogger` (we skip `createAppModule` so its winston
 * logger rebind never applies) plus the two app-level DI defaults GLSP 2.7 moved into
 * `createAppModule`: the container self-binding and the `ActionDispatchScope` that
 * `DefaultActionDispatcher` injects (mirrors @eclipse-glsp/server
 * lib/node/di/app-module.js:13-14, and nothing else). Required for
 * NodeGlspVscodeServer to boot: without the scope binding `container.get(GLSPServer)`
 * throws "No matching bindings found for ActionDispatchScope".
 */
const appModule = new ContainerModule((bind, _unbind, isBound, _rebind) => {
    // Bind a warn-level ConsoleLogger. WorkflowServerLogger downgrades the benign
    // "cancelled: dispatcher disposed" in-flight-request rejection (logged at ERROR by
    // DefaultGLSPServer when an editor closes mid-request) to debug; all other errors
    // pass through unchanged.
    bind(Logger).toDynamicValue(ctx =>
        new WorkflowServerLogger(LogLevel.warn, getRequestParentName(ctx))
    ).inSingletonScope();
    
    // Bind LoggerFactory for creating named loggers
    bind(LoggerFactory).toFactory(dynamicContext => (caller?: string) => {
        const logger = dynamicContext.container.get(Logger) as ConsoleLogger;
        if (caller) {
            logger.caller = caller;
        }
        return logger;
    });

    // GLSP 2.7 app-level DI defaults (mirrors node `createAppModule`, sans its logger
    // rebind): the container self-binding + the AsyncLocalStorage-backed action-dispatch
    // scope that `DefaultActionDispatcher` injects. Without these,
    // `NodeGlspVscodeServer`'s `container.get(GLSPServer)` fails to resolve the
    // ActionDispatcher.
    bind(InjectionContainer).toDynamicValue(dynamicContext => dynamicContext.container);
    bind(ActionDispatchScope).to(NodeActionDispatchScope).inSingletonScope();
});

/**
 * Create a configured ServerModule with the Workflow diagram module registered.
 * 
 * @returns Configured server module ready for use with NodeGlspVscodeServer
 */
export function createWorkflowServerModules(
    options?: {
        edits?: EditStrategy;
        modelSourceFactory?: () => DiagramModelSource;
        /** Neutral storage runtime options (settings namespace + operation-prefix). */
        storageOptions?: StorageRuntimeOptions;
        /**
         * DI modules the consuming extension contributes (e.g. the language toolkit's model module
         * binding the runtime config, service, and invoker its operation handlers depend on). Core
         * never imports the toolkit; the modules flow in as opaque `ContainerModule`s.
         */
        additionalServerModules?: ContainerModule[];
        /**
         * Build-time library seam: a factory for the consumer's OWN GLSP
         * `DiagramModule` instance. When supplied it REPLACES the stock
         * {@link WorkflowDiagramModule} in `configureDiagramModule`, so the
         * consumer's server-side DI classes drive the diagram session. The module
         * is constructed in the CALLER's realm — valid only in single-bundle
         * (library) consumption (see {@link DiagramProfile.serverDiagramModule}).
         * Typed as `() => unknown` to keep the neutral contract free of concrete
         * consumer types; narrowed to `DiagramModule` here.
         */
        diagramModuleFactory?: () => unknown;
        /**
         * GLSP-MCP loopback-server opt-in. Absent or `{ enabled:false }` keeps the legacy
         * path byte-identical: neither the server-scope {@link NodeMcpServerModule} nor the
         * per-session {@link DiagramMcpModule} is loaded. When `{ enabled:true }`, both are
         * wired and the launcher boots lazily on a GLSP `initialize` carrying an `mcpServer`
         * config (threaded separately by the extension host).
         */
        mcp?: McpServerModuleOptions;
        /**
         * Lay large graphs out on the Java ELK server (see `elk-server/`).
         * Absent, or `engine: 'elkjs'`, every layout runs on elkjs as before.
         */
        elkServer?: ElkServerOptions;
        /**
         * Where a session says what its load is doing (see `load-progress.ts`):
         * the host, which posts it to the diagram that is waiting. Absent,
         * nothing is said and the diagram shows only that it is opening.
         */
        loadProgress?: LoadProgressSink;
        /**
         * Where a session says which picture files its client's model shows
         * (see `node-picture-facts.ts`): the host, which hands the webview the
         * bytes of those and of no other file. Absent, nothing is said.
         */
        nodePictures?: NodePictureSink;
        /**
         * The chat of each diagram, for a session to put a card or a message
         * to the person there (see `diagram-chat-host.ts`). Absent where the
         * product has no chat.
         */
        chatHost?: DiagramChatHost;
        /**
         * Where the command stack says which files an edit's producer wrote
         * itself (see `out-of-band-writes.ts`): the host, which reloads the
         * diagrams they affect. Absent, those diagrams are reloaded only when
         * the host's file watcher reports the write.
         */
        outOfBandWrites?: OutOfBandWriteSink;
        /**
         * The product's own words for the platform's steps of a load
         * (`DiagramProfile.loadPhaseWords`). Absent, the platform's.
         */
        loadPhaseWords?: LoadPhaseWords;
        /**
         * What the Problems panel names as the source of a graph's
         * diagnostics: the product's name. Absent, `workflow`, as before.
         */
        diagnosticSource?: string;
        /**
         * The name of the Problems collection the graph's diagnostics go
         * in: one per product, so that two products on one copy of the
         * platform never share one. Absent, `workflow-graph`, as before.
         */
        diagnosticCollection?: string;
        /**
         * The activation these servers belong to (any object, compared by
         * identity): its ELK server processes and the debounced saves of its
         * layout records, which `disposeElkServers(owner)` and
         * `flushLayoutPersistence(owner)` end. Absent, they belong to no
         * activation, and only the calls that name none end them.
         */
        owner?: object;
    }
): ServerModule[] {
    const serverModule = new ServerModule();

    // Create additional modules array
    const additionalModules: ContainerModule[] = [];
    
    // Add ELK layout module for automatic layout
    // No defaults: ELK applies them only to a root without options of its
    // own, and `WorkflowLayoutConfigurator.graphOptions` always hands the root
    // a full set, so a value here was never read.
    // `stress` beside `layered`: an automaton's states are placed by it
    // (automaton-layout.ts); everything else is laid out in layers.
    const elkDefaults = {
        algorithms: ['layered', 'stress'],
        defaultLayoutOptions: {}
    };
    const elkLayoutModule = configureELKLayoutModule({ ...elkDefaults, layoutConfigurator: WorkflowLayoutConfigurator });
    additionalModules.push(elkLayoutModule);

    // Large graphs on the Java ELK server, when the product ships it: the
    // engine's ELK becomes one that sends them there and keeps the rest on
    // elkjs. With elkjs chosen it sends none, and still refuses the layout
    // elkjs would hold the host for.
    if (options?.elkServer) {
        const elkFactory = createElkFactory(elkDefaults, options.elkServer, options.owner);
        additionalModules.push(new ContainerModule((_bind, _unbind, _isBound, rebind) => {
            rebind(ElkFactory).toConstantValue(elkFactory);
        }));
    }
    
    // Helper to create WorkflowElkLayoutEngine with proper dependencies
    const createWorkflowElkLayoutEngine = (container: interfaces.Container): WorkflowElkLayoutEngine => {
        const elkFactory = container.get<ElkFactory>(ElkFactory);
        const filter = container.get<ElementFilter>(ElementFilter);
        const configurator = container.get<LayoutConfigurator>(LayoutConfigurator);
        const modelState = container.get<ModelState>(ModelState);
        const actionDispatcher = container.isBound(ActionDispatcher) ? container.get<ActionDispatcher>(ActionDispatcher) : undefined;
        return new WorkflowElkLayoutEngine(elkFactory, filter, configurator, modelState, actionDispatcher);
    };

    // Add custom layout engine module with edge routing coordinate translation
    const customLayoutEngineModule = new ContainerModule((bind, unbind, isBound, rebind) => {
        if (isBound(LayoutEngine)) {
            if (isBound(GlspElkLayoutEngine)) {
                unbind(GlspElkLayoutEngine);
            }
            rebind(LayoutEngine).toDynamicValue(ctx => createWorkflowElkLayoutEngine(ctx.container)).inSingletonScope();
        } else {
            bind(LayoutEngine).toDynamicValue(ctx => createWorkflowElkLayoutEngine(ctx.container)).inSingletonScope();
        }
    });
    additionalModules.push(customLayoutEngineModule);

    // Bind layout persistence (consumer .layout.json) for manual layout + move persistence;
    // none where the profile keeps no layout record (`keepLayoutRecord: false`). Read from the
    // options the host passes (the profile's), not from the session's STORAGE_RUNTIME_OPTIONS
    // binding: the host's store of view options writes the same file and reads the profile
    // (extension-core `viewOptionsStoreOf`), so a consumer module's own binding of the options
    // must not turn the record off for the sessions alone.
    const persistLayoutRecord = options?.storageOptions?.keepLayoutRecord !== false;
    const layoutOwner = options?.owner;
    const layoutPersistenceModule = new ContainerModule((bind) => {
        bind(LayoutPersistenceService).toConstantValue(new LayoutPersistenceService(undefined, { persist: persistLayoutRecord, owner: layoutOwner }));
    });
    additionalModules.push(layoutPersistenceModule);

    // Operation handlers are registered via a multibinding of constructors; that does not
    // automatically bind the handler class for direct injection into other handlers.
    // Bind canonical reroute handler to self so ChangeBounds can reuse it.
    const operationHandlerSelfModule = new ContainerModule((bind, _unbind, isBound) => {
        if (!isBound(WorkflowRerouteEdgesAvoidOverlapsOperationHandler)) {
            bind(WorkflowRerouteEdgesAvoidOverlapsOperationHandler).toSelf().inSingletonScope();
        }
        // The Untangled and Free Ports layouts run the boundary-flow layout with the
        // graph's options set (layout-tuned-handler.ts), so they inject it by class.
        if (!isBound(WorkflowLayoutBoundaryFlowOperationHandler)) {
            bind(WorkflowLayoutBoundaryFlowOperationHandler).toSelf().inSingletonScope();
        }
        // A layout drawn and not saved (the chat's untangle tries).
        if (!isBound(LayoutPreview)) {
            bind(LayoutPreview).toSelf().inSingletonScope();
        }
    });
    additionalModules.push(operationHandlerSelfModule);

    // Per-session auto-layout signal shared by the agent-dispatch MCP tool handlers (which raise
    // it after a structural create) and the model-submission handler (which consumes it to run a
    // boundary-flow layout on the next reload). Session-singleton so one diagram's agent edit
    // never triggers another diagram's relayout.
    const agentStructuralEditSignalModule = new ContainerModule((bind, _unbind, isBound) => {
        if (!isBound(AgentStructuralEditSignal)) {
            bind(AgentStructuralEditSignal).toSelf().inSingletonScope();
        }
    });
    additionalModules.push(agentStructuralEditSignalModule);

    // Per-session channel carrying the outcome of an agent-dispatched (headless) create-node from
    // the operation handler (which rewrites source) back to the MCP create-nodes tool handler
    // (which must report an honest result to the agent). The stock handler's model-index diff can
    // never observe a dialogram create (the model re-sources on a later reload), so the tool reads
    // the authoritative outcome from here instead. Session-singleton so both the operation handler
    // and the tool handler share one instance and outcomes never cross diagrams.
    const agentCreateNodeOutcomeModule = new ContainerModule((bind, _unbind, isBound) => {
        if (!isBound(AgentCreateNodeOutcomeSink)) {
            bind(AgentCreateNodeOutcomeSink).toSelf().inSingletonScope();
        }
        // The same channel for every other edit an agent's tool call makes (see AgentEditOutcomeSink).
        if (!isBound(AgentEditOutcomeSink)) {
            bind(AgentEditOutcomeSink).toSelf().inSingletonScope();
        }
        // The outcome of a panel's edit, said unless the panel answers that a card showed it.
        if (!isBound(EditOutcomeReceipts)) {
            bind(EditOutcomeReceipts).toSelf().inSingletonScope();
        }
    });
    additionalModules.push(agentCreateNodeOutcomeModule);

    // Neutral storage runtime options (settings namespace + operation-prefix), supplied as plain
    // data by the consuming extension. No product literals here.
    // `isBound`-guarded so a consumer-supplied diagram module (loaded FIRST into the
    // session container — see GLSP's client-session factory) that binds its own
    // options WINS: the neutral binding never clobbers the consumer's.
    const storageOptions = options?.storageOptions;
    if (storageOptions) {
        const storageOptionsModule = new ContainerModule((bind, _unbind, isBound) => {
            if (!isBound(STORAGE_RUNTIME_OPTIONS)) {
                bind(STORAGE_RUNTIME_OPTIONS).toConstantValue(storageOptions);
            }
        });
        additionalModules.push(storageOptionsModule);
    }

    // Where a session says what its reader is waiting for: one reporter per
    // session, since a wait is several requests long, and the host's sink
    // when it gave one. Without a sink the reporter says nothing.
    const loadProgress = options?.loadProgress;
    const nodePictures = options?.nodePictures;
    const chatHost = options?.chatHost;
    const outOfBandWrites = options?.outOfBandWrites;
    const loadPhaseWords = options?.loadPhaseWords;
    const diagnosticSource = options?.diagnosticSource?.trim() || undefined;
    const diagnosticCollection = options?.diagnosticCollection?.trim() || undefined;
    additionalModules.push(
        new ContainerModule((bind, _unbind, isBound) => {
            if (loadProgress && !isBound(LOAD_PROGRESS_SINK)) {
                bind(LOAD_PROGRESS_SINK).toConstantValue(loadProgress);
            }
            if (nodePictures && !isBound(NODE_PICTURE_SINK)) {
                bind(NODE_PICTURE_SINK).toConstantValue(nodePictures);
            }
            if (chatHost && !isBound(DIAGRAM_CHAT_HOST)) {
                bind(DIAGRAM_CHAT_HOST).toConstantValue(chatHost);
            }
            if (outOfBandWrites && !isBound(OUT_OF_BAND_WRITE_SINK)) {
                bind(OUT_OF_BAND_WRITE_SINK).toConstantValue(outOfBandWrites);
            }
            if (!isBound(LoadProgressReporter)) {
                bind(LoadProgressReporter).toSelf().inSingletonScope();
            }
            if (loadPhaseWords && !isBound(LOAD_PHASE_WORDS)) {
                bind(LOAD_PHASE_WORDS).toConstantValue(loadPhaseWords);
            }
            // One per session: what is cancelled is that session's loads.
            if (!isBound(LoadCancellation)) {
                bind(LoadCancellation).toSelf().inSingletonScope();
            }
            if (diagnosticSource && !isBound(DIAGNOSTIC_SOURCE)) {
                bind(DIAGNOSTIC_SOURCE).toConstantValue(diagnosticSource);
            }
            if (diagnosticCollection && !isBound(DIAGNOSTIC_COLLECTION)) {
                bind(DIAGNOSTIC_COLLECTION).toConstantValue(diagnosticCollection);
            }
        })
    );

    // DI modules contributed by the consuming extension (e.g. the language toolkit's model module
    // binding the runtime config + service + invoker the moved operation handlers depend on).
    for (const contributedModule of options?.additionalServerModules ?? []) {
        additionalModules.push(contributedModule);
    }

    // Bind the DiagramModelSource (graph acquisition + language-specific source analysis) the
    // source-model-storage delegates to. The concrete model source lives in the language toolkit;
    // core stays neutral and receives it through a consumer-supplied factory (extension-core's
    // diagram-profile adapter builds it). When no factory is supplied (headless/tests), storage
    // degrades gracefully via its @optional() binding.
    // `isBound`-guarded (same rationale as storageOptions above): a consumer module
    // that binds its OWN model source keeps it; the neutral binding only fills the gap.
    const modelSourceFactory = options?.modelSourceFactory;
    if (modelSourceFactory) {
        const modelSourceModule = new ContainerModule((bind, _unbind, isBound) => {
            if (!isBound(DIAGRAM_MODEL_SOURCE)) {
                bind(DIAGRAM_MODEL_SOURCE).toDynamicValue(() => modelSourceFactory()).inSingletonScope();
            }
        });
        additionalModules.push(modelSourceModule);
    }

    // GLSP-MCP opt-in: when enabled, append the per-session MCP diagram module (diagram-scope
    // tool/resource/prompt handlers) to the session module array. Loaded LAST so consumer
    // diagram/model bindings it reads (e.g. ModelState, OperationHandlerRegistry) are already
    // present. When the flag is off nothing is added — the legacy session array is untouched.
    const mcpEnabled = options?.mcp?.enabled === true;
    if (mcpEnabled) {
        additionalModules.push(new DiagramMcpModule({
            tools: options?.mcp?.tools ?? [],
            edits: options?.edits,
            // A diagram module of the product's own has no untangle Apply to put a try through.
            untangle: !options?.diagramModuleFactory
        }));
    }

    // Configure the diagram module with the additional modules. A consumer-supplied
    // `diagramModuleFactory` (build-time library mode) replaces the stock module;
    // otherwise the stock WorkflowDiagramModule is used, byte-identical to before.
    const diagramModule = options?.diagramModuleFactory
        ? (options.diagramModuleFactory() as DiagramModule)
        : new WorkflowDiagramModule({ edits: options?.edits });
    serverModule.configureDiagramModule(diagramModule, ...additionalModules);

    // Assemble the returned server-scope module list. Logger module first, then the server
    // module. When MCP is enabled, append the server-scope NodeMcpServerModule — its own
    // `configure` binds the launcher and aliases it under GLSPServerInitializer +
    // GLSPServerListener (we never hand-bind those lifecycle hooks). The launcher then boots
    // the loopback HTTP server lazily on the first `initialize` carrying an `mcpServer` config.
    const serverModules: ServerModule[] = [appModule as unknown as ServerModule, serverModule];
    if (mcpEnabled) {
        // `session-info` names the file of each session (session-info-names-files.ts).
        const nodeMcpServerModule = new FileNamingMcpServerModule({});
        serverModules.push(nodeMcpServerModule as unknown as ServerModule);
    }
    return serverModules;
}
