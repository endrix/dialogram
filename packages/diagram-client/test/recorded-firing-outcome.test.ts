/**
 * A firing's end from the run's record, before a window reload and after it.
 *
 * Before a reload a node takes its firing's end from the run's events (the
 * fold's outcomes, placed by the client); a reload forgets the events, and the
 * node takes it from the run's record instead, where the product reads the
 * firings that did not end well from it (`overlayFiringOutcomes`): the server
 * places each as the client places a firing's end, and the client draws it by
 * the same reading (`nodeRunState`, `FiringOutcomePostprocessor`). So a node
 * is drawn the same before a reload and after it.
 *
 * The models are made by the real transform, and the record is written to a
 * run folder and read by the server's real reader: a root node `a`, a node `i`
 * drawn open with a member `a`, a node `c` that holds `x` and is closed, a node
 * `n7` named `w`, and the unit's input port, named `a` too.
 *
 * Where the run's events and the record disagree, the events' word is drawn
 * while the window has it, whichever came first; the record's once it has
 * none. A record of an earlier run than the one the window last saw start
 * draws nothing.
 */
import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GCompartment, GEdge, GLabel, GModelRoot, GNode, GPort } from '@eclipse-glsp/server';
import { EXECUTION_OVERLAY_ACTION_KIND, WorkflowDiagramMetadata as M, recordedFiringOutcomesOf } from '@dialogram/shared';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import {
    ExecutionStatesFeedbackAction,
    ExecutionStatesFeedbackCommand,
    FiringOutcomePostprocessor,
    applyExecutionStates,
    showLiveRun,
    nodeRunState,
    setExecutionStatePainter,
    __resetExecutionStatesForTests,
    type FiringOutcomeState,
    type LiveRunState
} from '../src/execution-states';
import { GraphGModelSource } from '../../diagram-server/src/model/graph-gmodel-source';

vi.mock('vscode', () => import('../../diagram-server/test/vscode-mock'));

const tempDirs: string[] = [];

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
});

afterEach(async () => {
    __resetExecutionStatesForTests();
    RunAgentStreamActionHandler.reset();
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

const port = (id: string, name: string, direction: string) => ({ id, name, direction });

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
                { id: 'in_a', kind: 'wf-input', label: 'a', scope: 'root', ports: [port('in_a:out', 'a', 'out')] }
            ],
            edges: [],
            subgraphs: [{ id: 'root', kind: 'root', parent: null, controlNodeId: null }]
        }
    };
}

/** The transform's schema as model elements (what the server stamps is a `GNode`), each knowing the element it is in, as on the client. */
function elementOf(schema: any, parent?: any): any {
    const type = String(schema.type ?? '');
    const element: any = type.startsWith('node') ? new GNode()
        : type.startsWith('edge') ? new GEdge()
            : type.startsWith('port') ? new GPort()
                : type.startsWith('label') ? new GLabel()
                    : type.startsWith('comp') ? new GCompartment() : new GModelRoot();
    Object.assign(element, schema);
    if (parent) {
        element.parent = parent;
    }
    element.children = (schema.children ?? []).map((child: any) => elementOf(child, element));
    return element;
}

function transformed(): any {
    const root = elementOf(new GraphGModelSource({ settingsNamespace: 't', operationPrefix: 't' } as any).transform(unitDocument()).graph);
    root.args = root.args ?? {};
    return root;
}

/** Every node of a view by a readable key: `a` the root's, `i/a` the open frame's member, `boundary a`. */
function nodesOf(root: any): Record<string, any> {
    const found: Record<string, any> = {};
    const walk = (element: any, frame: string | undefined): void => {
        for (const child of element.children ?? []) {
            if (!String(child.type ?? '').startsWith('node')) {
                walk(child, frame);
                continue;
            }
            const name = child.args?.[M.ENTITY_NAME];
            const open = child.args?.[M.OPEN_NODE_KEY] !== undefined;
            const key = child.type === 'node:boundary:input' ? `boundary ${name}` : open ? `frame ${name}` : frame ? `${frame}/${name}` : String(name);
            found[key] = child;
            walk(child, open ? String(name) : frame);
        }
    };
    walk(root, undefined);
    return found;
}

