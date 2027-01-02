/**
 * The field of a frame's title in the property panel, where its producer says
 * the title can be edited (`GROUP_EDIT_TITLE`).
 *
 * It holds the text the edit on the frame starts from (group-title-edit.ts),
 * and what is typed goes out as that edit does: the same operation, so the
 * same refusals and the same undo. It is sent on Enter and when the field is
 * left, once, and only where it says something else than the title. The window
 * losing the focus is no such leaving (surface-fields.ts).
 *
 * The panel is drawn again while a person types and while an edit is on its
 * way, so what is typed is kept here and not in the page: for the frame it was
 * typed for, and begun on the drawing it was typed on (edits-begun.ts). An
 * edit that was refused stays in the field, to be corrected or sent again,
 * until the source gives the frame another title. The server says the refusal,
 * as of an edit on the frame; that there was one is all that is heard here.
 */
import { html, type TemplateResult } from 'lit';
import { ref } from 'lit/directives/ref.js';
import { ApplyLabelEditOperation, type Operation } from '@eclipse-glsp/protocol';
import { begunOn, EDIT_CHANGED_SINCE, WorkflowDiagramMetadata, type EditOutcome } from '@dialogram/shared';
import { editTitleOf } from './group-title-edit';
import type { PropertyElement } from './property-model';

/** A frame whose title is edited, as it was last drawn. */
interface Frame {
    readonly id: string;
    readonly title: string;
    /** The names of the nodes in it: with its title, what tells it from another that has its id now. */
    readonly holds: string;
}

/** An edit that was sent, and what became of it. */
interface Sent {
    readonly outcomeId: string;
    readonly text: string;
    /** `outdated`: refused for what it was begun on, the source being another by then. Nothing while it is on its way. */
    answer?: 'written' | 'refused' | 'outdated';
    /** The drawings of the title as it was that came since it was sent, and then since it was answered. */
    drawings: number;
}

/** What is typed in the field and is not the title. */
interface Draft {
    text: string;
    /** The drawing it is typed on; nothing where nothing was typed since it was sent. */
    typedOn?: { readonly drawing: unknown };
    sent?: Sent;
}

function namesIn(element: PropertyElement): string[] {
    return (element.children ?? []).flatMap(child => {
        const name = child.args?.[WorkflowDiagramMetadata.ENTITY_NAME];
        return [...(typeof name === 'string' ? [name] : []), ...namesIn(child)];
    });
}

function frameOf(element: PropertyElement | undefined): Frame | undefined {
    // (A port is drawn as what it is on.)
    const frame = element?.type?.startsWith('port') ? element.parent : element;
    const title = editTitleOf(frame);
    return frame && title !== undefined ? { id: frame.id, title, holds: JSON.stringify(namesIn(frame)) } : undefined;
}

export class TitleField {
    private frame: Frame | undefined;
    private draft: Draft | undefined;
    private field: HTMLTextAreaElement | undefined;
    /** Where the caret was in a field that had the focus as the panel was drawn again. */
    private caret: [number, number] | undefined;
    /** The field was left with the window, and the person has not touched it since. */
    private away = false;
    private sentCount = 0;

    /**
     * @param drawing the drawing the panel is filled from
     * @param send sends an operation, begun on the drawing it says
     */
    constructor(private readonly drawing: () => unknown, private readonly send: (operation: Operation) => void) {}

