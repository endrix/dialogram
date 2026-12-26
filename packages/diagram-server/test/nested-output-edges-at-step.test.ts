/**
 * A nested workflow's edges into its output boundary, at a step of the trace.
 *
 * A runtime may give a nested workflow's output port no queue of its own: the
 * firing inside that makes a token puts it on the parent's queue. The trace
 * then holds no queue for those edges, and the canvas drew
 * the run's final token on them at every step: at the first step, before the
 * nested workflow had run at all, its output edges were drawn as carried. Such
 * an edge now shows what its parent's queues out of that port had been given
 * at the step, or nothing, and no queue size; where that port is in turn wired
 * to the parent's own output boundary, what the grandparent's had.
 *
 * The records are those of a real run of such a runtime: `top` runs `a`, then
 * the nested `i`, whose `b` feeds `deep` (nested in `i`, with `d`) and `e`;
 * `deep`'s output goes to `i`'s `Out`, then to `c`; `e`'s to `i`'s `Note`,
 * then to `top`'s `Note`. The trace's steps are the root's own firings in the
 * order they ended: `a`, then `c` (its input was put on its queue by `d`,
 * inside), then `i`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { GEdge, GModelRoot } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';
import { outputEdgesAtStep } from '../src/server/overlay-scope';

const tempDirs: string[] = [];
afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

type Ends = { fromEntity?: string; outPort: string; toEntity?: string; inPort: string };
const ends = (queueId: string): Ends => {
    const [from, to] = queueId.split('-->');
    const [fromEntity, outPort] = from.split('.');
    const [toEntity, inPort] = to.split('.');
    return {
        ...(fromEntity !== 'WF' ? { fromEntity } : {}),
        outPort,
        ...(toEntity !== 'WF' ? { toEntity } : {}),
        inPort
    };
};

/** The run's final records (`run.wf-viewer.json`'s edges), as the runtime wrote them. */
const EDGES: Record<string, unknown> = {};
for (const [queueId, instancePath, lastToken] of [
    ['WF.In-->a.In', [], 'hello'],
    ['a.Out-->i.In', [], 'hello a'],
    ['i.Out-->c.In', [], 'hello a b d'],
    ['c.Out-->WF.Out', [], 'hello a b d c'],
    ['i.Note-->WF.Note', [], 'hello a b e'],
    ['WF.In-->b.In', ['i'], 'hello a'],
    ['b.Out-->deep.In', ['i'], 'hello a b'],
    ['b.Out-->e.In', ['i'], 'hello a b'],
    ['deep.Out-->WF.Out', ['i'], 'hello a b d'],
    ['e.Out-->WF.Note', ['i'], 'hello a b e'],
    ['WF.In-->d.In', ['i', 'deep'], 'hello a b'],
    ['d.Out-->WF.Out', ['i', 'deep'], 'hello a b d']
] as Array<[string, string[], string]>) {
    const key = `queue:${[...instancePath, queueId].join('/')}`;
    EDGES[key] = { queueId, ...ends(queueId), ...(instancePath.length > 0 ? { instancePath } : {}), lastToken };
}

/** A queue of a step: its size, and its last token where one had come. */
const queue = (queueId: string, scope: string, instancePath: string[], size: number, lastToken?: string) => ({
    scope, queueId, ...ends(queueId), size,
    ...(lastToken !== undefined ? { lastToken } : {}),
    ...(instancePath.length > 0 ? { instancePath } : {})
});

/** The trace's steps, as the runtime wrote them: no queue for a nested workflow's output port. */
const STEPS = [
    { step: 1, actorInstanceName: 'a', queueSizes: [
        queue('WF.In-->a.In', 'top', [], 0, 'hello'), queue('a.Out-->i.In', 'top', [], 1, 'hello a'),
        queue('i.Out-->c.In', 'top', [], 0), queue('c.Out-->WF.Out', 'top', [], 0), queue('i.Note-->WF.Note', 'top', [], 0),
        queue('WF.In-->b.In', 'inner', ['i'], 0), queue('b.Out-->deep.In', 'inner', ['i'], 0), queue('b.Out-->e.In', 'inner', ['i'], 0),
        queue('WF.In-->d.In', 'deep_part', ['i', 'deep'], 0)
    ] },
    { step: 2, actorInstanceName: 'c', queueSizes: [
        queue('WF.In-->a.In', 'top', [], 0, 'hello'), queue('a.Out-->i.In', 'top', [], 0, 'hello a'),
        queue('i.Out-->c.In', 'top', [], 0, 'hello a b d'), queue('c.Out-->WF.Out', 'top', [], 1, 'hello a b d c'),
        queue('i.Note-->WF.Note', 'top', [], 1, 'hello a b e'),
        queue('WF.In-->b.In', 'inner', ['i'], 0, 'hello a'), queue('b.Out-->deep.In', 'inner', ['i'], 0, 'hello a b'),
        queue('b.Out-->e.In', 'inner', ['i'], 0, 'hello a b'), queue('WF.In-->d.In', 'deep_part', ['i', 'deep'], 0, 'hello a b')
    ] }
];

