/**
 * CAL ELK Layout Engine - Minimal Extension
 * 
 * Extends the standard GlspElkLayoutEngine with only essential customizations:
 * 1. Error resilience: Skip edges with missing endpoints during live editing
 * 2. Auto-sizing: Let ELK compute sizes for compound container nodes
 * 3. Graph direction: Ensure LEFT-TO-RIGHT layout
 * 4. Port labels: Handled by ELK as true port labels (labels on ports)
 * 
 * All layout options are configured via WorkflowLayoutConfigurator (single source of truth).
 */

import { ActionDispatcher, GEdge, GGraph, GLabel, GModelElement, GNode, GPort, GShapeElement, ModelState, Point, findParentByClass } from '@eclipse-glsp/server';
import { StatusAction } from '@eclipse-glsp/protocol';
import { GlspElkLayoutEngine, ElkFactory, ElementFilter, LayoutConfigurator } from '@eclipse-glsp/layout-elk';
import { ElkExtendedEdge, ElkNode, ElkPort, ElkShape } from 'elkjs';
import { injectable } from 'inversify';
import { isBoundaryNodeType, WorkflowDiagramTypes, WORKFLOW_LAYOUT_PERSISTENCE_KEY } from '@dialogram/shared';
import { isUnwiredPin, placeUnwiredPins } from './group-geometry';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata } from '@dialogram/shared';
import {
    AUTOMATON_MARGIN_PX, AUTOMATON_SPREADS, PORT_COLUMN_GAP_PX, automatonClutter, automatonDrawingBox, automatonElkGraph, automatonGeometryInputs,
    automatonPlaces, clearEnough, isStateType, lessCluttered, type Clutter
} from './automaton-layout';

import { snapRouteEndpoints } from '../routing/persisted-edge-routes';
import { drawInSourceOrder, givenPortOrders, gportSide, onePortOrderPerDefinition, portsMayReorder, recordProbe, regridPortRows, type ProbedOrder } from '../model/definition-port-order';
import { FAST_LAYOUT_OPTIONS, countLayoutElements, layoutTierFor, type LayoutGraphSize, type LayoutTier } from './layout-configurator';
import { isRowsLayout } from '../model/group-edges';
import { joinPinToPinEdges, splitPinToPinEdges } from './pin-to-pin-edges';
import { LayoutRefusedError } from './elk-server/switching-elk';
import * as os from 'node:os';
import * as path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

/** Graph layout option: `free` lets a layout choose each node's port order against crossings. */
export const PORT_ORDER_OPTION = 'dialogram.portOrder';
export const PORT_ORDER_FREE = 'free';
/**
 * The ports in the order the source declares them (the Untangled layout).
 * Any other value but `free`, or none, keeps them in the order they are
 * drawn in.
 */
export const PORT_ORDER_DECLARED = 'declared';

/**
 * `elk.layered.priority.direction` of a wire that goes with the flow, in a
 * diagram that has return wires. A handshake's `ready` answers backwards: it
 * leaves an instance on the west, beside the `valid` it answers, and enters
 * the queue on the east, so ELK sees a cycle for every channel and lays one
 * of its wires against the flow. Its greedy cycle breaker counts wires, and a
 * queue drives more than it takes (data, valid, size, ready, space against
 * data, valid, ready), so every queue became a source and every actor a sink:
 * a pipeline came out as a column of queues beside a column of actors. With
 * the data wires at this priority and the return wires at zero, the return
 * wires are the ones laid backwards; a real feedback loop still reverses a
 * data wire, as it must. Measured on a ten-queue, six-actor netlist: two
 * layers at priority 2 and below, eight from 5 up. A diagram without return
 * wires gets no priority at all, so its layout is exactly what it was.
 */
export const FLOW_PRIORITY = '10';

/**
 * Minimal CAL extension of the standard GLSP ELK layout engine.
 * 
 * Key design decisions based on ELK/GLSP best practices:
 * - Port labels are modeled as children of ports so ELK can place them via
 *   `elk.portLabels.*` options.
 * - Ports use FIXED_SIDE constraint so ELK respects input/output sides while
 *   allowing vertical repositioning.
 */
interface Box { x: number; y: number; width: number; height: number }

