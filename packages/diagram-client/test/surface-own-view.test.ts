// @vitest-environment happy-dom
/**
 * A surface with a view of its own (`DiagramSurface.ownView`): the wheel, the
 * drag of the canvas and every Fit are the surface's, and nothing moves the
 * platform's viewport. Run through Sprotty's and GLSP's own listeners and
 * commands, each first over a surface without one, where it moves the
 * viewport as it always did.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CenterAction, FitToScreenAction, MoveViewportAction, SetViewportAction } from '@eclipse-glsp/protocol';
import { ZoomAction } from '@eclipse-glsp/client';
import { frame, probeSurface, withHost, type SurfaceProbe } from './surface-probe';
import { FitClearOfOverlaysCommand } from '../src/fit-clear-of-overlays';
import { SurfaceAwareCenterCommand, ofWholeDrawing } from '../src/viewport-content';
import {
    SurfaceAwareRepositionCommand,
    SurfaceAwareSetViewportCommand,
    SurfaceMoveViewportHandler,
    SurfaceMoveViewportKeyListener,
    SurfaceScrollMouseListener,
    SurfaceZoomHandler,
    SurfaceZoomKeyListener,
    SurfaceZoomMouseListener
} from '../src/surface-gestures';
import { InitialViewportService } from '../src/initial-viewport-service';
import { AnchoredUpdateModelCommand } from '../src/anchored-update-model-command';
import { ViewFollow } from '../src/view-follow';
import { exportSvg, setSvgExportContext } from '../src/svg-export-command';

vi.mock('../src/vscode-ui', () => ({
    VscodeUi: { instance: { post: () => true, quickPick: async () => 'full', onMessage: () => () => undefined } }
}));
vi.mock('../src/svg-export', () => ({ renderedDiagram: () => undefined, extractSvg: () => undefined }));

const ownView = { wheel: () => undefined, pan: () => undefined, fit: () => undefined };
const STILL = { scroll: { x: 0, y: 0 }, zoom: 1 };
const viewportOf = (probe: SurfaceProbe) => ({ scroll: probe.root.scroll, zoom: probe.root.zoom });

/** A command run on the probe's root as the command stack runs it, an animation's last frame at once. */
function run(command: any, probe: SurfaceProbe): void {
    withHost(command, probe).execute({ root: probe.root, duration: 0, modelChanged: { update: () => undefined }, syncer: { isAvailable: () => false } });
}

const mouse = (type: string, init: MouseEventInit & { deltaX?: number; deltaY?: number; deltaMode?: number } = {}): any => {
    const event: any = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    for (const [name, value] of Object.entries({ pageX: init.clientX ?? 0, pageY: init.clientY ?? 0, deltaX: init.deltaX ?? 0, deltaY: init.deltaY ?? 0, deltaMode: init.deltaMode ?? 0 })) {
        Object.defineProperty(event, name, { value });
    }
    return event;
};

afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    delete (globalThis as any).diagramIdentifier;
    setSvgExportContext(undefined);
    document.body.innerHTML = '';
});

describe('the gestures over a surface with a view of its own', () => {
    it('hand it the wheel, with its place, its modifiers and its deltas in CSS pixels, over a node too', () => {
        const probe = probeSurface({ ownView });
        const listener: any = withHost(new SurfaceZoomMouseListener(), probe);
        const event = mouse('wheel', { clientX: 200, clientY: 100, deltaX: 3, deltaY: -40, ctrlKey: true, altKey: true });
        expect(listener.wheel(probe.root, event)).toEqual([]);
        expect(event.defaultPrevented).toBe(true);
        listener.wheel(probe.node, mouse('wheel', { deltaY: 2, deltaMode: 1, shiftKey: true }));
        listener.wheel(probe.root, mouse('wheel', { deltaY: -1, deltaMode: 2 }));
        expect(probe.told('wheel')).toEqual([
            [{ x: 200, y: 100, canvasX: 200, canvasY: 100, button: 0, clickCount: 0, shiftKey: false, ctrlKey: true, altKey: true, metaKey: false }, 3, -40],
            [expect.objectContaining({ shiftKey: true }), 0, 32],
            [expect.anything(), 0, -600]
        ]);
    });

    it('hand it the drag of the canvas, as far as the pointer moved', () => {
        const probe = probeSurface({ ownView });
        const listener: any = withHost(new SurfaceScrollMouseListener(), probe);
        listener.mouseDown(probe.root, mouse('mousedown', { clientX: 100, clientY: 100, buttons: 1 }));
        expect(listener.mouseMove(probe.root, mouse('mousemove', { clientX: 110, clientY: 95, buttons: 1 }))).toEqual([]);
        listener.mouseMove(probe.root, mouse('mousemove', { clientX: 150, clientY: 95, buttons: 1 }));
        listener.mouseUp(probe.root, mouse('mouseup'));
        listener.mouseMove(probe.root, mouse('mousemove', { clientX: 300, clientY: 95 }));
        expect(probe.told('pan')).toEqual([[10, -5], [40, 0]]);
    });

    it('move the viewport, as GLSP has them, over a surface without one', () => {
        const probe = probeSurface();
        const zoom: any = withHost(new SurfaceZoomMouseListener(), probe);
        const scroll: any = withHost(new SurfaceScrollMouseListener(), probe);
        expect(zoom.wheel(probe.root, mouse('wheel', { deltaY: -40 }))).toEqual([expect.objectContaining({ kind: 'viewport' })]);
        scroll.mouseDown(probe.root, mouse('mousedown', { clientX: 100, clientY: 100, buttons: 1 }));
        const [pan] = scroll.mouseMove(probe.root, mouse('mousemove', { clientX: 110, clientY: 95, buttons: 1 }));
        expect(pan.newViewport).toEqual({ scroll: { x: -10, y: 5 }, zoom: 1 });
    });
});

