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
