// @vitest-environment happy-dom
/**
 * An edit says what it was begun on, in the versions of the source that the
 * producer says of a drawing, and the view: as it leaves for the server, and
 * from before a prompt or a context menu was opened, or a field of the property
 * panel was typed in, since the diagram may be drawn again while it is. A
 * drawing that says none adds nothing.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Container, ContainerModule, injectable } from 'inversify';
import { contextMenuModule, GLSPModelSource, TYPES } from '@eclipse-glsp/client';
import { ApplyLabelEditOperation, ContextMenuProviderRegistry } from '@eclipse-glsp/sprotty';
import { EditScopeOperation, WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { diagramBaseModule } from '../src/base.module';
import { createDiagramContainer } from '../src/container';
import {
    WorkflowEditAnnotationsAction, WorkflowEditAnnotationsActionHandler, WorkflowEditParametersAction, WorkflowEditParametersActionHandler, WorkflowPromptLabelEditAction, WorkflowPromptLabelEditActionHandler,
    WorkflowPromptRenameEntityAction, WorkflowPromptRenameEntityActionHandler
} from '../src/editing-action-handlers';
import { VscodeUi } from '../src/vscode-ui';
import { installPage } from './panel-harness/harness';
import { resetPanel, TestPanel } from './panel-harness/panel';

// The stand-in loads no module into the container. Here the modules are put in
// order as GLSP does it and loaded, its own context menu with them, but for the
// base of the diagram, which has nothing of this.
vi.mock('@eclipse-glsp/client', async original => {
    const given = await original<{ TYPES: object }>();
    const need = createRequire(import.meta.url);
    return {
        ...given,
        TYPES: { ...given.TYPES, IContextMenuProviderRegistry: need('@eclipse-glsp/sprotty').TYPES.IContextMenuProviderRegistry },
        contextMenuModule: need('@eclipse-glsp/client/lib/features/context-menu/context-menu-module').contextMenuModule,
        initializeDiagramContainer: (container: Container, ...modules: never[]) => {
            const { resolveContainerConfiguration } = need('@eclipse-glsp/protocol/lib/di/container-configuration');
            container.load(...resolveContainerConfiguration(asGlspBinds(), ...modules).filter((each: unknown) => each !== diagramBaseModule));
            return container;
        }
    };
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const drawn = (word?: string, workflow?: string): any => ({
    args: {
        ...(word ? { [WorkflowDiagramMetadata.SOURCE_REVISIONS]: { '/w/flow.src': word } } : {}),
        ...(workflow ? { sourceUri: 'file:///w/flow.src', 'wf:workflowName': workflow } : {})
    }
});
const on = (word: string) => ({ sourceRevisions: { '/w/flow.src': word } });
const EDIT = EditScopeOperation.create('scope:block:1', 'out');

/** The names GLSP's own classes are injected by, which the stand-in has others for. */
const GLSP_TYPES = createRequire(import.meta.url)('@eclipse-glsp/sprotty').TYPES;

/** What GLSP's own modules bind of what is used here. */
let shownNow: { currentRoot: unknown };
const asGlspBinds = () => new ContainerModule(bind => {
    bind(GLSPModelSource).toSelf().inSingletonScope();
    bind(TYPES.IModelChangeService).toConstantValue(shownNow);
    bind(GLSP_TYPES.ILogger).toConstantValue({ log: () => undefined });
    bind(GLSP_TYPES.IActionDispatcher).toConstantValue({});
    bind(GLSP_TYPES.ViewerOptions).toConstantValue({});
    bind(GLSP_TYPES.IDiagramOptions).toConstantValue({ clientId: 'c' });
});

/** The diagram's container, as a page makes it, with the drawing shown (`shown`), a product's `modules`, and the items the server gives a menu. */
function page(shown: { currentRoot: unknown }, items: () => unknown[] = () => [], ...modules: ContainerModule[]) {
    shownNow = shown;
    const container = createDiagramContainer({ clientId: 'c', features: modules }) as any;
    container.rebind(GLSP_TYPES.IContextMenuItemProvider).toConstantValue({ getItems: async () => items() });
    return container;
}