/** The box around `boxes`; none around none. */
function boxAround(boxes: readonly Box[]): Box | undefined {
    if (boxes.length === 0) {
        return undefined;
    }
    const left = Math.min(...boxes.map(b => b.x));
    const top = Math.min(...boxes.map(b => b.y));
    const right = Math.max(...boxes.map(b => b.x + b.width));
    const bottom = Math.max(...boxes.map(b => b.y + b.height));
    return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Whether a group was laid out as a column (`GROUP_COLUMN`, taken by
 * `arrangeGroupRows`, which marks it `GROUP_ROWS`): its members in one layer.
 */
export function isLaidOutColumn(element: GModelElement): boolean {
    return element.args?.[WorkflowDiagramMetadata.GROUP_COLUMN] === true && element.args?.[WorkflowDiagramMetadata.GROUP_ROWS] === true;
}

/**
 * A column's members on one left line. The layout places each member of a
 * layer by its margin, which its ports stick out by on the left (a node's
 * input, a frame's pin, none for a member with no input): the widest member
 * stands further left than the others when its margin is the smaller one.
 * They move to the rightmost: the room is on their right, the layer being
 * as wide as its widest member with its margins, and the wires' ends follow
 * their ports when the routes are applied (`snapRouteEndpoints`).
 */
export function alignColumn(column: ElkNode, only?: ReadonlySet<string>): void {
    const members = (column.children ?? []).filter(member => only === undefined || only.has(member.id));
    if (members.length < 2) {
        return;
    }
    const left = Math.max(...members.map(member => member.x ?? 0));
    for (const member of members) {
        member.x = left;
    }
}

@injectable()
export class WorkflowElkLayoutEngine extends GlspElkLayoutEngine {

    private readonly debugElkLevel: number = Number(process.env.WORKFLOW_DIAGRAM_DEBUG_ELK ?? '0') || 0;
    private debugDumped: boolean = false;
    private elkInputDumped: boolean = false;
    /** Whether the graph being transformed has a wire that leaves a west port or enters an east port. */
    private hasReturnWires: boolean = false;

    constructor(
        elkFactory: ElkFactory,
        filter: ElementFilter,
        configurator: LayoutConfigurator,
        modelState: ModelState,
        /** Where the fast tier's status message goes; a test may leave it out. */
        private readonly actionDispatcher?: ActionDispatcher
    ) {
        super(elkFactory, filter, configurator, modelState);
    }

    /**
     * The tier the graph lays out in (see the presets in layout-configurator.ts),
     * decided by its node and edge counts alone. Counted on each call: a few
     * thousand elements take microseconds, and the graph changes between layouts.
     */
    private tierOf(root: GModelElement): { size: LayoutGraphSize; tier: LayoutTier } {
        const size = countLayoutElements(root);
        return { size, tier: layoutTierFor(size) };
    }

    /** The network the perf lines name, or the graph's id where no layout meta is set. */
    private networkName(root: GGraph): string {
        const meta = typeof (this.modelState as any).get === 'function'
            ? ((this.modelState as any).get(WORKFLOW_LAYOUT_PERSISTENCE_KEY) as { networkId?: string } | undefined)
            : undefined;
        return meta?.networkId ?? root.id;
    }

    private stringifyLayoutOptions(input: Record<string, unknown> | undefined): Record<string, string> | undefined {
        if (!input || typeof input !== 'object') {
            return undefined;
        }
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(input)) {
            if (k.startsWith('dialogram.')) {
                continue; // the server's own options, see PORT_ORDER_OPTION
            }
            if (typeof v === 'string') {
                out[k] = v;
            } else if (typeof v === 'number' || typeof v === 'boolean') {
                out[k] = String(v);
            } else {
                // ELK JSON importer in GLSP expects layoutOptions to be string-valued.
                // Skip objects/arrays to avoid crashing the importer.
            }
        }
        return Object.keys(out).length > 0 ? out : undefined;
    }

    /**
     * Dump the ELK input graph to JSON so we can inspect exactly what we send to elkjs.
     *
     * Enable with:
     * - WORKFLOW_DIAGRAM_DUMP_ELK_INPUT_JSON=1
     * Optional:
     * - WORKFLOW_DIAGRAM_DUMP_ELK_DIR=/path/to/dir
     * - WORKFLOW_DIAGRAM_DUMP_ELK_INPUT_JSON_ALWAYS=1
     */
    override layout(operation?: any): any {
        const root = this.modelState.root;
        if (!(root instanceof GGraph)) {
            return root;
        }
        const run = async (): Promise<GGraph> => {
            // An automaton is placed, not laid out in layers (automaton-layout.ts);
            // what it works with goes round it.
            const states = this.automatonStates(root);
            if (states) {
                (this as any).elkEdges = [];
                (this as any).idToElkElement = new Map();
                const pinned = this.takePinnedGroups(root, (this as any).transformToElk(root) as ElkNode);
                await this.placeAutomaton(root, states);
                // What the client will draw, loops and labels included: what
                // the ports and the pinned frames keep clear of.
                const transitions = root.children.filter((child): child is GEdge => child instanceof GEdge && child.type === WorkflowDiagramTypes.EDGE_TRANSITION);
                const drawn = automatonDrawingBox(states, transitions);
                const around = this.placeUnitPortsBeside(root, states, drawn);
                if (pinned.length > 0) {
                    await this.layoutPinnedGroups(root, pinned, WorkflowDiagramConstants.GROUP_PIN_GAP_PX, around);
                }
                return root;
            }
            // Always-on breadcrumb beside the `elk=` timing the submission handler
            // prints: which preset this layout ran with, and why.
            const { size, tier } = this.tierOf(root);
            // eslint-disable-next-line no-console
            console.log(`[dialogram perf] layout ${this.networkName(root)}: tier=${tier} nodes=${size.nodes} edges=${size.edges}`);

            // Ports sit on a fixed grid in the order the source declares them, and
            // ELK may not move them (FIXED_POS, see applyShape). On a dense graph that
            // order is what tangles the edges: an input declared first whose producer
            // is laid out last crosses every edge between. The Free Ports layout asks
            // for the order to be chosen first, by a probe layout in which ELK is free
            // to arrange each side's ports against crossings; the ports are then put
            // back on their grid in that order, and the real layout runs as before.
            if (this.portOrderingEnabled(root)) {
                try {
                    await this.orderPortsAgainstCrossings(root, tier);
                } catch (e) {
                    // A probe the engines refused is the layout refused: the
                    // layout after it would ask the server for the same graph
                    // and wait its timeout a second time.
                    if (e instanceof LayoutRefusedError) {
                        throw e;
                    }
                    console.warn('[cal-elk] port ordering skipped:', e);
                }
            } else if (this.portsInSourceOrder(root)) {
                // Untangled lays the ports out as the source declares them: the
                // way back from a Free Ports layout, whose order the save lets go.
                drawInSourceOrder(root);
            }
            // Any other layout keeps the ports in the order they are drawn in: the
            // source's, or the one the diagram keeps for a definition (a Free Ports
            // layout, an untangle applied), which the layout file holds and the
            // model is built in (definition-port-order.ts).

            // Re-implement base `layout` so we can dump the exact object passed to elk.layout().
            (this as any).elkEdges = [];
            (this as any).idToElkElement = new Map();
            const elkGraph = (this as any).transformToElk(root) as ElkNode;

            const shouldDump = process.env.WORKFLOW_DIAGRAM_DUMP_ELK_INPUT_JSON === '1';
            const always = process.env.WORKFLOW_DIAGRAM_DUMP_ELK_INPUT_JSON_ALWAYS === '1';
            if (shouldDump && (always || !this.elkInputDumped)) {
                this.elkInputDumped = true;
                void this.dumpElkInputGraph(elkGraph);
            }

            // Groups pinned to the top are no part of the diagram's flow: they
            // are laid out apart, then put in a band above what the layout made.
            const pinned = this.takePinnedGroups(root, elkGraph);

            // A wire from a frame's pin to another of its pins, laid out inside it.
            const splits = splitPinToPinEdges(elkGraph);
            const result = (await (this as any).elk.layout(elkGraph)) as ElkNode;
            joinPinToPinEdges(result, splits);
            this.applyLayout(result);
            if (pinned.length > 0) {
                await this.layoutPinnedGroups(root, pinned);
            }

            // The fast tier skips crossing minimisation: say so in the diagram's
            // status line, since the result looks nothing like a usual layout.
            if (tier === 'fast' && this.actionDispatcher) {
                const message = `${size.nodes} nodes: laid out roughly. Run Layout for the full layout.`;
                void Promise.resolve(this.actionDispatcher.dispatch(StatusAction.create(message, { severity: 'WARNING', timeout: 10000 })))
                    .catch(e => console.warn('[cal-elk] layout status not shown:', e));
            }
            return root;
        };
        // A layout that fails leaves the diagram as it was. Before ELK is
        // asked, the ports may have been put in another order (Free Ports, or
        // back in the source's): they go back where they were. A layout the
        // engines refused is told where the reader looks, once for the probe,
        // the layout and the band of pinned groups alike. The log is not it.
        const ports = this.portPlaces(root);
        return run().catch(error => {
            for (const [port, position] of ports) {
                port.position = position;
            }
            if (error instanceof LayoutRefusedError && this.actionDispatcher) {
                void Promise.resolve(this.actionDispatcher.dispatch(StatusAction.create(error.message, { severity: 'ERROR' })))
                    .catch(e => console.warn('[cal-elk] layout status not shown:', e));
            }
            throw error;
        });
    }

    /** Where every port of the diagram is drawn on its node. */
    private portPlaces(root: GGraph): Array<[GPort, GPort['position']]> {
        const places: Array<[GPort, GPort['position']]> = [];
        const visit = (element: GModelElement): void => {
            if (element instanceof GPort) {
                places.push([element, element.position ? { ...element.position } : element.position]);
            }
            for (const child of element.children ?? []) {
                visit(child);
            }
        };
        visit(root);
        return places;
    }

    /**
     * The states of the graph when it is an automaton: when every node of it
     * is a state, but for the unit's own ports and the groups pinned above
     * (what the automaton works with: an actor's ports, its state variables,
     * its helpers).
     */
    private automatonStates(root: GGraph): GNode[] | undefined {
        const nodes = root.children.filter((child): child is GNode => child instanceof GNode);
        const states = nodes.filter(node => isStateType(node.type));
        const around = (node: GNode): boolean => this.isUnitPort(node) || this.isPinned(node);
        return states.length > 0 && nodes.every(node => isStateType(node.type) || around(node)) ? states : undefined;
    }

    /** A group pinned out of the diagram's flow: above it (`top`) or on its left (`left`). */
    private isPinned(node: GModelElement): boolean {
        const pin = (node as any).args?.[WorkflowDiagramMetadata.GROUP_PIN];
        return node.type === WorkflowDiagramTypes.NODE_GROUP && (pin === 'top' || pin === 'left');
    }

    private isUnitPort(node: GNode): boolean {
        return isBoundaryNodeType(node.type);
    }

    /**
     * The unit's own ports beside its automaton, as a network's are beside
     * it: the inputs in a column on the left, the outputs on the right, in
     * the order the document has them, centred on the states' height, each
     * column a gap away from what is drawn of the automaton (`drawn`: its
     * loops and labels too). Answers what the automaton and its ports cover.
     */
    private placeUnitPortsBeside(root: GGraph, states: GNode[], drawn: Box | undefined): Box | undefined {
        const ports = root.children.filter((child): child is GNode => child instanceof GNode && this.isUnitPort(child));
        const statesBox = boxAround(states.map(state => ({
            x: state.position?.x ?? 0, y: state.position?.y ?? 0, width: state.size?.width ?? 0, height: state.size?.height ?? 0
        })));
        const box = drawn ?? statesBox;
        if (ports.length === 0 || !box || !statesBox) {
            return box;
        }
        const GAP = PORT_COLUMN_GAP_PX;
        const BETWEEN = 28;
        const middle = statesBox.y + statesBox.height / 2;
        const column = (side: GNode[], x: (port: GNode) => number): void => {
            const height = side.reduce((sum, port) => sum + (port.size?.height ?? 0), 0) + BETWEEN * Math.max(0, side.length - 1);
            let y = middle - height / 2;
            for (const port of side) {
                port.position = { x: Math.round(x(port)), y: Math.round(y) };
                y += (port.size?.height ?? 0) + BETWEEN;
            }
        };
        column(ports.filter(port => port.type === WorkflowDiagramTypes.NODE_BOUNDARY_INPUT), port => box.x - GAP - (port.size?.width ?? 0));
        column(ports.filter(port => port.type === WorkflowDiagramTypes.NODE_BOUNDARY_OUTPUT), () => box.x + box.width + GAP);
        // Nothing left of the margin: move everything right when an input went there.
        const leftmost = Math.min(...[...states, ...ports].map(node => node.position?.x ?? 0));
        const shift = AUTOMATON_MARGIN_PX - leftmost;
        if (shift > 0) {
            for (const node of [...states, ...ports]) {
                node.position = { x: (node.position?.x ?? 0) + shift, y: node.position?.y ?? 0 };
            }
        }
        const moved = { ...box, x: box.x + Math.max(0, shift) };
        return boxAround([moved, ...ports.map(port => ({
            x: port.position?.x ?? 0, y: port.position?.y ?? 0, width: port.size?.width ?? 0, height: port.size?.height ?? 0
        }))]);
    }

    /**
     * Give the states of an automaton their places. Its transitions have no
     * route to make: the client draws them from the states' places, as
     * automatonGeometry does here to see how cluttered a placement is.
     */
    private async placeAutomaton(root: GGraph, states: GNode[]): Promise<void> {
        const edges = root.children
            .filter((child): child is GEdge => child instanceof GEdge && child.type === WorkflowDiagramTypes.EDGE_TRANSITION)
            .map(edge => ({ id: edge.id, sourceId: edge.sourceId, targetId: edge.targetId, args: edge.args as Record<string, unknown> | undefined }));
        // The drawing's inputs at a placement: the client's, from the same builder that bounds the drawing.
        const inputsAt = (places: Map<string, { x: number; y: number }>) => automatonGeometryInputs(
            states.map(state => ({ id: state.id, position: places.get(state.id), size: state.size, args: state.args as Record<string, unknown> | undefined })),
            edges
        );
        // Its transitions, which do not hang on where the states are (a stub names where it leads).
        const { drawn: transitions } = inputsAt(new Map(states.map(state => [state.id, { x: 0, y: 0 }])));
        const placed = states.map(state => ({
            id: state.id,
            width: state.size.width,
            height: state.size.height,
            initial: (state.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.STATE_INITIAL] === true
        }));
        // Spread until it is clear enough, or until spreading further gains nothing; the least cluttered wins.
        let best: { places: Map<string, { x: number; y: number }>; clutter: Clutter; spread: number } | undefined;
        for (const spread of AUTOMATON_SPREADS) {
            const laidOut = (await (this as any).elk.layout(automatonElkGraph(placed, transitions, spread))) as ElkNode;
            const places = automatonPlaces(laidOut);
            const { boxes, drawn } = inputsAt(places);
            const clutter = automatonClutter(boxes, drawn);
            if (best !== undefined && !lessCluttered(clutter, best.clutter)) {
                break;
            }
            best = { places, clutter, spread };
            if (clearEnough(clutter, drawn.length)) {
                break;
            }
        }
        // eslint-disable-next-line no-console
        console.log(`[dialogram perf] layout ${this.networkName(root)}: automaton states=${states.length} transitions=${transitions.length}`
            + ` spread=${best!.spread} overlap=${Math.round(best!.clutter.overlap)} crossings=${best!.clutter.crossings}`);
        const places = best!.places;
        for (const state of states) {
            const place = places.get(state.id);
            if (place) {
                state.position = place;
            }
        }
    }

    /**
     * The pass runs only when a layout asks for it with the graph option
     * `dialogram.portOrder: free` (the Free Ports layout), and only for a layered
     * layout: by default, and after a drag, the ports keep the order the source
     * declares them in.
     */
    private portOrderingEnabled(root: GGraph): boolean {
        const options = (root as any).layoutOptions as Record<string, unknown> | undefined;
        if (options?.[PORT_ORDER_OPTION] !== PORT_ORDER_FREE) {
            return false;
        }
        const algorithm = options?.['elk.algorithm'];
        return algorithm === undefined || algorithm === 'layered';
    }

    /** Whether the layout asks for the ports in the source's order (`dialogram.portOrder: declared`, Untangled). */
    private portsInSourceOrder(root: GGraph): boolean {
        const options = (root as any).layoutOptions as Record<string, unknown> | undefined;
        return options?.[PORT_ORDER_OPTION] === PORT_ORDER_DECLARED;
    }

    /**
     * A node whose ports may change order: every ordinary node. The if and loop
     * containers place their branch ports by index, and a boundary node has one.
     */
    private portsMayReorder(node: GNode): boolean {
        return portsMayReorder(node);
    }

    /**
     * The probe: the same graph with `FIXED_SIDE` on every ordinary node, so that
     * ELK's crossing minimisation orders the ports of each side. Nothing of its
     * result is kept but that order, which `regridPorts` writes back onto the
     * server's rows: one order for all the instances of a definition, as the
     * source declares their ports once (definition-port-order.ts).
     */
    private async orderPortsAgainstCrossings(root: GGraph, tier: LayoutTier): Promise<void> {
        const edges = this.edgeCountByNode(root);
        const given = givenPortOrders((root as any).layoutOptions as Record<string, unknown> | undefined);
        const first = await this.probePortOrders(root, edges, new Set());
        recordProbe(root, first);
        const { orders, shared, unmatched } = onePortOrderPerDefinition(first, given);
        if (unmatched.length > 0) {
            console.warn(`[cal-elk] port orders given for no definition of this diagram: ${unmatched.join(', ')}`);
        }
        for (const [node, order] of orders) {
            this.regridPorts(node, order);
        }
        // The first probe ordered every node's ports against the others' orders
        // as it found them; a definition's instances now share one, so the other
        // nodes' ports are ordered again, around those. Not on the largest
        // diagrams (the fast tier), where each ELK run is what takes the time.
        if (shared.size === 0 || tier === 'fast') {
            return;
        }
        const pinned = new Set([...shared].map(node => node.id));
        for (const entry of await this.probePortOrders(root, edges, pinned)) {
            if (!pinned.has(entry.node.id)) {
                this.regridPorts(entry.node, entry.order);
            }
        }
    }

    /**
     * Each ordinary node's ports, top to bottom, as a layout with `FIXED_SIDE`
     * on it places them: the nodes in `pinned` keep their ports where they are.
     */
    private async probePortOrders(root: GGraph, edges: Map<string, number>, pinned: ReadonlySet<string>): Promise<ProbedOrder[]> {
        (this as any).elkEdges = [];
        (this as any).idToElkElement = new Map();
        const probe = (this as any).transformToElk(root) as ElkNode;
        const free = (n: ElkNode): void => {
            for (const child of n.children ?? []) {
                const el = this.modelState.index.get(child.id);
                if (el instanceof GNode && this.portsMayReorder(el) && !pinned.has(el.id)) {
                    child.layoutOptions = { ...(child.layoutOptions ?? {}), 'elk.portConstraints': 'FIXED_SIDE' };
                    for (const p of child.ports ?? []) {
                        if (p.layoutOptions && 'elk.port.index' in p.layoutOptions) {
                            const { ['elk.port.index']: _index, ...rest } = p.layoutOptions as Record<string, string>;
                            p.layoutOptions = rest;
                        }
                    }
                }
                free(child);
            }
        };
        free(probe);
        const result = (await (this as any).elk.layout(probe)) as ElkNode;
        const probed: ProbedOrder[] = [];
        const read = (n: ElkNode): void => {
            for (const child of n.children ?? []) {
                const el = this.modelState.index.get(child.id);
                if (el instanceof GNode && this.portsMayReorder(el) && child.ports && child.ports.length > 1) {
                    const order = [...child.ports].sort((a, b) => (a.y ?? 0) - (b.y ?? 0)).map(port => port.id);
                    probed.push({ node: el, order, edges: edges.get(el.id) ?? 0 });
                }
                read(child);
            }
        };
        read(result);
        return probed;
    }

    /** How many edges end on each node, on it or on one of its ports. */
    private edgeCountByNode(root: GGraph): Map<string, number> {
        const counts = new Map<string, number>();
        const nodeOf = (id: string): string | undefined => {
            const element = this.modelState.index.get(id);
            const node = element instanceof GPort ? element.parent : element;
            return node instanceof GNode ? node.id : undefined;
        };
        const visit = (element: GModelElement): void => {
            if (element instanceof GEdge) {
                for (const end of [element.sourceId, element.targetId]) {
                    const node = nodeOf(end);
                    if (node !== undefined) {
                        counts.set(node, (counts.get(node) ?? 0) + 1);
                    }
                }
            }
            for (const child of element.children ?? []) {
                visit(child);
            }
        };
        visit(root);
        return counts;
    }

    /** The node's ports take the rows they already occupy, in the order given (port ids, top to bottom). */
    private regridPorts(node: GNode, orderedIds: readonly string[]): void {
        regridPortRows(node, orderedIds);
    }

    private async dumpElkInputGraph(elkGraph: ElkNode): Promise<void> {
        try {
            const dumpDir = process.env.WORKFLOW_DIAGRAM_DUMP_ELK_DIR
                ? path.resolve(process.env.WORKFLOW_DIAGRAM_DUMP_ELK_DIR)
                : path.join(os.tmpdir(), 'cal-elk-dump');
            await mkdir(dumpDir, { recursive: true });

            const ts = new Date().toISOString().replace(/[:.]/g, '-');
            const filePath = path.join(dumpDir, `elk-input-${process.pid}-${ts}.json`);
            await writeFile(filePath, JSON.stringify(elkGraph, null, 2), 'utf8');
            console.info('[cal-elk-debug] wrote ELK input JSON:', filePath);
        } catch (e) {
            console.warn('[cal-elk-debug] failed to write ELK input JSON', e);
        }
    }

    /**
     * Override transformGraph to ensure our layout options are applied.
     * Layout options come from WorkflowLayoutConfigurator - we only add direction propagation here.
     */
    protected override transformGraph(graph: GGraph): ElkNode {
        this.hasReturnWires = this.findChildren(graph, GEdge).some(edge => this.isReturnWire(edge));
        const elkGraph = super.transformGraph(graph) as ElkNode;

        // Forward any runtime-injected layoutOptions (e.g. interactive reroute tweaks).
        // The base engine primarily uses the LayoutConfigurator; we additionally merge
        // `graph.layoutOptions` so operations can temporarily override behavior.
        const graphLayoutOptions = this.stringifyLayoutOptions((graph as any)?.layoutOptions as Record<string, unknown> | undefined);
        if (graphLayoutOptions) {
            elkGraph.layoutOptions = {
                ...(elkGraph.layoutOptions ?? {}),
                ...graphLayoutOptions
            };
            // In the fast tier the preset wins over what a layout set on the
            // graph (Untangled's Brandes-Koepf placement, say): the options it
            // replaces are the ones that take minutes or crash on such a graph.
            if (elkGraph.layoutOptions['elk.algorithm'] === 'layered' && this.tierOf(graph).tier === 'fast') {
                elkGraph.layoutOptions = { ...elkGraph.layoutOptions, ...FAST_LAYOUT_OPTIONS };
            }
        }
        
        // Apply direction to all child nodes to ensure nested hierarchies use RIGHT
        this.applyDirectionToChildren(elkGraph);
        
        return elkGraph;
    }
    
    /**
     * The root's groups pinned to the top (`GROUP_PIN`), taken out of the
     * graph the layout is about to see, in document order. A group an edge
     * crosses or ends at stays in the flow: its edges need it there.
     */
    private takePinnedGroups(root: GGraph, elkGraph: ElkNode): ElkNode[] {
        const pinnedIds = new Set<string>();
        for (const child of root.children) {
            if (!this.isPinned(child)) {
                continue;
            }
            const crossed = ((child as any).children ?? []).some((inner: any) => inner.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY);
            if (!crossed) {
                pinnedIds.add(child.id);
            }
        }
        if (pinnedIds.size === 0 || !elkGraph.children) {
            return [];
        }
        const pinned = elkGraph.children.filter(node => pinnedIds.has(node.id));
        elkGraph.children = elkGraph.children.filter(node => !pinnedIds.has(node.id));
        return pinned;
    }

    /**
     * Lay each pinned group out (its inside, and so its size), then put them
     * round the laid-out diagram: those pinned to the top stacked above it,
     * the first on top, their left edges on the diagram's; those pinned to
     * the left in a column on its left, the first on top, their tops from
     * the diagram's. Routes of edges inside a pinned group move with it.
     *
     * The diagram is what `around` says it covers, when the caller knows
     * (an automaton: its loops and labels stand out of its states). Else its
     * top is its highest node or its highest route, whichever is higher: the
     * layout runs an edge that goes back over the top row, and a band placed
     * from the nodes alone would sit on it. `clearance` is the room between
     * the diagram and the band or the column.
     */
    private async layoutPinnedGroups(root: GGraph, pinned: ElkNode[],
        clearance: number = WorkflowDiagramConstants.GROUP_PIN_GAP_PX, around?: Box): Promise<void> {
        if (around) {
            this.wrapLists(pinned, around.height);
        }
        // (A wire across a frame in a pinned group is laid out inside it too.)
        const bandGraph: ElkNode = {
            id: `${root.id}::pinned`,
            layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'DOWN' },
            children: pinned
        };
        const splits = splitPinToPinEdges(bandGraph);
        const band = (await (this as any).elk.layout(bandGraph)) as ElkNode;
        joinPinToPinEdges(band, splits);
        const pinnedIds = new Set(pinned.map(node => node.id));
        for (const child of band.children ?? []) {
            this.applyLayoutWithOffset(child, { x: 0, y: 0 });
        }

        let left = around?.x ?? Number.POSITIVE_INFINITY;
        let top = around?.y ?? Number.POSITIVE_INFINITY;
        if (!around) {
            // The diagram beside the band: every other node of the root, and
            // the routes of its edges (absolute, like the root's nodes).
            for (const child of root.children) {
                if (child instanceof GNode && !pinnedIds.has(child.id)) {
                    left = Math.min(left, child.position?.x ?? 0);
                    top = Math.min(top, child.position?.y ?? 0);
                }
            }
            if (!Number.isFinite(left)) {
                left = 0;
                top = 0;
            }
            const insidePinned = new Set<string>();
            for (const id of pinnedIds) {
                this.collectIds(this.modelState.index.get(id), insidePinned);
            }
            for (const edge of this.findChildren(this.modelState.root, GEdge)) {
                if (insidePinned.has(edge.sourceId) && insidePinned.has(edge.targetId)) {
                    continue;
                }
                for (const point of Array.isArray(edge.routingPoints) ? edge.routingPoints : []) {
                    if (Number.isFinite(point?.y)) {
                        top = Math.min(top, point.y);
                    }
                }
            }
        }
        const gap = WorkflowDiagramConstants.GROUP_PIN_GAP_PX;
        const groups = pinned
            .map(node => this.modelState.index.get(node.id))
            .filter((group): group is GNode => group instanceof GNode);
        const place = (group: GNode, to: Point): void => {
            const from = { x: group.position?.x ?? 0, y: group.position?.y ?? 0 };
            group.position = to;
            this.moveRoutesInside(group, { x: to.x - from.x, y: to.y - from.y });
        };
        const pinOf = (group: GNode): unknown => (group as any).args?.[WorkflowDiagramMetadata.GROUP_PIN];
        // Above: from the last up, so that the first ends on top.
        let bottom = top - clearance;
        for (const group of groups.filter(g => pinOf(g) === 'top').reverse()) {
            place(group, { x: left, y: bottom - (group.size?.height ?? 0) });
            bottom = (group.position?.y ?? 0) - gap;
        }
        // On the left: from the first down, the column as wide as its widest.
        const column = groups.filter(g => pinOf(g) === 'left');
        const width = Math.max(0, ...column.map(group => group.size?.width ?? 0));
        let y = top;
        for (const group of column) {
            place(group, { x: left - clearance - width, y });
            y += (group.size?.height ?? 0) + gap;
        }
    }

    /**
     * A list pinned on the left that is much taller than the diagram beside
     * it goes on in a second column, and a third, as a page of a table does:
     * its rows in columns of as many rows each, the first column the first
     * rows, so that it is about as tall as the diagram and does not make the
     * whole drawing as tall as itself.
     */
    private wrapLists(pinned: ElkNode[], height: number): void {
        const k = WorkflowDiagramConstants;
        const room = Math.max(8 * k.LIST_ROW_HEIGHT_PX, height - k.GROUP_HEADER_HEIGHT_PX - 16);
        for (const node of pinned) {
            const group = this.modelState.index.get(node.id) as GNode | undefined;
            const args = (group as any)?.args as Record<string, unknown> | undefined;
            const rows = node.children ?? [];
            if (args?.[WorkflowDiagramMetadata.GROUP_LIST] !== true || args?.[WorkflowDiagramMetadata.GROUP_PIN] !== 'left'
                || rows.length * k.LIST_ROW_HEIGHT_PX <= room * 1.25) {
                continue;
            }
            const columns = Math.ceil(rows.length * k.LIST_ROW_HEIGHT_PX / room);
            const perColumn = Math.ceil(rows.length / columns);
            // A row of the layout holds the n-th row of every column, in order.
            rows.forEach((row, index) => {
                row.layoutOptions = { ...(row.layoutOptions ?? {}), 'elk.partitioning.partition': String(index % perColumn) };
            });
            node.layoutOptions = { ...(node.layoutOptions ?? {}), 'elk.spacing.nodeNode': '16' };
        }
    }

    /** Move the routes of the edges that run inside `group` by `by`: routes are absolute. */
    private moveRoutesInside(group: GNode, by: Point): void {
        if (by.x === 0 && by.y === 0) {
            return;
        }
        const inside = this.collectIds(group, new Set<string>());
        for (const edge of this.findChildren(this.modelState.root, GEdge)) {
            if (inside.has(edge.sourceId) && inside.has(edge.targetId) && Array.isArray(edge.routingPoints)) {
                edge.routingPoints = edge.routingPoints.map(point => ({ x: point.x + by.x, y: point.y + by.y }));
            }
        }
    }

    /** The ids of `element` and of everything under it, added to `into`. */
    private collectIds(element: any, into: Set<string>): Set<string> {
        if (element && typeof element.id === 'string') {
            into.add(element.id);
            for (const child of element.children ?? []) {
                this.collectIds(child, into);
            }
        }
        return into;
    }

    /**
     * Recursively apply RIGHT direction to all nodes in the hierarchy, except
     * a group laid out in rows, which runs downward: its layers are the rows.
     */
    private applyDirectionToChildren(node: ElkNode): void {
        if (node.children) {
            for (const child of node.children) {
                if (!isRowsLayout(child.layoutOptions)) {
                    child.layoutOptions = {
                        ...child.layoutOptions,
                        'elk.direction': 'RIGHT'
                    };
                }
                this.applyDirectionToChildren(child);
            }
        }
    }

    /**
     * Override transformNode to keep the ELK graph compact and deterministic.
     *
     * Port labels are now attached to ports, so we don't need any special handling here.
     */
    protected override transformNode(node: GNode): ElkNode {
        const elkNode: ElkNode = {
            id: node.id,
            layoutOptions: this.configurator.apply(node)
        };

        // Forward runtime-injected node.layoutOptions (e.g. position hints).
        const nodeLayoutOptions = this.stringifyLayoutOptions((node as any)?.layoutOptions as Record<string, unknown> | undefined);
        if (nodeLayoutOptions) {
            elkNode.layoutOptions = {
                ...(elkNode.layoutOptions ?? {}),
                ...nodeLayoutOptions
            };
        }

        // Most CAL nodes are rendered as "compound" in the GModel only because they
        // contain cosmetic compartments (header/ports rows). Forwarding those child nodes
        // into ELK makes the node a compound node, which changes ELK's port-label behavior
        // (e.g. disables NEXT_TO_PORT placement for compound connections).
        //
        // Only forward true container hierarchies (e.g. if/foreach structures) to ELK.
        if (node.children && this.isAutoSizedContainer(node)) {
            elkNode.children = this.findChildren(node, GNode).map(child => (this as any).transformToElk(child));
            elkNode.edges = [];
            (this as any).elkEdges.push(...this.findChildren(node, GEdge).map(child => (this as any).transformToElk(child)));
        }

        // Ports are always forwarded so ELK can route edges and place port labels.
        // But for a pin of an open node's frame no edge ends on: the frame places
        // it, under its members (`placeUnwiredPins`), where a saved layout opened
        // again can put it back; the layout would place it where nothing records.
        elkNode.ports = this.findChildren(node, GPort).filter(port => !isUnwiredPin(port)).map(child => (this as any).transformToElk(child));

        // Node labels are not required for Workflow layout (sizes are server-provided), but
        // forwarding them is harmless and can help with debugging.
        elkNode.labels = this.findChildren(node, GLabel).map(child => (this as any).transformToElk(child));

        (this as any).transformShape(elkNode, node);
        (this as any).idToElkElement.set(node.id, elkNode);

        return elkNode;
    }

    /**
     * Ensure port labels (GLabel children of GPort) are forwarded to ELK as real port labels.
     * Without this, ELK will not compute `elkPort.labels[*].x/y` and placement options like
     * `elk.portLabels.*` won't have any effect.
     */
    protected override transformPort(port: GPort): ElkPort {
        const elkPort = super.transformPort(port) as unknown as ElkPort;
        if (port.children) {
            const labels = this.findChildren(port, GLabel).map(child => (this as any).transformToElk(child));
            if (labels.length > 0) {
                // Important: when port labels were previously modeled as node children,
                // they may still carry stale coordinates. If we forward those into ELK,
                // they can bias placement or appear to be "double-offset" after we
                // re-parent labels under ports.
                //
                // For port labels we want ELK to be the single source of truth for x/y.
                for (const l of labels as any[]) {
                    // Keep width/height (needed for placement), but drop any existing x/y.
                    delete l.x;
                    delete l.y;
                }
                (elkPort as any).labels = labels;
            }
        }
        return elkPort;
    }

    /**
     * Override findCommonAncestor to properly find the lowest common ancestor.
     * The base class only handles trivial cases and returns undefined for sibling nodes,
     * which causes edges to not be added to the ELK graph.
     */
    protected override findCommonAncestor(elkEdge: ElkExtendedEdge): ElkNode | undefined {
        if (elkEdge.sources.length === 0 || elkEdge.targets.length === 0) {
            return undefined;
        }

        const source = this.modelState.index.get(elkEdge.sources[0]);
        const target = this.modelState.index.get(elkEdge.targets[0]);
        if (!source || !target) {
            return undefined;
        }

        // Find the parent node (not port) for source
        const sourceNode = source instanceof GNode ? source : this.findParentNode(source);
        const targetNode = target instanceof GNode ? target : this.findParentNode(target);

        if (!sourceNode || !targetNode) {
            return undefined;
        }

        // Collect ancestors of source node
        const sourceAncestors = this.collectAncestors(sourceNode);
        const sourceIds = new Set(sourceAncestors.map(a => a.id));

        // Collect ancestors of target node and find first common one
        const targetAncestors = this.collectAncestors(targetNode);
        for (const ancestor of targetAncestors) {
            if (sourceIds.has(ancestor.id)) {
                const elkElement = (this as any).idToElkElement.get(ancestor.id);
                return this.readyToHoldEdges(elkElement as ElkNode | undefined);
            }
        }

        // Fallback: find the graph root
        const graph = this.findParentGraph(sourceNode);
        return graph
            ? this.readyToHoldEdges((this as any).idToElkElement.get(graph.id) as ElkNode)
            : undefined;
    }

    /**
     * The caller pushes an edge into whatever this returns, so it has to have
     * somewhere to put it.
     *
     * Only the graph is built with an `edges` array; a transformed node gets
     * `children` and `ports` and nothing else. That is fine while every edge
     * belongs to the graph, and it is not the moment an edge belongs to a node
     * — an edge whose endpoints are ports of the SAME node, which is what a
     * feedback edge is. Then the ancestor found above is that node, and pushing
     * into it threw `Cannot read properties of undefined (reading 'push')`,
     * taking the whole layout with it. A compound node's inner edge lands here
     * for the same reason.
     */
    private readyToHoldEdges(elkNode: ElkNode | undefined): ElkNode | undefined {
        if (elkNode && !elkNode.edges) {
            elkNode.edges = [];
        }
        return elkNode;
    }

    private findParentNode(element: GModelElement): GNode | undefined {
        let current: GModelElement | undefined = element;
        while (current) {
            if (current instanceof GNode) {
                return current;
            }
            current = (current as any).parent;
        }
        return undefined;
    }

    private findParentGraph(element: GModelElement): GGraph | undefined {
        let current: GModelElement | undefined = element;
        while (current) {
            if (current instanceof GGraph) {
                return current;
            }
            current = (current as any).parent;
        }
        return undefined;
    }

    private collectAncestors(node: GNode): Array<GNode | GGraph> {
        const ancestors: Array<GNode | GGraph> = [node];
        let current: GModelElement | undefined = node;
        while (current) {
            const parent: GModelElement | undefined = (current as any).parent;
            if (!parent) break;
            if (parent instanceof GNode || parent instanceof GGraph) {
                ancestors.push(parent);
            }
            current = parent;
        }
        return ancestors;
    }

    /**
     * Skip edges with missing endpoints instead of crashing.
     * This can happen during live editing when model is transiently inconsistent.
     */
    protected override transformEdge(edge: GEdge): ElkExtendedEdge {
        try {
            const source = this.modelState.index.get(edge.sourceId);
            const target = this.modelState.index.get(edge.targetId);
            if (!source || !target) {
                console.warn('[cal-elk] Skipping edge with missing endpoint(s):', edge.id);
                return { id: edge.id, sources: [], targets: [] };
            }
        } catch {
            // Index.get() can throw if element doesn't exist
            console.warn('[cal-elk] Skipping edge with missing endpoint(s):', edge.id);
            return { id: edge.id, sources: [], targets: [] };
        }
        const elkEdge = super.transformEdge(edge);

        // In a diagram with return wires, tell ELK which wires go with the flow
        // (see FLOW_PRIORITY); the return wires are the ones to lay backwards.
        if (this.hasReturnWires) {
            (elkEdge as any).layoutOptions = {
                ...(((elkEdge as any).layoutOptions ?? {}) as Record<string, string>),
                'elk.layered.priority.direction': this.isReturnWire(edge) ? '0' : FLOW_PRIORITY
            };
        }

        // Forward runtime-injected edge.layoutOptions if present.
        const edgeLayoutOptions = this.stringifyLayoutOptions((edge as any)?.layoutOptions as Record<string, unknown> | undefined);
        if (edgeLayoutOptions) {
            (elkEdge as any).layoutOptions = {
                ...(((elkEdge as any).layoutOptions ?? {}) as Record<string, string>),
                ...edgeLayoutOptions
            };
        }

        return elkEdge;
    }

    /**
     * A wire drawn against the flow: it leaves a port its producer put on the
     * west, or enters one put on the east. A handshake's `ready` is one; so is
     * a wire from a boundary input placed in the east margin.
     */
    private isReturnWire(edge: GEdge): boolean {
        let source: GModelElement | undefined;
        let target: GModelElement | undefined;
        try {
            source = this.modelState.index.get(edge.sourceId);
            target = this.modelState.index.get(edge.targetId);
        } catch {
            return false;
        }
        return (source instanceof GPort && gportSide(source) === 'WEST')
            || (target instanceof GPort && gportSide(target) === 'EAST');
    }

    /**
     * For compound containers, accept ELK's computed size.
     * For boundary nodes, only apply position — never change their size.
     * For normal nodes, preserve server-provided sizes.
     */
    protected override applyShape(shape: GShapeElement, elkShape: ElkShape): void {
        // Ports are placed by the server and every node type declares `elk.portConstraints:
        // FIXED_POS`, so ELK is not meant to move them — but it does not hand them back
        // untouched. ELK re-centres a port on a whole-pixel routing lane, so a port whose height
        // is odd (PORT_HEIGHT_PX is 7: centre 30 + 3.5 = 33.5, snapped to 34) returns half a
        // pixel below where it was placed. Writing that back makes a freshly laid-out diagram sit
        // 0.5px off every later open of the same layout, since a reopen skips ELK and re-places
        // the ports at the server coordinates — a visible twitch on each reload.
        //
        // So port geometry is never taken from ELK. Edge endpoints are snapped to the server
        // anchors instead (see applyEdgeWithOffset), which keeps edges attached without letting
        // ELK's rounding leak into the model. Port LABELS are unaffected: applyLayoutWithOffset
        // applies those from `elkPort.labels` separately.
        //
        // A group's boundary port is the exception: the server never places it, because where
        // an edge crosses a group's frame is decided by the layout inside the group. ELK's
        // position is the only one it has.
        if (shape instanceof GPort) {
            if (shape.type === WorkflowDiagramTypes.PORT_GROUP_BOUNDARY) {
                super.applyShape(shape, elkShape);
            }
            return;
        }

        // Boundary nodes have a fixed-position port whose x-coordinate equals the node
        // width (right edge for inputs, or a negative offset for outputs).  If ELK were
        // allowed to recompute a smaller width the port would land outside the visual
        // rectangle, breaking edge anchoring and producing backwards / looping routes.
        // We apply only position here and restore the original size afterwards.
        if (shape instanceof GNode) {
            const nodeType = shape.type;
            if (isBoundaryNodeType(nodeType)) {
                const savedSize = shape.size ? { ...shape.size } : undefined;
                super.applyShape(shape, elkShape);
                if (savedSize) {
                    shape.size = savedSize;
                }
                return;
            }
        }

        super.applyShape(shape, elkShape);
        
        // Compound containers must expand to fit children
        if (shape instanceof GNode && this.isAutoSizedContainer(shape)) {
            if (elkShape.width !== undefined && elkShape.height !== undefined) {
                shape.size = { width: elkShape.width, height: elkShape.height };
            }
        }
        if (shape instanceof GNode && shape.type === WorkflowDiagramTypes.NODE_GROUP) {
            placeUnwiredPins(shape);
        }
    }

    /**
     * Nodes that should have their size computed by ELK based on children.
     */
    private isAutoSizedContainer(node: GNode): boolean {
        return node.type === WorkflowDiagramTypes.NODE_STRUCTURE_IF
            || node.type === WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH
            || node.type === WorkflowDiagramTypes.NODE_GROUP;
    }

    /**
     * Track offsets during layout application for edge coordinate translation.
     * Maps ELK node ID -> absolute offset from graph root.
     */
    private nodeOffsets: Map<string, Point> = new Map();

    /**
     * Override applyLayout to track coordinate offsets for edge routing.
     */
    protected override applyLayout(elkNode: ElkNode): void {
        if (this.debugElkLevel >= 1 && (!this.debugDumped || this.debugElkLevel >= 2)) {
            this.debugDumped = true;
            const stats = this.collectPortLabelStats(elkNode, this.debugElkLevel >= 2 ? 200 : 25);
            const rootOpts = elkNode.layoutOptions ?? {};
            const placement = (rootOpts as any)['elk.portLabels.placement'] ?? (rootOpts as any)['org.eclipse.elk.portLabels.placement'];
            const treatAsGroup = (rootOpts as any)['elk.portLabels.treatAsGroup'] ?? (rootOpts as any)['org.eclipse.elk.portLabels.treatAsGroup'];

            console.info('[cal-elk-debug] applyLayout()', {
                rootPortLabelPlacement: placement,
                rootPortLabelTreatAsGroup: treatAsGroup,
                portsTotal: stats.portsTotal,
                portsWithLabels: stats.portsWithLabels,
                portLabelsTotal: stats.portLabelsTotal,
                samples: stats.samples,
                unlabeledPorts: stats.unlabeledPorts
            });
        }
        // Clear offsets for fresh layout
        this.nodeOffsets.clear();
        // Apply layout with offset tracking
        this.applyLayoutWithOffset(elkNode, { x: 0, y: 0 });
    }

    private collectPortLabelStats(
        elkNode: ElkNode,
        sampleLimit: number
    ): {
        portsTotal: number;
        portsWithLabels: number;
        portLabelsTotal: number;
        samples: Array<{ portId: string; labelId: string; x?: number; y?: number; width?: number; height?: number }>;
        unlabeledPorts: Array<{ portId: string; direction?: string; parentNodeType?: string; parentNodeId?: string }>;
    } {
        const samples: Array<{ portId: string; labelId: string; x?: number; y?: number; width?: number; height?: number }> = [];
        const unlabeledPorts: Array<{ portId: string; direction?: string; parentNodeType?: string; parentNodeId?: string }> = [];
        let portsTotal = 0;
        let portsWithLabels = 0;
        let portLabelsTotal = 0;

        const visit = (n: ElkNode): void => {
            if (n.ports) {
                for (const p of n.ports) {
                    portsTotal += 1;
                    const labels = (p as any).labels as ElkShape[] | undefined;
                    if (labels && labels.length > 0) {
                        portsWithLabels += 1;
                        portLabelsTotal += labels.length;
                        for (const l of labels) {
                            if (samples.length >= sampleLimit) {
                                break;
                            }
                            samples.push({
                                portId: p.id,
                                labelId: (l as any).id,
                                x: (l as any).x,
                                y: (l as any).y,
                                width: (l as any).width,
                                height: (l as any).height
                            });
                        }
                    }
                    if ((!labels || labels.length === 0) && unlabeledPorts.length < 25) {
                        try {
                            const portEl = this.modelState.index.get(p.id);
                            if (portEl && portEl instanceof GPort) {
                                const parentNode = findParentByClass(portEl, GNode);
                                unlabeledPorts.push({
                                    portId: p.id,
                                    direction: (portEl as any).args?.['cal:portDirection'] as string | undefined,
                                    parentNodeType: parentNode?.type,
                                    parentNodeId: parentNode?.id
                                });
                            } else {
                                unlabeledPorts.push({ portId: p.id });
                            }
                        } catch {
                            unlabeledPorts.push({ portId: p.id });
                        }
                    }
                    if (samples.length >= sampleLimit) {
                        break;
                    }
                }
            }
            if (samples.length >= sampleLimit) {
                return;
            }
            if (n.children) {
                for (const c of n.children) {
                    visit(c);
                    if (samples.length >= sampleLimit) {
                        break;
                    }
                }
            }
        };

        visit(elkNode);
        return { portsTotal, portsWithLabels, portLabelsTotal, samples, unlabeledPorts };
    }

    /**
     * Apply layout recursively while tracking absolute offsets.
     */
    private applyLayoutWithOffset(elkNode: ElkNode, offset: Point): void {
        const element = this.modelState.index.get(elkNode.id);
        if (!element) {
            return;
        }

        if (element instanceof GNode) {
            (this as any).applyShape(element, elkNode);
            if (isLaidOutColumn(element)) {
                // Where the column was laid out in partitions, the members with no row feed the rows
                // and stand before them: the rows line up. Else all of it is one column.
                const fed = elkNode.layoutOptions?.['elk.partitioning.activate'] === 'true';
                const rows = new Set((element.children ?? []).filter(child => child.args?.[WorkflowDiagramMetadata.GROUP_ROW] !== undefined).map(child => child.id));
                alignColumn(elkNode, fed ? rows : undefined);
            }
        }

        // Apply port positions returned by ELK
        if (elkNode.ports) {
            for (const elkPort of elkNode.ports) {
                try {
                    const portEl = this.modelState.index.get(elkPort.id);
                    if (portEl instanceof GPort) {
                        (this as any).applyShape(portEl, elkPort);

                        // Apply port label positions/sizes returned by ELK.
                        // Port labels are represented as GLabel children of GPort in the GModel.
                        const elkPortLabels = (elkPort as any).labels as ElkShape[] | undefined;
                        if (elkPortLabels) {
                            for (const elkLabel of elkPortLabels) {
                                try {
                                    const labelEl = this.modelState.index.get((elkLabel as any).id);
                                    if (labelEl instanceof GLabel) {
                                        // DEBUG: Log ELK's label positions for ports
                                        const portDirection = (portEl as any).args?.['cal:portDirection'];
                                        /*
                                        console.log('[ELK-DEBUG] Port label position from ELK:', {
                                            portId: elkPort.id,
                                            portDirection,
                                            portX: elkPort.x,
                                            portY: elkPort.y,
                                            portW: elkPort.width,
                                            portH: elkPort.height,
                                            labelId: (elkLabel as any).id,
                                            labelX: elkLabel.x,
                                            labelY: elkLabel.y,
                                            labelW: elkLabel.width,
                                            labelH: elkLabel.height,
                                            labelText: (labelEl as any).text
                                        });*/
                                        (this as any).applyShape(labelEl, elkLabel);
                                    }
                                } catch {
                                    // Label not found, skip
                                }
                            }
                        }
                    }
                } catch {
                    // Port not found, skip
                }
            }
        }

        // Apply node label positions/sizes returned by ELK.
        if ((elkNode as any).labels) {
            const elkNodeLabels = (elkNode as any).labels as ElkShape[];
            for (const elkLabel of elkNodeLabels) {
                try {
                    const labelEl = this.modelState.index.get((elkLabel as any).id);
                    if (labelEl instanceof GLabel) {
                        (this as any).applyShape(labelEl, elkLabel);
                    }
                } catch {
                    // Label not found, skip
                }
            }
        }

        // Accumulate offset for this node
        const selfOffset: Point = {
            x: offset.x + (elkNode.x ?? 0),
            y: offset.y + (elkNode.y ?? 0)
        };

        // Store offset for edge routing
        this.nodeOffsets.set(elkNode.id, selfOffset);

        // Recursively apply to children
        if (elkNode.children) {
            for (const child of elkNode.children) {
                this.applyLayoutWithOffset(child, selfOffset);
            }
        }

        // Apply edges with offset for proper coordinate translation
        if (elkNode.edges) {
            for (const elkEdge of elkNode.edges) {
                try {
                    const edge = this.modelState.index.get(elkEdge.id);
                    if (edge instanceof GEdge) {
                        this.applyEdgeWithOffset(edge, elkEdge, selfOffset);
                    }
                } catch {
                    // Edge not found, skip
                }
            }
        }
    }

    /**
     * Apply edge routing with coordinate translation for hierarchical layouts.
     * 
     * ELK returns edge routing coordinates relative to the edge's container node.
     * For hierarchical layouts with INCLUDE_CHILDREN, we need to choose the correct
     * coordinate interpretation based on which one best matches actual port anchors.
     */
    private applyEdgeWithOffset(edge: GEdge, elkEdge: ElkExtendedEdge, offset: Point): void {
        const rawPoints: Point[] = [];
        if (elkEdge.sections && elkEdge.sections.length > 0) {
            const section = elkEdge.sections[0];
            if (section.startPoint) {
                rawPoints.push({ x: section.startPoint.x, y: section.startPoint.y });
            }
            if (section.bendPoints) {
                rawPoints.push(...section.bendPoints.map(p => ({ x: p.x, y: p.y })));
            }
            if (section.endPoint) {
                rawPoints.push({ x: section.endPoint.x, y: section.endPoint.y });
            }
        }

        // Translated points (container-relative -> graph-absolute)
        const translatedPoints = rawPoints.map(p => ({ x: p.x + offset.x, y: p.y + offset.y }));

        // Compute port anchor positions in absolute coordinates
        const srcAnchor = this.portAnchorAbsolute(edge.sourceId);
        const tgtAnchor = this.portAnchorAbsolute(edge.targetId);

        // Score function: sum of distances from start/end points to expected port anchors
        const score = (pts: Point[]): number | undefined => {
            if (!srcAnchor || !tgtAnchor || pts.length < 2) {
                return undefined;
            }
            const start = pts[0];
            const end = pts[pts.length - 1];
            return this.pointDistance(start, srcAnchor) + this.pointDistance(end, tgtAnchor);
        };

        const rawScore = score(rawPoints);
        const translatedScore = score(translatedPoints);

        // Choose the interpretation that best matches port anchors
        const useTranslated = translatedScore !== undefined
            ? (rawScore === undefined ? true : translatedScore <= rawScore)
            : false;

        const chosen = useTranslated ? translatedPoints : rawPoints;
        // ELK routes from its own (re-centred) port coordinates, which we deliberately do not
        // write into the model — see applyShape. Pin the endpoints back onto the server's port
        // anchors so the edge attaches exactly, carrying the adjacent bend so the leading and
        // trailing segments stay orthogonal.
        const full = srcAnchor && tgtAnchor && chosen.length >= 2
            ? snapRouteEndpoints(chosen, srcAnchor, tgtAnchor)
            : chosen;
        if (full.length >= 2) {
            edge.routingPoints = full;
        } else if (Array.isArray(edge.routingPoints) && edge.routingPoints.length === 0) {
            delete (edge as any).routingPoints;
        }
    }

    /**
     * Compute absolute anchor position for a port (where edge should connect).
     */
    private portAnchorAbsolute(portId: string): Point | undefined {
        let port: GModelElement | undefined;
        try {
            port = this.modelState.index.get(portId);
        } catch {
            return undefined;
        }
        if (!(port instanceof GPort)) {
            return undefined;
        }
        const node = findParentByClass(port, GNode);
        if (!node) {
            return undefined;
        }

        const nodePos = this.absolutePosition(node);
        const portPos = port.position ?? { x: 0, y: 0 };
        const fallbackPortWidth = WorkflowDiagramConstants.PORT_WIDTH_PX;
        const fallbackPortHeight = WorkflowDiagramConstants.PORT_HEIGHT_PX;
        const w = (port.size?.width && port.size.width > 0) ? port.size.width : fallbackPortWidth;
        const h = (port.size?.height && port.size.height > 0) ? port.size.height : fallbackPortHeight;

        // Determine port side: the producer's placement, else direction or type
        const side = gportSide(port);

        const absPortX = nodePos.x + portPos.x;
        const absPortY = nodePos.y + portPos.y;
        const cx = absPortX + w / 2;
        const cy = absPortY + h / 2;

        // Return anchor point on port boundary based on side
        switch (side.toUpperCase()) {
            case 'WEST': return { x: absPortX, y: cy };
            case 'EAST': return { x: absPortX + w, y: cy };
            case 'NORTH': return { x: cx, y: absPortY };
            case 'SOUTH': return { x: cx, y: absPortY + h };
            default: return { x: cx, y: cy };
        }
    }

    /**
     * Compute absolute position of a node by walking up the hierarchy.
     */
    private absolutePosition(element: GModelElement): Point {
        let x = 0;
        let y = 0;
        let cur: GModelElement | undefined = element;
        while (cur) {
            if (cur instanceof GNode) {
                const p = cur.position;
                if (p) {
                    x += p.x;
                    y += p.y;
                }
            }
            const parent: GModelElement | undefined = (cur as any).parent;
            if (!parent) break;
            cur = parent;
        }
        return { x, y };
    }

    /**
     * Euclidean distance between two points.
     */
    private pointDistance(a: Point, b: Point): number {
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        return Math.sqrt(dx * dx + dy * dy);
    }
}
