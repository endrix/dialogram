/**
 * Navigating a workflow hierarchy by instance path -- shared by the client
 * (the outline, "Go to Error") and the server (the menu that offers it).
 */
import type { HierarchyOutlineEntry } from './diagram-seams';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes, isBoundaryNodeType } from './diagram-types';
import { isInactive } from './inactive';

export interface HierarchyCrumb {
    sourceUri: string;
    workflowName: string;
    workflowInstanceName?: string;
    /** The past run the instance is answered by, as its node says it (`HierarchyOutlineEntry.recordedRun`). */
    recordedRun?: string;
}

/**
 * The crumb a view's hierarchy is rooted at: the deepest one answered by a
 * past run (`recordedRun`), else the trail's first.
 *
 * A nested unit answered by a past run runs nothing with its parent, so the
 * export of its parent's hierarchy has nothing under it. Its insides are what
 * that run elaborated: its workflow, as a root of its own. A view at or under
 * it is read from the hierarchy rooted at it, by the instance names below it
 * (`trailInstancePath` of the trail from that crumb).
 */
export function hierarchyRootAt(trail: readonly { recordedRun?: string }[]): number {
    for (let at = trail.length - 1; at >= 1; at--) {
        if (trail[at].recordedRun?.trim()) {
            return at;
        }
    }
    return 0;
}

/**
 * The instance a navigation trail leads to, by instance names from the trail's
 * root: one name per crumb after the root, its instance's, or its workflow's
 * when the crumb names no instance. The view a trail opens and the run
 * records that view reads are both looked up by this path.
 */
export function trailInstancePath(trail: readonly Pick<HierarchyCrumb, 'workflowName' | 'workflowInstanceName'>[]): string[] {
    return trail.slice(1).map(crumb => crumb.workflowInstanceName ?? crumb.workflowName);
}

/** An entry's children as paths see them: a group row's children in its place. */
export function hierarchyPathChildren(entry: HierarchyOutlineEntry): HierarchyOutlineEntry[] {
    return entry.children.flatMap(child => (child.role === 'group' ? hierarchyPathChildren(child) : [child]));
}

/** The entry at `path` (instance names from the root), if the outline has it. */
export function hierarchyEntryAt(root: HierarchyOutlineEntry, path: string[]): HierarchyOutlineEntry | undefined {
    let current: HierarchyOutlineEntry | undefined = root;
    for (const name of path) {
        current = current ? hierarchyPathChildren(current).find(child => child.path[child.path.length - 1] === name) : undefined;
    }
    return current;
}

/**
 * The rows from the root down to the entry at `path`, group rows included:
 * what has to be open for that entry's row to show. Empty when the outline
 * has no such entry.
 */
export function hierarchyRowsTo(root: HierarchyOutlineEntry, path: string[]): HierarchyOutlineEntry[] {
    const target = hierarchyEntryAt(root, path);
    if (!target) {
        return [];
    }
    const walk = (entry: HierarchyOutlineEntry): HierarchyOutlineEntry[] | undefined => {
        if (entry === target) {
            return [entry];
        }
        for (const child of entry.children) {
            const below = walk(child);
            if (below) {
                return [entry, ...below];
            }
        }
        return undefined;
    };
    return walk(root) ?? [];
}

/**
 * The navigation trail to the instance at `path`: the root, then one crumb per
 * instance on the way -- what a drill-down and the breadcrumb produce, so a view
 * opened this way is the view either would open. An instance answered by a past
 * run keeps it on its crumb, as a drill-down into it does.
 */
export function hierarchyTrailTo(
    root: HierarchyOutlineEntry,
    rootSourceUri: string,
    path: string[]
): HierarchyCrumb[] | undefined {
    const trail: HierarchyCrumb[] = [{ sourceUri: root.sourceUri ?? rootSourceUri, workflowName: root.workflowName }];
    for (let i = 1; i <= path.length; i++) {
        const entry = hierarchyEntryAt(root, path.slice(0, i));
        if (!entry?.sourceUri) {
            return undefined;
        }
        trail.push({
            sourceUri: entry.sourceUri,
            workflowName: entry.workflowName,
            workflowInstanceName: path[i - 1],
            ...(entry.recordedRun?.trim() ? { recordedRun: entry.recordedRun.trim() } : {})
        });
    }
    return trail;
}

/**
 * Where a failure at `errorPath` shows in a view at `viewPath` (both instance
 * paths from the root): the node of this view it is in, and what lies inside
 * that node on the way to it (empty when that node is the one that failed).
 * Nothing when the failure is not under this view.
 */
export function errorInView(
    errorPath: string[],
    viewPath: string[]
): { nodeName: string; within: string[] } | undefined {
    const nodeName = nodeInView(errorPath, viewPath);
    return nodeName === undefined ? undefined : { nodeName, within: errorPath.slice(viewPath.length + 1) };
}