/** A node's drawing: its word, and its run-state classes as the platform copies them on and the outcome's postprocessor leaves them. */
function drawing(element: any): string {
    const vnode: any = { data: { class: Object.fromEntries((element.cssClasses ?? []).map((c: string) => [c, true])) } };
    new FiringOutcomePostprocessor().decorate(vnode, element);
    const classes = Object.entries(vnode.data.class).filter(([c, on]) => on && String(c).startsWith('cal-node-')).map(([c]) => c).sort();
    return [nodeRunState(element).word ?? '-', ...classes].join(' ');
}

/** Each node of the view that is drawn with a run state, with its drawing. */
function drawn(root: any): Record<string, string> {
    return Object.fromEntries(Object.entries(nodesOf(root)).map(([k, n]) => [k, drawing(n)]).filter(([, d]) => d !== '-'));
}

/** A firing that did not end well, as the product's own record writes it (the product's words, read by its hook below). */
type End = [instance: string, status: string];

/** The product's reading of its record: its own field, `notEndedWell`, each entry's path written as the run's events write an instance. */
const readEnds = (record: Readonly<Record<string, unknown>>) => {
    const given = record.notEndedWell;
    return Array.isArray(given)
        ? given.map((e: any) => ({ instancePath: String(e.at).split('/'), status: e.how, ...(e.error !== undefined ? { error: e.error } : {}) }))
        : undefined;
};

interface Record_ {
    runId?: string;
    ends?: Array<Record<string, unknown>>;
    error?: Record<string, unknown>;
    running?: boolean;
    /** How many steps the run's queue trace has (none: no trace). */
    steps?: number;
}

/** A project whose last run of `top` wrote `record` (a running run's in the live file). */
async function project(record: Record_): Promise<{ file: string; out: string }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorded-ends-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'top.src');
    await fs.writeFile(file, '# top\n');
    const out = path.join(dir, 'wf-out');
    const runId = record.runId ?? 'r1';
    const runDir = path.join(out, runId);
    await fs.mkdir(runDir, { recursive: true });
    const overlay = {
        version: 1, runId, outDir: runDir, workflowName: 'top', sourcePath: file, edges: {},
        running: record.running === true,
        ...(record.error ? { error: record.error } : {}),
        ...(record.ends ? { notEndedWell: record.ends } : {})
    };
    if (record.running) {
        await fs.writeFile(path.join(out, 'run.wf-viewer.live.json'), JSON.stringify(overlay));
    } else {
        await fs.writeFile(path.join(runDir, 'run.wf-viewer.json'), JSON.stringify(overlay));
        if (record.steps) {
            await fs.writeFile(path.join(runDir, 'run.wf-queues.json'), JSON.stringify({ version: 1, steps: Array.from({ length: record.steps }, () => ({ queueSizes: [] })) }));
        }
        await fs.writeFile(path.join(out, 'run-log.jsonl'), JSON.stringify({ runId, workflowName: 'top', sourcePath: file, outDir: runDir, finishedAt: '2026-12-26T00:00:00Z' }) + '\n');
    }
    return { file, out };
}

const ends = (...list: End[]) => list.map(([at, how]) => ({ at, how }));

/**
 * The view as the server draws it from the record: the root view, or (`nested`)
 * the view of the workflow the root runs as its instance `m`.
 */