describe('the keys over a surface with a view of its own', () => {
    /**
     * A key pressed over the canvas: what the viewer's key listeners (GLSP's
     * over a surface without a view of its own) make of it, with what GLSP has
     * selected and the grid a product binds, handled as the dispatcher does.
     */
    const press = (probe: SurfaceProbe, code: string, more: KeyboardEventInit = {}, { selected = [] as string[], grid }: { selected?: string[]; grid?: { x: number; y: number } } = {}): any[] => {
        const selectionService = { getSelectedElementIDs: () => selected };
        const move: any = Object.assign(withHost(new SurfaceMoveViewportKeyListener() as any, probe), { selectionService, changeBoundsManager: { usePositionSnap: (event: KeyboardEvent) => !event.shiftKey } }, grid ? { grid } : {});
        const zoom: any = Object.assign(withHost(new SurfaceZoomKeyListener() as any, probe), { selectionService });
        const event = new KeyboardEvent('keydown', { code, key: more.key ?? code, ...more });
        const context = { modelRoot: probe.root, viewport: probe.root };
        const handlers: Record<string, any> = {
            [MoveViewportAction.KIND]: Object.assign(withHost(new SurfaceMoveViewportHandler() as any, probe), { editorContextService: context }),
            [ZoomAction.KIND]: Object.assign(withHost(new SurfaceZoomHandler() as any, probe), { editorContextService: context }),
            [CenterAction.KIND]: { handle: (action: any) => run(new SurfaceAwareCenterCommand(action), probe) }
        };
        return [...move.keyDown(probe.root, event), ...zoom.keyDown(probe.root, event)].map(action => handlers[action.kind]?.handle(action) ?? action);
    };
    const keyed = { ...ownView, zoom: () => undefined, center: () => undefined };

    it('move it: the content goes the other way, a step finer with Shift', () => {
        const probe = probeSurface({ ownView: keyed });
        for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
            press(probe, key);
        }
        press(probe, 'ArrowRight', { shiftKey: true });
        press(probe, 'ArrowUp', { shiftKey: true });
        press(probe, 'ArrowRight', { ctrlKey: true });
        expect(probe.told('pan')).toEqual([[-40, -0], [40, -0], [-0, -40], [-0, 40], [-4, -0], [-0, 4]]);
        // A view the platform moves goes 10 px, as GLSP has it.
        expect(press(probeSurface(), 'ArrowRight')).toEqual([expect.objectContaining({ newViewport: { scroll: { x: 10, y: 0 }, zoom: 1 } })]);
    });

    it('move it by the same steps whatever grid a product binds', () => {
        const probe = probeSurface({ ownView: keyed });
        press(probe, 'ArrowLeft', {}, { grid: { x: 20, y: 25 } });
        press(probe, 'ArrowDown', {}, { grid: { x: 20, y: 25 } });
        press(probe, 'ArrowLeft', { shiftKey: true }, { grid: { x: 20, y: 25 } });
        expect(probe.told('pan')).toEqual([[40, -0], [-0, -40], [4, -0]]);
    });

    it('answer the keys whatever GLSP has selected, which such a view does not show', () => {
        const probe = probeSurface({ ownView: keyed });
        const selected = ['node'];
        press(probe, 'ArrowRight', {}, { selected });
        press(probe, 'Minus', { key: '-' }, { selected });
        press(probe, 'Digit0', { key: '0', ctrlKey: true }, { selected });
        expect([probe.told('pan'), probe.told('zoom'), probe.told('center')]).toEqual([[[-40, -0]], [[0.8]], [[{ x: 0, y: 0, width: 800, height: 600 }]]]);
        // Over a surface without one, GLSP's: what is selected takes the arrows, and Center is its.
        expect(press(probeSurface(), 'ArrowRight', {}, { selected })).toEqual([]);
        expect(press(probeSurface(), 'Digit0', { key: '0', ctrlKey: true }, { selected })).toEqual([expect.objectContaining({ kind: CenterAction.KIND, elementIds: ['node'] })]);
    });

    it('zoom it, by the factor alone', () => {
        const probe = probeSurface({ ownView: keyed });
        press(probe, 'Equal', { key: '+', shiftKey: true });
        press(probe, 'Minus', { key: '-' });
        expect(probe.told('zoom')).toEqual([[1.2], [0.8]]);
        expect(press(probeSurface(), 'Minus', { key: '-' })).toEqual([expect.objectContaining({ newViewport: expect.objectContaining({ zoom: 0.8 }) })]);
    });

    it('do nothing where it has no zoom, and a factor that is none is not handed on', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        press(probeSurface({ ownView }), 'Minus', { key: '-' });
        const probe = probeSurface({ ownView: keyed });
        for (const factor of [0, -1, NaN]) {
            probe.host.zoomOwnView(factor);
        }
        expect(probe.told('zoom')).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it('and Center, asked for by a key or the command, is its center, the free area handed over; not one of an element', () => {
        const probe = probeSurface({ ownView: keyed });
        const center = (ids: string[], on = probe) => run(new SurfaceAwareCenterCommand(CenterAction.create(ids, { animate: false }) as never), on);
        center([]);
        center(['node']);
        expect(probe.told('center')).toEqual([[{ x: 0, y: 0, width: 800, height: 600 }]]);
        expect(() => center([], probeSurface({ ownView }))).not.toThrow();
    });

    it('and a Center of the whole drawing is its Fit', () => {
        const probe = probeSurface({ ownView: keyed });
        run(new SurfaceAwareCenterCommand(ofWholeDrawing(CenterAction.create([], { animate: false })) as never), probe);
        expect([probe.told('fit'), probe.told('center')]).toEqual([[[{ x: 0, y: 0, width: 800, height: 600 }]], []]);
    });
});

