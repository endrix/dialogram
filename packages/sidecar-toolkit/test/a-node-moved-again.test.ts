/**
 * A node moved to another part is moved again before the view is drawn from
 * the edit. Inside the part it is on its way to, it only gets another place:
 * the source is asked nothing, and nothing is refused. On to yet another part,
 * that is a second edit, made on what the first has made. So it is whether the
 * view is drawn from the first edit before the second move is made or not: the
 * drag is begun on the old drawing in both.
 *
 * The window is the server's own, with its door, its handlers and its command
 * stack. The producer keeps a part and its nodes a line, and refuses a node
 * that is not in the part the request says.
 */
import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ChangeBoundsOperation, ChangeContainerOperation, CompoundOperation, type Operation } from '@eclipse-glsp/protocol';
import { begunOn, WorkflowDiagramMetadata } from '@dialogram/shared';
import type { PyGraphDocument } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { WorkflowCompoundOperationHandler } from '@dialogram/diagram-server/server/command-stack';
import { WorkflowOperationActionHandler } from '@dialogram/diagram-server/server/operation-action-handler';
import { versioned, windowOn } from '../../diagram-server/test/drawn-window';
import { MoveNodeOperationHandler } from '../src/server/operations/move-node-handler';
import { SidecarInvoker } from '../src/server/operations/sidecar-invoker';
import { onDisk, saying } from './edits-on-disk';

const folder = mkdtempSync(path.join(tmpdir(), 'a-node-moved-again-'));
const FILE = path.join(folder, 'flow.src');
afterAll(() => { unlinkSync(FILE); rmdirSync(folder); });

const FIRST = ['root: start end', 'b.then: mark then last', 'c.then: other'].join('\n');
const NAMES = ['start', 'mark', 'then', 'last', 'other', 'end'];
const read = (): string => readFileSync(FILE, 'utf8');
/** The part each node is in, by its name, in the source `text`. */
const partsOf = (text: string): Record<string, string> => Object.fromEntries(text.split('\n').flatMap(line => {
    const [part, names] = line.split(':');
    return names.trim().split(' ').filter(Boolean).map(name => [name, part]);
}));

/** The source as it is, drawn: one node after the other, two of its lines blocks of one part each. */
function documentOf(text: string): PyGraphDocument {
    const parts = partsOf(text);
    const block = (id: string) => [
        { id, kind: 'group', label: `if ${id}`, parent: 'root', nodes: [], editTitle: id, column: true },
        { id: `${id}.then`, kind: 'group', label: 'then', parent: id, nodes: NAMES.filter(name => parts[name] === `${id}.then`), accepts: true }
    ];
    return versioned({
        version: '1', graph: {
            id: 'g', edges: NAMES.slice(1).map((to, k) => ({ id: `${NAMES[k]}-${to}`, from: `${NAMES[k]}:Out`, to: `${to}:In`, scope: 'root' })),
            nodes: NAMES.map(id => ({
                id, kind: 'task', label: id, type: 'T', scope: parts[id], meta: { source: { file: FILE, line: text.split('\n').findIndex(line => line.startsWith(parts[id])) + 1 } },
                ports: [{ id: `${id}:In`, name: 'In', direction: 'in' }, { id: `${id}:Out`, name: 'Out', direction: 'out' }]
            })),
            subgraphs: [{ id: 'root', kind: 'root' }, ...block('b'), ...block('c')]
        }
    } as unknown as PyGraphDocument, FILE);
}
const wordOf = (text: string): string => documentOf(text).graph.meta!.sourceRevisions![FILE];

/** A node, the part it is dropped in, and where. */
type Dropped = [name: string, part: string, at: { x: number; y: number }];

