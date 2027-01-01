/**
 * A variant whose choices are the "new" rows of the type pick.
 *
 * Some kinds of node are made from one of several starting points (the
 * templates a product offers, say), and which ones exist depends on the
 * workspace, so the sidecar is asked for them (`choicesOp`). With
 * `choicesInTypePick` each is a row of the first question, beside the types
 * that exist: choosing one decides the type to write and the class name
 * offered, and nothing is asked after the name. An agent names the choice by
 * its arguments when it asks for the type to be made (`args.createType`).
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';

import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler.js';
import type {
    CreateNodeBehavior,
    CreateNodeStrings,
    CreateNodeVariant
} from '../src/server/sidecar-runtime-config.js';
import { CREATE_NODE_FEATURES } from '../src/index.js';
import { WorkflowDiagramTypes } from '@dialogram/shared';

const STRINGS: CreateNodeStrings = {
    newTypeNamePrompt: () => 'New class name',
    typeLabel: kind => (kind === 'workflow' ? 'workflow' : kind === 'agent' ? 'agent' : 'task'),
    classNamePlaceholder: () => 'MyAgent',
    sidecarDisplayName: 'sidecar',
    invalidCapabilitiesResponse: 'invalid capabilities',
    missingCapabilities: ops => `missing: ${ops.join(', ')}`,
    invalidListResponse: (action, field) => `invalid ${action} ${field}`
};

// No project scan: it would walk the real temporary folder.
const BEHAVIOR: CreateNodeBehavior = {
    capabilityProbeBeforeCreate: false,
    mergeProjectDiscoveredTypes: false,
    surfaceSidecarListErrors: false
};

const BLANK = { label: 'Blank agent', description: 'Fallback', typeName: 'Agent', args: {} };

function agentVariant(extra: Partial<CreateNodeVariant> = {}): CreateNodeVariant {
    return {
        paletteArg: 'agentTask',
        kind: 'agent',
        decorator: 'agent',
        prompt: 'Which template?',
        choices: [BLANK],
        choicesOp: { op: 'listTemplates', args: { kind: 'agent' } },
        choicesInTypePick: true,
        ...extra
    };
}

const SIDECAR_CHOICES = [
    { label: 'Blank agent', description: 'One text input, one text output', typeName: 'Agent', args: {} },
    { label: 'Critic', description: 'workspace · Reviews a text', typeName: 'Critic', args: { template: 'critic' } },
    { label: 'Plotter', description: 'Draws a plot', typeName: 'Plotter', args: { template: 'plotter' } }
];

const SOURCE = 'from lang import agent, workflow\n\n\n@agent(prompt="x")\nclass Critic:\n    pass\n\n\n@workflow\ndef Main():\n    pass\n';

async function runCreate(options: {
    args: Record<string, unknown>;
    variant?: CreateNodeVariant;
    choices?: unknown;
    supports?: boolean;
    types?: string[];
    /** The labels picked, in order: one per quick pick. */
    choose?: string[];
    /** What createNode answers, each time it is asked. */
    createNode?: (call: number) => { ok: boolean; code?: string; message?: string; response?: unknown };
}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'choices-wizard-'));
    const file = path.join(dir, 'flow.py');
    await fs.writeFile(file, SOURCE);

    const handler = new CreateNodeOperationHandler();
    const workspaceAny = vscode.workspace as any;
    const windowAny = vscode.window as any;
    const original = {
        openTextDocument: workspaceAny.openTextDocument,
        applyEdit: workspaceAny.applyEdit,
        fs: workspaceAny.fs,
        showQuickPick: windowAny.showQuickPick,
        showInputBox: windowAny.showInputBox,
        showInformationMessage: windowAny.showInformationMessage,
        showErrorMessage: windowAny.showErrorMessage
    };
    const sent: Array<{ op: string; args: Record<string, unknown> }> = [];
    const listed: Array<{ op: string; args: Record<string, unknown> }> = [];
    const pickers: Array<{ placeHolder: string; rows: Array<{ label: string; description?: string; separator: boolean }> }> = [];
    const boxes: Array<{ prompt: string; value?: string }> = [];
    const messages: string[] = [];
    const rejected: string[] = [];
    const created: Array<{ name: string; type: string; createdType?: string }> = [];
    const toChoose = [...(options.choose ?? [])];

    workspaceAny.openTextDocument = async () => ({
        uri: { fsPath: file, toString: () => `file://${file}` },
        getText: () => SOURCE
    });
    workspaceAny.applyEdit = async () => true;
    workspaceAny.fs = { ...(original.fs ?? {}), writeFile: async () => undefined };
    windowAny.showQuickPick = async (items: any[], opts: any) => {
        pickers.push({
            placeHolder: String(opts?.placeHolder ?? ''),
            rows: items.map(item => ({
                label: item.label,
                description: item.description,
                separator: item.kind === vscode.QuickPickItemKind.Separator
            }))
        });
        const wanted = toChoose.shift() ?? '';
        const [label, nth] = wanted.split('#');
        return items.filter(item => item.label === label)[Number(nth ?? 1) - 1];
    };
    // Accept what the box offers; the instance name box too.
    windowAny.showInputBox = async (opts: any) => {
        boxes.push({ prompt: String(opts?.prompt ?? ''), value: opts?.value });
        return opts?.value ?? 'Typed';
    };
    windowAny.showInformationMessage = async (message: string) => { messages.push(message); };
    windowAny.showErrorMessage = async (message: string) => { messages.push(message); };

    let createNodeCalls = 0;
    try {
        (handler as any).modelState = {
            root: { args: { sourceUri: `file://${file}`, 'wf:workflowName': 'Main' } }
        };
        (handler as any).sidecar = {
            settingsNamespace: () => 'lang',
            sidecarOp: (op: string) => `lang.${op}`,
            hasFeature: async () => false,
            supportsOp: async (_uri: string, op: string) => (options.supports ?? true) && op === 'listTemplates',
            undoLabelSuffix: () => ' (lang)',
            createNodeStrings: () => STRINGS,
            createNodeBehavior: () => BEHAVIOR,
            createNodeVariants: () => [options.variant ?? agentVariant()],
            createScopeVariants: () => []
        };
        (handler as any).createNodeOutcomeSink = {
            recordRejected: (message: string) => { rejected.push(message); },
            recordCreated: (name: string, type: string, _ports: unknown, createdType?: string) => {
                created.push({ name, type, ...(createdType ? { createdType } : {}) });
            }
        };
        (handler as any).sendSidecarListDetailed = async (_uri: unknown, request: any) => {
            listed.push({ op: request.op, args: request.args });
            return {
                ok: true,
                response: {
                    status: 'ok',
                    diagnostic: {
                        types: options.types ?? ['Critic', 'Summary'],
                        names: [],
                        choices: options.choices === undefined ? SIDECAR_CHOICES : options.choices
                    }
                }
            };
        };
        (handler as any).sendSidecarOpDetailed = async (_uri: unknown, request: any) => {
            sent.push({ op: request.op, args: request.args });
            if (request.op.endsWith('createNode') && options.createNode) {
                return options.createNode(createNodeCalls++);
            }
            return { ok: true, response: { status: 'ok' } };
        };

        const command = handler.createCommand({
            kind: 'createNode',
            elementTypeId: WorkflowDiagramTypes.NODE_EXTERNAL_TASK,
            args: options.args
        } as any);
        expect(command).toBeTruthy();
        await (command as any).execute();
    } finally {
        Object.assign(workspaceAny, {
            openTextDocument: original.openTextDocument,
            applyEdit: original.applyEdit,
            fs: original.fs
        });
        Object.assign(windowAny, {
            showQuickPick: original.showQuickPick,
            showInputBox: original.showInputBox,
            showInformationMessage: original.showInformationMessage,
            showErrorMessage: original.showErrorMessage
        });
        await fs.rm(dir, { recursive: true, force: true });
    }

    return { sent, listed, pickers, boxes, messages, rejected, created };
}

