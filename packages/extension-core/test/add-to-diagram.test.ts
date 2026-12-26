// "Add to Diagram" on a catalog's row, and the platform's place command it
// runs: when it is offered and when it is refused, each with its words; the
// target the provider is asked about; the editor in front of two; and the
// placement sent as the palette's.
import { describe, expect, it } from 'vitest';
import {
    DEFINITION_CATALOG_CONTRACT,
    PlaceDefinitionAction,
    type DefinitionCatalogProvider,
    type DefinitionItem,
    type DefinitionPlacementRequest,
    type DefinitionProject,
    type PlacementTarget
} from '@dialogram/shared';
import { NOT_A_DEFINITION, addToDiagram, noDiagram, noPlacement, projectOf, refused, type FrontTab } from '../src/extension/catalog/add-to-diagram';
import { NO_DIAGRAM_IN_FRONT, editorOf, placeDefinition, type PlacementEditor } from '../src/extension/diagram/place-definition';
import type { CatalogNode } from '../src/extension/catalog/catalog-model';

const VIEW_TYPE = 'product.diagram';
const COMMAND = 'product.placeDefinition';
const PROJECT: DefinitionProject = { id: 'p', label: 'p', root: 'file:///w/p' };
const OTHER: DefinitionProject = { id: 'q', label: 'q', root: 'file:///w/p/q' };

const up: DefinitionItem = {
    id: 'Up', kind: 'task', name: 'Up',
    location: { uri: 'file:///w/p/parts.py', line: 3 },
    place: { elementTypeId: 'node:task', args: { type: 'Up' } }
};
const row = (item: DefinitionItem): CatalogNode => ({ type: 'item', id: `item/p/${item.id}`, item, project: PROJECT, showProject: false });

function provider(extra: Partial<DefinitionCatalogProvider> = {}): DefinitionCatalogProvider {
    return { contract: DEFINITION_CATALOG_CONTRACT, kinds: [{ id: 'task', label: 'Tasks' }], index: () => ({ items: [], faults: [] }), ...extra };
}

/** The editors of the platform, a host of the place command over them, and the catalog's host over that command. */
function world(editors: PlacementEditor[], tab: FrontTab | undefined = { viewType: VIEW_TYPE, documentUri: 'file:///w/p/flow.py', viewColumn: 1 }) {
    const told: string[] = [];
    const dispatched: Array<{ action: PlaceDefinitionAction.Action; clientId: string }> = [];
    const requests: DefinitionPlacementRequest[] = [];
    const placementHost = {
        editorsOf: (documentUri: string) => editors.filter(editor => editor.documentUri === documentUri),
        dispatch: (action: PlaceDefinitionAction.Action, clientId: string) => void dispatched.push({ action, clientId })
    };
    const host = {
        frontTab: () => tab,
        executeCommand: async (command: string, request: DefinitionPlacementRequest) => {
            expect(command).toBe(COMMAND);
            requests.push(request);
            return placeDefinition(request, placementHost);
        },
        projects: () => [PROJECT, OTHER],
        tell: (text: string) => void told.push(text)
    };
    return { host, told, dispatched, requests };
}

const shows = (extra: Partial<PlacementEditor> = {}): PlacementEditor => ({
    clientId: 'c1', documentUri: 'file:///w/p/flow.py', viewColumn: 1, lastActive: 1,
    viewState: { sourceUri: 'file:///w/p/flow.py', view: 'main', readOnly: false },
    ...extra
});
const placement = { viewType: VIEW_TYPE, command: COMMAND };