async function diagram() {
    writeFileSync(FILE, FIRST);
    const view = await windowOn(documentOf(FIRST), undefined, FILE);
    const { modelState, layoutPersistence } = view.storage;
    modelState.sourceUri = `file://${FILE}`;
    const asked: Array<Record<string, unknown>> = [];
    const sidecar = new SidecarInvoker({
        settingsNamespace: 'x', undoLabelSuffix: '', sidecarOp: (op: string) => op, operationPrefixes: [], createScopeVariants: [], createNodeVariants: [],
        createNodeStrings: {}, createNodeBehavior: {}
    } as any);
    Object.assign(sidecar, {
        modelState, hasFeature: async () => false,
        invokeSidecar: async (_uri: string, { args }: { args: any }) => {
            asked.push(args);
            const [was, part] = [read(), args.nodeScope ?? 'root'];
            const isOfAnother = args.nodeSource !== undefined && was.split('\n').findIndex(line => line.startsWith(part)) + 1 !== args.nodeSource.line;
            if (args.expectedRevision !== wordOf(was) || partsOf(was)[args.name] !== part || isOfAnother) {
                return { ok: false, failure: 'rejected', message: `'${args.name}' is not in that part now.` };
            }
            writeFileSync(FILE, was.split('\n').map(line => {
                const [id, names] = line.split(':');
                return `${id}:${names.split(' ').filter(name => name !== args.name).join(' ')}${id === (args.scope ?? 'root') ? ` ${args.name}` : ''}`;
            }).join('\n'));
            return { ok: true, response: { status: 'ok', revision: wordOf(read()), diagnostic: {} } };
        }
    });
    const handlers = [Object.assign(new (MoveNodeOperationHandler as any)(), { modelState, layoutPersistence, sidecar }), view.changeBounds(), Object.assign(new (WorkflowCompoundOperationHandler as any)(), { modelState })];
    const registry = { getOperationHandler: (operation: Operation) => handlers.find(handler => handler.operationType === operation.kind) };
    handlers.forEach(handler => Object.assign(handler, { handlers: registry, operationHandlerRegistry: registry }));
    const server: any = Object.assign(new WorkflowOperationActionHandler(handlers.map(handler => handler.operationType)), {
        modelState, commandStack: view.stack, modelSubmissionHandler: { submitModel: () => [] }, operationHandlerRegistry: registry
    });
    /** `operation`, begun on the drawing there is now: what is said once it is made. */
    const begin = (operation: Operation) => {
        const begun = begunOn(operation, modelState.root);
        return () => saying(async said => {
            const actions = await onDisk(FILE, () => server.execute(begun));
            return [...said, ...actions.map((action: any) => action.message)];
        });
    };
    const drops = (...dropped: Dropped[]) => begin(CompoundOperation.create(dropped.map(([name, part, at]) => ChangeContainerOperation.create({
        elementId: name, targetContainerId: part === 'root' ? view.root().id : groupOf(view.root(), part), location: at
    }))));
    return {
        ...view, asked,
        /** A node is dropped in a part, at a place on the diagram. */
        drop: (...dropped: Dropped) => drops(dropped),
        drops,
        nudge: (name: string, at: { x: number; y: number }) => {
            const node = view.nodes().find(each => each.id === name) as any;
            const box = view.box(name);
            return begin(ChangeBoundsOperation.create([{
                elementId: name, newSize: { ...node.size }, newPosition: { x: node.position.x + at.x - box.x, y: node.position.y + at.y - box.y }
            }]));
        },
        draw: async () => { view.write(documentOf(read())); await view.shown(); },
        /** The part `name` is drawn in, and where, in the drawing there is and in the record. */
        isAt: (name: string) => {
            const { x, y } = view.box(name);
            const { parent } = view.nodes().find(each => each.id === name) as any;
            return { part: parent.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] ?? 'root', at: { x, y }, saved: view.record.positions.get(name) };
        },
        /** Where the client is shown it. */
        sentAt: async (name: string) => {
            let at = { x: 0, y: 0 };
            const find = (element: any, x: number, y: number): void => (element.children ?? []).forEach((child: any) => {
                const [cx, cy] = [x + (child.position?.x ?? 0), y + (child.position?.y ?? 0)];
                if (child.id === name) {
                    at = { x: cx, y: cy };
                }
                find(child, cx, cy);
            });
            find(await view.sent(), 0, 0);
            return at;
        },
        undo: () => onDisk(FILE, async () => view.stack.undo())
    };
}
const groupOf = (root: any, part: string): string => {
    const all = (element: any): any[] => [element, ...(element.children ?? []).flatMap(all)];
    return all(root).find(element => element.args?.[WorkflowDiagramMetadata.GROUP_SCOPE_ID] === part).id;
};