    /** The field of the frame shown, named `label`; nothing where its title cannot be edited. */
    template(label: string): TemplateResult | undefined {
        if (!this.frame) {
            return undefined;
        }
        const ours = (event: Event): boolean => event.target === this.field;
        const onKey = (event: KeyboardEvent): void => {
            this.away = false;
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                this.commit(true);
                this.field?.blur();
            } else if (event.key === 'Escape') {
                this.giveUp();
                this.field?.blur();
            }
        };
        const onInput = (event: Event): void => {
            this.away = false;
            this.draft = {
                ...this.draft,
                text: (event.target as HTMLTextAreaElement).value,
                typedOn: this.draft?.typedOn ?? { drawing: this.drawing() }
            };
        };
        // The window has the focus again: VS Code gives it to the field and takes it away, and nobody left the field.
        const onLeave = (event: Event): void => {
            if (!document.hasFocus()) {
                this.away = true;
            } else if (!this.away && ours(event)) {
                this.commit();
            }
        };
        return html`<textarea ${ref(field => { this.field = (field as HTMLTextAreaElement | undefined) ?? this.field; })}
            class="pp-input pp-title-input" rows="1" spellcheck="false" data-commits-on="change" aria-label=${label}
            .value=${this.text()} @pointerdown=${() => { this.away = false; }}
            @keydown=${onKey} @input=${onInput} @blur=${onLeave}></textarea>`;
    }

    /** The panel is emptied, to draw `element`, or nothing of the model's: the field it had is heard no more. */
    redraw(element: PropertyElement | undefined): void {
        const field = this.field;
        this.caret = field && document.activeElement === field && document.hasFocus() ? [field.selectionStart, field.selectionEnd] : undefined;
        this.field = undefined;
        this.follow(element);
    }

    /** The panel is drawn: a field of the same frame has the focus, and the caret, it had. */
    drawn(): void {
        if (this.caret && this.draft) {
            this.field?.focus({ preventScroll: true });
            this.field?.setSelectionRange(...this.caret);
        }
        this.caret = undefined;
    }

    /**
     * `element` is shown, in a new drawing or as another selection. What is
     * typed is kept for the same frame; for any other it is sent, as by
     * leaving the field.
     */
    follow(element: PropertyElement | undefined): void {
        const [was, now] = [this.frame, frameOf(element)];
        const { draft } = this;
        if (was && draft) {
            const title = now?.title;
            const same = now?.id === was.id && (title === was.title || title === draft.sent?.text || (now.holds === was.holds && now.holds !== '[]'));
            if (!same) {
                this.commit();
            }
            if (!same || (!draft.typedOn && draft.sent && this.isSettled(draft.sent, title !== was.title, title))) {
                this.draft = undefined;
            }
        }
        this.frame = now;
        this.show();
    }

    /** What became of an edit, if it is the last one of this field. */
    answered(outcomeId: string, outcome: EditOutcome): void {
        const sent = this.draft?.sent;
        if (sent?.outcomeId === outcomeId) {
            sent.drawings = 0;
            sent.answer = outcome.ok ? 'written' : outcome.code === EDIT_CHANGED_SINCE ? 'outdated' : 'refused';
        }
    }

    /** Whether a new drawing shows what became of `sent`, so that the field shows the title again. */
    private isSettled(sent: Sent, changed: boolean, title: string | undefined): boolean {
        if (!changed) {
            // What was shown is sent once more after an edit. Another drawing of that title is the edit undone.
            const later = ++sent.drawings > 1;
            if (later && sent.answer === 'outdated') {
                sent.answer = 'refused';
            }
            return later && sent.answer === 'written';
        }
        const waits = title !== sent.text && (sent.answer === undefined || sent.answer === 'outdated');
        if (sent.answer === 'outdated') {
            sent.answer = 'refused';
        }
        return !waits;
    }

    private text(): string {
        return this.draft?.text ?? this.frame?.title ?? '';
    }

    private show(): void {
        if (this.field && this.field.value !== this.text()) {
            this.field.value = this.text();
        }
    }

    private giveUp(): void {
        this.draft = undefined;
        this.show();
    }

    /** Send what is typed, if it is another text than the title and than what was sent: that one only `again`, once it was refused. */
    private commit(again = false): void {
        const { frame, draft } = this;
        if (!frame || !draft) {
            return;
        }
        const text = draft.text.trim();
        if (text === '' || text === frame.title.trim()) {
            this.giveUp();
            return;
        }
        const { sent, typedOn } = draft;
        draft.typedOn = undefined;
        if (text === sent?.text && !(again && (sent.answer === 'refused' || sent.answer === 'outdated'))) {
            return;
        }
        const outcomeId = `title\u0000${++this.sentCount}`;
        draft.sent = { outcomeId, text, drawings: 0 };
        this.send(begunOn(
            { ...ApplyLabelEditOperation.create({ labelId: frame.id, text }), outcomeId },
            typedOn ? typedOn.drawing : this.drawing()
        ));
    }
}
