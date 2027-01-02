/**
 * A command that changes the layout and writes the layout record (a move, a
 * route, a layout), recorded as GLSP records one: its undo and its redo put
 * the model back as a patch. The record is written again after each, with
 * what the model then draws, so that an undone drop, or the nodes a grown
 * frame pushed, are where the window shows them at the next opening too.
 * A write that changes nothing is not made (layout-persistence-service.ts).
 *
 * A command belongs to the view it was made in: the record that view writes
 * (a file and a network; a nested instance's own) and the drawing its patch
 * was taken on. The stack outlives a load (another instance shown in place,
 * a source changed on disk), and a patch names places in the drawing's
 * tree: applied to another drawing, it moves whatever stands there, and
 * writes it into a record that view never had. So an undo or a redo acts
 * only while the view shown is the command's and its drawing holds the
 * same elements in the same order. Else it does nothing, says why
 * (`refusal`), and stays the edit to undo or redo (command-stack.ts): back
 * in its view, it acts.
 *
 * Where groups are edited in the diagram, the view is drawn again after each
 * edit of the source, and an undo of a move made before that is no edit of
 * another drawing. There a patch acts on the drawing it was taken on alone;
 * in one made since, what the command moved goes back by the names a layout
 * file has it under (`putBackByName`), and nothing is refused.
 */