describe('a node moved again before the view is drawn from its first move', () => {
    const OUT = { x: 600, y: 1500 };
    const FURTHER = { x: 640, y: 1560 };
    /** What the producer is asked of `last`: the part it is in, and the one it goes to. */
    const inPart = (args: Record<string, unknown>) => [args.nodeScope ?? 'root', args.scope ?? 'root'];

    describe.each([['before the drawing', false], ['after it', true]])('the second made %s', (_when, drawn) => {
        it.each([
            ['on the diagram, to another place there', 'root', 'root', [['b.then', 'root']]],
            ['in a part, to another place in it', 'c.then', 'c.then', [['b.then', 'c.then']]],
            ['on the diagram, to a part', 'root', 'c.then', [['b.then', 'root'], ['root', 'c.then']]],
            ['in a part, out of it', 'c.then', 'root', [['b.then', 'c.then'], ['c.then', 'root']]],
            ['on the diagram, back where it came from', 'root', 'b.then', [['b.then', 'root'], ['root', 'b.then']]]
        ])('%s', async (_what, first, second, requests) => {
            const on = await diagram();
            const other = on.box('other');
            const placeIn = (part: string, by: number) => part === 'root' ? by ? FURTHER : OUT : part === 'c.then' ? { x: other.x + by, y: other.y + 90 + by } : { x: on.box('then').x, y: on.box('then').y + 100 };
            const was = on.isAt('last');
            const [one, two] = [on.drop('last', first, placeIn(first, 0)), on.drop('last', second, placeIn(second, 30))];
            expect(await one()).toEqual([]);
            if (drawn) {
                await on.draw();
            }
            expect(await two()).toEqual([]);
            expect(on.asked.map(inPart)).toEqual(requests);
            expect(await on.sentAt('last'), 'shown at once').toEqual(placeIn(second, 30));
            for (const _each of ['drawn', 'drawn again']) {
                await on.draw();
                expect(on.isAt('last')).toEqual({ part: second, at: placeIn(second, 30), saved: placeIn(second, 30) });
            }
            // Two steps back: the first place, and the part it was in.
            await on.undo();
            expect(on.stack.takeRefusal()).toBeUndefined();
            await on.draw();
            expect(on.isAt('last')).toEqual({ part: first, at: placeIn(first, 0), saved: placeIn(first, 0) });
            await on.undo();
            expect(on.stack.takeRefusal()).toBeUndefined();
            await on.draw();
            expect([on.isAt('last'), read()]).toEqual([was, FIRST]);
        });

        it('with another beside it, which goes there now', async () => {
            const on = await diagram();
            const beside = { x: 860, y: 1560 };
            const was = ['last', 'then'].map(on.isAt);
            const [one, two] = [on.drop('last', 'root', OUT), on.drops(['last', 'root', FURTHER], ['then', 'root', beside])];
            expect(await one()).toEqual([]);
            if (drawn) {
                await on.draw();
            }
            expect([await two(), on.asked.map(({ name }) => name)]).toEqual([[], ['last', 'then']]);
            await on.draw();
            expect(['last', 'then'].map(on.isAt)).toEqual([{ part: 'root', at: FURTHER, saved: FURTHER }, { part: 'root', at: beside, saved: beside }]);
            await on.undo();
            await on.draw();
            expect(['last', 'then'].map(on.isAt)).toEqual([{ part: 'root', at: OUT, saved: OUT }, was[1]]);
            await on.undo();
            await on.draw();
            expect(['last', 'then'].map(on.isAt)).toEqual(was);
        });

        it('by an arrow key', async () => {
            const on = await diagram();
            const [one, two] = [on.drop('last', 'root', OUT), on.nudge('last', FURTHER)];
            expect(await one()).toEqual([]);
            if (drawn) {
                await on.draw();
            }
            expect([await two(), on.asked.length]).toEqual([[], 1]);
            await on.draw();
            expect(on.isAt('last')).toEqual({ part: 'root', at: FURTHER, saved: FURTHER });
        });
    });
});