async function serverDraws(
    record: Record_,
    options: { nested?: boolean; hook?: ((r: Readonly<Record<string, unknown>>) => unknown) | null; root?: any; step?: number } = {}
): Promise<any> {
    const { file } = await project(record);
    const storage: any = new (await import('../../diagram-server/src/server/source-model-storage')).WorkflowSourceModelStorage();
    storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
    storage.isLiveExecutionGlowEnabled = async () => record.running === true;
    const hook = options.hook === undefined ? readEnds : options.hook;
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: () => [],
            buildOverlaySignatureCandidates: () => [],
            buildOverlayNodeIdentityCandidates: (args: any) => (typeof args?.[M.ENTITY_NAME] === 'string' ? [args[M.ENTITY_NAME]] : []),
            resolveOverlayActiveEntityName: (entry: any) => entry?.entityInstanceName,
            ...(hook ? { overlayFiringOutcomes: hook } : {})
        }
    });
    const root = options.root ?? transformed();
    const trail = options.nested
        ? [{ sourceUri: `file://${file}`, workflowName: 'top' }, { sourceUri: `file://${file}`, workflowName: 'child', workflowInstanceName: 'm' }]
        : [{ sourceUri: `file://${file}`, workflowName: 'top' }];
    await storage.applyViewerOverlayToEdges(root, file, options.nested ? 'child' : 'top', trail, ['top', 'child'], options.step, options.step === undefined ? false : undefined, [file]);
    return root;
}

/** The view as the client draws the run's events' outcomes on it, with no record: before a reload, at its plainest. */
function clientDraws(viewPath: string[], ...list: End[]): any {
    const root = transformed();
    root.args['wf:runViewPath'] = viewPath;
    const outcomes: FiringOutcomeState[] = list.map(([at, how]) => ({ instancePath: at.split('/'), status: how as 'failed' | 'stopped' }));
    applyExecutionStates(root, [], false, outcomes);
    return root;
}

/**
 * The feedback as the bridge registers it: the last one withdrawn from the
 * model shown, then the new one applied; a new model gets the one registered.
 */
function feedback() {
    let registered: { states: any[]; outcomes: FiringOutcomeState[]; liveRun?: LiveRunState } | undefined;
    const shown = {
        root: undefined as any,
        setModel(root: any) {
            shown.root = root;
            if (registered) applyExecutionStates(root, registered.states, false, registered.outcomes, registered.liveRun);
        }
    };
    setExecutionStatePainter((states, outcomes = [], liveRun) => {
        if (registered && shown.root) applyExecutionStates(shown.root, registered.states, true, registered.outcomes, registered.liveRun);
        registered = states.length > 0 || outcomes.length > 0 || liveRun ? { states: [...states], outcomes: [...outcomes], liveRun } : undefined;
        if (registered && shown.root) applyExecutionStates(shown.root, registered.states, false, registered.outcomes, registered.liveRun);
    });
    return shown;
}

function send(events: Array<Record<string, unknown>>): void {
    new RunAgentStreamActionHandler().handle({ kind: EXECUTION_OVERLAY_ACTION_KIND, sourceUri: 'file:///w/top.src', events } as never);
}

const fired = (instance: string, outcome: string) => [
    { type: 'agent.message.start', instance, fire: 0 },
    { type: 'agent.message.end', instance, fire: 0, outcome }
];

const ROOT_ENDS: End[] = [['a', 'stopped'], ['i/a', 'failed'], ['c/x', 'failed'], ['w', 'stopped'], ['n7', 'failed'], ['zz', 'failed']];

