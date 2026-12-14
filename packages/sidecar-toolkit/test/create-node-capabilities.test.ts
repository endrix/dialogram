import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler.js';
import { SidecarInvoker } from '../src/server/operations/sidecar-invoker.js';
import type { CreateNodeBehavior, CreateNodeStrings } from '../src/server/sidecar-runtime-config.js';
import { WorkflowDiagramTypes } from '@dialogram/shared';

/**
 * The probe before a node is created reads `getCapabilities` in either shape
 * of the contract. It read only the legacy nested one
 * (`diagnostic.capabilities.supportedOps`, prefixed names), so a sidecar that
 * answers in the v2 flat shape (`diagnostic.supportedOps`, bare names), as
 * ndf-sidecar does, had every create refused as an invalid response, from the
 * palette and from the chat alike. hdl-sidecar answers in both.
 */

const STRINGS: CreateNodeStrings = {
    newTypeNamePrompt: () => 'New name',
    typeLabel: () => 'clause',
    classNamePlaceholder: () => 'MyClause',
    sidecarDisplayName: 'Test sidecar',
    invalidCapabilitiesResponse: 'invalid capabilities response',
    missingCapabilities: ops => `missing ${ops.join(', ')}`,
    invalidListResponse: (action, field) => `invalid list response: ${action} ${field}`
};

const BEHAVIOR: CreateNodeBehavior = {
    capabilityProbeBeforeCreate: true,
    mergeProjectDiscoveredTypes: false,
    surfaceSidecarListErrors: true
};

const NDF_OPS = [
    'getCapabilities', 'exportGraph', 'listTaskTypes', 'listWorkflowTypes', 'listWorkflowInstances',
    'listInstanceNames', 'createNode', 'renameNode', 'deleteNode', 'connect', 'deleteEdge', 'updateNodeParameter'
];

/** The answers of the sidecars, as each writes its `diagnostic`. */
const SHAPES: Record<string, { prefix: string; diagnostic: unknown }> = {
    // ndf-sidecar: v2 flat, bare names only.
    'v2 flat (ndf)': {
        prefix: 'ndf',
        diagnostic: { protocolVersion: 2, supportedOps: NDF_OPS, features: { sourceTruthEdits: true } }
    },
    // hdl-sidecar: both, the nested list with each op as it is sent.
    'both (hdl)': {
        prefix: 'sv',
        diagnostic: {
            protocolVersion: 2,
            supportedOps: ['listTaskTypes', 'listWorkflowTypes', 'listInstanceNames', 'createNode', 'createPort'],
            capabilities: { supportedOps: ['sv.listTaskTypes', 'sv.listWorkflowTypes', 'sv.listInstanceNames', 'sv.createNode', 'sv.createPort'] }
        }
    },
    // A legacy sidecar: nested only, prefixed names.
    'legacy nested': {
        prefix: 'calpy',
        diagnostic: { capabilities: { supportedOps: ['calpy.listTaskTypes', 'calpy.listWorkflowTypes', 'calpy.listInstanceNames', 'calpy.createNode', 'calpy.createPort'] } }
    }
};

/** The sidecar of a test: what it answers now, under which command, and how often it was asked. */
interface FakeSidecar {
    prefix: string;
    command: string;
    diagnostic: unknown;
    /** The ask itself fails, with this message. */
    fails?: string;
    asks: number;
}

/** The invoker of the diagram, on that sidecar. */
function invokerOn(sidecar: FakeSidecar): SidecarInvoker {
    const runtime = {
        sidecarOp: (op: string) => `${sidecar.prefix}.${op}`,
        operationPrefixes: [sidecar.prefix],
        rewriteSidecarOperation: (op: string) => op,
        getSidecarCommand: () => sidecar.command,
        createNodeStrings: STRINGS,
        createNodeBehavior: BEHAVIOR
    };
    const invoker = new SidecarInvoker(runtime as any);
    (invoker as any).sendSidecarCapabilitiesDetailed = async () => {
        sidecar.asks += 1;
        return sidecar.fails
            ? { ok: false, message: sidecar.fails, failure: 'exit' }
            : { ok: true, response: { status: 'ok', diagnostic: sidecar.diagnostic } };
    };
    return invoker;
}

