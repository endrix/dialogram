// @vitest-environment happy-dom
/**
 * Find on a diagram surface (`DiagramSurface.find`, `showFound`): the
 * palette's search box asks it beside the graph's model, lists its hits
 * after the nodes, and goes to them.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIND_LIMIT } from '../src/diagram-find';
import { ViewToolPalette } from '../src/view-tool-palette';
import type { DiagramSurface, SurfaceFound } from '../src/diagram-surface';
import { probeSurface } from './surface-probe';

const hits = (...texts: string[]): SurfaceFound => ({ total: texts.length, hits: texts.map(text => ({ id: `id:${text}`, text })) });

/** The palette over a surface with these members and a graph of nodes with these names, its box open. */
function boxOver(members: Partial<DiagramSurface>, names: string[] = []) {
    const probe = probeSurface(members);
    const graph = (nodes: string[]): any => ({
        id: 'graph', type: 'graph', zoom: 1, args: {},
        children: nodes.map(name => ({ id: name, type: 'node:task', args: { 'cal:entityName': name }, children: [{ id: `${name}.in`, type: 'node:task', args: {} }] }))
    });
    const heard: Record<string, () => void> = {};
    const dispatched: any[] = [];
    const tools: any = new ViewToolPalette();
    Object.assign(tools, {
        surfaceHost: probe.host,
        containerElement: document.body.appendChild(document.createElement('div')),
        actionDispatcher: { dispatch: (action: any) => dispatched.push(action) },
        editorContext: {
            modelRoot: graph(names),
            selectedElements: [],
            onSelectionChanged: (listener: () => void) => { heard.selection = listener; },
            onModelRootChanged: (listener: () => void) => { heard.model = listener; }
        }
    });
    tools.createBody();
    (tools.createSearchButton() as HTMLElement).click();
    const box = document.querySelector('.diagram-find') as HTMLElement;
    const input = box.querySelector('.diagram-find-input') as HTMLInputElement;
    const rows = () => [...box.querySelectorAll<HTMLElement>('.diagram-find-result')];
    return {
        ...probe,
        dispatched,
        box,
        input,
        rows,
        type: (text: string) => {
            input.value = text;
            input.dispatchEvent(new Event('input'));
            vi.advanceTimersByTime(200);
        },
        enter: () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })),
        listed: () => rows().map(row => row.textContent),
        summary: () => box.querySelector('.diagram-find-summary')!.textContent,
        select: (...ids: string[]) => {
            tools.editorContext.selectedElements = tools.editorContext.modelRoot.children.filter((child: any) => ids.includes(child.id));
            heard.selection();
        },
        model: (nodes: string[]) => {
            tools.editorContext.modelRoot = graph(nodes);
            heard.model();
        }
    };
}

