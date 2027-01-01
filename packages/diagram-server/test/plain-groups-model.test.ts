/**
 * The model of a document that gives none of a group's newer fields (`titled`,
 * `titleStyle`, `titleLead`, `note`, `inactive`, `source`, `meta`): the one
 * recorded in `fixtures/plain-groups-model.json` before there were any, element
 * for element. Groups nested and named by their id, a list, a pinned group, a
 * column, the start of a flow, edges that cross frames, end at one and loop on
 * one, and the arms of an if.
 *
 * A change that is meant to change this model writes the record again: run this
 * file with `RECORD_PLAIN_GROUPS=1`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GraphGModelSource, type PyGraphDocument } from '../src/model/graph-gmodel-source';

const RECORD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/plain-groups-model.json');

const node = (name: string, scope: string, more: Record<string, unknown> = {}) => ({
    id: `node:${name}`, kind: 'actor', label: name, type: `T_${name}`, scope,
    ports: [
        { id: `port:node:${name}:in`, name: 'in', direction: 'in' as const, type: 'text' },
        { id: `port:node:${name}:out`, name: 'out', direction: 'out' as const, type: 'text' }
    ],
    ...more
});
const edge = (id: string, from: string, to: string, more: Record<string, unknown> = {}) => ({
    id, from: from.includes(':') ? from : `port:node:${from}:out`, to: to.includes(':') ? to : `port:node:${to}:in`, scope: 'scope:root', ...more
});

const DOCUMENT = {
    version: '1',
    graph: {
        id: 'plain',
        meta: { file: '/src/plain.src' },
        nodes: [
            { id: 'wf:in:Text', kind: 'wf-input', label: 'Text', scope: 'scope:root', ports: [{ id: 'wf:in:Text:p', name: 'Text', direction: 'out' as const }] },
            { id: 'wf:out:Result', kind: 'wf-output', label: 'Result', scope: 'scope:root', ports: [{ id: 'wf:out:Result:p', name: 'Result', direction: 'in' as const }] },
            node('a', 'scope:root', { meta: { source: { line: 4 } } }),
            node('b', 'scope:outer', { meta: { diagnostics: [{ severity: 'error', message: 'no such port' }], errorMessage: ' cannot be read ' } }),
            node('c', 'scope:inner', { meta: { diagnostics: [{ severity: 'warning', message: 'not drawn whole' }] } }),
            node('d', 'scope:inner'),
            node('s1', 'scope:steps'),
            node('s2', 'scope:steps'),
            { id: 'node:check', kind: 'if', label: 'check', type: 'x > 0', scope: 'scope:root', ports: [] },
            node('yes', 'scope:then'),
            node('no', 'scope:else')
        ],
        edges: [
            edge('e1', 'wf:in:Text:p', 'a'), edge('e2', 'a', 'b'), edge('e3', 'b', 'c'), edge('e4', 'a', 'd'), edge('e5', 'c', 'd', { scope: 'scope:inner' }),
            edge('e6', 'd', 'wf:out:Result:p'), edge('e7', 'a', 'd', { meta: { isErrored: true, errorMessage: 'two producers' } }),
            edge('e8', 'scope:steps', 'scope:outer'), edge('e9', 's1', 's2'), edge('e10', 'scope:inner', 'c'), edge('e11', 'a', 'yes'), edge('e12', 'no', 's1')
        ],
        subgraphs: [
            { id: 'scope:root', kind: 'root' },
            { id: 'scope:outer', kind: 'group', label: 'Outer', parent: 'scope:root', initial: true },
            { id: 'scope:inner', kind: 'group', parent: 'scope:outer', nodes: ['node:c', 'node:d'], row: 1 },
            { id: 'scope:steps', kind: 'group', label: 'if this were code', parent: 'scope:root', column: true },
            { id: 'scope:legend', kind: 'group', label: 'A long name of a group that holds nothing at all', pin: 'top', list: true },
            { id: 'scope:then', kind: 'if-then', parent: 'scope:root', controlNodeId: 'node:check' },
            { id: 'scope:else', kind: 'if-else', parent: 'scope:root', controlNodeId: 'node:check' }
        ]
    }
} as unknown as PyGraphDocument;

describe('a document with none of the newer fields of a group', () => {
    it('gives the model it gave before there were any', () => {
        const model = `${JSON.stringify(new GraphGModelSource().transform(DOCUMENT).graph, (key, value) => key === 'parent' ? undefined : value, 1)}\n`;
        if (process.env.RECORD_PLAIN_GROUPS === '1') {
            writeFileSync(RECORD, model);
        }
        expect(JSON.parse(model)).toEqual(JSON.parse(readFileSync(RECORD, 'utf8')));
    });
});
