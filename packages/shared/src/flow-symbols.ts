/**
 * A node drawn as a dataflow pictogram: a buffer with its slots, a fork, a
 * join's bar, a mux, a branch, a memory, an operator's circle with its sign.
 *
 * A producer says what a node is drawn as (a `FlowDepiction`: the symbol and
 * the few values it shows), and how many operands and results it has. `spec`
 * gives the node's size, where each operand's and result's pin sits, and the
 * outline drawn between them, for a flow that runs down the page or across it
 * to the right. The server sizes the node and places its ports from the pins,
 * and the client draws the shapes (flow-symbol-views.ts), so the wires end on
 * the stubs.
 *
 * A symbol is defined along its flow: `f` runs from the input edge (0) to the
 * output edge (F), `c` across it (0 to C). Inputs sit on the `f = 0` edge,
 * outputs on the `f = F` edge, and a side pin (a mux's select, a branch's
 * condition, a control merge's index) halfway along the `c = C` edge. Down the
 * page `f` is y, so the side pins are on the right. Across to the right `f` is
 * x, and they are at the bottom. Text stays upright either way.
 *
 * Every symbol fills one frame (`FRAME` along and across), so they stand the
 * same size in a diagram. A choice (a mux, a merge, a select) and the branch
 * it mirrors fill a larger one. A symbol grows past its frame only where its
 * pins or its text need the room. It is defined in units and drawn `SCALE`
 * times larger.
 *
 * These are not the gates of `symbol-geometry.ts`, which a netlist draws left
 * to right with named pins. Neither shares a measure with the other.
 */

/** Which way a flow runs: down the page, or across it to the right. */
export type FlowDirection = 'DOWN' | 'RIGHT';

export type FlowSymbolKind =
    | 'buffer' | 'init' | 'queue'
    | 'fork' | 'lazy-fork' | 'join' | 'blocker'
    | 'mux' | 'merge' | 'control-merge' | 'select'
    | 'branch' | 'pass'
    | 'source' | 'sink' | 'constant'
    | 'end' | 'instance'
    | 'bundle' | 'unbundle'
    | 'load' | 'store' | 'memory' | 'load-store-queue' | 'ram'
    | 'operator' | 'compare' | 'width' | 'not';

/** A family of symbols, drawn in one tint. */
export type FlowSymbolFamily =
    | 'storage' | 'split' | 'choice' | 'branch' | 'token' | 'constant' | 'memory' | 'arith' | 'bundle' | 'terminal';

/** What a producer says about a node drawn as a flow symbol. */
export interface FlowDepiction {
    /** The kind: one of `FlowSymbols.KINDS`, else the node is not a symbol. */
    symbol: string;
    /** The sign drawn in an operator or a compare (`+`, `≪`, `<`, `max`). */
    glyph?: string;
    /** Under the sign: `s`, `u` or `f` (signed, unsigned, float). */
    mark?: string;
    /** A constant's value, an instance's callee, a memory's shape. */
    text?: string;
    /** A buffer's or a queue's slots. */
    slots?: number;
    /** Which signals a buffer registers: `dv` (data and valid), `r` (ready), `dvr`, or `none` (transparent). */
    cut?: string;
    /** A width change's way: `widen`, `narrow` or `convert`. */
    variant?: string;
    /** A width change's result type. */
    to?: string;
}

export type FlowPortSide = 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';

/** Where one operand's or one result's pin sits, in the node's coordinates. */
export interface FlowPin {
    readonly of: 'operand' | 'result';
    readonly index: number;
    /** On the side edge (a select, a condition, an index), not the input or output edge. */
    readonly onSide: boolean;
    /**
     * A signal that runs against the flow (a ready, an upstream extra): an
     * operand on the output edge or a result on the input edge. An unbundle
     * takes the ready of the channel it splits from below, a bundle gives
     * the ready of the channel it makes back up.
     */
    readonly back: boolean;
    readonly x: number;
    readonly y: number;
    readonly side: FlowPortSide;
}

/** One piece of a symbol's outline, in the node's coordinates. */
export type FlowShape =
    | { readonly shape: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly classes: readonly string[] }
    | { readonly shape: 'polyline' | 'polygon'; readonly points: string; readonly classes: readonly string[] }
    | { readonly shape: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx: number; readonly classes: readonly string[] }
    | { readonly shape: 'circle'; readonly cx: number; readonly cy: number; readonly r: number; readonly classes: readonly string[] }
    | {
        readonly shape: 'text';
        readonly x: number;
        readonly y: number;
        readonly text: string;
        readonly size: number;
        readonly anchor: 'middle' | 'start';
        readonly classes: readonly string[];
        /** Drawn from the middle zoom (`name`) or only close in (`detail`). */
        readonly level: 'name' | 'detail';
    };