/** Time for the answers. */
const answered = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('find over a surface that finds', () => {
    it('lists the graph\'s nodes first, then the surface\'s hits, and goes to each', async () => {
        const b = boxOver({ find: async () => ({ total: 2, hits: [{ id: '7', text: 'net1', detail: '3 shapes' }, { id: '8', text: 'net12' }] }), showFound: () => undefined }, ['net-task']);
        b.type(' net ');
        await answered();
        expect(b.told('find')).toEqual([['net', FIND_LIMIT]]);
        expect(b.listed()).toEqual(['net-task', 'net13 shapes', 'net12']);
        expect(b.summary()).toBe('3 matches');
        b.rows()[1].click();
        expect(b.told('showFound')).toEqual([['7']]);
        expect(b.dispatched).toEqual([]);
        b.rows()[0].click();
        expect(b.dispatched[0]).toMatchObject({ kind: 'elementSelected', selectedElementsIDs: ['net-task'] });
        expect(b.told('showFound')).toHaveLength(1);
    });

    it('is offered over an empty graph, and says when there are more than listed', async () => {
        const b = boxOver({ find: async () => ({ total: 5000, hits: hits('a1', 'a2').hits }), showFound: () => undefined });
        b.type('a');
        await answered();
        expect(b.listed()).toEqual(['a1', 'a2']);
        expect(b.summary()).toBe('5000 matches, the first 2 listed');
    });

    it('says that it searches while it waits, the nodes listed already', async () => {
        let answer!: (found: SurfaceFound) => void;
        const b = boxOver({ find: () => new Promise(resolve => { answer = resolve; }) }, ['net-task']);
        b.type('net');
        expect([b.listed(), b.summary()]).toEqual([['net-task'], '1 match, searching…']);
        const row = b.rows()[0];
        row.focus();
        answer(hits('net1'));
        await answered();
        expect([b.listed(), b.summary()]).toEqual([['net-task', 'net1'], '2 matches']);
        expect(document.activeElement).toBe(row);
        b.type('zz');
        expect([b.listed(), b.summary()]).toEqual([[], 'searching…']);
        answer(hits());
        await answered();
        expect(b.summary()).toBe('no matches');
    });

    it('never lets an older text\'s answer replace a newer one\'s, nor fill an emptied box', async () => {
        const answers: Record<string, (found: SurfaceFound) => void> = {};
        const b = boxOver({ find: text => new Promise(resolve => { answers[text] = resolve; }) });
        b.type('n');
        b.type('ne');
        answers.ne(hits('ne-new'));
        await answered();
        answers.n(hits('n-old'));
        await answered();
        expect(b.listed()).toEqual(['ne-new']);
        b.type('net');
        answers.ne(hits('late'));
        b.type('');
        answers.net(hits('late'));
        await answered();
        expect([b.listed(), b.summary()]).toEqual([[], '']);
    });

    it('goes to the first hit on Enter, once it is there', async () => {
        let answer!: (found: SurfaceFound) => void;
        const b = boxOver({ find: () => new Promise(resolve => { answer = resolve; }), showFound: () => undefined });
        b.type('net');
        b.enter();
        expect(b.told('showFound')).toEqual([]);
        answer(hits('net1', 'net2'));
        await answered();
        expect(b.told('showFound')).toEqual([['id:net1']]);
        // Not when the person typed on meanwhile.
        b.type('net2');
        b.enter();
        b.input.value = 'net23';
        b.input.dispatchEvent(new Event('input'));
        answer(hits('net2'));
        await answered();
        expect(b.told('showFound')).toHaveLength(1);
    });

    it('takes a rejected promise for no hit, logged once', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const b = boxOver({ find: async () => { throw new Error('no data'); } }, ['net-task']);
        b.type('net');
        await answered();
        b.type('net-');
        await answered();
        expect([b.listed(), b.summary()]).toEqual([['net-task'], '1 match']);
        expect(warn.mock.calls).toEqual([['[dialogram] surface probe: find failed:', expect.any(Error)]]);
    });

    it('asks again for a new model, the hits kept until the answer, and not for a selection', async () => {
        let found = hits('net1');
        const b = boxOver({ find: async () => found }, ['task']);
        b.type('net');
        await answered();
        const row = b.rows()[0];
        b.select();
        expect(b.told('find')).toHaveLength(1);
        found = hits('net1', 'net2');
        b.model(['task']);
        expect([b.rows()[0], b.summary()]).toEqual([row, '1 match, searching…']);
        await answered();
        expect(b.told('find')).toHaveLength(2);
        expect(b.listed()).toEqual(['net1', 'net2']);
    });

    it('asks it for a text in the whole view: not inside a node, nor for an expression, and says so', async () => {
        const b = boxOver({ find: async () => hits('net1') }, ['net-task']);
        b.type('net');
        await answered();
        b.select('net-task');
        expect([b.listed(), b.summary()]).toEqual([[], 'no matches']);
        b.box.querySelector<HTMLElement>('.diagram-find-scope-clear')!.click();
        await answered();
        expect(b.listed()).toEqual(['net-task', 'net1']);
        b.box.querySelector<HTMLElement>('.diagram-find-regex')!.click();
        expect([b.listed(), b.summary()]).toEqual([['net-task'], '1 match (an expression is searched in nodes only)']);
        expect(b.told('find')).toHaveLength(2);
    });
});

it('a surface without `find` leaves the box as it was', async () => {
    const b = boxOver({ showFound: () => undefined }, ['net-task']);
    b.type('net');
    expect([b.listed(), b.summary()]).toEqual([['net-task'], '1 match']);
    b.box.querySelector<HTMLElement>('.diagram-find-regex')!.click();
    b.type('zz');
    expect(b.summary()).toBe('no matches');
});
