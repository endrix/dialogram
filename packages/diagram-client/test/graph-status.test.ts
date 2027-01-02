// @vitest-environment happy-dom
/**
 * What the diagram says of a graph that is not the file's: the red bar over a
 * graph kept from the last build that worked, and the card of a file that
 * built nothing to draw.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    GraphStatusView,
    STALE_GRAPH_CLASS,
    countRenderableNodes,
    goToErrorAction,
    staleErrorText,
    staleGraphOf,
    staleSinceText
} from '../src/graph-status';

const SINCE = new Date(2026, 11, 2, 14, 2).getTime();
const ERROR = { message: "expected ')' in operand list", file: '/w/fir.mlir', line: 42, column: 17 };

const staleRoot = (error: unknown = ERROR, children: unknown[] = [{ type: 'node:op' }]) => ({
    type: 'graph',
    args: { 'wf:staleSince': SINCE, 'wf:staleError': error, sourceUri: 'file:///w/fir.mlir' },
    children
});

function view(): { view: GraphStatusView; dispatched: unknown[] } {
    const dispatched: unknown[] = [];
    const statusView = new GraphStatusView() as any;
    statusView.actionDispatcher = { dispatch: async (action: unknown) => { dispatched.push(action); } };
    return { view: statusView, dispatched };
}

afterEach(() => {
    document.body.replaceChildren();
    document.body.className = '';
    document.body.removeAttribute('style');
});

describe('a stale graph, as the root says it', () => {
    it('is the time it was drawn and the error that keeps it', () => {
        expect(staleGraphOf(staleRoot())).toEqual({ since: SINCE, error: ERROR, sourceUri: 'file:///w/fir.mlir' });
    });

    it('is nothing for a graph built from the file as it is', () => {
        expect(staleGraphOf({ args: {} })).toBeUndefined();
        expect(staleGraphOf({ args: { 'wf:staleSince': 'yesterday' } })).toBeUndefined();
    });

    it('drops what is not of its kind in the error', () => {
        expect(staleGraphOf(staleRoot({ message: '  ', line: 3 }))?.error).toBeUndefined();
        expect(staleGraphOf(staleRoot({ message: 'bad', line: 0, column: 4 }))?.error).toEqual({ message: 'bad' });
    });
});

describe('the words of the bar', () => {
    it('place the error as a compiler does, with the first line of its message', () => {
        expect(staleErrorText(ERROR)).toBe("fir.mlir:42:17: expected ')' in operand list");
        expect(staleErrorText({ message: 'Traceback (most recent call last):\n  File x', file: 'file:///w/my%20flow.py', line: 3 })).toBe('my flow.py:3: Traceback (most recent call last):');
        expect(staleErrorText({ message: 'flow.py:3: invalid syntax', file: '/w/flow.py', line: 3 })).toBe('flow.py:3: invalid syntax');
        expect(staleErrorText({ message: 'wfpy exited 1' })).toBe('wfpy exited 1');
        expect(staleErrorText(undefined)).toBe('The file no longer builds.');
    });

    it('say where the error is once, whether the message starts or ends with it', () => {
        expect(staleErrorText({ message: '/w/flow.py:3: invalid syntax', file: '/w/flow.py', line: 3 })).toBe('/w/flow.py:3: invalid syntax');
        expect(staleErrorText({ message: "expected ':' (flow.py, line 15)", file: '/w/flow.py', line: 15, column: 1 })).toBe("flow.py:15:1: expected ':'");
        expect(staleErrorText({ message: "expected ':' (other.py, line 15)", file: '/w/flow.py', line: 15 })).toBe("flow.py:15: expected ':' (other.py, line 15)");
    });

    it('say the time the diagram was drawn, and the day when it was not today', () => {
        const time = new Date(SINCE).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        expect(staleSinceText(SINCE, SINCE + 60_000)).toBe(`diagram from ${time}`);
        expect(staleSinceText(SINCE, SINCE + 2 * 86_400_000)).toMatch(new RegExp(`^diagram from .+ ${time}$`));
    });
});

describe('going to the error', () => {
    it('shows its line in the text, beside the diagram', () => {
        const action = goToErrorAction(staleGraphOf(staleRoot())!) as any;
        expect(action.uri).toBe('/w/fir.mlir');
        expect(JSON.parse(action.args.jsonOpenerOptions)).toEqual({
            selection: { start: { line: 41, character: 16 }, end: { line: 41, character: 16 } },
            preview: false,
            preserveFocus: false,
            beside: true
        });
    });

    it('takes the diagram\'s file for an error that names none, and is nothing without a line', () => {
        expect((goToErrorAction(staleGraphOf(staleRoot({ message: 'bad', line: 7 }))!) as any).uri).toBe('file:///w/fir.mlir');
        expect(goToErrorAction(staleGraphOf(staleRoot({ message: 'bad' }))!)).toBeUndefined();
    });
});

describe('the view', () => {
    it('dims a stale graph under the bar, and takes both away with the next graph', async () => {
        const { view: statusView, dispatched } = view();
        statusView.modelRootChanged(staleRoot());
        const bar = document.getElementById('workflow-stale-bar')!;
        expect(bar.getAttribute('role')).toBe('alert');
        expect(document.body.classList.contains(STALE_GRAPH_CLASS)).toBe(true);
        expect(bar.textContent).toContain("Build failed. fir.mlir:42:17: expected ')' in operand list");
        expect(bar.textContent).toContain('diagram from');
        const go = bar.querySelector('button')!;
        expect(go.textContent).toBe('Go to line 42');
        go.click();
        expect(dispatched).toHaveLength(1);

        statusView.modelRootChanged({ type: 'graph', args: {}, children: [{ type: 'node:op' }] });
        expect(document.getElementById('workflow-stale-bar')).toBeNull();
        expect(document.body.classList.contains(STALE_GRAPH_CLASS)).toBe(false);
    });

    it('is read out again only when the error it names changes', () => {
        const { view: statusView } = view();
        statusView.modelRootChanged(staleRoot());
        const first = document.querySelector('#workflow-stale-bar button');
        statusView.modelRootChanged(staleRoot());
        expect(document.querySelector('#workflow-stale-bar button')).toBe(first);
        statusView.modelRootChanged(staleRoot({ ...ERROR, line: 7 }));
        expect(document.querySelector('#workflow-stale-bar button')?.textContent).toBe('Go to line 7');
    });

    it('offers no line to go to when the error names none', () => {
        const { view: statusView } = view();
        statusView.modelRootChanged(staleRoot({ message: 'wfpy exited 1' }));
        expect(document.querySelector('#workflow-stale-bar button')).toBeNull();
    });

    it('shows the card for a file that built nothing to draw, and not over a stale graph', () => {
        const { view: statusView } = view();
        statusView.modelRootChanged({ type: 'graph', args: { 'wf:partial': true, 'wf:errors': [{ message: 'expected operation name' }] }, children: [] });
        const card = document.querySelector('#workflow-center-issue-overlay .workflow-center-issue-card')!;
        expect(card.textContent).toContain('Cannot render diagram from this file');
        expect(card.textContent).toContain('expected operation name');

        statusView.modelRootChanged(staleRoot(ERROR, []));
        expect(document.getElementById('workflow-center-issue-overlay')).toBeNull();
    });

    it('says the line of the fault on the card, and the file where it is another', () => {
        const { view: statusView } = view();
        const errors = [{ message: 'SyntaxError: invalid syntax', file: '/w/src/broken.py', line: 3, column: 5 }];
        statusView.modelRootChanged({ type: 'graph', args: { sourceUri: 'file:///w/src/broken.py', 'wf:partial': true, 'wf:errors': errors }, children: [] });
        const card = () => document.querySelector('#workflow-center-issue-overlay .workflow-center-issue-card')!;
        expect(card().textContent).toContain('SyntaxError: invalid syntax (line 3)');
        statusView.modelRootChanged({ type: 'graph', args: { sourceUri: 'file:///w/src/flow.py', 'wf:partial': true, 'wf:errors': errors }, children: [] });
        expect(card().textContent).toContain('SyntaxError: invalid syntax (broken.py, line 3)');
    });

    it('keeps what the message leaves out behind the card and the bar, on hover', () => {
        const { view: statusView } = view();
        const said = { message: 'Two nodes have the same id.', file: '/w/a.src', detail: 'id n:1 is given twice' };
        statusView.modelRootChanged({ type: 'graph', args: { 'wf:partial': true, 'wf:errors': [said] }, children: [] });
        const card = document.querySelector<HTMLElement>('#workflow-center-issue-overlay .workflow-center-issue-card')!;
        expect(card.textContent).not.toContain('n:1');
        expect(card.title).toBe('/w/a.src: Two nodes have the same id.\nid n:1 is given twice');

        statusView.modelRootChanged(staleRoot(said));
        const text = document.querySelector<HTMLElement>('#workflow-stale-bar .workflow-stale-bar-text')!;
        expect(text.textContent).not.toContain('n:1');
        expect(text.title).toContain('\nid n:1 is given twice');
    });

    it('counts the nodes the model draws, at every depth', () => {
        expect(countRenderableNodes({ children: [{ type: 'node:a', children: [{ type: 'node:b' }, { type: 'edge' }] }, { type: 'port' }] })).toBe(2);
        expect(countRenderableNodes({})).toBe(0);
    });
});

describe('the stylesheet', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(path.join(here, '../src/graph-status.css'), 'utf8');

    it('colours the bar from the theme only, and dims the drawing, not the canvas', () => {
        const bar = css.slice(0, css.indexOf('/* --- A file that built nothing'));
        expect(bar).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
        expect(bar).toMatch(/\.wf-stale-graph \.sprotty-graph > g \{[^}]*opacity/);
    });

    it('is part of the stock stylesheet, for the products that load it', () => {
        expect(readFileSync(path.join(here, '../src/diagram-client.css'), 'utf8')).toContain("@import './graph-status.css';");
    });
});
