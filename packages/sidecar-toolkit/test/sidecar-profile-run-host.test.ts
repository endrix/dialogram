// What the platform hands its run driver when a product's profile makes one:
// the host, field by field (the human port `askUser` must be among them, or a
// running agent's question never reaches the chat and the driver prompts
// through VS Code instead), and the run arguments and inputs of a product
// whose CLI has a `run` of its own.
import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

const constructed: Array<{ config: any; host: any }> = [];
vi.mock('../src/cli-run-driver.js', () => ({
    CliRunDriver: class {
        constructor(config: any, host: any) {
            constructed.push({ config, host });
        }
        registerCommands(): void {}
        watchLiveOverlay(): { dispose(): void } { return { dispose: () => {} }; }
        onLiveOverlaySignature(): { dispose(): void } { return { dispose: () => {} }; }
        dispose(): void {}
    }
}));

import { createSidecarDiagramProfile, type SidecarProfileInput } from '../src/sidecar-diagram-profile';

function input(): SidecarProfileInput {
    const commands = Object.fromEntries([
        'openDiagram', 'openDiagramSplit', 'layoutDiagram', 'refreshDiagramModel', 'renameEntityByName', 'undo', 'redo',
        'fitToScreen', 'center', 'exportSvg', 'toggleGrid', 'setQueueTraceVisible', 'stopWorkflow', 'runWorkflow',
        'layoutDiagramIfNeeded', 'setAgentToolConfig', 'getAgentToolConfig', 'createAgentToolPolicyFile',
        'chatAddViewerEditor', 'chatAddViewerTask', 'sidecarEdit', 'sidecarSend', 'createNewContainer'
    ].map((k) => [k, `pfx.${k}`])) as SidecarProfileInput['commands'];
    return {
        key: 'p', displayName: 'P', settingsNamespace: 'p', customEditorViewType: 'p.diagram',
        glspClientId: 'p.client', glspClientName: 'p', commands,
        operationKinds: { createEntityPort: 'op.c', deleteEntityPort: 'op.d' },
        sidecarOperationPrefix: 'p', sidecarCommandSettingKey: 'sidecarCommand', sidecarCommandDefault: 'p-sidecar',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'p', acceptedOperationPrefixes: ['p'],
        graphAcquisition: 'cli-plan', cliGraphArgs: (file) => ['plan', file],
        undoLabelSuffix: ' (p)',
        createNodeStrings: {
            newTypeNamePrompt: () => 'n', typeLabel: () => 't', classNamePlaceholder: () => 'c', sidecarDisplayName: 's',
            invalidCapabilitiesResponse: 'i', missingCapabilities: () => 'm', invalidListResponse: () => 'l'
        },
        createNodeBehavior: { capabilityProbeBeforeCreate: false, mergeProjectDiscoveredTypes: true, surfaceSidecarListErrors: false },
        sourceExtension: '.py', exportOp: 'export', mcpEnabledSetting: { section: 'p.chat', key: 'enableMcpTools', default: true },
        scopeArgKey: 'workflow', newContainer: { label: 'W', decorator: 'workflow', importLine: 'from p import workflow' },
        identifierNoun: 'Python',
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'glow', agentToolsSettingKey: 'agentTools',
        agentToolAuthSettingKey: 'agentToolAuth', agentToolPolicySettingKey: 'agentToolPolicy',
        agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs', agentToolRegistrySettingKey: 'agentToolRegistry',
        agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        chat: { name: 'p', fullName: 'P chat' }
    } as SidecarProfileInput;
}

function platformHost(askUser?: (q: unknown, uri: string) => Promise<unknown>) {
    return {
        overlay: { emitEvents: () => {} },
        requestRefresh: () => {},
        output: { appendLine: () => {}, append: () => {}, show: () => {} } as unknown as vscode.OutputChannel,
        useLiveOverlaySignatureSource: () => {},
        askUser
    };
}

