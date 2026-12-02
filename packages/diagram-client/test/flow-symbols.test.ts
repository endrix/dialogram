/**
 * Flow symbols (shared flow-symbols.ts): every kind sized in both directions,
 * a pin for each operand and result on the edge its side names, the side pins
 * where a select or a condition goes, and a flow to the right drawn as the
 * flow down the page turned over.
 */
import { describe, expect, it } from 'vitest';
import { FlowSymbols, type FlowDirection, type FlowSymbolKind, type FlowShape } from '@dialogram/shared';

/** Operand and result counts each kind is drawn with here. */
const COUNTS: Record<FlowSymbolKind, [number, number]> = {
    buffer: [1, 1], init: [1, 1], queue: [1, 1],
    fork: [1, 3], 'lazy-fork': [1, 2], join: [4, 1], blocker: [2, 1],
    mux: [3, 1], merge: [2, 1], 'control-merge': [2, 2], select: [3, 1],
    branch: [2, 2], pass: [1, 1],
    source: [0, 1], sink: [1, 0], constant: [1, 1],
    end: [4, 0], instance: [2, 2],
    bundle: [2, 1], unbundle: [1, 2],
    load: [2, 2], store: [2, 2], memory: [4, 2], 'load-store-queue': [5, 3], ram: [0, 1],
    operator: [2, 1], compare: [2, 1], width: [1, 1], not: [1, 1],
    first: [3, 1], priority: [2, 1], race: [3, 1], share: [5, 4],
    tap: [1, 2], 'stand-in': [3, 1], stall: [1, 1],
    'dead-buffer': [1, 0],
    'no-ready': [1, 1], 'valid-merge': [2, 2],
    speculator: [2, 4], 'spec-save': [2, 1], 'spec-commit': [2, 1], 'spec-save-commit': [3, 1], 'spec-branch': [2, 2], 'spec-tag': [1, 1]
};
/** What a kind needs said to be drawn with those counts: a race two flags, a share two operations of two operands. */
const FIELDS: Partial<Record<FlowSymbolKind, Record<string, unknown>>> = { race: { group: 2 }, share: { group: 2 } };
const DIRECTIONS: FlowDirection[] = ['DOWN', 'RIGHT'];
/** Kinds whose text widens them across the flow: not drawn the same turned over. */
const TEXT_ROOM = new Set<FlowSymbolKind>(['constant', 'end', 'instance', 'memory', 'load-store-queue', 'ram', 'width']);

/** The frames in pixels: every symbol's, and a choice's, larger. */
const FRAME = FlowSymbols.FRAME * FlowSymbols.SCALE;
const CHOICE = { along: FlowSymbols.CHOICE_ALONG * FlowSymbols.SCALE, across: FlowSymbols.CHOICE_ACROSS * FlowSymbols.SCALE };
const CHOICES = new Set<FlowSymbolKind>(['mux', 'merge', 'control-merge', 'select', 'branch', 'spec-branch']);
/** The pins each kind has on its side edge, in the order it gives them. */
const SIDE: Partial<Record<FlowSymbolKind, string[]>> = {
    mux: ['operand 0'], select: ['operand 0'], branch: ['operand 0'], 'control-merge': ['result 1'],
    'spec-branch': ['operand 0'], tap: ['result 1'], 'stand-in': ['operand 1', 'operand 2'],
    share: ['operand 4', 'result 2', 'result 3'],
    speculator: ['result 1', 'result 2', 'result 3'],
    'spec-save': ['operand 1'], 'spec-commit': ['operand 1'], 'spec-save-commit': ['operand 1', 'operand 2']
};

const spec = (kind: FlowSymbolKind, direction: FlowDirection, extra: Record<string, unknown> = {}) =>
    FlowSymbols.spec({ symbol: kind, ...FIELDS[kind], ...extra }, COUNTS[kind][0], COUNTS[kind][1], direction)!;

