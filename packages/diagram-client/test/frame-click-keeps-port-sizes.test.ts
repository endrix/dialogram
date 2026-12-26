/**
 * A click inside the frame of an `if` or a loop leaves every port as it was.
 *
 * GLSP takes a click on an element it may resize for the start of a resize:
 * it measures the element in the hidden model with everything it holds and
 * applies what it measured. The frames were declared resizable, and a port's
 * measured box is its circle with its name and hit area: applied, the circle
 * grew to half its name's width and left the border, more at each click. The
 * frames are no longer resizable (the server's type hints), and a port keeps
 * the size and place the server gave it whatever is measured.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { WorkflowDiagramTypes } from '@dialogram/shared';
import { ActorNode, StructureArmNode, StructureForeachNode, WorkflowInputPort, WorkflowOutputPort } from '../src/model';
import { NodeSizePreservingBoundsApplicator } from '../src/node-size-preserving-bounds-applicator';

// GLSP's own selection listener and model, not the stub the other tests load.
const require = createRequire(import.meta.url);
const { ChangeBoundsListener } = require('@eclipse-glsp/client/lib/features/tools/change-bounds/change-bounds-tool.js');
const { resizeFeature } = require('@eclipse-glsp/client/lib/features/change-bounds/model.js');
const { LocalRequestBoundsAction } = require('@eclipse-glsp/client/lib/features/bounds/local-bounds.js');
const sprotty = require('@eclipse-glsp/sprotty');

type Box = { x: number; y: number; width: number; height: number };

/** The ids of the ports of a loop's frame (its pins) and of its member. */
const PORTS = ['iter', 'out', 'item', 'double.In', 'double.Out'];

/** A loop's frame, its body and a member, in GLSP's own model, the frame resizable as its type hint says. */
function glspModel(resizable: boolean): { root: any; frame: any } {
    const root = new sprotty.GModelRoot();
    root.id = 'root'; root.type = 'graph';
    const node = (id: string, features: symbol[]): any => {
        const n = new sprotty.GNode();
        n.id = id; n.type = 'node'; n.position = { x: 10, y: 10 }; n.size = { width: 100, height: 100 };
        n.features = new Set(features);
        return n;
    };
    const frame = node('loop', [sprotty.selectFeature, sprotty.boundsFeature, sprotty.layoutContainerFeature, ...(resizable ? [resizeFeature] : [])]);
    const body = node('body', [sprotty.selectFeature, sprotty.boundsFeature]);
    const member = node('double', [sprotty.selectFeature, sprotty.boundsFeature, sprotty.moveFeature]);
    root.add(frame);
    frame.add(body);
    body.add(member);
    for (const id of PORTS) {
        const p = new sprotty.GPort();
        p.id = id; p.type = 'port';
        (id.startsWith('double') ? member : frame).add(p);
    }
    return { root, frame };
}

function port(Kind: typeof WorkflowInputPort, id: string, x: number, y: number): any {
    const p: any = new Kind();
    p.id = id; p.type = Kind === WorkflowInputPort ? WorkflowDiagramTypes.PORT_INPUT : WorkflowDiagramTypes.PORT_OUTPUT;
    p.position = { x, y }; p.size = { width: 9, height: 9 };
    return p;
}

/** The same model in the client's classes: a loop's frame with its pins, its body, and a member with its ports. */
function model(): { root: any; frame: any; ports: any[] } {
    const frame: any = new StructureForeachNode();
    frame.id = 'loop'; frame.position = { x: 40, y: 40 }; frame.size = { width: 260, height: 200 };
    const body: any = new StructureArmNode();
    body.id = 'body'; body.type = WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH; body.position = { x: 10, y: 60 }; body.size = { width: 240, height: 130 };
    const member: any = new ActorNode();
    member.id = 'double'; member.position = { x: 40, y: 20 }; member.size = { width: 140, height: 74 };
    const pins = [port(WorkflowInputPort, 'iter', -4.5, 38), port(WorkflowOutputPort, 'out', 255.5, 38), port(WorkflowInputPort, 'item', -4.5, 62)];
    const own = [port(WorkflowInputPort, 'double.In', -4.5, 30), port(WorkflowOutputPort, 'double.Out', 135.5, 30)];
    member.children = own;
    body.children = [member];
    frame.children = [...pins, body];
    const root = { id: 'root', type: 'graph', children: [frame] };
    return { root, frame, ports: [...pins, ...own] };
}

/** The listener GLSP selects with, its feedback recorded. */
function listener(): { listener: any; requested: any[] } {
    const requested: any[] = [];
    const emitter = (): any => { const e: any = { add: (action: any) => { requested.push(action); return e; }, submit: () => e, dispose: () => undefined }; return e; };
    const tool: any = { createChangeBoundsTracker: () => ({ startTracking: () => undefined, dispose: () => undefined }), createFeedbackEmitter: emitter };
    return { listener: new ChangeBoundsListener(tool), requested };
}

/** What the hidden model measures of each port: its circle, its name and its hit area, from where they start. */
function measured(ports: any[], k: number): { kind: string; bounds: any[] } {
    return { kind: 'computedBounds', bounds: ports.map((p, i) => ({
        elementId: p.id,
        newSize: { width: 22 + 2 * k * (12 + i), height: 2 * k * (6 + i) + 14 },
        newPosition: { x: p.position.x + 9 * k, y: p.position.y + 4 * k }
    })) };
}

const boxes = (ports: any[]): Box[] => ports.map(p => ({ ...p.position, ...p.size }));

describe('a click inside the frame of an if or a loop', () => {
    it('asks for no measure once the frame is not resizable, and for the frame and all it holds while it was', () => {
        for (const resizable of [false, true]) {
            const { root, frame } = glspModel(resizable);
            const { listener: l, requested } = listener();
            l.selectionChanged(root, [frame.id]);
            const asked = requested.filter(a => LocalRequestBoundsAction.is(a));
            expect(asked.map(a => a.elementIDs), String(resizable)).toEqual(resizable ? [[frame.id]] : []);
        }
    });

    it('leaves every port as it was, the frame\'s pins and its members\' ports, through two measures', () => {
        const m = model();
        const before = boxes(m.ports);
        const applicator = new NodeSizePreservingBoundsApplicator();
        for (const k of [1, 2]) {
            (applicator as any).apply(m.root, measured(m.ports, k));
            expect(boxes(m.ports), `measure ${k}`).toEqual(before);
        }
        expect(m.frame.size).toEqual({ width: 260, height: 200 });
    });
});
