/**
 * Orthogonal connector routing via libavoid (Adaptagrams), compiled to WASM.
 *
 * ## Why this exists
 *
 * The diagram needs a router that takes node positions as GIVEN and computes
 * only the edges: after a drag, after a hand-computed placement, and on reopen
 * from a persisted layout. ELK cannot do that job. `elk.algorithm: fixed` looks
 * like it should — it is the one ELK algorithm that honours pre-set coordinates
 * — but it is a PLACEMENT provider, not a router. It reads existing edge
 * sections only to size the graph and hands them back untouched, and it throws
 * outright when an edge has none ("The edge needs to have exactly one edge
 * section. Found: 0"). Its `elk.edgeRouting` option is never consulted.
 *
 * That gap is why this codebase grew three hand-written orthogonal routers.
 * libavoid is the thing they were each approximating: a real connector router
 * that takes fixed obstacles and produces orthogonal routes.
 *
 * ## Why libavoid rather than fixing ours
 *
 * Measured on identical node positions and the identical 58-edge network, per
 * edge-route quality:
 *
 *   router                     crossings   overlaps          bends   length
 *   dialogram Manhattan             285   43 (12758px)         166   59162
 *   libavoid + nudging              239    1 (   40px)          94   55909
 *
 * It wins on every axis at once, and the 12758px of doubled-up line — edges
 * drawn exactly on top of each other — is the defect our `gridRoute` cannot fix
 * because it registers channels without ever offsetting them. libavoid solves
 * that with one option, `nudgeOrthogonalSegmentsConnectedToShapes`.
 *
 * ## Cost
 *
 * Superlinear in connector count, which is why callers should pass only the
 * edges they actually need routed and let the rest stay as they are:
 *
 *   1 edge 3ms · 14 edges (one node's incident set) 10ms · 29 edges 26ms ·
 *   58 edges 337ms · one-time WASM init 30ms
 *
 * A drag reroutes one node's edges, so it lands in the 10ms band.
 *
 * ## Loading
 *
 * `node_modules` is excluded from the .vsix, so the dependency is copied into
 * the bundle output at build time and loaded from there by an absolute path.
 * The import specifier is computed rather than literal so esbuild leaves it
 * alone — the package uses `import.meta.url` internally and cannot survive
 * being inlined into a CJS bundle.
 *
 * Every failure path returns `undefined` rather than throwing: the caller keeps
 * its existing router as a fallback, so a missing or broken WASM build degrades
 * the routing quality instead of breaking the diagram.
 */

import * as path from 'node:path';
import * as url from 'node:url';
import { snapRouteEndpoints } from './persisted-edge-routes';
import { portStubOffsets, portStubKey, type PortStubOffset } from '@dialogram/shared';

export interface RouterPoint {
    x: number;
    y: number;
}