describe('a node, before a window reload and after it', () => {
    it("is drawn the same in the root view: the root node, the open frame's member, the closed node, by name and never by id", async () => {
        const before = drawn(clientDraws([], ...ROOT_ENDS));
        const after = drawn(await serverDraws({ ends: ends(...ROOT_ENDS) }));
        expect(after).toEqual({
            a: 'stopped cal-node-stopped',
            'i/a': 'failed cal-node-error',
            c: 'failed cal-node-error',
            w: 'stopped cal-node-stopped'
        });
        expect(after).toEqual(before);
    });

    it("is drawn the same in a nested view, by the view's path from the run's root", async () => {
        const list: End[] = [['m/i/a', 'failed'], ['m/c/x', 'stopped'], ['a', 'stopped'], ['n/a', 'failed']];
        const root = await serverDraws({ ends: ends(...list) }, { nested: true });
        expect(root.args['wf:runViewPath']).toEqual(['m']);
        const after = drawn(root);
        expect(after).toEqual({ 'i/a': 'failed cal-node-error', c: 'stopped cal-node-stopped' });
        expect(after).toEqual(drawn(clientDraws(['m'], ...list)));
    });

    it('says failed on a closed node that holds a failed firing and a stopped one, in either order', async () => {
        for (const list of [[['c/x', 'stopped'], ['c/x', 'failed']], [['c/x', 'failed'], ['c/x', 'stopped']]] as End[][]) {
            expect(drawn(await serverDraws({ ends: ends(...list) }))).toEqual({ c: 'failed cal-node-error' });
            expect(drawn(clientDraws([], ...list))).toEqual({ c: 'failed cal-node-error' });
        }
    });

    it('puts the mark on no boundary node and no frame', async () => {
        const nodes = nodesOf(await serverDraws({ ends: ends(['a', 'failed'], ['i', 'failed'], ['in_a', 'failed']) }));
        expect(nodes['boundary a'].args[M.RECORDED_FIRING_OUTCOME]).toBeUndefined();
        expect(nodes['frame i'].args[M.RECORDED_FIRING_OUTCOME]).toBeUndefined();
        expect(nodes['i/a'].args[M.RECORDED_FIRING_OUTCOME]).toBeUndefined();
        expect(nodes.a.args[M.RECORDED_FIRING_OUTCOME]).toBe('failed');
    });

    it('is drawn over the run state the record gives it, as a firing’s end from the events is', async () => {
        const root = await serverDraws({ ends: ends(['a', 'stopped']), error: { message: 'bad', entityInstanceName: 'a' } });
        expect(drawn(root)).toEqual({ a: 'stopped cal-node-stopped' });
    });
});

describe("where the run's events and the record disagree", () => {
    it("the events' word is drawn while the window has it, after the record's model came first", async () => {
        const view = feedback();
        view.setModel(await serverDraws({ ends: ends(['a', 'stopped']) }));
        expect(drawn(view.root)).toEqual({ a: 'stopped cal-node-stopped' });
        send([{ type: 'run.started', runId: 'r1' }, ...fired('a', 'failed')]);
        expect(drawn(view.root)).toEqual({ a: 'failed cal-node-error' });
    });

    it("the events' word is drawn while the window has it, when the record's model comes after", async () => {
        const view = feedback();
        send([{ type: 'run.started', runId: 'r1' }, ...fired('a', 'failed'), { type: 'run.finished', status: 'failed' }]);
        view.setModel(await serverDraws({ ends: ends(['a', 'stopped'], ['w', 'stopped']) }));
        // `w` has no word from the events: the record's is drawn there.
        expect(drawn(view.root)).toEqual({ a: 'failed cal-node-error', w: 'stopped cal-node-stopped' });
    });

    it("the record's once the window has none", async () => {
        const view = feedback();
        send([{ type: 'run.started', runId: 'r1' }, ...fired('a', 'failed'), { type: 'run.finished', status: 'failed' }]);
        view.setModel(await serverDraws({ ends: ends(['a', 'stopped']) }));
        RunAgentStreamActionHandler.reset();
        expect(drawn(view.root)).toEqual({ a: 'stopped cal-node-stopped' });
    });
});