describe("the run driver's host", () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    it("forwards the platform's askUser, question and diagram alike", async () => {
        constructed.length = 0;
        const asked: Array<[unknown, string]> = [];
        const profile = createSidecarDiagramProfile(input());
        profile.runDriver!(context, platformHost(async (q, uri) => { asked.push([q, uri]); return { answer: 'Allow' }; }) as any);
        const host = constructed[0].host;
        const question = { id: 1, agent: 'ask', question: 'Write /tmp/ask-flow/1-x.txt', choices: ['Allow', 'Reject'] };
        await expect(host.askUser(question, 'file:///w/flow.py')).resolves.toEqual({ answer: 'Allow' });
        expect(asked).toEqual([[question, 'file:///w/flow.py']]);
    });

    it('leaves askUser out when the platform has none, so the driver prompts itself', () => {
        constructed.length = 0;
        createSidecarDiagramProfile(input()).runDriver!(context, platformHost() as any);
        expect(constructed[0].host.askUser).toBeUndefined();
    });
});

describe("a product whose CLI has a `run` of its own", () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    /** A profile of a diagram the sidecar exports, as such a product has. */
    function driverConfig(overrides: Partial<SidecarProfileInput>): any {
        constructed.length = 0;
        const profile = createSidecarDiagramProfile({ ...input(), graphAcquisition: 'sidecar-export', ...overrides } as SidecarProfileInput);
        profile.runDriver!(context, platformHost() as any);
        return constructed[0].config;
    }

    it('hands the driver the arguments it says, and asks for the inputs it names', async () => {
        const config = driverConfig({
            cliRunArgs: run => ['run', `${run.file}:${run.workflowName}`, '-i', run.inputs[0]?.value ?? ''],
            runInputs: [{ name: 'Input file', type: 'File' }]
        });
        expect(config.cliRunArgs({
            file: '/w/n.py', outDir: '/w/wf-out', workflowName: 'top',
            inputs: [{ name: 'Input file', value: '/w/in.bin', type: 'File' }]
        })).toEqual(['run', '/w/n.py:top', '-i', '/w/in.bin']);
        await expect(config.planRun(vscode.Uri.file('/w/n.py'), 'top')).resolves.toEqual({
            workflowName: 'top',
            inputs: [{ name: 'Input file', type: 'File' }]
        });
    });

    it('asks for what a function answers for the file and the graph that runs', async () => {
        const asked: unknown[] = [];
        const config = driverConfig({
            runInputs: async run => {
                asked.push(run);
                return run.workflowName === 'reads_file' ? [{ name: 'Input file', type: 'File' }] : [];
            }
        });
        await expect(config.planRun(vscode.Uri.file('/w/n.py'), 'reads_file')).resolves.toEqual({
            workflowName: 'reads_file',
            inputs: [{ name: 'Input file', type: 'File' }]
        });
        await expect(config.planRun(vscode.Uri.file('/w/n.py'), 'counts')).resolves.toEqual({ workflowName: 'counts', inputs: [] });
        // A run that names no graph says so: the file alone is given.
        await expect(config.planRun(vscode.Uri.file('/w/n.py'), undefined)).resolves.toEqual({ inputs: [] });
        expect(asked).toEqual([
            { file: '/w/n.py', workflowName: 'reads_file' },
            { file: '/w/n.py', workflowName: 'counts' },
            { file: '/w/n.py' }
        ]);
    });

    it('asks for nothing where it names no input, and runs as the runtime does where it says no arguments', () => {
        const config = driverConfig({});
        expect(config.planRun).toBeUndefined();
        expect(config.cliRunArgs).toBeUndefined();
    });

    /** The Run tool of the chat, and whether it takes values for the inputs. */
    const runToolTakesInputs = (overrides: Partial<SidecarProfileInput>): boolean => {
        const profile = createSidecarDiagramProfile({ ...input(), ...overrides } as SidecarProfileInput);
        const tool = (profile.chat?.tools ?? []).find(each => each.name === 'run_workflow');
        return Boolean(tool && 'inputs' in ((tool.inputSchema as any)?.properties ?? {}));
    };

    it("lets the chat give values for the inputs it names, and for a plan's", () => {
        expect(runToolTakesInputs({ graphAcquisition: 'sidecar-export', runInputs: [{ name: 'Input file', type: 'File' }] })).toBe(true);
        expect(runToolTakesInputs({})).toBe(true);
        // A function may name some for one file and none for another.
        expect(runToolTakesInputs({ graphAcquisition: 'sidecar-export', runInputs: () => [] })).toBe(true);
        expect(runToolTakesInputs({ graphAcquisition: 'sidecar-export' })).toBe(false);
    });
});