import { CompoundCommand, GModelRecordingCommand, GNode, type Command, type GModelElement, type GModelSerializer, type ModelState } from '@eclipse-glsp/server';
import { editsGroups, WORKFLOW_LAYOUT_PERSISTENCE_KEY, WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import { applyPersistedEdgeRoutes } from '../routing/persisted-edge-routes';
import type { LayoutPersistenceService } from '../services/layout-persistence-service';
import type { CommandThatMayJoin, CommandThatMayRefuse } from './command-stack';
import { drawingShown } from './drawn-layout';
import { withGroupsRenamed } from './frame-places';
import { edgesThroughFrames } from './frames-beside';
import { edgesAcross, edgesOutOfTheirBlock, relativeToParent, restoreGroupGeometry } from './group-geometry';
import { idsToCome, idsUndone } from './group-ids';
import {
    awaitedPlaces, awaitPlace, collectEdgeRoutes, collectNodePositions, movedBack, nodeLayoutKeyOf, persistLayout, withAwaitedPlaces, type LayoutPersistenceMeta, type Point
} from './layout-snapshot';
import { layoutTargetOf } from './layout-target';
import { drawnNodesOf, nodeUnder } from './nodes-of-one-name';

/** What a command is made on: the record the view writes, and the drawing's elements in order. */
interface View {
    target?: string;
    networkId?: string;
    elements: string;
}

/** The absolute places and the routes of a view. */
interface Layout {
    places: Map<string, Point>;
    routes: Map<string, Point[]>;
}

/**
 * What a command changed, as it was and as it is: absolute places, and routes, none where there was or is none.
 * By the keys a layout file has for the source of that time, which an edit not drawn yet can have changed for the groups (`keyToCome`).
 */
interface Changed {
    /** The drawing it was made on. */
    drawing: unknown;
    places: Map<string, [Point, Point]>;
    routes: Map<string, [Point[] | undefined, Point[] | undefined]>;
}

export class LayoutRecordingCommand extends GModelRecordingCommand implements CommandThatMayRefuse, CommandThatMayJoin {
    private made?: View;
    /** Where the nodes that wait for a drawing were to be, and are now, for each that it moved (`moveAwaited`), by key. */
    private awaited: Array<{ key: string; from: Point; to: Point }> = [];
    /** Where groups are edited. */
    private changed?: Changed;
    private left?: string;
    private refusedWith?: string;
    /**
     * A drop (`drop`), or the routes the diagram asks for once a drop has
     * landed (`routesAfterADrop`): the second is one edit with the first.
     */
    role?: 'drop' | 'routesAfterADrop';

    constructor(
        modelState: ModelState,
        serializer: GModelSerializer,
        doExecute: () => void | Promise<void>,
        protected readonly layoutPersistence: LayoutPersistenceService
    ) {
        super(modelState, serializer, doExecute);
    }

    override async execute(): Promise<void> {
        const before = this.viewNow();
        const waited = awaitedPlaces(this.modelState);
        const was = editsGroups(this.modelState.root) ? this.layoutNow() : undefined;
        await super.execute();
        this.changed = was && { drawing: drawingShown(this.modelState), ...changesOf(was, this.layoutNow()) };
        this.awaited = [...awaitedPlaces(this.modelState)].flatMap(([key, { at }]) => {
            const from = waited.get(key)?.at;
            return from && from !== at ? [{ key, from, to: at }] : [];
        });
        this.made = before;
        this.left = this.viewNow().elements;
    }

    override async undo(): Promise<void> {
        await this.putBack('undo', this.left, () => super.undo());
    }

    override async redo(): Promise<void> {
        await this.putBack('redo', this.made?.elements, () => super.redo());
    }

    /**
     * Executed, whether it left the drawing as it was (the routes a drop
     * asks for once more after the drop has routed them): such a command
     * is not put on the stack, where an undo would spend itself on it and
     * show nothing.
     */
    changedNothing(): boolean {
        const patch = (this as unknown as { redoPatch?: unknown[] }).redoPatch;
        return Array.isArray(patch) && patch.length === 0 && this.awaited.length === 0;
    }

    /**
     * Whether it is one edit with `previous`: the routes asked for once the
     * drop just before it, in the same view and on its drawing, has landed.
     * A drop the client sends with others (a compound operation) is the
     * last part of `previous`.
     */
    joins(previous: Command): boolean {
        let last: Command | undefined = previous;
        while (last instanceof CompoundCommand) {
            const parts = (last as unknown as { commands: Command[] }).commands;
            last = parts[parts.length - 1];
        }
        return this.role === 'routesAfterADrop' && last instanceof LayoutRecordingCommand && last.role === 'drop'
            && last.made !== undefined && last.made.target === this.made?.target && last.left === this.made?.elements;
    }

    /** After `undo` or `redo`: true when it did nothing. */
    refused(): boolean {
        return this.refusedWith !== undefined;
    }

    /** After an `undo` or a `redo` that did nothing: why, in words for the person who asked. */
    refusal(): string | undefined {
        return this.refusedWith;
    }

    /** The patch applied, and the record written, while the view is the command's and its drawing the one the patch was taken on (`elements`). */
    private async putBack(phase: 'undo' | 'redo', elements: string | undefined, apply: () => Promise<void>): Promise<void> {
        this.refusedWith = undefined;
        const now = this.viewNow();
        if (this.made && now.target !== this.made.target) {
            this.refusedWith = `Nothing to ${phase} in this view: the last layout change was made in another view (${this.made.networkId}). Open that view to ${phase} it.`;
            return;
        }
        const byName = this.changed !== undefined && this.changed.drawing !== drawingShown(this.modelState);
        if (!byName && elements !== undefined && now.elements !== elements) {
            this.refusedWith = `Cannot ${phase} the last layout change: the diagram has changed since it was made.`;
            return;
        }
        try {
            await (byName ? this.putBackByName(this.changed!, phase) : apply());
        } catch (error) {
            console.warn(`[dialogram] the layout change could not be ${phase === 'undo' ? 'undone' : 'redone'}:`, error);
            this.refusedWith = `Cannot ${phase} the last layout change: the diagram has changed since it was made.`;
            return;
        }
        for (const { key, from, to } of this.awaited) {
            const place = awaitedPlaces(this.modelState).get(key);
            awaitPlace(this.modelState, key, place && { ...place, at: phase === 'undo' ? from : to });
        }
        if (this.changed) {
            const side = phase === 'undo' ? 0 : 1;
            const so = <T>(of: ReadonlyMap<string, readonly [T, T]>): Map<string, T> => new Map([...of].map(([key, sides]) => [key, sides[side]]));
            movedBack(this.modelState, so(this.changed.places), so(this.changed.routes));
        }
        await this.writeRecord();
    }

    /**
     * In a drawing made since: each node the command moved is put where it
     * was (`undo`) or went (`redo`), and its groups hold it there, as a load
     * puts them. Each route it changed is put back too; the edges these no
     * longer fit are routed once the view is sent, as after a load. What is
     * not drawn any more, or waits for its place, has nothing to put back.
     */
    private putBackByName(changed: Changed, phase: 'undo' | 'redo'): void {
        const side = phase === 'undo' ? 0 : 1;
        const root = this.serializer.createRoot(this.serializer.createSchema(this.modelState.root));
        const drawn = drawnNodesOf(root, true);
        const waiting = awaitedPlaces(this.modelState);
        const places = new Map([...changed.places].filter(([key]) => !waiting.has(key)).map(([key, at]) => [nodeUnder(key, drawn)?.key ?? key, at[side]] as const));
        const routes = collectEdgeRoutes(root);
        withGroupsRenamed(changed.routes, idsUndone(idsToCome(this.modelState)))
            .forEach((route, key) => route[side] ? routes.set(key, route[side]) : routes.delete(key));

        const moved: string[] = [];
        const put = (holder: GModelElement, origin: Point): void => holder.children.forEach(child => {
            if (child instanceof GNode) {
                const at = places.get(this.keyToCome(nodeLayoutKeyOf(child)) ?? '');
                if (at) {
                    child.position = relativeToParent(at, origin);
                    moved.push(child.id);
                }
                put(child, { x: origin.x + child.position.x, y: origin.y + child.position.y });
            }
        });
        put(root, { x: 0, y: 0 });
        const lowered: GNode[] = [];
        restoreGroupGeometry(root, routes, undefined, lowered);

        const unrouted = new Set(applyPersistedEdgeRoutes(root, routes));
        for (const edge of [...edgesAcross(root, lowered), ...edgesOutOfTheirBlock(root), ...edgesThroughFrames(root)]) {
            edge.routingPoints = [];
            unrouted.add(edge.id);
        }
        this.modelState.updateRoot(root);
        const meta = this.modelState.get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as LayoutPersistenceMeta | undefined;
        if (meta && unrouted.size > 0) {
            meta.unroutedEdgeIds = [...new Set([...meta.unroutedEdgeIds ?? [], ...unrouted])];
            meta.movedNodeIds = [...new Set([...meta.movedNodeIds ?? [], ...moved])];
        }
    }

    /** The key the next drawing has what the view has under `key` by; none for a group that is in the view alone. */
    private keyToCome(key: string | undefined): string | undefined {
        const ids = idsToCome(this.modelState);
        return key === undefined ? undefined : ids.get(key) ?? ([...ids.values()].includes(key) ? undefined : key);
    }

    /** The places and routes of the view, with the places that wait for the next drawing. */
    private layoutNow(): Layout {
        const root = this.modelState.root;
        const places = new Map([...collectNodePositions(root)].flatMap(([was, at]) => {
            const key = this.keyToCome(was);
            return key === undefined ? [] : [[key, at] as const];
        }));
        return { places: withAwaitedPlaces(this.modelState, places), routes: withGroupsRenamed(collectEdgeRoutes(root), idsToCome(this.modelState)) };
    }

    private viewNow(): View {
        const diagramModel = this.modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as Parameters<typeof layoutTargetOf>[0] | undefined;
        const target = diagramModel ? layoutTargetOf(diagramModel) : undefined;
        return {
            target: target ? `${target.filePath}\n${target.networkId}` : undefined,
            networkId: target?.networkId,
            elements: elementsOf(this.modelState.root)
        };
    }

    private async writeRecord(): Promise<void> {
        try {
            await persistLayout(this.modelState, this.layoutPersistence, { noteInMeta: false });
        } catch (error) {
            console.warn('[dialogram] the layout record could not be written after an undo or a redo:', error);
        }
    }
}

/** What `is` has otherwise than `was`. */
function changesOf(was: Layout, is: Layout): Pick<Changed, 'places' | 'routes'> {
    const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
    return {
        places: new Map([...was.places].flatMap(([key, at]) => {
            const now = is.places.get(key);
            return now && !same(at, now) ? [[key, [at, now]] as const] : [];
        })),
        routes: new Map([...new Set([...was.routes.keys(), ...is.routes.keys()])].flatMap(key =>
            same(was.routes.get(key), is.routes.get(key)) ? [] : [[key, [was.routes.get(key), is.routes.get(key)]] as const]))
    };
}

/** The ids of `root`'s tree, each with how many children it holds, in the order a patch's places count them. */
function elementsOf(root: GModelElement | undefined): string {
    const ids: string[] = [];
    const visit = (element: GModelElement): void => {
        const children = (element as { children?: GModelElement[] }).children ?? [];
        ids.push(`${element.id} ${children.length}`);
        children.forEach(visit);
    };
    if (root) {
        visit(root);
    }
    return ids.join('\n');
}