describe('a new run', () => {
    it('hides an earlier run’s record from its start, and the new record draws only its own', async () => {
        const view = feedback();
        view.setModel(await serverDraws({ runId: 'r1', ends: ends(['a', 'failed']) }));
        expect(drawn(view.root)).toEqual({ a: 'failed cal-node-error' });
        send([{ type: 'run.started', runId: 'r2' }]);
        expect(view.root.args[M.LIVE_RUN]).toEqual({ runId: 'r2', active: true });
        expect(drawn(view.root)).toEqual({});
        // The new run's record while it runs, then once it ended well: nothing of the earlier run.
        view.setModel(await serverDraws({ runId: 'r2', running: true }));
        expect(drawn(view.root)).toEqual({});
        send([{ type: 'run.finished', status: 'succeeded' }]);
        view.setModel(await serverDraws({ runId: 'r2', ends: [] }));
        expect(drawn(view.root)).toEqual({});
        // A server model that still holds the earlier run's record draws none of it either.
        view.setModel(await serverDraws({ runId: 'r1', ends: ends(['a', 'failed']) }));
        expect(drawn(view.root)).toEqual({});
    });

    it('draws its own record once it has ended, and while it runs where its live record has ends', async () => {
        const view = feedback();
        send([{ type: 'run.started', runId: 'r2' }]);
        view.setModel(await serverDraws({ runId: 'r2', running: true, ends: ends(['c/x', 'failed']) }));
        expect(drawn(view.root)).toEqual({ c: 'failed cal-node-error' });
        send([{ type: 'run.finished', status: 'failed' }]);
        view.setModel(await serverDraws({ runId: 'r2', ends: ends(['c/x', 'failed']) }));
        expect(drawn(view.root)).toEqual({ c: 'failed cal-node-error' });
    });

    it('whose start gave no id hides every record while it runs, and not after', async () => {
        const view = feedback();
        view.setModel(await serverDraws({ runId: 'r1', ends: ends(['a', 'failed']) }));
        send([{ type: 'run.started' }]);
        expect(drawn(view.root)).toEqual({});
        send([{ type: 'run.finished', status: 'failed' }]);
        expect(view.root.args[M.LIVE_RUN]).toEqual({ active: false });
        expect(drawn(view.root)).toEqual({ a: 'failed cal-node-error' });
    });

    it("is no longer going once the run driver says how the run's process ended", async () => {
        const view = feedback();
        view.setModel(await serverDraws({ runId: 'r1', ends: ends(['a', 'failed']) }));
        send([{ type: 'run.started' }, { type: 'run.process.ended', status: 'stopped' }]);
        expect(drawn(view.root)).toEqual({ a: 'failed cal-node-error' });
    });

    it('takes its mark off the root with its feedback', async () => {
        const root = await serverDraws({ runId: 'r1', ends: ends(['a', 'failed']) });
        applyExecutionStates(root, [], false, [], { runId: 'r2', active: true });
        expect(drawn(root)).toEqual({});
        applyExecutionStates(root, [], true, [], { runId: 'r2', active: true });
        expect(root.args[M.LIVE_RUN]).toBeUndefined();
        expect(drawn(root)).toEqual({ a: 'failed cal-node-error' });
    });
});

