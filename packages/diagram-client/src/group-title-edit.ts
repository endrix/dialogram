/**
 * Editing the title of a group's frame, where its producer says it can be
 * (`GROUP_EDIT_TITLE`): a click on the word at the right end of its band, or a
 * double-click on the title, asks for the new text in the prompt a rename is
 * asked in, filled with the text the producer gives for it (never with the
 * title drawn, which may be cut and say more). The server sends it to the
 * producer (apply-label-edit-rename-handler.ts), whose next document has the
 * title it became.
 */
import { Ranked, svg } from '@eclipse-glsp/client';
import { Action, GModelElement, MouseListener } from '@eclipse-glsp/sprotty';
import { injectable } from 'inversify';
import type { VNode } from 'snabbdom';
import { GROUP_EDIT_WORD, groupEditRoom, WorkflowDiagramConstants, WorkflowDiagramMetadata } from '@dialogram/shared';
import { DRAG_THRESHOLD_PX } from './drag-threshold';
import { toggleTargetOf } from './port-bus-toggle';
import { isReadOnlyView } from './read-only-view';

/** The kind of the prompt's action (`editing-action-handlers.ts`), without importing the module. */
const PROMPT_LABEL_EDIT_KIND = 'dialogram.promptLabelEdit';

/** The attribute of the word that edits a title: the id of its frame. */
export const GROUP_TITLE_EDIT_ATTR = 'data-group-title-edit';
/** The attribute of a title a double-click edits: the id of its frame. */
export const GROUP_TITLE_ATTR = 'data-group-title';

/** The text an edit of a frame's title starts from; none where it cannot be edited, as in a view that is read-only. */
export function editTitleOf(frame: unknown): string | undefined {
    const element = frame as { args?: Record<string, unknown>; root?: unknown } | undefined;
    const text = element?.args?.[WorkflowDiagramMetadata.GROUP_EDIT_TITLE];
    return typeof text === 'string' && !isReadOnlyView(element?.root) ? text : undefined;
}

/** The word that edits the title of `frameId`, at the right end of a band `height` high in a frame `width` wide. */
export function groupTitleEdit(frameId: string, width: number, height: number): VNode {
    const right = width - WorkflowDiagramConstants.GROUP_TITLE_INSET_PX;
    const word = groupEditRoom(true) - WorkflowDiagramConstants.GROUP_EDIT_GAP_PX;
    return svg('g', { class: { 'group-title-edit': true }, attrs: { [GROUP_TITLE_EDIT_ATTR]: frameId } },
        svg('title', {}, 'Edit the title'),
        // As high as the band, and a little wider than the word: easier to hit.
        svg('rect', { class: { 'group-title-edit-area': true }, attrs: { x: right - word - 4, y: 0, width: word + 8, height } }),
        svg('text', { class: { 'group-title-edit-word': true }, attrs: { x: right, y: height / 2, 'text-anchor': 'end', 'dominant-baseline': 'central' } }, GROUP_EDIT_WORD)
    ) as unknown as VNode;
}

/** The frame whose title, or the word that edits it, the event landed on, if it landed on one. */
export function groupTitleEditOf(event: Pick<MouseEvent, 'target'>): string | undefined {
    return toggleTargetOf(event, GROUP_TITLE_EDIT_ATTR) ?? toggleTargetOf(event, GROUP_TITLE_ATTR);
}

@injectable()
export class GroupTitleEditMouseListener extends MouseListener implements Ranked {
    rank = 9;

    /** The word a click may be on: where the press began, until it becomes a drag, which moves the frame. */
    protected pressed?: { frameId: string; x: number; y: number };

    override mouseDown(_target: GModelElement, event: MouseEvent): Action[] {
        // The second press of a double-click asks for nothing more.
        const frameId = event.button === 0 && !(event.detail > 1) ? toggleTargetOf(event, GROUP_TITLE_EDIT_ATTR) : undefined;
        this.pressed = frameId === undefined ? undefined : { frameId, x: event.clientX, y: event.clientY };
        return [];
    }

    override mouseMove(_target: GModelElement, event: MouseEvent): Action[] {
        const pressed = this.pressed;
        if (pressed && Math.max(Math.abs(event.clientX - pressed.x), Math.abs(event.clientY - pressed.y)) >= DRAG_THRESHOLD_PX) {
            this.pressed = undefined;
        }
        return [];
    }

    override mouseUp(target: GModelElement, event: MouseEvent): Action[] {
        const pressed = this.pressed;
        this.pressed = undefined;
        return pressed && toggleTargetOf(event, GROUP_TITLE_EDIT_ATTR) === pressed.frameId ? promptFor(target, pressed.frameId) : [];
    }

    override doubleClick(target: GModelElement, event: MouseEvent): Action[] {
        const title = toggleTargetOf(event, GROUP_TITLE_ATTR);
        return title !== undefined ? promptFor(target, title) : [];
    }
}

/** The prompt for the title of `frameId`, as the prompt of a rename, in the producer's words where it has some. */
function promptFor(target: GModelElement, frameId: string): Action[] {
    const frame = target.root.index.getById(frameId) as { args?: Record<string, unknown> } | undefined;
    const value = editTitleOf(frame);
    const words = frame?.args?.[WorkflowDiagramMetadata.GROUP_EDIT_TITLE_PROMPT];
    return value === undefined ? [] : [{
        kind: PROMPT_LABEL_EDIT_KIND, labelId: frameId, title: typeof words === 'string' ? words : 'Edit Title', value
    } as Action];
}
