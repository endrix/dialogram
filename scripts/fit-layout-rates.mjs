#!/usr/bin/env node
/**
 * Fit the rates of the layout estimate (`LAYOUT_RATES`,
 * packages/diagram-server/src/server/layout-cost.ts) to a measurement.
 *
 *     cd packages/diagram-server
 *     DIALOGRAM_MEASURE_LAYOUT=/tmp/rates.jsonl npx vitest run test/layout-rates.measure.test.ts
 *     node ../../scripts/fit-layout-rates.mjs /tmp/rates.jsonl
 *
 * For each preset and engine it fits
 *
 *     ms = cost * msPerSpanUnit + cost² * msPerSpanUnitSquared
 *        + nodes * msPerNode + nodes² * msPerNodeSquared
 *
 * by least squares on the relative error, so that a graph of thirty nodes
 * weighs as much as one of ten thousand: the estimate is asked whether a
 * layout takes a tenth of a second or a minute, at every size. A rate is never
 * negative. Of the fits that keep one to four of the terms, the one with the
 * smallest error wins, and a term that buys less than a tenth of the error is
 * left out. Lines under `--floor` milliseconds (default 20) are left out:
 * that is the cost of asking, not of laying out.
 *
 * The two rates a product may name besides are not fitted here: the one for the
 * cube of the nodes (`msPerNodeCubed`), and the price of the nodes without an
 * edge (`unconnected`). The generated networks show neither. A product that
 * names them measures flat views and wide passes of its own, and leaves the
 * flat ones out of what it gives this script.
 *
 * It prints the rates as the table of the source file, and for each fit the
 * lines the estimate misses by more than a factor of two.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const floorAt = args.indexOf('--floor');
const floor = floorAt >= 0 ? Number(args.splice(floorAt, 2)[1]) : 20;
if (args.length !== 1) {
    console.error('usage: fit-layout-rates.mjs <rates.jsonl> [--floor <ms>]');
    process.exit(2);
}
const lines = readFileSync(args[0], 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

const TERMS = ['msPerSpanUnit', 'msPerSpanUnitSquared', 'msPerNode', 'msPerNodeSquared'];
const termsOf = line => [line.cost, line.cost * line.cost, line.passNodes, line.passNodes * line.passNodes];

/** Solve a small linear system by Gauss-Jordan; undefined when it is singular. */
function solve(matrix, vector) {
    const n = vector.length;
    const a = matrix.map((row, i) => [...row, vector[i]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let row = col + 1; row < n; row++) {
            if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) {
                pivot = row;
            }
        }
        if (Math.abs(a[pivot][col]) < 1e-12) {
            return undefined;
        }
        [a[col], a[pivot]] = [a[pivot], a[col]];
        for (let row = 0; row < n; row++) {
            if (row !== col) {
                const factor = a[row][col] / a[col][col];
                for (let k = col; k <= n; k++) {
                    a[row][k] -= factor * a[col][k];
                }
            }
        }
    }
    return a.map((row, i) => row[n] / row[i]);
}

/** Least squares on the relative error over the terms of `kept`. */
function fit(samples, kept) {
    const rows = samples.map(({ terms, ms }) => kept.map(at => terms[at] / ms));
    const normal = kept.map((_, i) => kept.map((_, j) => rows.reduce((sum, row) => sum + row[i] * row[j], 0)));
    const rhs = kept.map((_, i) => rows.reduce((sum, row) => sum + row[i], 0));
    const solved = solve(normal, rhs);
    if (!solved || solved.some(rate => !(rate >= 0))) {
        return undefined;
    }
    const rates = TERMS.map(() => 0);
    kept.forEach((at, i) => (rates[at] = solved[i]));
    const error = samples.reduce((sum, { terms, ms }) => {
        const estimate = terms.reduce((total, term, at) => total + term * rates[at], 0);
        return sum + ((estimate - ms) / ms) ** 2;
    }, 0);
    return { rates, error: Math.sqrt(error / samples.length), terms: kept.length };
}

/** Every choice of terms: the subsets of their places, but the empty one. */
const SUBSETS = Array.from({ length: (1 << TERMS.length) - 1 }, (_, at) => TERMS.map((_, term) => term).filter(term => (at + 1) & (1 << term)));
const rounded = rate => (rate === 0 ? 0 : Number(rate.toPrecision(2)));

const table = {};
for (const preset of ['default', 'middle', 'fast', 'untangled']) {
    for (const [engine, field] of [['elkjs', 'elkjsMs'], ['elk-server', 'serverMs']]) {
        const samples = lines
            .filter(line => line.preset === preset && typeof line[field] === 'number' && line[field] >= floor)
            .map(line => ({ line, terms: termsOf(line), ms: line[field] }));
        if (samples.length < 4) {
            console.log(`# ${preset} ${engine}: ${samples.length} lines, not fitted`);
            continue;
        }
        const fits = SUBSETS.map(kept => fit(samples, kept)).filter(Boolean);
        // The fewest terms within a tenth of the best error.
        const best = Math.min(...fits.map(candidate => candidate.error));
        const chosen = fits.filter(candidate => candidate.error <= best * 1.1).sort((a, b) => a.terms - b.terms || a.error - b.error)[0];
        const rates = chosen.rates.map(rounded);
        (table[preset] ??= {})[engine] = rates;
        const estimateOf = terms => Math.round(terms.reduce((total, term, at) => total + term * rates[at], 0));
        const misses = samples.filter(({ terms, ms }) => estimateOf(terms) > ms * 2 || estimateOf(terms) * 2 < ms);
        console.log(`# ${preset} ${engine}: ${samples.length} lines, relative error ${chosen.error.toFixed(2)}, ${misses.length} off by more than a factor of two`);
        for (const { line, terms, ms } of misses) {
            console.log(`#   ${line.family} ${line.nodes} nodes ${line.edges} edges cost ${line.cost}: measured ${ms} ms, estimated ${estimateOf(terms)} ms`);
        }
    }
}
for (const [preset, engines] of Object.entries(table)) {
    console.log(`    ${preset}: {`);
    for (const [engine, rates] of Object.entries(engines)) {
        const fields = TERMS.map((name, at) => `${name}: ${rates[at]}`).join(', ');
        console.log(`        ${engine === 'elkjs' ? 'elkjs' : `'${engine}'`}: { ${fields} },`);
    }
    console.log('    },');
}
