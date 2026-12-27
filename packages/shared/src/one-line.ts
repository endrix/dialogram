/**
 * A product's text made one line for the person: a run's output line, a
 * provider's reason, an error's message. Shared by the platform's parts so
 * that every such line is cleaned and cut the same way.
 */
/** The most characters of a product's line the run's output takes: a longer line is cut there, and ends in `…`. */
export const PRODUCT_LINE_MAX = 500;

/**
 * A terminal's escape sequence, whole: a CSI (`ESC [` or U+009B, then its
 * parameter bytes 0x30-0x3F, its intermediate bytes 0x20-0x2F and its final
 * byte 0x40-0x7E) or an OSC (`ESC ]` or U+009D, then anything but a control
 * up to its end: BEL, `ESC \` or U+009C). A sequence that is not whole is not
 * matched: its introducer is a control like any other.
 */
// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]|(?:\u001b\]|\u009d)[^\u0000-\u001f\u007f-\u009f]*(?:\u0007|\u001b\\|\u009c)/g;

/**
 * A line break or another control character: C0, DEL, C1, the line and
 * paragraph separators, and the bidirectional controls (the Arabic letter
 * mark, the left-to-right and right-to-left marks, the embeddings,
 * overrides and their pop, the isolates and theirs).
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * `text` as one line of the run's output: each escape sequence of a terminal
 * taken out whole (`ESCAPE_SEQUENCE`), each line break and other control
 * character a space, runs of spaces kept, cut at `PRODUCT_LINE_MAX`
 * characters (never inside one) with `…` after. Undefined where that is
 * spaces alone.
 */
export function oneLine(text: string): string | undefined {
    const chars = Array.from(text.replace(ESCAPE_SEQUENCE, '').replace(CONTROL, ' '));
    const line = chars.length > PRODUCT_LINE_MAX ? chars.slice(0, PRODUCT_LINE_MAX).join('') + '…' : chars.join('');
    return line.trim() === '' ? undefined : line;
}