describe("the product's reading of the record", () => {
    const error = { message: 'bad', entityInstanceName: 'a' };
    /** The same record, read by a product that reads it: the end is drawn (the control of each row below). */
    const read = async (record: Record_) => drawn(await serverDraws(record));

    it('that throws gives no end, and the record draws what it drew before', async () => {
        expect(await read({ ends: ends(['c/x', 'failed']), error })).toEqual({ a: 'failed cal-node-error', c: 'failed cal-node-error' });
        const root = await serverDraws({ ends: ends(['c/x', 'failed']), error }, { hook: () => { throw new Error('unreadable'); } });
        expect(drawn(root)).toEqual({ a: 'failed cal-node-error' });
    });

    it('drops an entry of a status the platform does not know, an empty path, a path of no text, an error that is not text', async () => {
        const root = await serverDraws({}, {
            hook: () => [
                { instancePath: ['a'], status: 'paused' },
                { instancePath: ['a'], status: 'toString' },
                { instancePath: [], status: 'failed' },
                { instancePath: ['a', ''], status: 'failed' },
                { instancePath: 'a', status: 'failed' },
                { instancePath: ['a'], status: 'failed', error: 7 },
                null,
                { instancePath: ['w'], status: 'stopped', error: 'Interrupted' }
            ]
        });
        expect(drawn(root)).toEqual({ w: 'stopped cal-node-stopped' });
    });

    it('that is not a list gives no end', async () => {
        expect(drawn(await serverDraws({ error }, { hook: () => [{ instancePath: ['c', 'x'], status: 'stopped' }] })))
            .toEqual({ a: 'failed cal-node-error', c: 'stopped cal-node-stopped' });
        for (const answer of [undefined, null, 'a', { instancePath: ['a'], status: 'failed' }]) {
            expect(drawn(await serverDraws({ error }, { hook: () => answer }))).toEqual({ a: 'failed cal-node-error' });
        }
    });

    it('of an older record without the list gives what it gave before: the node its error names', async () => {
        expect(await read({ ends: ends(['w', 'stopped']), error })).toEqual({ a: 'failed cal-node-error', w: 'stopped cal-node-stopped' });
        const root = await serverDraws({ error });
        expect(drawn(root)).toEqual({ a: 'failed cal-node-error' });
        expect(nodesOf(root).a.args[M.RECORDED_FIRING_OUTCOME]).toBeUndefined();
    });

    it('of a run that ended well gives none', async () => {
        expect(await read({ ends: ends(['a', 'stopped']) })).toEqual({ a: 'stopped cal-node-stopped' });
        expect(drawn(await serverDraws({ ends: [] }))).toEqual({});
    });

    it('is absent where the product gives none: the record draws what it drew before', async () => {
        expect(await read({ ends: ends(['c/x', 'failed']), error })).toEqual({ a: 'failed cal-node-error', c: 'failed cal-node-error' });
        const root = await serverDraws({ ends: ends(['c/x', 'failed']), error }, { hook: null });
        expect(drawn(root)).toEqual({ a: 'failed cal-node-error' });
    });

    it('is given the record as the runtime wrote it, every field', async () => {
        const seen: unknown[] = [];
        await serverDraws({ ends: ends(['a', 'failed']), error }, { hook: r => { seen.push(r); return []; } });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ runId: 'r1', workflowName: 'top', notEndedWell: [{ at: 'a', how: 'failed' }], error });
    });
});

describe("the record's mark, read again", () => {
    it("is not drawn at an earlier step of the run's queue trace, where no firing had ended yet; at its last step it is", async () => {
        const record = { ends: ends(['a', 'failed']), steps: 3 };
        expect(drawn(await serverDraws(record, { step: 0 }))).toEqual({});
        expect(drawn(await serverDraws(record, { step: 2 }))).toEqual({ a: 'failed cal-node-error' });
    });

    it('is taken off a node the next record does not give it, or when there is no record', async () => {
        const root = await serverDraws({ ends: ends(['a', 'failed']) });
        await serverDraws({ ends: ends(['w', 'stopped']) }, { root });
        expect(drawn(root)).toEqual({ w: 'stopped cal-node-stopped' });
        const storage: any = new (await import('../../diagram-server/src/server/source-model-storage')).WorkflowSourceModelStorage();
        storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
        storage.isLiveExecutionGlowEnabled = async () => false;
        storage.ensureModelSource = () => undefined;
        const nowhere = path.join(os.tmpdir(), 'recorded-ends-none', 'top.src');
        await storage.applyViewerOverlayToEdges(root, nowhere, 'top', [{ sourceUri: `file://${nowhere}`, workflowName: 'top' }], ['top'], undefined, false, [nowhere]);
        expect(drawn(root)).toEqual({});
    });
});

