/**
 * Layout Persistence Service
 * 
 * Manages saving and loading node positions from layout files.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { keptPortOrdersOf, withPortOrderChanges, type PortOrderChanges, type SideOrder } from '../model/definition-port-order';
import { routeKeyWithNodeRenamed } from '../routing/persisted-edge-routes';

/**
 * Layout file schema version.
 * Bump this when the layout file format changes in an incompatible way.
 */
const LAYOUT_VERSION = 1;

/**
 * Node position in the diagram
 */
export interface NodePosition {
    x: number;
    y: number;
}

/**
 * Layout file content structure
 */
export interface LayoutFileContent {
    version: number;
    /** v1/v2 legacy single-network payload */
    networkId?: string;
    nodes?: Record<string, NodePosition>;
    edges?: Record<string, NodePosition[]>;
    /** v3 payload: per-workflow (networkId) snapshots in one file */
    layouts?: Record<string, {
        nodes: Record<string, NodePosition>;
        edges?: Record<string, NodePosition[]>;
        portBuses?: Record<string, string[]>;
        unwrittenStates?: Record<string, NodePosition>;
        pictureRooms?: Record<string, PictureRoomSize>;
    }>;
    /**
     * What the reader chose of the file's view options, by group and item
     * (shared `view-options.ts`): one record for the file, not per network,
     * since a view option is about the file and is the same in each of its
     * views. Kept by every write of the file as it stands.
     */
    viewOptions?: Record<string, Record<string, boolean>>;
    /**
     * The order each definition's ports are drawn in where it is not the
     * source's, by definition key (definition-port-order.ts): one record for
     * the file, so every view drawn from it shows a definition alike. Kept by
     * every write of the file as it stands; a save of the layout says it again.
     */
    portOrders?: Record<string, SideOrder>;
}

type LayoutSnapshot = {
    nodes: Record<string, NodePosition>;
    edges?: Record<string, NodePosition[]>;
    /**
     * The bundles the reader has opened, by node layout key. A bundle not
     * listed is drawn closed, as one port: how every bundle first opens.
     */
    portBuses?: Record<string, string[]>;
    /**
     * The states the reader placed that nothing is written of yet, by name,
     * each where it was placed: the editor holds them until a transition
     * from or to one is written.
     */
    unwrittenStates?: Record<string, NodePosition>;
    /**
     * The room each node showing a picture had when the record was written,
     * by node layout key. A record places nodes and keeps no sizes: this is
     * how an open tells a room that grew since, which makes room around it,
     * from a node the person placed over a picture node, which stays. A
     * record without it was written before, by a build that kept none.
     * Version 1 still: a build that does not know the field reads the
     * record as before and drops the field at its next write, which reads
     * then as a record written before.
     */
    pictureRooms?: Record<string, PictureRoomSize>;
};

/** The size of a picture's room, as `pictureRooms` keeps it. */
export interface PictureRoomSize {
    width: number;
    height: number;
}

