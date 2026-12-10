/**
 * The host of a product built on the published packages, as a product in
 * library mode has it: the toolkit assembles a profile and extension-core
 * activates it, in this bundle. It imports the subpaths products import.
 */
import type * as vscode from 'vscode';
import { Container } from 'inversify';
import { activateProfileRuntime, type DiagramProfileHandle } from '@dialogram/extension-core';
import { DIALOGRAM_API_VERSION } from '@dialogram/extension-core/api';
import { activateLazyPlatform } from '@dialogram/extension-core/lazy';
import { createSidecarDiagramProfile, type SidecarProfileInput } from '@dialogram/sidecar-toolkit';
import { sourceExtensionsOf } from '@dialogram/sidecar-toolkit/sidecar-source-marker';
import { graphPayloadToDoc } from '@dialogram/sidecar-toolkit/server/graph-payload-to-doc';
import { NAV_TRAIL_ARG } from '@dialogram/diagram-server/server/graph-load-request-options';
import { GraphGModelSource } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { hierarchyRootAt } from '@dialogram/shared';

export const PROFILE_INPUT: SidecarProfileInput = {
    key: 'fixture',
    displayName: 'Fixture',
    settingsNamespace: 'fixture',
    customEditorViewType: 'fixture.diagram',
    sidecarOperationPrefix: 'fixture',
    sidecarCommandSettingKey: 'sidecarCommand',
    sidecarCommandDefault: 'fixture-sidecar',
    cliCommandSettingKey: 'cliCommand',
    cliCommandDefault: 'fixture',
    graphAcquisition: 'cli-plan',
    cliGraphArgs: (file: string) => ['plan', file],
    createNodeStrings: {
        newTypeNamePrompt: kind => `Name of the new ${kind}`,
        typeLabel: kind => kind,
        classNamePlaceholder: () => 'Name',
        sidecarDisplayName: 'fixture sidecar',
        invalidCapabilitiesResponse: 'The sidecar answered no capabilities.',
        missingCapabilities: ops => `The sidecar cannot ${ops.join(', ')}.`,
        invalidListResponse: (action, field) => `The sidecar answered ${action} without ${field}.`
    },
    createNodeBehavior: { capabilityProbeBeforeCreate: false, mergeProjectDiscoveredTypes: false, surfaceSidecarListErrors: true },
    sourceExtension: '.fx',
    mcpEnabledSetting: { section: 'fixture.chat', key: 'enableMcpTools', default: true },
    newContainer: { label: 'Unit', decorator: 'unit', importLine: '' },
    identifierNoun: 'Fixture',
    exportOp: 'exportGraph',
    chat: { name: 'fixture', fullName: 'Fixture' }
};

export function profile() {
    return createSidecarDiagramProfile(PROFILE_INPUT);
}

/** What the smoke test checks once the bundle has loaded. */
export function loaded() {
    const assembled = profile();
    const container = new Container();
    container.load(...assembled.serverModules);
    return {
        apiVersion: DIALOGRAM_API_VERSION,
        activateProfileRuntime: typeof activateProfileRuntime,
        activateLazyPlatform: typeof activateLazyPlatform,
        sourceExtensions: sourceExtensionsOf(PROFILE_INPUT),
        navTrailArg: NAV_TRAIL_ARG,
        graphPayloadToDoc: typeof graphPayloadToDoc,
        graphGModelSource: typeof GraphGModelSource,
        hierarchyRootAt: typeof hierarchyRootAt,
        serverModules: assembled.serverModules.length,
        operationModules: assembled.edits === 'read-only' ? 0 : assembled.edits.operationModules.length
    };
}

export function activate(context: vscode.ExtensionContext): Promise<DiagramProfileHandle> {
    return activateProfileRuntime(context, profile());
}