/** The same run as an earlier version of the runtime traced it: the nested output ports' own queues, at step 1. */
const EARLIER_STEP = {
    step: 1, actorInstanceName: 'a', queueSizes: [
        ...STEPS[0].queueSizes,
        queue('deep.Out-->WF.Out', 'inner', ['i'], 0), queue('e.Out-->WF.Note', 'inner', ['i'], 0),
        queue('d.Out-->WF.Out', 'deep_part', ['i', 'deep'], 0)
    ]
};

/** The signatures of a record or an edge: a missing end is the boundary, as the sidecar's analysis reads it. */
const signature = (from: unknown, outPort: unknown, to: unknown, inPort: unknown): string[] =>
    typeof outPort === 'string' && typeof inPort === 'string'
        ? [`${typeof from === 'string' && from !== '' ? from : 'WF'}|${outPort}|${typeof to === 'string' && to !== '' ? to : 'WF'}|${inPort}`]
        : [];

const CRUMBS = {
    top: { sourceUri: 'file:///w/flow.py', workflowName: 'top' },
    i: { sourceUri: 'file:///w/flow.py', workflowName: 'inner', workflowInstanceName: 'i' },
    deep: { sourceUri: 'file:///w/flow.py', workflowName: 'deep_part', workflowInstanceName: 'deep' }
};

/** A view's edges, drawn as the diagram draws them: a boundary end is `WF`. */
function view(queueIds: string[]): { root: GModelRoot; edge: Record<string, GEdge> } {
    const root = new GModelRoot();
    root.id = 'root';
    const edge: Record<string, GEdge> = {};
    root.children = queueIds.map(queueId => {
        const e = new GEdge();
        e.id = queueId;
        const { fromEntity, outPort, toEntity, inPort } = ends(queueId);
        e.args = { 'wf:from': fromEntity ?? 'WF', 'wf:outPort': outPort, 'wf:to': toEntity ?? 'WF', 'wf:inPort': inPort };
        edge[queueId] = e;
        return e;
    });
    return { root, edge };
}

const INNER = ['WF.In-->b.In', 'b.Out-->deep.In', 'b.Out-->e.In', 'deep.Out-->WF.Out', 'e.Out-->WF.Note'];
const DEEP = ['WF.In-->d.In', 'd.Out-->WF.Out'];

/** The view at the end of `trail` at trace step `step` (0-based; none: the last), with the trace `steps` (none: no trace). */
async function apply(trail: Array<(typeof CRUMBS)[keyof typeof CRUMBS]>, queueIds: string[], step: number | undefined, steps: unknown[] = STEPS, stepOfRun?: string, records: Record<string, unknown> = EDGES) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nested-output-edges-'));
    tempDirs.push(dir);
    if (steps.length > 0) {
        await fs.writeFile(path.join(dir, 'run.wf-queues.json'), JSON.stringify({ version: 1, steps }));
    }
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'wfLang', operationPrefix: 'wfpy' };
    storage.isLiveExecutionGlowEnabled = async () => true;
    storage.tryLoadLatestViewerOverlay = async () => ({
        runId: 'r', outDir: dir, running: false, active: [], edges: records, sourcePath: '/w/flow.py', workflowName: 'top'
    });
    storage.ensureModelSource = () => ({
        analysis: {
            buildOverlayAstPathCandidates: () => [],
            buildOverlaySignatureCandidates: (e: any) => signature(e.fromEntity, e.outPort, e.toEntity, e.inPort),
            buildOverlayNodeIdentityCandidates: () => [],
            resolveOverlayActiveEntityName: () => undefined
        }
    });
    const drawn = view(queueIds);
    const applied = await storage.applyViewerOverlayToEdges(
        drawn.root, '/w/flow.py', trail[trail.length - 1].workflowName, trail, ['top', 'inner', 'deep_part'], step, true, ['/w/flow.py'],
        undefined, undefined, stepOfRun
    );
    return { ...drawn, applied };
}

const token = (edge: GEdge) => (edge.args as any)?.[WorkflowDiagramMetadata.VIEWER_LAST_TOKEN];
const size = (edge: GEdge) => (edge.args as any)?.[WorkflowDiagramMetadata.QUEUE_SIZE];

