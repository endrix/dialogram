/**
 * A flow symbol drawn (flow-symbol-views.ts): every kind in both directions as
 * a group with its family's class, its text tagged with the zoom it is drawn
 * from, and a stylesheet (flow-symbols.css) of theme colours only.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FlowSymbols, type FlowDirection } from '@dialogram/shared';
import { renderFlowSymbol } from '../src/flow-symbol-views';

/** What the test stub's `svg` returns (test/glsp-stub.ts). */
interface Drawn {
    tag: string;
    props: any;
    children: unknown[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '../src/flow-symbols.css'), 'utf8');

/** A count each kind draws, the least it takes but one result for a fork. */
function counts(kind: string): [number, number] {
    for (let ins = 0; ins < 6; ins++) {
        for (let outs = 0; outs < 6; outs++) {
            if (FlowSymbols.fits(kind as never, ins, outs)) {
                return [ins, outs];
            }
        }
    }
    throw new Error(kind);
}

describe('flow symbol views', () => {
    it('draw every kind in both directions as a group with its family', () => {
        for (const kind of FlowSymbols.KINDS) {
            for (const direction of ['DOWN', 'RIGHT'] as FlowDirection[]) {
                const [ins, outs] = counts(kind);
                // A share says how many operands its unit takes: one, for two operations.
                const spec = FlowSymbols.spec({ symbol: kind, glyph: '+', text: 'x', group: 1 }, ins, outs, direction)!;
                const g = renderFlowSymbol(spec) as unknown as Drawn;
                expect(g.tag).toBe('g');
                expect(g.props.class).toMatchObject({ 'flow-symbol': true, [`flow-${spec.family}`]: true, [`flow-kind-${kind}`]: true });
                const [hit, ...shapes] = g.children as Drawn[];
                expect(hit.props.class['flow-hit']).toBe(true);
                expect(hit.props.attrs).toMatchObject({ width: spec.width, height: spec.height });
                expect(shapes).toHaveLength(spec.shapes.length);
                for (const s of shapes.filter(n => n.tag === 'text')) {
                    const zoom = Object.keys(s.props.class).filter(c => c.startsWith('zoom-'));
                    expect(zoom, `${kind} ${direction}`).toHaveLength(1);
                }
            }
        }
    });

    it('size and anchor their text inline, where a product rule for text cannot reach', () => {
        const spec = FlowSymbols.spec({ symbol: 'branch' }, 2, 2, 'DOWN')!;
        const texts = ((renderFlowSymbol(spec) as unknown as Drawn).children as Drawn[]).filter(n => n.tag === 'text');
        expect(texts.length).toBeGreaterThan(0);
        for (const t of texts) {
            const size = t.props.attrs['font-size'];
            expect(t.props.style).toEqual({ fontSize: `${size}px`, textAnchor: t.props.attrs['text-anchor'], dominantBaseline: 'central' });
        }
    });

    it('colour with theme variables only', () => {
        const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
        expect(body).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        expect(body).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/i);
        for (const [, value] of body.matchAll(/(?:^|[;{\s])(?:fill|stroke|--flow-[a-z]+)\s*:\s*([^;]+);/g)) {
            expect(value.trim(), value).toMatch(/^(var\(|color-mix\(|none|transparent)/);
        }
    });

    it('tint the seven families from the theme chart colours', () => {
        const tinted = [...css.matchAll(/\.flow-symbol\.flow-([a-z]+) \{ --flow-body: color-mix\(in srgb, var\(--vscode-charts-([a-z]+)\)/g)]
            .map(m => `${m[1]} ${m[2]}`);
        // Speculation shares purple with the forks and the joins, which have no body to tint.
        expect(tinted).toEqual(['storage green', 'split purple', 'choice blue', 'branch yellow', 'memory red', 'constant orange', 'spec purple']);
    });
});
