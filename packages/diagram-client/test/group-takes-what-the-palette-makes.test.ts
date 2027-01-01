/**
 * A tool of the palette, then a click inside a group's frame: the group is
 * asked whether it takes nodes. One that does gets the node, and the request
 * names it; any other refuses, as it did. The server's own type hints are
 * applied here by GLSP's own command, and GLSP's own tool is clicked: this is
 * where every group refused.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { WorkflowDiagramConfiguration } from '../../diagram-server/src/server/diagram-configuration';
import { GroupContainerManager } from '../src/group-container-manager';

const require = createRequire(import.meta.url);
// The tool's module loads its style sheets, which Node does not read.
require.extensions['.css'] = () => undefined;
const { ApplyTypeHintsCommand } = require('@eclipse-glsp/client/lib/features/hints/type-hint-provider.js');
const { NodeCreationToolMouseListener } = require('@eclipse-glsp/client/lib/features/tools/node-creation/node-creation-tool.js');
const sprotty = require('@eclipse-glsp/sprotty');

// Asked which key makes another of the same.
beforeAll(() => { vi.stubGlobal('window', { navigator: { userAgent: '' } }); });
afterAll(() => { vi.unstubAllGlobals(); });

const AT = { x: 150, y: 150 };
const TAKES = { [WorkflowDiagramMetadata.GROUP_ACCEPTS]: true };

/** A diagram of `frames`, each in the one before it, with the server's hints applied. */
function diagram(...frames: Array<Record<string, unknown>>): any {
    const root = new sprotty.GModelRoot();
    root.id = 'root'; root.type = 'graph';
    let parent = root;
    frames.forEach((args, i) => {
        const frame = new sprotty.GNode();
        Object.assign(frame, { id: `frame${i}`, type: WorkflowDiagramTypes.NODE_GROUP, position: { x: 10, y: 10 }, size: { width: 400 - 30 * i, height: 400 - 30 * i }, args });
        frame.features = new Set([sprotty.selectFeature, sprotty.boundsFeature]);
        parent.add(frame);
        parent = frame;
    });
    const hints = new WorkflowDiagramConfiguration().shapeTypeHints;
    const command = new ApplyTypeHintsCommand({ kind: ApplyTypeHintsCommand.KIND });
    command.typeHintProvider = { getShapeTypeHint: (element: any) => hints.find(hint => hint.elementTypeId === element.type), getEdgeTypeHint: () => undefined };
    command.execute({ root });
    return root;
}

/** What a click at `AT` with the tool of `elementTypeId` sends to the server. */
function clicked(root: any, elementTypeId: string): any[] {
    const containerManager: any = new GroupContainerManager();
    containerManager.changeBoundsManager = { hasValidPosition: () => true };
    const feedback: any = { add: () => feedback, submit: () => feedback, discard: () => feedback, dispose: () => undefined };
    const ghost = new sprotty.GNode();
    Object.assign(ghost, { id: 'ghost', type: elementTypeId, position: AT, features: new Set([sprotty.boundsFeature, sprotty.moveFeature]), cssClasses: ['ghost-element'] });
    root.add(ghost);
    const listener = new NodeCreationToolMouseListener(
        { elementTypeId, args: { entry: true } }, { createFeedbackEmitter: () => feedback, containerManager }, { template: { id: 'ghost', type: elementTypeId } });
    return listener.nonDraggingMouseUp(root, { ctrlKey: false, metaKey: false }).filter((action: any) => action.kind === 'createNode');
}
const NODE = WorkflowDiagramTypes.NODE_TASK;

describe('a click with a tool of the palette', () => {
    it('makes the node in a group that takes nodes, one that takes no part in what runs too', () => {
        for (const args of [TAKES, { ...TAKES, [WorkflowDiagramMetadata.INACTIVE]: true }]) {
            expect(clicked(diagram(args), NODE)).toEqual([expect.objectContaining({
                elementTypeId: NODE, location: AT, containerId: 'frame0', args: expect.objectContaining({ entry: true })
            })]);
        }
    });

    it('asks the innermost group, whatever the one around it takes', () => {
        expect(clicked(diagram({}, TAKES), NODE)).toEqual([expect.objectContaining({ containerId: 'frame1' })]);
        expect(clicked(diagram(TAKES, {}), NODE)).toEqual([]);
    });

    it('makes nothing in a group that says nothing of it, nor a port of the diagram in any', () => {
        expect(clicked(diagram({}), NODE)).toEqual([]);
        expect(clicked(diagram(TAKES), WorkflowDiagramTypes.NODE_BOUNDARY_INPUT)).toEqual([]);
        expect(clicked(diagram(), NODE)).toHaveLength(1);
    });
});
