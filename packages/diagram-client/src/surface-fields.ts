/**
 * The fields a surface's selection lets a person edit, in the property panel
 * (`SurfaceRow.edit`, `DiagramSurface.commitField`).
 *
 * They are the controls of a node's fields (`producer-fields.ts`), committed
 * as those are: a list as it is chosen from, an input on Enter or when the
 * focus leaves it, and only a value that changed. The window losing the focus
 * is no such leaving, nor is its return: the person comes back to the field,
 * and to what is typed in it. What a surface needs beside that is kept here,
 * per field: it reports its selection again after every edit, while the person
 * may already type on, and it answers a commit later, or refuses it.
 */
import { html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { surfaceValueText, type SurfaceRow, type SurfaceSelection } from './diagram-surface';

/** A field of the selection shown, and what was typed in it. */
interface FieldState {
    readonly field: string;
    /** What it is a field of: a value goes there, whatever is selected by then. */
    readonly ids: readonly string[];
    /** A name of its own in the page, for what describes it. */
    readonly domId: string;
    /** What it holds, as the surface says. Where the things selected differ, an input is empty and a list has none. */
    value: string | undefined;
    /** When `value` was told: a report, or a commit taken. An answer to a commit before it tells nothing new. */
    told: number;
    /** What was typed or chosen, until the surface took it. */
    typed?: string;
    /** Of what was typed: `sent` while the surface has not answered. */
    status?: 'typing' | 'sent' | 'refused';
    refusal?: string;
    /** The last commit, until it is answered: what is typed then is a change of this value. */
    sent?: { readonly value: string };
    /** It was left with the window, and the person has not touched it since. */
    away?: boolean;
}

let fieldCount = 0;

export class SurfaceFields {
    private ids: readonly string[] = [];
    private readonly fields = new Map<string, FieldState>();
    private drawing = false;
    /** Counts the reports and the commits, to tell which came first. */
    private clock = 0;

    /**
     * @param send the surface's `commitField`: answers why not, or nothing
     * @param redraw draws the selection again, into what is there
     */
    constructor(
        private readonly send: (ids: readonly string[], field: string, value: string) => Promise<string | undefined>,
        private readonly redraw: () => void
    ) {}

    /** Whether the fields shown are those of these ids, in any order. */
    areOf(ids: readonly string[]): boolean {
        return this.fields.size > 0 && ids.length === this.ids.length && ids.every(id => this.ids.includes(id));
    }

    /** Whether something is typed that the surface has not taken. */
    holdTyped(): boolean {
        return [...this.fields.values()].some(state => state.status === 'typing' || state.status === 'refused');
    }

    /**
     * Draw them. A field this takes out of the page may be told that it lost
     * the focus, and commits nothing by that: nobody left it, and the surface
     * would be called in the middle of a drawing.
     */
    draw(run: () => void): void {
        this.drawing = true;
        try {
            run();
        } finally {
            this.drawing = false;
        }
    }

    /**
     * The selection is reported: what its fields hold. What is typed for the
     * same ids is kept, and goes with a field that is no longer one to edit.
     */
    report(selection: SurfaceSelection): void {
        this.ids = selection.ids;
        const gone = new Set(this.fields.keys());
        for (const { edit, value } of (selection.sections ?? []).flatMap(section => section.rows)) {
            if (!edit) {
                continue;
            }
            const holds = !edit.mixed ? surfaceValueText(value) : edit.choices ? undefined : '';
            const told = ++this.clock;
            const state = this.fields.get(edit.field);
            if (state) {
                state.value = holds;
                state.told = told;
            } else {
                this.fields.set(edit.field, { field: edit.field, ids: selection.ids, domId: `pp-surface-field-${++fieldCount}`, value: holds, told });
            }
            gone.delete(edit.field);
        }
        gone.forEach(field => this.fields.delete(field));
    }

    /**
     * Something else is shown: what is typed is committed to the ids it was
     * typed for, and the fields are gone, so no answer finds them. Whether
     * something was committed.
     */
    leave(): boolean {
        const left = [...this.fields.values()];
        this.fields.clear();
        this.ids = [];
        return left.map(state => this.commit(state)).some(Boolean);
    }

    /** What is typed and not committed is given up: Escape, with the focus outside the fields. */
    giveUp(): void {
        this.fields.forEach(state => this.settle(state));
    }

    /** A row's field, its label beside it. */
    template(row: SurfaceRow & Required<Pick<SurfaceRow, 'edit'>>): TemplateResult {
        const { edit, label } = row;
        const state = this.fields.get(edit.field)!;
        const shown = state.typed ?? state.value;
        const about = edit.description ? `${state.domId}-about` : '';
        const refused = state.refusal ? `${state.domId}-refusal` : '';
        const describedBy = `${refused} ${about}`.trim() || nothing;
        const onTouch = (): void => { state.away = false; };
        const onKey = (event: KeyboardEvent): void => {
            onTouch();
            if (event.key === 'Enter' && !edit.choices) {
                event.preventDefault();
                this.commit(state, true);
                (event.target as HTMLElement).blur();
            } else if (event.key === 'Escape' && state.typed !== undefined) {
                this.settle(state);
                this.redraw();
            }
        };
        // `change` and `blur` come too when the window loses the focus: that is
        // no reason to commit half a value. When the window has it again, VS Code
        // gives it to the field and takes it away, some times over: `blur` comes
        // with the focus in the window then, and nobody left the field.
        const onLeave = (): void => {
            if (!document.hasFocus()) {
                state.away = true;
            } else if (!state.away) {
                this.commit(state);
            }
        };
        const type = (event: Event): void => {
            onTouch();
            this.type(state, (event.target as HTMLInputElement | HTMLSelectElement).value);
        };
        // What the field holds stays to pick, though the surface's list lacks it.
        // That the things differ is no value: it stands there until one is chosen.
        const choices = edit.choices && [...(edit.choices.some(choice => choice === state.value) ? [] : [state.value]), ...edit.choices];
        const control = choices
            ? html`<select class="param-map-input pp-field-select" aria-label=${label}
                      aria-invalid=${refused ? 'true' : nothing} aria-describedby=${describedBy}
                      @keydown=${onKey}
                      @change=${(event: Event) => { type(event); this.commit(state); }}>
                  ${choices.map(choice => html`<option value=${choice ?? ''} ?disabled=${choice === undefined} .selected=${live(choice === shown)}
                      >${choice === undefined ? '(mixed)' : choice === '' ? '(unset)' : choice}</option>`)}
              </select>`
            : html`<input class="param-map-input" data-commits-on="change" aria-label=${label}
                      aria-invalid=${refused ? 'true' : nothing} aria-describedby=${describedBy}
                      .value=${live(shown ?? '')}
                      @pointerdown=${onTouch}
                      list=${edit.suggestions ? `${state.domId}-list` : nothing}
                      placeholder=${edit.mixed ? '(mixed)' : '(unset)'}
                      @keydown=${onKey}
                      @input=${type}
                      @change=${onLeave}
                      @blur=${onLeave} />
              ${edit.suggestions
                  ? html`<datalist id=${`${state.domId}-list`}>${edit.suggestions.map(each => html`<option value=${each}></option>`)}</datalist>`
                  : nothing}`;
        return html`
            <div class="param-map-item pp-field">
                <div class="param-map-key" title=${label}>${label}</div>
                ${control}
            </div>
            ${refused ? html`<div class="pp-field-refusal" id=${refused} role="alert">${state.refusal}</div>` : nothing}
            ${about ? html`<div class="param-map-type" id=${about}>${edit.description}</div>` : nothing}
        `;
    }

    private shows(state: FieldState): boolean {
        return this.fields.get(state.field) === state;
    }

    private type(state: FieldState, value: string): void {
        const refused = state.refusal !== undefined;
        state.typed = value;
        state.status = 'typing';
        state.refusal = undefined;
        if (refused) {
            this.redraw();
        }
    }

    /** The field shows the value sent, until it is answered, or else what the surface says it holds. */
    private settle(state: FieldState): void {
        state.typed = state.sent?.value;
        state.status = state.sent ? 'sent' : undefined;
        state.refusal = undefined;
    }

    /**
     * Send what was typed, once: not when it changes nothing, neither what
     * the field holds nor what is sent and not answered, and what was refused
     * only when asked `again`. Whether it was sent.
     */
    private commit(state: FieldState, again = false): boolean {
        if (this.drawing || (state.status !== 'typing' && !(again && state.status === 'refused'))) {
            return false;
        }
        const value = state.typed!.trim();
        if (value === (state.sent ?? state).value) {
            this.settle(state);
            if (this.shows(state)) {
                this.redraw();
            }
            return false;
        }
        const sent = { value };
        const at = ++this.clock;
        state.sent = sent;
        state.status = 'sent';
        void this.send(state.ids, state.field, value).then(refusal => {
            if (!this.shows(state)) {
                if (refusal) {
                    // eslint-disable-next-line no-console
                    console.warn(`[dialogram] "${state.field}" of ${state.ids.join(', ')} is not changed, and is no longer shown: ${refusal}`);
                }
                return;
            }
            // It holds what the surface took, unless it was told later what it holds.
            if (!refusal && at > state.told) {
                state.value = value;
                state.told = at;
            }
            if (state.sent === sent) {
                state.sent = undefined;
                // Typed on, or put back, since: the answer is to what is no longer there.
                if (state.status === 'sent' && refusal) {
                    state.status = 'refused';
                    state.refusal = refusal;
                } else if (state.status === 'sent') {
                    this.settle(state);
                }
            }
            this.redraw();
        });
        return true;
    }
}