describe('a nested workflow\'s output edges at a step of a trace that gives them no queue', () => {
    it('carry nothing at a step before the nested workflow ran', async () => {
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0);
        expect(token(edge['deep.Out-->WF.Out'])).toBeUndefined();
        expect(token(edge['e.Out-->WF.Note'])).toBeUndefined();
        // Its edges that have a queue, as before.
        expect(token(edge['b.Out-->e.In'])).toBeUndefined();
        expect(size(edge['b.Out-->e.In'])).toBe(0);
    });

    it('carry what the parent\'s queue out of the port was given, once it was, and show no queue size', async () => {
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 1);
        expect(token(edge['deep.Out-->WF.Out'])).toBe('hello a b d');
        expect(token(edge['e.Out-->WF.Note'])).toBe('hello a b e');
        expect(size(edge['deep.Out-->WF.Out'])).toBeUndefined();
        expect(size(edge['e.Out-->WF.Note'])).toBeUndefined();
    });

    it('in a workflow nested in a nested one, read the grandparent\'s queue through the parent\'s output edge', async () => {
        const early = await apply([CRUMBS.top, CRUMBS.i, CRUMBS.deep], DEEP, 0);
        expect(token(early.edge['d.Out-->WF.Out'])).toBeUndefined();
        expect(size(early.edge['d.Out-->WF.Out'])).toBeUndefined();
        const later = await apply([CRUMBS.top, CRUMBS.i, CRUMBS.deep], DEEP, 1);
        expect(token(later.edge['d.Out-->WF.Out'])).toBe('hello a b d');
        expect(token(later.edge['WF.In-->d.In'])).toBe('hello a b');
        expect(size(later.edge['WF.In-->d.In'])).toBe(0);
    });

    it('in a workflow nested in a nested one, read the grandparent\'s queue at a step before the run\'s last too', async () => {
        const steps = [...STEPS, { ...STEPS[1], step: 3 }];
        const { edge } = await apply([CRUMBS.top, CRUMBS.i, CRUMBS.deep], DEEP, 1, steps);
        expect(token(edge['d.Out-->WF.Out'])).toBe('hello a b d');
        expect(size(edge['d.Out-->WF.Out'])).toBeUndefined();
    });

    it('give the node list each row\'s instance\'s token at the step, as the canvas', async () => {
        const { applied } = await apply([CRUMBS.top], ['a.Out-->i.In'], 0);
        const args = { 'wf:from': 'deep', 'wf:outPort': 'Out', 'wf:to': 'WF', 'wf:inPort': 'Out' };
        expect(applied.tokenOf(args, ['i'])).toBeUndefined();
        const later = await apply([CRUMBS.top], ['a.Out-->i.In'], 1);
        expect(later.applied.tokenOf(args, ['i'])).toEqual({ token: 'hello a b d' });
    });

    it('of a run with no trace, carry the run\'s final token', async () => {
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, undefined, []);
        expect(token(edge['deep.Out-->WF.Out'])).toBe('hello a b d');
        expect(size(edge['deep.Out-->WF.Out'])).toBeUndefined();
    });

    it('of a trace that gives them a queue, are read from it as before', async () => {
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0, [EARLIER_STEP]);
        expect(token(edge['deep.Out-->WF.Out'])).toBeUndefined();
        expect(size(edge['deep.Out-->WF.Out'])).toBe(0);
    });

    it('of a trace that gives them a queue, are read from it at a step before its last too', async () => {
        const held = { ...EARLIER_STEP, queueSizes: EARLIER_STEP.queueSizes.map(q => q.queueId === 'deep.Out-->WF.Out' ? { ...q, size: 1, lastToken: 'held' } : q) };
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0, [held, STEPS[1]]);
        expect(token(edge['deep.Out-->WF.Out'])).toBe('held');
        expect(size(edge['deep.Out-->WF.Out'])).toBe(1);
    });
});

/**
 * A navigation keeps the step the reader was at (the step of the run the
 * view it leaves showed). The view it opens is drawn at that step when it
 * shows the same run, and at its last step when it shows another: a step of
 * one run's trace says nothing of another's.
 */
/**
 * An output of a nested workflow its parent wires nowhere: the parent has no
 * queue out of that port, and no record of an edge from it. Nothing says when
 * a token passed the nested workflow's edge into that output: at a step it
 * shows no token and no size; at the run's last step, the run's final token.
 */
