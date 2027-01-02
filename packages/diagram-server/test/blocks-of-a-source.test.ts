/**
 * A group drawn as a block of its producer's source: the parts stacked in it
 * have one left line and one width, after a layout, in a saved layout opened
 * again and after one of them grew; and an edge runs through its border where
 * it asks for no mark. A group that says none of it is as it was.
 */
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { DefaultElementFilter } from '@eclipse-glsp/layout-elk';
import { GModelElement } from '@eclipse-glsp/server';
import { WorkflowDiagramConstants, WorkflowDiagramCss, WorkflowDiagramMetadata } from '@dialogram/shared';
import { GraphGModelSource, type PyGraphScope } from '../src/model/graph-gmodel-source';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { WorkflowElkLayoutEngine } from '../src/server/elk-layout-engine';
import { absolutePosition, restoreGroupGeometry } from '../src/server/group-geometry';
import { WorkflowLayoutConfigurator } from '../src/server/layout-configurator';
import { collectEdgeRoutes } from '../src/server/layout-snapshot';

type Fields = Partial<PyGraphScope>;
const node = (id: string) => ({
    id, kind: 'task', label: id, type: 'T', scope: 'root',
    ports: [{ id: `${id}:In`, name: 'In', direction: 'in' as const }, { id: `${id}:Out`, name: 'Out', direction: 'out' as const }]
});
const NOTE = { note: 'not built, and here is why in a few more words than usual' };
/** `choice` holds `yes` with a node in it, and `no`, empty and wider for its note; an edge in, an edge out. */
function model(choice: Fields, yes: Fields = {}, no: Fields = NOTE): any {
    return convertToGModelRoot(new GraphGModelSource().transform({
        version: '1', graph: {
            id: 'wf', nodes: [node('from'), node('in'), node('to')],
            edges: [{ id: 'e1', from: 'from:Out', to: 'in:In', scope: 'root' }, { id: 'e2', from: 'in:Out', to: 'to:In', scope: 'root' }],
            subgraphs: [
                { id: 'root', kind: 'root' },
                { id: 'choice', kind: 'group', parent: 'root', label: 'if a', ...choice },
                { id: 'yes', kind: 'group', parent: 'choice', label: 'yes', nodes: ['in'], ...yes },
                { id: 'no', kind: 'group', parent: 'choice', label: 'no', ...no }
            ]
        }
    } as any) as any);
}
const everything = (element: any): any[] => [element, ...(element.children ?? []).flatMap(everything)];
const at = (root: any, id: string): any => everything(root).find(element => element.id === id || element.id === `scope:${id}`);
async function layOut(root: any): Promise<any> {
    const index = { get: (id: string) => at(root, id), findByClass: (id: string) => at(root, id) };
    await new WorkflowElkLayoutEngine(() => new (ELK as any)({ algorithms: ['layered'] }), new DefaultElementFilter(), new WorkflowLayoutConfigurator(),
        { root, index } as any).layout();
    return root;
}
/** [left, width] of each of the two parts. */
const columns = (root: any): number[][] => ['yes', 'no'].map(id => [at(root, id).position.x, at(root, id).size.width]);
/** Every end of every piece at the border of a group is where its port is now. */
function expectOnPorts(root: any): void {
    for (const edge of everything(root).filter(element => String(element.type).startsWith('edge'))) {
        for (const [end, point] of [[edge.sourceId, edge.routingPoints[0]], [edge.targetId, edge.routingPoints.at(-1)]]) {
            const port = everything(root).find(element => element.id === end);
            const { x, y } = absolutePosition(port as GModelElement);
            expect([x, x + port.size.width], `${edge.id} at ${end}`).toContain(point.x);
            expect(point.y).toBeCloseTo(y + port.size.height / 2, 6);
        }
    }
}

