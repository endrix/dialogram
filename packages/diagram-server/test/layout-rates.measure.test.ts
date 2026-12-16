/**
 * The measurement behind `LAYOUT_RATES` (`src/server/layout-cost.ts`): how
 * long elkjs and the shipped ELK server take for graphs of each preset, next
 * to what the estimate reads off them.
 *
 * It is no test of the suite: it runs for half an hour, and only when asked,
 *
 *     DIALOGRAM_MEASURE_LAYOUT=/tmp/rates.jsonl npx vitest run test/layout-rates.measure.test.ts
 *
 * and writes one JSON line a graph: its family, its nodes and edges, the
 * preset the platform chose, the cost the estimate reads, and the
 * milliseconds on each engine. The rates are a least-squares fit of those
 * lines, preset by preset (`scripts/fit-layout-rates.mjs`).
 * `fixtures/layout-rates/measured.jsonl` holds these lines for the engines the
 * platform ships (the rates in the code were fitted to the same graphs on an
 * earlier ELK, see `LAYOUT_RATES`): measure again when either engine moves.
 * `DIALOGRAM_MEASURE_PRESETS=untangled` measures the graphs of one preset
 * alone.
 *
 * A graph is a dataflow network of `nodes` nodes, each reading `fanIn` earlier
 * ones on average, no further back than `reach`: a short reach gives a long
 * narrow graph of short edges, a long one a graph whose edges skip most of
 * its layers. `shuffled` declares the nodes in another order than the flow,
 * as a netlist does. Each is a document graph, laid out by the platform's own
 * engine up to the call of ELK, so it carries the options, ports and sizes a
 * product's diagram does.
 *
 * With `DIALOGRAM_MEASURE_DOCUMENTS=<folder>` as well, it measures the graph
 * documents of that folder instead (`*.json`, as a producer exports them) and
 * writes the estimate beside the time taken: the check of the rates on graphs
 * they were not fitted to (`fixtures/layout-rates/checked.jsonl`).
 */
import 'reflect-metadata';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import ElkConstructor from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { layoutOnServer } from '../src/server/elk-server/elk-server-client';
import { ElkServerProcess } from '../src/server/elk-server/elk-server-process';
import { elkGraphSize } from '../src/server/elk-server/switching-elk';
import { UNTANGLED_ELK_OPTIONS } from '../src/operations/layout-tuned-handler';
import { GraphGModelSource } from '../src/model/graph-gmodel-source';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { estimateElkLayout } from '../src/server/layout-cost';
import { javaMajor } from './java-version';

const OUT = process.env.DIALOGRAM_MEASURE_LAYOUT;
const DOCUMENTS = process.env.DIALOGRAM_MEASURE_DOCUMENTS;
const JAR = path.resolve(__dirname, '../resources/elk-server/elk-server-0.4.0-all.jar');
/** An engine that took this long on a family is not asked for a larger graph of it. */
/** `DIALOGRAM_MEASURE_PRESETS=untangled,fast`: the presets to measure, when not all of them. */
const PRESETS = process.env.DIALOGRAM_MEASURE_PRESETS?.split(',').filter(Boolean);
const GIVE_UP_MS = Number(process.env.DIALOGRAM_MEASURE_GIVE_UP_MS ?? 150_000);

interface Shape {
    nodes: number;
    fanIn: number;
    reach: number;
    shuffled: boolean;
}

