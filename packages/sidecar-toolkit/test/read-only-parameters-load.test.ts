/**
 * A product's `readOnlyParameters` that fails does not stop the diagram: a
 * graph loaded through the real storage (`loadSourceModelDocument`, the
 * fake CLI's graph of two nodes) is drawn whole, the node the function
 * failed for without read-only parameters, the other with them, and the
 * failure is said in one line. A function that returns a Promise gives
 * nothing, said once whatever the loads; one that changes the metadata it
 * is given changes nothing of the node.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata as M } from '@dialogram/shared';
import { Module } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscodeMock from './vscode-mock';
import {
    WorkflowSourceModelStorage,
    WORKFLOW_LAYOUT_PERSISTENCE_KEY,
    WORKFLOW_NETWORK_MODEL_KEY
} from '@dialogram/diagram-server/server/diagram-glsp-module';
import { createSidecarModelSource } from '../src/server/cli-graph-model-source';
import { type SidecarRuntimeConfig } from '../src/server/sidecar-runtime-config';
import { NEUTRAL_CREATE_NODE_CONFIG } from './fixtures/create-node-config';

const FIXTURES = path.join(__dirname, 'fixtures');
const FAKE_CLI = path.join(FIXTURES, 'fake-cli.cjs');
const FAKE_SIDECAR = path.join(FIXTURES, 'fake-sidecar.cjs');

const FIXTURE_OP_KINDS = { createEntityPort: 'op.createEntityPort', deleteEntityPort: 'op.deleteEntityPort' };

/** A tool's runtime config wired to the fake CLI (`plan --format graph --best-effort`). */
function planCfg(): SidecarRuntimeConfig {
    return {
        settingsNamespace: 'wfLang',
        sidecarOperationPrefix: 'tool',
        sidecarCommandSettingKey: 'toolSidecarCommand',
        sidecarCommandDefault: FAKE_SIDECAR,
        cliCommandSettingKey: 'toolCommand',
        cliCommandDefault: process.execPath,
        cliPythonModule: undefined,
        operationKinds: FIXTURE_OP_KINDS,
        ...NEUTRAL_CREATE_NODE_CONFIG,
        acceptedOperationPrefixes: ['tool'],
        graphAcquisition: 'cli-plan',
        cliGraphArgs: (file: string) => [FAKE_CLI, 'plan', file, '--format', 'graph', '--best-effort']
    };
}


const tempPaths: string[] = [];
const envKeys = ['FAKE_CLI_LOG', 'FAKE_SIDECAR_LOG', 'FAKE_SIDECAR_FAIL'] as const;

// WorkflowSourceModelStorage internally does `require('vscode')` (not `import`) at a couple of
// call sites (`getCliInvocation`, `tryLoadGraphFromSidecar`) to reach the real VS Code API when
// hosted in the extension. Vitest's `vscode` alias (vitest.config.ts) only covers ESM `import`
// resolution, so a bare `require('vscode')` throws "Cannot find module" under vitest and those
// methods silently fall back to hardcoded defaults, bypassing the injected `runtimeProfile`
// stub entirely (masking the very seam this suite spawns real processes through). Patch Node's
// module loader for the lifetime of this file only, restored in afterAll, so `require('vscode')`
// resolves to the same mock `import('vscode')` already resolves to.
let originalModuleLoad: (request: string, parent: unknown, isMain: boolean) => unknown;
beforeAll(() => {
    originalModuleLoad = (Module as any)._load;
    (Module as any)._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalModuleLoad.call(this, request, parent, isMain);
    };
});
afterAll(() => {
    (Module as any)._load = originalModuleLoad;
});

afterEach(() => {
    for (const key of envKeys) {
        delete process.env[key];
    }
    for (const p of tempPaths.splice(0)) {
        fs.rmSync(p, { recursive: true, force: true });
    }
});

function makeLogFile(prefix: string): string {
    const file = path.join(os.tmpdir(), `${prefix}-${process.pid}-${Math.random().toString(36).slice(2)}.log`);
    tempPaths.push(file);
    return file;
}

function readLogLines(file: string): unknown[] {
    if (!fs.existsSync(file)) {
        return [];
    }
    const content = fs.readFileSync(file, 'utf8').trim();
    if (content === '') {
        return [];
    }
    return content.split('\n').map(line => JSON.parse(line));
}

function makeWorkflowFile(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
    tempPaths.push(dir);
    const file = path.join(dir, 'pipeline.py');
    fs.writeFileSync(file, '# characterization fixture workflow stub\n', 'utf8');
    return file;
}


