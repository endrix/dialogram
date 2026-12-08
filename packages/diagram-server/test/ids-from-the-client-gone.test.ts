import { describe, expect, it } from 'vitest';
import { RequestCheckEdgeAction } from '@eclipse-glsp/protocol';
import { WorkflowRequestCheckEdgeActionHandler } from '../src/server/request-check-edge-action-handler';
import { buildClipboardPayload } from '../src/clipboard/clipboard';

/**
 * An id the client sends may name an element the server's model no longer
 * has: the file changed under the diagram while an edge was being drawn, or
 * while elements were selected. GLSP's `index.get` throws on such an id,
 * and the throw reached the user as a "Could not retrieve element" toast.
 */
const emptyIndex = {
    find: () => undefined,
    get: (id: string) => {
        throw new Error(`Could not retrieve element with id: '${id}'`);
    }
};

describe('an id from the client that the model has not', () => {
    it('makes an edge check answer "not valid", not throw', async () => {
        const handler = new WorkflowRequestCheckEdgeActionHandler();
        Object.assign(handler as any, {
            modelState: { index: emptyIndex },
            diagramConfiguration: { edgeTypeHints: [{ elementTypeId: 'edge', dynamic: true }] },
            edgeCreationChecker: { isValidSource: () => true, isValidTarget: () => true }
        });
        const check = (sourceElementId: string, targetElementId?: string) =>
            handler.execute({ kind: RequestCheckEdgeAction.KIND, edgeType: 'edge', sourceElementId, targetElementId } as RequestCheckEdgeAction);
        const source = await check('gone');
        expect((source[0] as any).isValid).toBe(false);
        const both = await check('gone', 'gone too');
        expect((both[0] as any).isValid).toBe(false);
    });

    it('leaves the element out of a copy, not throw', () => {
        const payload = buildClipboardPayload({ index: emptyIndex } as any, 'file:///w.py', ['gone']);
        expect(payload.items).toEqual([]);
    });
});
