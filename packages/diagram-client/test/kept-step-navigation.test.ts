// @vitest-environment happy-dom
/**
 * A navigation within the hierarchy keeps the step of the queue trace on
 * screen, both ways: a step into a nested view and a crumb back out asked
 * for no step, and the server drew the run's last one. They now ask for the
 * step shown and name the run it is a step of (kept-step.ts); with the trace
 * hidden, or no step drawn, they ask for none, as before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { WorkflowNetworkNavigationMouseListener } from '../src/network-navigation-mouse-listener';
import { WorkflowNavigationUi } from '../src/navigation-ui';
import { VscodeUi } from '../src/vscode-ui';
import { keptStepOptions, shownStep } from '../src/kept-step';
import { queueTraceVisibleStorageKey } from '../src/profile';

const PARENT = 'file:///w/parent.py';
const CHILD = 'file:///w/child.py';

afterEach(() => {
    (VscodeUi as any)._instance = undefined;
    delete (globalThis as any).diagramIdentifier;
    delete (globalThis as any).__calDiagramContext;
    document.body.replaceChildren();
    localStorage.clear();
});

/** The bar of an editor on `parent.py`, told of a model whose root says `args`. */
function barShowing(args: Record<string, unknown>): ReturnType<typeof vi.fn> {
    (globalThis as any).diagramIdentifier = { clientBehavior: { nestedNavigation: 'in-place' } };
    const dispatch = vi.fn();
    const navUi = new WorkflowNavigationUi({ dispatch } as any, { sourceUri: PARENT, diagramType: 'cal-network-diagram' } as any);
    navUi.onModelChanged({ args: { sourceUri: PARENT, 'wf:availableWorkflows': ['parent'], ...args } });
    return dispatch;
}

/** The nested view `c` of `parent`, drawn from the run `r1` at `step` of three (none: no trace). */
function nestedViewAt(step: number | undefined, runId: string | null = 'r1'): ReturnType<typeof vi.fn> {
    return barShowing({
        sourceUri: CHILD,
        'wf:selectedWorkflow': 'counted',
        'wf:selectedRunId': 'r1',
        ...(runId ? { 'wf:viewerOverlayRunId': runId } : {}),
        ...(step !== undefined ? { 'wf:queueTraceStep': step, 'wf:queueTraceStepCount': 3 } : {}),
        'wf:navTrail': JSON.stringify([
            { sourceUri: PARENT, workflowName: 'parent' },
            { sourceUri: CHILD, workflowName: 'counted', workflowInstanceName: 'c' }
        ])
    });
}

/** Click the crumb of the root: the request it dispatches. */
function backToTheRoot(dispatch: ReturnType<typeof vi.fn>): any {
    const crumbs = [...document.querySelectorAll('button.workflow-wf-breadcrumb')] as HTMLButtonElement[];
    const root = crumbs.find(crumb => crumb.textContent === 'parent' && !crumb.disabled);
    expect(root, 'the root crumb is drawn and can be clicked').toBeDefined();
    dispatch.mockClear();
    root!.click();
    return dispatch.mock.calls.map(call => call[0]).find(action => action?.kind === 'requestModel');
}

/** Double-click an instance in the parent's view: the request it dispatches. */
function stepInto(): any {
    (globalThis as any).diagramIdentifier = { clientBehavior: { nestedNavigation: 'in-place' } };
    const editorContext: any = { sourceUri: PARENT, diagramType: 'cal-network-diagram' };
    const listener = new WorkflowNetworkNavigationMouseListener();
    (listener as any).editorContext = editorContext;
    (listener as any).workflowNavUi = new WorkflowNavigationUi({ dispatch: vi.fn() } as any, editorContext);
    const node = {
        type: WorkflowDiagramTypes.NODE_NETWORK,
        args: {
            [WorkflowDiagramMetadata.IS_NETWORK_INSTANCE]: true,
            [WorkflowDiagramMetadata.REFERENCED_URI]: CHILD,
            [WorkflowDiagramMetadata.REFERENCED_ENTITY_NAME]: 'counted',
            'wf:entityInstanceName': 'c'
        }
    };
    const actions = listener.doubleClick(node as any, {} as MouseEvent) as any[];
    return actions.find(action => action?.kind === 'requestModel');
}

