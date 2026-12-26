/**
 * An error as one line a reader can be shown: the first line with text, as a
 * terminal would have left it. The strip of running agents shows a firing's
 * error so, and a failed node's title says it so (`titleErrorLine`, cut to a
 * length a tooltip holds), whether the run's events gave it or its record.
 */

/** A terminal's escape sequences: CSI, OSC (to BEL or ST), DCS, SOS, PM and APC (to ST), and the two-character ones. */
const ESCAPE_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[PX^_][^\u001b]*(?:\u001b\\)?|[ -/]*[0-~])|\u009b[0-?]*[ -/]*[@-~]/g;
/** What draws nothing on a terminal's line: control characters (C0 but the tab, DEL, C1). */
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g;
/** What turns the order of the text around it: the bidirectional embeddings, overrides, isolates and marks. */
const BIDI_CONTROL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * One line of an error as a terminal would have left it: without escape
 * sequences, each lone carriage return going back to the line's start, where
 * what follows overwrites what was there (`10%\r50%\rError` is `Error`), and
 * without control characters or the characters that turn the order of text.
 */
function terminalLine(raw: string): string {
    let shown = '';
    for (const segment of raw.replace(ESCAPE_SEQUENCE, '').split('\r')) {
        shown = segment + shown.slice(segment.length);
    }
    return shown.replace(/\t/g, ' ').replace(CONTROL, '').replace(BIDI_CONTROL, '').trim();
}

/** The first line of an end event's `error` with text on it, as a terminal would have shown it, if it gives one as text. */
export function liveFiringError(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const line = raw.replace(/\r\n/g, '\n').split('\n').map(terminalLine).find(part => part !== '');
    return line || undefined;
}

/** The most characters of an error a node's title says: a tooltip's few lines. */
export const TITLE_ERROR_MAX = 160;

/**
 * The error's line as a node's title says it: `liveFiringError`'s line, cut
 * to `TITLE_ERROR_MAX` characters (code points, never half of one), the last
 * one an ellipsis where it was cut.
 */
export function titleErrorLine(raw: unknown): string | undefined {
    const line = liveFiringError(raw);
    if (line === undefined) {
        return undefined;
    }
    const characters = Array.from(line);
    return characters.length <= TITLE_ERROR_MAX ? line : characters.slice(0, TITLE_ERROR_MAX - 1).join('') + '\u2026';
}
