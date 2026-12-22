// @vitest-environment happy-dom
/**
 * The property panel's contribution point for annotation cards
 * (`annotation-editor.ts`): an editor a product binds draws its controls into
 * its annotation's card, owns the arguments it shows, and writes the
 * annotation on Save. Without editors the card is the plain one, a free row
 * per argument.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container, ContainerModule } from 'inversify';
import { ChangeBoundsTool, TYPES } from '@eclipse-glsp/client';
import { __setRegistrationSink } from './glsp-stub';
import { AnnotationEditor, type AnnotationEditorContext } from '../src/annotation-editor';
import { PropertyPanel } from '../src/property-panel';
import { workflowFeaturesModule } from '../src/stock-features.module';
import { EditOutcomeActionHandler } from '../src/edit-outcome-action-handler';
import { EditOutcomeAction, EditOutcomeReceiptAction, WorkflowDiagramMetadata, WorkflowDiagramTypes, type EditOutcome } from '@dialogram/shared';
import { installPage, taskNode } from './panel-harness/harness';
import { TestPanel, button, card, resetPanel, rootOf, section, tick } from './panel-harness/panel';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());
// The stock module starts loading the edge router's WASM; nothing here routes.
vi.mock('../src/libavoid-loader', async (original) => ({
    ...(await original<typeof import('../src/libavoid-loader')>()),
    preloadLibavoid: async () => undefined
}));

const UPDATE = 'dialogram.updateDefinitionAnnotation';

/** An editor for `@probe(level=..., ...)`: one input for `level`, and a GUI-only `expanded` it keeps in the map. */
function probeEditor(seen: AnnotationEditorContext[] = [], name = 'probe', label = `Add @${name}`): AnnotationEditor {
    return {
        annotationName: name,
        reservedArgs: ['level', 'expanded'],
        guiOnlyArgs: ['expanded'],
        mergeArgUpdates: true,
        quickAdd: { label, title: 'Add a probe', annotationText: '@probe(level=1)' },
        formatAnnotation: (_args, pairs) =>
            `@probe(${pairs.filter(([k]) => k !== 'expanded').map(([k, v]) => `${k}=${v}`).join(', ')})`,
        render(context) {
            seen.push(context);
            const input = document.createElement('input');
            input.className = 'probe-level';
            input.value = context.args.get('level') ?? '';
            input.addEventListener('input', () => context.args.set('level', input.value));
            context.body.appendChild(input);
            context.args.set('expanded', 'true');
        }
    };
}

const PROBE = { name: 'probe', arguments: [{ name: 'level', value: '1' }, { name: 'note', value: '"x"' }] };

function panelWith(editors: AnnotationEditor[] | undefined): TestPanel {
    const panel = new TestPanel();
    (panel as any).contributedAnnotationEditors = editors;
    return panel;
}

const freeRowKeys = (scope: Element) =>
    [...scope.querySelectorAll('.annotation-add-row .annotation-add-key')].map(input => (input as HTMLInputElement).value);

const headerButtons = () =>
    [...section('Annotations')!.querySelectorAll('.section-actions button')].map(b => b.textContent);

beforeEach(() => {
    resetPanel();
    installPage();
});

afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
});

