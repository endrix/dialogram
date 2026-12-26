/**
 * A product says how the node a run's recorded error names is drawn
 * (`SidecarProfileInput.recordedErrorStatus`): failed, or stopped where the
 * run's stop interrupted that firing. The model source hands it to the server
 * as `analysis.overlayErrorStatus`; a product that says nothing of it has none,
 * and its nodes are drawn failed as before. Its reading of the firings that
 * did not end well (`recordedFiringOutcomes`) reaches the server the same way,
 * as `analysis.overlayFiringOutcomes`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Module } from 'node:module';
import * as path from 'node:path';
import * as vscodeMock from './vscode-mock';
import { createSidecarDiagramProfile, type SidecarProfileInput } from '../src/sidecar-diagram-profile';
import { createSidecarModelSource } from '../src/server/cli-graph-model-source';
import type { SidecarRuntimeConfig } from '../src/server/sidecar-runtime-config';

const FIXTURES = path.join(__dirname, 'fixtures');

const COMMANDS: SidecarProfileInput['commands'] = Object.fromEntries(
    [
        'openDiagram', 'openDiagramSplit', 'layoutDiagram', 'refreshDiagramModel',
        'renameEntityByName', 'undo', 'redo', 'fitToScreen', 'center', 'exportSvg',
        'toggleGrid', 'setQueueTraceVisible', 'stopWorkflow', 'runWorkflow',
        'layoutDiagramIfNeeded', 'setAgentToolConfig', 'getAgentToolConfig',
        'createAgentToolPolicyFile', 'chatAddViewerEditor', 'chatAddViewerTask',
        'sidecarEdit', 'sidecarSend', 'createNewContainer'
    ].map((k) => [k, `doc.${k}`])
) as SidecarProfileInput['commands'];

function input(overrides: Partial<SidecarProfileInput> = {}): SidecarProfileInput {
    return {
        key: 'doc',
        displayName: 'Doc Diagrams',
        settingsNamespace: 'docLang',
        customEditorViewType: 'doc.diagram',
        glspClientId: 'doc.client',
        glspClientName: 'doc',
        commands: COMMANDS,
        operationKinds: { createEntityPort: 'op.createEntityPort', deleteEntityPort: 'op.deleteEntityPort' },
        sidecarOperationPrefix: 'doc',
        sidecarCommandSettingKey: 'sidecarCommand',
        sidecarCommandDefault: path.join(FIXTURES, 'fake-sidecar.cjs'),
        cliCommandSettingKey: 'cliCommand',
        cliCommandDefault: process.execPath,
        acceptedOperationPrefixes: ['doc'],
        graphAcquisition: 'cli-plan',
        cliGraphArgs: (file) => [path.join(FIXTURES, 'fake-cli.cjs'), 'plan', file, '--format', 'graph'],
        undoLabelSuffix: ' (doc)',
        createNodeStrings: {
            newTypeNamePrompt: () => 'New class name',
            typeLabel: () => 'unit',
            classNamePlaceholder: () => 'MyUnit',
            sidecarDisplayName: 'Doc sidecar',
            invalidCapabilitiesResponse: 'invalid caps',
            missingCapabilities: () => 'missing',
            invalidListResponse: () => 'invalid list'
        },
        createNodeBehavior: { capabilityProbeBeforeCreate: true, mergeProjectDiscoveredTypes: false, surfaceSidecarListErrors: true },
        sourceExtension: '.doc.txt',
        mcpEnabledSetting: { section: 'doc.chat', key: 'enableMcpTools', default: true },
        scopeArgKey: 'unit',
        newContainer: { label: 'Document', decorator: '', importLine: '', template: (name) => `# ${name}\n` },
        runOutputDirSettingKey: 'runOutputDir',
        liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools',
        agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy',
        agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry',
        agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        chat: { name: 'doc', fullName: 'Doc Diagrams', sourceMimeType: 'text/plain' },
        ...overrides
    };
}

// The model source does a bare `require('vscode')`, which vitest's alias does not cover.
let originalModuleLoad: (request: string, parent: unknown, isMain: boolean) => unknown;
beforeAll(() => {
    originalModuleLoad = (Module as any)._load;
    (Module as any)._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
        return request === 'vscode' ? vscodeMock : originalModuleLoad.call(this, request, parent, isMain);
    };
});
afterAll(() => {
    (Module as any)._load = originalModuleLoad;
});

const stop = (error: Readonly<Record<string, unknown>>) => (error.stopped === true ? 'stopped' as const : 'failed' as const);

describe("a product's reading of a run's recorded error", () => {
    it('reaches the server through the model source of the profile', () => {
        const analysis = createSidecarDiagramProfile(input({ recordedErrorStatus: stop })).modelSource!().analysis!;
        expect(analysis.overlayErrorStatus?.({ stopped: true })).toBe('stopped');
        expect(analysis.overlayErrorStatus?.({ message: 'bad' })).toBe('failed');
    });

    it('is absent where the product gives none, so that every such node is drawn failed as before', () => {
        expect(createSidecarDiagramProfile(input()).modelSource!().analysis!.overlayErrorStatus).toBeUndefined();
    });

    it('is the model source’s on both ways a graph is acquired', () => {
        const base = { graphAcquisition: 'sidecar-export' } as unknown as SidecarRuntimeConfig;
        expect(createSidecarModelSource({ ...base, recordedErrorStatus: stop }).analysis?.overlayErrorStatus?.({ stopped: true })).toBe('stopped');
        expect(createSidecarModelSource(base).analysis?.overlayErrorStatus).toBeUndefined();
    });
});

/** A product's reading of a run's record for the firings that did not end well (its words, read from its own field). */
const ends = (record: Readonly<Record<string, unknown>>) =>
    (Array.isArray(record.ends) ? record.ends as Array<{ instancePath: string[]; status: 'failed' | 'stopped' }> : undefined);

describe("a product's reading of a run's record for its firings' ends", () => {
    const record = { ends: [{ instancePath: ['team', 'writer'], status: 'failed' }] };

    it('reaches the server through the model source of the profile, and is absent where the product gives none', () => {
        const analysis = createSidecarDiagramProfile(input({ recordedFiringOutcomes: ends })).modelSource!().analysis!;
        expect(analysis.overlayFiringOutcomes?.(record)).toEqual(record.ends);
        // A product that gives none: a record draws what it drew before.
        expect(createSidecarDiagramProfile(input()).modelSource!().analysis!.overlayFiringOutcomes).toBeUndefined();
    });

    it('is the model source’s on both ways a graph is acquired', () => {
        const base = { graphAcquisition: 'sidecar-export' } as unknown as SidecarRuntimeConfig;
        expect(createSidecarModelSource({ ...base, recordedFiringOutcomes: ends }).analysis?.overlayFiringOutcomes?.(record)).toEqual(record.ends);
        expect(createSidecarModelSource(base).analysis?.overlayFiringOutcomes).toBeUndefined();
        const cli = { graphAcquisition: 'cli-plan', cliGraphArgs: () => [] } as unknown as SidecarRuntimeConfig;
        expect(createSidecarModelSource({ ...cli, recordedFiringOutcomes: ends }).analysis?.overlayFiringOutcomes?.(record)).toEqual(record.ends);
    });
});