const notFound = { ok: false, code: 'type_not_found', message: "Type not found" };
const ok = { ok: true, response: { status: 'ok' } };

describe('choices as the new rows of the type pick', () => {
    it('offers each choice as a new row, then the types that exist, and no second question', async () => {
        const { pickers, listed } = await runCreate({ args: { agentTask: true } });

        expect(listed).toContainEqual({ op: 'lang.listTemplates', args: { kind: 'agent' } });
        expect(pickers).toHaveLength(1);
        expect(pickers[0].rows).toEqual([
            { label: 'New agent', description: undefined, separator: true },
            // The sidecar's blank takes the place of the product's own: same args.
            { label: '$(add) Blank agent', description: 'One text input, one text output', separator: false },
            { label: '$(add) Critic', description: 'workspace · Reviews a text', separator: false },
            { label: '$(add) Plotter', description: 'Draws a plot', separator: false },
            { label: 'Existing agents', description: undefined, separator: true },
            // The separator names the kind: typing it would keep every row.
            { label: 'Critic', description: undefined, separator: false },
            { label: 'Summary', description: undefined, separator: false }
        ]);
    });

    it('offers the class name of the choice, made unique, and writes the type from it', async () => {
        const { boxes, sent, pickers } = await runCreate({ args: { agentTask: true }, choose: ['$(add) Critic'] });

        // `Critic` is defined in the file already.
        expect(boxes[0]).toEqual({ prompt: 'New class name', value: 'Critic2' });
        expect(pickers).toHaveLength(1);
        expect(sent[0]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Critic2', template: 'critic' } });
        expect(sent[1]).toMatchObject({ op: 'lang.createNode', args: { type: 'Critic2', name: 'critic2' } });
    });

    it('writes the blank with no arguments of its own', async () => {
        const { boxes, sent } = await runCreate({ args: { agentTask: true }, choose: ['$(add) Blank agent'] });

        expect(boxes[0].value).toBe('Agent');
        expect(sent[0]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Agent' } });
    });

    it('offers its own choices when the sidecar does not list the query', async () => {
        const { pickers, listed } = await runCreate({ args: { agentTask: true }, supports: false });

        expect(listed.some(request => request.op === 'lang.listTemplates')).toBe(false);
        expect(pickers[0].rows.filter(row => row.label.startsWith('$(add)')).map(row => row.label)).toEqual(['$(add) Blank agent']);
    });

    it('drops a malformed choice rather than offering it', async () => {
        const { pickers } = await runCreate({
            args: { agentTask: true },
            choices: [{ description: 'no label' }, { label: 'Odd', args: { template: 3 } }, { label: 'Listed', args: { template: 'listed' } }]
        });

        expect(pickers[0].rows.filter(row => row.label.startsWith('$(add)')).map(row => row.label))
            .toEqual(['$(add) Blank agent', '$(add) Listed']);
    });

    it('keeps the one "Create new" row when there is no choice at all', async () => {
        const { pickers, sent } = await runCreate({
            args: { agentTask: true },
            variant: agentVariant({ choices: [] }),
            choices: [],
            choose: ['$(add) Create new agent...']
        });

        expect(pickers).toHaveLength(1);
        expect(pickers[0].rows[0].label).toBe('$(add) Create new agent...');
        expect(sent[0]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Typed' } });
    });

    it('still asks after the name for a variant that keeps its question', async () => {
        const { pickers, sent } = await runCreate({
            args: { agentTask: true },
            variant: agentVariant({ choicesInTypePick: false }),
            choose: ['$(add) Create new agent...', 'Plotter']
        });

        expect(pickers.map(picker => picker.placeHolder)).toEqual(['Select an agent to instantiate', 'Which template?']);
        // The sidecar's choices are asked here too.
        expect(pickers[1].rows.map(row => row.label)).toEqual(['Blank agent', 'Critic', 'Plotter']);
        expect(sent[0]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Typed', template: 'plotter' } });
    });
});

describe('an agent that makes the type from a choice', () => {
    it('writes the type from the choice its arguments name, then the node', async () => {
        const { sent, created } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Plot', name: 'plot', createType: true, template: 'plotter' },
            createNode: call => (call === 0 ? notFound : ok)
        });

        expect(sent.map(request => request.op)).toEqual(['lang.createNode', 'lang.createTaskType', 'lang.createNode']);
        expect(sent[1].args).toEqual({ kind: 'agent', name: 'Plot', template: 'plotter' });
        expect(created).toEqual([{ name: 'plot', type: 'Plot', createdType: "agent type 'Plot'" }]);
    });

    it('writes the blank when no choice is named', async () => {
        const { sent } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Helper', name: 'helper', createType: true },
            createNode: call => (call === 0 ? notFound : ok)
        });

        expect(sent[1]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Helper' } });
    });

    it('refuses a choice that is not offered, and says which are', async () => {
        const { sent, rejected } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Plot', name: 'plot', createType: true, template: 'nope' },
            createNode: () => notFound
        });

        expect(sent.map(request => request.op)).toEqual(['lang.createNode']);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toContain('no new agent is made from {"template":"nope"}');
        expect(rejected[0]).toContain('Blank agent (no args); Critic (args.template "critic"); Plotter (args.template "plotter")');
    });

    it('makes nothing from a choice when the type exists', async () => {
        const { sent } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Critic', name: 'critic', createType: true, template: 'plotter' }
        });

        expect(sent.map(request => request.op)).toEqual(['lang.createNode']);
    });

    it('names the choices when it gives no type', async () => {
        const { rejected, sent } = await runCreate({ args: { agentTask: true, headless: true } });

        expect(sent).toEqual([]);
        expect(rejected[0]).toContain('Available agent types: Critic, Summary.');
        expect(rejected[0]).toContain('For a new one, pass a new args.type, args.createType true and the args of one of: Blank agent (no args);');
    });
});

