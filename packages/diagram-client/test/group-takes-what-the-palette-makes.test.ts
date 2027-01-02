/**
 * A tool of the palette, then a click inside a group's frame: the group is
 * asked whether it takes nodes. One that does gets the node, and the request
 * names it; any other refuses, as it did. The server's own type hints are
 * applied here by GLSP's own command, and GLSP's own tool is clicked: this is
 * where every group refused.
 *
 * Where the click makes nothing, a product may say why (creation-refusal.ts).
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { WorkflowDiagramConfiguration } from '../../diagram-server/src/server/diagram-configuration';
import { diagramBaseModule } from '../src/base.module';
import { ExplainingNodeCreationTool, type CreationRefusalContribution } from '../src/creation-refusal';
import { GroupContainerManager } from '../src/group-container-manager';
import { NodeCreationTool } from './glsp-stub';
import { ui } from './panel-harness/harness';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());

const require = createRequire(import.meta.url);
// The tool's module loads its style sheets, which Node does not read.
require.extensions['.css'] = () => undefined;
const { ApplyTypeHintsCommand } = require('@eclipse-glsp/client/lib/features/hints/type-hint-provider.js');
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

/** What a click with the tool of `elementTypeId` sends to the server: the ghost at `ghostAt`, on the grid, and the pointer at `pointer`. */
function clicked(root: any, elementTypeId: string, pointer = AT, ghostAt = AT, refusals?: CreationRefusalContribution[]): any[] {
    const containerManager: any = new GroupContainerManager();
    containerManager.changeBoundsManager = { hasValidPosition: () => true, positionTracker: { lastPositionOnDiagram: pointer } };
    const feedback: any = { add: () => feedback, submit: () => feedback, discard: () => feedback, dispose: () => undefined };
    const ghost = new sprotty.GNode();
    Object.assign(ghost, { id: 'ghost', type: elementTypeId, position: ghostAt, features: new Set([sprotty.boundsFeature, sprotty.moveFeature]), cssClasses: ['ghost-element'] });
    root.add(ghost);
    let listener: any;
    const tool: any = Object.assign(new ExplainingNodeCreationTool(), {
        triggerAction: { elementTypeId, args: { entry: true } }, createFeedbackEmitter: () => feedback, containerManager, contributions: refusals,
        mouseTool: { registerListener: (each: any) => { listener = each; return { dispose: () => undefined }; } }
    });
    tool.createNodeCreationListener({ template: { id: 'ghost', type: elementTypeId } });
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

    it('asks the group the pointer is in, at its edge too, where the ghost on the grid is past it', () => {
        // The right edge of the group is at 410.
        const [edge, past] = [{ x: 407, y: 150 }, { x: 411, y: 150 }];
        expect(clicked(diagram(TAKES), NODE, edge, past)).toEqual([expect.objectContaining({ containerId: 'frame0', location: past })]);
        // A part in a block that takes none: the pointer in the part, the ghost already beside it.
        const part = diagram({}, TAKES);
        expect(clicked(part, NODE, { x: 388, y: 150 }, { x: 392, y: 150 })).toEqual([expect.objectContaining({ containerId: 'frame1' })]);
        // Where no group takes nodes, GLSP's own rule.
        expect(clicked(diagram({}), NODE, edge, past)).toHaveLength(1);
    });

    it('makes nothing in a group that says nothing of it, nor a port of the diagram in any', () => {
        expect(clicked(diagram({}), NODE)).toEqual([]);
        expect(clicked(diagram(TAKES), WorkflowDiagramTypes.NODE_BOUNDARY_INPUT)).toEqual([]);
        expect(clicked(diagram(), NODE)).toHaveLength(1);
    });
});

describe('a click that makes nothing', () => {
    const said = (): unknown[] => ui.calls.splice(0).map(({ method, args }) => [method, ...args]);
    const asked: unknown[] = [];
    const words = (id: string, line: string | undefined): CreationRefusalContribution => ({
        id, refusalOf: (element, type) => { asked.push([element.id, type]); return line; }
    });

    it('is explained in the words of the product, which is asked about the group under the pointer', () => {
        expect(clicked(diagram(TAKES, {}), NODE, AT, AT, [words('a', undefined), words('b', 'Click in a part.'), words('c', 'Not this.')])).toEqual([]);
        expect(said()).toEqual([['infoMessage', 'Click in a part.']]);
        expect(asked.splice(0)).toEqual([['frame1', NODE], ['frame1', NODE]]);
    });

    it('says nothing where the product does not, and asks nothing of a click that makes a node', () => {
        for (const refusals of [undefined, [words('a', undefined)], [words('a', ' ')]]) {
            clicked(diagram({}), NODE, AT, AT, refusals);
        }
        asked.length = 0;
        expect(clicked(diagram(TAKES), NODE, AT, AT, [words('a', 'No.')])).toHaveLength(1);
        expect(said()).toEqual([]);
        expect(asked).toEqual([]);
    });

    it('has the tool that explains it in every diagram', () => {
        const bound = new Map<unknown, unknown>();
        const syntax = (id: unknown): any => new Proxy({}, { get: (_target, name) => (to: unknown) => { if (name === 'to') { bound.set(id, to); } return syntax(id); } });
        (diagramBaseModule as any).registry(syntax, () => undefined, (id: unknown) => id === NodeCreationTool, syntax);
        expect(bound.get(NodeCreationTool)).toBe(ExplainingNodeCreationTool);
    });
});
