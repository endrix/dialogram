/**
 * A surface host on a page, with a probe surface that records what it is
 * told, over a root Sprotty's own commands and listeners take for a viewport.
 * For the tests of what the viewer does over a surface.
 */
import { createRequire } from 'node:module';
import { DiagramSurfaceHost } from '../src/diagram-surface-host';
import type { DiagramSurface, DiagramSurfaceContext } from '../src/diagram-surface';

const requireSprotty = createRequire(createRequire(import.meta.url).resolve('@eclipse-glsp/client'));
const { SModelRootImpl } = requireSprotty('sprotty/lib/base/model/smodel');
const { viewportFeature } = requireSprotty('sprotty/lib/features/viewport/model');

export const VIEWER_OPTIONS = {
    baseDiv: 'diagram',
    zoomLimits: { min: 0.1, max: 20 },
    horizontalScrollLimits: { min: -100000, max: 100000 },
    verticalScrollLimits: { min: -100000, max: 100000 }
};

export interface SurfaceProbe {
    host: DiagramSurfaceHost;
    root: any;
    /** A node of the graph, selected, which can be moved; out of sight. */
    node: any;
    context: DiagramSurfaceContext;
    /** Every call of a member of the surface given, in order. */
    calls: Array<[hook: string, ...args: any[]]>;
    dispatched: any[];
    /** One render, as Sprotty does it. */
    render(): void;
    /** The calls of one hook, without its name. */
    told(hook: string): any[][];
}

/**
 * Mount a surface with these members, each wrapped to record its calls. A
 * member of `ownView` is recorded under its own name (`wheel`, `pan`, `fit`).
 */
export function probeSurface(members: Partial<DiagramSurface> = {}, viewport = { zoom: 1, x: 0, y: 0 }): SurfaceProbe {
    document.getElementById('diagram')?.remove();
    document.body.insertAdjacentHTML('beforeend', '<div id="diagram"><svg class="sprotty-graph"></svg></div>');
    const calls: SurfaceProbe['calls'] = [];
    const recorded = (over: object): any => Object.fromEntries(Object.entries(over).map(([name, member]) => [name, typeof member === 'function'
        ? (...args: unknown[]) => { calls.push([name, ...args]); return (member as (...a: unknown[]) => unknown)(...args); }
        : member]));
    let context!: DiagramSurfaceContext;
    const surface: DiagramSurface = {
        id: 'probe',
        mount: c => { context = c; return document.createElement('canvas'); },
        ...recorded({ render: () => undefined, ...members }),
        ...(members.ownView ? { ownView: recorded(members.ownView) } : {})
    };
    const root: any = Object.assign(Object.create(SModelRootImpl.prototype), {
        id: 'graph',
        type: 'graph',
        features: new Set([viewportFeature]),
        zoom: viewport.zoom,
        scroll: { x: viewport.x, y: viewport.y },
        canvasBounds: { x: 0, y: 0, width: 800, height: 600 },
        args: {},
        children: []
    });
    const node: any = { id: 'node', type: 'node:task', parent: root, root, hasFeature: () => true, selected: true, bounds: { x: 3000, y: 2000, width: 100, height: 50 } };
    const all = new Map<string, any>([['graph', root], ['node', node]]);
    Object.defineProperty(root, 'index', { value: { getById: (id: string) => all.get(id), all: () => [...all.values()] } });

    const dispatched: any[] = [];
    const host = new DiagramSurfaceHost();
    Object.assign(host as any, {
        contributedSurfaces: [surface],
        actionDispatcher: { dispatch: async (action: unknown) => { dispatched.push(action); } },
        viewerOptions: VIEWER_OPTIONS
    });
    const render = (): void => {
        host.decorate({}, root);
        host.postUpdate();
    };
    render();
    return { host, root, node, context, calls, dispatched, render, told: hook => calls.filter(call => call[0] === hook).map(call => call.slice(1)) };
}

/** One of the viewer's own parts (a listener, a command) with the host and what else it is injected with. */
export function withHost<T>(part: T, probe: Pick<SurfaceProbe, 'host' | 'root'>): T {
    return Object.assign(part as any, {
        surfaceHost: probe.host,
        viewerOptions: VIEWER_OPTIONS,
        editorContext: { viewport: probe.root }
    });
}

/** Time for what waits for a frame. */
export const frame = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 40));