export interface FlowSymbolSpec {
    readonly kind: FlowSymbolKind;
    readonly family: FlowSymbolFamily;
    readonly direction: FlowDirection;
    readonly width: number;
    readonly height: number;
    readonly pins: readonly FlowPin[];
    readonly shapes: readonly FlowShape[];
}

export namespace FlowSymbols {
    /** Pixels per unit: every measure below is in units. */
    export const SCALE = 2;
    /** Distance between two pins. */
    export const PIN_PITCH = 14;
    /** Margin before the first pin and after the last. */
    export const PIN_MARGIN = 8;
    /** Stub between a pin and the body. */
    export const STUB = 6;
    /** The frame a symbol fills, along its flow and across it. */
    export const FRAME = 32;
    /** The larger frame of a choice (a mux, a merge, a select) and of the branch it mirrors. */
    export const CHOICE_ALONG = 40;
    export const CHOICE_ACROSS = 48;

    export const FAMILY: Readonly<Record<FlowSymbolKind, FlowSymbolFamily>> = {
        buffer: 'storage', init: 'storage', queue: 'storage',
        fork: 'split', 'lazy-fork': 'split', join: 'split', blocker: 'split',
        mux: 'choice', merge: 'choice', 'control-merge': 'choice', select: 'choice',
        branch: 'branch', pass: 'branch',
        source: 'token', sink: 'token', constant: 'constant',
        end: 'terminal', instance: 'terminal',
        bundle: 'bundle', unbundle: 'bundle',
        load: 'memory', store: 'memory', memory: 'memory', 'load-store-queue': 'memory', ram: 'memory',
        operator: 'arith', compare: 'arith', width: 'arith', not: 'arith'
    };

    export const KINDS: readonly FlowSymbolKind[] = Object.keys(FAMILY) as FlowSymbolKind[];

    const ANY = Number.POSITIVE_INFINITY;
    /** How many operands and results each kind draws: [least, most] of each. */
    const COUNTS: Readonly<Record<FlowSymbolKind, readonly [number, number, number, number]>> = {
        buffer: [1, 1, 1, 1], init: [1, 1, 1, 1], queue: [1, 1, 1, 1],
        fork: [1, 1, 1, ANY], 'lazy-fork': [1, 1, 1, ANY], join: [1, ANY, 1, 1], blocker: [1, ANY, 1, 1],
        mux: [2, ANY, 1, 1], merge: [1, ANY, 1, 1], 'control-merge': [1, ANY, 2, 2], select: [3, 3, 1, 1],
        branch: [2, 2, 2, 2], pass: [1, 1, 1, 1],
        source: [0, 0, 1, 1], sink: [1, 1, 0, 0], constant: [0, 1, 1, 1],
        end: [0, ANY, 0, 0], instance: [0, ANY, 0, ANY],
        bundle: [1, ANY, 1, ANY], unbundle: [1, ANY, 1, ANY],
        load: [2, 2, 2, 2], store: [2, 2, 2, 2], memory: [0, ANY, 0, ANY], 'load-store-queue': [0, ANY, 0, ANY], ram: [0, 0, 1, 1],
        operator: [1, 2, 1, 1], compare: [2, 2, 1, 1], width: [1, 1, 1, 1], not: [1, 1, 1, 1]
    };