/** A small deterministic generator (mulberry32). */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A graph document of this shape. */
export function documentOf(shape: Shape, seed: number = 1): unknown {
    const next = random(seed);
    const sources: number[][] = [];
    for (let node = 0; node < shape.nodes; node++) {
        const wanted = Math.min(node, Math.floor(shape.fanIn) + (next() < shape.fanIn - Math.floor(shape.fanIn) ? 1 : 0));
        const read = new Set<number>();
        for (let tries = 0; read.size < wanted && tries < wanted * 4; tries++) {
            read.add(node - 1 - Math.floor(next() * Math.min(node, shape.reach)));
        }
        sources.push([...read]);
    }
    const declared = sources.map((_, node) => node);
    if (shape.shuffled) {
        for (let at = declared.length - 1; at > 0; at--) {
            const other = Math.floor(next() * (at + 1));
            [declared[at], declared[other]] = [declared[other], declared[at]];
        }
    }
    const id = (node: number): string => `node:scope:root:n${node}`;
    const nodes = declared.map(node => ({
        id: id(node),
        kind: 'instance',
        label: `n${node}`,
        type: 'unit',
        scope: 'scope:root',
        meta: {},
        ports: [
            ...sources[node].map((_, at) => ({ direction: 'in', id: `port:${id(node)}:in:${at}`, name: `i${at}`, role: 'data' })),
            { direction: 'out', id: `port:${id(node)}:out`, name: 'o', role: 'data' }
        ]
    }));
    const edges = declared.flatMap(node =>
        sources[node].map((source, at) => ({
            id: `edge:${source}->${node}:${at}`,
            from: `port:${id(source)}:out`,
            fromNode: id(source),
            to: `port:${id(node)}:in:${at}`,
            toNode: id(node),
            scope: 'scope:root',
            meta: {}
        }))
    );
    return {
        version: '1.0',
        graph: {
            id: 'wf:measure',
            meta: {},
            nodes,
            edges,
            subgraphs: [
                { id: 'scope:root', kind: 'root', parent: null, controlNodeId: null, children: [], nodes: nodes.map(node => node.id), edges: edges.map(edge => edge.id) }
            ]
        }
    };
}

/** The ELK graph the platform's layout engine asks a layout of, for a graph document. */
export async function elkInputOf(document: unknown): Promise<ElkNode> {
    const root: any = convertToGModelRoot(new GraphGModelSource().transform(document as any) as any);
    const byId = new Map<string, any>();
    const index = (element: any): void => {
        byId.set(element.id, element);
        (element.children ?? []).forEach(index);
    };
    index(root);
    const modelState: any = { root, index: { get: (id: string) => byId.get(id), findByClass: (id: string) => byId.get(id) } };
    let captured: ElkNode | undefined;
    const capturing = {
        layout: (graph: ElkNode) => {
            captured = JSON.parse(JSON.stringify(graph));
            return Promise.reject(new Error('captured'));
        },
        terminateWorker: () => undefined
    };
    const engine = new WorkflowElkLayoutEngine(() => capturing as any, new DefaultElementFilter(), new WorkflowLayoutConfigurator(), modelState);
    await Promise.resolve(engine.layout()).catch(() => undefined);
    if (!captured) {
        throw new Error('the engine asked no layout of ELK');
    }
    return captured;
}

const copy = (graph: ElkNode): ElkNode => JSON.parse(JSON.stringify(graph));

async function timed(run: () => Promise<unknown>): Promise<number> {
    const started = performance.now();
    await run();
    return Math.round(performance.now() - started);
}

/** The shapes measured, smallest first within a family so that a family is dropped once it is too slow. */
function shapes(): Array<Shape & { family: string }> {
    const sizes = [30, 60, 100, 150, 200, 300, 450, 700, 1000, 1300, 2000, 3500, 6000, 10000];
    const families: Array<{ family: string; fanIn: number; reach: (nodes: number) => number; shuffled: boolean }> = [
        { family: 'local', fanIn: 1.6, reach: () => 3, shuffled: false },
        { family: 'near', fanIn: 2.3, reach: () => 20, shuffled: false },
        { family: 'near-shuffled', fanIn: 2.3, reach: () => 20, shuffled: true },
        { family: 'mid', fanIn: 2.3, reach: nodes => Math.max(20, Math.round(nodes / 8)), shuffled: true },
        { family: 'far', fanIn: 2.3, reach: nodes => nodes, shuffled: false },
        { family: 'far-shuffled', fanIn: 2.6, reach: nodes => nodes, shuffled: true }
    ];
    return families.flatMap(family =>
        sizes.map(nodes => ({ family: family.family, nodes, fanIn: family.fanIn, reach: family.reach(nodes), shuffled: family.shuffled }))
    );
}

