// "Add to Diagram" on a catalog's row, and the platform's place command it
// runs: when it is offered and when it is refused, each with its words; the
// target the provider is asked about; the editor in front of two; and the
// placement sent as the palette's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFINITION_CATALOG_CONTRACT,
    PlaceDefinitionAction,
    type DefinitionCatalogProvider,
    type DefinitionItem,
    type DefinitionPlacementRequest,
    type DefinitionProject,
    type PlacementTarget
} from '@dialogram/shared';
import {
    CHECK_WAIT_MS, NOT_A_DEFINITION, addToDiagram, noAnswerInTime, noDiagram, noPlacement, noReadableAnswer, projectOf, refused, type FrontTab
} from '../src/extension/catalog/add-to-diagram';
import { NO_DIAGRAM_IN_FRONT, editorOf, placeDefinition, viewChanged, type PlacementEditor } from '../src/extension/diagram/place-definition';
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

    describe('reads only a yes as a yes, and says every refusal in one whole line', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('refuses an answer of the check that is not one: only { ok: true } places', async () => {
            for (const answer of [false, null, undefined, 'yes', 1, {}, { ok: 'no' }, { ok: 1 }, { ok: 'true' }]) {
                const { host, told, dispatched } = world([shows()]);
                const check = provider({ canPlace: () => answer as never });
                expect(await addToDiagram(row(up), check, placement, host)).toBe('refused');
                expect(told).toEqual([noReadableAnswer(up)]);
                expect(dispatched).toEqual([]);
            }
            expect(noReadableAnswer(up)).toBe("'Up' was not added: the check of whether it may go on this diagram gave no answer it could read.");
        });

        it('stops waiting for a check that does not answer, says so, and places nothing when it answers late', async () => {
            vi.useFakeTimers();
            let answer: ((value: { ok: true }) => void) | undefined;
            const { host, told, dispatched } = world([shows()]);
            const adding = addToDiagram(row(up), provider({
                canPlace: () => new Promise(resolve => { answer = resolve; })
            }), placement, host);
            await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS - 1);
            expect(told).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(await adding).toBe('refused');
            expect(told).toEqual([noAnswerInTime(up)]);
            answer?.({ ok: true });
            await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
            expect(dispatched).toEqual([]);
            expect(told).toHaveLength(1);
            expect(CHECK_WAIT_MS).toBe(5000);
            expect(noAnswerInTime(up)).toBe("'Up' was not added: the check of whether it may go on this diagram did not answer within 5 seconds.");
        });

        it('says a reason of many lines, escapes and any length as one line, cut as a product\'s line', async () => {
            const reason = `first line\nsecond \u001b[31mred\u001b[0m line\r\nthird ${'x'.repeat(2000)}`;
            const { host, told } = world([shows()]);
            await addToDiagram(row(up), provider({ canPlace: () => ({ ok: false, reason }) }), placement, host);
            expect(told).toHaveLength(1);
            // eslint-disable-next-line no-control-regex
            expect(told[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
            expect(told[0].startsWith("'Up' cannot be added to this diagram: first line second red line  third xxx")).toBe(true);
            expect(told[0].endsWith('…')).toBe(true);
            expect(Array.from(told[0]).length).toBeLessThanOrEqual("'Up' cannot be added to this diagram: ".length + 501);
        });

        it('says a check that throws by the first line of its message, never its stack', async () => {
            const { host, told } = world([shows()]);
            await addToDiagram(row(up), provider({
                canPlace: () => { throw new Error('boom\n    at canPlace (file.ts:1:1)\n    at x'); }
            }), placement, host);
            expect(told).toEqual(["'Up' cannot be added to this diagram: the check of it failed (boom)."]);
            const { host: other, told: said } = world([shows()]);
            await addToDiagram(row(up), provider({ canPlace: () => { throw '\u001b[1m\n'; } }), placement, other);
            expect(said).toEqual(["'Up' cannot be added to this diagram: the check of it failed."]);
        });

        it('says the platform\'s own refusals in one line too', async () => {
            const { host, told } = world([shows()]);
            host.executeCommand = async () => ({ ok: false, reason: 'The diagram\nin front \u001b[1msaid no.' });
            await addToDiagram(row(up), provider(), placement, host);
            expect(told).toEqual(['The diagram in front said no.']);
            const { host: placing, told: said } = world([shows()]);
            placing.executeCommand = async (_command, request) => request.step === 'target'
                ? { ok: true, target: { uri: 'file:///w/p/flow.py', documentUri: 'file:///w/p/flow.py', view: 'main', readOnly: false } }
                : { ok: false, reason: 'Not\r\nplaced.' };
            await addToDiagram(row(up), provider(), placement, placing);
            expect(said).toEqual(['Not  placed.']);
        });

        it('says a refusal of no reason in a whole sentence', async () => {
            for (const answer of [{ ok: false }, { ok: false, reason: '' }, { ok: false, reason: ' \n\t ' }, { ok: false, reason: 3 }]) {
                const { host, told, dispatched } = world([shows()]);
                await addToDiagram(row(up), provider({ canPlace: () => answer as never }), placement, host);
                expect(told).toEqual(["'Up' cannot be added to this diagram, and its check gave no reason."]);
                expect(dispatched).toEqual([]);
            }
            expect(refused(up, '')).toBe("'Up' cannot be added to this diagram, and its check gave no reason.");
        });
    });

    describe('places on the view the check was asked about, or on none', () => {
        it('refuses with its words when the diagram shows another view at the placement than at the check', async () => {
            for (const now of [
                { sourceUri: 'file:///w/p/flow.py', view: 'other', readOnly: false },
                { sourceUri: 'file:///w/p/q/inner.py', view: 'main', readOnly: false },
                { sourceUri: 'file:///w/p/q/inner.py', view: 'inner', readOnly: false }
            ]) {
                const editor = shows();
                const { host, told, dispatched } = world([editor]);
                const asked = host.executeCommand;
                host.executeCommand = async (command, request) => {
                    if (request.step === 'place') {
                        editor.viewState = now;
                    }
                    return asked(command, request);
                };
                expect(await addToDiagram(row(up), provider({ canPlace: () => ({ ok: true }) }), placement, host)).toBe('refused');
                expect(told).toEqual([viewChanged("'Up'")]);
                expect(dispatched).toEqual([]);
            }
            expect(viewChanged("'Up'")).toBe("The diagram in front showed another view once 'Up' was checked: 'Up' is not added. Add it again to check it for the view it shows now.");
        });

        it('sends the view it was checked for with the placement, and the command refuses a placement that names none', async () => {
            const { host, requests } = world([shows()]);
            await addToDiagram(row(up), provider(), placement, host);
            expect(requests.map(request => request.checked)).toEqual([
                undefined,
                { documentUri: 'file:///w/p/flow.py', uri: 'file:///w/p/flow.py', view: 'main' }
            ]);
            const bare = { step: 'place', documentUri: 'file:///w/p/flow.py', label: "'Up'", placement: { elementTypeId: 'node:task' } };
            expect(placeDefinition(bare, { editorsOf: () => [shows()], dispatch: () => undefined })).toEqual({ ok: false, reason: viewChanged("'Up'") });
        });

        it('takes the view the host keeps as it took it for the check', async () => {
            const editor = shows({ viewState: { readOnly: false }, shownSourceUri: 'file:///w/p/flow.py', networkName: 'main' });
            const { host, told, dispatched } = world([editor]);
            const asked = host.executeCommand;
            host.executeCommand = async (command, request) => {
                if (request.step === 'place') {
                    editor.networkName = 'other';
                }
                return asked(command, request);
            };
            await addToDiagram(row(up), provider(), placement, host);
            expect(told).toEqual([viewChanged("'Up'")]);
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