describe('the parts on their own', () => {
    const answer = (given: unknown) => recordedFiringOutcomesOf({ overlayFiringOutcomes: () => given as never } as never, {});

    it("keeps a product's entry of the shape, its error with it", () => {
        expect(answer([{ instancePath: ['c', 'x'], status: 'failed', error: 'bad' }, { instancePath: ['a'], status: 'stopped' }]))
            .toEqual([{ instancePath: ['c', 'x'], status: 'failed', error: 'bad' }, { instancePath: ['a'], status: 'stopped' }]);
    });

    it('reads one entry that is not in a list as no answer', () => {
        expect(answer({ instancePath: ['a'], status: 'failed' })).toEqual([]);
    });

    it('drops an entry with an empty path, or of a status it does not know, and keeps the rest', () => {
        expect(answer([
            { instancePath: [], status: 'failed' },
            { instancePath: ['a'], status: 'paused' },
            { instancePath: ['b'], status: 'stopped' }
        ])).toEqual([{ instancePath: ['b'], status: 'stopped' }]);
    });

    it('gives a painter handed in late the live run already known', () => {
        showLiveRun({ runId: 'r2', active: true });
        const painter = vi.fn();
        setExecutionStatePainter(painter);
        expect(painter).toHaveBeenCalledWith([], [], { runId: 'r2', active: true });
    });

    it('puts the live run the feedback carries on the root, by the command the feedback dispatcher runs', () => {
        const root = transformed();
        const command = new ExecutionStatesFeedbackCommand(ExecutionStatesFeedbackAction.create([], false, [], { runId: 'r2', active: true }));
        command.execute({ root } as never);
        expect(root.args[M.LIVE_RUN]).toEqual({ runId: 'r2', active: true });
    });
});

/**
 * A failed node says why: the error's line, in its title, the same before a
 * reload (the end event's `error`) and after it (the record's entry's). The
 * line goes with the end that is drawn, and a stopped node says no reason.
 */