/**
 * The node of a view at `viewPath` that the instance at `path` is in (both
 * instance paths from the root): the instance itself, or the nested workflow
 * holding it. Nothing when the instance is not under this view: a node of the
 * view named like it is another instance.
 */
export function nodeInView(path: readonly string[], viewPath: readonly string[]): string | undefined {
    if (path.length <= viewPath.length || !viewPath.every((part, i) => part === path[i])) {
        return undefined;
    }
    return path[viewPath.length];
}

/** An element of a diagram's model, as the placement of an instance reads it (client and server alike). */
export interface InstanceViewElement {
    id: string;
    type?: string;
    args?: Record<string, unknown>;
    children?: readonly InstanceViewElement[];
}

const STRUCTURE_TYPES: ReadonlySet<string> = new Set([
    WorkflowDiagramTypes.NODE_STRUCTURE_IF,
    WorkflowDiagramTypes.NODE_STRUCTURE_THEN,
    WorkflowDiagramTypes.NODE_STRUCTURE_ELSE,
    WorkflowDiagramTypes.NODE_STRUCTURE_FOREACH
]);

const isNode = (element: InstanceViewElement): boolean => typeof element.type === 'string' && element.type.startsWith('node');

/** Whether `element` is the frame of a node opened in place: what it holds is that node's instance, one level down. */
export function isOpenNodeFrame(element: InstanceViewElement): boolean {
    return element.type === WorkflowDiagramTypes.NODE_GROUP
        && element.args?.[WorkflowDiagramMetadata.OPEN_NODE_KEY] !== undefined;
}

/** The arg of a node's instance name, when it is not its label (the transform sets it from a producer's `meta.instanceName`, the label otherwise). */
export const ENTITY_INSTANCE_NAME_ARG = 'wf:entityInstanceName';

/**
 * A node's instance name in its view, never its id: the name it navigates as
 * (`wf:entityInstanceName`, the name a drill-down puts on the crumb), or the
 * name the producer gives it (`ENTITY_NAME`) where it has none.
 */
export function viewInstanceName(element: InstanceViewElement): string | undefined {
    for (const key of [ENTITY_INSTANCE_NAME_ARG, WorkflowDiagramMetadata.ENTITY_NAME]) {
        const name = element.args?.[key];
        if (typeof name === 'string' && name.trim() !== '') {
            return name.trim();
        }
    }
    return undefined;
}

/**
 * The nodes of one instance in a view (`container`: the view's root, or the
 * frame of a node opened in place): every node it draws, the members of an
 * if, a loop or a plain group included (they are of the same instance), and
 * the frame of a node opened in place, but not what that frame holds (another
 * instance's), nor a boundary node (a port of the unit, named as its port),
 * nor one that takes no part in what runs (`inactive`): it is no instance, and
 * may have the name of one that is.
 */
export function instanceNodesOf<T extends InstanceViewElement>(container: T): T[] {
    const nodes: T[] = [];
    const visit = (children: readonly InstanceViewElement[] | undefined): void => {
        for (const child of (children ?? []) as readonly T[]) {
            if (!isNode(child)) {
                // A compartment holds what its node draws; an edge, a port or a label holds no node.
                if (child.type === undefined || child.type.startsWith('comp')) {
                    visit(child.children);
                }
                continue;
            }
            if (isBoundaryNodeType(child.type) || isInactive(child)) {
                continue;
            }
            if (isOpenNodeFrame(child)) {
                nodes.push(child);
                continue;
            }
            const transparent = child.type === WorkflowDiagramTypes.NODE_GROUP || STRUCTURE_TYPES.has(child.type!);
            if (!transparent || viewInstanceName(child) !== undefined) {
                nodes.push(child);
            }
            if (transparent) {
                visit(child.children);
            }
        }
    };
    visit(container.children);
    return nodes;
}

/**
 * The one node of a view that stands for the instance at `path` (both paths
 * instance names from the run's root; `viewPath` the view's own): the node
 * that is that instance, the member of an open node's frame that is it, or
 * the closed node that holds it (`within`: what lies inside that node on the
 * way to it). Matched by instance names level by level, never by an id or by
 * a name found anywhere in the model; nothing where the instance is not under
 * the view, where a level has no node of that name or more than one, or where
 * the path ends on an open node's frame (a state is drawn on a node's body).
 */
export function instanceNodeInView<T extends InstanceViewElement>(
    root: T,
    path: readonly string[],
    viewPath: readonly string[]
): { node: T; within: string[] } | undefined {
    if (path.length <= viewPath.length || !viewPath.every((part, i) => part === path[i])) {
        return undefined;
    }
    let rest = path.slice(viewPath.length);
    let container: T = root;
    for (;;) {
        const named = instanceNodesOf(container).filter(node => viewInstanceName(node) === rest[0]);
        if (named.length !== 1) {
            return undefined;
        }
        const [node] = named;
        rest = rest.slice(1);
        if (!isOpenNodeFrame(node)) {
            return { node, within: rest };
        }
        if (rest.length === 0) {
            return undefined;
        }
        container = node;
    }
}
