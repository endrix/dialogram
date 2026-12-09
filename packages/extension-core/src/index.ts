export {
    type DiagramCommandIds,
    type DiagramOperationKinds,
    type DiagramStorageOptions,
    type DiagramChatConfig,
    type DiagramRunHost,
    type DiagramRunEnd,
    type DiagramRunDriverFactory,
    type DiagramLiveOverlaySource,
    type DiagramStatusSource,
    type DiagramStatusContext,
    type DialogramApi,
    type DiagramProfile,
    type DiagramProfileHandle,
    type ElkEngineRates,
    type ElkServerSettingName,
    type ChatPayload,
    type ChatMessageSink,
    type ChatCommandContribution,
    type ChatCommandContext,
    type ChatCommandResult,
    type InProcessChatTool,
    DIALOGRAM_API_VERSION,
    DIALOGRAM_EXTENSION_ID,
    isApiVersionCompatible
} from './api';

export { activateProfileRuntime } from './extension/profile-runtime';

// The ELK server options a profile's settings choose, as the diagram server
// gets them: for a product's own code that weighs layout cost by engine.
export {
    elkServerOptionsOf,
    type SettingsSection
} from './extension/diagram/profile-elk-server-options';

export {
    activeSourceInWindow,
    resolveDiagramOpenTarget,
    type DiagramOpenTargetArg,
    type ResolveDiagramOpenTargetOptions
} from './extension/diagram/open-diagram-target';

export { ExecutionOverlayRegistry } from './extension/diagram/execution-overlay';

// A diagram export's question, file and failure, answered as a diagram
// editor answers them: for a product's own panel that draws diagrams with
// the platform's client.
export { answerDiagramExport, type DiagramExportHost } from './extension/diagram/diagram-export-host';
