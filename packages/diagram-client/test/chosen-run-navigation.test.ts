// @vitest-environment happy-dom
/**
 * The run a navigation carries is the run the reader chose, never the latest
 * one the view happened to show.
 *
 * The server names the run a view shows (`wf:selectedRunId`) whether or not
 * anyone chose it: with no run asked for, it is the latest. Every navigation
 * (a step into an instance, a crumb back, a caller, another workflow of the
 * file) carried that run as the one asked for (`wf:runId`), and the host keeps
 * the run an editor asked for and adds it to every later request of that
 * editor, the refreshes of a live run included. So one step into a nested
 * view and back pinned the editor to the run on screen at that moment, and
 * the next run was not drawn: no node of it lit up, and the marks of the run
 * before stayed. The server now says when the run shown is the one asked for
 * (`wf:selectedRunChosen`), and only that run goes with a navigation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { WorkflowNetworkNavigationMouseListener } from '../src/network-navigation-mouse-listener';
import { WorkflowNavigationUi } from '../src/navigation-ui';
import { VscodeUi } from '../src/vscode-ui';
import { RunAgentStreamActionHandler } from '../src/editing-action-handlers';
import { EXECUTION_OVERLAY_ACTION_KIND } from '@dialogram/shared';

const PARENT = 'file:///w/parent.py';
const CHILD = 'file:///w/child.py';

afterEach(() => {
    (VscodeUi as any)._instance = undefined;
    delete (globalThis as any).diagramIdentifier;
    delete (globalThis as any).__calDiagramContext;
    document.body.replaceChildren();
});

/** The bar of an editor on `parent.py`, told of a model whose root says `args`. */
function barShowing(args: Record<string, unknown>): { navUi: WorkflowNavigationUi; dispatch: ReturnType<typeof vi.fn> } {
    (globalThis as any).diagramIdentifier = { clientBehavior: { nestedNavigation: 'in-place' } };
    const dispatch = vi.fn();
    const navUi = new WorkflowNavigationUi({ dispatch } as any, { sourceUri: PARENT, diagramType: 'cal-network-diagram' } as any);
    navUi.onModelChanged({ args: { sourceUri: PARENT, 'wf:availableWorkflows': ['parent'], ...args } });
    return { navUi, dispatch };
}