/** Picture rooms by node key, each with a finite size; nothing when there are none. */
function normalizePictureRooms(raw: unknown): Record<string, PictureRoomSize> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const out: Record<string, PictureRoomSize> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const width = (value as { width?: unknown } | null)?.width;
        const height = (value as { height?: unknown } | null)?.height;
        if (key.trim() !== '' && typeof width === 'number' && Number.isFinite(width) && typeof height === 'number' && Number.isFinite(height)) {
            out[key] = { width, height };
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/** Unwritten states by name, each with a finite place; nothing when there are none. */
function normalizeUnwrittenStates(raw: unknown): Record<string, NodePosition> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const out: Record<string, NodePosition> = {};
    for (const [name, place] of Object.entries(raw as Record<string, unknown>)) {
        const x = (place as any)?.x;
        const y = (place as any)?.y;
        if (name.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) {
            out[name] = { x, y };
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Open bundles by node, each list sorted and without repeats. An empty record
 * is kept: it says this view has its own choice, every bundle closed, and is
 * not to take a fallback's.
 */
function normalizePortBuses(raw: unknown): Record<string, string[]> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const out: Record<string, string[]> = {};
    for (const [nodeKey, groups] of Object.entries(raw as Record<string, unknown>)) {
        if (nodeKey.trim() === '' || !Array.isArray(groups)) {
            continue;
        }
        const names = [...new Set(groups.filter((g): g is string => typeof g === 'string' && g.trim() !== ''))].sort();
        if (names.length > 0) {
            out[nodeKey] = names;
        }
    }
    return out;
}

function simplifyRoutePoints(points: NodePosition[]): NodePosition[] {
    if (!Array.isArray(points) || points.length <= 1) {
        return points;
    }

    // Keep this fairly conservative: we want to reduce ELK point explosions and
    // floating point noise without destroying intentional manual bends.
    const eps = 0.5;
    const quant = (n: number): number => Math.round(n / eps) * eps;
    const q = (p: NodePosition): NodePosition => ({ x: quant(p.x), y: quant(p.y) });

    const eq = (a: NodePosition, b: NodePosition): boolean =>
        Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

    // 1) Quantize and remove consecutive near-duplicates.
    // The last point is where the route meets its target's port: one within
    // half a pixel of the point before it takes that point's place, so that
    // the route still ends where it ends (the port of a group's frame is put
    // back from it).
    const deduped: NodePosition[] = [];
    points.forEach((raw, index) => {
        const p = q(raw);
        if (deduped.length === 0 || !eq(deduped[deduped.length - 1], p)) {
            deduped.push(p);
        } else if (index === points.length - 1 && deduped.length > 1) {
            deduped[deduped.length - 1] = p;
        }
    });
    if (deduped.length <= 2) {
        return deduped;
    }

    // 2) Remove colinear middle points A->B->C where B lies on line AC.
    const isColinear = (a: NodePosition, b: NodePosition, c: NodePosition): boolean => {
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const bcx = c.x - b.x;
        const bcy = c.y - b.y;
        const cross = abx * bcy - aby * bcx;
        if (Math.abs(cross) > eps) {
            return false;
        }
        // Ensure B is between A and C.
        const acx = c.x - a.x;
        const acy = c.y - a.y;
        const dot = (b.x - a.x) * acx + (b.y - a.y) * acy;
        if (dot < 0) {
            return false;
        }
        const acLen2 = acx * acx + acy * acy;
        return dot <= acLen2;
    };

    const simplified: NodePosition[] = [];
    for (const p of deduped) {
        simplified.push(p);
        while (simplified.length >= 3) {
            const c = simplified[simplified.length - 1];
            const b = simplified[simplified.length - 2];
            const a = simplified[simplified.length - 3];
            if (isColinear(a, b, c)) {
                simplified.splice(simplified.length - 2, 1);
            } else {
                break;
            }
        }
    }

    return simplified;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function normalizeNodePosition(pos: unknown): NodePosition | undefined {
    const x = (pos as any)?.x;
    const y = (pos as any)?.y;
    if (isFiniteNumber(x) && isFiniteNumber(y)) {
        return { x, y };
    }
    return undefined;
}

function normalizeNodePositions(nodes: unknown): Record<string, NodePosition> {
    if (!nodes || typeof nodes !== 'object') {
        return {};
    }
    const result: Record<string, NodePosition> = {};
    for (const [name, pos] of Object.entries(nodes as Record<string, unknown>)) {
        if (typeof name !== 'string' || name.trim() === '') {
            continue;
        }
        const normalized = normalizeNodePosition(pos);
        if (normalized) {
            result[name] = normalized;
        }
    }
    return result;
}

function normalizePoints(points: unknown): NodePosition[] {
    if (!Array.isArray(points)) {
        return [];
    }
    const result: NodePosition[] = [];
    for (const p of points) {
        const x = (p as any)?.x;
        const y = (p as any)?.y;
        if (isFiniteNumber(x) && isFiniteNumber(y)) {
            result.push({ x, y });
        }
    }
    return simplifyRoutePoints(result);
}

/**
 * Service for persisting diagram layout to layout files.
 * Layout is stored in a .layout directory alongside workflow source files.
 */
/**
 * Every service instance alive in this process, so the host can drain their
 * debounced saves when it deactivates ({@link flushLayoutPersistence}). A
 * closed editor needs nothing: its timers still fire. Only the process ending
 * inside the debounce window would lose a save.
 */
const liveServices = new Set<LayoutPersistenceService>();

/**
 * Write out every save still waiting on a debounce timer: in the sessions of
 * `owner`, the activation that ends (the services made with that `owner`),
 * and of every service made without an owner (one a product's module binds
 * itself, say), which may be that activation's too; or, without an owner,
 * in every session of the process. The services of another owner keep
 * their saves on their timers.
 */
export async function flushLayoutPersistence(owner?: object): Promise<void> {
    const services = Array.from(liveServices).filter(service => !owner || service.owner === owner || service.owner === undefined);
    await Promise.all(services.map(service => service.flush()));
}

/**
 * The write in progress to each layout file, in this process. Every save
 * reads the file to merge into it, and two at once would each write what
 * the other replaced. Kept for the process rather than per service: each
 * diagram session has a service of its own, and the host has one for the
 * view options, all writing the same files.
 */
const writesInProgress = new Map<string, Promise<void>>();

/**
 * The layout files a write has failed for, in this process, since the last
 * write to each that worked. A folder that cannot be written (files another
 * party keeps, a tool's output) fails every save and every reopen alike: it is
 * said once, as one line, and said again only after a write there has worked.
 */
const unwritableLayoutFiles = new Set<string>();

/**
 * The codes of a folder the record cannot be made or written in: no right to
 * write (EACCES, EPERM), a read-only file system (EROFS), or a file where a
 * folder is needed (`.layout` made by `mkdir` gives EEXIST, a path through
 * it ENOTDIR) or a folder where the record goes (EISDIR). These fail every
 * save there alike; anything else (a full disk, an I/O error, a bug in what
 * is written) is a fault of its own, said each time with its stack.
 */
const UNWRITABLE_FOLDER_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'EEXIST', 'ENOTDIR', 'EISDIR']);

/** Say once that `layoutPath` cannot be written; the diagram works on without it. */
function layoutWriteFailed(layoutPath: string, error: unknown): void {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (typeof code !== 'string' || !UNWRITABLE_FOLDER_CODES.has(code)) {
        console.error(`Failed to save layout file: ${layoutPath}`, error);
        return;
    }
    if (unwritableLayoutFiles.has(layoutPath)) {
        return;
    }
    unwritableLayoutFiles.add(layoutPath);
    console.warn(`[dialogram] ${layoutPath} could not be written (${code}): the diagram's layout is not kept on disk for this file. Said once.`);
}

/** A write to `layoutPath` worked: a later failure there is said again. */
/**
 * Write a layout file, unless it holds those bytes already: a save that
 * changes nothing (an opening that routes what the record routes, a layout
 * that puts every node where it was) leaves the file, and its time, alone.
 */
async function writeLayoutFile(layoutPath: string, content: LayoutFileContent): Promise<void> {
    const text = JSON.stringify(content, null, 2);
    const before = await fs.readFile(layoutPath, 'utf-8').catch(() => undefined);
    if (before === text) {
        return;
    }
    await fs.mkdir(path.dirname(layoutPath), { recursive: true });
    await fs.writeFile(layoutPath, text, 'utf-8');
}

function layoutWritten(layoutPath: string): void {
    unwritableLayoutFiles.delete(layoutPath);
}

/** The view options a layout file carries, to be written back as they are. */
function viewOptionsOf(data: LayoutFileContent | undefined): Pick<LayoutFileContent, 'viewOptions'> {
    const raw = data?.viewOptions;
    return raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length > 0 ? { viewOptions: raw } : {};
}

/** `record` with its entry `oldKey` under `newKey`, replacing what was there. */
function recordWithKeyRenamed<T>(record: Record<string, T>, oldKey: string, newKey: string): Record<string, T> {
    const renamed: Record<string, T> = {};
    for (const [key, value] of Object.entries(record)) {
        if (key !== oldKey && key !== newKey) {
            renamed[key] = value;
        }
    }
    renamed[newKey] = record[oldKey];
    return renamed;
}

/**
 * A network's layout with the node `oldName` renamed `newName`: its
 * position, the routes of its edges at either end, its open bundles and
 * its picture's room.
 * What is already under the new name is replaced: it belongs to a node of
 * that name that is gone, since a rename to a name the workflow has is
 * refused. `undefined` when the layout has nothing of the node.
 */
function layoutWithNodeRenamed(snapshot: LayoutSnapshot, oldName: string, newName: string): LayoutSnapshot | undefined {
    const has = (record: object | undefined): boolean =>
        !!record && Object.prototype.hasOwnProperty.call(record, oldName);
    let changed = false;
    const renamed: LayoutSnapshot = { ...snapshot };
    if (has(snapshot.nodes)) {
        renamed.nodes = recordWithKeyRenamed(snapshot.nodes, oldName, newName);
        changed = true;
    }
    if (snapshot.portBuses && has(snapshot.portBuses)) {
        renamed.portBuses = recordWithKeyRenamed(snapshot.portBuses, oldName, newName);
        changed = true;
    }
    if (snapshot.pictureRooms && has(snapshot.pictureRooms)) {
        renamed.pictureRooms = recordWithKeyRenamed(snapshot.pictureRooms, oldName, newName);
        changed = true;
    }
    if (snapshot.edges) {
        const kept: Record<string, NodePosition[]> = {};
        const moved: Record<string, NodePosition[]> = {};
        for (const [key, points] of Object.entries(snapshot.edges)) {
            const newKey = routeKeyWithNodeRenamed(key, oldName, newName);
            if (newKey === key) {
                kept[key] = points;
            } else {
                moved[newKey] = points;
            }
        }
        if (Object.keys(moved).length > 0) {
            for (const key of Object.keys(moved)) {
                delete kept[key];
            }
            renamed.edges = { ...kept, ...moved };
            changed = true;
        }
    }
    return changed ? renamed : undefined;
}

/** The kept port orders a layout file carries, to be written back as they are. */
function portOrdersOf(data: LayoutFileContent | undefined): Pick<LayoutFileContent, 'portOrders'> {
    const portOrders = keptPortOrdersOf(data?.portOrders);
    return portOrders ? { portOrders } : {};
}

/** The kept port orders `data` carries with `changes` made, to be written. */
function portOrdersWith(data: LayoutFileContent | undefined, changes: PortOrderChanges | undefined): Pick<LayoutFileContent, 'portOrders'> {
    if (!changes) {
        return portOrdersOf(data);
    }
    const portOrders = withPortOrderChanges(keptPortOrdersOf(data?.portOrders), changes);
    return Object.keys(portOrders).length > 0 ? { portOrders } : {};
}

export class LayoutPersistenceService {
    private pendingSaves = new Map<
        string,
        {
            timeout: NodeJS.Timeout;
            networkId: string;
            positions: Map<string, NodePosition>;
            edgeRoutes?: Map<string, NodePosition[]>;
        }
    >();
    private saveDebounceMs: number;
    /**
     * Which bundles are open, per layout file and network, when the file could
     * not take it (a read-only directory, persistence switched off): the
     * reader's choice still holds for the session.
     */
    private unsavedPortBuses = new Map<string, Record<string, string[]>>();

    /** The rooms each view drew at its last load (`noteDrawnRooms`), by layout path and network. */
    private readonly drawnRooms = new Map<string, Record<string, PictureRoomSize>>();
    /** The same for the states the editor holds (`unwrittenStates`). */
    private unsavedUnwrittenStates = new Map<string, Record<string, NodePosition>>();
    /** The same for the reader's view options, per layout file. */
    private unsavedViewOptions = new Map<string, Record<string, Record<string, boolean>>>();

    /**
     * Nothing is read from or written to the layout files: the profile keeps
     * no record (`StorageRuntimeOptions.keepLayoutRecord: false`), or the process
     * keeps none (`WORKFLOW_DIAGRAM_DISABLE_PERSISTENCE=1`, for debugging and
     * benchmarks). The open bundles, held states and view options are held
     * in memory (the `unsaved` maps above); positions, routes and port
     * orders are not.
     */
    private readonly disablePersistence: boolean;

    /**
     * The activation whose sessions this service serves, when the host named
     * one: {@link flushLayoutPersistence} with that owner writes its saves.
     */
    readonly owner: object | undefined;

    /**
     * @param options.persist `false`: keep no layout record (see
     *   {@link disablePersistence}). Absent or `true`, the record is kept
     *   unless the process says otherwise.
     * @param options.owner the activation the service belongs to ({@link owner}).
     */
    constructor(saveDebounceMs = 500, options: { persist?: boolean; owner?: object } = {}) {
        this.saveDebounceMs = saveDebounceMs;
        this.disablePersistence = options.persist === false || process.env.WORKFLOW_DIAGRAM_DISABLE_PERSISTENCE === '1';
        this.owner = options.owner;
        liveServices.add(this);
    }

    private get disableEdgeRoutePersistence(): boolean {
        return this.disablePersistence || process.env.WORKFLOW_DIAGRAM_DISABLE_EDGE_ROUTE_PERSISTENCE === '1';
    }

    private normalizeLayoutSnapshot(raw: unknown): LayoutSnapshot {
        const r = (raw ?? {}) as Record<string, unknown>;
        const nodes = normalizeNodePositions(r.nodes);
        const edgesRaw = r.edges;
        let edges: Record<string, NodePosition[]> | undefined;
        if (edgesRaw && typeof edgesRaw === 'object' && !this.disableEdgeRoutePersistence) {
            const out: Record<string, NodePosition[]> = {};
            for (const [key, points] of Object.entries(edgesRaw as Record<string, unknown>)) {
                if (typeof key !== 'string' || key.trim() === '') {
                    continue;
                }
                const normalized = normalizePoints(points);
                if (normalized.length > 0) {
                    out[key] = normalized;
                }
            }
            if (Object.keys(out).length > 0) {
                edges = out;
            }
        }
        const portBuses = normalizePortBuses(r.portBuses);
        const unwrittenStates = normalizeUnwrittenStates(r.unwrittenStates);
        const pictureRooms = normalizePictureRooms(r.pictureRooms);
        return {
            nodes,
            ...(edges ? { edges } : {}),
            ...(portBuses ? { portBuses } : {}),
            ...(unwrittenStates ? { unwrittenStates } : {}),
            ...(pictureRooms ? { pictureRooms } : {})
        };
    }

    private normalizeLayoutsFromFile(data: LayoutFileContent): Record<string, LayoutSnapshot> {
        const layouts: Record<string, LayoutSnapshot> = {};

        // Multi-network format (layouts object)
        if (data.layouts && typeof data.layouts === 'object') {
            for (const [networkId, snapshot] of Object.entries(data.layouts)) {
                if (typeof networkId !== 'string' || networkId.trim() === '') {
                    continue;
                }
                layouts[networkId] = this.normalizeLayoutSnapshot(snapshot);
            }
            return layouts;
        }

        // Legacy single-network payload
        if (typeof data.networkId === 'string' && data.networkId.trim() !== '') {
            layouts[data.networkId] = this.normalizeLayoutSnapshot({
                nodes: data.nodes ?? {},
                edges: data.edges
            });
        }

        return layouts;
    }

    private getLayoutDirectoryPath(workflowFilePath: string): string {
        return path.join(path.dirname(workflowFilePath), '.layout');
    }

    /**
     * Get the layout file path for a given CAL source file.
     */
    getLayoutFilePath(workflowFilePath: string): string {
        const base = path.basename(workflowFilePath);
        return path.join(this.getLayoutDirectoryPath(workflowFilePath), `${base}.layout.json`);
    }

    private async readLayoutFile(layoutPath: string): Promise<LayoutFileContent | undefined> {
        try {
            const content = await fs.readFile(layoutPath, 'utf-8');
            return JSON.parse(content) as LayoutFileContent;
        } catch {
            return undefined;
        }
    }

    /**
     * Previous layout file paths for backward compatibility.
     */
    private getLegacyLayoutFilePaths(workflowFilePath: string): string[] {
        const dir = path.dirname(workflowFilePath);
        const base = path.basename(workflowFilePath);
        return [
            path.join(dir, `.${base}.layout.json`),
            `${workflowFilePath}.layout.json`
        ];
    }

    private async readAnyLayoutFile(workflowFilePath: string): Promise<LayoutFileContent | undefined> {
        const candidatePaths = [
            this.getLayoutFilePath(workflowFilePath),
            ...this.getLegacyLayoutFilePaths(workflowFilePath)
        ];

        for (const candidatePath of candidatePaths) {
            const data = await this.readLayoutFile(candidatePath);
            if (data) {
                return data;
            }
        }

        return undefined;
    }

    /**
     * Load layout positions for a network from the layout file.
     * Returns undefined if file doesn't exist or is invalid.
     */
    async loadLayout(workflowFilePath: string, networkId: string): Promise<Map<string, NodePosition> | undefined> {
        if (this.disablePersistence) {
            return undefined;
        }

        // Check pending saves first to avoid race conditions (e.g. read-after-write within debounce window)
        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const pending = this.pendingSaves.get(layoutPath);
        if (pending && pending.networkId === networkId) {
            return new Map(pending.positions);
        }

        const snapshot = await this.loadLayoutSnapshot(workflowFilePath, networkId);
        // No positions is no layout, even where the view has saved which
        // bundles are open: a nested view then still takes its fallback's.
        if (!snapshot || Object.keys(snapshot.nodes).length === 0) {
            return undefined;
        }

        const positions = new Map<string, NodePosition>();
        const normalizedNodes = normalizeNodePositions(snapshot.nodes);
        for (const [name, pos] of Object.entries(normalizedNodes)) {
            positions.set(name, pos);
        }
        return positions;
    }

    /**
     * Load persisted edge routing points for a network, if present.
     */
    async loadEdgeRoutes(workflowFilePath: string, networkId: string): Promise<Map<string, NodePosition[]> | undefined> {
        if (this.disableEdgeRoutePersistence) {
            return undefined;
        }

        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const pending = this.pendingSaves.get(layoutPath);
        
        if (pending && pending.networkId === networkId && pending.edgeRoutes) {
             return new Map(pending.edgeRoutes);
        }
        
        // If pending exists but has no routes, it implies "preserve disk routes", so we fall through to read disk.
        // However, if we just want routes, checking disk is safe unless we deleted them?
        // Wait, if pending.edgeRoutes is undefined, it means "unchanged". 
        // If pending.edgeRoutes IS defined (e.g. empty map), we returned it above.
        
        const snapshot = await this.loadLayoutSnapshot(workflowFilePath, networkId);
        if (!snapshot || !snapshot.edges) {
            return undefined;
        }
        const routes = new Map<string, NodePosition[]>();
        for (const [key, points] of Object.entries(snapshot.edges)) {
            const normalized = normalizePoints(points);
            if (normalized.length > 0) {
                routes.set(key, normalized);
            }
        }
        return routes.size > 0 ? routes : undefined;
    }

    /**
     * Save layout positions for a network.
     * Debounces saves to avoid excessive writes.
     */
    saveLayout(
        workflowFilePath: string,
        networkId: string,
        positions: Map<string, NodePosition>,
        edgeRoutes?: Map<string, NodePosition[]>
    ): void {
        if (this.disablePersistence) {
            return;
        }

        const layoutPath = this.getLayoutFilePath(workflowFilePath);

        // Cancel any pending save for this file
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
        }

        const positionsSnapshot = new Map(positions);
        const edgeRoutesSnapshot = edgeRoutes ? new Map(edgeRoutes) : undefined;

        // Schedule debounced save
        const timeout = setTimeout(async () => {
            const current = this.pendingSaves.get(layoutPath);
            this.pendingSaves.delete(layoutPath);
            await this.doSave(
                layoutPath,
                current?.networkId ?? networkId,
                current?.positions ?? positionsSnapshot,
                current?.edgeRoutes ?? edgeRoutesSnapshot
            );
        }, this.saveDebounceMs);

        this.pendingSaves.set(layoutPath, {
            timeout,
            networkId,
            positions: positionsSnapshot,
            // Preserve pending edgeRoutes when only positions are updated.
            edgeRoutes: edgeRoutesSnapshot ?? pending?.edgeRoutes,
        });
    }

    /**
     * Immediately save layout (no debounce).
     */
    async saveLayoutImmediate(
        workflowFilePath: string,
        networkId: string,
        positions: Map<string, NodePosition>,
        edgeRoutes?: Map<string, NodePosition[]>,
        portOrders?: PortOrderChanges
    ): Promise<void> {
        if (this.disablePersistence) {
            return;
        }

        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        
        // Cancel any pending debounced save
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pendingSaves.delete(layoutPath);
        }

        await this.doSave(layoutPath, networkId, positions, edgeRoutes, portOrders);
    }

    /** Run `write` once every write to `layoutPath` started before it has finished. */
    private serialized(layoutPath: string, write: () => Promise<void>): Promise<void> {
        const previous = writesInProgress.get(layoutPath) ?? Promise.resolve();
        const next = previous.then(write, write);
        writesInProgress.set(layoutPath, next);
        next.finally(() => {
            if (writesInProgress.get(layoutPath) === next) {
                writesInProgress.delete(layoutPath);
            }
        }).catch(() => {
            // The caller awaits `next` and sees its failure; this chain only tidies up.
        });
        return next;
    }

    private doSave(
        layoutPath: string,
        networkId: string,
        positions: Map<string, NodePosition>,
        edgeRoutes?: Map<string, NodePosition[]>,
        portOrders?: PortOrderChanges
    ): Promise<void> {
        return this.serialized(layoutPath, () => this.writeLayout(layoutPath, networkId, positions, edgeRoutes, portOrders));
    }

    private async writeLayout(
        layoutPath: string,
        networkId: string,
        positions: Map<string, NodePosition>,
        edgeRoutes?: Map<string, NodePosition[]>,
        portOrders?: PortOrderChanges
    ): Promise<void> {
        const nodes: Record<string, NodePosition> = {};
        for (const [name, pos] of positions) {
            if (typeof name !== 'string' || name.trim() === '') {
                continue;
            }
            const normalized = normalizeNodePosition(pos);
            if (normalized) {
                nodes[name] = normalized;
            }
        }

        // Load existing per-network snapshots so we can merge and preserve layouts for other workflows.
        const workflowDir = path.dirname(layoutPath);
        const sourceBaseName = path.basename(layoutPath, '.layout.json');
        const workflowFilePath = path.join(path.dirname(workflowDir), sourceBaseName);

        let existingLayouts: Record<string, LayoutSnapshot> = {};
        const existing = await this.readAnyLayoutFile(workflowFilePath);
        if (existing) {
            existingLayouts = this.normalizeLayoutsFromFile(existing);
        }

        // Preserve existing persisted edge routes for this network when only updating positions.
        let preservedEdges: Record<string, NodePosition[]> | undefined;
        if (!edgeRoutes && !this.disableEdgeRoutePersistence) {
            preservedEdges = existingLayouts[networkId]?.edges;
        }

        let edges: Record<string, NodePosition[]> | undefined;
        if (this.disableEdgeRoutePersistence) {
            edges = undefined;
        } else if (edgeRoutes) {
            const sanitized: Record<string, NodePosition[]> = {};
            for (const [key, points] of edgeRoutes.entries()) {
                const normalized = normalizePoints(points);
                if (typeof key === 'string' && key.trim() !== '' && normalized.length > 0) {
                    sanitized[key] = normalized;
                }
            }
            if (Object.keys(sanitized).length > 0) {
                edges = sanitized;
            }
        } else if (preservedEdges) {
            // `preservedEdges` already went through normalizePoints() (and thus simplification).
            edges = preservedEdges;
        }

        // Which bundles are open, and the states the editor holds, are saved
        // on their own (`savePortBuses`, `saveUnwrittenStates`); a save of
        // positions keeps them as they stand.
        const portBuses = existingLayouts[networkId]?.portBuses;
        const unwrittenStates = existingLayouts[networkId]?.unwrittenStates;
        const pictureRooms = this.drawnRooms.get(`${layoutPath}\u0000${networkId}`) ?? existingLayouts[networkId]?.pictureRooms;
        const mergedLayouts: Record<string, LayoutSnapshot> = {
            ...existingLayouts,
            [networkId]: {
                nodes,
                ...(edges ? { edges } : {}),
                ...(portBuses ? { portBuses } : {}),
                ...(unwrittenStates ? { unwrittenStates } : {}),
                ...(pictureRooms ? { pictureRooms } : {})
            }
        };

        // The kept port orders are the file's: a save that brings the drawing's
        // makes its changes, any other keeps them as they stand.
        const content: LayoutFileContent = {
            version: LAYOUT_VERSION,
            layouts: mergedLayouts,
            ...viewOptionsOf(existing),
            ...portOrdersWith(existing, portOrders)
        };

        try {
            await writeLayoutFile(layoutPath, content);
            layoutWritten(layoutPath);
        } catch (error) {
            layoutWriteFailed(layoutPath, error);
        }
    }

    /**
     * The bundles the reader has opened in a network, by node layout key, or
     * `undefined` when the view has never opened or closed one. An empty map
     * is a choice: every bundle closed.
     */
    async loadPortBuses(workflowFilePath: string, networkId: string): Promise<Map<string, Set<string>> | undefined> {
        const unsaved = this.unsavedPortBuses.get(`${this.getLayoutFilePath(workflowFilePath)}\u0000${networkId}`);
        if (!unsaved && this.disablePersistence) {
            return undefined;
        }
        const portBuses = unsaved ?? (await this.loadLayoutSnapshot(workflowFilePath, networkId))?.portBuses;
        if (!portBuses) {
            return undefined;
        }
        return new Map(Object.entries(portBuses).map(([nodeKey, groups]) => [nodeKey, new Set(groups)]));
    }

    /**
     * Save which bundles are open, for the nodes `byNode` names: each node's
     * list is replaced by its set, and nodes it does not name keep theirs.
     * The caller passes every node the view shows, so a nested view that was
     * showing its fallback's choice saves that choice as its own, with the
     * one change, rather than losing it.
     *
     * A save of positions still waiting on its debounce is written first:
     * written after, it would merge into what this one replaced.
     */
    async savePortBuses(
        workflowFilePath: string,
        networkId: string,
        byNode: ReadonlyMap<string, ReadonlySet<string>>
    ): Promise<void> {
        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const unsavedKey = `${layoutPath}\u0000${networkId}`;
        const merge = (existing: Record<string, string[]> | undefined): Record<string, string[]> => {
            const portBuses: Record<string, string[]> = { ...(existing ?? {}) };
            for (const [nodeKey, groups] of byNode) {
                if (groups.size > 0) {
                    portBuses[nodeKey] = [...groups].sort();
                } else {
                    delete portBuses[nodeKey];
                }
            }
            return portBuses;
        };
        if (this.disablePersistence) {
            this.unsavedPortBuses.set(unsavedKey, merge(this.unsavedPortBuses.get(unsavedKey)));
            return;
        }
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pendingSaves.delete(layoutPath);
            await this.doSave(layoutPath, pending.networkId, pending.positions, pending.edgeRoutes);
        }

        await this.serialized(layoutPath, async () => {
            const existing = await this.readAnyLayoutFile(workflowFilePath);
            const layouts = existing ? this.normalizeLayoutsFromFile(existing) : {};
            const snapshot: LayoutSnapshot = layouts[networkId] ?? { nodes: {} };
            const portBuses = merge(this.unsavedPortBuses.get(unsavedKey) ?? snapshot.portBuses);
            layouts[networkId] = { ...snapshot, portBuses };
            const content: LayoutFileContent = { version: LAYOUT_VERSION, layouts, ...viewOptionsOf(existing), ...portOrdersOf(existing) };
            try {
                await writeLayoutFile(layoutPath, content);
                this.unsavedPortBuses.delete(unsavedKey);
                layoutWritten(layoutPath);
            } catch (error) {
                layoutWriteFailed(layoutPath, error);
                this.unsavedPortBuses.set(unsavedKey, portBuses);
            }
        });
    }

    /**
     * The rooms of the picture nodes of a view as its record keeps them
     * (`LayoutSnapshot.pictureRooms`), or `undefined` for a record that
     * keeps none: one written before, or no record.
     */
    async loadPictureRooms(workflowFilePath: string, networkId: string): Promise<Map<string, PictureRoomSize> | undefined> {
        if (this.disablePersistence) {
            return undefined;
        }
        const rooms = (await this.loadLayoutSnapshot(workflowFilePath, networkId))?.pictureRooms;
        return rooms ? new Map(Object.entries(rooms)) : undefined;
    }

    /**
     * The rooms of the picture nodes a view drew at its last load, by node
     * layout key: every later write of the view's places writes them with
     * the places (`LayoutSnapshot.pictureRooms`), so that the record keeps
     * the rooms its places were written for. Nothing is written here. A
     * drawing with no picture node (none in the view, or the pictures off)
     * notes nothing, and a write keeps the rooms the record had.
     */
    noteDrawnRooms(workflowFilePath: string, networkId: string, rooms: ReadonlyMap<string, PictureRoomSize>): void {
        const key = `${this.getLayoutFilePath(workflowFilePath)}\u0000${networkId}`;
        const kept = normalizePictureRooms(Object.fromEntries(rooms));
        if (kept) {
            this.drawnRooms.set(key, kept);
        } else {
            this.drawnRooms.delete(key);
        }
    }

    /** The states the editor holds in a view, by name, each where it was placed: none when it holds none. */
    async loadUnwrittenStates(workflowFilePath: string, networkId: string): Promise<Map<string, NodePosition>> {
        const unsaved = this.unsavedUnwrittenStates.get(`${this.getLayoutFilePath(workflowFilePath)}\u0000${networkId}`);
        if (!unsaved && this.disablePersistence) {
            return new Map();
        }
        const states = unsaved ?? (await this.loadLayoutSnapshot(workflowFilePath, networkId))?.unwrittenStates;
        return new Map(Object.entries(states ?? {}).map(([name, place]) => [name, { ...place }]));
    }

    /**
     * Save the states the editor holds in a view: `states` replaces what was
     * saved. A save of positions still waiting on its debounce is written
     * first, as for the bundles.
     */
    async saveUnwrittenStates(workflowFilePath: string, networkId: string, states: ReadonlyMap<string, NodePosition>): Promise<void> {
        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const unsavedKey = `${layoutPath}\u0000${networkId}`;
        const record: Record<string, NodePosition> = {};
        for (const [name, place] of states) {
            record[name] = { x: place.x, y: place.y };
        }
        if (this.disablePersistence) {
            this.unsavedUnwrittenStates.set(unsavedKey, record);
            return;
        }
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pendingSaves.delete(layoutPath);
            await this.doSave(layoutPath, pending.networkId, pending.positions, pending.edgeRoutes);
        }
        await this.serialized(layoutPath, async () => {
            const existing = await this.readAnyLayoutFile(workflowFilePath);
            const layouts = existing ? this.normalizeLayoutsFromFile(existing) : {};
            const snapshot: LayoutSnapshot = layouts[networkId] ?? { nodes: {} };
            const { unwrittenStates: _replaced, ...rest } = snapshot;
            layouts[networkId] = Object.keys(record).length > 0 ? { ...rest, unwrittenStates: record } : rest;
            const content: LayoutFileContent = { version: LAYOUT_VERSION, layouts, ...viewOptionsOf(existing), ...portOrdersOf(existing) };
            try {
                await writeLayoutFile(layoutPath, content);
                this.unsavedUnwrittenStates.delete(unsavedKey);
                layoutWritten(layoutPath);
            } catch (error) {
                layoutWriteFailed(layoutPath, error);
                this.unsavedUnwrittenStates.set(unsavedKey, record);
            }
        });
    }

    /**
     * The port orders the file keeps for the definitions drawn from it, by
     * definition key (definition-port-order.ts); none when it keeps none.
     */
    async loadPortOrders(workflowFilePath: string): Promise<Record<string, SideOrder> | undefined> {
        if (this.disablePersistence) {
            return undefined;
        }
        return portOrdersOf(await this.readAnyLayoutFile(workflowFilePath)).portOrders;
    }

    /**
     * What the reader chose of the file's view options, or `undefined` when
     * nothing is kept for it. Read from the layout file, beside the positions.
     */
    async loadViewOptions(workflowFilePath: string): Promise<Record<string, Record<string, boolean>> | undefined> {
        const unsaved = this.unsavedViewOptions.get(this.getLayoutFilePath(workflowFilePath));
        if (unsaved) {
            return unsaved;
        }
        if (this.disablePersistence) {
            return undefined;
        }
        return viewOptionsOf(await this.readAnyLayoutFile(workflowFilePath)).viewOptions;
    }

    /**
     * Keep the reader's view options for the file: `state` replaces what was
     * kept, and an empty one takes the record away. The positions, routes
     * and the rest of each network's layout stay as they are. Where the file
     * cannot take it (a read-only directory, persistence switched off) the
     * choice still holds for the session.
     */
    async saveViewOptions(workflowFilePath: string, state: Record<string, Record<string, boolean>>): Promise<void> {
        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const kept = Object.keys(state).length > 0 ? state : undefined;
        if (this.disablePersistence) {
            this.unsavedViewOptions.set(layoutPath, state);
            return;
        }
        // A save of positions still waiting on its debounce is written first,
        // as for the bundles: written after, it would merge into the old file.
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pendingSaves.delete(layoutPath);
            await this.doSave(layoutPath, pending.networkId, pending.positions, pending.edgeRoutes);
        }
        await this.serialized(layoutPath, async () => {
            const existing = await this.readAnyLayoutFile(workflowFilePath);
            if (!existing && !kept) {
                // Nothing kept and nothing to keep: no file is made for it.
                this.unsavedViewOptions.delete(layoutPath);
                return;
            }
            const layouts = existing ? this.normalizeLayoutsFromFile(existing) : {};
            const content: LayoutFileContent = { version: LAYOUT_VERSION, layouts, ...(kept ? { viewOptions: kept } : {}), ...portOrdersOf(existing) };
            try {
                await writeLayoutFile(layoutPath, content);
                this.unsavedViewOptions.delete(layoutPath);
                layoutWritten(layoutPath);
            } catch (error) {
                layoutWriteFailed(layoutPath, error);
                this.unsavedViewOptions.set(layoutPath, state);
            }
        });
    }

    /**
     * Rename a node in the layout (e.g., when an entity is renamed): its
     * position, the routes of its edges, which are kept under the names of
     * their two ends (`from|outPort|to|inPort`), and its open bundles. With
     * the position alone moved, the edges of a renamed node lost their
     * routes on the next load: their routes were still under the old
     * name, and an edge without a route is routed anew, the bends that
     * were saved for it gone.
     *
     * An edit of the file as it stands, like the bundles' save: a save of
     * positions still waiting on its debounce is written first, then the
     * keys are renamed in one serialized write, in this network only. A
     * debounced save of whole maps read before would have dropped what was
     * saved in between, or another network's save waiting on the same file.
     */
    async renameNode(
        workflowFilePath: string,
        networkId: string,
        oldName: string,
        newName: string
    ): Promise<void> {
        if (oldName === newName) {
            return;
        }
        const layoutPath = this.getLayoutFilePath(workflowFilePath);
        const unsavedKey = `${layoutPath}\u0000${networkId}`;
        const unsavedBuses = this.unsavedPortBuses.get(unsavedKey);
        if (unsavedBuses && Object.prototype.hasOwnProperty.call(unsavedBuses, oldName)) {
            this.unsavedPortBuses.set(unsavedKey, recordWithKeyRenamed(unsavedBuses, oldName, newName));
        }
        if (this.disablePersistence) {
            return;
        }
        const pending = this.pendingSaves.get(layoutPath);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pendingSaves.delete(layoutPath);
            await this.doSave(layoutPath, pending.networkId, pending.positions, pending.edgeRoutes);
        }

        await this.serialized(layoutPath, async () => {
            const existing = await this.readAnyLayoutFile(workflowFilePath);
            const layouts = existing ? this.normalizeLayoutsFromFile(existing) : {};
            const snapshot = layouts[networkId];
            const renamed = snapshot ? layoutWithNodeRenamed(snapshot, oldName, newName) : undefined;
            if (!renamed) {
                return;
            }
            layouts[networkId] = renamed;
            const content: LayoutFileContent = { version: LAYOUT_VERSION, layouts, ...viewOptionsOf(existing), ...portOrdersOf(existing) };
            try {
                await writeLayoutFile(layoutPath, content);
                layoutWritten(layoutPath);
            } catch (error) {
                layoutWriteFailed(layoutPath, error);
            }
        });
    }

    private async loadLayoutSnapshot(workflowFilePath: string, networkId: string): Promise<LayoutSnapshot | undefined> {
        const data = await this.readAnyLayoutFile(workflowFilePath);
        if (!data) {
            return undefined;
        }
        const layouts = this.normalizeLayoutsFromFile(data);
        return layouts[networkId];
    }

    /**
     * Persist every save still waiting on its debounce timer. Called through
     * {@link flushLayoutPersistence} when the host deactivates.
     */
    async flush(): Promise<void> {
        const saves = Array.from(this.pendingSaves.entries());
        this.pendingSaves.clear();
        for (const [, pending] of saves) {
            clearTimeout(pending.timeout);
        }
        await Promise.all(
            saves.map(([layoutPath, pending]) =>
                this.doSave(layoutPath, pending.networkId, pending.positions, pending.edgeRoutes)
            )
        );
    }
}
