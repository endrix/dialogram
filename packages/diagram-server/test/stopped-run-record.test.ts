/**
 * A run's record, drawn on the nodes of a view: where each mark goes, and how
 * the node its error names is drawn.
 *
 * Where: an active instance and an error with an instance path from the run's
 * root are placed on the one node of the view that is that instance, or the
 * member of an open node's frame that is it, or the closed node that holds
 * it; never on another node of the same name (a node of the root named like a
 * member of an open frame, a boundary node named like its port). An error or
 * an active instance with no path is matched by name among the view's own
 * nodes only. The models here are made by the real transform, and the record
 * is read from its files by the real reader.
 *
 * How: failed, as always, or stopped where the product says the run's stop
 * interrupted that firing (`GraphSourceAnalysis.overlayErrorStatus`, given the
 * error as the record wrote it, every field). A product that says nothing of
 * it draws every such node failed, as before.
 *
 * The record also gives the client the view's instance path from the run's
 * root (`wf:runViewPath`), and takes it off when there is no record.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GCompartment, GEdge, GLabel, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata as M, instanceNodeInView } from '@dialogram/shared';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { GraphGModelSource } from '../src/model/graph-gmodel-source';

const tempDirs: string[] = [];
afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

const port = (id: string, name: string, direction: string) => ({ id, name, direction });

/**
 * A unit as a producer sends it: a node `a`; a node `i` drawn open, holding a
 * member `a`; a node `c` that holds `x` and is closed; an if whose branch holds
 * `t`; a node whose id is not its name (`n7`, named `w`); a node drawn
 * `Clause` that stands for the instance `u1` (`meta.instanceName`); and the
 * unit's own input port, named `a` too.
 */
function unitDocument(): any {
    return {
        version: '1.1',
        graph: {
            id: 'root',
            nodes: [
                { id: 'a', kind: 'task', label: 'a', scope: 'root', ports: [port('a:x', 'x', 'in')] },
                { id: 'i', kind: 'task', label: 'i', scope: 'root', ports: [port('i:x', 'x', 'in')],
                    meta: { inner: { open: true, nodes: [{ id: 'a', kind: 'task', label: 'a', ports: [port('ia:x', 'x', 'in')] }], edges: [] } } },
                { id: 'c', kind: 'task', label: 'c', scope: 'root', ports: [port('c:x', 'x', 'in')],
                    meta: { inner: { nodes: [{ id: 'x', kind: 'task', label: 'x', ports: [port('cx:x', 'x', 'in')] }], edges: [] } } },
                { id: 'n7', kind: 'task', label: 'w', scope: 'root', ports: [port('n7:x', 'x', 'in')] },
                { id: 'u', kind: 'task', label: 'Clause', scope: 'root', ports: [port('u:x', 'x', 'in')], meta: { instanceName: 'u1' } },
                { id: 'if1', kind: 'if', label: 'if1', scope: 'root', ports: [] },
                { id: 't', kind: 'task', label: 't', scope: 'then1', ports: [port('t:x', 'x', 'in')] },
                { id: 'in_a', kind: 'wf-input', label: 'a', scope: 'root', ports: [port('in_a:out', 'a', 'out')] }
            ],
            edges: [],
            subgraphs: [
                { id: 'root', kind: 'root', parent: null, controlNodeId: null },
                { id: 'then1', kind: 'if-then', parent: 'root', controlNodeId: 'if1' }
            ]
        }
    };
}

/** The transform's schema as model elements, each of its type's class (what the server stamps is a `GNode`). */
function elementOf(schema: any): any {
    const type = String(schema.type ?? '');
    const element: any = type.startsWith('node') ? new GNode()
        : type.startsWith('edge') ? new GEdge()
            : type.startsWith('port') ? new GPort()
                : type.startsWith('label') ? new GLabel()
                    : type.startsWith('comp') ? new GCompartment() : new GModelRoot();
    return Object.assign(element, schema, { children: (schema.children ?? []).map(elementOf) });
}

function transformed(): any {
    return elementOf(new GraphGModelSource({ settingsNamespace: 't', operationPrefix: 't' } as any).transform(unitDocument()).graph);
}

/** Every node of the model by a readable key: `a` the root's, `i/a` the open frame's member, `boundary a`. */
function nodesOf(root: any): Record<string, any> {
    const found: Record<string, any> = {};
    const walk = (element: any, frame: string | undefined): void => {
        for (const child of element.children ?? []) {
            if (!String(child.type ?? '').startsWith('node')) {
                walk(child, frame);
                continue;
            }
            const name = child.args?.[M.ENTITY_NAME];
            const key = child.type === 'node:boundary:input' ? `boundary ${name}`
                : child.args?.[M.OPEN_NODE_KEY] !== undefined ? `frame ${name}`
                    : frame ? `${frame}/${name}` : String(name ?? child.id);
            found[key] = child;
            walk(child, child.args?.[M.OPEN_NODE_KEY] !== undefined ? String(name) : frame);
        }
    };
    walk(root, undefined);
    return found;
}

