import { describe, expect, it } from 'vitest';
import { DefaultModelState, GGraph, GModelIndex } from '@eclipse-glsp/server';
import { RequestBoundsAction } from '@eclipse-glsp/protocol';
import { WorkflowModelSubmissionHandler } from '../src/server/diagram-action-handlers';

/**
 * A reload counts on from the model before it. GLSP starts every reload
 * again at revision 0, so a bounds report measured on the model before a
 * reload passed as a measurement of the new one (`applyComputedBounds`
 * accepts a report whose revision is the model's).
 */
function harness() {
    const modelState = new DefaultModelState();
    (modelState as any).index = new GModelIndex();
    const handler = new WorkflowModelSubmissionHandler();
    Object.assign(handler as any, {
        modelState,
        modelFactory: { createModel: () => undefined },
        diagramConfiguration: { needsClientLayout: true },
        serializer: { createSchema: (root: any) => ({ id: root.id, type: root.type, revision: root.revision, children: [] }) },
        commandStack: { isDirty: false }
    });
    // A load as GLSP's RequestModelActionHandler makes it: the storage sets a
    // root it built (no revision of its own), then the initial model is submitted.
    const load = async (requestId: string) => {
        modelState.updateRoot(GGraph.builder().id('graph').build());
        (handler as any).requestModelAction = { kind: 'requestModel', requestId };
        const actions = await handler.submitModel();
        return actions[0] as RequestBoundsAction;
    };
    return { handler, modelState, load };
}

describe('model revision across reloads', () => {
    it('starts a first load at 0 and gives each reload the next revision', async () => {
        const { load } = harness();
        const first = await load('a');
        expect(first.kind).toBe(RequestBoundsAction.KIND);
        expect(first.newRoot.revision).toBe(0);
        expect((await load('b')).newRoot.revision).toBe(1);
        expect((await load('c')).newRoot.revision).toBe(2);
    });

    it('counts an update on from a reload, and a reload on from an update', async () => {
        const { handler, modelState, load } = harness();
        await load('a');
        await load('b');
        (handler as any).requestModelAction = undefined;
        await handler.submitModel();
        expect(modelState.root.revision).toBe(2);
        expect((await load('c')).newRoot.revision).toBe(3);
    });
});
