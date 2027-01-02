/**
 * The edits of a diagram whose groups take nodes (`accepts` on a scope): a
 * group made from the palette, a node made in one or moved between them, and
 * what every edit of a node says of it. Each test reads the exact request the
 * producer is sent, and the place saved for what it writes.
 */
import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChangeContainerOperation, CutOperation, DeleteElementOperation } from '@eclipse-glsp/protocol';
import { GModelIndex } from '@eclipse-glsp/server';
import { EditScopeOperation, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { convertToGModelRoot } from '@dialogram/diagram-server/server/gmodel-convert';
import { awaitedPlaces, collectEdgeRoutes, persistLayout } from '@dialogram/diagram-server/server/layout-snapshot';
import { groupsBefore } from '@dialogram/diagram-server/server/recorded-place';
import { showsWhatItWrote } from '@dialogram/diagram-server/server/command-stack';
import { WorkflowOperationActionHandler } from '@dialogram/diagram-server/server/operation-action-handler';
import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler';
import { CutOperationHandler } from '../src/server/operations/cut-handler';
import { DeleteElementOperationHandler } from '../src/server/operations/delete-handler';
import { DuplicateOperationHandler } from '../src/server/operations/duplicate-handler';
import { EditScopeOperationHandler } from '../src/server/operations/edit-scope-handler';
import { MoveNodeOperationHandler } from '../src/server/operations/move-node-handler';
import { RenameEntityOperation, RenameEntityOperationHandler } from '../src/server/operations/rename-entity-handler';
import { UpdateEntityParameterOperation, UpdateEntityParameterOperationHandler } from '../src/server/operations/update-entity-parameter-handler';
import type { CreateScopeVariant } from '../src/server/sidecar-runtime-config';
import { onDisk, saying } from './edits-on-disk';

type Point = { x: number; y: number };

const folder = mkdtempSync(path.join(tmpdir(), 'edits-of-groups-'));
const FILE = path.join(folder, 'two.src');
const URI = vscode.Uri.file(FILE).toString();
const WRITTEN = 'written by the producer\n';
beforeEach(() => writeFileSync(FILE, 'as it was\n'));
afterAll(() => { unlinkSync(FILE); rmdirSync(folder); });

/** The group the place saved for `name` waits for it in: no other group of the next drawing is where it was put. */
const waitsIn = (on: ReturnType<typeof product>, name: string): string | undefined => awaitedPlaces(on.services.modelState as any).get(name)?.into;

/** `out` on the diagram; `in` in the group `one`, which takes nodes where `accepts`; the group `two`, empty; `out` feeds `in`, and `far`. */
function drawing(accepts: boolean, edits?: object[]) {
    const node = (name: string, scope: string) => ({
        id: `id:${name}`, kind: 'task', label: name, type: 'T', scope, meta: { source: { file: FILE, line: name.length } },
        ports: [{ id: `in:${name}`, name: 'In', direction: 'in', type: 't' }, { id: `out:${name}`, name: 'Out', direction: 'out', type: 't' }]
    });
    const group = (id: string, nodes: string[]) => ({ id, kind: 'group', label: id, parent: 'root', nodes, ...(accepts ? { accepts } : {}), ...(edits && { edits }) });
    const root: any = convertToGModelRoot(new GraphGModelSource().transform({
        version: '1',
        graph: {
            id: 'g', nodes: [node('out', 'root'), node('in', 'one'), node('far', 'root')],
            edges: [{ id: 'e1', from: 'out:out', to: 'in:in', scope: 'root' }, { id: 'e2', from: 'out:out', to: 'in:far', scope: 'root' }],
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
    place('far', { x: 0, y: 600 }, { width: 100, height: 50 });
    place('two', { x: 200, y: 400 }, { width: 140, height: 66 });
    return { root, index };
}

/** What a diagram's layout holds, as its service reads and saves it. */
function layoutOf(places: Record<string, Point>) {
    const layout = {
        positions: new Map(Object.entries(places)),
        loadLayout: async () => new Map(layout.positions),
        routes: new Map<string, Point[]>(),
        loadEdgeRoutes: async () => new Map(layout.routes),
        saveLayoutImmediate: async (_file: string, _network: string, positions: Map<string, Point>, routes: Map<string, Point[]>) => {
            layout.positions = new Map(positions);
            layout.routes = new Map(routes);
        },
        renameNode: async () => undefined
    };
    return layout;
}

const LOOP: CreateScopeVariant = { paletteArg: 'makesLoop', kind: 'repeat', prompt: 'Times to repeat', placeHolder: 'count' };
const NODES = { out: { x: 0, y: 0 }, in: { x: 220, y: 60 }, far: { x: 0, y: 600 } };

/** A product's edits of the drawing above, with the producer's `answer`. */
function product(options: { accepts?: boolean; edits?: object[]; answer?: unknown; variants?: CreateScopeVariant[] } = {}) {
    const { root, index } = drawing(options.accepts ?? true, options.edits);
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
    const state = new Map<unknown, unknown>([[WORKFLOW_NETWORK_MODEL_KEY, { documentUri: URI, workflowName: 'two' }]]);
    const services = {
        modelState: {
            root, index, sourceUri: URI,
            get: (key: unknown) => state.get(key),
            set: (key: unknown, value: unknown) => state.set(key, value)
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
            edgeRoles: async () => false,
            sendSidecarOpDetailed: send,
            sendSidecarList: async () => ({ diagnostic: { names: ['out', 'in', 'far'] } }),
            sendSidecarListDetailed: async (_uri: string, payload: { op: string }) => ({
                ok: true, response: { status: 'ok', diagnostic: payload.op === 'product.listInstanceNames' ? { names: ['out', 'in'] } : { types: ['T'] } }
            })
        }
    };
    /** The command `Handler` makes of `operation`. */
    const command = (Handler: new () => any, operation: unknown) => Object.assign(new Handler(), services).createCommand(operation);
    /** That command, once it was run with `FILE` on disk. */
    const run = (Handler: new () => any, operation: unknown) => onDisk(FILE, async () => {
        writeFileSync(FILE, 'as it was\n');
        const made = command(Handler, operation);
        await made.execute();
        return made;
    });
    const create = (args: Record<string, unknown>, location: Point, containerId?: string) =>
        run(CreateNodeOperationHandler, { kind: 'createNode', elementTypeId: WorkflowDiagramTypes.NODE_TASK, location, args, ...(containerId && { containerId }) });
    const idOf = (name: string): string => root.id === name ? name : String([...(index as any).idToElement.values()].find((element: any) =>
        element.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === name || element.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === name).id);
    return { asked, layout, root, services, idOf, command, whenAsked: () => whenAsked, create, run };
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
/** A route for each edge and each piece of one, as a layout is saved. */
function collectedRoutes(root: any): Map<string, Point[]> {
    const give = (element: any): void => {
        if (String(element.type).startsWith('edge:')) {
            element.routingPoints = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
        }
        (element.children ?? []).forEach(give);
    };
    give(root);
    return collectEdgeRoutes(root);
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
        await inside.create({ makesLoop: true }, { x: 210, y: 5 }, inside.idOf('one'));
        expect(inside.asked).toEqual(request('createScope', { workflow: 'two', kind: 'repeat', title: 'n', scope: 'one' }));
        expect(inside.layout.positions.get('scope:')).toEqual({ x: 214, y: 38 });
        const plain = product({ accepts: false });
        await plain.create({ makesLoop: true }, { x: 210, y: 5 });
        expect(plain.asked).toEqual(request('createScope', { workflow: 'two', kind: 'repeat', title: 'n' }));
    });

    it('is known to the diagram by the id its producer answers with, until it is undone', async () => {
        answering('n');
        const on = product({ answer: { ok: true, response: { status: 'ok', diagnostic: { scope: 'two' } } } });
        const made = () => groupsBefore(on.services.modelState as any, FILE, 'two').made;
        const command = await on.create({ makesLoop: true }, { x: 40, y: 300 });
        expect(made()).toMatchObject({ at: { x: 40, y: 300 }, key: 'scope:two', written: true });
        await onDisk(FILE, () => command.undo());
        expect(made()).toBeUndefined();
        await onDisk(FILE, () => command.redo());
        expect(made()).toMatchObject({ key: 'scope:two', written: true });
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

describe('an edit a producer offers on a group', () => {
    const edits = [{ id: 'add-side', label: 'Add a side…', ask: 'When is it taken' }, { id: 'add-last', label: 'Add a last side' }];
    const choose = (on: ReturnType<typeof product>, edit: string, group = 'one') => on.run(EditScopeOperationHandler, EditScopeOperation.create(on.idOf(group), edit));

    it('is sent with the group and the edit, and is one step to undo', async () => {
        const questions = answering('not asked');
        const on = product({ accepts: false, edits });
        const command = await choose(on, 'add-last');
        expect(questions).toEqual([]);
        expect(on.asked).toEqual(request('editScope', { workflow: 'two', scope: 'one', edit: 'add-last' }));
        // A place is there before the producer writes, for a group the edit may make.
        expect(on.whenAsked()).toHaveProperty(['scope:']);
        await onDisk(FILE, () => command.undo());
        expect([readFileSync(FILE, 'utf8'), on.layout.positions.has('scope:')]).toEqual(['as it was\n', false]);
        await onDisk(FILE, () => command.redo());
        expect([readFileSync(FILE, 'utf8'), on.asked.length]).toEqual([WRITTEN, 1]);
    });

    it('asks first where it needs a text, in the producer’s words, and does nothing without one', async () => {
        const questions = answering(' n > 1 ');
        const on = product({ edits });
        await choose(on, 'add-side', 'two');
        expect(questions).toEqual([{ prompt: 'When is it taken' }]);
        expect(on.asked).toEqual(request('editScope', { workflow: 'two', scope: 'two', edit: 'add-side', title: 'n > 1' }));
        for (const none of [undefined, '  ']) {
            answering(none);
            const left = product({ edits });
            const command = await choose(left, 'add-side');
            expect([left.asked, command.changedNothing(), Object.fromEntries(left.layout.positions)]).toEqual([[], true, NODES]);
        }
    });

    it('is refused in the producer’s words, and leaves nothing behind', async () => {
        const on = product({ edits, answer: { ok: false, failure: 'rejected', message: 'This group has a last side.' } });
        await saying(async said => {
            const command = await choose(on, 'add-last');
            expect([said, command.changedNothing()]).toEqual([['This group has a last side.'], true]);
        });
        expect(on.layout.positions.has('scope:')).toBe(false);
    });

    it('makes the group its answer names', async () => {
        const on = product({ edits, answer: { ok: true, response: { status: 'ok', diagnostic: { scope: 'two' } } } });
        await choose(on, 'add-last');
        expect(groupsBefore(on.services.modelState as any, FILE, 'two').made).toMatchObject({ key: 'scope:two', written: true });
    });

    it('is not sent where the group does not offer it any more, nor from a view that is read only', () => {
        const command = (on: ReturnType<typeof product>, edit: string): unknown =>
            on.command(EditScopeOperationHandler, EditScopeOperation.create(on.idOf('one'), edit));
        expect(command(product({ edits }), 'add-other')).toBeUndefined();
        expect(command(product(), 'add-last')).toBeUndefined();
        const shown = product({ edits });
        expect(command(shown, 'add-last')).toBeDefined();
        shown.root.args[WorkflowDiagramMetadata.READ_ONLY_VIEW] = true;
        expect(command(shown, 'add-last')).toBeUndefined();
    });
});

describe('a node made from the palette', () => {
    it('is made in the group the click was in, when that one takes nodes', async () => {
        answering('made');
        const on = product();
        await on.create({}, { x: 300, y: 10 }, on.idOf('one'));
        expect(on.asked).toEqual(request('createNode', { workflow: 'two', type: 'T', name: 'made', params: undefined, scope: 'one' }));
        // Under the group's title, not on it.
        expect(on.layout.positions.get('made')).toEqual({ x: 300, y: 38 });
        expect(waitsIn(on, 'made')).toBe('scope:one');
    });

    it('is made in the group the request names, which the pointer was in, whatever the grid made of its place', async () => {
        answering('made');
        // The group `one` ends at 500.
        const inside = product();
        await inside.create({}, { x: 502, y: 100 }, inside.idOf('one'));
        expect((inside.asked[0] as any).payload.args.scope).toBe('one');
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
            expect([undefined, ''], 'the diagram itself, where groups take nodes').toContain(waitsIn(on, 'made'));
        }
    });
});

describe('a new node with the name of another', () => {
    /** What the window says was refused while `body` ran, and how. */
    const refusals = async (body: () => Promise<unknown>): Promise<Array<[string, string]>> => {
        const { showErrorMessage, showWarningMessage } = window;
        const said: Array<[string, string]> = [];
        window.showErrorMessage = async (message: string) => { said.push(['error', message]); };
        window.showWarningMessage = async (message: string) => { said.push(['warning', message]); };
        await body().finally(() => Object.assign(window, { showErrorMessage, showWarningMessage }));
        return said;
    };

    it('is the producer’s to take in a group, and each has its own place', async () => {
        answering('in');
        const on = product();
        expect(await refusals(() => on.create({}, { x: 230, y: 450 }, on.idOf('two')))).toEqual([]);
        expect(on.asked).toEqual(request('createNode', { workflow: 'two', type: 'T', name: 'in', params: undefined, scope: 'two' }));
        // The place of the other is not written over: this one's says its group too, until it is drawn.
        expect([on.layout.positions.get('in'), on.layout.positions.get('scope:two::in')]).toEqual([NODES.in, { x: 230, y: 450 }]);
    });

    it('is refused there in the producer’s words alone, a warning as for every other edit, its place taken back', async () => {
        answering('in');
        const on = product({ answer: { ok: false, failure: 'rejected', code: 'name_taken', message: 'This part has an "in" already.' } });
        expect(await refusals(() => on.create({}, { x: 300, y: 100 }, on.idOf('one'))))
            .toEqual([['warning', 'This part has an "in" already.']]);
        expect([on.asked.length, on.layout.positions.has('scope:one::in')]).toEqual([1, false]);
    });

    it('is refused on the diagram itself before the producer is asked', async () => {
        answering('in');
        const on = product();
        expect(await refusals(() => on.create({}, { x: 40, y: 300 }))).toEqual([['error', "Instance 'in' already exists."]]);
        expect([on.asked, Object.fromEntries(on.layout.positions)]).toEqual([[], NODES]);
    });
});

describe('the duplicate of a node', () => {
    const copied = async (accepts: boolean, ...names: string[]) => {
        const on = product({ accepts });
        await on.run(DuplicateOperationHandler, { kind: 'dialogram.duplicate', isOperation: true, elementIds: names.map(on.idOf) });
        return on.asked.map((each: any) => [each.payload.op, each.payload.args]);
    };

    it('is made in the group of the node, when that one takes nodes', async () => {
        expect(await copied(true, 'in', 'far')).toEqual([
            ['product.createNode', { workflow: 'two', type: 'T', name: 'in2', scope: 'one' }],
            ['product.createNode', { workflow: 'two', type: 'T', name: 'far2' }]
        ]);
        expect(await copied(false, 'in')).toEqual([['product.createNode', { workflow: 'two', type: 'T', name: 'in2' }]]);
    });
});

describe('a node dropped in another group', () => {
    const drop = (on: ReturnType<typeof product>, name: string, target: string, location: Point) =>
        ChangeContainerOperation.create({ elementId: on.idOf(name), targetContainerId: target === 'diagram' ? on.root.id : on.idOf(target), location });
    const SOURCE = (name: string) => ({ file: FILE, line: name.length });

    it('is moved by the producer: into a group, out to the diagram, and from one to another', async () => {
        const into = product();
        await into.run(MoveNodeOperationHandler, drop(into, 'out', 'two', { x: 190, y: 390 }));
        expect(into.asked).toEqual(request('moveNode', { workflow: 'two', name: 'out', nodeId: 'id:out', nodeSource: SOURCE('out'), scope: 'two' }));
        expect('nodeScope' in (into.asked[0] as any).payload.args).toBe(false);
        // Saved before the producer writes, under the group's title.
        expect(into.whenAsked()).toEqual({ ...NODES, out: { x: 214, y: 438 }, 'scope:one': { x: 200, y: 0 }, 'scope:two': { x: 200, y: 400 } });

        const outside = product();
        await outside.run(MoveNodeOperationHandler, drop(outside, 'in', 'diagram', { x: 20, y: 300 }));
        expect(outside.asked).toEqual(request('moveNode', { workflow: 'two', name: 'in', nodeId: 'id:in', nodeScope: 'one', nodeSource: SOURCE('in') }));
        expect('scope' in (outside.asked[0] as any).payload.args).toBe(false);
        expect(outside.layout.positions.get('in')).toEqual({ x: 20, y: 300 });
        expect([waitsIn(into, 'out'), waitsIn(outside, 'in')]).toEqual(['scope:two', '']);

        const across = product();
        await across.run(MoveNodeOperationHandler, drop(across, 'in', 'two', { x: 230, y: 450 }));
        expect(across.asked).toEqual(request('moveNode', { workflow: 'two', name: 'in', nodeId: 'id:in', nodeScope: 'one', nodeSource: SOURCE('in'), scope: 'two' }));
    });

    it('is not moved in the model, whose next drawing is the producer’s; a refused one goes back, its place and routes too', async () => {
        for (const [answer, sentAgain] of [[undefined, false], [{ ok: false, failure: 'rejected', message: 'Not there.' }, true]] as const) {
            const on = product({ answer });
            on.layout.routes = collectedRoutes(on.root);
            const routes = new Map(on.layout.routes);
            const submitted: string[] = [];
            const server: any = Object.assign(new WorkflowOperationActionHandler([]), {
                executeCommand: async (command: any) => { await command.execute(); },
                modelSubmissionHandler: { submitModel: (reason: string) => { submitted.push(reason); return []; } }
            });
            const parent = on.root.index?.find(on.idOf('in'))?.parent;
            await saying(async said => {
                await onDisk(FILE, () => server.executeHandler(drop(on, 'in', 'two', { x: 230, y: 450 }), {
                    execute: (operation: unknown) => on.command(MoveNodeOperationHandler, operation)
                }));
                expect(said).toEqual(sentAgain ? ['Not there.'] : []);
            });
            expect(submitted).toEqual(sentAgain ? ['operation'] : []);
            expect(on.root.index?.find(on.idOf('in'))?.parent).toBe(parent);
            expect(on.layout.positions.get('in')).toEqual(sentAgain ? NODES.in : { x: 230, y: 450 });
            // The edge at the node, in its pieces, has no route any more; the other keeps its own.
            expect([...on.layout.routes.keys()].sort()).toEqual(sentAgain ? [...routes.keys()].sort() : ['out|Out|far|In']);
        }
    });

    it('keeps the place it was dropped at where the view is saved before it is drawn there; one that stays keeps its own', async () => {
        for (const [answer, moved] of [[undefined, true], [{ ok: false, failure: 'rejected', message: 'Not there.' }, false], [{ ok: true, response: { status: 'ok' } }, false]] as const) {
            const on = product({ answer });
            await saying(() => on.run(MoveNodeOperationHandler, drop(on, 'in', 'two', { x: 230, y: 450 })));
            await persistLayout(on.services.modelState as any, on.layout as any, { noteInMeta: false });
            expect(on.layout.positions.get('in')).toEqual(moved ? { x: 230, y: 450 } : NODES.in);
        }
    });

    it('is put back with one undo, and there again with a redo', async () => {
        const on = product();
        on.layout.routes = collectedRoutes(on.root);
        const routes = [...on.layout.routes.keys()].sort();
        const command = await on.run(MoveNodeOperationHandler, drop(on, 'in', 'two', { x: 230, y: 450 }));
        expect(showsWhatItWrote(command)).toBe(true);
        await onDisk(FILE, () => command.undo());
        expect([readFileSync(FILE, 'utf8'), on.layout.positions.get('in'), [...on.layout.routes.keys()].sort()]).toEqual(['as it was\n', NODES.in, routes]);
        await onDisk(FILE, () => command.redo());
        expect([readFileSync(FILE, 'utf8'), on.layout.positions.get('in')]).toEqual([WRITTEN, { x: 230, y: 450 }]);
    });

    it('asks for nothing where the group does not take it, where it is there already, and for a group', async () => {
        const plain = product({ accepts: false });
        await plain.run(MoveNodeOperationHandler, drop(plain, 'out', 'two', { x: 230, y: 450 }));
        await plain.run(MoveNodeOperationHandler, drop(plain, 'in', 'diagram', { x: 0, y: 300 }));
        const on = product();
        await on.run(MoveNodeOperationHandler, drop(on, 'in', 'one', { x: 230, y: 90 }));
        await on.run(MoveNodeOperationHandler, drop(on, 'one', 'two', { x: 230, y: 450 }));
        expect([...plain.asked, ...on.asked]).toEqual([]);
        expect(Object.fromEntries(on.layout.positions)).toEqual(NODES);
    });

    it('does not lie on another: two dropped on one title are put beside each other', async () => {
        const on = product();
        await on.run(MoveNodeOperationHandler, drop(on, 'out', 'two', { x: 190, y: 390 }));
        await on.run(MoveNodeOperationHandler, drop(on, 'in', 'two', { x: 195, y: 395 }));
        expect([on.layout.positions.get('out'), on.layout.positions.get('in')]).toEqual([{ x: 214, y: 438 }, { x: 228, y: 452 }]);
    });
});

describe('every edit of a node', () => {
    const edits = (on: ReturnType<typeof product>, name: string): Array<[new () => any, unknown, string, Record<string, unknown>]> => {
        const elementId = on.idOf(name);
        return [
            [DeleteElementOperationHandler, DeleteElementOperation.create([elementId]), 'deleteNode', { workflow: 'two', name }],
            [CutOperationHandler, CutOperation.create({ selectedElementIds: [elementId] }), 'deleteNode', { workflow: 'two', name }],
            [RenameEntityOperationHandler, { kind: RenameEntityOperation.KIND, elementId, newName: 'x' }, 'renameNode', { workflow: 'two', old: name, new: 'x' }],
            [UpdateEntityParameterOperationHandler, { kind: UpdateEntityParameterOperation.KIND, elementId, parameterName: 'p', newValue: '1' },
                'updateNodeParameter', { workflow: 'two', entity: name, parameterName: 'p', newValue: '1' }]
        ];
    };

    it('says which node, beside its name, where the groups are edited', async () => {
        for (const [name, address] of [
            ['in', { nodeId: 'id:in', nodeScope: 'one', nodeSource: { file: FILE, line: 2 } }],
            ['out', { nodeId: 'id:out', nodeSource: { file: FILE, line: 3 } }]
        ] as const) {
            for (const at of [0, 1, 2, 3]) {
                for (const groups of [{}, { accepts: false, edits: [{ id: 'add-side', label: 'Add a side' }] }]) {
                    const on = product(groups);
                    const [Handler, operation, op, args] = edits(on, name)[at];
                    await on.run(Handler, operation);
                    expect(on.asked).toEqual(request(op, { ...args, ...address }));
                }
            }
        }
    });

    it('says the name alone in any other document', async () => {
        for (const at of [0, 1, 2, 3]) {
            const on = product({ accepts: false });
            const [Handler, operation, op, args] = edits(on, 'in')[at];
            await on.run(Handler, operation);
            expect(on.asked).toStrictEqual(request(op, args));
        }
    });
});