const marks = (node: any): string => [
    ...(node.cssClasses ?? []).filter((c: string) => c.startsWith('cal-node-') && c !== 'cal-node-graph-error'),
    ...Object.keys(node.args ?? {}).filter(k => k.startsWith('cal:is') && node.args[k] === true)
].sort().join(' ');

describe("the shared placement of an instance in a view, on a model made by the transform", () => {
    const root = transformed();
    const nodes = nodesOf(root);
    const at = (pathFromRoot: string[], view: string[] = []) => instanceNodeInView(root, pathFromRoot, view);

    it('has the nodes the test names', () => {
        expect(Object.keys(nodes).sort()).toEqual(['Clause', 'a', 'boundary a', 'c', 'frame i', 'i/a', 'if1', 'scope:then1', 't', 'w'].sort());
    });

    it('places a root instance on the root node of that name, not on a member or a boundary node of the same name', () => {
        expect(at(['a'])?.node).toBe(nodes.a);
    });

    it('places a member of an open node on that member', () => {
        expect(at(['i', 'a'])).toEqual({ node: nodes['i/a'], within: [] });
    });

    it('places an instance inside a closed node on that node, with what lies inside it on the way', () => {
        expect(at(['c', 'x'])).toEqual({ node: nodes.c, within: ['x'] });
    });

    it('finds a member of a branch of an if, which is of the same instance', () => {
        expect(at(['t'])?.node).toBe(nodes.t);
    });

    it('matches by the name, never by the id', () => {
        expect(at(['w'])?.node).toBe(nodes.w);
        expect(at(['n7'])).toBeUndefined();
    });

    it('matches the name a node navigates as, where the producer gives one besides its label', () => {
        expect(at(['u1'])?.node).toBe(nodes.Clause);
        expect(at(['Clause'])).toBeUndefined();
    });

    it('places nothing on an open frame, nothing for an unknown name, nothing for an instance not under the view', () => {
        expect(at(['i'])).toBeUndefined();
        expect(at(['i', 'z'])).toBeUndefined();
        expect(at(['zz'])).toBeUndefined();
        expect(at(['a'], ['m'])).toBeUndefined();
    });

    it("places by the view's path from the run's root, in a nested view", () => {
        expect(at(['m', 'a'], ['m'])?.node).toBe(nodes.a);
        expect(at(['m', 'i', 'a'], ['m'])?.node).toBe(nodes['i/a']);
    });
});

interface Recorded {
    error?: Record<string, unknown>;
    active?: Array<Record<string, unknown>>;
}

/** A project whose last run of `top` recorded `recorded` (its `active` read from the live file of a run still going). */
async function project(recorded: Recorded): Promise<{ file: string; out: string }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-record-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.src');
    await fs.writeFile(file, '# top\n');
    const out = path.join(dir, 'wf-out');
    const runDir = path.join(out, 'r1');
    const overlay = { version: 1, runId: 'r1', outDir: runDir, workflowName: 'top', sourcePath: file, edges: {} };
    await fs.mkdir(runDir, { recursive: true });
    if (recorded.active) {
        await fs.writeFile(path.join(out, 'run.wf-viewer.live.json'), JSON.stringify({ ...overlay, running: true, active: recorded.active }));
    } else {
        await fs.writeFile(path.join(runDir, 'run.wf-viewer.json'), JSON.stringify({ ...overlay, running: false, ...(recorded.error ? { error: recorded.error } : {}) }));
        await fs.writeFile(path.join(out, 'run-log.jsonl'), JSON.stringify({ runId: 'r1', workflowName: 'top', sourcePath: file, outDir: runDir, finishedAt: '2026-12-26T00:00:00Z' }) + '\n');
    }
    return { file, out };
}

async function draw(
    recorded: Recorded,
    statusOf?: (error: Readonly<Record<string, unknown>>) => 'failed' | 'stopped' | undefined,
    root: any = transformed()
) {
    const { file, out } = await project(recorded);
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
    storage.isLiveExecutionGlowEnabled = async () => recorded.active !== undefined;
    const seen: unknown[] = [];
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: () => [],
            buildOverlaySignatureCandidates: () => [],
            buildOverlayNodeIdentityCandidates: (args: any) => (typeof args?.[M.ENTITY_NAME] === 'string' ? [args[M.ENTITY_NAME]] : []),
            resolveOverlayActiveEntityName: (entry: any) => entry?.entityInstanceName,
            ...(statusOf ? { overlayErrorStatus: (e: Readonly<Record<string, unknown>>) => { seen.push(e); return statusOf(e); } } : {})
        }
    });
    root.args = root.args ?? {};
    await storage.applyViewerOverlayToEdges(root, file, 'top', [{ sourceUri: `file://${file}`, workflowName: 'top' }], ['top'], undefined, false, [file]);
    return { root, nodes: nodesOf(root), seen, out };
}