describe('what the review of the choices turned up', () => {
    it('keeps the follow-up of a choice the sidecar answers again', async () => {
        const fromFile = {
            label: 'From file',
            args: { template: 'file' },
            followUp: { argName: 'path', required: true, input: 'text' as const, prompt: 'Which file?' }
        };
        const { boxes, sent } = await runCreate({
            args: { agentTask: true },
            variant: agentVariant({ choices: [BLANK, fromFile] }),
            choices: [{ label: 'From a file', args: { template: 'file' }, typeName: 'Reader' }],
            choose: ['$(add) From a file']
        });

        // The class name, then the follow-up of the product's choice.
        expect(boxes.map(box => box.prompt)).toEqual(['New class name', 'Which file?', 'Instance name']);
        expect(sent[0]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Reader', template: 'file', path: 'Typed' } });
    });

    it('gives the args of the row picked when two choices share a label', async () => {
        const { sent } = await runCreate({
            args: { agentTask: true },
            variant: agentVariant({ choicesInTypePick: false, choices: [{ label: 'Critic', args: { template: 'critic' } }] }),
            choices: [{ label: 'Critic', args: { template: 'team-critic' } }],
            choose: ['$(add) Create new agent...', 'Critic#2']
        });

        expect(sent[0]?.args).toMatchObject({ template: 'team-critic' });
    });

    it('asks a node of an existing class only what describes the node', async () => {
        const variant = agentVariant({ extra: { argName: 'label', target: 'instance', prompt: 'Label of this node' } });
        const picked = await runCreate({ args: { agentTask: true }, variant, choose: ['Critic'] });
        expect(picked.pickers).toHaveLength(1);
        expect(picked.boxes.map(box => box.prompt)).toEqual(['Instance name', 'Label of this node']);

        const headless = await runCreate({
            args: { agentTask: true, headless: true, type: 'Critic', name: 'critic', template: 'nope', label: 'x' },
            variant
        });
        expect(headless.rejected).toEqual([]);
        expect(headless.sent[0]).toMatchObject({ op: 'lang.createNode', args: { type: 'Critic', params: { label: 'x' } } });
    });

    it('still refuses an agent a type of a variant that keeps its question', async () => {
        const { sent } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Plot', name: 'plot', createType: true, template: 'plotter' },
            variant: agentVariant({ choicesInTypePick: false }),
            createNode: () => notFound
        });

        expect(sent.map(request => request.op)).toEqual(['lang.createNode']);
    });

    it('reads a choice the sidecar pads as an agent names it', async () => {
        const { sent } = await runCreate({
            args: { agentTask: true, headless: true, type: 'Plot', name: 'plot', createType: true, template: 'plotter' },
            choices: [{ label: 'Plotter', args: { template: ' plotter ', other: '' } }],
            createNode: call => (call === 0 ? notFound : ok)
        });

        expect(sent[1]).toEqual({ op: 'lang.createTaskType', args: { kind: 'agent', name: 'Plot', template: 'plotter' } });
    });
});

it('tells a product the platform offers choices', () => {
    expect(CREATE_NODE_FEATURES).toContain('variantChoices');
});