describe('a nested workflow\'s output the parent does not read', () => {
    const unread = (): { edges: Record<string, unknown>; steps: typeof STEPS } => {
        const edges = Object.fromEntries(Object.entries(EDGES).filter(([key]) => !key.endsWith('i.Out-->c.In')));
        const steps = STEPS.map(step => ({ ...step, queueSizes: step.queueSizes.filter(q => q.queueId !== 'i.Out-->c.In') }));
        return { edges, steps };
    };

    it('carries nothing at a step before the run\'s last, and shows no size', async () => {
        const { edges, steps } = unread();
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0, steps, undefined, edges);
        expect(token(edge['deep.Out-->WF.Out'])).toBeUndefined();
        expect(size(edge['deep.Out-->WF.Out'])).toBeUndefined();
        // The output the parent reads, as before.
        expect(token(edge['e.Out-->WF.Note'])).toBeUndefined();
    });

    it('carries the run\'s final token at its last step', async () => {
        const { edges, steps } = unread();
        const { edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 1, steps, undefined, edges);
        expect(token(edge['deep.Out-->WF.Out'])).toBe('hello a b d');
        expect(size(edge['deep.Out-->WF.Out'])).toBeUndefined();
        expect(token(edge['e.Out-->WF.Note'])).toBe('hello a b e');
    });
});

describe('a step kept by a navigation', () => {
    it('is the step drawn when the view shows the run it was a step of', async () => {
        const { edge, applied } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0, STEPS, 'r');
        expect(applied).toBeDefined();
        expect(token(edge['b.Out-->e.In'])).toBeUndefined();
        expect(size(edge['b.Out-->e.In'])).toBe(0);
    });

    it('is not the step drawn when the view shows another run: its last step is', async () => {
        const { root, edge } = await apply([CRUMBS.top, CRUMBS.i], INNER, 0, STEPS, 'another run');
        expect(token(edge['b.Out-->e.In'])).toBe('hello a b');
        expect((root.args as any)['wf:queueTraceStep']).toBe(1);
    });

    it('kept while a new run takes the view is that run\'s last step at every depth, as the run\'s refreshes ask', async () => {
        // The reader is at step 0 of run `r0` inside the nested views; the run `r` starts and its records are shown.
        for (const [trail, queueIds] of [[[CRUMBS.top], ['a.Out-->i.In']], [[CRUMBS.top, CRUMBS.i], INNER], [[CRUMBS.top, CRUMBS.i, CRUMBS.deep], DEEP]] as const) {
            const kept = await apply([...trail], [...queueIds], 0, STEPS, 'r0');
            expect((kept.root.args as any)['wf:queueTraceStep'], `${trail.length} deep, the step kept`).toBe(1);
            // The run's own refreshes ask for no step: the same.
            const refreshed = await apply([...trail], [...queueIds], undefined, STEPS);
            expect((refreshed.root.args as any)['wf:queueTraceStep'], `${trail.length} deep, a refresh`).toBe(1);
        }
    });

    it('in a view with nothing at that step, draws that step\'s nothing', async () => {
        const { root, edge } = await apply([CRUMBS.top, CRUMBS.i, CRUMBS.deep], DEEP, 0, STEPS, 'r');
        expect((root.args as any)['wf:queueTraceStep']).toBe(0);
        for (const queueId of DEEP) {
            expect(token(edge[queueId]), queueId).toBeUndefined();
        }
    });
});

describe('outputEdgesAtStep', () => {
    const queues = STEPS[1].queueSizes;

    it('lists none for the root, nor for a run that says no instance', () => {
        expect(outputEdgesAtStep(EDGES as any, queues, [], true, false)).toEqual([]);
        expect(outputEdgesAtStep(EDGES as any, queues, ['i'], false, false)).toEqual([]);
    });

    it('lists an edge whose way up the records do not say with nothing passed, but at the run\'s last step', () => {
        const edges = { ...EDGES } as Record<string, any>;
        delete edges['queue:i/deep.Out-->WF.Out'];
        const atAStep = outputEdgesAtStep(edges, STEPS[0].queueSizes, ['i', 'deep'], true, false);
        expect(atAStep.map(entry => [entry.record.queueId, entry.passed])).toEqual([['d.Out-->WF.Out', undefined]]);
        // At the run's last step every token has passed: the final record, as with no trace.
        expect(outputEdgesAtStep(edges, queues, ['i', 'deep'], true, true)).toEqual([]);
    });

    it('takes the token of whichever of the parent\'s queues out of the port had one, where it fans out', () => {
        const fanned = [...queues, queue('i.Out-->x.In', 'top', [], 1)];
        const listed = outputEdgesAtStep(EDGES as any, fanned, ['i'], true, false);
        expect(listed.map(entry => [entry.record.inPort, entry.passed])).toEqual([
            ['Out', { token: 'hello a b d' }],
            ['Note', { token: 'hello a b e' }]
        ]);
    });
});