    export function isKind(value: unknown): value is FlowSymbolKind {
        return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FAMILY, value);
    }

    /** Whether a kind draws this many operands and results. */
    export function fits(kind: FlowSymbolKind, operands: number, results: number): boolean {
        const [inMin, inMax, outMin, outMax] = COUNTS[kind];
        return operands >= inMin && operands <= inMax && results >= outMin && results <= outMax;
    }

    /**
     * The node drawn as its depiction says, for a flow running `direction`:
     * its size, its pins and its outline. Undefined when the depiction names
     * no kind, or the kind does not draw this many operands and results (the
     * node is then drawn as it would be without one).
     */
    export function spec(depiction: FlowDepiction, operands: number, results: number, direction: FlowDirection): FlowSymbolSpec | undefined {
        const kind = depiction.symbol;
        if (!isKind(kind) || !fits(kind, operands, results)) {
            return undefined;
        }
        const down = direction !== 'RIGHT';
        const def = define(kind, depiction, operands, results, down);
        const X = (f: number, c: number): number => SCALE * (down ? c : f);
        const Y = (f: number, c: number): number => SCALE * (down ? f : c);
        const pins: FlowPin[] = def.pins.map(p => ({
            of: p.of,
            index: p.index,
            onSide: p.onSide,
            back: p.back,
            x: round(X(p.f, p.c)),
            y: round(Y(p.f, p.c)),
            side: p.onSide
                ? (down ? 'EAST' : 'SOUTH')
                : (p.of === 'operand') !== p.back
                  ? (down ? 'NORTH' : 'WEST')
                  : (down ? 'SOUTH' : 'EAST')
        }));
        const shapes: FlowShape[] = [];
        def.draw(pen(shapes, X, Y));
        return {
            kind,
            family: FAMILY[kind],
            direction: down ? 'DOWN' : 'RIGHT',
            width: round(X(def.F, def.C)),
            height: round(Y(def.F, def.C)),
            pins,
            shapes
        };
    }

    // ── How a symbol is defined: along (f) and across (c) its flow ──────────

    interface PinAt {
        of: 'operand' | 'result';
        index: number;
        onSide: boolean;
        back: boolean;
        f: number;
        c: number;
    }

    interface Definition {
        F: number;
        C: number;
        pins: PinAt[];
        draw: (g: Pen) => void;
    }

    type Pt = readonly [number, number];

    /** Draws in flow coordinates. */
    interface Pen {
        line(f1: number, c1: number, f2: number, c2: number, ...classes: string[]): void;
        path(points: readonly Pt[], ...classes: string[]): void;
        poly(points: readonly Pt[], ...classes: string[]): void;
        rect(f0: number, c0: number, f1: number, c1: number, rounding: 'pill' | 'round' | 'square', ...classes: string[]): void;
        bar(f0: number, c0: number, f1: number, c1: number): void;
        circle(f: number, c: number, r: number, ...classes: string[]): void;
        dot(f: number, c: number, r: number): void;
        ring(f: number, c: number, r: number): void;
        arrow(f1: number, c1: number, f2: number, c2: number): void;
        glyph(f: number, c: number, text: string, size: number, mark?: string): void;
        value(f: number, c: number, text: string, size?: number): void;
        label(f: number, c: number, text: string, size?: number): void;
        tiny(f: number, c: number, text: string): void;
    }

    const P = PIN_PITCH;
    const M = PIN_MARGIN;
    const S = STUB;

    /** How far across a row of `n` pins needs, at least `min`. */
    const across = (n: number, min: number): number => Math.max(min, 2 * M + (Math.max(n, 1) - 1) * P);
    /** Where pin `i` of a row of `n` sits across a symbol `C` wide, `pitch` apart. */
    const at = (i: number, n: number, C: number, pitch = P): number => C / 2 + (i - (n - 1) / 2) * pitch;
    /** The pitch of a row of `n` pins spread over the wide edge of a choice `C` across. */
    const spread = (n: number, C: number): number => Math.max(P, C / (n + 1));
    /** About how wide a text is drawn. */
    const textWidth = (text: string, size: number, mono = false): number => text.length * size * (mono ? 0.62 : 0.56);
    const round = (v: number): number => Math.round(v * 100) / 100;
    /** A text past `max` characters, cut short with an ellipsis: a long value widens its node no further. */
    const cut = (text: string, max: number): string => (text.length > max ? text.slice(0, max - 1) + '…' : text);
    /**
     * A text of a depiction, or `fallback` when the producer gave none. A
     * producer may send anything. A number is read as its digits, and any
     * other value that is not a string counts as none, because its length
     * would size the symbol.
     */
    const textOf = (value: unknown, fallback: string): string =>
        typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;

    const operand = (index: number, f: number, c: number, onSide = false, back = false): PinAt => ({ of: 'operand', index, onSide, back, f, c });
    const result = (index: number, f: number, c: number, onSide = false, back = false): PinAt => ({ of: 'result', index, onSide, back, f, c });
    const inputRow = (n: number, C: number): PinAt[] => Array.from({ length: n }, (_, k) => operand(k, 0, at(k, n, C)));
    const outputRow = (n: number, C: number, F: number): PinAt[] => Array.from({ length: n }, (_, k) => result(k, F, at(k, n, C)));

    function define(kind: FlowSymbolKind, d: FlowDepiction, ins: number, outs: number, down: boolean): Definition {
        // Text runs across a flow that runs down, and along one that runs
        // right: the room it needs goes on that axis.
        const room = (width: number, F: number, C: number): { F: number; C: number } =>
            down ? { F, C: Math.max(C, width) } : { F: Math.max(F, width), C };
        const stubs = (g: Pen, pins: readonly PinAt[], F: number): void => {
            for (const p of pins) {
                if (p.onSide) {
                    continue;
                }
                if (p.of === 'operand') {
                    g.line(0, p.c, S, p.c);
                } else {
                    g.line(F - S, p.c, F, p.c);
                }
            }
        };
        switch (kind) {
            case 'fork':
            case 'lazy-fork': {
                const C = across(outs, FRAME), F = FRAME, knot = 13;
                return {
                    F, C, pins: [operand(0, 0, C / 2), ...outputRow(outs, C, F)],
                    draw: g => {
                        g.line(0, C / 2, knot, C / 2);
                        for (let k = 0; k < outs; k++) {
                            g.path([[knot, C / 2], [F - 8, at(k, outs, C)], [F, at(k, outs, C)]]);
                        }
                        if (kind === 'fork') {
                            g.dot(knot, C / 2, 3.6);
                        } else {
                            g.ring(knot, C / 2, 3.8);
                        }
                    }
                };
            }
            case 'join':
            case 'blocker': {
                const n = Math.max(ins, 1), C = across(n, FRAME), F = FRAME, b = 14;
                const blocker = kind === 'blocker';
                const outC = blocker ? at(0, n, C) : C / 2;
                return {
                    F, C, pins: [...inputRow(n, C), result(0, F, outC)],
                    draw: g => {
                        for (let k = 0; k < n; k++) {
                            g.line(0, at(k, n, C), b, at(k, n, C), ...(blocker && k === 0 ? ['flow-thick'] : []));
                        }
                        g.bar(b, at(0, n, C) - 4, b + 3.5, at(n - 1, n, C) + 4);
                        g.line(b + 3.5, outC, F, outC, ...(blocker ? ['flow-thick'] : []));
                        if (blocker) {
                            g.line(b - 1, at(0, n, C), b + 4.5, at(0, n, C), 'flow-thick');
                        }
                    }
                };
            }
            case 'buffer':
            case 'init':
            case 'queue': {
                const given = typeof d.slots === 'number' && Number.isFinite(d.slots) ? d.slots : kind === 'queue' ? 2 : 1;
                const slots = kind === 'init' ? 1 : Math.max(1, Math.floor(given));
                // Past four slots, three cells and the count.
                const many = slots > 4;
                const cells = many ? 3 : slots;
                const C = FRAME, F = FRAME, L = F - 2 * S;
                // The body across: the bars that mark a registered side stand out of it.
                const c0 = C / 2 - 9, c1 = C / 2 + 9;
                const registers = kind === 'buffer' ? d.cut : undefined;
                return {
                    F, C, pins: [operand(0, 0, C / 2), result(0, F, C / 2)],
                    draw: g => {
                        g.line(0, C / 2, S, C / 2);
                        g.line(F - S, C / 2, F, C / 2);
                        g.rect(S, c0, F - S, c1, kind === 'queue' ? 'round' : 'square', 'flow-body', ...(registers === 'none' ? ['flow-dashed'] : []));
                        const cellsL = many ? L - 9 : L;
                        for (let k = 1; k <= cells - (many ? 0 : 1); k++) {
                            const f = S + (cellsL * k) / cells;
                            g.line(f, c0 + 1.5, f, c1 - 1.5, 'flow-thin');
                        }
                        if (many) {
                            g.value(S + cellsL + 4.5, C / 2, String(slots), 7);
                        }
                        if (kind === 'init') {
                            g.dot(F / 2, C / 2, 3);
                        }
                        // A bar on the output side registers data and valid,
                        // one on the input side registers ready.
                        if (registers === 'dv' || registers === 'dvr') {
                            g.bar(F - S - 1.2, c0 - 2, F - S + 1.2, c1 + 2);
                        }
                        if (registers === 'r' || registers === 'dvr') {
                            g.bar(S - 1.2, c0 - 2, S + 1.2, c1 + 2);
                        }
                    }
                };
            }
            case 'mux':
            case 'merge':
            case 'control-merge':
            case 'select': {
                const selects = kind === 'mux' || kind === 'select';
                const dataIns = selects ? ins - 1 : ins;
                const rows = Math.max(dataIns, 2);
                const C = across(rows, CHOICE_ACROSS), F = CHOICE_ALONG;
                const row = (k: number): number => at(k, rows, C, spread(rows, C));
                const narrow = C * 0.24;
                // The c of the trapezoid's far edge at f.
                const edge = (f: number): number => C - 1 - ((narrow - 1) * (f - S)) / (F - 2 * S);
                // The select and the index come in halfway along the side.
                const sideF = F / 2;
                const pins: PinAt[] = [];
                if (selects) {
                    pins.push(operand(0, sideF, C, true));
                }
                for (let k = 0; k < dataIns; k++) {
                    pins.push(operand(selects ? k + 1 : k, 0, row(k)));
                }
                pins.push(result(0, F, C / 2));
                if (kind === 'control-merge') {
                    pins.push(result(1, sideF, C, true));
                }
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.poly([[S, 1], [F - S, narrow], [F - S, C - narrow], [S, C - 1]], 'flow-body');
                        if (kind === 'mux') {
                            for (let k = 0; k < dataIns; k++) {
                                g.tiny(S + 4.5, row(k), String(k));
                            }
                        }
                        if (kind === 'select') {
                            g.glyph(F / 2, C / 2, '?', 14);
                        }
                        if (selects) {
                            g.line(sideF, edge(sideF), sideF, C);
                            g.dot(sideF, edge(sideF), 2.8);
                        }
                        if (kind === 'control-merge') {
                            g.line(sideF, edge(sideF), sideF, C);
                            g.ring(sideF, edge(sideF), 2.8);
                        }
                    }
                };
            }
            case 'branch': {
                const C = across(2, CHOICE_ACROSS), F = CHOICE_ALONG, narrow = C * 0.24;
                const out = (k: number): number => at(k, 2, C, spread(2, C));
                const edge = (f: number): number => C - narrow + ((narrow - 1) * (f - S)) / (F - 2 * S);
                // The condition comes in halfway along the side.
                const condF = F / 2;
                const pins = [operand(0, condF, C, true), operand(1, 0, C / 2), result(0, F, out(0)), result(1, F, out(1))];
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.poly([[S, narrow], [F - S, 1], [F - S, C - 1], [S, C - narrow]], 'flow-body');
                        g.tiny(F - S - 4.5, out(0), 'T');
                        g.tiny(F - S - 4.5, out(1), 'F');
                        g.line(condF, edge(condF), condF, C);
                        g.dot(condF, edge(condF), 2.8);
                    }
                };
            }
            case 'pass': {
                const C = FRAME, F = FRAME;
                return {
                    F, C, pins: [operand(0, 0, C / 2), result(0, F, C / 2)],
                    draw: g => {
                        g.line(0, C / 2, S, C / 2);
                        g.poly([[S, C / 2 - 10], [F - S, C / 2], [S, C / 2 + 10]], 'flow-body');
                        g.line(F - S, C / 2, F, C / 2);
                    }
                };
            }
            case 'source': {
                const C = FRAME, F = FRAME, o = F / 2 - 2, r = 9;
                return {
                    F, C, pins: [result(0, F, C / 2)],
                    draw: g => {
                        g.circle(o, C / 2, r, 'flow-body');
                        g.dot(o, C / 2, 3);
                        g.line(o + r, C / 2, F, C / 2);
                    }
                };
            }
            case 'sink': {
                const C = FRAME, F = FRAME, b = 14;
                return {
                    F, C, pins: [operand(0, 0, C / 2)],
                    draw: g => {
                        g.line(0, C / 2, b, C / 2);
                        g.line(b, C / 2 - 10, b, C / 2 + 10, 'flow-thick');
                        g.line(b + 4.5, C / 2 - 6.5, b + 4.5, C / 2 + 6.5, 'flow-thick');
                        g.line(b + 9, C / 2 - 3, b + 9, C / 2 + 3, 'flow-thick');
                    }
                };
            }
            case 'constant': {
                // One with no trigger (an input) is a plain value, drawn dashed.
                const plain = ins === 0;
                const value = cut(textOf(d.text, '?'), 10);
                const text = textWidth(value, 10, true);
                const f0 = plain ? 2 : S;
                // The value runs across a flow that runs down (the tag spans
                // the frame then), and along one that runs right, between the
                // tag's back and its shoulder.
                const F = down ? FRAME : Math.max(FRAME, f0 + text + 6 + 8);
                const C = down ? Math.max(FRAME, text + 12) : FRAME;
                const c0 = down ? 1 : 5, shoulder = F - 8, tip = F - 2;
                return {
                    F, C, pins: [...(plain ? [] : [operand(0, 0, C / 2)]), result(0, F, C / 2)],
                    draw: g => {
                        if (!plain) {
                            g.line(0, C / 2, S, C / 2);
                        }
                        g.poly([[f0, c0], [shoulder, c0], [tip, C / 2], [shoulder, C - c0], [f0, C - c0]], 'flow-body', ...(plain ? ['flow-dashed'] : []));
                        g.line(tip, C / 2, F, C / 2);
                        g.value((f0 + shoulder) / 2, C / 2, value);
                    }
                };
            }
            case 'end': {
                const n = Math.max(ins, 1);
                const base = room(28, FRAME, across(n, FRAME));
                const F = base.F, C = base.C;
                const pins = inputRow(ins, C);
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.rect(S, 3, F - 2, C - 3, 'pill', 'flow-body');
                        g.label((S + F - 2) / 2, C / 2, 'end');
                    }
                };
            }
            case 'instance': {
                const label = cut(textOf(d.text, 'instance'), 24);
                const n = Math.max(ins, outs, 1);
                // Across to the right the double sides stand beside the name and take its room.
                const base = room(textWidth(label, 10) + (down ? 22 : 32), FRAME, across(n, FRAME));
                const F = base.F, C = base.C;
                const pins = [...inputRow(ins, C), ...outputRow(outs, C, F)];
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.rect(S, 1, F - S, C - 1, 'square', 'flow-body');
                        // The double sides of a block drawn elsewhere, upright either way.
                        if (down) {
                            g.line(S, 4, F - S, 4, 'flow-thin');
                            g.line(S, C - 4, F - S, C - 4, 'flow-thin');
                        } else {
                            g.line(S + 4, 1, S + 4, C - 1, 'flow-thin');
                            g.line(F - S - 4, 1, F - S - 4, C - 1, 'flow-thin');
                        }
                        g.label(F / 2, C / 2, label);
                    }
                };
            }
            case 'unbundle':
            case 'bundle': {
                // The channel, wide, on one side of a bar; its signals on the
                // other. Those that go with the flow come first: a channel's
                // token (dashed) and its data, or a token's valid alone. Those
                // that go against it come last, with an arrow back: the ready
                // an unbundle takes from below, the ready a bundle gives back up.
                const un = kind === 'unbundle';
                const along = un ? outs : ins;
                const against = (un ? ins : outs) - 1;
                const n = along + against;
                const C = across(n, FRAME), F = FRAME;
                const b = un ? 13 : F - 13;
                const c = (k: number): number => at(k, n, C);
                const pins = un
                    ? [
                          operand(0, 0, C / 2),
                          ...Array.from({ length: along }, (_, k) => result(k, F, c(k))),
                          ...Array.from({ length: against }, (_, k) => operand(1 + k, F, c(along + k), false, true))
                      ]
                    : [
                          ...Array.from({ length: along }, (_, k) => operand(k, 0, c(k))),
                          result(0, F, C / 2),
                          ...Array.from({ length: against }, (_, k) => result(1 + k, 0, c(along + k), false, true))
                      ];
                return {
                    F, C, pins,
                    draw: g => {
                        if (un) {
                            g.line(0, C / 2, b, C / 2, 'flow-channel');
                        } else {
                            g.line(b, C / 2, F, C / 2, 'flow-channel');
                        }
                        for (let k = 0; k < along; k++) {
                            // A channel's token is dashed; a token's valid, alone, is a wire.
                            const classes = k === 0 && along > 1 ? ['flow-dashed'] : [];
                            if (un) {
                                g.line(b, c(k), F, c(k), ...classes);
                            } else {
                                g.line(0, c(k), b, c(k), ...classes);
                            }
                        }
                        for (let k = along; k < n; k++) {
                            if (un) {
                                g.arrow(F, c(k), b + 3, c(k));
                            } else {
                                g.arrow(b - 1.4, c(k), 2, c(k));
                            }
                        }
                        g.bar(b - 1.4, Math.min(c(0), C / 2) - 4, b + 1.4, Math.max(c(n - 1), C / 2) + 4);
                    }
                };
            }
            case 'load':
            case 'store': {
                const C = across(2, FRAME), F = FRAME;
                const load = kind === 'load';
                const pins = [...inputRow(2, C), ...outputRow(2, C, F)];
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.rect(S, 1, F - S, C - 1, 'square', 'flow-body');
                        // The memory's stack, and the arrow from it (a load) or into it (a store).
                        const stackAt = load ? S + 3 : F - S - 9;
                        for (let k = 0; k < 3; k++) {
                            g.line(stackAt + 3 * k, C / 2 - 7, stackAt + 3 * k, C / 2 + 7, 'flow-thin');
                        }
                        if (load) {
                            g.arrow(S + 11, C / 2, F - S - 2.5, C / 2);
                        } else {
                            g.arrow(S + 2, C / 2, F - S - 11.5, C / 2);
                        }
                    }
                };
            }
            case 'memory':
            case 'load-store-queue': {
                const queue = kind === 'load-store-queue';
                const n = Math.max(ins, outs, 2);
                const label = cut(textOf(d.text, 'mem'), 16);
                // Across to the right the name runs between the faint lines (and the
                // queue's band) and needs their room too.
                const base = room(textWidth(label, 9, true) + (down ? 18 : 28 + (queue ? 7 : 0)), queue ? 44 : 36, across(n, 44));
                const F = base.F, C = base.C;
                const pins = [...inputRow(ins, C), ...outputRow(outs, C, F)];
                return {
                    F, C, pins,
                    draw: g => {
                        stubs(g, pins, F);
                        g.rect(S, 1, F - S, C - 1, 'square', 'flow-body');
                        const q = queue ? 7 : 0;
                        if (q) {
                            // The queue's slots, a band along its input side.
                            g.line(S + q, 1, S + q, C - 1, 'flow-thin');
                            for (let k = 1; k < 6; k++) {
                                g.line(S, (C * k) / 6, S + q, (C * k) / 6, 'flow-thin');
                            }
                        }
                        g.line(S + q + 4, 4, S + q + 4, C - 4, 'flow-faint');
                        g.line(F - S - 4, 4, F - S - 4, C - 4, 'flow-faint');
                        g.value((F + q) / 2, C / 2, label, 9);
                    }
                };
            }
            case 'ram': {
                // The memory itself, behind the interface that its loads and
                // stores go through. It is drawn as the stack of a load and of
                // a store, alone and longer, with its shape after it. It has no
                // input, so the body starts at the edge, as the body of a plain
                // constant does. With no shape, or a blank one, it says what it is.
                const label = cut(textOf(d.text, '').trim() || 'ram', 16);
                const text = textWidth(label, 9, true);
                const f0 = 2, stackAt = f0 + 3, stackEnd = stackAt + 6;
                // Down the page the stack and the shape under it fill the one
                // frame. To the right the shape stands beside the stack and
                // takes its room along the flow.
                const F = down ? FRAME : Math.max(FRAME, text + 28);
                const C = down ? Math.max(FRAME, text + 12) : FRAME;
                // A word is at most twice as long as in a load.
                const half = Math.min(C / 2 - 5, 14);
                return {
                    F, C, pins: [result(0, F, C / 2)],
                    draw: g => {
                        g.rect(f0, 1, F - S, C - 1, 'square', 'flow-body');
                        for (let k = 0; k < 3; k++) {
                            g.line(stackAt + 3 * k, C / 2 - half, stackAt + 3 * k, C / 2 + half, 'flow-thin');
                        }
                        g.line(F - S, C / 2, F, C / 2);
                        g.value((stackEnd + F - S) / 2, C / 2, label, 9);
                    }
                };
            }
            case 'operator': {
                const glyph = textOf(d.glyph, '?');
                const n = ins, C = across(n, FRAME), F = FRAME, R = 12;
                const pins = [...inputRow(n, C), result(0, F, C / 2)];
                return {
                    F, C, pins,
                    draw: g => {
                        // Each input's stub runs to the circle.
                        for (let k = 0; k < n; k++) {
                            const dc = at(k, n, C) - C / 2;
                            g.line(0, at(k, n, C), F / 2 - Math.sqrt(Math.max(R * R - dc * dc, 0)), at(k, n, C));
                        }
                        g.line(F / 2 + R, C / 2, F, C / 2);
                        g.circle(F / 2, C / 2, R, 'flow-body');
                        g.glyph(F / 2, C / 2, glyph, glyph.length > 1 ? 8.5 : 15, textOf(d.mark, ''));
                    }
                };
            }
            case 'compare': {
                const glyph = textOf(d.glyph, '?');
                const C = across(2, FRAME), F = FRAME, rf = 12, rc = 13.5;
                const pins = [...inputRow(2, C), result(0, F, C / 2)];
                return {
                    F, C, pins,
                    draw: g => {
                        // Each input's stub runs to the diamond.
                        for (let k = 0; k < 2; k++) {
                            const dc = Math.abs(at(k, 2, C) - C / 2);
                            g.line(0, at(k, 2, C), F / 2 - rf * (1 - dc / rc), at(k, 2, C));
                        }
                        g.line(F / 2 + rf, C / 2, F, C / 2);
                        g.poly([[F / 2 - rf, C / 2], [F / 2, C / 2 - rc], [F / 2 + rf, C / 2], [F / 2, C / 2 + rc]], 'flow-body');
                        g.glyph(F / 2, C / 2, glyph, glyph.length > 1 ? 8 : 13, textOf(d.mark, ''));
                    }
                };
            }
            case 'width': {
                const to = cut(textOf(d.to, '').replace(/[<>]/g, ''), 8);
                // The type sits halfway along, where the slanted sides take 6 of
                // each side's room.
                const base = room(textWidth(to, 8, true) + 14, FRAME, FRAME);
                const F = base.F, C = base.C;
                // Widening opens towards the output, narrowing closes.
                const ends = d.variant === 'narrow' ? [3, 9] : [9, 3];
                return {
                    F, C, pins: [operand(0, 0, C / 2), result(0, F, C / 2)],
                    draw: g => {
                        g.line(0, C / 2, S - 2, C / 2);
                        g.line(F - S + 2, C / 2, F, C / 2);
                        g.poly(
                            [[S - 2, ends[0]], [F - S + 2, ends[1]], [F - S + 2, C - ends[1]], [S - 2, C - ends[0]]],
                            'flow-body', ...(d.variant === 'convert' ? ['flow-dashed'] : [])
                        );
                        g.value(F / 2, C / 2, to, 8);
                    }
                };
            }
            case 'not': {
                const C = FRAME, F = FRAME, r = 3;
                return {
                    F, C, pins: [operand(0, 0, C / 2), result(0, F, C / 2)],
                    draw: g => {
                        g.line(0, C / 2, S, C / 2);
                        g.poly([[S, C / 2 - 9], [F - S - 2 * r, C / 2], [S, C / 2 + 9]], 'flow-body');
                        g.circle(F - S - r, C / 2, r, 'flow-body');
                        g.line(F - S, C / 2, F, C / 2);
                    }
                };
            }
        }
    }

    function pen(out: FlowShape[], X: (f: number, c: number) => number, Y: (f: number, c: number) => number): Pen {
        const points = (pts: readonly Pt[]): string => pts.map(([f, c]) => `${round(X(f, c))},${round(Y(f, c))}`).join(' ');
        const text = (x: number, y: number, value: string, size: number, anchor: 'middle' | 'start', level: 'name' | 'detail', ...classes: string[]): void => {
            out.push({ shape: 'text', x: round(x), y: round(y), text: value, size, anchor, level, classes });
        };
        const g: Pen = {
            line: (f1, c1, f2, c2, ...classes) => out.push({
                shape: 'line', x1: round(X(f1, c1)), y1: round(Y(f1, c1)), x2: round(X(f2, c2)), y2: round(Y(f2, c2)),
                classes: ['flow-line', ...classes]
            }),
            path: (pts, ...classes) => out.push({ shape: 'polyline', points: points(pts), classes: ['flow-line', ...classes] }),
            poly: (pts, ...classes) => out.push({ shape: 'polygon', points: points(pts), classes }),
            rect: (f0, c0, f1, c1, rounding, ...classes) => {
                const x = Math.min(X(f0, c0), X(f1, c1)), y = Math.min(Y(f0, c0), Y(f1, c1));
                const width = Math.abs(X(f1, c1) - X(f0, c0)), height = Math.abs(Y(f1, c1) - Y(f0, c0));
                const rx = rounding === 'pill' ? Math.min(width, height) / 2 : (rounding === 'round' ? 5 : 1.5) * SCALE;
                out.push({ shape: 'rect', x: round(x), y: round(y), width: round(width), height: round(height), rx: round(rx), classes });
            },
            bar: (f0, c0, f1, c1) => g.rect(f0, c0, f1, c1, 'square', 'flow-bar'),
            circle: (f, c, r, ...classes) => out.push({ shape: 'circle', cx: round(X(f, c)), cy: round(Y(f, c)), r: round(r * SCALE), classes }),
            dot: (f, c, r) => g.circle(f, c, r, 'flow-dot'),
            ring: (f, c, r) => g.circle(f, c, r, 'flow-ring'),
            arrow: (f1, c1, f2, c2) => {
                g.line(f1, c1, f2, c2);
                const way = Math.sign(f2 - f1);
                g.poly([[f2 + way * 1.5, c2], [f2 - way * 3.5, c2 - 3], [f2 - way * 3.5, c2 + 3]], 'flow-fill');
            },
            glyph: (f, c, value, size, mark) => {
                const x = X(f, c), y = Y(f, c);
                // A word with a mark under it rises to make room, on the page
                // whichever way the flow runs.
                const word = value.length > 1;
                const k = SCALE;
                text(x, word && mark ? y - 1.5 * k : y, value, size * k, 'middle', 'name', 'flow-glyph');
                if (!mark) {
                    return;
                }
                // Under a word, to the lower right of a sign.
                if (word) {
                    text(x, y + 6.2 * k, mark, 6 * k, 'middle', 'detail', 'flow-mark');
                } else {
                    text(x + (size * 0.3 + 1.6) * k, y + (size * 0.3 + 1.4) * k, mark, 6.5 * k, 'start', 'detail', 'flow-mark');
                }
            },
            value: (f, c, value, size = 10) => text(X(f, c), Y(f, c), value, size * SCALE, 'middle', 'name', 'flow-value'),
            label: (f, c, value, size = 10) => text(X(f, c), Y(f, c), value, size * SCALE, 'middle', 'name', 'flow-label'),
            tiny: (f, c, value) => text(X(f, c), Y(f, c), value, 6.5 * SCALE, 'middle', 'detail', 'flow-tiny')
        };
        return g;
    }
}
