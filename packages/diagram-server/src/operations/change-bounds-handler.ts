/**
 * Change Bounds Operation Handler
 *
 * Persists node positions to the layout file when users move nodes.
 */

import 'reflect-metadata';

import { GEdge, GNode, GPort } from '@eclipse-glsp/graph';
import { ChangeBoundsOperation } from '@eclipse-glsp/protocol';
import { DiagramConfiguration, GModelChangeBoundsOperationHandler, GModelSerializer, type Command, type MaybePromise } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import type { Dimension, Point } from '@eclipse-glsp/protocol';
import { edgesAcross, growGroupsToFit, lowerParts, restoreGroupGeometry } from '../server/group-geometry';
import { edgesThroughFrames, frameSizes, makeRoomForFrames } from '../server/frames-beside';
import { isStructureFrame, settleStructureFrames } from '../server/structure-frame-geometry';

import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { LayoutPersistenceService } from '../services/layout-persistence-service';
import { WORKFLOW_NETWORK_MODEL_KEY } from '@dialogram/shared';
import type { WorkflowDiagramModel } from '@dialogram/shared';
import {
    WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND,
    WorkflowRerouteEdgesAvoidOverlapsOperationHandler
} from './reroute-edges-avoid-overlaps-handler';
import { layoutTargetOf } from '../server/layout-target';
import { LayoutRecordingCommand } from '../server/layout-recording-command';
import { collectEdgeRoutes, collectNodePositions, moveAwaited, persistLayout, placeTaken, withAwaitedPlaces } from '../server/layout-snapshot';

@injectable()
export class WorkflowChangeBoundsOperationHandler extends GModelChangeBoundsOperationHandler {
    @inject(LayoutPersistenceService)
    protected layoutPersistence!: LayoutPersistenceService;

    @inject(GModelSerializer)
    protected override serializer!: GModelSerializer;

    @inject(WorkflowRerouteEdgesAvoidOverlapsOperationHandler)
    protected rerouteHandler!: WorkflowRerouteEdgesAvoidOverlapsOperationHandler;

    @inject(DiagramConfiguration)
    @optional()
    protected diagramConfiguration?: DiagramConfiguration;

    /** The groups the last change of bounds grew, whose edges are routed again with the moved nodes'. */
    private grownGroups: GNode[] = [];

    /** The ports the frames of an `if` or a loop moved when the last change of bounds settled them. */
    private settledPorts = new Set<string>();

    /** The parts of a group the last change of bounds took down, under one that grew. */
    private lowered: GNode[] = [];

    /** The nodes a change of bounds moved out of a frame's way, saved with the nodes it moved. */
    private readonly clearedBy = new WeakMap<ChangeBoundsOperation, GNode[]>();

    /**
     * A move changes where a node is, not how big it is. GLSP's handler copies
     * the size the client sends, and a client that measured a node in its
     * hidden model (selection and resize feedback do) sends that measurement:
     * applied, it grew the node for good, and the layout file kept it. A node
     * keeps its own size unless its type is declared resizable, so a resize of
     * a container that allows one still goes through.
     */
    protected override changeElementBounds(elementId: string, newSize: Dimension, newPosition?: Point): void {
        const node = this.modelState.index.findByClass(elementId, GNode);
        const own = node?.size;
        const keepSize = !!node && !!own && own.width > 0 && own.height > 0 && !this.isResizable(node.type);
        super.changeElementBounds(elementId, keepSize ? { ...own } : newSize, newPosition);
    }

    private isResizable(type: string): boolean {
        const hints = (this.diagramConfiguration as any)?.shapeTypeHints as Array<{ elementTypeId: string; resizable?: boolean }> | undefined;
        return hints?.find(hint => hint.elementTypeId === type)?.resizable === true;
    }

