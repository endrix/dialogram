/**
 * What of a diagram takes no part in what runs.
 *
 * A producer draws what its source says, and some of that may have no part
 * in what runs: the side of a condition that was not taken, a stage that is
 * switched off. It says so with `inactive: true` on a group scope, on a node
 * or on an edge (`graph-gmodel-source.ts`, which puts `INACTIVE` on the
 * element), and this module carries the word to what goes with it:
 *
 * - what is in an inactive container is inactive, at any depth;
 * - an edge is inactive when its scope is, or when one of its ends is on an
 *   inactive element: a connection to what is not there carries nothing.
 *
 * Which scopes are is the document's to say (`inactiveOf`, as the lists of a
 * run read it); the rest is read from the finished model, where the members
 * are in their containers. Run before the edges are cut at the group frames
 * (`group-edges.ts`): each piece takes the word from its edge. A model where
 * nothing is inactive is left as it is.
 */
import { inactiveOf, isInactive, WorkflowDiagramCss, WorkflowDiagramMetadata } from '@dialogram/shared';
import type { GEdge, GModelElement, PyGraph } from './graph-gmodel-source';

/** Say that `element` takes no part in what runs, and draw it so. */
export function markInactive(element: GModelElement): void {
    element.args = { ...(element.args ?? {}), [WorkflowDiagramMetadata.INACTIVE]: true };
    if (!element.cssClasses?.includes(WorkflowDiagramCss.INACTIVE)) {
        element.cssClasses = [...(element.cssClasses ?? []), WorkflowDiagramCss.INACTIVE];
    }
}

/** Take the word back: of an element that stands for something active too. */
export function unmarkInactive(element: GModelElement): void {
    if (element.args) {
        delete (element.args as Record<string, unknown>)[WorkflowDiagramMetadata.INACTIVE];
    }
    if (element.cssClasses?.includes(WorkflowDiagramCss.INACTIVE)) {
        element.cssClasses = element.cssClasses.filter(cls => cls !== WorkflowDiagramCss.INACTIVE);
    }
}

const isNode = (element: GModelElement): boolean => typeof element.type === 'string' && element.type.startsWith('node');
const isEdge = (element: GModelElement): element is GEdge => typeof element.type === 'string' && element.type.startsWith('edge');

/** Mark what goes with each inactive element of `children`, the root's, made of `graph`: see the module's note. */
export function spreadInactive(children: GModelElement[], graph: PyGraph): void {
    const scopes = inactiveOf(graph).scopes;
    const inScope = (element: GModelElement, key: string): boolean =>
        scopes.has((element.args as Record<string, unknown> | undefined)?.[key] as string);
    /** Every element in an inactive one, itself included: what an edge's end may name. */
    const within = new Set<string>();
    const edges: GEdge[] = [];
    const visit = (element: GModelElement, inInactive: boolean): void => {
        if (isEdge(element)) {
            edges.push(element);
            return;
        }
        const inactive = inInactive || isInactive(element) || inScope(element, 'wf:scope') || inScope(element, 'wf:scopeId');
        if (inactive) {
            within.add(element.id);
            // Its own pins are on a frame's border, and not in what its view dims.
            if (isNode(element) || (element.args as Record<string, unknown> | undefined)?.[WorkflowDiagramMetadata.FRAME_PIN] === true) {
                markInactive(element);
            }
        }
        for (const child of element.children ?? []) {
            visit(child, inactive);
        }
    };
    children.forEach(child => visit(child, false));
    for (const edge of edges) {
        if (isInactive(edge) || inScope(edge, 'wf:scope') || within.has(edge.sourceId) || within.has(edge.targetId)) {
            markInactive(edge);
        }
    }
}
