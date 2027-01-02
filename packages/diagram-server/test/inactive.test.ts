/**
 * What takes no part in what runs (`inactive: true` on a group scope, a node
 * or an edge): the word reaches what is in it and the edges that end there,
 * each piece of a cut edge included, and a run's marks, lists and menu leave
 * it out, also where something that runs has its name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GModelRoot } from '@eclipse-glsp/server';
import {
    ToggleNodeOpenOperation, inactiveNodesOf, instanceNodeInView, instanceNodesOf, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes, type GraphDocument
} from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument, type PyGraphScope } from '../src/model/graph-gmodel-source';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { portBusStateOf } from '../src/model/port-bundles';
import { buildNodeList } from '../src/server/node-list';
import { WorkflowContextMenuItemProvider } from '../src/server/context-menu-item-provider';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

type Element = { id: string; type: string; args?: Record<string, any>; cssClasses?: string[]; children?: Element[]; sourceId?: string; targetId?: string };

const port = (node: string, name: string, direction: 'in' | 'out') => ({ id: `port:${node}:${name}`, name, direction });
const node = (name: string, more: Record<string, unknown> = {}) => ({
    id: `node:${name}`, kind: 'task', label: name, scope: 'scope:root',
    ports: [port(`node:${name}`, 'in', 'in'), port(`node:${name}`, 'out', 'out')], ...more
});
const edge = (from: string, to: string, more: Record<string, unknown> = {}) =>
    ({ id: `${from}>${to}`, from: `port:node:${from}:out`, to: `port:node:${to}:in`, scope: 'scope:root', ...more });
const docOf = (nodes: any[], edges: any[], subgraphs: PyGraphScope[] = []): PyGraphDocument =>
    ({ version: '1', graph: { id: 'root', nodes, edges, subgraphs: [{ id: 'scope:root', kind: 'root' }, ...subgraphs] } });

const transform = (doc: PyGraphDocument): Element => new GraphGModelSource().transform(doc).graph as unknown as Element;
const everything = (element: Element): Element[] => [element, ...(element.children ?? []).flatMap(everything)];
/** The ids of what is inactive in a model: said (the argument) and drawn (the class) alike, or the test fails. */
function inactiveIn(root: Element): string[] {
    return everything(root).filter(element => {
        const said = element.args?.[WorkflowDiagramMetadata.INACTIVE] === true;
        expect(element.cssClasses?.includes(WorkflowDiagramCss.INACTIVE) ?? false, element.id).toBe(said);
        return said;
    }).map(element => element.id).sort();
}