describe('Add to Diagram', () => {
    it('sends the placement to the diagram in front, as its palette would, after the provider said yes', async () => {
        const asked: Array<{ item: DefinitionItem; target: PlacementTarget }> = [];
        const { host, told, dispatched } = world([shows()]);
        const result = await addToDiagram(row(up), provider({
            canPlace: (item, target) => {
                asked.push({ item, target });
                return { ok: true, args: { importFrom: 'parts' } };
            }
        }), placement, host);
        expect(result).toBe('sent');
        expect(told).toEqual([]);
        expect(asked).toEqual([{
            item: up,
            target: { uri: 'file:///w/p/flow.py', documentUri: 'file:///w/p/flow.py', view: 'main', readOnly: false, rootUri: PROJECT.root, projectId: 'p' }
        }]);
        expect(dispatched).toEqual([{
            clientId: 'c1',
            action: PlaceDefinitionAction.create('node:task', { type: 'Up', importFrom: 'parts' }, "'Up'")
        }]);
    });

    it('sends it without a provider\'s check where the provider has none', async () => {
        const { host, dispatched } = world([shows()]);
        expect(await addToDiagram(row(up), provider(), placement, host)).toBe('sent');
        expect(dispatched[0].action.args).toEqual({ type: 'Up' });
    });

    it('asks about the file the view shows: a nested view inside another file\'s editor, in its own project', async () => {
        const asked: PlacementTarget[] = [];
        const { host } = world([shows({ viewState: { sourceUri: 'file:///w/p/q/inner.py', view: 'inner', readOnly: false } })]);
        await addToDiagram(row(up), provider({ canPlace: (_item, target) => (asked.push(target), { ok: true }) }), placement, host);
        expect(asked[0]).toMatchObject({ uri: 'file:///w/p/q/inner.py', documentUri: 'file:///w/p/flow.py', view: 'inner', rootUri: OTHER.root, projectId: 'q' });
    });

    describe('is refused, with its words', () => {
        it('on a row that is no definition: a group, a project, a problem, or none selected', async () => {
            for (const node of [
                { type: 'kind', id: 'k', kind: { id: 'task', label: 'Tasks' }, count: 1, children: [] },
                { type: 'project', id: 'p', project: PROJECT, count: 1, children: [] },
                { type: 'problem', id: 'x', problem: { uri: 'file:///w/p/a.py', message: 'bad' } },
                undefined
            ] as Array<CatalogNode | undefined>) {
                const { host, told, requests } = world([shows()]);
                expect(await addToDiagram(node, provider(), placement, host)).toBe('refused');
                expect(told).toEqual([NOT_A_DEFINITION]);
                expect(requests).toEqual([]);
            }
            expect(NOT_A_DEFINITION).toBe('Add to Diagram adds a definition: choose the row of a definition in the tree.');
        });

        it('on a definition the product gives no node, or by a catalog told of no diagram', async () => {
            const { host, told } = world([shows()]);
            const { place: _none, ...bare } = up;
            await addToDiagram(row(bare), provider(), placement, host);
            await addToDiagram(row(up), provider(), undefined, host);
            expect(told).toEqual([noPlacement(bare), noPlacement(up)]);
            expect(noPlacement(up)).toBe("'Up' cannot be added to a diagram: this view gives it no node.");
        });

        it('with no diagram editor in front: a text editor, another product\'s editor, no tab, or the platform not loaded', async () => {
            const tabs: Array<FrontTab | undefined> = [
                { documentUri: 'file:///w/p/flow.py', viewColumn: 1 },
                { viewType: 'other.editor', documentUri: 'file:///w/p/flow.py', viewColumn: 1 },
                undefined
            ];
            for (const tab of tabs) {
                const { host, told, requests } = world([shows()]);
                host.frontTab = () => tab;
                expect(await addToDiagram(row(up), provider(), placement, host)).toBe('refused');
                expect(told).toEqual([noDiagram(up)]);
                expect(requests).toEqual([]);
            }
            const { host, told } = world([shows()]);
            host.executeCommand = async () => {
                throw new Error("command 'product.placeDefinition' not found");
            };
            await addToDiagram(row(up), provider(), placement, host);
            expect(told).toEqual([noDiagram(up)]);
            expect(noDiagram(up)).toBe("Open a diagram first: Add to Diagram puts 'Up' on the diagram in front.");
        });

        it('on a view that takes no new node, before the provider is asked', async () => {
            let asked = 0;
            const { host, told, dispatched } = world([shows({ viewState: { readOnly: true } })]);
            await addToDiagram(row(up), provider({ canPlace: () => (asked++, { ok: true }) }), placement, host);
            expect(told).toEqual(["The diagram in front shows a view that takes no new node: 'Up' is not added."]);
            expect(asked).toBe(0);
            expect(dispatched).toEqual([]);
        });

        it('by the diagram, when its view changed between the question and the placement', async () => {
            const editor = shows();
            const { host, told, dispatched } = world([editor]);
            const asked = host.executeCommand;
            host.executeCommand = async (command, request) => {
                if (request.step === 'place') {
                    editor.viewState = { readOnly: true };
                }
                return asked(command, request);
            };
            expect(await addToDiagram(row(up), provider(), placement, host)).toBe('refused');
            expect(told).toEqual(["The diagram in front shows a view that takes no new node: 'Up' is not added."]);
            expect(dispatched).toEqual([]);
        });

        it('on a diagram that has not drawn its graph yet', async () => {
            const { host, told } = world([shows({ viewState: undefined })]);
            await addToDiagram(row(up), provider(), placement, host);
            expect(told).toEqual(["The diagram in front has not drawn its graph yet: add 'Up' again once it shows."]);
        });

        it('by the provider, with its reason; a check that throws is said as the reason', async () => {
            const { host, told, dispatched } = world([shows()]);
            await addToDiagram(row(up), provider({ canPlace: () => ({ ok: false, reason: 'it is defined in another project.' }) }), placement, host);
            await addToDiagram(row(up), provider({ canPlace: () => { throw new Error('boom'); } }), placement, host);
            expect(told).toEqual([
                refused(up, 'it is defined in another project.'),
                "'Up' cannot be added to this diagram: the check of it failed (boom)."
            ]);
            expect(told[0]).toBe("'Up' cannot be added to this diagram: it is defined in another project.");
            expect(dispatched).toEqual([]);
        });
    });

    it('takes the editor in front of two of one document: the one of the active group', async () => {
        const left = shows({ clientId: 'left', viewColumn: 1, lastActive: 5 });
        const right = shows({ clientId: 'right', viewColumn: 2, lastActive: 1 });
        const { host, dispatched } = world([left, right], { viewType: VIEW_TYPE, documentUri: 'file:///w/p/flow.py', viewColumn: 2 });
        await addToDiagram(row(up), provider(), placement, host);
        expect(dispatched.map(entry => entry.clientId)).toEqual(['right']);
        // With no group named, the one used last.
        expect(editorOf({ step: 'target', documentUri: 'file:///w/p/flow.py' }, { editorsOf: () => [left, right], dispatch: () => undefined })?.clientId).toBe('left');
    });
});