describe('what moves the platform\'s viewport leaves it still over a surface with a view of its own', () => {
    const movers: Array<[string, (probe: SurfaceProbe) => void]> = [
        // The arrow keys, the keyboard's zoom and an action's, a node toggled in a model that came whole.
        ['a set viewport', probe => run(new SurfaceAwareSetViewportCommand(SetViewportAction.create('graph', { scroll: { x: 50, y: 60 }, zoom: 2 }, { animate: false }) as never), probe)],
        ['Fit', probe => run(new FitClearOfOverlaysCommand(FitToScreenAction.create([], { animate: false }) as never), probe)],
        ['Center', probe => run(new SurfaceAwareCenterCommand(CenterAction.create(['node'], { animate: false }) as never), probe)],
        ['GLSP\'s reposition', probe => run(new SurfaceAwareRepositionCommand({ kind: 'repositionAction', elementIDs: ['node'] } as never), probe)],
        ['a toggled node kept in place', probe => {
            const command: any = new AnchoredUpdateModelCommand({ kind: 'updateModel', animate: false } as any);
            Object.assign(command, { surfaceHost: probe.host, anchor: { take: () => ({ scroll: { x: 50, y: 60 } }) } });
            command.performUpdate({ ...STILL, id: 'graph' }, probe.root, {});
        }]
    ];

    for (const [what, move] of movers) {
        it(`${what}`, () => {
            const before = probeSurface();
            move(before);
            expect(viewportOf(before)).not.toEqual(STILL);
            const probe = probeSurface({ ownView });
            move(probe);
            expect(viewportOf(probe)).toEqual(STILL);
        });
    }

    it('a model that moves what the reader saw', () => {
        const model = (x: number): any => ({
            id: 'graph', type: 'graph', ...STILL, canvasBounds: { x: 0, y: 0, width: 800, height: 600 },
            children: [{ id: 'a', type: 'node:task', position: { x, y: 100 }, size: { width: 100, height: 60 } }]
        });
        const follow = new ViewFollow();
        expect(follow.follow(model(100), model(2000))).toBeDefined();
        (follow as any).surfaceHost = probeSurface({ ownView }).host;
        expect(follow.follow(model(100), model(2000))).toBeUndefined();
    });

    it('its context: setViewport and reveal dispatch nothing', () => {
        const bounds = { x: 0, y: 0, width: 10, height: 10 };
        const before = probeSurface();
        before.context.setViewport({ scrollX: 5, scrollY: 5, zoom: 2 });
        before.context.reveal(bounds, { fit: true });
        expect(before.dispatched).toHaveLength(2);
        const probe = probeSurface({ ownView });
        probe.context.setViewport({ scrollX: 5, scrollY: 5, zoom: 2 });
        probe.context.reveal(bounds);
        probe.context.reveal(bounds, { fit: true });
        expect(probe.dispatched).toEqual([]);
    });

    it('and it is drawn at 0, 0 and zoom 1, told a new size', () => {
        const probe = probeSurface({ ownView }, { zoom: 3, x: 40, y: 50 });
        probe.root.canvasBounds = { x: 0, y: 0, width: 1000, height: 700 };
        probe.render();
        expect(probe.told('render').map(([viewport]) => viewport)).toEqual([
            expect.objectContaining({ scrollX: 0, scrollY: 0, zoom: 1, width: 800, height: 600 }),
            expect.objectContaining({ scrollX: 0, scrollY: 0, zoom: 1, width: 1000, height: 700 })
        ]);
        expect(probe.context.viewport()).toMatchObject({ scrollX: 0, scrollY: 0, zoom: 1 });
        // A place is the canvas's own, then.
        const clicked = probeSurface({ ownView, click: () => undefined }, { zoom: 3, x: 40, y: 50 });
        clicked.host.click(mouse('mouseup', { clientX: 30, clientY: 20 }));
        expect(clicked.told('click')).toEqual([[expect.objectContaining({ x: 30, y: 20, canvasX: 30, canvasY: 20, clickCount: 1 })]]);
    });
});