describe('what an inactive element takes with it', () => {
    it('is nothing where nothing is, and only `true` counts', () => {
        const doc = docOf([node('a', { inactive: false }), node('b', { inactive: 'yes' })], [edge('a', 'b', { inactive: 1 })],
            [{ id: 'g', kind: 'group', nodes: ['node:b'], inactive: false }]);
        expect(inactiveIn(transform(doc))).toEqual([]);
    });

    it('is its own edges, for a node', () => {
        const doc = docOf([node('a', { inactive: true }), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')]);
        expect(inactiveIn(transform(doc))).toEqual(['a', 'a>b', 'c>a']);
    });

    it('is nothing, for an edge', () => {
        const doc = docOf([node('a'), node('b')], [edge('a', 'b', { inactive: true }), { ...edge('b', 'a'), id: 'back' }]);
        expect(inactiveIn(transform(doc))).toEqual(['a>b']);
    });

    it('is all it holds at any depth, for a group, whichever its producer lists first', () => {
        const doc = docOf([node('a'), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')], [
            { id: 'inner', kind: 'group', parent: 'outer', nodes: ['node:b'] },
            { id: 'outer', kind: 'group', inactive: true }
        ]);
        const root = transform(doc);
        const found = inactiveIn(root);
        expect(found).toEqual(expect.arrayContaining(['b', 'scope:inner', 'scope:outer', 'a>b', 'b>c']));
        expect(found).not.toEqual(expect.arrayContaining(['c>a']));
        // Each piece of an edge that crosses the frames, and the points it crosses them at.
        const pieces = everything(root).filter(element => element.type.startsWith('edge') || element.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY);
        expect(pieces.length).toBeGreaterThan(6);
        expect(pieces.filter(element => !found.includes(element.id)).map(element => element.id)).toEqual(['c>a']);
        expect(inactiveNodesOf(doc.graph)).toEqual(new Set(['node:b']));
    });

    it('is an arm of an if and its members', () => {
        const doc = docOf([{ ...node('check'), kind: 'if', ports: [] }, node('yes', { scope: 'then' }), node('no', { scope: 'else' })], [], [
            { id: 'then', kind: 'if-then', controlNodeId: 'node:check', nodes: ['node:yes'] },
            { id: 'else', kind: 'if-else', controlNodeId: 'node:check', nodes: ['node:no'], inactive: true }
        ]);
        const root = transform(doc);
        expect(inactiveIn(root)).toEqual(['no', everything(root).find(element => element.args?.['wf:scopeId'] === 'else')!.id].sort());
        expect(inactiveNodesOf(doc.graph)).toEqual(new Set(['node:no']));
        // And both arms of an if that is inactive itself.
        (doc.graph.nodes[0] as { inactive?: boolean }).inactive = true;
        expect(inactiveIn(transform(doc))).toHaveLength(5);
        expect(inactiveNodesOf(doc.graph)).toEqual(new Set(['node:check', 'node:yes', 'node:no']));
    });

    it('is a piece several edges share only where each of them is inactive', () => {
        // Two edges into one port of a member: one piece inside the frame, one point on it.
        const group: PyGraphScope = { id: 'g', kind: 'group', nodes: ['node:b'] };
        const shared = (first: boolean, second: boolean): string[] => inactiveIn(transform(docOf([node('a'), node('b'), node('c')],
            [edge('a', 'b', { inactive: first }), edge('c', 'b', { inactive: second })], [group])));
        expect(shared(true, false)).toEqual(['a>b']);
        expect(shared(false, true)).toEqual(['c>b']);
        expect(shared(true, true)).toHaveLength(4);
    });

    it('stays with a node drawn open, by its producer or by its reader, and what it is made of', () => {
        const inner = {
            nodes: [{ id: 'node:a/x', kind: 'logic', label: 'x', scope: 'scope:root', ports: [port('node:a/x', 'in', 'in'), port('node:a/x', 'out', 'out')] }],
            edges: [{ from: 'port:node:a:in', to: 'port:node:a/x:in' }, { from: 'port:node:a/x:out', to: 'port:node:a:out' }]
        };
        const open = portBusStateOf(new Map([['a', new Set([ToggleNodeOpenOperation.OPEN])]]));
        const opened = (inactive: boolean, byReader: boolean): Element => new GraphGModelSource().transform(docOf(
            [node('a', { inactive, meta: { inner: { ...inner, ...(byReader ? {} : { open: true }) } } }), node('b'), node('c')],
            [edge('b', 'a'), edge('a', 'c'), edge('b', 'c')]), byReader ? { portBuses: open } : undefined).graph as unknown as Element;
        for (const byReader of [false, true]) {
            const root = opened(true, byReader);
            const frame = root.children!.find(child => child.type === WorkflowDiagramTypes.NODE_GROUP)!;
            expect(frame.children!.filter(child => child.type.startsWith('node'))).toHaveLength(1);
            const found = inactiveIn(root);
            const rest = everything(root).filter(element => /^(node|edge)/.test(element.type) && !found.includes(element.id)).map(element => element.id);
            expect(rest.sort()).toEqual(['b', 'b>c', 'c']);
            expect(inactiveIn(opened(false, byReader))).toEqual([]);
        }
    });

    it('is the edge between two buses where each connection it stands for is inactive', () => {
        const grouped = (name: string, direction: 'in' | 'out') => ({
            ...node(name), ports: ['x', 'y'].map(each => ({ ...port(`node:${name}`, each, direction), group: 'all' }))
        });
        const wire = (each: string, inactive: boolean) =>
            ({ id: each, from: `port:node:a:${each}`, to: `port:node:b:${each}`, scope: 'scope:root', inactive });
        const bus = (x: boolean, y: boolean): Element[] => {
            const root = new GraphGModelSource().transform(docOf([grouped('a', 'out'), grouped('b', 'in')], [wire('x', x), wire('y', y)]),
                { portBuses: portBusStateOf(new Map()) }).graph as unknown as Element;
            inactiveIn(root);
            return everything(root).filter(element => element.type.startsWith('edge'));
        };
        expect(bus(true, true)).toHaveLength(1);
        expect(bus(true, true)[0].args![WorkflowDiagramMetadata.INACTIVE]).toBe(true);
        expect(bus(true, false)).toHaveLength(1);
        expect(bus(true, false)[0].args).not.toHaveProperty(WorkflowDiagramMetadata.INACTIVE);
    });
});

/** One document as a producer writes it: a choice whose other side is not built, and an empty repetition after it. */
const WHOLE = docOf(
    [
        { id: 'wf:input:Text', kind: 'wf-input', label: 'Text', scope: 'scope:root', ports: [{ id: 'in:Text', name: 'Text', direction: 'out' }] },
        { id: 'wf:output:Result', kind: 'wf-output', label: 'Result', scope: 'scope:root', ports: [{ id: 'out:Result', name: 'Result', direction: 'in' }] },
        { ...node('shorten'), id: 'node:scope:root:shorten' },
        { ...node('praise'), id: 'unbuilt:block:1.else:praise', ports: [port('praise', 'in', 'in'), port('praise', 'out', 'out')] }
    ],
    [
        { id: 'e1', from: 'in:Text', to: 'port:node:shorten:in', scope: 'scope:root' },
        { id: 'e2', from: 'port:node:shorten:out', to: 'out:Result', scope: 'scope:root' },
        { id: 'e3', from: 'in:Text', to: 'port:praise:in', scope: 'scope:root' },
        { id: 'e4', from: 'port:praise:out', to: 'out:Result', scope: 'scope:root' }
    ],
    [
        {
            id: 'block:1', kind: 'group', parent: 'scope:root', label: 'if fast and limit > 3', titled: true, titleStyle: 'code', titleLead: 'if',
            editTitle: 'fast and limit > 3', source: { file: '/src/flow.src', line: 26, endLine: 33 }
        } as PyGraphScope,
        { id: 'block:1.then', kind: 'group', parent: 'block:1', label: 'then', accepts: true, nodes: ['node:scope:root:shorten'] } as PyGraphScope,
        {
            id: 'block:1.else', kind: 'group', parent: 'block:1', label: 'else', accepts: true, inactive: true,
            note: 'not built: the condition is true', nodes: ['unbuilt:block:1.else:praise']
        } as PyGraphScope,
        {
            id: 'block:2', kind: 'group', parent: 'scope:root', label: 'for i in range(n)', titled: true, titleStyle: 'code', titleLead: 'for',
            editTitle: 'i in range(n)', note: 'n = 3', accepts: true
        } as PyGraphScope
    ]
);

describe('a document that says all of it', () => {
    const root = transform(WHOLE);
    const at = (id: string): Element => everything(root).find(element => element.id === id)!;

    it('is drawn as its groups say', () => {
        const choice = at('scope:block:1');
        expect(choice.cssClasses).toEqual([WorkflowDiagramCss.NODE_GROUP, WorkflowDiagramCss.GROUP_TITLED, WorkflowDiagramCss.GROUP_TITLE_CODE]
            .reduce<string[]>((all, each) => all.includes(each) ? all : [...all, each], choice.cssClasses!));
        expect(choice.args).toMatchObject({
            [WorkflowDiagramMetadata.GROUP_LABEL]: 'if fast and limit > 3',
            [WorkflowDiagramMetadata.GROUP_TITLE_LEAD]: 'if',
            [WorkflowDiagramMetadata.REFERENCED_URI]: 'file:///src/flow.src',
            [WorkflowDiagramMetadata.REFERENCED_SOURCE_RANGE]: { start: { line: 25, character: 0 }, end: { line: 33, character: 0 } }
        });
        expect(choice.children!.filter(child => child.type === WorkflowDiagramTypes.NODE_GROUP).map(child => child.id))
            .toEqual(['scope:block:1.then', 'scope:block:1.else']);
        expect(at('scope:block:1.else').args![WorkflowDiagramMetadata.GROUP_NOTE]).toBe('not built: the condition is true');
        expect(at('scope:block:2').args).toMatchObject({
            [WorkflowDiagramMetadata.GROUP_TITLE_LEAD]: 'for', [WorkflowDiagramMetadata.GROUP_NOTE]: 'n = 3'
        });
        // What the platform does not know yet changes nothing.
        expect(JSON.stringify(root)).not.toMatch(/editTitle|accepts/);
    });

    it('dims the side not built, its node and its edges up to the other ends, and nothing else', () => {
        const found = inactiveIn(root);
        const praise = everything(root).find(element => element.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === 'praise')!;
        expect(found).toEqual(expect.arrayContaining([praise.id, 'scope:block:1.else', 'e3', 'e4']));
        for (const id of found.filter(each => ![praise.id, 'e3', 'e4'].includes(each))) {
            // The frame, and the points and pieces of its two edges on the two frames they cross.
            expect(id).toMatch(/praise|block:1\.else/);
        }
        for (const id of ['scope:block:1', 'scope:block:1.then', 'scope:block:2', 'e1', 'e2']) {
            expect(found).not.toContain(id);
        }
    });
});

describe('the note of a node', () => {
    it('is what its producer adds about it, a text, on the node and on a port of the diagram; no other node is drawn otherwise', () => {
        const wired = (more: Record<string, unknown>) => transform(docOf([
            node('a', more), node('b'), { ...node('out', more), kind: 'wf-output', ports: [port('out', 'in', 'in')] }
        ], [edge('a', 'b')]));
        const notes = (root: Element): unknown[] => root.children!.map(child => child.args?.[WorkflowDiagramMetadata.NODE_NOTE]).filter(note => note !== undefined);
        expect(notes(wired({ note: ' One connection of it is not drawn. ' }))).toEqual(Array(2).fill('One connection of it is not drawn.'));
        expect(wired({ note: '  ' })).toEqual(wired({}));
        expect(wired({ note: 3 })).toEqual(wired({}));
    });
});

const tempDirs: string[] = [];
afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

describe('a run', () => {
    // Two nodes of one name, one on each side of a choice, and an edge into each.
    const twins = docOf(
        [node('first'), node('answer', { id: 'built' }), { ...node('answer'), id: 'unbuilt', ports: [port('unbuilt', 'in', 'in')] }],
        [edge('first', 'answer'), { id: 'dead', from: 'port:node:first:out', to: 'port:unbuilt:in', scope: 'scope:root' }],
        [{ id: 'then', kind: 'group', nodes: ['built'] }, { id: 'else', kind: 'group', inactive: true, nodes: ['unbuilt'] }]
    );
    const view = (): GModelRoot => convertToGModelRoot(new GraphGModelSource().transform(twins) as any);
    const all = (root: any): any[] => [root, ...(root.children ?? []).flatMap(all)];
    const named = (root: any, name: string): any[] => all(root)
        .filter(element => element.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === name && String(element.type).startsWith('node'));

    it('has the instances that take part in it, one of each name', () => {
        const root = view() as any;
        expect(named(root, 'answer')).toHaveLength(2);
        expect(instanceNodesOf(root).filter((each: any) => named(root, 'answer').includes(each))).toHaveLength(1);
        const placed = instanceNodeInView(root, ['answer'], [])!.node as any;
        expect(placed.args[WorkflowDiagramMetadata.INACTIVE]).toBeUndefined();
    });

    it('marks them alone: what runs, what failed, what an edge carried, an agent’s turns', async () => {
        for (const withPath of [true, false]) {
            const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inactive-run-'));
            tempDirs.push(dir);
            const storage: any = new (WorkflowSourceModelStorage as any)();
            storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
            storage.isLiveExecutionGlowEnabled = async () => true;
            const entry = { entityInstanceName: 'answer', ...(withPath ? { entityInstancePath: ['answer'] } : {}) };
            storage.tryLoadLatestViewerOverlay = async () => ({
                runId: 'r', outDir: dir, running: true, workflowName: 'top', sourcePath: '/w/top.src', active: [entry], error: entry,
                // A record that answers to either edge.
                edges: { e: { queueId: 'e', fromEntity: 'first', outPort: 'out', toEntity: 'answer', inPort: 'in', lastToken: 'hello' } }
            });
            storage.tryLoadAgentContext = async () => ({
                agents: [{ instanceName: 'answer', fireCount: 3, contextBudget: 0, truncationStrategy: 'none', chatHistory: [] }]
            });
            storage.ensureModelSource = () => ({
                analysis: {
                    buildOverlayAstPathCandidates: () => [],
                    buildOverlaySignatureCandidates: (e: any) => [`${e.fromEntity ?? e['wf:from']}|${e.toEntity ?? e['wf:to']}`],
                    buildOverlayNodeIdentityCandidates: (args: any) => [args?.[WorkflowDiagramMetadata.ENTITY_NAME]].filter(Boolean),
                    resolveOverlayActiveEntityName: (each: any) => each.entityInstanceName,
                    normalizeWorkflowReferenceName: (value: string | undefined) => value
                }
            });
            const root = view();
            await storage.applyViewerOverlayToEdges(root, '/w/top.src', 'top', [{ sourceUri: 'file:///w/top.src', workflowName: 'top' }], ['top'], undefined, true, ['/w/top.src']);
            await storage.applyAgentContextToNodes(root, '/w/top.src', 'top');
            const [dead, live] = [true, false].map(inactive =>
                named(root, 'answer').find(each => (each.args[WorkflowDiagramMetadata.INACTIVE] === true) === inactive)!);
            for (const mark of [WorkflowDiagramMetadata.IS_EXECUTING, WorkflowDiagramMetadata.IS_ERRORED]) {
                expect(live.args[mark], `${mark}, by path: ${withPath}`).toBe(true);
                expect(dead.args[mark], `${mark}, by path: ${withPath}`).toBeUndefined();
            }
            expect(live.args[WorkflowDiagramMetadata.AGENT_FIRE_COUNT]).toBe(3);
            expect(dead.args[WorkflowDiagramMetadata.AGENT_FIRE_COUNT]).toBeUndefined();
            const edges = all(root).filter(element => String(element.type).startsWith('edge'));
            const carried = edges.filter(each => each.args?.[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN] === 'hello');
            expect(carried.length).toBeGreaterThan(0);
            expect(carried.filter(each => each.args[WorkflowDiagramMetadata.INACTIVE] === true)).toEqual([]);
            expect(edges.some(each => each.args?.[WorkflowDiagramMetadata.INACTIVE] === true)).toBe(true);
        }
    });

    it('is not offered again from a node that takes no part in it', () => {
        const root: any = view();
        root.args = { 'wf:queueTraceResumable': true };
        const provider: any = new WorkflowContextMenuItemProvider();
        provider.modelState = { sourceUri: 'file:///w/top.src', root, index: { find: (id: string) => all(root).find(each => each.id === id) } };
        for (const each of named(root, 'answer')) {
            const ids = provider.getItems([each.id], { x: 0, y: 0 }).map((item: any) => item.id);
            expect(ids.includes('dialogram.rerunFromHere')).toBe(each.args[WorkflowDiagramMetadata.INACTIVE] !== true);
            // What is about the source is offered on both.
            expect(ids).toContain('dialogram.renameEntity');
        }
    });

    it('is listed without them', () => {
        const annotated = (each: any) => ({ ...each, meta: { definitionAnnotations: [{ name: 'viewer', arguments: [] }] } });
        const document = docOf([node('first'), annotated(node('shown')), annotated(node('hidden', { inactive: true }))], [
            edge('first', 'shown'), { ...edge('first', 'shown'), id: 'unused', inactive: true }, edge('first', 'hidden')
        ]);
        const list = buildNodeList({
            spec: { family: 'viewer', title: 'Viewers', codicon: 'eye' }, families: [{ annotation: 'viewer', color: '#49a6b8' }],
            graphs: [{ path: [], workflowName: 'top', document: document as unknown as GraphDocument }],
            transform: (each: GraphDocument) => new GraphGModelSource().transform(each as unknown as PyGraphDocument).graph as any
        })!;
        expect(list.outline.children.map(row => row.label)).toEqual(['shown']);
        expect(list.outline.children[0].detachedNode!.edges.map(each => each.id)).toEqual(['first>shown']);
    });
});
