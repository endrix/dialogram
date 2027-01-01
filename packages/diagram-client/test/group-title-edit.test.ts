/**
 * Editing the title of a group's frame: a click on the word at the end of its
 * band, or a double-click on the title, asks for the new text in the prompt a
 * rename is asked in, filled with the text the producer gives to edit.
 */
import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplyLabelEditOperation } from '@eclipse-glsp/sprotty';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { WorkflowPromptLabelEditAction, WorkflowPromptLabelEditActionHandler } from '../src/editing-action-handlers';
import { GROUP_TITLE_ATTR, GROUP_TITLE_EDIT_ATTR, GroupTitleEditMouseListener } from '../src/group-title-edit';
import { WorkflowNetworkNavigationMouseListener } from '../src/network-navigation-mouse-listener';
import { ViewerMouseListener } from '../src/viewer-mouse-listener';
import { VscodeUi } from '../src/vscode-ui';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const FRAME = 'scope:block:1';
const PROMPT = { kind: WorkflowPromptLabelEditAction.KIND, labelId: FRAME, title: 'Edit Title', value: 'fast and limit > 3' };

/** What is under the pointer: the frame, whose title is edited from `editTitle`. */
const on = (args: Record<string, unknown> = { [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'fast and limit > 3' }, rootArgs = {}): any => {
    const root: any = { args: rootArgs, index: { getById: (id: string) => (id === FRAME ? frame : undefined) } };
    const frame: any = { id: FRAME, root, args: { [WorkflowDiagramMetadata.GROUP_LABEL]: 'if fast and …', ...args } };
    return frame;
};
/** An event on an element that carries `attr`, or on none that does. */
const event = (attr: string | undefined, more: Partial<MouseEvent> = {}): any => ({
    button: 0, detail: 1, clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {},
    target: { closest: (selector: string) => (selector === `[${attr}]` ? { getAttribute: () => FRAME } : null) },
    ...more
});
const click = (frame: any, attr: string | undefined, more: Partial<MouseEvent> = {}): unknown[] => {
    const listener = new GroupTitleEditMouseListener();
    return [...listener.mouseDown(frame, event(attr, more)), ...listener.mouseUp(frame, event(attr, more))];
};

describe('the title of a frame', () => {
    it('is asked for by a click on its word, filled with the text to edit and not the title drawn', () => {
        expect(click(on(), GROUP_TITLE_EDIT_ATTR)).toEqual([PROMPT]);
    });

    it('is asked for in the words its producer gives', () => {
        const frame = on({ [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'fast', [WorkflowDiagramMetadata.GROUP_EDIT_TITLE_PROMPT]: 'How many times' });
        const asked = { ...PROMPT, value: 'fast', title: 'How many times' };
        expect(click(frame, GROUP_TITLE_EDIT_ATTR)).toEqual([asked]);
        expect(new GroupTitleEditMouseListener().doubleClick(frame, event(GROUP_TITLE_ATTR, { detail: 2 }))).toEqual([asked]);
    });

    it('is asked for by a double-click on it, which opens nothing else', () => {
        const double = event(GROUP_TITLE_ATTR, { detail: 2 });
        expect(new GroupTitleEditMouseListener().doubleClick(on(), double)).toEqual([PROMPT]);
        const frame = on({ [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'fast', 'cal:openUri': 'file:///x.txt' });
        for (const listener of [new WorkflowNetworkNavigationMouseListener(), new ViewerMouseListener()]) {
            expect(listener.doubleClick(frame, double)).toEqual([]);
        }
    });

    it('is not asked for by a click elsewhere, with another button, twice by a double-click, or by a drag of the frame', () => {
        expect(click(on(), undefined)).toEqual([]);
        expect(click(on(), GROUP_TITLE_ATTR)).toEqual([]);
        expect(click(on(), GROUP_TITLE_EDIT_ATTR, { button: 2 })).toEqual([]);
        expect(click(on(), GROUP_TITLE_EDIT_ATTR, { detail: 2 })).toEqual([]);
        const listener = new GroupTitleEditMouseListener();
        listener.mouseDown(on(), event(GROUP_TITLE_EDIT_ATTR));
        listener.mouseMove(on(), event(GROUP_TITLE_EDIT_ATTR, { clientX: 40 }));
        expect(listener.mouseUp(on(), event(GROUP_TITLE_EDIT_ATTR, { clientX: 40 }))).toEqual([]);
    });

    it('is not asked for where the producer gives no text to edit, nor in a view that is read-only', () => {
        for (const frame of [on({}), on(undefined, { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true })]) {
            expect(click(frame, GROUP_TITLE_EDIT_ATTR)).toEqual([]);
            expect(new GroupTitleEditMouseListener().doubleClick(frame, event(GROUP_TITLE_ATTR))).toEqual([]);
        }
    });

    it('goes to the server as the text of the frame, as the prompt of a rename sends it', async () => {
        const asked: unknown[] = [];
        const sent: unknown[] = [];
        vi.stubGlobal('window', { addEventListener() {} });
        vi.spyOn(VscodeUi.instance, 'inputBox').mockImplementation(async options => { asked.push(options); return ' slow '; });
        const handler = new WorkflowPromptLabelEditActionHandler();
        (handler as any).actionDispatcher = { dispatch: async (action: unknown) => { sent.push(action); } };
        await (handler as any).promptAndApply(PROMPT);
        expect(asked).toEqual([{ prompt: 'Edit Title', value: 'fast and limit > 3', placeHolder: undefined }]);
        expect(sent).toEqual([ApplyLabelEditOperation.create({ labelId: FRAME, text: 'slow' })]);
    });
});
