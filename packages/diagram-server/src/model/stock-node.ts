/**
 * One node of the stock look, for a product whose server builds its own
 * model: the header in its family's colour with the node's name, the `+` of
 * a node that opens, the ports named on its sides (inputs on the left,
 * outputs on the right), its lines, and its type in italics under it, sized
 * as the stock views draw it.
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
 * The stock node for `node`, its id and its ports' ids as given. Anything in
 * `meta` the graph source reads is taken as a producer's (`lines`,
 * `definitionAnnotations`, `badges`, `summary`, `headerWrap`, `symbol`), but
 * what it holds (`meta.inner`) is not: whether it opens is `openable`, and it
 * is always drawn closed. Its `scope` is not read. A port's `group` is not
 * read either, nor a side the stock node has none of (`NORTH`, `SOUTH`):
 * each port is drawn as itself, an input on the left and an output on the
 * right unless its `side` says `WEST` or `EAST`.
 */
export function stockNode(node: PyGraphNode, options: StockNodeOptions = {}): StockNode {
    const { inner: _inner, ...own } = node.meta ?? {};
    const ports = node.ports.map(({ group: _group, side, ...port }) =>
        (side === 'WEST' || side === 'EAST' ? { ...port, side } : port) as PyGraphPort);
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
    // pass costs about 60 µs a node, and a batch of nodes in one pass little
    // less: most of it is the graph source's own work on each node.
    const source = new GraphGModelSource({
        settingsNamespace: '',
        operationPrefix: '',
        nodeFamilies: options.nodeFamilies,
        headerWrap: options.headerWrap
    });
    const drawn = (source.transform(doc).graph.children ?? [])
        .find((child): child is GNode => child.type.startsWith('node:') && child.args?.[WorkflowDiagramMetadata.GRAPH_NODE_ID] === node.id);
    if (!drawn) {
        throw new Error(`stockNode: no node was built for ${node.id}`);
    }
    // The graph source names the node by its label and each port by its name
    // (`<node>_port_<name>`, `stablePortNames`): they take the producer's ids,
    // whatever order the node draws its ports in. The node is this pass's own,
    // so it is renamed where it is.
    const renamed = new Map<string, string>([[drawn.id, node.id]]);
    const portIds = new Map<string, string>();
    const names = stablePortNames(ports);
    for (const port of node.ports) {
        renamed.set(`${drawn.id}_port_${names.get(port.id)!}`, port.id);
        portIds.set(port.id, port.id);
    }
    renameIds(drawn, renamed);
    // The document's scope and the stand-in for what the node holds are not
    // the product's: the node's meta is the one it gave, less what it holds,
    // or none.
    const args = drawn.args ?? {};
    delete args['wf:scope'];
    delete args[WorkflowDiagramMetadata.NODE_META];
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
 * Rename every id in `element`, where it is: the node's and the ports' by
 * `renamed`, the ids made from them (`<port>_label`, `<node>_label_name`) by
 * their start, and the args that name one of them (`ID_ARGS`). The node's
 * name is its id in the graph source, so no other arg is read as one.
 */
function renameIds(element: GModelElement, renamed: ReadonlyMap<string, string>): void {
    element.id = renameId(element.id, renamed);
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
    for (const child of element.children ?? []) {
        renameIds(child, renamed);
    }
}

function renameId(id: string, renamed: ReadonlyMap<string, string>): string {
    const exact = renamed.get(id);
    if (exact !== undefined) {
        return exact;
    }
    // The longest id it starts with: a port's id starts with its node's.
    let best: [string, string] | undefined;
    for (const [from, to] of renamed) {
        if (id.startsWith(`${from}_`) && (!best || from.length > best[0].length)) {
            best = [from, to];
        }
    }
    return best ? `${best[1]}${id.slice(best[0].length)}` : id;
}
