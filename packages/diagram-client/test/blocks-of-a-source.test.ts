// @vitest-environment happy-dom
/**
 * A group drawn as a block of its producer's source: the keywords in its
 * title, an edge that runs through its border as one line, and a highlight of
 * its own border alone. Any other group keeps its dots, its plain title, and
 * the highlight of every frame in it.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { groupTitleParts, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { leavingEdgesToFrames } from '../src/edges-in-frames';
import { lineIsHovered, lineIsSelected } from '../src/edges-through-frames';
import { GroupBoundaryPortView, GroupNodeView } from '../src/views';

const all = (vnode: any): any[] => [vnode, ...((vnode?.children ?? []) as any[]).filter(child => child && typeof child === 'object').flatMap(all)];
const classed = (vnode: any, name: string): any[] => all(vnode).filter(v => (v?.props?.class ?? v?.data?.class ?? {})[name] === true);
const textOf = (vnode: any): string => [...(vnode.children ?? []), vnode.text].filter(t => typeof t === 'string').join('');

describe('the words of a title', () => {
    const keywords = (title: string, lead: string, words: string[]): string[] =>
        groupTitleParts(title, lead, words).map(part => part.keyword ? `<${part.text}>` : part.text);

    it('are in the keyword’s colour where they stand whole, after what the title starts with', () => {
        expect(keywords('for i in range(index, in_)', 'for', ['in'])).toEqual(['<for>', ' i ', '<in>', ' range(index, in_)']);
        expect(keywords('a if b else c', '', ['if', 'else', 'd'])).toEqual(['a ', '<if>', ' b ', '<else>', ' c']);
        expect(keywords('not (not x)', 'not', ['not'])).toEqual(['<not>', ' (', '<not>', ' x)']);
        // What is left of a word where the title is cut is not that word.
        expect(keywords('for i in in…', 'for', ['in'])).toEqual(['<for>', ' i ', '<in>', ' in…']);
        expect(keywords('for i in x', 'for', [])).toEqual(['<for>', ' i in x']);
    });

    it('are drawn so', () => {
        const draw = (args: Record<string, unknown>): any => new (GroupNodeView as any)().render({
            id: 'g', type: WorkflowDiagramTypes.NODE_GROUP, position: { x: 0, y: 0 }, size: { width: 400, height: 120 }, children: [],
            args: { [WorkflowDiagramMetadata.GROUP_LABEL]: 'for i in range(n)', ...args }
        }, { renderElement: () => undefined } as any);
        const words = { [WorkflowDiagramMetadata.GROUP_TITLE_LEAD]: 'for', [WorkflowDiagramMetadata.GROUP_TITLE_KEYWORDS]: ['in'] };
        expect(classed(draw(words), 'group-title-keyword').map(textOf)).toEqual(['for', 'in']);
        expect(classed(draw({}), 'group-label')[0].children).toEqual(['for i in range(n)']);
    });
});

/** `a` and `b` go to one member of a frame: a piece each up to the border, and one they share from there to the member. */
function crossing(through: boolean): { port: any; a: any; b: any; inner: any } {
    const port: any = {
        id: 'p', type: WorkflowDiagramTypes.PORT_GROUP_BOUNDARY, position: { x: 0, y: 0 }, size: { width: 8, height: 8 }, args: {},
        parent: { args: through ? { [WorkflowDiagramMetadata.GROUP_EDGES_THROUGH]: true } : {} }
    };
    const [a, b] = [{ target: port }, { target: port }] as any[];
    const inner: any = { source: port };
    port.incomingEdges = [a, b];
    port.outgoingEdges = [inner];
    return { port, a, b, inner };
}

describe('an edge through a border with no mark', () => {
    it('has no dot there; on any other frame it has', () => {
        const dots = (through: boolean): number => classed(new (GroupBoundaryPortView as any)().render(crossing(through).port, {} as any), 'group-boundary-dot').length;
        expect([dots(true), dots(false)]).toEqual([0, 1]);
    });

    it('is highlighted as one line, and another that shares its last piece is not', () => {
        for (const [flag, isSo] of [['hoverFeedback', lineIsHovered], ['selected', lineIsSelected]] as const) {
            const on = (through: boolean, which: 'a' | 'inner'): boolean[] => {
                const line = crossing(through);
                line[which][flag] = true;
                return [isSo(line.a), isSo(line.inner), isSo(line.b)];
            };
            expect(on(true, 'a')).toEqual([true, true, false]);
            expect(on(true, 'inner')).toEqual([true, true, true]);
            expect(on(false, 'a')).toEqual([true, false, false]);
        }
    });
});