async function create(invoker: SidecarInvoker, prefix: string, elementTypeId: string = WorkflowDiagramTypes.NODE_TASK) {
    const handler = new CreateNodeOperationHandler();
    const errors: string[] = [];
    const windowAny = vscode.window as any;
    const original = windowAny.showErrorMessage;
    windowAny.showErrorMessage = async (message: string) => {
        errors.push(message);
    };
    try {
        (handler as any).sidecar = invoker;
        const allowed: boolean = await (handler as any).ensureCreateCapabilities(`file:///spec/spec.${prefix}`, elementTypeId);
        return { allowed, errors };
    } finally {
        windowAny.showErrorMessage = original;
    }
}

async function probe(prefix: string, diagnostic: unknown, elementTypeId?: string) {
    return create(invokerOn({ prefix, command: `${prefix}-sidecar`, diagnostic, asks: 0 }), prefix, elementTypeId);
}

describe('the create-node capability probe', () => {
    for (const [shape, { prefix, diagnostic }] of Object.entries(SHAPES)) {
        it(`lets a node be created from the ${shape} shape`, async () => {
            expect(await probe(prefix, diagnostic)).toEqual({ allowed: true, errors: [] });
            expect(await probe(prefix, diagnostic, WorkflowDiagramTypes.NODE_WORKFLOW)).toEqual({ allowed: true, errors: [] });
        });
    }

    it('names the ops a v2 flat answer lacks, as they are sent', async () => {
        // ndf-sidecar makes no ports: a boundary node needs `createPort`.
        expect(await probe('ndf', SHAPES['v2 flat (ndf)'].diagnostic, WorkflowDiagramTypes.NODE_BOUNDARY_INPUT)).toEqual({
            allowed: false,
            errors: ['missing ndf.createPort']
        });
        expect(await probe('ndf', { protocolVersion: 2, supportedOps: ['listTaskTypes'] })).toEqual({
            allowed: false,
            errors: ['missing ndf.listInstanceNames, ndf.createNode']
        });
    });

    it('still refuses an answer that lists no ops in either shape', async () => {
        for (const diagnostic of [
            undefined, {}, { supportedOps: [] }, { capabilities: { supportedOps: 'createNode' } },
            { supportedOps: [{ name: 'createNode' }, null, 7] }
        ]) {
            expect(await probe('ndf', diagnostic)).toEqual({ allowed: false, errors: ['invalid capabilities response'] });
        }
    });

    it('reads both lists of a sidecar that sends both, whichever is short', async () => {
        const nested = { supportedOps: ['sv.listTaskTypes', 'sv.listInstanceNames', 'sv.createNode', 'sv.createPort'] };
        // An empty flat list does not hide the nested one, as it did once the flat list was read alone.
        expect(await probe('sv', { supportedOps: [], capabilities: nested }, WorkflowDiagramTypes.NODE_BOUNDARY_INPUT)).toEqual({ allowed: true, errors: [] });
        // Nor does a flat list that leaves out an op the nested one names.
        expect(await probe('sv', { supportedOps: ['createNode'], capabilities: nested }, WorkflowDiagramTypes.NODE_BOUNDARY_INPUT)).toEqual({ allowed: true, errors: [] });
        // And the other way round.
        expect(await probe('sv', { supportedOps: ['listTaskTypes', 'listInstanceNames', 'createNode'], capabilities: { supportedOps: ['sv.createNode'] } })).toEqual({ allowed: true, errors: [] });
    });

    it('reads a legacy name as its canonical one', async () => {
        const diagnostic = { capabilities: { supportedOps: ['calpy.connectPorts', 'calpy.listTaskTypes', 'calpy.listInstanceNames', 'calpy.createNode'] } };
        expect(await probe('calpy', diagnostic)).toEqual({ allowed: true, errors: [] });
    });

    it('takes no op of another prefix for one of the product', async () => {
        const diagnostic = { capabilities: { supportedOps: ['other.listTaskTypes', 'calpy.listInstanceNames', 'calpy.createNode'] } };
        expect(await probe('calpy', diagnostic)).toEqual({ allowed: false, errors: ['missing calpy.listTaskTypes'] });
    });
});