describe.skipIf(!OUT || !DOCUMENTS)('the estimate, on the graph documents of a folder', () => {
    it('is set beside the time each engine takes', async () => {
        const java = javaMajor() >= 17 && existsSync(JAR);
        const server = java ? new ElkServerProcess({ jar: JAR, javaOpts: '-Xmx4g' }) : undefined;
        const port = await server?.ensureStarted();
        writeFileSync(OUT!, '');
        try {
            const warm = await elkInputOf(documentOf({ nodes: 300, fanIn: 2.3, reach: 20, shuffled: false }));
            if (port !== undefined) {
                await layoutOnServer(port, copy(warm), 120_000);
                await layoutOnServer(port, copy(warm), 120_000);
            }
            await new (ElkConstructor as any)({ algorithms: ['layered'] }).layout(copy(warm));
            for (const file of readdirSync(DOCUMENTS!).filter(name => name.endsWith('.json')).sort()) {
                const input = await elkInputOf(JSON.parse(readFileSync(path.join(DOCUMENTS!, file), 'utf8')));
                const size = elkGraphSize(input);
                const estimate = estimateElkLayout(input);
                const serverMs = port === undefined ? undefined : await timed(() => layoutOnServer(port, copy(input), GIVE_UP_MS)).catch(() => undefined);
                const elkjs = new (ElkConstructor as any)({ algorithms: ['layered'] });
                const elkjsMs = await timed(() => elkjs.layout(copy(input))).catch(() => undefined);
                const line = { file, nodes: size.nodes, edges: size.edges, preset: estimate.preset, passNodes: estimate.nodes, cost: estimate.cost, elkjsMs, elkjsEstimate: estimate.elkjsMs, serverMs, serverEstimate: estimate.serverMs };
                appendFileSync(OUT!, `${JSON.stringify(line)}\n`);
                // eslint-disable-next-line no-console
                console.log(JSON.stringify(line));
            }
        } finally {
            server?.dispose();
        }
        expect(existsSync(OUT!)).toBe(true);
    }, 3 * 3600_000);
});

describe.skipIf(!OUT || !!DOCUMENTS)('the pace of elkjs and of the ELK server, preset by preset', () => {
    it('is measured', async () => {
        const java = javaMajor() >= 17 && existsSync(JAR);
        const server = java ? new ElkServerProcess({ jar: JAR, javaOpts: '-Xmx4g' }) : undefined;
        const port = await server?.ensureStarted();
        writeFileSync(OUT!, '');
        const gaveUp = { elkjs: new Set<string>(), server: new Set<string>() };
        try {
            // The JVM compiles what it runs often: one layout first, so the first line is no outlier.
            const warm = await elkInputOf(documentOf({ nodes: 300, fanIn: 2.3, reach: 20, shuffled: false }));
            if (port !== undefined) {
                await layoutOnServer(port, copy(warm), 120_000);
                await layoutOnServer(port, copy(warm), 120_000);
            }
            await new (ElkConstructor as any)({ algorithms: ['layered'] }).layout(copy(warm));
            const inputs = async function* (): AsyncGenerator<{ shape: Shape & { family: string }; input: ElkNode }> {
                for (const shape of shapes()) {
                    const input = await elkInputOf(documentOf(shape));
                    yield { shape, input };
                    // A graph of the default preset is also laid out as Untangled
                    // and Free Ports lay it out: their options over the preset.
                    if (estimateElkLayout(input).preset === 'default') {
                        yield { shape, input: { ...input, layoutOptions: { ...input.layoutOptions, ...UNTANGLED_ELK_OPTIONS } } };
                    }
                }
            };
            for await (const { shape, input } of inputs()) {
                const size = elkGraphSize(input);
                const estimate = estimateElkLayout(input);
                if (PRESETS && !PRESETS.includes(estimate.preset)) {
                    continue;
                }
                const key = `${shape.family} ${estimate.preset}`;
                let elkjsMs: number | undefined;
                let serverMs: number | undefined;
                if (port !== undefined && !gaveUp.server.has(key)) {
                    serverMs = await timed(() => layoutOnServer(port, copy(input), GIVE_UP_MS * 2)).catch(() => undefined);
                    if (serverMs === undefined || serverMs > GIVE_UP_MS) {
                        gaveUp.server.add(key);
                    }
                }
                if (!gaveUp.elkjs.has(key)) {
                    const elkjs = new (ElkConstructor as any)({ algorithms: ['layered'] });
                    elkjsMs = await timed(() => elkjs.layout(copy(input))).catch(() => undefined);
                    if (elkjsMs === undefined || elkjsMs > GIVE_UP_MS) {
                        gaveUp.elkjs.add(key);
                    }
                }
                const line = { ...shape, edges: size.edges, elkNodes: size.nodes, preset: estimate.preset, passNodes: estimate.nodes, cost: estimate.cost, elkjsMs, serverMs };
                appendFileSync(OUT!, `${JSON.stringify(line)}\n`);
                // eslint-disable-next-line no-console
                console.log(JSON.stringify(line));
            }
        } finally {
            server?.dispose();
        }
        expect(existsSync(OUT!)).toBe(true);
    }, 3 * 3600_000);
});
