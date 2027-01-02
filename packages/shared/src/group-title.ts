/**
 * The band of a group's frame: its title on the left and, where its producer
 * says one, its note at the right end (`GROUP_LABEL`, `GROUP_NOTE`); after the
 * note, the word that edits the title, where it can be (`GROUP_EDIT_TITLE`).
 *
 * The server makes a frame with a title of its producer's wide enough for
 * all of it (`groupBandWidth`), and the client draws what fits (`groupBandOf`): a
 * frame may be narrower than its band asks, since a saved layout keeps the
 * width its routes were drawn at, and a line of code may be longer than any
 * frame should be for it.
 */
import { WorkflowDiagramConstants } from './diagram-constants';
import { uiTextWidth } from './node-summary';
import { estimateTextSize, textColumns } from './port-label-geometry';

const ELLIPSIS = '…';

/** The word at the end of a band whose title can be edited. */
export const GROUP_EDIT_WORD = 'edit';

/** The width of a column of a title that is code, in the editor's fixed-width font. */
const codeColumn = (): number => estimateTextSize('x', WorkflowDiagramConstants.GROUP_TITLE_FONT_SIZE_PX).width;

/** How wide a group's title is drawn: a line of code by its columns, a name by its letters (semibold). */
export function groupTitleWidth(title: string, code: boolean): number {
    return code ? textColumns(title) * codeColumn() : Math.ceil(title.length * 6.9);
}

/** How wide a group's note is drawn. */
export function groupNoteWidth(note: string): number {
    return Math.ceil(uiTextWidth(note, WorkflowDiagramConstants.GROUP_NOTE_FONT_SIZE_PX));
}

/** What a note takes beside its title, at most `GROUP_NOTE_MAX_WIDTH_PX` wide: its gap and its text; 0 for none. */
export function groupNoteRoom(note: string): number {
    return note === '' ? 0
        : WorkflowDiagramConstants.GROUP_NOTE_GAP_PX + Math.min(groupNoteWidth(note), WorkflowDiagramConstants.GROUP_NOTE_MAX_WIDTH_PX);
}

/** What the word that edits the title takes at the band's end: its gap and its text; 0 for a title that is not edited. */
export function groupEditRoom(editable: boolean): number {
    return editable ? WorkflowDiagramConstants.GROUP_EDIT_GAP_PX + groupNoteWidth(GROUP_EDIT_WORD) : 0;
}

/**
 * The least width of a frame with this title and this note, its title
 * starting at the band's start. A line of code asks for
 * `GROUP_TITLE_MAX_WIDTH_PX` at most, and is cut past it.
 */
export function groupBandWidth(title: string, code: boolean, note: string, editable = false): number {
    const inset = WorkflowDiagramConstants.GROUP_TITLE_INSET_PX;
    const width = groupTitleWidth(title, code);
    return inset + (code ? Math.min(width, WorkflowDiagramConstants.GROUP_TITLE_MAX_WIDTH_PX) : width) + groupNoteRoom(note) + groupEditRoom(editable) + inset;
}

/** What of a band is drawn, and what is said on hover where not all of it is. */
export interface GroupBand {
    title: string;
    /** Absent where there is none, or no room for one. */
    note?: string;
    /** Whether the word that edits the title is drawn: the title can be edited, and leaves room for it. */
    edit?: true;
    /** The whole title, and the whole note under it, where one of them is not drawn whole. */
    whole?: string;
}

/** `text` cut to the longest start that `fits` with an ellipsis; `undefined` where fewer than `least` characters do. */
function cutTo(text: string, least: number, fits: (cut: string) => boolean): string | undefined {
    const chars = [...text];
    for (let length = chars.length - 1; length >= least; length--) {
        const cut = `${chars.slice(0, length).join('').trimEnd()}${ELLIPSIS}`;
        if (fits(cut)) {
            return cut;
        }
    }
    return undefined;
}

/**
 * What a frame `width` wide draws in its band, its title starting at
 * `titleX`. A title that is code is cut where it does not fit (a name is
 * drawn whole, whatever the frame's width, as it always was), and the note
 * takes what the title leaves: cut there, and not drawn where only a few
 * letters of it would be. The word that edits the title keeps its room
 * before either, but for a name that takes it.
 */
export function groupBandOf(title: string, code: boolean, note: string, width: number, titleX: number, editable = false): GroupBand {
    const whole = width - titleX - WorkflowDiagramConstants.GROUP_TITLE_INSET_PX;
    const edit = editable && (code || groupTitleWidth(title, false) <= whole - groupEditRoom(true));
    const room = whole - groupEditRoom(edit);
    const drawnTitle = code && groupTitleWidth(title, true) > room
        ? cutTo(title, 1, cut => groupTitleWidth(cut, true) <= room) ?? ELLIPSIS
        : title;
    let drawnNote: string | undefined;
    if (note !== '') {
        const left = room - groupTitleWidth(drawnTitle, code) - WorkflowDiagramConstants.GROUP_NOTE_GAP_PX;
        drawnNote = groupNoteWidth(note) <= left ? note : cutTo(note, 4, cut => groupNoteWidth(cut) <= left);
    }
    const cut = drawnTitle !== title || (note !== '' && drawnNote !== note);
    return {
        title: drawnTitle,
        ...(drawnNote !== undefined ? { note: drawnNote } : {}),
        ...(edit ? { edit } : {}),
        ...(cut ? { whole: [title, note].filter(text => text !== '').join('\n') } : {})
    };
}

/**
 * A title in the pieces it is drawn in: what it starts with and the words of
 * it its producer names (`GROUP_TITLE_LEAD`, `GROUP_TITLE_KEYWORDS`) in a
 * keyword's colour, the rest plain. A word is such a one only whole: `in` is
 * none in `index`, nor in what is left of it where the title is cut.
 */
export function groupTitleParts(title: string, lead: string, words: readonly string[]): Array<{ text: string; keyword: boolean }> {
    const parts: Array<{ text: string; keyword: boolean }> = [];
    const start = lead !== '' && title.startsWith(lead) ? lead.length : 0;
    if (start > 0) {
        parts.push({ text: title.slice(0, start), keyword: true });
    }
    const known = new Set(words);
    let plain = start;
    for (const word of known.size > 0 ? title.matchAll(/[\p{L}\p{N}_…]+/gu) : []) {
        if (word.index >= start && known.has(word[0])) {
            if (word.index > plain) {
                parts.push({ text: title.slice(plain, word.index), keyword: false });
            }
            parts.push({ text: word[0], keyword: true });
            plain = word.index + word[0].length;
        }
    }
    if (plain < title.length) {
        parts.push({ text: title.slice(plain), keyword: false });
    }
    return parts;
}