describe('the platform\'s place command', () => {
    const host = (editors: PlacementEditor[]) => ({ editorsOf: () => editors, dispatch: () => undefined });

    it('refuses a request it cannot read, and a document with no diagram editor', () => {
        expect(placeDefinition(undefined, host([shows()]))).toEqual({ ok: false, reason: NO_DIAGRAM_IN_FRONT });
        expect(placeDefinition({ step: 'other', documentUri: 'x' }, host([shows()]))).toEqual({ ok: false, reason: NO_DIAGRAM_IN_FRONT });
        expect(placeDefinition({ step: 'target', documentUri: 'file:///w/p/flow.py' }, host([]))).toEqual({ ok: false, reason: NO_DIAGRAM_IN_FRONT });
        expect(NO_DIAGRAM_IN_FRONT).toBe('Open a diagram first: Add to Diagram puts a definition on the diagram in front.');
    });

    it('takes the file and the graph the host keeps where the diagram did not say them', () => {
        const reply = placeDefinition({ step: 'target', documentUri: 'file:///w/p/flow.py' },
            host([shows({ viewState: { readOnly: false }, shownSourceUri: 'file:///w/p/inner.py', networkName: 'inner' })]));
        expect(reply).toEqual({ ok: true, target: { uri: 'file:///w/p/inner.py', documentUri: 'file:///w/p/flow.py', view: 'inner', readOnly: false } });
    });

    it('refuses a placement that names no node or carries arguments of another kind', () => {
        for (const bad of [undefined, { elementTypeId: '' }, { elementTypeId: 'node:task', args: { type: { nested: true } } }]) {
            expect(placeDefinition({ step: 'place', documentUri: 'file:///w/p/flow.py', label: "'Up'", placement: bad }, host([shows()])))
                .toEqual({ ok: false, reason: "'Up' cannot be added to a diagram: its placement names no node." });
        }
    });
});

describe('the project of a file', () => {
    it('is the deepest root that holds it, never one whose name only starts the same', () => {
        expect(projectOf('file:///w/p/q/a.py', [PROJECT, OTHER])?.id).toBe('q');
        expect(projectOf('file:///w/p/q/a.py', [OTHER, PROJECT])?.id).toBe('q');
        expect(projectOf('file:///w/p/a.py', [OTHER, PROJECT])?.id).toBe('p');
        expect(projectOf('file:///w/pq/a.py', [PROJECT])).toBeUndefined();
        expect(projectOf('file:///w/p/a.py', [{ id: 'slash', label: 's', root: 'file:///w/p/' }])?.id).toBe('slash');
    });
});