describe('the edges of a frame', () => {
    /** A frame in a frame, a node in each and one on the diagram, and the edges named `from-to`. */
    const drawnWith = (block: boolean, ...edges: string[]): { root: string[]; outer: string[]; inner: string[]; at: string[] } => {
        const byId = new Map<string, any>();
        const made = (id: string, type: string, at: number, children: any[] = []): any => {
            const element: any = { id, type, position: { x: at, y: at }, size: { width: 300, height: 200 }, children, args: {}, cssClasses: block ? [WorkflowDiagramCss.GROUP_BLOCK] : [] };
            children.forEach(child => { child.parent = element; });
            byId.set(id, element);
            return element;
        };
        const inner = made('inner', WorkflowDiagramTypes.NODE_GROUP, 20, [made('c', WorkflowDiagramTypes.NODE_ACTOR, 30), made('d', WorkflowDiagramTypes.NODE_ACTOR, 90)]);
        const border = made('border', WorkflowDiagramTypes.PORT_GROUP_BOUNDARY, 0);
        const outer = made('outer', WorkflowDiagramTypes.NODE_GROUP, 100, [border, made('b', WorkflowDiagramTypes.NODE_ACTOR, 40), inner]);
        const root = made('root', WorkflowDiagramTypes.GRAPH, 0, [
            ...edges.map(id => ({ id, type: 'edge:connection', sourceId: id.split('-')[0], targetId: id.split('-')[1], children: [] })),
            outer, made('a', WorkflowDiagramTypes.NODE_ACTOR, 500)
        ]);
        root.index = { getById: (id: string) => byId.get(id) };
        const view = new (GroupNodeView as any)();
        const context: any = {
            renderElement: (each: any) => each.type === WorkflowDiagramTypes.NODE_GROUP ? { ...view.render(each, context), id: each.id } : { id: each.id, children: [] },
            renderChildren: (parent: any) => parent.children.map((each: any) => context.renderElement(each))
        };
        const drawn: any[] = (leavingEdgesToFrames(root, context) as any).renderChildren(root);
        // What a frame draws itself, from the back to the front: its body, its nodes, its edges; and where its edges are put.
        const of = (frame: any): string[] => (frame?.children ?? []).flatMap((each: any) => each.id ? [each.id]
            : (each.props ?? each.data).class?.['group-body'] ? ['body'] : (each.children ?? []).flatMap((child: any) => child?.id ? [child.id] : []));
        const frames = [drawn.find(each => each.id === 'outer'), drawn.find(each => each.id === 'outer').children.find((each: any) => each?.id === 'inner')];
        return {
            root: drawn.map(each => each.id), outer: of(frames[0]), inner: of(frames[1]),
            at: frames.flatMap(frame => frame.children.filter((each: any) => !each.id && each.children?.some((child: any) => child?.id)).map((each: any) => (each.props ?? each.data).attrs.transform))
        };
    };
    const EDGES = ['a-b', 'b-c', 'border-b', 'c-d'];

    it('are drawn over its body and under its nodes, by the innermost frame with both ends, where the diagram has them', () => {
        expect(drawnWith(true, ...EDGES)).toEqual({
            root: ['a-b', 'outer', 'a'], outer: ['body', 'b-c', 'border-b', 'border', 'b', 'inner'], inner: ['body', 'c-d', 'c', 'd'],
            at: ['translate(-100, -100)', 'translate(-120, -120)']
        });
    });

    it('stay under every other frame', () => {
        expect(drawnWith(false, ...EDGES)).toEqual({ root: [...EDGES, 'outer', 'a'], outer: ['body', 'border', 'b', 'inner'], inner: ['body', 'c', 'd'], at: [] });
    });
});

describe('the highlight of a frame', () => {
    const CSS = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/diagram-client.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const highlight = CSS.split('}').map(block => block.split('{')).find(([selectors, body]) =>
        /\.workflow-node-group\.hover/.test(selectors) && /focusBorder/.test(body ?? ''))![0].trim();

    it('is its own border alone for a block; any other group lights the frames in it, as it did', () => {
        /** `outer` holds `part`, which holds `inner`: which borders are lit with the pointer on one of them. */
        const lit = (block: boolean, hovered: string): string[] => {
            const frame = (id: string, inside = ''): string =>
                `<g id="${id}" class="workflow-node-group${block ? ' workflow-group-block' : ''}${id === hovered ? ' hover' : ''}"><rect class="group-frame"></rect>${inside}</g>`;
            document.body.innerHTML = `<svg>${frame('outer', frame('part', frame('inner')))}</svg>`;
            return [...document.querySelectorAll('.group-frame')].filter(each => each.matches(highlight)).map(each => each.parentElement!.id);
        };
        expect(lit(true, 'outer')).toEqual(['outer']);
        expect(lit(true, 'part')).toEqual(['part']);
        expect(lit(false, 'outer')).toEqual(['outer', 'part', 'inner']);
        expect(lit(false, 'part')).toEqual(['part', 'inner']);
    });
});
