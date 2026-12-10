import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler.js';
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

async function probe(prefix: string, diagnostic: unknown, elementTypeId: string = WorkflowDiagramTypes.NODE_TASK) {
    const handler = new CreateNodeOperationHandler();
    const errors: string[] = [];
    const windowAny = vscode.window as any;
    const original = windowAny.showErrorMessage;
    windowAny.showErrorMessage = async (message: string) => {
        errors.push(message);
    };
    try {
        (handler as any).sidecar = {
            sidecarOp: (op: string) => `${prefix}.${op}`,
            createNodeStrings: () => STRINGS,
            createNodeBehavior: () => BEHAVIOR
        };
        (handler as any).sendSidecarCapabilitiesDetailed = async () => ({
            ok: true,
            response: { status: 'ok', diagnostic }
        });
        const allowed: boolean = await (handler as any).ensureCreateCapabilities(`file:///tmp/spec.${prefix}`, elementTypeId);
        return { allowed, errors };
    } finally {
        windowAny.showErrorMessage = original;
    }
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
        // `exportNetworkGraph` is `exportGraph`, and a prefix the product did not configure is stripped too.
        const diagnostic = { capabilities: { supportedOps: ['calpy.exportNetworkGraph', 'other.listTaskTypes', 'calpy.listInstanceNames', 'calpy.createNode'] } };
        expect(await probe('calpy', diagnostic)).toEqual({ allowed: true, errors: [] });
    });
});