describe('a failed node says why', () => {
    /** Each node of the view that says a reason, with it. */
    const reasons = (root: any): Record<string, string> => Object.fromEntries(
        Object.entries(nodesOf(root)).map(([k, n]) => [k, nodeRunState(n).error]).filter(([, e]) => e !== undefined) as Array<[string, string]>
    );
    const endsWithErrors = (...list: Array<[string, string, string?]>) => list.map(([at, how, error]) => ({ at, how, ...(error !== undefined ? { error } : {}) }));
    const endedWith = (instance: string, outcome: string, error?: string) => [
        { type: 'agent.message.start', instance, fire: 0 },
        { type: 'agent.message.end', instance, fire: 0, outcome, ...(error !== undefined ? { error } : {}) }
    ];
    /** The view as it is drawn while the window has the run's events. */
    const live = (...events: Array<Record<string, unknown>>) => {
        const view = feedback();
        const root = transformed();
        root.args['wf:runViewPath'] = [];
        view.setModel(root);
        send([{ type: 'run.started', runId: 'r1' }, ...events, { type: 'run.finished', status: 'failed' }]);
        return view.root;
    };

    it('the same line before a reload and after it: the root node and the closed node that holds the firing', async () => {
        const before = reasons(live(...endedWith('a', 'failed', 'bad input\nTraceback'), ...endedWith('c/x', 'failed', 'no reply')));
        RunAgentStreamActionHandler.reset();
        __resetExecutionStatesForTests();
        const after = reasons(await serverDraws({ runId: 'r1', ends: endsWithErrors(['a', 'failed', 'bad input\nTraceback'], ['c/x', 'failed', 'no reply']) }));
        expect(after).toEqual({ a: 'bad input', c: 'no reply' });
        expect(after).toEqual(before);
    });

    it('in a nested view, by its path from the run’s root', async () => {
        const root = await serverDraws({ ends: endsWithErrors(['m/i/a', 'failed', 'bad'], ['a', 'failed', 'not this view']) }, { nested: true });
        expect(reasons(root)).toEqual({ 'i/a': 'bad' });
    });

    it('says no reason for a stopped firing, from the events or the record', async () => {
        expect(reasons(live(...endedWith('a', 'stopped', 'interrupted'), ...endedWith('w', 'failed', 'bad')))).toEqual({ w: 'bad' });
        RunAgentStreamActionHandler.reset();
        __resetExecutionStatesForTests();
        expect(reasons(await serverDraws({ ends: endsWithErrors(['a', 'stopped', 'interrupted'], ['w', 'failed', 'bad']) }))).toEqual({ w: 'bad' });
    });

    it('says the reason of the end that is drawn: none of the record where the events gave the word without one', async () => {
        const view = feedback();
        view.setModel(await serverDraws({ runId: 'r1', ends: endsWithErrors(['a', 'failed', 'from the record'], ['w', 'failed', 'only in the record']) }));
        expect(reasons(view.root)).toEqual({ a: 'from the record', w: 'only in the record' });
        send([{ type: 'run.started', runId: 'r1' }, ...endedWith('a', 'failed')]);
        expect(reasons(view.root)).toEqual({ w: 'only in the record' });
    });

    it('says none of an earlier run’s record once a new run starts', async () => {
        const view = feedback();
        view.setModel(await serverDraws({ runId: 'r1', ends: endsWithErrors(['a', 'failed', 'bad']) }));
        expect(reasons(view.root)).toEqual({ a: 'bad' });
        send([{ type: 'run.started', runId: 'r2' }]);
        expect(reasons(view.root)).toEqual({});
    });

    it('says the failed firing’s reason on a closed node that holds a failed one and a stopped one, in either order', async () => {
        for (const list of [[['c/x', 'stopped', 'k'], ['c/x', 'failed', 'bad']], [['c/x', 'failed', 'bad'], ['c/x', 'stopped', 'k']]] as Array<Array<[string, string, string]>>) {
            expect(reasons(await serverDraws({ ends: endsWithErrors(...list) }))).toEqual({ c: 'bad' });
        }
        expect(reasons(live(...endedWith('c/x', 'stopped', 'k'), ...endedWith('c/y', 'failed', 'bad')))).toEqual({ c: 'bad' });
    });

    it('is taken off at the next reading', async () => {
        const storageRoot = await serverDraws({ runId: 'r1', ends: endsWithErrors(['a', 'failed', 'bad']) });
        expect(nodesOf(storageRoot).a.args[M.RECORDED_FIRING_ERROR]).toBe('bad');
        const again = await serverDraws({ runId: 'r2' }, { root: storageRoot });
        expect(nodesOf(again).a.args[M.RECORDED_FIRING_ERROR]).toBeUndefined();
    });

    it('is the line as a terminal leaves it: its first line with text, without escapes, overwritten at a carriage return', async () => {
        const said = async (error: string) => reasons(await serverDraws({ ends: endsWithErrors(['a', 'failed', error]) })).a;
        expect(await said('\u001b[31mbad input\u001b[0m\r\nmore')).toBe('bad input');
        expect(await said('10%\r50%\rError: no reply')).toBe('Error: no reply');
        expect(await said('\n  \n  second line ')).toBe('second line');
        expect(await said('a\u202eb')).toBe('ab');
        expect(await said('\u001b[0m')).toBeUndefined();
    });

    it('is cut to 160 characters, the last one an ellipsis', async () => {
        const long = 'é'.repeat(100) + '😀'.repeat(100);
        const said = reasons(await serverDraws({ ends: endsWithErrors(['a', 'failed', long]) })).a;
        expect([...said]).toHaveLength(160);
        expect(said.endsWith('…')).toBe(true);
        expect(said.startsWith('é'.repeat(100) + '😀')).toBe(true);
        const fits = 'x'.repeat(160);
        expect(reasons(await serverDraws({ ends: endsWithErrors(['a', 'failed', fits]) })).a).toBe(fits);
    });
});