describe('a contributed annotation editor', () => {
    it('draws its controls in its annotation’s card, and the free rows skip the arguments it owns', () => {
        const seen: AnnotationEditorContext[] = [];
        const panel = panelWith([probeEditor(seen)]);
        const node = taskNode('probed', [PROBE]);
        const root = rootOf(node);
        panel.show(node, root);

        const probeCard = card('probe');
        expect((probeCard.querySelector('input.probe-level') as HTMLInputElement).value).toBe('1');
        expect(freeRowKeys(probeCard)).toEqual(['note']);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ elementId: 'node:scope:root:probed', requestDiscovery: true, root });
        expect(seen[0].body).toBe(probeCard.querySelector('.annotation-body'));
        expect(seen[0].dispatcher).toBe((panel as any).actionDispatcher);
    });

    it('saves the text it formats, and merges only the arguments it changed, without the GUI-only ones', async () => {
        const panel = panelWith([probeEditor()]);
        panel.show(taskNode('probed', [PROBE]));
        const input = card('probe').querySelector('input.probe-level') as HTMLInputElement;
        input.value = '2';
        input.dispatchEvent(new Event('input'));
        button(card('probe'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).toEqual({
            kind: UPDATE, isOperation: true, elementId: 'node:scope:root:probed', action: 'upsert',
            annotationName: 'probe', annotationText: '@probe(level=2, note="x")',
            argUpdates: { level: '2' }
        });
    });

    it('sends the arguments it cleared as removals, and an argument it added as an update', async () => {
        const seen: AnnotationEditorContext[] = [];
        const panel = panelWith([probeEditor(seen)]);
        panel.show(taskNode('probed', [PROBE]));
        seen[0].args.delete('note');
        seen[0].args.set('level', '');
        seen[0].args.set('extra', '3');
        button(card('probe'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).toMatchObject({ argUpdates: { extra: '3' }, argRemovals: ['level', 'note'] });
    });

    it('removes only what the source has and the card showed, not a default it filled in nor one it dropped while drawing', async () => {
        const seen: AnnotationEditorContext[] = [];
        const filling: AnnotationEditor = {
            ...probeEditor(seen),
            render(context) {
                seen.push(context);
                context.args.set('hooks', 'true');
                context.args.delete('note');
            }
        };
        const panel = panelWith([filling]);
        panel.show(taskNode('probed', [PROBE]));
        seen[0].args.delete('hooks');
        seen[0].args.set('level', '5');
        button(card('probe'), 'Save').click();
        await tick();
        const sent = panel.last(UPDATE);
        expect(sent.argUpdates).toEqual({ level: '5' });
        expect(sent.argRemovals).toBeUndefined();
    });

    it('compares a save the editor makes while drawing with what was loaded', async () => {
        const saving: AnnotationEditor = {
            ...probeEditor(),
            render(context) {
                context.args.set('level', '9');
                context.save();
            }
        };
        const panel = panelWith([saving]);
        panel.show(taskNode('probed', [PROBE]));
        await tick();
        expect(panel.last(UPDATE)?.argUpdates).toEqual({ level: '9' });
    });

    it('sends nothing when nothing changed, the defaults it filled in at render included, and says so on the button', async () => {
        const seen: AnnotationEditorContext[] = [];
        const filling: AnnotationEditor = {
            ...probeEditor(seen),
            render(context) {
                seen.push(context);
                context.args.set('level', context.args.get('level') ?? '1');
                context.args.set('shown', 'true');
            }
        };
        const panel = panelWith([filling]);
        panel.show(taskNode('probed', [PROBE]));
        vi.useFakeTimers();
        try {
            const save = button(card('probe'), 'Save');
            save.click();
            expect(panel.last(UPDATE)).toBeUndefined();
            expect(save.textContent).toBe('No changes');
            vi.advanceTimersByTime(1500);
            expect(save.textContent).toBe('Save');
        } finally {
            vi.useRealTimers();
        }
    });

    it('clicks the card’s Save through its context', async () => {
        const seen: AnnotationEditorContext[] = [];
        const panel = panelWith([probeEditor(seen)]);
        panel.show(taskNode('probed', [PROBE]));
        seen[0].args.set('level', '4');
        seen[0].save();
        await tick();
        expect(panel.last(UPDATE)?.annotationText).toBe('@probe(level=4, note="x")');
    });

    it('adds its annotation from the header, before the wizard', async () => {
        const panel = panelWith([probeEditor()]);
        panel.show(taskNode('plain', []));
        expect(headerButtons()).toEqual(['Add @probe', 'Wizard…']);
        const add = button(section('Annotations')!, 'Add @probe');
        expect(add.title).toBe('Add a probe');
        add.click();
        await tick();
        expect(panel.last(UPDATE)).toEqual({
            kind: UPDATE, isOperation: true, elementId: 'node:scope:root:plain', action: 'upsert',
            annotationName: 'probe', annotationText: '@probe(level=1)'
        });
    });

    it('is replaced by a later editor of the same annotation, which keeps its place', () => {
        const first: AnnotationEditorContext[] = [];
        const second: AnnotationEditorContext[] = [];
        const panel = panelWith([probeEditor(first), probeEditor([], 'other'), probeEditor(second, 'probe', 'Add @probe again')]);
        panel.show(taskNode('probed', [PROBE]));
        expect([first.length, second.length]).toEqual([0, 1]);
        expect(card('probe').querySelectorAll('input.probe-level')).toHaveLength(1);
        expect(headerButtons()).toEqual(['Add @probe again', 'Add @other', 'Wizard…']);
    });

    it('leaves its GUI-only arguments out of the text and the updates, whether or not it merges', async () => {
        const plain = { ...probeEditor(), mergeArgUpdates: false, formatAnnotation: undefined };
        const panel = panelWith([plain]);
        panel.show(taskNode('probed', [PROBE]));
        button(card('probe'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).toEqual({
            kind: UPDATE, isOperation: true, elementId: 'node:scope:root:probed', action: 'upsert',
            annotationName: 'probe', annotationText: '@probe(level=1, note="x")'
        });
    });
});

describe('the panel without annotation editors', () => {
    it('draws every argument as a free row, and saves the plain text', async () => {
        const panel = panelWith(undefined);
        panel.show(taskNode('bare', [{
            name: 'agent',
            arguments: [{ name: 'prompt', value: '"hi"' }, { name: 'model', value: '"m"' }]
        }]));
        expect(headerButtons()).toEqual(['Wizard…']);
        expect(freeRowKeys(card('agent'))).toEqual(['prompt', 'model']);
        button(card('agent'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).toEqual({
            kind: UPDATE, isOperation: true, elementId: 'node:scope:root:bare', action: 'upsert',
            annotationName: 'agent', annotationText: '@agent(prompt="hi", model="m")'
        });
    });

    it('writes one argument a line when they do not fit one', async () => {
        const panel = panelWith(undefined);
        const prompt = `"${'a long prompt '.repeat(6).trim()}"`;
        panel.show(taskNode('bare', [{ name: 'agent', arguments: [{ name: 'prompt', value: prompt }, { name: 'model', value: '"m"' }] }]));
        button(card('agent'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)?.annotationText).toBe(`@agent(\n    prompt=${prompt},\n    model="m"\n)`);
    });
});

describe('the editors the panel is given', () => {
    const dispatcher = { dispatch: async () => undefined, dispatchAll: async () => undefined };

    function stockContainer(...products: ContainerModule[]): Container {
        const container = new Container();
        // What the stock module rebinds, as GLSP's default modules bind it.
        container.bind(ChangeBoundsTool).toSelf().inSingletonScope();
        container.bind(TYPES.IActionDispatcher).toConstantValue(dispatcher);
        container.load(workflowFeaturesModule, ...products);
        return container;
    }

    const names = (panel: PropertyPanel) => (panel as any).annotationEditors().map((e: AnnotationEditor) => e.annotationName);

    it('are none in the stock diagram, and only a product’s when it binds one', () => {
        const product = new ContainerModule(bind => {
            bind(AnnotationEditor).toConstantValue(probeEditor());
        });
        expect(names(stockContainer().get(PropertyPanel))).toEqual([]);
        expect(names(stockContainer(product).get(PropertyPanel))).toEqual(['probe']);
    });

    it('are those every module binds, in the order they were bound', () => {
        const first = new ContainerModule(bind => {
            bind(AnnotationEditor).toConstantValue(probeEditor([], 'tool'));
            bind(AnnotationEditor).toConstantValue(probeEditor([], 'agent'));
        });
        const second = new ContainerModule(bind => {
            bind(AnnotationEditor).toConstantValue(probeEditor());
        });
        expect(names(stockContainer(first, second).get(PropertyPanel))).toEqual(['tool', 'agent', 'probe']);
    });

    it('take a later module’s editor in place of an earlier one’s for its annotation', () => {
        const mine = probeEditor([], 'agent');
        const first = new ContainerModule(bind => {
            bind(AnnotationEditor).toConstantValue(probeEditor([], 'tool'));
            bind(AnnotationEditor).toConstantValue(probeEditor([], 'agent'));
        });
        const second = new ContainerModule(bind => {
            bind(AnnotationEditor).toConstantValue(mine);
        });
        const editors = (stockContainer(first, second).get(PropertyPanel) as any).annotationEditors();
        expect(editors.map((e: AnnotationEditor) => e.annotationName)).toEqual(['tool', 'agent']);
        expect(editors[1]).toBe(mine);
    });

    it('are none when nothing is bound', () => {
        const container = new Container();
        container.bind(TYPES.IActionDispatcher).toConstantValue(dispatcher);
        container.bind(PropertyPanel).toSelf();
        expect(names(container.get(PropertyPanel))).toEqual([]);
    });
});

describe('the outcome of a card’s Save', () => {
    /** An editor that hears the outcome of its Save: what each drawing of its card was given and heard. */
    function hearingEditor(drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }>): AnnotationEditor {
        const plain = probeEditor();
        return {
            ...plain,
            readsEditOutcome: true,
            render(context) {
                const heard: EditOutcome[] = [];
                drawn.push({ context, heard });
                context.onEditOutcome(outcome => heard.push(outcome));
                plain.render(context);
            }
        };
    }
    const typeLevel = (value: string): void => {
        const input = card('probe').querySelector('input.probe-level') as HTMLInputElement;
        input.value = value;
        input.dispatchEvent(new Event('input'));
    };
    const REFUSED: EditOutcome = { ok: false, code: 'invalid_value', message: "option 'level' must be at least 1, not 0", warnings: [] };
    const WARNED: EditOutcome = { ok: true, warnings: [{ code: 'unchecked', message: 'level is written unchecked' }] };

    it('is asked for by an editor that reads it, under an id of the panel’s', async () => {
        const panel = panelWith([hearingEditor([])]);
        panel.show(taskNode('probed', [PROBE]));
        typeLevel('2');
        button(card('probe'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).toMatchObject({ argUpdates: { level: '2' }, outcomeId: expect.any(String) });
    });

    it('reaches the card as drawn: a refusal with nothing redrawn, the field holding what was typed', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        typeLevel('0');
        button(card('probe'), 'Save').click();
        await tick();
        panel.editOutcomeArrived(panel.last(UPDATE).outcomeId, REFUSED);
        expect(drawn).toHaveLength(1);
        expect(drawn[0]!.heard).toEqual([REFUSED]);
        expect((card('probe').querySelector('input.probe-level') as HTMLInputElement).value).toBe('0');
        // An id answered once, or never given, reaches no card.
        panel.editOutcomeArrived(panel.last(UPDATE).outcomeId, WARNED);
        panel.editOutcomeArrived('someone else’s', WARNED);
        expect(drawn[0]!.heard).toEqual([REFUSED]);
    });

    it('is given to the card drawn again after an edit written, until its next Save', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        const node = taskNode('probed', [PROBE]);
        panel.show(node);
        typeLevel('2');
        button(card('probe'), 'Save').click();
        await tick();
        const outcomeId = panel.last(UPDATE).outcomeId;
        // The model read back from the edit written may come before the answer, or after it.
        panel.show(taskNode('probed', [{ name: 'probe', arguments: [{ name: 'level', value: '2' }] }]));
        expect(drawn[1]!.context.editOutcome).toBeUndefined();
        panel.editOutcomeArrived(outcomeId, WARNED);
        expect(drawn[0]!.heard).toEqual([]);
        expect(drawn[1]!.heard).toEqual([WARNED]);
        panel.show(taskNode('probed', [{ name: 'probe', arguments: [{ name: 'level', value: '2' }] }]));
        expect(drawn[2]!.context.editOutcome).toEqual(WARNED);
        typeLevel('3');
        button(card('probe'), 'Save').click();
        await tick();
        panel.show(taskNode('probed', [{ name: 'probe', arguments: [{ name: 'level', value: '3' }] }]));
        expect(drawn[3]!.context.editOutcome).toBeUndefined();
    });

    it('is not kept for a card of another element', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        typeLevel('2');
        button(card('probe'), 'Save').click();
        await tick();
        panel.editOutcomeArrived(panel.last(UPDATE).outcomeId, WARNED);
        panel.show(taskNode('other', [PROBE]));
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn.map(each => each.context.editOutcome)).toEqual([undefined, undefined, undefined]);
    });

    it('is not asked for by an editor that does not read it', async () => {
        const drawn: AnnotationEditorContext[] = [];
        const panel = panelWith([probeEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        typeLevel('2');
        button(card('probe'), 'Save').click();
        await tick();
        expect(panel.last(UPDATE)).not.toHaveProperty('outcomeId');
        expect(drawn[0]).not.toHaveProperty('editOutcome');
    });

    it('comes from the server as a client action the stock diagram hands to the panel', () => {
        const registered: Array<{ op: string; kind?: unknown; handler?: unknown }> = [];
        __setRegistrationSink(entry => registered.push(entry));
        try {
            const container = new Container();
            container.bind(ChangeBoundsTool).toSelf().inSingletonScope();
            container.bind(TYPES.IActionDispatcher).toConstantValue({ dispatch: async () => undefined, dispatchAll: async () => undefined });
            container.load(workflowFeaturesModule);
        } finally {
            __setRegistrationSink(undefined);
        }
        expect(registered).toContainEqual({ op: 'actionHandler', kind: EditOutcomeAction.KIND, handler: 'EditOutcomeActionHandler' });
        const panel = new TestPanel();
        const arrived = vi.spyOn(panel, 'editOutcomeArrived').mockImplementation(id => id === 'shown');
        const handler = new EditOutcomeActionHandler();
        (handler as any).panel = panel;
        // Answered to the server: a card showed it, or the server says it.
        expect(handler.handle(EditOutcomeAction.create('shown', WARNED))).toEqual(EditOutcomeReceiptAction.create('shown', true));
        expect(handler.handle(EditOutcomeAction.create('id', WARNED))).toEqual(EditOutcomeReceiptAction.create('id', false));
        expect(handler.handle({ kind: 'another' })).toBeUndefined();
        expect(arrived.mock.calls).toEqual([['shown', WARNED], ['id', WARNED]]);
    });

    /** Save the probe card with `level`; the id its Save carries. */
    async function saveLevel(panel: TestPanel, level: string): Promise<string> {
        typeLevel(level);
        button(card('probe'), 'Save').click();
        await tick();
        return panel.last(UPDATE).outcomeId;
    }

    it('answers that the card showed it when the card that asked is drawn and listening', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        expect(panel.editOutcomeArrived(await saveLevel(panel, '0'), REFUSED)).toBe(true);
        expect(drawn[0]!.heard).toEqual([REFUSED]);
        // Drawn again (the same element), it is the new card that shows it.
        const id = await saveLevel(panel, '0');
        panel.show(taskNode('probed', [PROBE]));
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(true);
        expect(drawn[1]!.heard).toEqual([REFUSED]);
    });

    it('answers not shown when another element is shown (L1), and again after a third and back (L2)', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        const first = await saveLevel(panel, '0');
        panel.show(taskNode('other', [PROBE]));
        expect(panel.editOutcomeArrived(first, REFUSED)).toBe(false);
        expect(drawn.flatMap(each => each.heard)).toEqual([]);
        // Back on the element that asked, the card is given the refusal.
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn.at(-1)!.context.editOutcome).toEqual(REFUSED);

        const second = await saveLevel(panel, '0');
        panel.show(taskNode('other', [PROBE]));
        expect(panel.editOutcomeArrived(second, REFUSED)).toBe(false);
        panel.show(taskNode('third', [PROBE]));
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn.at(-1)!.context.editOutcome).toBeUndefined();
    });

    it('answers by the card drawn for a port of the node, and not shown once the card that asked is out of the page', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        const node = taskNode('probed', [PROBE]);
        const port = { id: `${node.id}.level`, type: WorkflowDiagramTypes.PORT_INPUT, parent: node, children: [], args: { [WorkflowDiagramMetadata.PORT_NAME]: 'level', [WorkflowDiagramMetadata.IS_INPUT_PORT]: true } };
        node.children = [port];
        panel.show(node);
        const id = await saveLevel(panel, '0');
        // A port selected draws its node's panel, the card with it: that card shows it.
        panel.show(port, rootOf(node));
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(true);
        expect(drawn.at(-1)!.heard).toEqual([REFUSED]);
        // A card taken out of the page shows nothing, whatever still listens.
        const again = await saveLevel(panel, '0');
        document.getElementById('property-content')!.innerHTML = '';
        expect(panel.editOutcomeArrived(again, REFUSED)).toBe(false);
    });

    it('answers not shown when the card is in a collapsed section, or the page is hidden', async () => {
        const panel = panelWith([hearingEditor([])]);
        panel.show(taskNode('probed', [PROBE]));
        const id = await saveLevel(panel, '0');
        card('probe').closest('.property-section')!.classList.add('collapsed');
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(false);
        card('probe').closest('.property-section')!.classList.remove('collapsed');
        const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        try {
            expect(panel.editOutcomeArrived(await saveLevel(panel, '0'), REFUSED)).toBe(false);
        } finally {
            hidden.mockRestore();
        }
    });

    it('answers not shown for a card that reads outcomes and listens for none', async () => {
        const panel = panelWith([{ ...probeEditor(), readsEditOutcome: true }]);
        panel.show(taskNode('probed', [PROBE]));
        expect(panel.editOutcomeArrived(await saveLevel(panel, '0'), REFUSED)).toBe(false);
    });

    it('answers not shown for an id it did not give, or gave and was already answered', async () => {
        const panel = panelWith([hearingEditor([])]);
        panel.show(taskNode('probed', [PROBE]));
        const id = await saveLevel(panel, '0');
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(true);
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(false);
        expect(panel.editOutcomeArrived('someone else’s', REFUSED)).toBe(false);
    });

    it('is given to the card drawn again after a refusal, the file as it was', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        panel.editOutcomeArrived(await saveLevel(panel, '0'), REFUSED);
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn[1]!.context.editOutcome).toEqual(REFUSED);
    });

    it('is no longer given once the edit written is undone: the card drawn from what it was saved from', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([hearingEditor(drawn)]);
        panel.show(taskNode('probed', [PROBE]));
        const id = await saveLevel(panel, '2');
        // Drawn from the file before the edit is read back: kept.
        panel.show(taskNode('probed', [PROBE]));
        panel.editOutcomeArrived(id, WARNED);
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn[2]!.context.editOutcome).toEqual(WARNED);
        // The edit read back, then undone.
        panel.show(taskNode('probed', [{ name: 'probe', arguments: [{ name: 'level', value: '2' }, { name: 'note', value: '"x"' }] }]));
        expect(drawn[3]!.context.editOutcome).toEqual(WARNED);
        panel.show(taskNode('probed', [PROBE]));
        expect(drawn[4]!.context.editOutcome).toBeUndefined();
    });

    it('is asked for by a text Save too (an editor that does not merge)', async () => {
        const drawn: Array<{ context: AnnotationEditorContext; heard: EditOutcome[] }> = [];
        const panel = panelWith([{ ...hearingEditor(drawn), mergeArgUpdates: false }]);
        panel.show(taskNode('probed', [PROBE]));
        const id = await saveLevel(panel, '2');
        expect(panel.last(UPDATE)).toMatchObject({ annotationText: expect.stringContaining('level=2'), outcomeId: expect.any(String) });
        expect(panel.last(UPDATE)).not.toHaveProperty('argUpdates');
        expect(panel.editOutcomeArrived(id, REFUSED)).toBe(true);
    });
});