describe('every way of asking for a fit is the surface\'s fit', () => {
    const whole = { x: 0, y: 0, width: 800, height: 600 };
    const fit = (probe: SurfaceProbe, action: any) => run(new FitClearOfOverlaysCommand(action), probe);

    it('the palette\'s button, the command and context.fit: one action, the free area handed over', () => {
        const probe = probeSurface({ ownView });
        probe.context.fit();
        expect(probe.dispatched).toEqual([expect.objectContaining({ kind: 'fit' })]);
        fit(probe, probe.dispatched[0]);
        expect(probe.told('fit')).toEqual([[whole]]);
        // An overlay over the left half: the free area is the rest.
        const card = document.createElement('div');
        card.setAttribute('data-canvas-overlay', '');
        card.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
        document.body.appendChild(card);
        fit(probe, probe.dispatched[0]);
        expect(probe.told('fit')[1]).toEqual([{ x: 400, y: 0, width: 400, height: 600 }]);
    });

    it('the first view, once, whichever the profile names, after the first drawing', async () => {
        for (const initialView of [undefined, 'fit', 'center']) {
            (globalThis as any).diagramIdentifier = { clientBehavior: { initialView } };
            const probe = probeSurface({ ownView });
            const first = new InitialViewportService();
            Object.assign(first as any, {
                surfaceHost: probe.host,
                actionDispatcher: { dispatch: async (action: any) => { if (action.kind === 'fit') { fit(probe, action); } } }
            });
            (first as any).listen();
            first.arm(probe.root);
            probe.render();
            probe.render();
            await frame();
            expect(probe.calls.map(([hook]) => hook)).toEqual(['render', 'fit']);
        }
    });

    it('waits for a canvas with a size', () => {
        const probe = probeSurface({ ownView });
        probe.root.canvasBounds = { x: 0, y: 0, width: 0, height: 0 };
        fit(probe, FitToScreenAction.create([]));
        expect(probe.told('fit')).toEqual([]);
    });

    it('but not the export, which draws everything and could not put the surface\'s view back', async () => {
        const exported = async (probe: SurfaceProbe): Promise<string[]> => {
            const kinds: string[] = [];
            setSvgExportContext({ dispatcher: { dispatch: async (action: any) => { kinds.push(action.kind); } } as any, root: () => probe.root });
            await exportSvg({ element: () => undefined });
            return kinds;
        };
        expect(await exported(probeSurface())).toContain('fit');
        window.dispatchEvent(new Event('pagehide'));
        expect(await exported(probeSurface({ ownView }))).not.toContain('fit');
    });

    it('a surface whose view throws is warned of, and the diagram goes on', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const probe = probeSurface({ ownView: { ...ownView, fit: () => { throw new Error('no data'); } } });
        fit(probe, FitToScreenAction.create([]));
        expect(warn).toHaveBeenCalledWith('[dialogram] surface probe: ownView.fit failed:', expect.any(Error));
        warn.mockRestore();
    });
});