describe('the step a navigation keeps', () => {
    it('is the step drawn, of the run drawn', () => {
        nestedViewAt(0);
        expect(shownStep()).toEqual({ queueTraceStep: 0, queueTraceStepRun: 'r1' });
    });

    it('is none with the trace hidden, with no trace, or with no run named', () => {
        localStorage.setItem(queueTraceVisibleStorageKey(), '0');
        nestedViewAt(0);
        expect(keptStepOptions()).toEqual({});
        localStorage.clear();
        nestedViewAt(undefined);
        expect(keptStepOptions()).toEqual({});
        nestedViewAt(0, null);
        expect(keptStepOptions()).toEqual({});
    });
});

describe('the step read from the diagram\'s context', () => {
    it('is none without the run it is a step of, or without a whole step', () => {
        for (const context of [
            { queueTraceStep: 1 },
            { queueTraceStep: 1, queueTraceStepRun: ' ' },
            { queueTraceStep: 1.5, queueTraceStepRun: 'r1' },
            { queueTraceStep: -1, queueTraceStepRun: 'r1' },
            { queueTraceStep: '1', queueTraceStepRun: 'r1' }
        ]) {
            (globalThis as any).__calDiagramContext = context;
            expect(keptStepOptions(), JSON.stringify(context)).toEqual({});
        }
        (globalThis as any).__calDiagramContext = { queueTraceStep: 0, queueTraceStepRun: ' r1 ' };
        expect(keptStepOptions()).toEqual({ queueTraceStep: 0, queueTraceStepRun: 'r1' });
    });
});

describe('a crumb back out', () => {
    it('asks for the step on screen, of its run', () => {
        const request = backToTheRoot(nestedViewAt(0));
        expect(request.options.networkName).toBe('parent');
        expect(request.options.queueTraceStep).toBe(0);
        expect(request.options.queueTraceStepRun).toBe('r1');
    });

    it('asks for no step where none is drawn', () => {
        const request = backToTheRoot(nestedViewAt(undefined));
        expect(request.options).not.toHaveProperty('queueTraceStep');
        expect(request.options).not.toHaveProperty('queueTraceStepRun');
    });
});

describe('a step into a nested view', () => {
    it('asks for the step on screen, of its run', () => {
        (globalThis as any).__calDiagramContext = { workflowName: 'parent', queueTraceStep: 1, queueTraceStepRun: 'r1' };
        const request = stepInto();
        expect(request.options.networkName).toBe('counted');
        expect(request.options.queueTraceStep).toBe(1);
        expect(request.options.queueTraceStepRun).toBe('r1');
    });

    it('asks for no step where none is drawn', () => {
        (globalThis as any).__calDiagramContext = { workflowName: 'parent' };
        const request = stepInto();
        expect(request.options).not.toHaveProperty('queueTraceStep');
    });
});

describe('a node\'s view (its synthesis, say), opened in place', () => {
    it('keeps the run the reader chose and the step on screen, as a drill-down does', () => {
        (globalThis as any).diagramIdentifier = { clientBehavior: { nestedNavigation: 'in-place' } };
        const navUi = new WorkflowNavigationUi({ dispatch: vi.fn() } as any, { sourceUri: PARENT, diagramType: 'cal-network-diagram' } as any);
        (globalThis as any).__calDiagramContext = { workflowName: 'parent', queueTraceStep: 1, queueTraceStepRun: 'r1', chosenRunId: 'r1' };
        const request = navUi.requestView(CHILD, 'counted', 'c', 'synthesis', 'Synthesis View', 'instance') as any;
        expect(request.options).toMatchObject({ queueTraceStep: 1, queueTraceStepRun: 'r1', 'wf:runId': 'r1' });
        (globalThis as any).__calDiagramContext = { workflowName: 'parent' };
        const plain = navUi.requestView(CHILD, 'counted', 'c', 'synthesis', 'Synthesis View', 'instance') as any;
        expect(plain.options).not.toHaveProperty('queueTraceStep');
        expect(plain.options).not.toHaveProperty('wf:runId');
    });
});
