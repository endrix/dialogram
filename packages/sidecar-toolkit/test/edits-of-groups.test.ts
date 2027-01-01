/**
 * The edits of a diagram whose groups take nodes (`accepts` on a scope): a
 * group made from the palette, a node made in one. Each test reads the exact
 * request the producer is sent, and the place saved for what it writes.
 */
import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GModelIndex } from '@eclipse-glsp/server';
import { WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { convertToGModelRoot } from '@dialogram/diagram-server/server/gmodel-convert';
import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler';
import type { CreateScopeVariant } from '../src/server/sidecar-runtime-config';
import { onDisk, saying } from './edits-on-disk';

type Point = { x: number; y: number };

const folder = mkdtempSync(path.join(tmpdir(), 'edits-of-groups-'));
const FILE = path.join(folder, 'two.src');
const URI = vscode.Uri.file(FILE).toString();
const WRITTEN = 'written by the producer\n';
beforeEach(() => writeFileSync(FILE, 'as it was\n'));
afterAll(() => { unlinkSync(FILE); rmdirSync(folder); });

/** `out` on the diagram; `in` in the group `one`, which takes nodes where `accepts`; the group `two`, empty. */
function drawing(accepts: boolean) {
    const node = (name: string, scope: string) => ({ id: `id:${name}`, kind: 'task', label: name, type: 'T', scope, ports: [] });
    const group = (id: string, nodes: string[]) => ({ id, kind: 'group', label: id, parent: 'root', nodes, ...(accepts ? { accepts } : {}) });
    const root: any = convertToGModelRoot(new GraphGModelSource().transform({
        version: '1',
        graph: {
            id: 'g', nodes: [node('out', 'root'), node('in', 'one')], edges: [],
            subgraphs: [{ id: 'root', kind: 'workflow' }, group('one', ['id:in']), group('two', [])]
        }
    } as unknown as PyGraphDocument) as any);
    root.args = { ...root.args, sourceUri: URI, 'wf:workflowName': 'two' };
    const index = new GModelIndex();
    index.indexRoot(root);
    const place = (name: string, position: Point, size: { width: number; height: number }): void => {
        Object.assign([...(index as any).idToElement.values()].find((element: any) =>
            element.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === name || element.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === name), { position, size });
    };
    place('out', { x: 0, y: 0 }, { width: 100, height: 50 });
    place('one', { x: 200, y: 0 }, { width: 300, height: 200 });
    place('in', { x: 20, y: 60 }, { width: 100, height: 50 });
    place('two', { x: 200, y: 400 }, { width: 140, height: 66 });
    return { root, index };
}

/** What a diagram's layout holds, as its service reads and saves it. */
function layoutOf(places: Record<string, Point>) {
    const layout = {
        positions: new Map(Object.entries(places)),
        loadLayout: async () => new Map(layout.positions),
        loadEdgeRoutes: async () => undefined,
        saveLayoutImmediate: async (_file: string, _network: string, positions: Map<string, Point>) => { layout.positions = new Map(positions); }
    };
    return layout;
}

const LOOP: CreateScopeVariant = { paletteArg: 'makesLoop', kind: 'repeat', prompt: 'Times to repeat', placeHolder: 'count' };
const NODES = { out: { x: 0, y: 0 }, in: { x: 220, y: 60 } };

/** A product's create, in the drawing above, with the producer's `answer`. */
function product(options: { accepts?: boolean; answer?: unknown; variants?: CreateScopeVariant[] } = {}) {
    const { root, index } = drawing(options.accepts ?? true);
    const asked: unknown[] = [];
    const layout = layoutOf(NODES);
    let whenAsked: unknown;
    const send = async (uri: string, payload: unknown) => {
        asked.push({ uri, payload });
        whenAsked = Object.fromEntries(layout.positions);
        if (options.answer) {
            return options.answer;
        }
        writeFileSync(FILE, WRITTEN);
        return { ok: true, response: { status: 'ok' } };
    };
    const handler: any = new CreateNodeOperationHandler();
    Object.assign(handler, {
        modelState: {
            root, index, sourceUri: URI,
            get: (key: unknown) => key === WORKFLOW_NETWORK_MODEL_KEY ? { documentUri: URI, workflowName: 'two' } : undefined
        },
        layoutPersistence: layout,
        sidecar: {
            settingsNamespace: () => 'x', sidecarOp: (op: string) => `product.${op}`, hasFeature: async () => false, undoLabelSuffix: () => '',
            createNodeStrings: () => ({
                sidecarDisplayName: 'Product', typeLabel: (kind: string) => kind
            }),
            createNodeBehavior: () => ({ capabilityProbeBeforeCreate: false, mergeProjectDiscoveredTypes: false, surfaceSidecarListErrors: false }),
            createNodeVariants: () => [],
            createScopeVariants: () => options.variants ?? [LOOP],
            sendSidecarOpDetailed: send,
            sendSidecarListDetailed: async (_uri: string, payload: { op: string }) => ({
                ok: true, response: { status: 'ok', diagnostic: payload.op === 'product.listInstanceNames' ? { names: ['out', 'in'] } : { types: ['T'] } }
            })
        }
    });
    const create = (args: Record<string, unknown>, location: Point) => onDisk(FILE, async () => {
        const command = handler.createCommand({ kind: 'createNode', elementTypeId: WorkflowDiagramTypes.NODE_TASK, location, args });
        await command.execute();
        return command;
    });
    return { asked, layout, whenAsked: () => whenAsked, create };
}

const window = vscode.window as any;
const real = { input: window.showInputBox, pick: window.showQuickPick };
afterEach(() => { window.showInputBox = real.input; window.showQuickPick = real.pick; });
/** The person answers every question with `text`; what each asked. */
function answering(text: string | undefined): unknown[] {
    const questions: unknown[] = [];
    window.showInputBox = async (question: unknown) => { questions.push(question); return text; };
    window.showQuickPick = async (items: unknown[]) => items.find(item => (item as { label?: string }).label === 'T');
    return questions;
}
const request = (op: string, args: Record<string, unknown>) => [{ uri: URI, payload: { op: `product.${op}`, args } }];

describe('a palette entry that makes a group', () => {
    it('asks for its title in the product’s words, and has the producer make it', async () => {
        const questions = answering(' n ');
        const on = product();
        await on.create({ makesLoop: true }, { x: 40, y: 300 });
        expect(questions).toEqual([expect.objectContaining({ prompt: 'Times to repeat', placeHolder: 'count' })]);
        expect(on.asked).toEqual(request('createScope', { workflow: 'two', kind: 'repeat', title: 'n' }));
        // The place is there before the producer writes, for a group whose id is not known yet.
        expect(on.whenAsked()).toEqual({ ...NODES, 'scope:one': { x: 200, y: 0 }, 'scope:two': { x: 200, y: 400 }, 'scope:': { x: 40, y: 300 } });
    });

    it('is undone and made again with its place, each before the file is written', async () => {
        answering('n');
        const on = product();
        const command = await on.create({ makesLoop: true }, { x: 40, y: 300 });
        await onDisk(FILE, () => command.undo());
        expect([readFileSync(FILE, 'utf8'), on.layout.positions.get('scope:')]).toEqual(['as it was\n', undefined]);
        await onDisk(FILE, () => command.redo());
        expect([readFileSync(FILE, 'utf8'), on.layout.positions.get('scope:')]).toEqual([WRITTEN, { x: 40, y: 300 }]);
        // Refused, the file having changed since: the place stays too.
        writeFileSync(FILE, 'changed since\n');
        await saying(() => onDisk(FILE, () => command.undo()));
        expect(on.layout.positions.get('scope:')).toEqual({ x: 40, y: 300 });
    });

    it('names the group the click was in, when that one takes nodes', async () => {
        answering('n');
        const inside = product();
        await inside.create({ makesLoop: true }, { x: 210, y: 5 });
        expect(inside.asked).toEqual(request('createScope', { workflow: 'two', kind: 'repeat', title: 'n', scope: 'one' }));
        expect(inside.layout.positions.get('scope:')).toEqual({ x: 214, y: 38 });
        const plain = product({ accepts: false });
        await plain.create({ makesLoop: true }, { x: 210, y: 5 });
        expect(plain.asked).toEqual(request('createScope', { workflow: 'two', kind: 'repeat', title: 'n' }));
    });

    it('makes nothing without a title, and says a refusal', async () => {
        for (const none of [undefined, '  ']) {
            answering(none);
            const on = product();
            await on.create({ makesLoop: true }, { x: 40, y: 300 });
            expect(on.asked).toEqual([]);
            expect(Object.fromEntries(on.layout.positions)).toEqual(NODES);
        }
        answering('n');
        const refused = product({ answer: { ok: false, failure: 'rejected', message: 'The name "n" is not known here.' } });
        await saying(async said => {
            await refused.create({ makesLoop: true }, { x: 40, y: 300 });
            expect(said).toEqual(['The name "n" is not known here.']);
        });
        expect(refused.layout.positions.has('scope:')).toBe(false);
    });
});

describe('a node made from the palette', () => {
    it('is made in the group the click was in, when that one takes nodes', async () => {
        answering('made');
        const on = product();
        await on.create({}, { x: 300, y: 10 });
        expect(on.asked).toEqual(request('createNode', { workflow: 'two', type: 'T', name: 'made', params: undefined, scope: 'one' }));
        // Under the group's title, not on it.
        expect(on.layout.positions.get('made')).toEqual({ x: 300, y: 38 });
    });

    it('is made as before anywhere else, and by an agent, which clicks nowhere', async () => {
        answering('made');
        for (const [on, at, args] of [
            [product(), { x: 40, y: 300 }, {}],
            [product({ accepts: false }), { x: 300, y: 10 }, {}],
            [product(), { x: 300, y: 10 }, { headless: true, type: 'T', name: 'made' }]
        ] as const) {
            await on.create(args, at);
            expect(on.asked).toEqual(request('createNode', { workflow: 'two', type: 'T', name: 'made', params: undefined }));
            expect(Object.keys((on.asked[0] as any).payload.args)).not.toContain('scope');
            expect(on.layout.positions.get('made')).toEqual(at);
        }
    });
});
