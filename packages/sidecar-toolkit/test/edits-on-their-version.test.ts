/**
 * An edit of a group is made on the version of the source its drawing shows,
 * or refused. The producer here keeps a source of one block a line, `title:
 * nodes`, whose ids are their numbers from the top, as many producers number
 * them: with a line written above, each id is another block's.
 */
import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ApplyLabelEditOperation, ChangeBoundsOperation, ChangeContainerOperation, DeleteElementOperation, type Operation } from '@eclipse-glsp/protocol';
import { DefaultGModelSerializer, GModelIndex } from '@eclipse-glsp/server';
import { begunOn, EditScopeOperation, WORKFLOW_NETWORK_MODEL_KEY, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { WorkflowChangeBoundsOperationHandler } from '@dialogram/diagram-server/operations/change-bounds-handler';
import { WorkflowDiagramConfiguration } from '@dialogram/diagram-server/server/diagram-configuration';
import { convertToGModelRoot } from '@dialogram/diagram-server/server/gmodel-convert';
import { DRAWN_BEFORE_EDIT_REFUSED, WorkflowOperationActionHandler } from '@dialogram/diagram-server/server/operation-action-handler';
import { ApplyLabelEditRenameHandler } from '../src/server/operations/apply-label-edit-rename-handler';
import { CreateNodeOperationHandler } from '../src/server/operations/create-node-handler';
import { DeleteElementOperationHandler } from '../src/server/operations/delete-handler';
import { EditScopeOperationHandler } from '../src/server/operations/edit-scope-handler';
import { usesAcrossProject } from '../src/server/operations/entity-port-write';
import { MoveNodeOperationHandler } from '../src/server/operations/move-node-handler';
import { RenameEntityOperation, RenameEntityOperationHandler } from '../src/server/operations/rename-entity-handler';
import { SidecarInvoker } from '../src/server/operations/sidecar-invoker';
import { UpdateEntityParameterOperation, UpdateEntityParameterOperationHandler } from '../src/server/operations/update-entity-parameter-handler';
import { commandStack, onDisk, saying } from './edits-on-disk';

const folder = mkdtempSync(path.join(tmpdir(), 'edits-on-their-version-'));
const FILE = path.join(folder, 'flow.src');
const URI = vscode.Uri.file(FILE).toString();
afterAll(() => { unlinkSync(FILE); rmdirSync(folder); });

const window = vscode.window as any;
const real = { input: window.showInputBox, pick: window.showQuickPick };
afterEach(() => { window.showInputBox = real.input; window.showQuickPick = real.pick; });

const read = (): string => readFileSync(FILE, 'utf8');
const wordOf = (text: string): string => `version of ${JSON.stringify(text)}`;
const CHANGED = 'The producer says: the file is another by now.';
const REFUSED = { ok: false, failure: 'rejected', code: 'concurrent_source_modification', message: CHANGED };

/** The source drawn: a group for each line, with its nodes, and the edge from `out`, which is in none, to the first. */
function drawingOf(text: string, says: boolean): any {
    const node = (name: string, scope: string) => ({
        id: `id:${name}`, kind: 'task', label: name, type: 'T', scope,
        ports: [{ id: `in:${name}`, name: 'In', direction: 'in' }, { id: `out:${name}`, name: 'Out', direction: 'out' }]
    });
    const blocks = text.trim().split('\n').map((line, at) => ({ id: `block:${at + 1}`, title: line.split(':')[0], names: line.split(':')[1].trim().split(' ').filter(Boolean) }));
    const first = blocks.flatMap(block => block.names)[0];
    const root = convertToGModelRoot(new GraphGModelSource().transform({
        version: '1',
        graph: {
            id: 'g', nodes: [node('out', 'root'), ...blocks.flatMap(block => block.names.map(name => node(name, block.id)))],
            edges: first ? [{ id: 'e', from: 'out:out', to: `in:${first}`, scope: 'root' }] : [],
            subgraphs: [{ id: 'root', kind: 'workflow' }, ...blocks.map(({ id, title, names }) => ({
                id, kind: 'group', label: title, editTitle: title, accepts: true, parent: 'root', nodes: names.map(name => `id:${name}`),
                edits: [{ id: 'above', label: 'Add above', ask: 'Title' }, { id: 'out', label: 'Take out' }]
            }))],
            ...(says && { meta: { sourceRevisions: { [FILE]: wordOf(text) } } })
        }
    } as unknown as PyGraphDocument) as any) as any;
    root.args = { ...root.args, sourceUri: URI, 'wf:workflowName': 'flow' };
    return root;
}

/** The diagram of `text` in an editor, whose producer says the version of each answer, and, where it `says` so, of each drawing. */
function diagram(text: string, says = true) {
    writeFileSync(FILE, text);
    const asked: Array<{ op: string; args: Record<string, unknown> }> = [];
    const invoker = new SidecarInvoker({
        settingsNamespace: 'x', undoLabelSuffix: '', sidecarOp: (op: string) => op, operationPrefixes: [], createScopeVariants: [], createNodeVariants: [],
        createNodeStrings: { sidecarDisplayName: 'Product', typeLabel: (kind: string) => kind },
        createNodeBehavior: { capabilityProbeBeforeCreate: false, mergeProjectDiscoveredTypes: false, surfaceSidecarListErrors: false }
    } as any);
    (invoker as any).sendSidecarOpDetailed = (...given: Parameters<SidecarInvoker['sendSidecarOpDetailed']>) =>
        SidecarInvoker.prototype.sendSidecarOpDetailed.call(invoker, ...given);
    (invoker as any).invokeSidecar = async (_uri: string, { op, args }: { op: string; args: any }) => {
        if (op.startsWith('list') || op === 'getCapabilities') {
            return { ok: true, response: { status: 'ok', diagnostic: { types: ['T'], names: [] } } };
        }
        asked.push({ op, args });
        const was = read();
        if (op === 'portUses') {
            return { ok: true, response: { status: 'ok', revision: wordOf(was), diagnostic: { usedIn: [] } } };
        }
        if (args.expectedRevision !== undefined && args.expectedRevision !== wordOf(was)) {
            return REFUSED;
        }
        const lines = was.trim().split('\n');
        const at = Number(String(args.scope ?? args.nodeScope ?? 'block:0').split(':')[1]) - 1;
        if (at >= lines.length) {
            return { ok: false, failure: 'rejected', message: 'No such block.' };
        }
        const renamed: Record<string, string> = {};
        if (op === 'editScope') {
            const [from, by] = args.edit === 'above' ? [at, 1] : [at + 1, -1];
            lines.slice(from).forEach((_line, k) => { renamed[`block:${from + k + 1}`] = `block:${from + k + 1 + by}`; });
            lines.splice(at, args.edit === 'above' ? 0 : 1, ...(args.edit === 'above' ? [`${args.title}:`] : []));
        } else if (op === 'updateScope') {
            lines[at] = lines[at].replace(/^[^:]*/, args.title);
        } else if (op === 'deleteNode' && at >= 0) {
            lines[at] = lines[at].split(' ').filter(name => name !== args.name).join(' ');
        }
        // (An edge has no line of its own: without one, the text has a blank line more.)
        writeFileSync(FILE, `${lines.join('\n')}\n${op === 'deleteEdge' ? '\n' : ''}`);
        return { ok: true, response: { status: 'ok', revision: wordOf(read()), diagnostic: { renamedScopes: renamed } } };
    };
    const state = new Map<unknown, unknown>();
    const modelState: any = {
        sourceUri: URI, get: (key: unknown) => state.get(key), set: (key: unknown, value: unknown) => state.set(key, value),
        updateRoot: (root: any) => {
            modelState.root = root;
            modelState.index = new GModelIndex();
            modelState.index.indexRoot(root);
        }
    };
    /** The view is drawn, as a load draws it, from the file as it is, or as it was when the load read it. */
    const draw = (from = read()): void => {
        state.set(WORKFLOW_NETWORK_MODEL_KEY, { documentUri: URI, filePath: FILE, workflowName: 'flow' });
        modelState.updateRoot(drawingOf(from, says));
    };
    draw();
    const handlers = [
        EditScopeOperationHandler, ApplyLabelEditRenameHandler, DeleteElementOperationHandler, MoveNodeOperationHandler,
        RenameEntityOperationHandler, UpdateEntityParameterOperationHandler, CreateNodeOperationHandler
    ].map(Handler => Object.assign(new (Handler as any)(), { modelState, sidecar: invoker }));
    // As in an editor: a move leaves another root of the same drawing, made from the one before.
    const diagramConfiguration = new WorkflowDiagramConfiguration();
    handlers.push(Object.assign(new (WorkflowChangeBoundsOperationHandler as any)(), {
        modelState, diagramConfiguration, serializer: Object.assign(new DefaultGModelSerializer(), { diagramConfiguration }),
        layoutPersistence: { loadLayout: async () => undefined, saveLayout: async () => undefined }, rerouteHandler: { runReroute: async () => undefined }
    }));
    const stack = Object.assign(commandStack(), { modelState });
    Object.assign(invoker, { modelState, hasFeature: async (_uri: string, name: string) => name === 'portUsesQuery' });
    const server: any = Object.assign(new WorkflowOperationActionHandler(handlers.map(handler => handler.operationType)), {
        modelState, commandStack: stack, modelSubmissionHandler: { submitModel: () => [] },
        operationHandlerRegistry: { getOperationHandler: (operation: Operation) => handlers.find(handler => handler.operationType === operation.kind) }
    });
    const idOf = (name: string): string => [...(modelState.index as any).idToElement.values()].find((element: any) =>
        element.args?.[WorkflowDiagramMetadata.GROUP_LABEL] === name || element.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === name).id;
    /** `operation` as the person begins it on the drawing there is now; made when called, with what is said of it. */
    const begin = (operation: object) => {
        const begun = begunOn(operation, modelState.root);
        return () => saying(async said => {
            const actions = await onDisk(FILE, () => server.execute(begun));
            return [...said, ...actions.map((action: any) => action.message)];
        });
    };
    const edit = (title: string, id: string) => begin(EditScopeOperation.create(idOf(title), id));
    const move = (name: string) => begin(ChangeBoundsOperation.create([{ elementId: idOf(name), newSize: { width: 50, height: 40 }, newPosition: { x: 300, y: 300 } }]));
    return { asked, draw, edit, move, begin, idOf, stack, invoker, root: () => modelState.root };
}

/** The person answers every prompt with `text`, once `meanwhile` has happened. */
const answering = (text: string, meanwhile: () => void = () => undefined): void => {
    window.showInputBox = async () => { meanwhile(); return text; };
    window.showQuickPick = async (items: unknown[]) => items.find(item => (item as { label?: string }).label === 'T');
};
const BLOCKS = 'one: a b\ntwo: c\nthree:\n';
const byHand = (text: string): void => writeFileSync(FILE, text);

describe('an edit that names a group', () => {
    const edits: Array<[string, (on: ReturnType<typeof diagram>) => object]> = [
        ['editScope', on => EditScopeOperation.create(on.idOf('two'), 'out')],
        ['updateScope', on => ApplyLabelEditOperation.create({ labelId: on.idOf('two'), text: 'deux' })],
        ['createNode', on => ({ kind: 'createNode', elementTypeId: WorkflowDiagramTypes.NODE_TASK, containerId: on.idOf('two'), location: { x: 1, y: 1 }, args: {} })],
        ['moveNode', on => ChangeContainerOperation.create({ elementId: on.idOf('out'), targetContainerId: on.idOf('two'), location: { x: 1, y: 1 } })],
        ['deleteNode', on => DeleteElementOperation.create([on.idOf('c')])],
        ['renameNode', on => ({ kind: RenameEntityOperation.KIND, isOperation: true, elementId: on.idOf('c'), newName: 'd' })],
        ['updateNodeParameter', on => ({ kind: UpdateEntityParameterOperation.KIND, isOperation: true, elementId: on.idOf('c'), parameterName: 'k', newValue: '1' })]
    ];

    it.each(edits)('%s is sent with the version it is drawn from, where the producer says one, and as before where not', async (op, operation) => {
        answering('n');
        const on = diagram(BLOCKS);
        await on.begin(operation(on))();
        const [{ args: { expectedRevision, ...args } }] = on.asked;
        expect(on.asked.map(each => each.op)).toEqual([op]);
        expect([args.scope ?? args.nodeScope, expectedRevision]).toEqual(['block:2', wordOf(BLOCKS)]);
        const silent = diagram(BLOCKS, false);
        await silent.begin(operation(silent))();
        expect(silent.asked).toEqual([{ op, args }]);
        expect(Object.keys(silent.asked[0].args)).not.toContain('expectedRevision');
    });

    it('is refused in the producer’s words where the text was changed above it, before or after that is drawn', async () => {
        for (const drawn of [false, true]) {
            const on = diagram(BLOCKS);
            const takeOut = on.edit('two', 'out');
            byHand(`new: z\n${BLOCKS}`);
            if (drawn) {
                on.draw();
            }
            expect(await takeOut()).toEqual([CHANGED]);
            expect(read()).toBe(`new: z\n${BLOCKS}`);
        }
    });

    it('is on the version it was begun on, not on the one there is when a prompt is answered', async () => {
        const on = diagram(BLOCKS);
        answering('above two', () => { byHand(`new: z\n${BLOCKS}`); on.draw(); });
        expect(await on.edit('two', 'above')()).toEqual([CHANGED]);
        expect(on.asked[0].args).toMatchObject({ scope: 'block:2', title: 'above two', expectedRevision: wordOf(BLOCKS) });
    });

    it('says so itself where the block it was made on is not drawn any more, and nothing could be asked', async () => {
        const on = diagram(BLOCKS);
        const takeOut = on.edit('three', 'out');
        byHand('one: a b\n');
        on.draw();
        expect([await takeOut(), on.asked]).toEqual([[DRAWN_BEFORE_EDIT_REFUSED], []]);
    });
});

describe('an edit begun before the one before it is drawn', () => {
    it.each([
        ['not drawn yet', false, false], ['drawn by the time it is made', true, false],
        ['not drawn yet, a node moved in between', false, true], ['drawn by the time it is made, a node moved before that', true, true]
    ])('is made on the block the person chose: %s', async (_when, drawn, moved) => {
        const on = diagram(BLOCKS);
        answering('new');
        // All three from one drawing.
        const edits = [on.edit('two', 'above'), on.edit('two', 'out'), on.begin(ApplyLabelEditOperation.create({ labelId: on.idOf('three'), text: 'trois' }))];
        for (const edit of edits) {
            expect(await edit()).toEqual([]);
            if (moved) {
                const { root } = on;
                const before = root();
                expect(await on.move('out')()).toEqual([]);
                expect(root(), 'another root').not.toBe(before);
            }
            if (drawn) {
                on.draw();
            }
        }
        expect(read()).toBe('one: a b\nnew:\ntrois:\n');
        expect(on.asked.map(({ args }) => args.scope)).toEqual(['block:2', 'block:3', 'block:3']);
        expect(on.asked[1].args.expectedRevision).toBe(wordOf('one: a b\nnew:\ntwo: c\nthree:\n'));
    });

    it.each([['not drawn yet', false], ['drawn by the time it is made', true]])('is refused where its block is gone, whose id is another’s now: %s', async (_when, drawn) => {
        const on = diagram(BLOCKS);
        const [once, twice] = [on.edit('two', 'out'), on.edit('two', 'out')];
        await once();
        if (drawn) {
            on.draw();
        }
        expect(await twice()).toEqual([CHANGED]);
        expect(read()).toBe('one: a b\nthree:\n');
    });

    it('goes with the undo and the redo of the one before it', async () => {
        for (const redone of [false, true]) {
            const on = diagram(BLOCKS);
            answering('new');
            const [above, takeOut] = [on.edit('one', 'above'), on.edit('two', 'out')];
            await above();
            await onDisk(FILE, () => on.stack.undo());
            expect(read()).toBe(BLOCKS);
            if (redone) {
                await onDisk(FILE, () => on.stack.redo());
            }
            expect(await takeOut()).toEqual([]);
            expect(read()).toBe(`${redone ? 'new:\n' : ''}one: a b\nthree:\n`);
        }
    });

    it('is made where the text from before it is drawn once more, by a load that read it before the edit was written', async () => {
        const on = diagram(BLOCKS);
        await on.edit('one', 'out')();
        on.draw(BLOCKS);
        expect(await on.edit('two', 'out')()).toEqual([]);
        expect(read()).toBe('three:\n');
    });

    it.each([['drawn', true], ['not drawn yet', false]])('is made on the text there is where the person took the one before it back by hand, when that was %s', async (_when, drawn) => {
        const on = diagram(BLOCKS);
        await on.edit('one', 'out')();
        if (drawn) {
            on.draw();
        }
        byHand(BLOCKS);
        on.draw();
        expect(await on.edit('two', 'out')()).toEqual([]);
        expect(read()).toBe('one: a b\nthree:\n');
    });
});

describe('an edit that names no group', () => {
    it('can come before one that does, in the same edit: a node taken out with the edge at it', async () => {
        const on = diagram(BLOCKS);
        const edge = [...(on.root().children as any[])].find(element => String(element.type).startsWith('edge:')).id;
        expect(await on.begin(DeleteElementOperation.create([on.idOf('a'), edge]))()).toEqual([]);
        expect(on.asked.map(each => each.op)).toEqual(['deleteEdge', 'deleteNode']);
        expect(read()).toBe('one: b\ntwo: c\nthree:\n');
    });

    it('is not refused for a text changed meanwhile, and the next that names one is', async () => {
        const on = diagram(BLOCKS);
        const [free, takeOut] = [on.begin(DeleteElementOperation.create([on.idOf('out')])), on.edit('two', 'out')];
        byHand(`new: z\n${BLOCKS}`);
        expect(await free()).toEqual([]);
        expect(Object.keys(on.asked.at(-1)!.args)).not.toContain('expectedRevision');
        expect(await takeOut()).toEqual([CHANGED]);
    });

    it('and a question, which writes nothing, make no version known that the drawing does not show', async () => {
        const on = diagram(BLOCKS);
        const takeOut = on.edit('two', 'out');
        byHand(`new: z\n${BLOCKS}`);
        await usesAcrossProject(on.invoker, URI, URI, 'T');
        expect(on.asked).toEqual([{ op: 'portUses', args: { entity: 'T' } }]);
        expect(await takeOut()).toEqual([CHANGED]);
    });
});
