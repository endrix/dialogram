/**
 * A sidecar product's read-only parameters (`readOnlyParameters` on the
 * input: what of a node's metadata the property panel shows and does not let
 * a person edit) reach the server's storage options as the product gave
 * them; without one there is none.
 */
import { describe, expect, it } from 'vitest';
import { createSidecarDiagramProfile, type SidecarProfileInput } from '../src/sidecar-diagram-profile';

const COMMANDS = Object.fromEntries(
    [
        'openDiagram', 'openDiagramSplit', 'layoutDiagram', 'refreshDiagramModel',
        'renameEntityByName', 'undo', 'redo', 'fitToScreen', 'center', 'exportSvg',
        'toggleGrid', 'setQueueTraceVisible', 'stopWorkflow', 'runWorkflow',
        'layoutDiagramIfNeeded', 'setAgentToolConfig', 'getAgentToolConfig',
        'createAgentToolPolicyFile', 'chatAddViewerEditor', 'chatAddViewerTask',
        'sidecarEdit', 'sidecarSend', 'createNewContainer'
    ].map((k) => [k, `pfx.${k}`])
) as SidecarProfileInput['commands'];

function input(overrides: Partial<SidecarProfileInput> = {}): SidecarProfileInput {
    return {
        key: 'demo',
        displayName: 'Demo',
        settingsNamespace: 'demo',
        customEditorViewType: 'demo.diagram',
        glspClientId: 'demo.client',
        glspClientName: 'demo',
        commands: COMMANDS,
        operationKinds: { createEntityPort: 'op.createEntityPort', deleteEntityPort: 'op.deleteEntityPort' },
        sidecarOperationPrefix: 'demo',
        sidecarCommandSettingKey: 'sidecarCommand',
        sidecarCommandDefault: 'demo-sidecar',
        cliCommandSettingKey: 'cliCommand',
        cliCommandDefault: 'demo',
        acceptedOperationPrefixes: ['demo'],
        graphAcquisition: 'cli-plan',
        cliGraphArgs: (file) => ['plan', file],
        undoLabelSuffix: ' (demo)',
        createNodeStrings: {
            newTypeNamePrompt: () => 'Name',
            typeLabel: () => 'type',
            classNamePlaceholder: () => 'Name',
            sidecarDisplayName: 'Demo sidecar',
            invalidCapabilitiesResponse: 'invalid',
            missingCapabilities: () => 'missing',
            invalidListResponse: () => 'invalid'
        },
        createNodeBehavior: {
            capabilityProbeBeforeCreate: false,
            mergeProjectDiscoveredTypes: false,
            surfaceSidecarListErrors: false
        },
        sourceExtension: '.demo',
        mcpEnabledSetting: { section: 'demo.chat', key: 'enableMcpTools', default: false },
        scopeArgKey: 'unit',
        newContainer: { label: 'Unit', decorator: 'unit', importLine: '' },
        identifierNoun: 'Demo',
        runOutputDirSettingKey: 'runOutputDir',
        liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools',
        agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy',
        agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry',
        agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        chat: { name: 'demo', fullName: 'Demo', skill: 'skill' },
        ...overrides
    };
}

describe("a product's read-only parameters", () => {
    it('reach the storage options as the product gave them', () => {
        const readOnlyParameters: SidecarProfileInput['readOnlyParameters'] = meta =>
            Array.isArray(meta['extras']) ? [{ name: 'first', value: '[2, 3]', reason: 'Set where the node is declared.' }] : undefined;
        const profile = createSidecarDiagramProfile(input({ readOnlyParameters }));
        expect(profile.storageOptions?.readOnlyParameters).toBe(readOnlyParameters);
        expect(profile.storageOptions?.readOnlyParameters?.({ extras: [] })).toEqual([{ name: 'first', value: '[2, 3]', reason: 'Set where the node is declared.' }]);
    });

    it('are none without one', () => {
        expect(createSidecarDiagramProfile(input()).storageOptions?.readOnlyParameters).toBeUndefined();
    });
});
