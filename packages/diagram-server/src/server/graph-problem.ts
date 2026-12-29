/**
 * Finding and saying what of a producer's graph cannot be drawn
 * (`GraphProblem`, shared `graph-problem.ts`).
 *
 * Each of these used to end at an empty canvas, or at a connection missing
 * from it, with no word: the load failed on its way, after the producer had
 * answered and before a model was sent.
 */
import type { GraphDiagnostic, GraphDocument, GraphProblem, GraphProblemPart } from '@dialogram/shared';

/** What a load throws where the graph it was given cannot be drawn. */
export class GraphNotDrawn extends Error {
    constructor(readonly problem: GraphProblem) {
        super(problem.detail);
        this.name = 'GraphNotDrawn';
    }
}

/** What a product says of a problem; nothing for the platform's words. */
export type GraphProblemWords = (problem: GraphProblem) => string | undefined;

/** The codes of the diagnostics a problem is published with. */
export const GRAPH_NOT_DRAWN = 'graph_not_drawn';
export const CONNECTION_NOT_DRAWN = 'connection_not_drawn';

type Raw = Record<string, unknown>;
type Element = { id: string; type?: string; children?: Element[]; sourceId?: string; targetId?: string };

const record = (value: unknown): Raw | undefined =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : undefined;
const records = (value: unknown): Raw[] => Array.isArray(value) ? value.map(record).filter((each): each is Raw => each !== undefined) : [];
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/** Every element of a producer's graph, in the order nodes with their ports, connections, groups. */
function partsOf(doc: Pick<GraphDocument, 'graph'>): GraphProblemPart[] {
    const graph = record(doc.graph) ?? {};
    const part = (kind: GraphProblemPart['kind'], raw: Raw, name: unknown, more: Partial<GraphProblemPart> = {}): GraphProblemPart => {
        const said = text(name);
        return { kind, id: String(raw.id ?? ''), ...(said ? { name: said } : {}), ...more };
    };
    const parts: GraphProblemPart[] = [];
    for (const node of records(graph.nodes)) {
        parts.push(part('node', node, node.label));
        const owner = text(node.label) ?? text(node.id);
        for (const port of records(node.ports)) {
            parts.push(part('port', port, port.name, {
                ...(owner ? { node: owner } : {}),
                ...(port.direction === 'in' || port.direction === 'out' ? { direction: port.direction } : {})
            }));
        }
    }
    parts.push(...records(graph.edges).map(edge => part('connection', edge, undefined)));
    parts.push(...records(graph.subgraphs).map(group => part('group', group, group.label)));
    return parts;
}

const KIND_OF_TYPE: ReadonlyArray<[string, GraphProblemPart['kind']]> = [['edge', 'connection'], ['port', 'port']];

/**
 * The two elements of the model that have one id, as the producer gave them;
 * undefined for a model whose ids are each its own. The client and the
 * model's index refuse such a model whole.
 */