function pointsOf(s: FlowShape): Array<[number, number]> {
    switch (s.shape) {
        case 'line':
            return [[s.x1, s.y1], [s.x2, s.y2]];
        case 'polyline':
        case 'polygon':
            return s.points.split(' ').map(p => p.split(',').map(Number) as [number, number]);
        case 'rect':
            return [[s.x, s.y], [s.x + s.width, s.y + s.height]];
        case 'circle':
            return [[s.cx - s.r, s.cy - s.r], [s.cx + s.r, s.cy + s.r]];
        case 'text':
            return [[s.x, s.y]];
    }
}

describe('flow symbols', () => {
    it('list every kind, each in a family', () => {
        expect(FlowSymbols.KINDS).toHaveLength(45);
        expect(Object.keys(COUNTS).sort()).toEqual([...FlowSymbols.KINDS].sort());
    });

    it('size every kind in both directions and keep its outline inside the box', () => {
        for (const kind of FlowSymbols.KINDS) {
            for (const direction of DIRECTIONS) {
                const s = spec(kind, direction);
                expect(s, `${kind} ${direction}`).toBeDefined();
                expect(s.kind).toBe(kind);
                expect(s.family).toBe(FlowSymbols.FAMILY[kind]);
                expect(s.width).toBeGreaterThan(0);
                expect(s.height).toBeGreaterThan(0);
                expect(s.shapes.length).toBeGreaterThan(0);
                // An arrow's tip may poke 1.5 past the line it ends.
                for (const shape of s.shapes) {
                    for (const [x, y] of pointsOf(shape)) {
                        expect(x, `${kind} ${direction} ${shape.shape}`).toBeGreaterThanOrEqual(-0.01);
                        expect(y, `${kind} ${direction} ${shape.shape}`).toBeGreaterThanOrEqual(-0.01);
                        expect(x, `${kind} ${direction} ${shape.shape}`).toBeLessThanOrEqual(s.width + 0.01);
                        expect(y, `${kind} ${direction} ${shape.shape}`).toBeLessThanOrEqual(s.height + 0.01);
                    }
                }
            }
        }
    });

    it('give each operand and each result one pin, on the edge its side names', () => {
        for (const kind of FlowSymbols.KINDS) {
            const [operands, results] = COUNTS[kind];
            for (const direction of DIRECTIONS) {
                const s = spec(kind, direction);
                const ofOperands = s.pins.filter(p => p.of === 'operand').map(p => p.index).sort();
                const ofResults = s.pins.filter(p => p.of === 'result').map(p => p.index).sort();
                expect(ofOperands, `${kind} ${direction}`).toEqual(Array.from({ length: operands }, (_, k) => k));
                expect(ofResults, `${kind} ${direction}`).toEqual(Array.from({ length: results }, (_, k) => k));
                for (const p of s.pins) {
                    const where = `${kind} ${direction} ${p.of} ${p.index}`;
                    if (p.side === 'NORTH') expect(p.y, where).toBe(0);
                    if (p.side === 'SOUTH') expect(p.y, where).toBeCloseTo(s.height);
                    if (p.side === 'WEST') expect(p.x, where).toBe(0);
                    if (p.side === 'EAST') expect(p.x, where).toBeCloseTo(s.width);
                    if (!p.onSide) {
                        const inputSide = direction === 'DOWN' ? 'NORTH' : 'WEST';
                        const outputSide = direction === 'DOWN' ? 'SOUTH' : 'EAST';
                        // A signal against the flow sits on the other edge.
                        expect(p.side, where).toBe((p.of === 'operand') !== p.back ? inputSide : outputSide);
                    }
                }
                // No two pins on one spot.
                const spots = new Set(s.pins.map(p => `${p.x},${p.y}`));
                expect(spots.size, `${kind} ${direction}`).toBe(s.pins.length);
            }
        }
    });

    it('take a ready from below into an unbundle and give one back up from a bundle', () => {
        // Dynamatic's two steps: a channel splits into its token and its data,
        // then the token into its valid, against a ready from downstream; a
        // bundle does the same the other way.
        const pins = (kind: FlowSymbolKind, ins: number, outs: number, direction: FlowDirection) =>
            FlowSymbols.spec({ symbol: kind }, ins, outs, direction)!.pins.map(p => `${p.of} ${p.index} ${p.side}${p.back ? ' back' : ''}`);
        expect(pins('unbundle', 2, 1, 'DOWN')).toEqual(['operand 0 NORTH', 'result 0 SOUTH', 'operand 1 SOUTH back']);
        expect(pins('unbundle', 2, 1, 'RIGHT')).toEqual(['operand 0 WEST', 'result 0 EAST', 'operand 1 EAST back']);
        expect(pins('bundle', 1, 2, 'DOWN')).toEqual(['operand 0 NORTH', 'result 0 SOUTH', 'result 1 NORTH back']);
        expect(pins('bundle', 1, 2, 'RIGHT')).toEqual(['operand 0 WEST', 'result 0 EAST', 'result 1 WEST back']);
        // A channel with an upstream extra: token, data, then the extra back.
        expect(pins('unbundle', 2, 2, 'DOWN')).toEqual(['operand 0 NORTH', 'result 0 SOUTH', 'result 1 SOUTH', 'operand 1 SOUTH back']);

        // The ready goes back with an arrow; the valid alone is a wire, not a dashed token.
        const ready = FlowSymbols.spec({ symbol: 'unbundle' }, 2, 1, 'DOWN')!;
        expect(ready.shapes.filter(s => s.shape === 'polygon')).toHaveLength(1);
        expect(ready.shapes.some(s => s.classes.includes('flow-dashed'))).toBe(false);
    });

    it('keep the channel forms of bundle and unbundle as they were', () => {
        for (const direction of DIRECTIONS) {
            const un = FlowSymbols.spec({ symbol: 'unbundle' }, 1, 2, direction)!;
            const bu = FlowSymbols.spec({ symbol: 'bundle' }, 2, 1, direction)!;
            for (const s of [un, bu]) {
                expect(s.pins.some(p => p.back)).toBe(false);
                expect([s.width, s.height]).toEqual([FRAME, FRAME]);
                expect(s.shapes.filter(x => x.classes.includes('flow-dashed'))).toHaveLength(1);
            }
        }
    });

    it('stand every symbol the same size, and a choice larger, unless its pins or its text need more', () => {
        // Up to two pins a row, and the shortest text.
        const few: Partial<Record<FlowSymbolKind, [number, number]>> = {
            fork: [1, 2], 'lazy-fork': [1, 2], join: [2, 1], blocker: [2, 1], mux: [3, 1], select: [3, 1], merge: [2, 1],
            end: [2, 0], instance: [2, 2], first: [2, 1], race: [2, 1], 'stand-in': [2, 1]
        };
        // A share is a mux over a branch, and a speculator and a save and
        // commit have more pins on the side than one frame holds.
        const grown = new Set<FlowSymbolKind>(['memory', 'load-store-queue', 'ram', 'instance', 'end', 'share', 'speculator', 'spec-save-commit']);
        for (const kind of FlowSymbols.KINDS) {
            if (grown.has(kind)) continue;
            const [ins, outs] = few[kind] ?? COUNTS[kind];
            for (const direction of DIRECTIONS) {
                const s = FlowSymbols.spec({ symbol: kind, text: '0', glyph: '+', to: 'i8' }, ins, outs, direction)!;
                const size = [s.width, s.height];
                const expected = CHOICES.has(kind)
                    ? direction === 'DOWN' ? [CHOICE.across, CHOICE.along] : [CHOICE.along, CHOICE.across]
                    : [FRAME, FRAME];
                expect(size, `${kind} ${direction}`).toEqual(expected);
            }
        }
        // More pins than the frame holds widen it across.
        expect(FlowSymbols.spec({ symbol: 'fork' }, 1, 5, 'DOWN')!.width).toBeGreaterThan(FRAME);
    });

    it('bring the select, the condition and the index in halfway along the side', () => {
        for (const kind of ['mux', 'select', 'control-merge', 'branch', 'spec-branch', 'tap', 'spec-save', 'spec-commit'] as FlowSymbolKind[]) {
            for (const direction of DIRECTIONS) {
                const s = spec(kind, direction);
                const side = s.pins.find(p => p.onSide)!;
                const [along, length] = direction === 'DOWN' ? [side.y, s.height] : [side.x, s.width];
                expect(along, `${kind} ${direction}`).toBeCloseTo(length / 2);
            }
        }
    });

    it('put the select, the condition and the index on the side edge', () => {
        const sides = (kind: FlowSymbolKind, direction: FlowDirection) =>
            spec(kind, direction).pins.filter(p => p.onSide).map(p => `${p.of} ${p.index} ${p.side}`);
        for (const kind of FlowSymbols.KINDS) {
            const expected = SIDE[kind] ?? [];
            expect(sides(kind, 'DOWN'), kind).toEqual(expected.map(p => `${p} EAST`));
            expect(sides(kind, 'RIGHT'), kind).toEqual(expected.map(p => `${p} SOUTH`));
        }
    });

    it('spread several pins along the side, in their order, clear of the ends', () => {
        for (const kind of ['stand-in', 'share', 'speculator', 'spec-save-commit'] as FlowSymbolKind[]) {
            const s = spec(kind, 'DOWN');
            const along = s.pins.filter(p => p.onSide).map(p => p.y);
            expect(along.length, kind).toBeGreaterThan(1);
            expect([...along].sort((a, b) => a - b), kind).toEqual(kind === 'share' ? [along[1], along[2], along[0]] : along);
            expect(Math.min(...along), kind).toBeGreaterThanOrEqual(FlowSymbols.PIN_MARGIN * FlowSymbols.SCALE);
            expect(Math.max(...along), kind).toBeLessThanOrEqual(s.height - FlowSymbols.PIN_MARGIN * FlowSymbols.SCALE);
            for (let k = 1; k < along.length; k++) {
                const sorted = [...along].sort((a, b) => a - b);
                expect(sorted[k] - sorted[k - 1], kind).toBeCloseTo(FlowSymbols.PIN_PITCH * FlowSymbols.SCALE);
            }
        }
    });

    it('draw a first, a priority and a race as a rounded block with its letter in italics', () => {
        const letterOf = (kind: FlowSymbolKind) => spec(kind, 'DOWN').shapes.find(t => t.shape === 'text' && t.classes.includes('flow-italic'));
        expect(letterOf('first')).toMatchObject({ text: 'F', level: 'name' });
        expect(letterOf('priority')).toMatchObject({ text: 'P' });
        expect(letterOf('race')).toMatchObject({ text: 'R' });
        for (const kind of ['first', 'priority', 'race'] as FlowSymbolKind[]) {
            for (const direction of DIRECTIONS) {
                const s = spec(kind, direction);
                expect(s.family).toBe('choice');
                const body = s.shapes.find(t => t.shape === 'rect' && t.classes.includes('flow-body')) as Extract<FlowShape, { shape: 'rect' }>;
                expect(body.rx, `${kind} ${direction}`).toBe(5 * FlowSymbols.SCALE);
            }
        }
        const marks = (kind: FlowSymbolKind, cls: string, extra = {}) => spec(kind, 'DOWN', extra).shapes.filter(t => t.classes.includes(cls)).length;
        // A priority waits for its first input: a bar on it, as a join has. A first has none.
        expect(marks('priority', 'flow-bar')).toBe(1);
        expect(marks('first', 'flow-bar')).toBe(0);
        // The flags of a race, its last inputs, end in a dot.
        expect(marks('race', 'flow-dot')).toBe(2);
        expect(marks('race', 'flow-dot', { group: 0 })).toBe(0);
        expect(marks('race', 'flow-dot', { group: 9 })).toBe(3);
        expect(marks('race', 'flow-dot', { group: 'x' })).toBe(0);
    });

    it('place the pins of a share from the operands its unit takes', () => {
        // Two operations of two operands: four operands and the result of the
        // unit come in, a result for each operation and two operands for the unit go out.
        const pinsOf = (group: unknown, ins: number, outs: number) => FlowSymbols.spec({ symbol: 'share', group } as never, ins, outs, 'DOWN');
        const s = pinsOf(2, 5, 4)!;
        const at = (of: string, index: number) => s.pins.find(p => p.of === of && p.index === index)!;
        expect([0, 1, 2, 3].map(k => at('operand', k).side)).toEqual(['NORTH', 'NORTH', 'NORTH', 'NORTH']);
        expect([0, 1].map(k => at('result', k).side)).toEqual(['SOUTH', 'SOUTH']);
        // The result of an operation leaves under the middle of its operands.
        expect(at('result', 0).x).toBeCloseTo((at('operand', 0).x + at('operand', 1).x) / 2);
        expect(at('result', 1).x).toBeCloseTo((at('operand', 2).x + at('operand', 3).x) / 2);
        // The unit hangs off the side: its operands leave first, its result comes back after them.
        expect([at('result', 2), at('result', 3), at('operand', 4)].every(p => p.onSide)).toBe(true);
        expect(at('result', 2).y).toBeLessThan(at('result', 3).y);
        expect(at('result', 3).y).toBeLessThan(at('operand', 4).y);
        // Three operations of one operand.
        expect(pinsOf(1, 4, 4)!.pins.filter(p => p.onSide)).toHaveLength(2);
        // Counts that are not n × k + 1 in and n + k out, or no group, draw no symbol.
        expect(pinsOf(2, 6, 4)).toBeUndefined();
        expect(pinsOf(3, 5, 4)).toBeUndefined();
        expect(pinsOf(undefined, 5, 4)).toBeUndefined();
        expect(pinsOf(1.5, 5, 4)).toBeUndefined();
        expect(pinsOf('2', 5, 4)).toBeUndefined();
    });

    it('draw a token that is a guess as a ring and one that is not as a dot, in every unit of a speculation', () => {
        const count = (kind: FlowSymbolKind, cls: string) => spec(kind, 'DOWN').shapes.filter(t => t.shape === 'circle' && t.classes.includes(cls)).length;
        for (const kind of ['speculator', 'spec-save', 'spec-commit', 'spec-save-commit', 'spec-branch', 'spec-tag'] as FlowSymbolKind[]) {
            expect(spec(kind, 'DOWN').family, kind).toBe('spec');
        }
        // A commit makes a dot of a ring. Its other dot is where the control comes in.
        expect([count('spec-commit', 'flow-ring'), count('spec-commit', 'flow-dot')]).toEqual([1, 2]);
        // A save keeps a dot, a save and commit a ring and a dot, each in a slot.
        expect([count('spec-save', 'flow-ring'), count('spec-save', 'flow-dot')]).toEqual([0, 2]);
        expect([count('spec-save-commit', 'flow-ring'), count('spec-save-commit', 'flow-dot')]).toEqual([1, 3]);
        // A speculating branch sends the ring one way and the dot the other, where a branch writes T and F.
        expect(spec('spec-branch', 'DOWN').shapes.filter(t => t.shape === 'text')).toHaveLength(0);
        expect([count('spec-branch', 'flow-ring'), count('spec-branch', 'flow-dot')]).toEqual([1, 2]);
        expect(spec('branch', 'DOWN').shapes.filter(t => t.shape === 'text').map(t => (t as { text: string }).text)).toEqual(['T', 'F']);
    });

    it('draw a flow to the right as the flow down the page turned over', () => {
        for (const kind of FlowSymbols.KINDS) {
            if (TEXT_ROOM.has(kind)) {
                continue;
            }
            const down = spec(kind, 'DOWN');
            const right = spec(kind, 'RIGHT');
            expect(right.width, kind).toBe(down.height);
            expect(right.height, kind).toBe(down.width);
            for (const p of down.pins) {
                const q = right.pins.find(r => r.of === p.of && r.index === p.index)!;
                expect([q.x, q.y], `${kind} ${p.of} ${p.index}`).toEqual([p.y, p.x]);
            }
        }
    });

    it('keep every text inside its box, as wide as it is drawn', () => {
        // About how wide a text is drawn (flow-symbols.ts): a value is set in the
        // editor's monospace font.
        const widthOf = (s: Extract<FlowShape, { shape: 'text' }>) =>
            s.text.length * s.size * (s.classes.includes('flow-value') ? 0.62 : 0.56);
        const texts = {
            constant: { text: '-2147483648' },
            instance: { text: '@a_rather_long_callee_name_from_a_pass' },
            memory: { text: '1024×1024×i32' },
            'load-store-queue': { text: '1024×1024×i32' },
            ram: { text: '1024×1024×i32' },
            operator: { glyph: 'max', mark: 'u' },
            compare: { glyph: 'ord', mark: 'f' },
            width: { variant: 'widen', to: 'vector<4xi32>' }
        } as Record<string, Record<string, unknown>>;
        for (const kind of FlowSymbols.KINDS) {
            for (const direction of DIRECTIONS) {
                const s = spec(kind, direction, texts[kind] ?? { slots: 12 });
                for (const t of s.shapes) {
                    if (t.shape !== 'text') continue;
                    const w = widthOf(t);
                    const [left, right] = t.anchor === 'middle' ? [t.x - w / 2, t.x + w / 2] : [t.x, t.x + w];
                    const where = `${kind} ${direction} '${t.text}'`;
                    expect(left, where).toBeGreaterThanOrEqual(-0.5);
                    expect(right, where).toBeLessThanOrEqual(s.width + 0.5);
                }
            }
        }
    });

    it('raise a word above its mark, and centre it, whichever way the flow runs', () => {
        for (const direction of DIRECTIONS) {
            const s = spec('operator', direction, { glyph: 'max', mark: 'u' });
            const [word, mark] = s.shapes.filter(t => t.shape === 'text') as Array<{ x: number; y: number }>;
            expect(word.x, direction).toBeCloseTo(s.width / 2);
            expect(word.y, direction).toBeCloseTo(s.height / 2 - 1.5 * FlowSymbols.SCALE);
            expect(mark.y - word.y, direction).toBeCloseTo(7.7 * FlowSymbols.SCALE);
        }
    });

    it('draw a buffer with a slot count that is not a number as one slot', () => {
        const odd = FlowSymbols.spec({ symbol: 'buffer', slots: 'auto' as unknown as number }, 1, 1, 'DOWN')!;
        expect(odd).toEqual(spec('buffer', 'DOWN'));
        expect(Number.isFinite(FlowSymbols.spec({ symbol: 'queue', slots: Number.NaN }, 1, 1, 'RIGHT')!.width)).toBe(true);
    });

    it('widen a symbol across the flow for its text, along it to the right', () => {
        const short = spec('constant', 'DOWN', { text: '0' });
        const long = spec('constant', 'DOWN', { text: '-123456' });
        expect(long.width).toBeGreaterThan(short.width);
        expect(long.height).toBe(short.height);
        const longRight = spec('constant', 'RIGHT', { text: '-123456' });
        expect(longRight.width).toBeGreaterThan(spec('constant', 'RIGHT', { text: '0' }).width);
        // Text past ten characters is cut short.
        const cut = spec('constant', 'DOWN', { text: '0x0123456789abcdef' });
        expect(cut.shapes.find(s => s.shape === 'text')).toMatchObject({ text: '0x0123456…' });
    });

    it('mark which signals a buffer registers with a bar on that side', () => {
        const bars = (cut: string | undefined) => spec('buffer', 'DOWN', cut ? { cut } : {}).shapes
            .filter(s => s.shape === 'rect' && s.classes.includes('flow-bar')) as Array<{ y: number; height: number }>;
        const down = spec('buffer', 'DOWN');
        expect(bars(undefined)).toHaveLength(0);
        // Data and valid: on the output side (low in a flow down), ready on the input side.
        expect(bars('dv').map(b => b.y > down.height / 2)).toEqual([true]);
        expect(bars('r').map(b => b.y > down.height / 2)).toEqual([false]);
        expect(bars('dvr')).toHaveLength(2);
        const body = (cut: string) => spec('buffer', 'DOWN', { cut }).shapes.find(s => s.classes.includes('flow-body'))!;
        expect(body('none').classes).toContain('flow-dashed');
        expect(body('dv').classes).not.toContain('flow-dashed');
    });

    it('draw a buffer cell per slot, and the count past four, in the one frame', () => {
        const cellLines = (slots: number) => spec('buffer', 'DOWN', { slots }).shapes
            .filter(s => s.shape === 'line' && s.classes.includes('flow-thin')).length;
        expect(cellLines(1)).toBe(0);
        expect(cellLines(3)).toBe(2);
        const many = spec('buffer', 'DOWN', { slots: 9 });
        expect(many.shapes.find(s => s.shape === 'text')).toMatchObject({ text: '9' });
        expect([many.width, many.height]).toEqual([FRAME, FRAME]);
    });

    it('draw a ram as the stack of a load, longer, with its shape, and one pin, its output', () => {
        type Line = { x1: number; y1: number; x2: number; y2: number };
        const words = (kind: FlowSymbolKind, direction: FlowDirection, text?: string): Line[] => spec(kind, direction, text ? { text } : {}).shapes
            .filter(s => s.shape === 'line' && s.classes.includes('flow-thin')) as unknown as Line[];
        const length = (w: Line): number => Math.abs(w.x2 - w.x1) + Math.abs(w.y2 - w.y1);
        for (const direction of DIRECTIONS) {
            const s = spec('ram', direction, { text: '64×i10' });
            expect(s.family).toBe('memory');
            expect(s.pins.map(p => `${p.of} ${p.index} ${p.side}`)).toEqual([`result 0 ${direction === 'DOWN' ? 'SOUTH' : 'EAST'}`]);
            expect(s.shapes.find(t => t.shape === 'text')).toMatchObject({ text: '64×i10', level: 'name' });
            // Three words, as a load has, each longer than a word of a load
            // and at most twice as long, however wide the text makes the body.
            const inLoad = length(words('load', direction)[0]);
            expect(words('load', direction)).toHaveLength(3);
            for (const text of ['8×i8', '64×i10', '1024×1024×i32']) {
                const inRam = words('ram', direction, text);
                expect(inRam, `${direction} ${text}`).toHaveLength(3);
                for (const w of inRam) {
                    expect(length(w), `${direction} ${text}`).toBeGreaterThan(inLoad);
                    expect(length(w), `${direction} ${text}`).toBeLessThanOrEqual(2 * inLoad + 0.01);
                }
            }
        }
        // The words lie across the flow and turn with it, as those of a load do.
        expect(words('ram', 'DOWN').every(w => w.y1 === w.y2 && w.x1 !== w.x2)).toBe(true);
        expect(words('ram', 'RIGHT').every(w => w.x1 === w.x2 && w.y1 !== w.y2)).toBe(true);
        // With no shape, or a blank one, it says what it is.
        expect(spec('ram', 'DOWN').shapes.find(t => t.shape === 'text')).toMatchObject({ text: 'ram' });
        expect(spec('ram', 'DOWN', { text: '' })).toEqual(spec('ram', 'DOWN'));
        expect(spec('ram', 'RIGHT', { text: '  ' })).toEqual(spec('ram', 'RIGHT'));
        // A shape past sixteen characters is cut short.
        expect(spec('ram', 'DOWN', { text: '1024×1024×1024×i64' }).shapes.find(t => t.shape === 'text')).toMatchObject({ text: '1024×1024×1024×…' });
        // Down the page it fills the one frame along the flow and widens across
        // it for its shape. To the right it is one frame across and takes the
        // room for its shape along the flow.
        expect(spec('ram', 'DOWN', { text: '8×i8' }).height).toBe(FRAME);
        expect(spec('ram', 'DOWN', { text: '1024×1024×i32' }).height).toBe(FRAME);
        expect(spec('ram', 'DOWN', { text: '1024×1024×i32' }).width).toBeGreaterThan(spec('ram', 'DOWN', { text: '8×i8' }).width);
        expect(spec('ram', 'RIGHT', { text: '1024×1024×i32' }).height).toBe(FRAME);
        expect(spec('ram', 'RIGHT', { text: '1024×1024×i32' }).width).toBeGreaterThan(spec('ram', 'RIGHT', { text: '8×i8' }).width);
        // It takes no operand and gives one result.
        expect(FlowSymbols.spec({ symbol: 'ram' }, 1, 1, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'ram' }, 0, 2, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'ram' }, 0, 0, 'DOWN')).toBeUndefined();
    });

    it('read a number where a text goes as its digits, and any other value that is not a string as none given', () => {
        // A producer may send anything, and what it sends where a text goes must not size the symbol.
        const fields: Array<[FlowSymbolKind, string]> = [
            ['constant', 'text'], ['instance', 'text'], ['memory', 'text'], ['load-store-queue', 'text'], ['ram', 'text'],
            ['operator', 'glyph'], ['compare', 'glyph'], ['operator', 'mark'], ['compare', 'mark'], ['width', 'to']
        ];
        for (const [kind, field] of fields) {
            for (const direction of DIRECTIONS) {
                const plain = spec(kind, direction);
                for (const odd of [{ a: 1 }, [64], null, true, NaN, Infinity]) {
                    expect(spec(kind, direction, { [field]: odd }), `${kind} ${direction} ${field} ${String(odd)}`).toEqual(plain);
                }
                const digits = spec(kind, direction, { [field]: 64 });
                expect(digits, `${kind} ${direction} ${field} 64`).toEqual(spec(kind, direction, { [field]: '64' }));
                expect(digits.shapes.some(t => t.shape === 'text' && t.text === '64'), `${kind} ${direction} ${field} 64`).toBe(true);
                expect(Number.isFinite(digits.width) && Number.isFinite(digits.height)).toBe(true);
            }
        }
        // An empty text is still a text: a constant, an instance and a memory draw none, as before.
        for (const kind of ['constant', 'instance', 'memory'] as const) {
            expect(spec(kind, 'DOWN', { text: '' }).shapes.find(t => t.shape === 'text'), kind).toMatchObject({ text: '' });
        }
    });

    it('show an operator sign with its mark, from the middle zoom and close in', () => {
        const texts = spec('operator', 'DOWN', { glyph: '≫', mark: 'u' }).shapes.filter(s => s.shape === 'text');
        expect(texts.map(t => [t.text, t.level])).toEqual([['≫', 'name'], ['u', 'detail']]);
        // A unary operator: one input.
        const neg = FlowSymbols.spec({ symbol: 'operator', glyph: '−', mark: 'f' }, 1, 1, 'DOWN')!;
        expect(neg.pins.filter(p => p.of === 'operand')).toHaveLength(1);
    });

    it('draw no symbol for an unknown kind or for counts it cannot draw', () => {
        expect(FlowSymbols.spec({ symbol: 'no-such-kind' }, 2, 1, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'toString' }, 0, 0, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'mux' }, 1, 1, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'select' }, 2, 1, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'branch' }, 2, 3, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'end' }, 2, 1, 'DOWN')).toBeUndefined();
        expect(FlowSymbols.spec({ symbol: 'constant' }, 0, 1, 'DOWN')).toBeDefined();
    });
});
