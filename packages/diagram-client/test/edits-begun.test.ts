/**
 * An edit says which drawing it was begun on, in the versions of the source
 * that the producer says of it: as it leaves for the server, and from before a
 * prompt or a context menu was opened, since the diagram may be drawn again
 * while it is. A drawing that says none adds nothing.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Container, ContainerModule } from 'inversify';
import { GLSPModelSource, TYPES } from '@eclipse-glsp/client';
import { ApplyLabelEditOperation, ContextMenuProviderRegistry } from '@eclipse-glsp/sprotty';
import { EditScopeOperation, WorkflowDiagramMetadata } from '@dialogram/shared';
import { createDiagramContainer } from '../src/container';
import {
    WorkflowEditParametersAction, WorkflowEditParametersActionHandler, WorkflowPromptLabelEditAction, WorkflowPromptLabelEditActionHandler,
    WorkflowPromptRenameEntityAction, WorkflowPromptRenameEntityActionHandler
} from '../src/editing-action-handlers';
import { VscodeUi } from '../src/vscode-ui';

// The stand-in loads no module into the container; here the one of `page` is.
vi.mock('@eclipse-glsp/client', async original => ({
    ...await original<object>(),
    initializeDiagramContainer: (container: Container, ...modules: object[]) => {
        container.load(...modules.filter((each): each is ContainerModule => 'ofThePage' in each));
        return container;
    }
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const drawn = (word?: string): any => ({ args: word ? { [WorkflowDiagramMetadata.SOURCE_REVISIONS]: { '/w/flow.src': word } } : {} });
const on = (word: string) => ({ sourceRevisions: { '/w/flow.src': word } });
const EDIT = EditScopeOperation.create('scope:block:1', 'out');

/** The names GLSP's own classes are injected by, which the stand-in has others for. */
const GLSP_TYPES = createRequire(import.meta.url)('@eclipse-glsp/sprotty').TYPES;

/** The diagram's container, as a page makes it, with the drawing shown (`shown`) and the items the server gives a menu. */
function page(shown: { currentRoot: unknown }, items: () => unknown[] = () => []) {
    const own = new ContainerModule(bind => {
        bind(GLSPModelSource).toSelf().inSingletonScope();
        bind(TYPES.IModelChangeService).toConstantValue(shown);
        bind(TYPES.IContextMenuProviderRegistry).to(ContextMenuProviderRegistry);
        bind(GLSP_TYPES.IContextMenuItemProvider).toConstantValue({ getItems: async () => items() });
        bind(GLSP_TYPES.ILogger).toConstantValue({ log: () => undefined });
        bind(GLSP_TYPES.IActionDispatcher).toConstantValue({});
        bind(GLSP_TYPES.ViewerOptions).toConstantValue({});
        bind(GLSP_TYPES.IDiagramOptions).toConstantValue({ clientId: 'c' });
    });
    return createDiagramContainer({ clientId: 'c', features: [] }, Object.assign(own, { ofThePage: true }) as never) as any;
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
        expect(await answered(WorkflowEditParametersActionHandler, { kind: WorkflowEditParametersAction.KIND, elementId: 'a' }, 'promptAndUpdate')).toMatchObject(on('v1'));
    });
});
