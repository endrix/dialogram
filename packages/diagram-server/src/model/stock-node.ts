/**
 * One node of the stock look, for a product whose server builds its own
 * model: the header in its family's colour with the node's name, the `+` of
 * a node that opens, the ports named on its sides (inputs on the left,
 * outputs on the right, or on the top and the bottom when the flow runs
 * down), its lines, and its type in italics under it, sized as the stock
 * views draw it.
 *
 * It is the graph source's own node (graph-gmodel-source.ts), built from a
 * document that holds that node alone, so a product draws its nodes as every
 * producer's are drawn without a second copy of their geometry. The node and
 * its ports then take the product's ids, which its own edges and layout use;
 * the product places the node, as it places any.
 */
import { WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes, type NodeFamilySpec } from '@dialogram/shared';
import { GraphGModelSource, type GModelElement, type GNode, type PyGraphDocument, type PyGraphNode, type PyGraphPort } from './graph-gmodel-source';
import { groupLayoutOptions } from './group-edges';
import { stablePortNames } from './stable-ids';

export interface StockNodeOptions {
    /** The product's families: a node's `meta.definitionAnnotations` names its own, which colours its header. */
    nodeFamilies?: NodeFamilySpec[];
    /** Whether a long name breaks onto lines in the header (`StorageRuntimeOptions.headerWrap`). */
    headerWrap?: boolean;
    /**
     * Draw the `+` at the start of the header: the node opens, and its toggle
     * sends `ToggleNodeOpenOperation` with the node's id, which the product's
     * server answers. The header is wider by the toggle's room.
     */
    openable?: boolean;
    /** What the `+` says when pointed at, in place of "Open <name>" (`NODE_OPEN_TITLE`). */
    openTitle?: string;
    /**
     * Which way the flow runs where the node is drawn: across to the right
     * (the default), its inputs on the left and its outputs on the right, or
     * `'DOWN'`, its inputs on its top edge and its outputs on its bottom
     * edge, each named in its body (`NODE_PORT_ROWS`).
     */
    direction?: 'RIGHT' | 'DOWN';
}

export interface StockNode {
    /** The node, with the id of the producer's node and its children under it. */
    node: GNode;
    /** The model id of each port, by the producer's port id: the port's own id, as given. */
    portIds: ReadonlyMap<string, string>;
}

/** A stand-in for what an openable node holds: the node is drawn closed, so it is never drawn. */
const HELD = { id: 'held', kind: 'held', label: '', scope: '', ports: [] };

const SCOPE = 'scope:root';

/**
 * The kinds the graph source draws as something other than a node: a
 * boundary of the graph, a state's pill, a frame, a branch or a loop.
 */
const NOT_A_NODE: ReadonlySet<string> = new Set(['wf-input', 'wf-output', 'state', 'group', 'if', 'if-else', 'if-then', 'loop', 'loop-body']);

/**
 * The stock node for `node`, its id and its ports' ids as given. Anything in
 * `meta` the graph source reads is taken as a producer's (`lines`,
 * `definitionAnnotations`, `badges`, `summary`, `headerWrap`, `symbol`), but
 * what it holds (`meta.inner`) is not: whether it opens is `openable`, and it
 * is always drawn closed. Its `scope` is not read. Each port is drawn as
 * itself, an input on the left and an output on the right, as a frame's pins
 * are (`framePin`), or on the top and the bottom (`direction`): its `side`,
 * `group`, `bus` and `busMember` are not read.
 * A kind the graph source draws as something other than a node (a boundary,
 * a state, a frame, a branch, a loop) is refused.
 */