describe('how a run is stopped', () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    function driverConfig(overrides: Partial<SidecarProfileInput>): any {
        constructed.length = 0;
        createSidecarDiagramProfile({ ...input(), ...overrides } as SidecarProfileInput).runDriver!(context, platformHost() as any);
        return constructed[0].config;
    }

    it('is by the stages the product gives', () => {
        const runStop = { signals: ['SIGINT', 'SIGINT'] as NodeJS.Signals[], offers: ['Stop at once', 'Kill the run'] };
        expect(driverConfig({ runStop }).runStop).toEqual(runStop);
    });

    it('is as before for a product that gives none: the driver is not told of stages', () => {
        expect('runStop' in driverConfig({})).toBe(false);
    });
});

describe('the folder a relative run-output setting is read from', () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    it("reaches the run driver and the server alike, with the product's setting key", () => {
        const runOutputBase = (file: string) => file.replace(/\/src\/[^/]+$/, '');
        constructed.length = 0;
        const profile = createSidecarDiagramProfile({ ...input(), runOutputDirSettingKey: 'outputFolder', runOutputBase } as SidecarProfileInput);
        profile.runDriver!(context, platformHost() as any);
        expect(constructed[0].config.runOutputBase).toBe(runOutputBase);
        expect(profile.storageOptions?.runOutputBase).toBe(runOutputBase);
        expect(profile.storageOptions?.runOutputDirSettingKey).toBe('outputFolder');
    });

    it('is the file\'s own folder for a product that names none', () => {
        constructed.length = 0;
        const profile = createSidecarDiagramProfile(input());
        profile.runDriver!(context, platformHost() as any);
        expect(constructed[0].config.runOutputBase).toBeUndefined();
        expect(profile.storageOptions?.runOutputBase).toBeUndefined();
        expect(profile.storageOptions?.runOutputDirSettingKey).toBe('runOutputDir');
    });
});

describe('the step a resume starts at', () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    function driverConfig(overrides: Partial<SidecarProfileInput>): any {
        constructed.length = 0;
        createSidecarDiagramProfile({ ...input(), ...overrides } as SidecarProfileInput).runDriver!(context, platformHost() as any);
        return constructed[0].config;
    }

    it('is asked of the product that answers it', () => {
        const cliResumeStep = (_runDir: string, step: number) => ({ step: step - 1 });
        expect(driverConfig({ cliResumeStep }).cliResumeStep).toBe(cliResumeStep);
    });

    it('is the platform’s for a product that does not: the driver is not told of one', () => {
        expect('cliResumeStep' in driverConfig({})).toBe(false);
    });
});

describe('whether a run with no step resumes from its start', () => {
    const context = { workspaceState: { get: () => undefined, update: async () => undefined }, subscriptions: [] } as any;

    function driverConfig(overrides: Partial<SidecarProfileInput>): any {
        constructed.length = 0;
        createSidecarDiagramProfile({ ...input(), ...overrides } as SidecarProfileInput).runDriver!(context, platformHost() as any);
        return constructed[0].config;
    }

    it('is asked of the product that answers it', () => {
        const cliResumeFromStart = (_runDir: string) => ({ fromStart: true as const });
        expect(driverConfig({ cliResumeFromStart }).cliResumeFromStart).toBe(cliResumeFromStart);
    });

    it('is no for a product that does not, even one that gives the step a resume starts at: the driver is not told of one', () => {
        expect('cliResumeFromStart' in driverConfig({})).toBe(false);
        expect('cliResumeFromStart' in driverConfig({ cliResumeStep: (_runDir: string, step: number) => ({ step }) })).toBe(false);
    });
});