/** A node the router must route around. Absolute, unpadded diagram coordinates. */
export interface RouterObstacle {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

/** One connector, given as the two port anchor points it must join. */
export interface RouterConnector {
    id: string;
    source: RouterPoint;
    target: RouterPoint;
    /** Which side of its node each anchor sits on, so the route can leave along it. */
    sourceSide?: 'WEST' | 'EAST';
    targetSide?: 'WEST' | 'EAST';
    /** How far off its port this end starts, where that is not the call's `portStub`. */
    sourceStub?: number;
    targetStub?: number;
}

export interface LibavoidRoutingOptions {
    /** Clearance kept between a route and a node box. */
    shapeBufferDistance?: number;
    /** Separation between parallel routes sharing a channel. */
    idealNudgingDistance?: number;
    /**
     * How far off the port the route is allowed to start.
     *
     * Port anchors sit only 9px outside their node, which caps how much
     * clearance the router can be given: a buffer at or above that swallows the
     * endpoint and libavoid routes through the node. Clamping the buffer instead
     * makes every route graze the boxes, which reads as edges boxing a node in.
     *
     * So the connector is handed endpoints pushed `portStub` further out along
     * the port's own side, and the short stub back to the real anchor is added
     * afterwards. The endpoints are then far enough out to allow a proper buffer,
     * and the stub is axis-aligned so the result stays orthogonal.
     */
    portStub?: number;
    /**
     * Edges on one port start at one point, so libavoid routes them as one
     * shared path: a trunk with a junction where they part, the way a layout
     * draws a fan-in and a schematic draws a bus out of a pin. Off, each edge
     * on a port starts at its own staggered point and is nudged into its own
     * channel, which reads as a comb of parallel lines where edges meet.
     * The shared endpoints are not nudged apart (libavoid's default), so an
     * edge still leaves its port straight.
     */
    sharedPortPaths?: boolean;
}

const DEFAULT_OPTIONS: Required<LibavoidRoutingOptions> = {
    shapeBufferDistance: 15,
    idealNudgingDistance: 8,
    portStub: 20,
    sharedPortPaths: true
};

/** The folders an activation named (`useLibavoidFrom`), in the order given. */
const givenDirs: string[] = [];

/**
 * Where the copied dependency lives, most specific first.
 *
 * `WORKFLOW_DIAGRAM_LIBAVOID_DIR` exists so tests and a dev run can point at
 * `node_modules/libavoid-js/dist` without a build step. Then the folders an
 * activation named, its assets' `dist/libavoid` (the asset contract,
 * scripts/dialogram-assets.mjs), then the folder of the bundle.
 */
export function libavoidCandidateDirs(): string[] {
    const dirs: string[] = [];
    const fromEnv = process.env.WORKFLOW_DIAGRAM_LIBAVOID_DIR;
    if (fromEnv) {
        dirs.push(path.resolve(fromEnv));
    }
    dirs.push(...givenDirs);
    // Bundled extension: esbuild emits to `out/`, the copy step puts it alongside.
    if (typeof __dirname === 'string') {
        dirs.push(path.join(__dirname, 'libavoid'));
        dirs.push(__dirname);
        // A dev run or a test from the sources: the vendored build in the repo.
        dirs.push(path.join(__dirname, '..', '..', '..', '..', 'vendor', 'libavoid'));
    }
    return dirs;
}

type AvoidModule = any;

let loadPromise: Promise<AvoidModule | undefined> | undefined;

/** libavoid from `dir`, or nothing when the folder does not have it. */
async function loadAvoidFrom(dir: string): Promise<AvoidModule | undefined> {
    try {
        // Computed specifier: esbuild does not follow this, which is the point.
        const entry = url.pathToFileURL(path.join(dir, 'libavoid-node.mjs')).href;
        const mod = await import(/* @vite-ignore */ entry);
        const AvoidLib = mod?.AvoidLib ?? mod?.default?.AvoidLib;
        if (!AvoidLib) {
            return undefined;
        }
        await AvoidLib.load(path.join(dir, 'libavoid.wasm'));
        const instance = AvoidLib.getInstance();
        return instance?.Router ? instance : undefined;
    } catch {
        // The next candidate is tried; a total miss falls back to the old router.
        return undefined;
    }
}

async function loadAvoid(): Promise<AvoidModule | undefined> {
    // A folder named while this load runs is tried too, after the others.
    const tried = new Set<string>();
    for (let untried = libavoidCandidateDirs(); untried.length > 0; untried = libavoidCandidateDirs().filter(dir => !tried.has(dir))) {
        for (const dir of untried) {
            tried.add(dir);
            const instance = await loadAvoidFrom(dir);
            if (instance) {
                loadedFrom = dir;
                return instance;
            }
        }
    }
    console.warn('[libavoid-router] libavoid is unavailable; falling back to the built-in router');
    loadFailed = true;
    return undefined;
}

/** Whether the last load found libavoid in none of the folders. */
let loadFailed = false;

/** The folder the module was loaded from. */
let loadedFrom: string | undefined;

/** The folder the server's libavoid was loaded from; none before a load, or when no folder has it. */
export function libavoidLoadedFrom(): string | undefined {
    return loadedFrom;
}

/**
 * Look for the server's libavoid in `dir` too (`libavoid-node.mjs` and
 * `libavoid.wasm`), before the folder of the bundle. An activation names its
 * assets' `dist/libavoid`: a product that bundles the platform ships the
 * files there, and its bundle may be elsewhere. The module is loaded once per
 * process, from the first folder that has it; a folder named after a load
 * that found none is tried on the next route, and one named while a load
 * runs is tried by that load.
 */
export function useLibavoidFrom(dir: string): void {
    const resolved = path.resolve(dir);
    if (givenDirs.includes(resolved)) {
        return;
    }
    givenDirs.push(resolved);
    if (loadFailed) {
        loadFailed = false;
        loadPromise = undefined;
    }
}

/** Resolve the WASM module once per process. */
export function initLibavoid(): Promise<AvoidModule | undefined> {
    if (!loadPromise) {
        loadPromise = loadAvoid();
    }
    return loadPromise;
}

/** Whether routing through libavoid is possible in this process. */
export async function isLibavoidAvailable(): Promise<boolean> {
    return (await initLibavoid()) !== undefined;
}

/**
 * Route `connectors` orthogonally around `obstacles`.
 *
 * Returns a route per connector id, or `undefined` if libavoid is unavailable —
 * the caller is expected to fall back rather than treat this as an error.
 *
 * All obstacles should be passed even when only a few connectors are routed:
 * they are what the routes avoid. Only the connectors passed are solved, and
 * the cost is superlinear in that count, so pass the scoped set.
 */

/**
 * The smallest gap between any connector endpoint and any node box.
 *
 * This is the hard ceiling on `shapeBufferDistance`: a buffer at or above it
 * swallows an endpoint, and libavoid then treats the inside of that node as
 * traversable. Returns Infinity when there is nothing to constrain.
 */

/**
 * Put a route end that libavoid nudged off its port's row back onto it.
 *
 * Edges that start at one point are not nudged apart as shared paths, but the
 * nudging of segments connected to shapes still moves their first segments
 * half a nudging distance each way, and the L back to the anchor then draws a
 * 4px kink a few pixels off the port. A step smaller than the nudging
 * distance is that kink, not a turn; the first segment goes back onto the
 * row, and the bend after it follows, so the edges leave the port together
 * and part where their ways part.
 */
function unkink(points: RouterPoint[], anchor: RouterPoint, nudge: number, atStart: boolean): void {
    if (points.length < 2) {
        return;
    }
    const i0 = atStart ? 0 : points.length - 1;
    const i1 = atStart ? 1 : points.length - 2;
    const step = Math.abs(points[i0].y - anchor.y);
    if (step < 0.01 || step >= nudge || Math.abs(points[i0].y - points[i1].y) > 0.01) {
        return;
    }
    points[i0] = { x: points[i0].x, y: anchor.y };
    points[i1] = { x: points[i1].x, y: anchor.y };
}

/**
 * The corner needed to join a port anchor to the route, when libavoid's end
 * does not sit on the anchor's row. Empty when they already align.
 */
function bridge(anchor: RouterPoint, end: RouterPoint | undefined): RouterPoint[] {
    if (!end || Math.abs(anchor.y - end.y) < 0.01) {
        return [];
    }
    return [{ x: end.x, y: anchor.y }];
}

function minAnchorClearance(
    obstacles: readonly RouterObstacle[],
    connectors: readonly RouterConnector[]
): number {
    let min = Infinity;
    for (const c of connectors) {
        for (const p of [c.source, c.target]) {
            for (const o of obstacles) {
                if (!(o.width > 0) || !(o.height > 0)) {
                    continue;
                }
                // Distance from the point to the rectangle; 0 when inside.
                const dx = Math.max(o.x - p.x, 0, p.x - (o.x + o.width));
                const dy = Math.max(o.y - p.y, 0, p.y - (o.y + o.height));
                const d = Math.hypot(dx, dy);
                if (d < min) {
                    min = d;
                }
            }
        }
    }
    return min;
}

export async function routeOrthogonal(
    obstacles: readonly RouterObstacle[],
    connectors: readonly RouterConnector[],
    options: LibavoidRoutingOptions = {}
): Promise<Map<string, RouterPoint[]> | undefined> {
    if (connectors.length === 0) {
        return new Map();
    }
    const Avoid = await initLibavoid();
    if (!Avoid) {
        return undefined;
    }

    const requested = { ...DEFAULT_OPTIONS, ...options };
    // A connector endpoint that lies inside a shape's clearance region makes
    // libavoid route straight THROUGH that shape. Port anchors sit only half a
    // port's width (4.5px; 5 for a bus) outside their node box, so a buffer of 15 — the value
    // the obstacle padding uses — silently produced routes cutting across the
    // very nodes they attach to. The failure is invisible to any check that
    // excludes an edge's own endpoint nodes, which is how it shipped.
    //
    // Rather than hard-code a number that a future port geometry would
    // invalidate, derive the ceiling from the anchors actually passed in.
    // Push each endpoint out along its port's side before routing; the stub back
    // to the true anchor is re-attached afterwards.
    //
    // With `sharedPortPaths` every edge on a port starts at the same point and
    // libavoid keeps them on one path for as long as they go the same way.
    // Otherwise they are staggered, so they do not all turn on one x, the rule
    // the client's live router shares (`portStubOffsets`).
    const base: PortStubOffset = { distance: requested.portStub, across: 0 };
    const stubs = requested.sharedPortPaths ? new Map<string, PortStubOffset>() : portStubOffsets(
        connectors.flatMap(c => [
            ...(c.sourceSide
                ? [{ id: c.id, end: 'source' as const, ...c.source, side: c.sourceSide, towardY: c.target.y }]
                : []),
            ...(c.targetSide
                ? [{ id: c.id, end: 'target' as const, ...c.target, side: c.targetSide, towardY: c.source.y }]
                : [])
        ]),
        obstacles,
        { portStub: requested.portStub, nudge: requested.idealNudgingDistance }
    );
    const offsetOf = (p: RouterPoint, side: 'WEST' | 'EAST' | undefined, at: PortStubOffset): RouterPoint =>
        side === 'EAST' ? { x: p.x + at.distance, y: p.y + at.across }
            : side === 'WEST' ? { x: p.x - at.distance, y: p.y + at.across }
                : p;
    const stubFor = (id: string, end: 'source' | 'target'): PortStubOffset =>
        stubs.get(portStubKey(id, end)) ?? base;
    const routed = connectors.map(c => ({
        id: c.id,
        source: offsetOf(c.source, c.sourceSide, c.sourceStub === undefined ? stubFor(c.id, 'source') : { distance: c.sourceStub, across: 0 }),
        target: offsetOf(c.target, c.targetSide, c.targetStub === undefined ? stubFor(c.id, 'target') : { distance: c.targetStub, across: 0 })
    }));

    // The ceiling is set by where the router actually starts, i.e. the offset
    // points — not the anchors, which the stub now covers.
    const clearance = minAnchorClearance(obstacles, routed);
    const buffer = Math.max(1, Math.min(requested.shapeBufferDistance, clearance - 1));
    const opts = { ...requested, shapeBufferDistance: buffer };
    // libavoid 0.4.5 exposes flags, parameters and options as flat top-level
    // values. Pinned deliberately — see vendor/libavoid/README.md for the table
    // of what changes if this is ever moved to 0.5.x.
    const orthogonal = Avoid.OrthogonalRouting;
    let router: any;
    try {
        router = new Avoid.Router(orthogonal);
        router.setRoutingParameter(Avoid.shapeBufferDistance, opts.shapeBufferDistance);
        router.setRoutingParameter(Avoid.idealNudgingDistance, opts.idealNudgingDistance);
        // Without this, parallel routes sharing a channel land on identical
        // coordinates: 99 overlapping segment pairs on the reference network,
        // against 1 with it on. The other nudging options change nothing on
        // their own, and `crossingPenalty` is actively harmful — raising it made
        // crossings worse and the solve 200x slower.
        router.setRoutingOption(Avoid.nudgeOrthogonalSegmentsConnectedToShapes, true);

        for (const o of obstacles) {
            if (!(o.width > 0) || !(o.height > 0)) {
                continue;
            }
            new Avoid.ShapeRef(
                router,
                new Avoid.Rectangle(new Avoid.Point(o.x, o.y), new Avoid.Point(o.x + o.width, o.y + o.height))
            );
        }

        const byId = new Map(connectors.map(c => [c.id, c]));
        const refs: Array<{ id: string; ref: any }> = [];
        for (const c of routed) {
            refs.push({
                id: c.id,
                ref: new Avoid.ConnRef(
                    router,
                    new Avoid.ConnEnd(new Avoid.Point(c.source.x, c.source.y)),
                    new Avoid.ConnEnd(new Avoid.Point(c.target.x, c.target.y))
                )
            });
        }

        router.processTransaction();

        const routes = new Map<string, RouterPoint[]>();
        for (const { id, ref } of refs) {
            const polyline = ref.displayRoute();
            const points: RouterPoint[] = [];
            const size = polyline.size();
            for (let i = 0; i < size; i++) {
                const p = polyline.get_ps(i);
                points.push({ x: p.x, y: p.y });
            }
            if (points.length >= 2) {
                // libavoid nudges a route's last segment, which moves the endpoint
                // off the port anchor it was given — measured at up to 15px on a
                // real drag, which reads as the edge coming adrift from its port.
                // Pin both ends back onto the anchors, carrying the adjacent bend
                // so the leading and trailing segments stay orthogonal. This is
                // the same guarantee the ELK path relies on.
                const c = byId.get(id);
                if (!c) {
                    routes.set(id, points);
                    continue;
                }
                // Attach the port anchors to whatever libavoid produced.
                //
                // Deliberately NOT by snapping the route's ends onto the offset
                // points: that drags the adjacent bend, and the offset x is the
                // same for every edge reaching one side of a node, which
                // collapsed three separately nudged channels (x = 292, 300, 308)
                // onto one and drew them as a single thick line.
                //
                // But libavoid also nudges route ends VERTICALLY to separate
                // edges leaving the same port, so its first point rarely sits on
                // the anchor's own line — two edges off one port came back at
                // y = 390 and y = 398 for an anchor at 393.5. Joining anchor to
                // that point directly draws a diagonal.
                //
                // So the join is an L where the lines differ: out along the
                // anchor's row first, then across to meet the route. Orthogonal,
                // and the nudging survives.
                if (opts.sharedPortPaths) {
                    // libavoid lists the points source to target.
                    unkink(points, c.source, opts.idealNudgingDistance, true);
                    unkink(points, c.target, opts.idealNudgingDistance, false);
                }
                const withStubs = [c.source, ...bridge(c.source, points[0]), ...points,
                    ...bridge(c.target, points[points.length - 1]).reverse(), c.target];
                routes.set(id, snapRouteEndpoints(withStubs, c.source, c.target));
            }
        }
        return routes;
    } catch (error) {
        console.warn('[libavoid-router] routing failed; falling back to the built-in router', error);
        return undefined;
    } finally {
        // The router owns every ShapeRef and ConnRef created against it, so this
        // releases the whole transaction's WASM memory. Skipping it leaks on
        // every drag.
        try {
            router?.__destroy__();
        } catch {
            // Nothing useful to do if teardown itself fails.
        }
    }
}
