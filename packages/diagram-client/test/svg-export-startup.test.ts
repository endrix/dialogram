/**
 * A diagram is known to the export by its dispatcher as soon as that is ready
 * (svg-export-startup.ts), not only once its model is drawn: a pane whose
 * host pushes its model never reaches that hook, and an export asked of it
 * copied the first diagram on the page.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

const recorded = vi.hoisted(() => [] as any[]);
vi.mock('../src/svg-export-command', () => ({
    setSvgExportContext: (context: unknown, options: unknown) => recorded.push({ context, options })
}));

import { SvgExportStartup } from '../src/svg-export-startup';

function startup(dispatcher: object, baseDiv: string): SvgExportStartup {
    const made = new SvgExportStartup();
    Object.assign(made as any, { actionDispatcher: dispatcher, editorContext: { modelRoot: { id: 'graph' } }, viewerOptions: { baseDiv } });
    return made;
}

describe('the export startup', () => {
    it('records the diagram by its dispatcher before its model is asked for, and as shown once it is drawn', () => {
        recorded.length = 0;
        const dispatcher = {};
        const pane = startup(dispatcher, 'pane-right');
        pane.preInitialize();
        expect(recorded).toHaveLength(1);
        expect(recorded[0].context.dispatcher).toBe(dispatcher);
        expect(recorded[0].options).toEqual({ shown: false });
        expect(recorded[0].context.root()).toEqual({ id: 'graph' });

        pane.postModelInitialization();
        expect(recorded).toHaveLength(2);
        expect(recorded[1].context.dispatcher).toBe(dispatcher);
        expect(recorded[1].options).toEqual({ shown: true });
    });

    it('has no root while the model is not there, where GLSP throws', () => {
        recorded.length = 0;
        const pane = startup({}, 'pane-left');
        Object.assign(pane as any, {
            editorContext: {
                get modelRoot(): never {
                    throw new Error('Model root not available yet');
                }
            }
        });
        pane.preInitialize();
        expect(recorded[0].context.root()).toBeUndefined();
    });
});