/** The marks of every node that has one. */
const marked = (nodes: Record<string, any>) =>
    Object.fromEntries(Object.entries(nodes).map(([k, n]) => [k, marks(n)]).filter(([, m]) => m !== ''));

/** What a stopped run's record says of its error, in the words of a run driver; every field the product reads is kept. */
const STOPPED = { message: 'Interrupted', entityInstanceName: 'a', byRequest: true, detail: { at: 3 } };

describe("the record's marks, placed", () => {
    it('an error with a path on the member of the open frame, not on the root node of the same name', async () => {
        const { nodes } = await draw({ error: { message: 'bad', entityInstanceName: 'a', entityInstancePath: ['i', 'a'] } });
        expect(marked(nodes)).toEqual({ 'i/a': 'cal-node-error cal:isErrored' });
    });

    it('an error with a path inside a closed node on that node, with what lies inside it', async () => {
        const { nodes } = await draw({ error: { message: 'bad', entityInstanceName: 'x', entityInstancePath: ['c', 'x'] } });
        expect(marked(nodes)).toEqual({ c: 'cal-node-error cal:isErrored' });
        expect(nodes.c.args['wf:errorWithin']).toEqual(['x']);
    });

    it('an error with no path on the root node of that name, not on a member, nor on a boundary node of the same name', async () => {
        const { nodes } = await draw({ error: { message: 'bad', entityInstanceName: 'a' } });
        expect(marked(nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
    });

    it('an active instance with a path on the member of the open frame only', async () => {
        const { nodes } = await draw({ active: [{ entityInstanceName: 'a', entityInstancePath: ['i', 'a'] }] });
        expect(marked(nodes)).toEqual({ 'i/a': 'cal-node-active cal:isExecuting' });
    });

    it('an active instance with no path on the root node of that name only', async () => {
        const { nodes } = await draw({ active: [{ entityInstanceName: 'a' }] });
        expect(marked(nodes)).toEqual({ a: 'cal-node-active cal:isExecuting' });
    });
});

describe("the node a run's recorded error names", () => {
    it('is failed where the product says nothing of the error, a stopped run included: as before', async () => {
        const { nodes } = await draw({ error: STOPPED });
        expect(marked(nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
    });

    it('is stopped where the product reads the error as a stop, given the error as the record wrote it, every field', async () => {
        const { nodes, seen } = await draw({ error: STOPPED }, e => (e.byRequest === true ? 'stopped' : 'failed'));
        expect(marked(nodes)).toEqual({ a: 'cal-node-stopped cal:isStopped' });
        expect(seen).toEqual([STOPPED]);
    });

    it('is failed where the product reads it as a failure, or gives no answer it knows', async () => {
        const failure = { message: 'bad', entityInstanceName: 'a' };
        expect(marked((await draw({ error: failure }, () => 'failed')).nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
        expect(marked((await draw({ error: failure }, () => undefined)).nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
        expect(marked((await draw({ error: failure }, () => 'paused' as never)).nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
    });

    it("is failed where the product's reading throws", async () => {
        const { nodes } = await draw({ error: STOPPED }, () => { throw new Error('unreadable'); });
        expect(marked(nodes)).toEqual({ a: 'cal-node-error cal:isErrored' });
    });

    it('clears a stopped mark left from the last reading of the record', async () => {
        const root = transformed();
        const a = nodesOf(root).a;
        a.args[M.IS_STOPPED] = true;
        a.cssClasses = [...(a.cssClasses ?? []), 'cal-node-stopped'];
        const { nodes } = await draw({ error: { message: 'bad', entityInstanceName: 'c' } }, undefined, root);
        expect(marked(nodes)).toEqual({ c: 'cal-node-error cal:isErrored' });
    });
});

describe("the view's path from the run's root", () => {
    it('is on the root while there is a record, for the client to place a firing in the view', async () => {
        const { root } = await draw({ error: STOPPED });
        expect(root.args['wf:runViewPath']).toEqual([]);
    });

    it('is taken off the root when the record is gone', async () => {
        const { root, out } = await draw({ error: STOPPED });
        await fs.rm(out, { recursive: true, force: true });
        const storage: any = new (WorkflowSourceModelStorage as any)();
        storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
        storage.isLiveExecutionGlowEnabled = async () => false;
        storage.ensureModelSource = () => undefined;
        const file = path.join(path.dirname(out), 'top.src');
        await storage.applyViewerOverlayToEdges(root, file, 'top', [{ sourceUri: `file://${file}`, workflowName: 'top' }], ['top'], undefined, false, [file]);
        expect(root.args['wf:runViewPath']).toBeUndefined();
    });
});