/** The nested view `c` of `parent`, showing the run `r1`, chosen or not. */
function nestedViewShowing(chosen: boolean): ReturnType<typeof barShowing> {
    return barShowing({
        sourceUri: CHILD,
        'wf:selectedWorkflow': 'counted',
        'wf:selectedRunId': 'r1',
        ...(chosen ? { [WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN]: true } : {}),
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

describe('the run the bar says a view shows', () => {
    it('is the run on screen, chosen or not, for the run picker', () => {
        barShowing({ 'wf:selectedWorkflow': 'parent', 'wf:selectedRunId': 'r1' });
        expect((globalThis as any).__calDiagramContext.selectedRunId).toBe('r1');
    });

    it('is the chosen run only where the server says the view was asked for it', () => {
        barShowing({ 'wf:selectedWorkflow': 'parent', 'wf:selectedRunId': 'r1' });
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBeUndefined();
        barShowing({ 'wf:selectedWorkflow': 'parent', 'wf:selectedRunId': 'r1', [WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN]: true });
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBe('r1');
    });

    it('is not chosen by a value other than true', () => {
        barShowing({ 'wf:selectedWorkflow': 'parent', 'wf:selectedRunId': 'r1', [WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN]: 'true' });
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBeUndefined();
    });
});

describe('a crumb back to the root', () => {
    it('carries no run when the view showed the latest one', () => {
        const { dispatch } = nestedViewShowing(false);
        const request = backToTheRoot(dispatch);
        expect(request.options.networkName).toBe('parent');
        expect(request.options).not.toHaveProperty('wf:runId');
    });

    it('carries the run the reader chose', () => {
        const { dispatch } = nestedViewShowing(true);
        expect(backToTheRoot(dispatch).options['wf:runId']).toBe('r1');
    });
});

describe('a step into a nested view', () => {
    it('carries no run when the view showed the latest one', () => {
        (globalThis as any).__calDiagramContext = { workflowName: 'parent', selectedRunId: 'r1' };
        const request = stepInto();
        expect(request.options.networkName).toBe('counted');
        expect(request.options).not.toHaveProperty('wf:runId');
    });

    it('carries the run the reader chose', () => {
        (globalThis as any).__calDiagramContext = { workflowName: 'parent', selectedRunId: 'r1', chosenRunId: 'r1' };
        expect(stepInto().options['wf:runId']).toBe('r1');
    });
});

describe('a picker of the bar', () => {
    const OTHER = 'file:///w/other.py';

    /** Pick `picked` in the bar's `picker`, the view showing `r1`, chosen or not: the action dispatched. */
    async function pick(picker: 'pickWorkflow' | 'pickParentWorkflow', picked: string, inPlace: boolean, chosen: boolean): Promise<any> {
        (globalThis as any).diagramIdentifier = inPlace ? { clientBehavior: { nestedNavigation: 'in-place' } } : {};
        (VscodeUi as any)._instance = { quickPick: async () => picked };
        const dispatch = vi.fn();
        const navUi: any = new WorkflowNavigationUi({ dispatch } as any, { sourceUri: PARENT, diagramType: 'cal-network-diagram' } as any);
        const meta = {
            available: ['parent', 'other'],
            selected: 'parent',
            availableRuns: [],
            parentWorkflows: [
                { sourceUri: PARENT, workflowName: 'caller', label: 'caller' },
                { sourceUri: OTHER, workflowName: 'far', label: 'far' }
            ],
            selectedRunId: 'r1',
            ...(chosen ? { chosenRunId: 'r1' } : {})
        };
        await navUi[picker](PARENT, [{ sourceUri: PARENT, workflowName: 'parent' }], meta);
        return dispatch.mock.calls[0]?.[0];
    }

    /** The run an action carries: a request's option or a navigation's argument. */
    const runOf = (action: any): unknown => action?.options?.['wf:runId'] ?? action?.args?.['wf:runId'];

    const cases: Array<[string, 'pickWorkflow' | 'pickParentWorkflow', string, boolean]> = [
        ['another workflow of the file', 'pickWorkflow', 'other', false],
        ['a caller in the same file, in place', 'pickParentWorkflow', `${PARENT}::caller`, true],
        ['a caller in the same file', 'pickParentWorkflow', `${PARENT}::caller`, false],
        ['a caller in another file', 'pickParentWorkflow', `${OTHER}::far`, false]
    ];

    for (const [what, picker, picked, inPlace] of cases) {
        it(`carries no run to ${what} when the view showed the latest one`, async () => {
            const action = await pick(picker, picked, inPlace, false);
            expect(action, 'the picker dispatched').toBeDefined();
            expect(runOf(action)).toBeUndefined();
        });

        it(`carries the chosen run to ${what}`, async () => {
            expect(runOf(await pick(picker, picked, inPlace, true))).toBe('r1');
        });
    }
});

/**
 * A run started in an editor on a chosen run: the editor follows the run
 * that started. The host releases the run the editor asked for; the bar
 * releases it too, so that a navigation before the next model does not
 * ask for it again. A run's start the host sends again to a diagram that
 * opens (a replay) releases nothing: it is not a new run.
 */
describe('the start of a run in an editor on a chosen run', () => {
    const start = (replay?: boolean) => new RunAgentStreamActionHandler().handle({
        kind: EXECUTION_OVERLAY_ACTION_KIND,
        sourceUri: PARENT,
        events: [{ type: 'run.started', runId: 'r9' }],
        ...(replay !== undefined ? { replay } : {})
    } as never);

    afterEach(() => {
        RunAgentStreamActionHandler.reset();
    });

    it('releases the chosen run, and the bar still says the run on screen', () => {
        nestedViewShowing(true);
        start();
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBeUndefined();
        expect((globalThis as any).__calDiagramContext.selectedRunId).toBe('r1');
    });

    it('a crumb back after it carries no run', () => {
        const { dispatch } = nestedViewShowing(true);
        start();
        expect(backToTheRoot(dispatch).options).not.toHaveProperty('wf:runId');
    });

    it('a picker after it carries no run', async () => {
        const { navUi, dispatch } = barShowing({ 'wf:selectedWorkflow': 'parent', 'wf:availableWorkflows': ['parent', 'other'], 'wf:selectedRunId': 'r1', [WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN]: true });
        (VscodeUi as any)._instance = { quickPick: async () => 'other' };
        const meta = (navUi as any).lastDebugCtx.meta;
        start();
        dispatch.mockClear();
        await (navUi as any).pickWorkflow(PARENT, [{ sourceUri: PARENT, workflowName: 'parent' }], meta);
        expect(dispatch.mock.calls[0]?.[0]?.options).not.toHaveProperty('wf:runId');
    });

    it('a step into a nested view after it carries no run', () => {
        nestedViewShowing(true);
        (globalThis as any).__calDiagramContext.workflowName = 'parent';
        start();
        expect(stepInto().options).not.toHaveProperty('wf:runId');
    });

    it('a run chosen again after it is carried again', () => {
        nestedViewShowing(true);
        start();
        // The model of the run chosen again, in a bar drawn anew.
        document.body.replaceChildren();
        const { dispatch } = nestedViewShowing(true);
        expect(backToTheRoot(dispatch).options['wf:runId']).toBe('r1');
    });

    it('a replayed start releases nothing', () => {
        const { dispatch } = nestedViewShowing(true);
        start(true);
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBe('r1');
        expect(backToTheRoot(dispatch).options['wf:runId']).toBe('r1');
    });

    it('a run its driver says was made, whose stream never said its start, releases it', () => {
        // A run that ended before its stream was found: its driver says at
        // its process's end that it made a run. A run the person starts takes
        // the view once there is one.
        const { dispatch } = nestedViewShowing(true);
        const runsBefore = RunAgentStreamActionHandler.runStartCount();
        new RunAgentStreamActionHandler().handle({
            kind: EXECUTION_OVERLAY_ACTION_KIND,
            sourceUri: PARENT,
            events: [{ type: 'run.made' }]
        } as never);
        expect((globalThis as any).__calDiagramContext.chosenRunId).toBeUndefined();
        expect(backToTheRoot(dispatch).options).not.toHaveProperty('wf:runId');
        // And it is no run's start of its own: the agents of the run before stay until the run says it started.
        expect(RunAgentStreamActionHandler.runStartCount()).toBe(runsBefore);
    });

    it('a batch without a run’s start releases nothing', () => {
        const { dispatch } = nestedViewShowing(true);
        new RunAgentStreamActionHandler().handle({
            kind: EXECUTION_OVERLAY_ACTION_KIND,
            sourceUri: PARENT,
            events: [{ type: 'agent.message.start', instance: 'a', fire: 0 }, { type: 'run.finished', status: 'ok' },
                // The end of a process that made no run (a refused resume): the run chosen stays.
                { type: 'run.stream.closing', reason: 'the run ended without closing its stream' }, { type: 'run.process.ended', status: 'failed' },
                { type: 'run.process.started' }]
        } as never);
        expect(backToTheRoot(dispatch).options['wf:runId']).toBe('r1');
    });

    it('a step of the trace stepper after it chooses the run on screen, as it does today', () => {
        const { navUi, dispatch } = barShowing({
            'wf:selectedWorkflow': 'parent', 'wf:selectedRunId': 'r1', [WorkflowDiagramMetadata.SELECTED_RUN_CHOSEN]: true,
            'wf:queueTraceStep': 2, 'wf:queueTraceStepCount': 5
        });
        start();
        const container = document.createElement('div');
        (navUi as any).renderDebugCluster(container, PARENT, [{ sourceUri: PARENT, workflowName: 'parent' }], (navUi as any).lastDebugCtx.meta);
        dispatch.mockClear();
        (container.querySelector('button.workflow-wf-nav-button') as HTMLButtonElement).click();
        expect(dispatch.mock.calls[0]?.[0]?.options['wf:runId']).toBe('r1');
    });
});