export function sameIdProblem(root: Element, doc: Pick<GraphDocument, 'graph'>, file: string): GraphProblem | undefined {
    const seen = new Map<string, Element>();
    const visit = (element: Element): [Element, Element] | undefined => {
        const before = seen.get(element.id);
        if (before) {
            return [before, element];
        }
        seen.set(element.id, element);
        for (const child of element.children ?? []) {
            const found = visit(child);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    const clash = visit(root);
    if (!clash) {
        return undefined;
    }
    // The producer's own two, where it gave one id twice: a model's id is
    // made of names, and says less.
    const byId = new Map<string, GraphProblemPart[]>();
    for (const part of partsOf(doc)) {
        const same = byId.get(part.id);
        if (same) {
            same.push(part);
        } else {
            byId.set(part.id, [part]);
        }
    }
    const given = [...byId.values()].find(same => same.length > 1);
    if (given) {
        const named = given.slice(0, 2).map(part => part.kind === 'port'
            ? `${part.direction === 'in' ? 'input' : part.direction === 'out' ? 'output' : 'port'} ${part.name ?? '?'} of ${part.node ?? '?'}`
            : `${part.kind} ${part.name ?? ''}`.trim());
        return { kind: 'same-id', file, parts: given.slice(0, 2), detail: `id ${given[0].id} is given twice: ${named.join(', ')}` };
    }
    const id = clash[1].id;
    return {
        kind: 'same-id',
        file,
        parts: clash.map(({ type }) => ({ kind: KIND_OF_TYPE.find(([start]) => type?.startsWith(start))?.[1] ?? 'node', id })),
        detail: `the model has two elements of the id ${id} (${clash.map(({ type }) => type ?? '?').join(', ')})`
    };
}

/** The first part of a producer's graph that is missing or of another type. */
function unreadablePart(doc: Pick<GraphDocument, 'graph'>): string | undefined {
    const graph = record(doc.graph);
    if (!graph) {
        return 'graph is not an object';
    }
    for (const list of ['nodes', 'edges'] as const) {
        const items = graph[list];
        if (!Array.isArray(items)) {
            return `graph.${list} is not a list`;
        }
        for (const [at, item] of items.entries()) {
            const where = `graph.${list}[${at}]`;
            const raw = record(item);
            if (!raw) {
                return `${where} is not an object`;
            }
            const texts = list === 'nodes' ? ['id', 'label'] : ['from', 'to'];
            const wrong = texts.find(key => typeof raw[key] !== 'string');
            if (wrong) {
                return `${where}.${wrong} is not text`;
            }
            if (list === 'nodes') {
                if (!Array.isArray(raw.ports)) {
                    return `${where}.ports is not a list`;
                }
                const port = raw.ports.findIndex(each => typeof record(each)?.id !== 'string' || typeof record(each)?.name !== 'string');
                if (port >= 0) {
                    return `${where}.ports[${port}] has no id or no name`;
                }
            }
        }
    }
    return undefined;
}

/** What the failure of a load that had a graph, or none, was. */
export function problemOf(error: unknown, doc: Pick<GraphDocument, 'graph'> | undefined, file: string): GraphProblem {
    if (error instanceof GraphNotDrawn) {
        return error.problem;
    }
    const said = error instanceof Error ? error.message : String(error);
    if (!doc) {
        return { kind: 'no-graph', file, parts: [], detail: said };
    }
    const part = unreadablePart(doc);
    return { kind: part ? 'unreadable' : 'failed', file, parts: [], detail: part ?? said };
}

/** The connections of the producer whose end is no element of the model: the client leaves them out. */
export function looseConnections(root: Element, doc: Pick<GraphDocument, 'graph'>, file: string): GraphProblem[] {
    const ids = new Set<string>();
    const edges: Element[] = [];
    const visit = (element: Element): void => {
        ids.add(element.id);
        if (element.type?.startsWith('edge')) {
            edges.push(element);
        }
        element.children?.forEach(visit);
    };
    visit(root);
    const loose = edges.filter(edge => !ids.has(edge.sourceId ?? '') || !ids.has(edge.targetId ?? ''));
    if (loose.length === 0) {
        return [];
    }
    const given = new Map(records(record(doc.graph)?.edges).map(edge => [String(edge.id ?? ''), edge]));
    const parts = new Map(partsOf(doc).filter(part => part.kind !== 'connection').map(part => [part.id, part]));
    return loose.flatMap(edge => {
        const raw = given.get(edge.id);
        // One the platform made of others (a bundle's, a piece of one cut at a frame) is not the producer's to mend.
        if (!raw) {
            return [];
        }
        const missing = [[edge.sourceId, raw.from], [edge.targetId, raw.to]].filter(([id]) => !ids.has(id as string)).map(([, end]) => String(end));
        const there = [raw.from, raw.to].filter(end => !missing.includes(String(end))).flatMap(end => parts.get(String(end)) ?? []);
        return [{
            kind: 'loose-connection' as const,
            file,
            parts: [{ kind: 'connection' as const, id: edge.id }, ...there],
            detail: `connection ${edge.id}: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not in the graph`
        }];
    });
}

const TO_DO = 'This comes from the program that reads the file. Update it, or report it with the text in Problems.';

function plainWords({ kind, parts }: GraphProblem): string {
    const [first, second] = parts;
    const quoted = (part: GraphProblemPart | undefined): string => part?.name ? `'${part.name}'` : '';
    switch (kind) {
        case 'same-id': {
            const what = !first || !second || first.kind !== second.kind ? 'Two parts of this graph'
                : first.kind === 'port' && first.node && first.node === second.node ? `Two ports of '${first.node}'`
                    : first.kind === 'node' && first.name && first.name === second.name ? `Two nodes named ${quoted(first)}`
                        : first.kind === 'node' && first.name && second.name ? `The nodes ${quoted(first)} and ${quoted(second)}`
                            : `Two ${first.kind}s`;
            return `${what} have the same id. The graph cannot be drawn. ${TO_DO}`;
        }
        case 'unreadable':
            return `A part of this graph cannot be read. The graph cannot be drawn. ${TO_DO}`;
        case 'failed':
            return 'This graph could not be drawn. Open the file again. If that does not help, report it with the text in Problems.';
        case 'no-graph':
            return 'This file gave no graph to draw. Open it again. If that does not help, the reason is in Problems.';
        case 'loose-connection': {
            const node = second?.kind === 'port' ? second.node : second?.name;
            return `A connection${node ? ` of '${node}'` : ''} is not drawn: ${second ? 'its other end is' : 'its ends are'} not in the graph. The detail is in Problems.`;
        }
    }
}

/** The sentence a person reads: the product's where it has one, else the platform's. */
export function wordsOf(problem: GraphProblem, product?: GraphProblemWords): string {
    try {
        const said: unknown = product?.(problem);
        if (typeof said === 'string' && said.trim() !== '') {
            return said.trim();
        }
    } catch (error) {
        console.warn('[dialogram] the product\'s graphProblem failed, and the platform\'s words are shown:', error);
    }
    return plainWords(problem);
}

/** A problem as the host's list of problems shows it: the sentence, then the ids. */
export function problemDiagnostic(problem: GraphProblem, words: string): GraphDiagnostic {
    return {
        severity: problem.kind === 'loose-connection' ? 'warning' : 'error',
        message: `${words}\n${problem.detail}`,
        code: problem.kind === 'loose-connection' ? CONNECTION_NOT_DRAWN : GRAPH_NOT_DRAWN,
        startLine: 1,
        startColumn: 1
    };
}

/**
 * The document of a graph that cannot be drawn: no node, and the error, which
 * the client shows on its card. A failed build like any other
 * (`stale-graph.ts`): a graph that was drawn before is kept.
 */
export function notDrawnDocument(doc: GraphDocument | undefined, problem: GraphProblem, words: string): GraphDocument {
    const id = text(record(doc?.graph)?.id) ?? 'graph';
    return {
        version: doc?.version ?? '1',
        // Not `partial`: nothing of it is drawn, and the message says so.
        failed: true,
        errors: [{ message: words, file: problem.file, detail: problem.detail }],
        diagnostics: [...(Array.isArray(doc?.diagnostics) ? doc!.diagnostics! : []), problemDiagnostic(problem, words)],
        // Nothing is drawn, so nothing can be edited.
        graph: { id, nodes: [], edges: [], subgraphs: [], meta: { readOnly: true } }
    };
}