    override createCommand(asked: ChangeBoundsOperation): MaybePromise<Command | undefined> {
        const drop = new LayoutRecordingCommand(this.modelState, this.serializer, async () => {
            const operation = this.withoutAwaited(asked);
            this.applyMove(operation);

            // Keyboard moves typically only send ChangeBounds; without an explicit reroute op,
            // edges keep stale routing points (visual glitches). Trigger a canonical incident-edge
            // reroute here, but debounce if a reroute just ran (e.g. after a mouse drag end).
            const lastClientRerouteAtMs = Number(this.modelState.get('workflow.lastClientRerouteAtMs') ?? 0);
            const recent = Number.isFinite(lastClientRerouteAtMs) && Date.now() - lastClientRerouteAtMs < 400;
            // The client's reroute after a drag routes the dragged nodes'
            // edges, not the edges of the pins and members a frame moved.
            const incidentEdgeIds = [...new Set([
                ...this.collectIncidentEdgeIds(operation, recent),
                ...edgesAcross(this.modelState.root, this.lowered).map(edge => edge.id),
                ...(this.grownGroups.length > 0 ? edgesThroughFrames(this.modelState.root).map(edge => edge.id) : [])
            ])];
            if (incidentEdgeIds.length > 0) {
                await this.rerouteHandler.runReroute({
                    isOperation: true,
                    kind: WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND,
                    elementIds: incidentEdgeIds,
                    preview: false,
                    source: 'changeBounds'
                });
            }
            // The groups that hold a moved node are drawn as the next
            // opening draws them, from their members' places and the routes
            // just made (`restoreGroupGeometry`): the record keeps no group's
            // size, and a frame grown by the drop alone would open otherwise.
            const holding = this.groupsHolding(operation);
            if (holding.size > 0) {
                const lowered: GNode[] = [];
                const sizes = frameSizes(this.modelState.root);
                restoreGroupGeometry(this.modelState.root, collectEdgeRoutes(this.modelState.root), holding, lowered);
                // Something went aside for what the routes made of a frame: its edges are routed once more.
                const aside = makeRoomForFrames(this.modelState.root, sizes);
                const through = aside.length > 0 ? edgesAcross(this.modelState.root, aside).map(edge => edge.id) : [];
                if (through.length > 0) {
                    await this.rerouteHandler.runReroute({
                        isOperation: true,
                        kind: WORKFLOW_REROUTE_EDGES_AVOID_OVERLAPS_OPERATION_KIND,
                        elementIds: through,
                        preview: false,
                        source: 'changeBounds'
                    });
                } else if (lowered.length + aside.length > 0) {
                    // A part went down for what the routes made of the one above it.
                    await persistLayout(this.modelState, this.layoutPersistence, { noteInMeta: false });
                }
            }
        }, this.layoutPersistence);
        drop.role = 'drop';
        return drop;
    }

    /**
     * `operation` without the nodes an edit has put elsewhere, which the view
     * is still to be drawn with: they are moved there (`moveAwaited`).
     */
    private withoutAwaited(operation: ChangeBoundsOperation): ChangeBoundsOperation {
        return {
            ...operation,
            newBounds: operation.newBounds.filter(({ elementId, newPosition }) => {
                const node = this.modelState.index.findByClass(elementId, GNode);
                if (!node?.position || !newPosition) {
                    return true;
                }
                const now = this.getAbsolutePosition(node);
                return !moveAwaited(this.modelState, node, { x: now.x + newPosition.x - node.position.x, y: now.y + newPosition.y - node.position.y });
            })
        };
    }

