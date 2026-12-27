// @vitest-environment happy-dom
/**
 * The canvas's buttons hear a model the server updates, not only one it
 * sets. The callers of a workflow found after a cold open come back in a
 * quiet redelivery, an update of the model: heard only at a set, the
 * "Jump to a caller" button stayed hidden unless that discovery finished
 * before the open's own model was sent.
 */
import { afterEach, expect, it } from 'vitest';
import { AnchoredUpdateModelCommand } from '../src/anchored-update-model-command';
import { WorkflowNavigationUi } from '../src/navigation-ui';

afterEach(() => {
    document.body.innerHTML = '';
});

const SOURCE = 'file:///w/nested_chain.py';
const trail = JSON.stringify([
    { sourceUri: SOURCE, workflowName: 'nested_chain' },
    { sourceUri: SOURCE, workflowName: 'inner', workflowInstanceName: 'i' },
    { sourceUri: SOURCE, workflowName: 'deep_part', workflowInstanceName: 'deep' }
]);

function rootOf(callers?: string[]): any {
    return {
        id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1, children: [],
        args: {
            sourceUri: SOURCE,
            'wf:workflowName': 'deep_part',
            'wf:selectedWorkflow': 'deep_part',
            'wf:availableWorkflows': ['nested_chain', 'inner', 'deep_part'],
            'wf:navTrail': trail,
            ...(callers ? { 'wf:parentWorkflows': callers.map(workflowName => ({ sourceUri: SOURCE, workflowName })) } : {})
        }
    };
}

function navigation(): WorkflowNavigationUi {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return new WorkflowNavigationUi({ dispatch: async () => undefined } as any, { sourceUri: SOURCE, container } as any);
}

/** The "Jump to a caller" button the navigation draws, once it has drawn its buttons. */
const jump = (ui: WorkflowNavigationUi): HTMLButtonElement | undefined => (ui as any).usedByFabEl;

it('shows "Jump to a caller" when an update of the model brings the callers the open had not found', () => {
    const ui = navigation();
    // The open's model: the callers not found yet.
    ui.onModelChanged(rootOf());
    expect(jump(ui)?.hidden ?? true).toBe(true);
    // The redelivery, an update.
    const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
    command.workflowNavUi = ui;
    const updated = rootOf(['inner']);
    command.performUpdate(rootOf(), updated, {});
    expect(jump(ui)?.title).toMatch(/^Jump to a caller/);
    expect(jump(ui)!.hidden).toBe(false);
});

it('updates as before where the container has no navigation', () => {
    const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
    const updated = rootOf(['inner']);
    expect(command.performUpdate(rootOf(), updated, {})).toBe(updated);
});
