/**
 * The background menu's layouts sit in one "Layout" submenu: Default Layout
 * (the product's own) first, then the ones a reader may try instead. A
 * read-only view keeps it: laying out writes nothing to the source. A canvas
 * with no node has nothing to lay out, and no such entry.
 */
import { describe, expect, it } from 'vitest';
import { GCompartment, GGraph, GNode } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { LAYOUT_MENU_ID, WorkflowContextMenuItemProvider } from '../src/server/context-menu-item-provider';

const NODE = { id: 'n', type: WorkflowDiagramTypes.NODE_ACTOR };

function backgroundMenu(args: Record<string, unknown> = {}, children: unknown[] = [NODE]): any[] {
    const root: any = { id: 'root', type: 'graph', args, children };
    const provider: any = new WorkflowContextMenuItemProvider();
    provider.modelState = { sourceUri: 'file:///w/top.py', root, index: { find: () => undefined } };
    return provider.getItems([], { x: 0, y: 0 });
}

describe('the Layout submenu', () => {
    it('holds every layout, Default Layout first, and nothing else offers one', () => {
        const items = backgroundMenu();
        const layout = items.find(item => item.id === LAYOUT_MENU_ID);

        expect(layout).toMatchObject({ label: 'Layout', group: 'layout' });
        expect(layout.actions ?? []).toEqual([]);
        expect(layout.children.map((child: any) => [child.id, child.label])).toEqual([
            ['dialogram.layoutDiagramBoundaryFlow', 'Default Layout'],
            ['dialogram.layoutDiagram', 'Compact Layout'],
            ['dialogram.layoutDiagramSerpentineMesh', 'Serpentine Mesh Layout'],
            ['dialogram.layoutDiagramUntangled', 'Untangled Layout'],
            ['dialogram.layoutDiagramFreePorts', 'Free Ports Layout']
        ]);
        for (const child of layout.children) {
            expect(child.actions).toHaveLength(1);
        }
        expect(items.filter(item => item.group === 'layout').map(item => item.id)).toEqual([LAYOUT_MENU_ID]);
    });

    it('is kept in a read-only view', () => {
        const items = backgroundMenu({ [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true });

        expect(items.map(item => item.id)).toContain(LAYOUT_MENU_ID);
    });

    it('is not offered where there is no node: an empty graph, or what is drawn of none', () => {
        const outOfView = {
            'wf:errorPath': ['m', 'x'],
            'wf:hierarchy': JSON.stringify({
                path: [], workflowName: 'top', sourceUri: 'file:///w/top.py',
                children: [{ path: ['m'], workflowName: 'mid', sourceUri: 'file:///w/mid.py', children: [] }]
            }),
            'wf:navTrail': JSON.stringify([{ sourceUri: 'file:///w/top.py', workflowName: 'top' }])
        };
        for (const children of [[], [{ id: 'l', type: 'label', children: [] }, { id: 'p', type: 'port:input' }]]) {
            const menu = backgroundMenu(outOfView, children);
            expect(menu.map(item => item.id)).toContain('dialogram.goToError');
            // All the canvas offers with a node, but that entry.
            expect(menu).toEqual(backgroundMenu(outOfView).filter(item => item.id !== LAYOUT_MENU_ID));
        }
    });

    it('is offered for one node: a unit\'s port, one inside something, or a product\'s own type', () => {
        const inside = new GGraph();
        const compartment = Object.assign(new GCompartment(), { id: 'c', type: 'comp', children: [Object.assign(new GNode(), { id: 'own', type: 'mine' })] });
        inside.children = [compartment];
        for (const children of [[{ id: 'in', type: WorkflowDiagramTypes.NODE_BOUNDARY_INPUT }], inside.children]) {
            expect(backgroundMenu({}, children).map(item => item.id)).toContain(LAYOUT_MENU_ID);
        }
    });
});