describe('the answer of the create-node capability probe', () => {
    const sidecarWith = (supportedOps: string[]): FakeSidecar =>
        ({ prefix: 'ndf', command: 'ndf-sidecar', diagnostic: { protocolVersion: 2, supportedOps }, asks: 0 });

    it('is kept: a second create asks nothing', async () => {
        const sidecar = sidecarWith(NDF_OPS);
        const invoker = invokerOn(sidecar);
        expect(await create(invoker, 'ndf')).toEqual({ allowed: true, errors: [] });
        expect(await create(invoker, 'ndf', WorkflowDiagramTypes.NODE_WORKFLOW)).toEqual({ allowed: true, errors: [] });
        expect(sidecar.asks).toBe(1);
    });

    it('is shared by two creates at once', async () => {
        const sidecar = sidecarWith(NDF_OPS);
        const invoker = invokerOn(sidecar);
        await Promise.all([invoker.askCapabilities('file:///spec/a.ndf'), invoker.askCapabilities('file:///spec/a.ndf')]);
        expect(sidecar.asks).toBe(1);
    });

    it('is asked for again when the command changes', async () => {
        const sidecar = sidecarWith(NDF_OPS);
        const invoker = invokerOn(sidecar);
        await create(invoker, 'ndf');
        sidecar.command = '/opt/other/ndf-sidecar';
        sidecar.diagnostic = { protocolVersion: 2, supportedOps: ['listTaskTypes'] };
        expect(await create(invoker, 'ndf')).toEqual({ allowed: false, errors: ['missing ndf.listInstanceNames, ndf.createNode'] });
    });

    it('refuses nothing once it is old: the sidecar may have been updated', async () => {
        const sidecar = sidecarWith(['listTaskTypes']);
        const invoker = invokerOn(sidecar);
        expect((await create(invoker, 'ndf')).allowed).toBe(false);
        expect(sidecar.asks).toBe(1);
        sidecar.diagnostic = { protocolVersion: 2, supportedOps: NDF_OPS };
        expect(await create(invoker, 'ndf')).toEqual({ allowed: true, errors: [] });
        expect(sidecar.asks).toBe(2);
    });

    it('is not kept when the ask failed, which is asked once for each create', async () => {
        const sidecar = { ...sidecarWith(NDF_OPS), fails: 'ndf-sidecar exited with code 1' };
        const invoker = invokerOn(sidecar);
        const refused = await create(invoker, 'ndf');
        expect(refused.allowed).toBe(false);
        expect(refused.errors).toHaveLength(1);
        expect(refused.errors[0]).toContain('ndf-sidecar exited with code 1');
        expect(sidecar.asks).toBe(1);
        sidecar.fails = '';
        expect((await create(invoker, 'ndf')).allowed).toBe(true);
    });

    it('is forgotten when an op fails: the sidecar may be another one, and each says so its own way', async () => {
        for (const [script, keeps] of [
            ['exit 3', false],
            [`echo '{"status":"error","message":"unknown operation","diagnostic":{"code":"unknown_operation"}}'`, false],
            [`echo '{"status":"error","message":"not supported","diagnostic":{"code":"unsupported_op"}}'`, false],
            [`echo '{"status":"error","message":"Unknown op"}'`, false],
            [`echo '{"status":"ok"}'`, true]
        ] as const) {
            const dir = mkdtempSync(path.join(tmpdir(), 'create-caps-'));
            try {
                const command = path.join(dir, 'ndf-sidecar');
                writeFileSync(command, `#!/bin/sh\ncat > /dev/null\n${script}\n`, { mode: 0o755 });
                const sidecar = { ...sidecarWith(NDF_OPS), command };
                const invoker = invokerOn(sidecar);
                await create(invoker, 'ndf');
                expect(await invoker.sendSidecarOp(`file://${dir}/a.ndf`, { op: 'ndf.createNode', args: {} })).toBe(keeps);
                await create(invoker, 'ndf');
                expect([script, sidecar.asks]).toEqual([script, keeps ? 1 : 2]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        }
    });
});