export function stockNode(node: PyGraphNode, options: StockNodeOptions = {}): StockNode {
    if (NOT_A_NODE.has(node.kind)) {
        throw new Error(`stockNode: a node of kind ${node.kind} is not drawn as a node`);
    }
    const { inner: _inner, ...own } = node.meta ?? {};
    const ports = node.ports.map(({ group: _group, side: _side, bus: _bus, busMember: _member, ...port }) => port as PyGraphPort);
    const given = {
        ...node,
        scope: SCOPE,
        ports,
        meta: options.openable ? { ...own, inner: { nodes: [HELD], edges: [] } } : own
    } as PyGraphNode;
    const doc = {
        version: '1.1',
        graph: {
            id: 'stock-node',
            nodes: [given],
            edges: [],
            subgraphs: [{ id: SCOPE, kind: 'root', parent: null, controlNodeId: null }]
        }
    } as PyGraphDocument;
    // The settings and the prefix are the graph's, which is not kept. The
    // pass costs about 55 µs a node, and a batch of nodes in one pass little
    // less: most of it is the graph source's own work on each node. The
    // passes over a graph's edges and groups are not run: it has none.
    const source = new GraphGModelSource({
        settingsNamespace: '',
        operationPrefix: '',
        nodeFamilies: options.nodeFamilies,
        headerWrap: options.headerWrap
    });
    const drawn = (source.transform(doc, { oneNode: true, flowDown: options.direction === 'DOWN' }).graph.children ?? [])
        .find((child): child is GNode => child.type.startsWith('node:') && child.args?.[WorkflowDiagramMetadata.GRAPH_NODE_ID] === node.id);
    if (!drawn) {
        throw new Error(`stockNode: no node was built for ${node.id}`);
    }
    // The graph source names the node by its label and each port by its name
    // (`<node>_port_<name>`, `stablePortNames`): they take the producer's ids,
    // whatever order the node draws its ports in. The node is this pass's own,
    // so it is renamed where it is.
    const renamed = new Map<string, string>([[drawn.id, node.id]]);
    const names = stablePortNames(ports);
    for (const port of node.ports) {
        renamed.set(`${drawn.id}_port_${names.get(port.id)!}`, port.id);
    }
    renameIds(drawn, renamed);
    // The ports drawn, in the producer's order.
    const drawnPorts = new Set((drawn.children ?? []).filter(child => child.type.startsWith('port:')).map(child => child.id));
    const portIds = new Map(node.ports.filter(port => drawnPorts.has(port.id)).map(port => [port.id, port.id]));
    // The document's scope and the stand-in for what the node holds are not
    // the product's: the node's meta is the one it gave, less what it holds,
    // or none.
    // A copy without them, not a `delete`: an object a key is deleted from
    // is slow to read and to copy, and a product copies these args each
    // time it draws the node.
    const { ['wf:scope']: _scope, [WorkflowDiagramMetadata.NODE_META]: _meta, ...args } = drawn.args ?? {};
    if (node.meta) {
        args[WorkflowDiagramMetadata.NODE_META] = own;
    }
    if (options.openable === true && args[WorkflowDiagramMetadata.NODE_OPENABLE] === true && options.openTitle) {
        args[WorkflowDiagramMetadata.NODE_OPEN_TITLE] = options.openTitle;
    }
    drawn.args = args;
    return { node: drawn, portIds };
}

/**
 * The frame of a node drawn open, for a product's own server: the band with
 * its title as written and the `−` that closes it (its toggle sends
 * `ToggleNodeOpenOperation` with the frame's id), drawn by the stock
 * `GroupNodeView`. The product puts what the node holds in its `children`,
 * its pins with `framePin` (group-edges.ts), and sizes and places it; the
 * band is `GROUP_HEADER_HEIGHT_PX` tall, inside the frame's padding
 * (`layoutOptions`, as every frame's).
 *
 * `args` are the node's, carried as a container's frame carries them: the
 * frame is selected, shown in the panel and gone to as the node is.
 */
export function stockFrame(id: string, title: string, args: Record<string, unknown> = {}): GNode {
    const { [WorkflowDiagramMetadata.NODE_OPENABLE]: _openable, [WorkflowDiagramMetadata.NODE_OPEN_TITLE]: _title, ...carried } = args;
    return {
        id,
        type: WorkflowDiagramTypes.NODE_GROUP,
        cssClasses: [WorkflowDiagramCss.NODE, WorkflowDiagramCss.NODE_STRUCTURE, WorkflowDiagramCss.NODE_GROUP, WorkflowDiagramCss.GROUP_TITLED],
        layoutOptions: groupLayoutOptions(),
        children: [],
        args: {
            ...carried,
            [WorkflowDiagramMetadata.AST_PATH]: id,
            [WorkflowDiagramMetadata.STRUCTURE_KIND]: 'group',
            [WorkflowDiagramMetadata.GROUP_LABEL]: title,
            [WorkflowDiagramMetadata.OPEN_NODE_KEY]: id
        }
    };
}

/** The args that name an element by its id: the node's path, and a port label's port. */
const ID_ARGS: readonly string[] = [WorkflowDiagramMetadata.AST_PATH, WorkflowDiagramMetadata.PORT_ID];

/**
 * Rename every id in `element`, where it is. The node and its ports take the
 * producer's ids (`renamed`); an element made from one of them (`<port>_label`,
 * `<node>_label_name`) takes its id from the nearest of them it is in, so a
 * port's label is never taken for another port of a name like it (`x_label`).
 * The args that name the node or a port (`ID_ARGS`) are renamed with them.
 * The node's name is its id in the graph source, so no other arg is read as
 * one.
 */
function renameIds(element: GModelElement, renamed: ReadonlyMap<string, string>, within?: readonly [string, string]): void {
    const old = element.id;
    const own = element.type.startsWith('node:') || element.type.startsWith('port:') ? renamed.get(old) : undefined;
    element.id = own
        ?? (within && old.startsWith(`${within[0]}_`) ? `${within[1]}${old.slice(within[0].length)}` : old);
    const args = element.args;
    if (args) {
        for (const key of ID_ARGS) {
            const value = args[key];
            const to = typeof value === 'string' ? renamed.get(value) : undefined;
            if (to !== undefined) {
                args[key] = to;
            }
        }
    }
    const next: readonly [string, string] | undefined = own !== undefined ? [old, own] : within;
    for (const child of element.children ?? []) {
        renameIds(child, renamed, next);
    }
}
