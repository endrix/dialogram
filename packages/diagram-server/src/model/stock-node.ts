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
import { GraphGModelSource, type GModelElement, type GNode, type PyGraphDocument, type PyGraphNode } from './graph-gmodel-source';
import { groupLayoutOptions } from './group-edges';
import { portSideOf } from './port-bundles';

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

/**
 * The stock node for `node`, its id and its ports' ids as given. Anything in
 * `meta` the graph source reads is taken as a producer's (`lines`,
 * `definitionAnnotations`, `badges`, `summary`, `headerWrap`); its `scope` is
 * not read. A port's `group` is not read either: each port is drawn as
 * itself, never in a bundle.
 */
export function stockNode(node: PyGraphNode, options: StockNodeOptions = {}): StockNode {
    const scope = 'scope:root';
    const meta = options.openable ? { ...(node.meta ?? {}), inner: { nodes: [HELD], edges: [] } } : node.meta;
    const doc: PyGraphDocument = {
        version: '1.1',
        graph: {
            id: 'stock-node',
            nodes: [{ ...node, scope, ports: node.ports.map(({ group: _group, ...port }) => port), ...(meta ? { meta } : {}) }],
            edges: [],
            subgraphs: [{ id: scope, kind: 'root', parent: null, controlNodeId: null }]
        }
    } as PyGraphDocument;
    // The settings and the prefix are the graph's, which is not kept.
    const source = new GraphGModelSource({
        settingsNamespace: '',
        operationPrefix: '',
        nodeFamilies: options.nodeFamilies,
        headerWrap: options.headerWrap
    });
    const built = (source.transform(doc).graph.children ?? []).find((child): child is GNode => child.type.startsWith('node:'));
    if (!built) {
        throw new Error(`stockNode: no node was built for ${node.id}`);
    }
    // The graph source names the node by its label and its ports by their
    // names: they take the producer's ids, the ports in the order the source
    // lays them out (inputs, then outputs, as the producer lists each).
    const renamed = new Map<string, string>([[built.id, node.id]]);
    const portIds = new Map<string, string>();
    const ports = (built.children ?? []).filter(child => child.type.startsWith('port:'));
    const sides = [...node.ports.filter(port => portSideOf(port) === 'WEST'), ...node.ports.filter(port => portSideOf(port) === 'EAST')];
    ports.forEach((port, index) => {
        const given = sides[index];
        if (given) {
            renamed.set(port.id, given.id);
            portIds.set(given.id, given.id);
        }
    });
    const named = withIds(built, renamed) as GNode;
    if (options.openable && options.openTitle) {
        named.args = { ...(named.args ?? {}), [WorkflowDiagramMetadata.NODE_OPEN_TITLE]: options.openTitle };
    }
    return { node: named, portIds };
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
const ID_ARGS: ReadonlySet<string> = new Set([WorkflowDiagramMetadata.AST_PATH, WorkflowDiagramMetadata.PORT_ID]);

/**
 * `element` with every id renamed: the node's and the ports' by `renamed`,
 * the ids made from them (`<port>_label`, `<node>_label_name`) by their
 * start, and the args that name one of them (`ID_ARGS`). The node's name is
 * its id in the graph source, so no other arg is read as one.
 */
function withIds(element: GModelElement, renamed: ReadonlyMap<string, string>): GModelElement {
    const rename = (id: string): string => {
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
    };
    const args = element.args
        ? Object.fromEntries(Object.entries(element.args).map(([key, value]) =>
            [key, ID_ARGS.has(key) && typeof value === 'string' && renamed.has(value) ? renamed.get(value)! : value]))
        : undefined;
    return {
        ...element,
        id: rename(element.id),
        ...(args ? { args } : {}),
        ...(element.children ? { children: element.children.map(child => withIds(child, renamed)) } : {})
    } as GModelElement;
}