describe('an edit says the versions it was begun on', () => {
    it('those of the drawing shown as it is sent, and nothing else is changed', () => {
        const shown = { currentRoot: drawn('v1') };
        const source: any = page(shown).get(GLSPModelSource);
        const sent: unknown[] = [];
        Object.assign(source, { glspClient: { sendActionMessage: ({ action }: any) => sent.push(action) } });
        const request = { kind: 'requestContextActions', requestId: 'r' };
        for (const action of [EDIT, { ...EDIT, ...on('v0') }, request]) {
            source.handle(action);
        }
        shown.currentRoot = drawn();
        source.handle(EDIT);
        expect(sent).toEqual([{ ...EDIT, ...on('v1') }, { ...EDIT, ...on('v0') }, request, EDIT]);
        expect(Object.keys(sent[3] as object)).toEqual(Object.keys(EDIT));
        // The view it was begun in, where the drawing names one: with its versions or alone.
        shown.currentRoot = drawn('v1', 'one');
        source.handle(EDIT);
        shown.currentRoot = drawn(undefined, 'two');
        source.handle(EDIT);
        const [one, two] = sent.slice(4) as Array<{ begunIn: string }>;
        expect([one, two]).toEqual([{ ...EDIT, ...on('v1'), begunIn: expect.any(String) }, { ...EDIT, begunIn: expect.any(String) }]);
        expect(one.begunIn).not.toBe(two.begunIn);
    });

    it('unless the product has a model source or a menu of its own, bound in its module, which is used', () => {
        class OwnSource extends GLSPModelSource {}
        class OwnMenu extends ContextMenuProviderRegistry {}
        injectable()(OwnSource as never);
        injectable()(OwnMenu as never);
        const own = page({ currentRoot: drawn('v1') }, undefined, new ContainerModule((bind, _unbind, _isBound, rebind) => {
            rebind(GLSPModelSource).to(OwnSource as never).inSingletonScope();
            bind(TYPES.IContextMenuProviderRegistry).to(OwnMenu as never);
        }));
        expect([own.get(GLSPModelSource), own.get(TYPES.IContextMenuProviderRegistry)]).toEqual([expect.any(OwnSource), expect.any(OwnMenu)]);
    });

    it.each([
        ['among the product\'s modules', (menu: ContainerModule, own: ContainerModule) => [[menu, own], []]],
        ['among them, and taken out by the editor\'s own modules', (menu: ContainerModule, own: ContainerModule) => [[menu, own], [{ remove: [menu] }]]],
        ['in the configuration after them', (menu: ContainerModule, own: ContainerModule) => [[], [{ add: [menu, own] }]]]
    ])('nor where it lists GLSP\'s context menu and rebinds the registry of it: %s', (_where, listed) => {
        class OwnMenu extends ContextMenuProviderRegistry {}
        injectable()(OwnMenu as never);
        const [features, configuration] = listed(contextMenuModule as never, new ContainerModule((_bind, _unbind, _isBound, rebind) => {
            rebind(TYPES.IContextMenuProviderRegistry).to(OwnMenu as never);
        }));
        shownNow = { currentRoot: drawn('v1') };
        const container = createDiagramContainer({ clientId: 'c', features: features as never }, ...configuration as never[]) as any;
        container.rebind(GLSP_TYPES.IContextMenuItemProvider).toConstantValue({ getItems: async () => [] });
        expect(container.get(TYPES.IContextMenuProviderRegistry)).toBeInstanceOf(OwnMenu);
    });

    it('those of the drawing a context menu was asked for on, in its submenus too', async () => {
        const entries = [{ id: 'a', label: 'Take out', actions: [EDIT] }, { id: 'b', label: 'More', actions: [], children: [{ id: 'c', label: 'Under', actions: [EDIT] }] }];
        const shown = { currentRoot: drawn('v1') };
        // Drawn again before the server answers.
        const registry = page(shown, () => { shown.currentRoot = drawn('v2'); return entries; }).get(TYPES.IContextMenuProviderRegistry);
        const [takeOut, more] = await registry.getItems(shown.currentRoot);
        expect([takeOut.actions, more.children[0].actions]).toEqual([[{ ...EDIT, ...on('v1') }], [{ ...EDIT, ...on('v1') }]]);
        expect(await page(shown, () => entries).get(TYPES.IContextMenuProviderRegistry).getItems(drawn())).toEqual(entries);
    });

    it('those of the drawing a prompt was opened on, or of the menu it was opened from', async () => {
        vi.stubGlobal('window', { addEventListener() {} });
        const modelChanges = { currentRoot: drawn('v1') };
        vi.spyOn(VscodeUi.instance, 'inputBox').mockImplementation(async () => { modelChanges.currentRoot = drawn('v2'); return 'new'; });
        vi.spyOn(VscodeUi.instance, 'quickPick').mockResolvedValue('k');
        const element = { args: { 'cal:entityDefParams': [{ name: 'k', kind: 'value' }], 'cal:entityParameters': [{ name: 'k', value: '1' }] } };
        const answered = async (Handler: new () => any, action: object, ask = 'promptAndApply'): Promise<any> => {
            const sent: unknown[] = [];
            modelChanges.currentRoot = { ...drawn('v1'), index: { getById: () => element } };
            await Object.assign(new Handler(), { modelChanges, editorContext: { get modelRoot() { return modelChanges.currentRoot; } }, actionDispatcher: { dispatch: async (each: unknown) => { sent.push(each); } } })[ask](action);
            return sent[0];
        };
        const title = { kind: WorkflowPromptLabelEditAction.KIND, labelId: 'scope:block:1', title: 'Edit Title' };
        expect(await answered(WorkflowPromptLabelEditActionHandler, title)).toEqual({ ...ApplyLabelEditOperation.create({ labelId: 'scope:block:1', text: 'new' }), ...on('v1') });
        expect(await answered(WorkflowPromptLabelEditActionHandler, { ...title, ...on('v0') })).toMatchObject(on('v0'));
        expect(await answered(WorkflowPromptRenameEntityActionHandler, { kind: WorkflowPromptRenameEntityAction.KIND, elementId: 'a', title: 'Rename' })).toMatchObject(on('v1'));
        vi.spyOn(VscodeUi.instance, 'quickPick').mockResolvedValueOnce('remove').mockImplementation(async () => { modelChanges.currentRoot = drawn('v2'); return 'k'; });
        expect(await answered(WorkflowEditAnnotationsActionHandler, { kind: WorkflowEditAnnotationsAction.KIND, elementId: 'a' }, 'promptAndUpdate')).toMatchObject(on('v1'));
        expect(await answered(WorkflowEditParametersActionHandler, { kind: WorkflowEditParametersAction.KIND, elementId: 'a' }, 'promptAndUpdate')).toMatchObject(on('v1'));
    });

    it('those of the drawing the property panel was filled from, while a field of it is typed in and the diagram is drawn again', async () => {
        resetPanel();
        installPage({ networkPropertySections: true });
        const drawing = (word: string, k: string): any => {
            const node = {
                id: 's', type: WorkflowDiagramTypes.NODE_ACTOR, children: [],
                args: { [WorkflowDiagramMetadata.ENTITY_NAME]: 's', [WorkflowDiagramMetadata.ENTITY_TYPE]: 'T', [WorkflowDiagramMetadata.ENTITY_PARAMETERS]: [{ name: 'k', value: k }] }
            };
            return { ...drawn(word), id: 'root', type: 'graph', children: [node], index: { getById: (id: string) => id === 's' ? node : undefined } };
        };
        // Given its dispatcher as the page gives it.
        const sent: unknown[] = [];
        const container = new Container();
        container.bind(TYPES.IActionDispatcher).toConstantValue({ dispatch: async (action: unknown) => { sent.push(action); } });
        injectable()(TestPanel as never);
        const panel = container.resolve(TestPanel as never) as any;
        panel.initializeEditTracking();
        const field = () => document.querySelector('.param-map-input input, input.param-map-input, textarea.param-map-input, .param-map-input textarea') as HTMLInputElement;
        const typed = (value: string) => {
            field().focus();
            field().value = value;
            field().dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
        };
        const enter = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const first = drawing('v1', '2');
        panel.show(first.children[0], first);
        typed('7');
        // The id is another node's in this one.
        panel.modelRootChanged(drawing('v2', '1'));
        enter();
        expect(sent.at(-1)).toMatchObject({ elementId: 's', newValue: '7', ...on('v1') });
        // Filled again, and shown a later drawing in which nothing of it changed.
        panel.modelRootChanged(drawing('v3', '1'));
        const kept = panel.actionDispatcher;
        panel.modelRootChanged(drawing('v4', '1'));
        // (A card drawn in it keeps what it was given to send by.)
        kept.dispatch({ kind: 'saved' });
        expect(sent.at(-1)).toMatchObject({ kind: 'saved', ...on('v4') });
        typed('8');
        enter();
        expect(sent.at(-1)).toMatchObject({ elementId: 's', newValue: '8', ...on('v4') });
        // What asks the person something first is of the drawing it was asked on.
        vi.spyOn(VscodeUi.instance, 'inputBox').mockImplementation(async () => { panel.modelRootChanged(drawing('v5', '1')); return 'P'; });
        await panel.promptAndCreateBoundaryPort('input');
        expect(sent.at(-1)).toMatchObject({ portName: 'P', ...on('v4') });
    });
});