/** ModelState stub matching the shape `finishLoadFromDoc` writes to (set/get) and reads root from (updateRoot). */
function makeModelStateStub(): { set: (key: unknown, value: unknown) => void; get: (key: unknown) => unknown; updateRoot: (root: unknown) => void; root: unknown } {
    const store = new Map<unknown, unknown>();
    let root: unknown;
    return {
        set: (key: unknown, value: unknown) => {
            store.set(key, value);
        },
        get: (key: unknown) => store.get(key),
        updateRoot: (r: unknown) => {
            root = r;
        },
        get root(): unknown {
            return root;
        }
    };
}

/**
 * Stubs the overlay/history/agent side-channels `finishLoadFromDoc` calls after building the
 * GModel root. These read run-log files and VS Code workspace state unrelated to the CLI/
 * sidecar/doc-conversion behavior these tests pin; cribbed from the equivalent stub set in
 * cross-file-navigation-overlay.test.ts (`finishLoadFromDoc` root-parameters test).
 */
function stubOverlaySideChannels(storage: Record<string, unknown>): void {
    storage.applyViewerOverlayToEdges = async () => undefined;
    storage.applyAgentContextToNodes = async () => undefined;
    storage.attachWorkflowRunHistory = async () => undefined;
    storage.getWorkflowCallerReferences = async () => [];
}

function makeStorage(cfg: SidecarRuntimeConfig, readOnlyParameters: unknown): any {
    const storage = new (WorkflowSourceModelStorage as any)();
    storage.injectedModelSource = createSidecarModelSource(cfg);
    storage.storageOptions = { settingsNamespace: cfg.settingsNamespace, operationPrefix: cfg.sidecarOperationPrefix, readOnlyParameters };
    storage.modelState = makeModelStateStub();
    storage.layoutPersistence = {
        loadLayout: async () => undefined,
        loadEdgeRoutes: async () => undefined,
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined
    };
    stubOverlaySideChannels(storage);
    return storage;
}

const nodeOf = (storage: any, id: string): any => {
    const find = (element: any): any => element?.id === id ? element
        : (element?.children ?? []).map(find).find((found: any) => found);
    return find(storage.modelState.root);
};

async function load(readOnlyParameters: unknown, times = 1): Promise<any> {
    const workflowFile = makeWorkflowFile('wf-read-only');
    for (let i = 0; i < times; i++) {
        // A storage each time: the plan cache would make the second load no load.
        const storage = makeStorage(planCfg(), readOnlyParameters);
        await storage.loadSourceModelDocument({ options: {} }, `file://${workflowFile}`);
        if (i === times - 1) {
            return storage;
        }
    }
}

describe("a product's read-only parameters through the real load", () => {
    it('that throw for one node leave that node without them, the graph drawn and the failure said', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const storage = await load((meta: Record<string, unknown>) => {
                if (meta['parameters']) {
                    throw new Error('the product failed');
                }
                return [{ name: 'shown', value: 'v' }];
            });
            expect(nodeOf(storage, 'n1')).toBeDefined();
            expect(nodeOf(storage, 'n1').args?.[M.READ_ONLY_PARAMETERS]).toBeUndefined();
            expect(nodeOf(storage, 'n1').args?.[M.ENTITY_PARAMETERS]).toBeDefined();
            expect(nodeOf(storage, 'n2').args?.[M.READ_ONLY_PARAMETERS]).toEqual([{ name: 'shown', value: 'v' }]);
            const said = warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('readOnlyParameters'));
            expect(said).toHaveLength(1);
            expect(said[0]).toContain('n1: Error: the product failed');
        } finally {
            warn.mockRestore();
        }
    });

    it('whose entry throws when it is read leave that node without them', async () => {
        const storage = await load(() => [new Proxy({}, { get() { throw new Error('getter'); } })]);
        expect(nodeOf(storage, 'n2')).toBeDefined();
        expect(nodeOf(storage, 'n2').args?.[M.READ_ONLY_PARAMETERS]).toBeUndefined();
    });

    it('given as a Promise give nothing, said once over loads', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const storage = await load(async () => [{ name: 'shown', value: 'v' }], 2);
            expect(nodeOf(storage, 'n2').args?.[M.READ_ONLY_PARAMETERS]).toBeUndefined();
            const said = warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('readOnlyParameters'));
            expect(said).toHaveLength(1);
            expect(said[0]).toContain('synchronous');
        } finally {
            warn.mockRestore();
        }
    });

    it('cannot change the node through the metadata they are given', async () => {
        const storage = await load((meta: Record<string, unknown>) => {
            delete meta['parameters'];
            return [];
        });
        expect(nodeOf(storage, 'n1').args?.[M.ENTITY_PARAMETERS]).toBeDefined();
        expect(nodeOf(storage, 'n1').args?.[M.NODE_META]?.parameters).toBeDefined();
    });
});
