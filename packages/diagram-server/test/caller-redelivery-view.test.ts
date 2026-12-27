/**
 * The callers of a view found after its open come back in a quiet
 * redelivery: a load of the view again, with the options it was opened
 * with. It is sent only while that view is the one shown. The person may
 * have navigated meanwhile to another place of the same workflow (another
 * instance of it, nested in the same file): a redelivery sent then would
 * draw the view they left, its trail the old one, after the new view.
 */
import { expect, it } from 'vitest';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const SOURCE = 'file:///w/nested_chain.py';
const trail = (instance: string) => JSON.stringify([
    { sourceUri: SOURCE, workflowName: 'nested_chain' },
    { sourceUri: SOURCE, workflowName: 'inner', workflowInstanceName: instance }
]);
const rootOf = (instance: string) => ({
    args: { sourceUri: SOURCE, 'wf:selectedWorkflow': 'inner', 'wf:workflowName': 'inner', 'wf:navTrail': trail(instance) }
});

/** The storage with its model shown as `shown`, its callers found when `found` resolves; the redeliveries it sends. */
function storage(shown: { root: unknown }): { storage: any; sent: any[]; find: () => void } {
    const s: any = new (WorkflowSourceModelStorage as any)();
    const sent: any[] = [];
    let find: () => void = () => undefined;
    const found = new Promise<void>(resolve => { find = resolve; });
    s.modelState = shown;
    s.actionDispatcher = { dispatch: (action: unknown) => { sent.push(action); return Promise.resolve(); } };
    s.getWorkflowCallerReferences = async () => { await found; return [{ sourceUri: SOURCE, workflowName: 'nested_chain' }]; };
    return { storage: s, sent, find };
}

it('sends no redelivery once the person has gone to another instance of the same workflow', async () => {
    const shown = { root: rootOf('i1') as unknown };
    const { storage: s, sent, find } = storage(shown);
    s.scheduleDeferredCallerDiscovery(SOURCE, '/w/nested_chain.py', 'inner', {}, { 'wf:navTrail': trail('i1') });
    // The person steps from `i1` to `i2`, both `inner`, before the callers are found.
    shown.root = rootOf('i2');
    find();
    await s.deferredCallerDiscovery;
    expect(sent).toEqual([]);
});

it('sends it while the view it was opened for is shown', async () => {
    const shown = { root: rootOf('i1') as unknown };
    const { storage: s, sent, find } = storage(shown);
    s.scheduleDeferredCallerDiscovery(SOURCE, '/w/nested_chain.py', 'inner', {}, { 'wf:navTrail': trail('i1') });
    find();
    await s.deferredCallerDiscovery;
    expect(sent).toHaveLength(1);
    expect(sent[0].options['wf:navTrail']).toBe(trail('i1'));
});