    protected override executeChangeBounds(operation: ChangeBoundsOperation): void {
        super.executeChangeBounds(operation);

        const diagramModel = this.modelState.get(WORKFLOW_NETWORK_MODEL_KEY) as WorkflowDiagramModel | undefined;
        if (!diagramModel) {
            return;
        }

        const { filePath: workflowFilePath, networkId } = layoutTargetOf(diagramModel as any);
        for (const element of operation.newBounds) {
            const node = this.modelState.index.findByClass(element.elementId, GNode);
            if (node) {
                placeTaken(this.modelState, node);
            }
        }

        void (async () => {
            // A view shown on its fallback's layout has no record of its own:
            // the one it takes now is the drawing whole, not the moved node
            // alone (a reopening would find the others without a place).
            const positions = (await this.layoutPersistence.loadLayout(workflowFilePath, networkId)) ?? collectNodePositions(this.modelState.root);

            // The layout file holds absolute positions, so a container that
            // moves (a group) moves everything inside it too: their saved
            // positions follow, or a reopen would put them back where they were
            // and out of the frame.
            const save = (node: GNode): void => {
                const nodeName = this.getNodeName(node);
                if (node.position && nodeName) {
                    const abs = this.getAbsolutePosition(node);
                    positions.set(nodeName, { x: abs.x, y: abs.y });
                }
                for (const child of node.children) {
                    if (child instanceof GNode) {
                        save(child);
                    }
                }
            };
            for (const element of operation.newBounds) {
                const node = this.modelState.index.findByClass(element.elementId, GNode);
                if (node && node.position) {
                    save(node);
                }
            }
            // And the nodes a frame grown by the move pushed out of its way
            // (`applyMove`, which runs before this is reached).
            for (const node of this.clearedBy.get(operation) ?? []) {
                save(node);
            }

            // Only persist positions. Edge routing is handled by the canonical
            // server-side reroute operation (and is skipped for drag previews).
            this.layoutPersistence.saveLayout(workflowFilePath, networkId, withAwaitedPlaces(this.modelState, positions));
        })();
    }

    /**
     * The move itself, before any routing: the nodes where they were dropped
     * (and saved there), the groups grown round them, and the frames of an
     * `if` or a loop settled.
     */
    protected applyMove(operation: ChangeBoundsOperation): void {
        this.executeChangeBounds(operation);
        const sizes = frameSizes(this.modelState.root);
        // A member dragged towards its group's edge takes the frame with it.
        this.grownGroups = [];
        for (const element of operation.newBounds) {
            const node = this.modelState.index.findByClass(element.elementId, GNode);
            if (node) {
                this.grownGroups.push(...growGroupsToFit(node));
            }
        }
        // A member of an `if` or a loop moved: its frames are settled at once
        // as an opening settles them (a member in the padding put at its
        // edge, each frame grown or shrunk round its members, its right-hand
        // pins on its edge), so the drop draws, and saves, what the next
        // opening will.
        this.settledPorts = this.settleFramesOf(operation);
        // The parts under one that grew make room for it, and so does what is beside it.
        this.lowered = lowerParts(this.modelState.root, this.grownGroups);
        if (this.grownGroups.length > 0) {
            this.lowered.push(...makeRoomForFrames(this.modelState.root, sizes).filter(aside => !this.lowered.includes(aside)));
        }
        this.clearedBy.set(operation, [...(this.clearedBy.get(operation) ?? []), ...this.lowered]);
    }

    /** The groups that hold a node `operation` moves, at any depth. */
    private groupsHolding(operation: ChangeBoundsOperation): Set<GNode> {
        const holding = new Set<GNode>();
        for (const element of operation.newBounds) {
            for (let current: any = this.modelState.index.findByClass(element.elementId, GNode)?.parent; current; current = current.parent) {
                if (current instanceof GNode && current.type === WorkflowDiagramTypes.NODE_GROUP) {
                    holding.add(current);
                }
            }
        }
        return holding;
    }

    /**
     * Settle the frames of an `if` or a loop when a node of `operation` lies
     * in one, as an opening does (`settleStructureFrames(root, false)`), and
     * return the ports that moved. Nothing when no moved node is in a frame.
     * A node a grown frame would cover is moved out of its way, the frames
     * that hold the moved nodes keeping their place; its ports are among
     * those returned, and it is saved with the moved nodes.
     */
    private settleFramesOf(operation: ChangeBoundsOperation): Set<string> {
        const moved = new Set<string>();
        const inFrame = operation.newBounds.some(element => {
            for (let current: any = this.modelState.index.findByClass(element.elementId, GNode)?.parent; current; current = current.parent) {
                if (isStructureFrame(current)) {
                    return true;
                }
            }
            return false;
        });
        if (!inFrame) {
            return moved;
        }
        const root: any = this.modelState.root;
        const ports = new Map<string, { port: GPort; at: Point }>();
        const absolute = (element: any): Point => {
            let x = 0;
            let y = 0;
            for (let current = element; current; current = current.parent) {
                x += current.position?.x ?? 0;
                y += current.position?.y ?? 0;
            }
            return { x, y };
        };
        const visit = (element: any): void => {
            if (element instanceof GPort) {
                ports.set(String(element.id), { port: element, at: absolute(element) });
            }
            for (const child of element?.children ?? []) {
                visit(child);
            }
        };
        visit(root);
        const cleared: GNode[] = [];
        settleStructureFrames(root, false, { stay: new Set(operation.newBounds.map(element => element.elementId)), moved: cleared });
        this.clearedBy.set(operation, cleared);
        for (const [id, { port, at }] of ports) {
            const now = absolute(port);
            if (Math.abs(now.x - at.x) > 1e-6 || Math.abs(now.y - at.y) > 1e-6) {
                moved.add(id);
            }
        }
        return moved;
    }

