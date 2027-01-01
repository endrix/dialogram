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
import { groupTitleParts, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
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
