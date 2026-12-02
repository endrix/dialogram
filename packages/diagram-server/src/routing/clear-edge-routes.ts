import { GEdge } from '@eclipse-glsp/server';

export function clearAllEdgeRoutingPoints(root: any): void {
    const visit = (element: any): void => {
        if (!element) {
            return;
        }
        if (element instanceof GEdge) {
            delete (element as any).routingPoints;
            const args = (element as any).args as Record<string, unknown> | undefined;
            if (args && typeof args === 'object') {
                delete (args as any)['cal:manualRoute'];
            }
        }
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                visit(child);
            }
        }
    };
    visit(root);
}

/**
 * Runs a layout that starts from cleared edge routes, and puts the routes back
 * when the layout fails: refused, or an error of the engine.
 *
 * The routes are cleared so that ELK routes every edge anew. A layout that
 * does not run puts nothing in their place, and the model would go on with
 * every edge a straight line between nodes that never moved. So the diagram
 * stays as it was.
 */
export async function layoutFromClearedRoutes<T>(root: any, layout: () => Promise<T>): Promise<T> {
    const routes: Array<{ edge: any; routingPoints: unknown; manual: unknown; hadManual: boolean }> = [];
    const visit = (element: any): void => {
        if (!element) {
            return;
        }
        if (element instanceof GEdge) {
            const args = (element as any).args as Record<string, unknown> | undefined;
            const hadManual = !!args && typeof args === 'object' && 'cal:manualRoute' in args;
            routes.push({ edge: element, routingPoints: (element as any).routingPoints, manual: hadManual ? args!['cal:manualRoute'] : undefined, hadManual });
        }
        const children = element.children as any[] | undefined;
        if (Array.isArray(children)) {
            for (const child of children) {
                visit(child);
            }
        }
    };
    visit(root);
    clearAllEdgeRoutingPoints(root);
    try {
        return await layout();
    } catch (error) {
        for (const { edge, routingPoints, manual, hadManual } of routes) {
            if (routingPoints === undefined) {
                delete edge.routingPoints;
            } else {
                edge.routingPoints = routingPoints;
            }
            if (hadManual && edge.args && typeof edge.args === 'object') {
                edge.args['cal:manualRoute'] = manual;
            }
        }
        throw error;
    }
}