describe('the parts of a block', () => {
    it('have one left line and one width, what they hold staying where it is', async () => {
        const plain = await layOut(model({}, {}, {}));
        const root = await layOut(model({ titleStyle: 'code' }));
        const [yes, no] = columns(root);
        expect(yes).toEqual(no);
        expect(yes[1]).toBeGreaterThan(columns(plain)[0][1]);
        // Its member inside it with the room a frame keeps, and the edges at the new borders.
        const inside = at(root, 'in');
        expect(inside.position.x).toBeGreaterThanOrEqual(WorkflowDiagramConstants.GROUP_PADDING_PX);
        expect(yes[1] - inside.position.x - inside.size.width).toBeGreaterThanOrEqual(WorkflowDiagramConstants.GROUP_PADDING_PX);
        expectOnPorts(root);
    });

    it('open again as they were laid out, and as wide as the widest once one grew', async () => {
        const first = await layOut(model({ titleStyle: 'code' }));
        const routes = collectEdgeRoutes(first);
        const again = model({ titleStyle: 'code' });
        for (const element of everything(again)) {
            if (String(element.type).startsWith('node')) {
                element.position = { ...at(first, element.id).position };
            }
        }
        restoreGroupGeometry(again, routes);
        expect(columns(again)).toEqual(columns(first));
        restoreGroupGeometry(again, routes);
        expect(columns(again)).toEqual(columns(first));

        // Its member dropped further right: both parts go as far, and the routes drawn with them.
        at(first, 'in').position.x += 120;
        for (const edge of everything(first).filter(element => String(element.type).startsWith('edge'))) {
            edge.routingPoints = undefined;
        }
        restoreGroupGeometry(first, undefined, new Set([at(first, 'yes'), at(first, 'choice')]));
        const [yes, no] = columns(first);
        expect(yes).toEqual(no);
        expect(yes[1]).toBeGreaterThan(columns(again)[0][1]);
    });

    it('stay as they are side by side, and in a group that says nothing of a source', async () => {
        const apart = await layOut(model({ titleStyle: 'code' }));
        const [yes, no] = [at(apart, 'yes'), at(apart, 'no')];
        no.position = { x: yes.position.x + yes.size.width + 40, y: yes.position.y };
        no.size = { width: 50, height: 50 };
        yes.size = { width: 300, height: 100 };
        const before = yes.position.x;
        restoreGroupGeometry(apart, undefined, new Set([at(apart, 'choice')]));
        expect(columns(apart)).toEqual([[before, 300], [no.position.x, 50]]);

        const [plainYes, plainNo] = columns(await layOut(model({ titled: true })));
        expect(plainYes[1]).not.toBe(plainNo[1]);
    });
});

describe('what makes a group a block', () => {
    it('is any of the fields a block of a source says, each alone, and nothing else', () => {
        const isBlock = (fields: Fields): boolean => at(model(fields), 'choice').cssClasses.includes(WorkflowDiagramCss.GROUP_BLOCK);
        for (const fields of [{ titleStyle: 'code' }, { titleLead: 'if' }, { titleKeywords: ['a'] }, { note: 'n' }, { editTitle: 'a' }, { edits: [{ id: 'a', label: 'A' }] }, { accepts: true }, { inactive: true }, { edgesThrough: true }]) {
            expect(isBlock(fields), JSON.stringify(fields)).toBe(true);
        }
        for (const fields of [{}, { titled: true }, { column: true }, { meta: {} }, { edits: [] }, { edgesThrough: 'yes' as never }, { titleKeywords: 'a' as never }, { titleKeywords: [''] }]) {
            expect(isBlock(fields), JSON.stringify(fields)).toBe(false);
        }
        // A group in one is one too.
        expect(['yes', 'no'].map(id => at(model({ titleStyle: 'code' }, {}, {}), id).cssClasses.at(-1))).toEqual([WorkflowDiagramCss.GROUP_BLOCK, WorkflowDiagramCss.GROUP_BLOCK]);
    });

    it('says the words and the border to the drawing', () => {
        const args = at(model({ titleKeywords: ['a', 7 as never], edgesThrough: true }), 'choice').args;
        expect(args).toMatchObject({ [WorkflowDiagramMetadata.GROUP_TITLE_KEYWORDS]: ['a'], [WorkflowDiagramMetadata.GROUP_EDGES_THROUGH]: true });
    });
});