    private collectIncidentEdgeIds(operation: ChangeBoundsOperation, settledOnly = false): string[] {
        const movedNodeIds = new Set<string>();
        for (const b of operation.newBounds) {
            if (b?.elementId && !settledOnly) {
                movedNodeIds.add(b.elementId);
            }
        }

        // Collect all ports belonging to moved nodes.
        const movedPortIds = new Set<string>(this.settledPorts);
        for (const nodeId of movedNodeIds) {
            const node = this.modelState.index.findByClass(nodeId, GNode);
            if (!node) {
                continue;
            }
            const visit = (el: any): void => {
                if (!el) {
                    return;
                }
                if (el instanceof GPort) {
                    movedPortIds.add(String(el.id));
                }
                const children = (el as any).children as any[] | undefined;
                if (Array.isArray(children)) {
                    for (const c of children) {
                        visit(c);
                    }
                }
            };
            visit(node);
        }
        // The ports on a grown group's right-hand side moved with its edge.
        for (const group of settledOnly ? [] : this.grownGroups) {
            for (const child of group.children) {
                if (child instanceof GPort) {
                    movedPortIds.add(String(child.id));
                }
            }
        }
        if (movedPortIds.size === 0) {
            return [];
        }

        // Find all edges attached to any moved port.
        const result: string[] = [];
        const root: any = this.modelState.root;
        const walk = (el: any): void => {
            if (!el) {
                return;
            }
            if (el instanceof GEdge) {
                const sid = (el as any).sourceId as string | undefined;
                const tid = (el as any).targetId as string | undefined;
                if ((typeof sid === 'string' && movedPortIds.has(sid)) || (typeof tid === 'string' && movedPortIds.has(tid))) {
                    result.push(String(el.id));
                }
            }
            const children = (el as any).children as any[] | undefined;
            if (Array.isArray(children)) {
                for (const c of children) {
                    walk(c);
                }
            }
        };
        walk(root);
        return result;
    }

    private getAbsolutePosition(node: GNode): { x: number; y: number } {
        let x = node.position?.x ?? 0;
        let y = node.position?.y ?? 0;

        // GLSP/Sprotty node positions are relative to their parent.
        // Persist absolute positions so nesting (e.g. structure-if containment) doesn't break layout files.
        let parent: any = (node as any).parent;
        while (parent) {
            if (parent instanceof GNode && (parent as any).position) {
                const p = (parent as any).position as { x: number; y: number };
                x += p.x;
                y += p.y;
            }
            parent = parent.parent;
        }

        return { x, y };
    }

    private getNodeName(node: GNode): string | undefined {
        const args = (node as any).args as Record<string, unknown> | undefined;
        if (!args) {
            return undefined;
        }

        // Prefer stable identifiers for persistence.
        const astPath = args[WorkflowDiagramMetadata.AST_PATH];
        if (typeof astPath === 'string' && astPath.trim() !== '') {
            return astPath;
        }

        // Regular entity nodes have ENTITY_NAME
        const entityName = args[WorkflowDiagramMetadata.ENTITY_NAME];
        if (typeof entityName === 'string' && entityName.trim() !== '') {
            return entityName;
        }
        // Boundary ports have PORT_NAME
        const portName = args[WorkflowDiagramMetadata.PORT_NAME];
        if (typeof portName === 'string' && portName.trim() !== '') {
            return portName;
        }
        return undefined;
    }
}
