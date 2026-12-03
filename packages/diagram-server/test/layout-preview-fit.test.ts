/**
 * The fit after a layout preview (layout-preview.ts) shows the new layout,
 * all of it: a node the reader had selected does not take the view.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { framesWholeDrawing } from '@dialogram/shared';
import { LayoutPreview } from '../src/operations/layout-preview';

describe('a layout preview', () => {
    it('is drawn, then fitted as a whole drawing, whatever is selected', async () => {
        const sent: Array<{ kind: string; [key: string]: unknown }> = [];
        const preview = new LayoutPreview();
        Object.assign(preview as any, {
            modelState: { root: { id: 'graph', revision: 3, children: [] } },
            serializer: { createSchema: (root: { id: string }) => ({ id: root.id, type: 'graph' }) },
            actionDispatcher: { dispatchAll: async (actions: typeof sent) => { sent.push(...actions); } }
        });
        await preview.show();
        expect(sent.map(action => action.kind)).toEqual(['updateModel', 'fit']);
        expect(sent[1]).toMatchObject({ elementIds: [], animate: false, wholeDrawing: true });
        expect(framesWholeDrawing(JSON.parse(JSON.stringify(sent[1])))).toBe(true);
    });
});
