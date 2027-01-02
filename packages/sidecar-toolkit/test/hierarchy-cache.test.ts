/**
 * One export of a workflow hierarchy per root, and every view read from it.
 *
 * Navigating a hierarchy in one editor asked the runtime for each view on its
 * own: a process per drill-down, each nested workflow elaborated standalone.
 * With a runtime that exports the whole hierarchy, the root is exported once
 * and kept while every file it came from is unchanged.
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { URI } from 'vscode-uri';
import { HierarchyCache, fileHash, findInstance, graphsOf, outlineOf, recordedUnitNodes, withRecordedUnits, type HierarchyEntry, type HierarchyExport } from '../src/server/hierarchy-cache';
import { hierarchyRootAt } from '@dialogram/shared';
import { CliGraphModelSource } from '../src/server/cli-graph-model-source';

const graph = (label: string) => ({ version: '1', graph: { id: `wf:${label}`, nodes: [{ id: label, label }], edges: [] } });

function tree(top: string, block: string): HierarchyEntry {
    return {
        path: [], workflowName: 'top', sourcePath: top, nodeCount: 2,
        children: [
            {
                path: ['b1'], workflowName: 'block', sourcePath: block, nodeId: 'node:root:b1', nodeCount: 1,
                graph: graph('b1-view'),
                children: [{ path: ['b1', 'leaf'], workflowName: 'leaf', sourcePath: block, graph: graph('leaf-view'), children: [] }]
            },
            { path: ['b2'], workflowName: 'block', sourcePath: block, error: 'ValueError: no', children: [] }
        ]
    };
}

describe('the hierarchy tree', () => {
    const root = tree('/w/top.py', '/w/block.py');

    it('finds an instance by its path of instance names', () => {
        expect(findInstance(root, ['b1', 'leaf'])?.workflowName).toBe('leaf');
        expect(findInstance(root, [])).toBe(root);
        expect(findInstance(root, ['b9'])).toBeUndefined();
    });

    it('outlines it without its graphs, files as URIs', () => {
        const outline = outlineOf(root);
        expect(JSON.stringify(outline)).not.toContain('b1-view');
        expect(outline.children[0]).toMatchObject({ path: ['b1'], nodeId: 'node:root:b1', sourceUri: URI.file('/w/block.py').toString() });
        expect(outline.children[1].error).toBe('ValueError: no');
    });

    it('gives every instance\'s graph, root first, the export\'s own documents, once per export', () => {
        const exported = { ...graph('top-view'), hierarchy: tree('/w/top.py', '/w/block.py') };
        const graphs = graphsOf(exported);
        // b2 did not elaborate: it has no graph to give.
        expect(graphs.map(g => g.path)).toEqual([[], ['b1'], ['b1', 'leaf']]);
        expect((graphs[0].document.graph as any).id).toBe('wf:top-view');
        expect(graphs[0].document).not.toHaveProperty('hierarchy');
        expect(graphs[1]).toMatchObject({ workflowName: 'block', sourceUri: URI.file('/w/block.py').toString() });
        expect(graphs[1].document).toBe(exported.hierarchy.children[0].graph);
        expect(graphsOf(exported)).toBe(graphs);
    });
});

describe('the cache', () => {
    function cacheWith(hashes: Record<string, string>) {
        let runs = 0;
        const cache = new HierarchyCache(
            async () => {
                runs += 1;
                return JSON.stringify({ ...graph('top-view'), hierarchy: tree('/w/top.py', '/w/block.py') });
            },
            async file => hashes[file]
        );
        return { cache, runs: () => runs };
    }

    it('exports a root once while its files are unchanged', async () => {
        const { cache, runs } = cacheWith({ '/w/top.py': 'a', '/w/block.py': 'b' });

        await cache.get('/w/top.py', 'top', '/w');
        await cache.get('/w/top.py', 'top', '/w');

        expect(runs()).toBe(1);
    });

    it('exports it again when a nested workflow’s file changes', async () => {
        const hashes = { '/w/top.py': 'a', '/w/block.py': 'b' };
        const { cache, runs } = cacheWith(hashes);

        await cache.get('/w/top.py', 'top', '/w');
        hashes['/w/block.py'] = 'b2';
        await cache.get('/w/top.py', 'top', '/w');

        expect(runs()).toBe(2);
    });

    it('exports it again when the file of a class a workflow imports changes', async () => {
        // `Text` is declared in lib/text.py, none of the hierarchy's workflow
        // files: a port added to it has to be drawn too.
        const hashes: Record<string, string> = { '/w/top.py': 'a', '/w/block.py': 'b', '/w/lib/text.py': 't' };
        let runs = 0;
        const cache = new HierarchyCache(async () => {
            runs += 1;
            const doc = graph('top-view');
            (doc.graph.nodes[0] as any).metadata = { referencedSource: { file: '/w/lib/text.py', line: 5 } };
            return JSON.stringify({ ...doc, hierarchy: tree('/w/top.py', '/w/block.py') });
        }, async file => hashes[file]);

        await cache.get('/w/top.py', 'top', '/w');
        await cache.get('/w/top.py', 'top', '/w');
        expect(runs).toBe(1);
        hashes['/w/lib/text.py'] = 't2';
        await cache.get('/w/top.py', 'top', '/w');
        expect(runs).toBe(2);
    });

    it('exports it again from another folder, and runs each export from the folder it is asked for', async () => {
        const folders: string[] = [];
        const cache = new HierarchyCache(
            async (_file, _workflow, cwd) => {
                folders.push(cwd);
                return JSON.stringify({ ...graph('top-view'), hierarchy: tree('/w/top.py', '/w/block.py') });
            },
            async () => 'a'
        );

        await cache.get('/w/top.py', 'top', '/w/flows');
        await cache.get('/w/top.py', 'top', '/w/flows');
        // A workspace folder opened since moved the run root.
        await cache.get('/w/top.py', 'top', '/w');

        expect(folders).toEqual(['/w/flows', '/w']);
    });

    it('exports it again with other variables, and runs each export with the ones it is asked for', async () => {
        const given: Array<Record<string, string>> = [];
        const cache = new HierarchyCache(
            async (_file, _workflow, _cwd, variables) => {
                given.push(variables);
                return JSON.stringify({ ...graph('top-view'), hierarchy: tree('/w/top.py', '/w/block.py') });
            },
            async () => 'a'
        );

        await cache.get('/w/top.py', 'top', '/w', { X_ROOTS: '/a' });
        await cache.get('/w/top.py', 'top', '/w', { X_ROOTS: '/a' });
        // The folder setting changed: another export, not the one kept.
        await cache.get('/w/top.py', 'top', '/w', { X_ROOTS: '/b' });
        await cache.get('/w/top.py', 'top', '/w');

        expect(given).toEqual([{ X_ROOTS: '/a' }, { X_ROOTS: '/b' }, {}]);
    });

    it('returns nothing for an export that failed or is not one', async () => {
        expect(await new HierarchyCache(async () => undefined).get('/w/top.py', 'top', '/w')).toBeUndefined();
        expect(await new HierarchyCache(async () => '{"graph": {}}').get('/w/top.py', 'top', '/w')).toBeUndefined();
    });
});

describe('an export asked for twice at once', () => {
    it('is run once, both askers getting its answer', async () => {
        let runs = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const cache = new HierarchyCache(async () => {
            runs++;
            await gate;
            return JSON.stringify({ ...graph('top-view'), hierarchy: { path: [], workflowName: 'top', children: [] } });
        }, async () => 'same');

        const both = Promise.all([cache.get('/w/top.py', 'top', '/w'), cache.get('/w/top.py', 'top', '/w')]);
        release();
        const [a, b] = await both;

        expect(runs).toBe(1);
        expect(a).toBe(b);
    });
});

describe('a file written while the export runs', () => {
    /** A cache over made-up files; each export says the texts it read, and `during` is what happens before it is given. */
    function cacheOver(files: Record<string, string>, during: (run: number) => unknown, said: (run: number) => object = () => ({})) {
        let runs = 0;
        const cache = new HierarchyCache(async () => {
            const run = ++runs;
            const read = JSON.stringify(files);
            await during(run);
            const exported = { ...graph(read), hierarchy: tree('/w/top.py', '/w/block.py') };
            return JSON.stringify({ ...exported, ...said(run) });
        }, async file => files[file]);
        const drawn = async () => ((await cache.get('/w/top.py', 'top', '/w'))!.graph as any).id as string;
        return { drawn, runs: () => runs };
    }

    it('is exported again, and the export of the text before is never the one kept', async () => {
        const files: Record<string, string> = { '/w/top.py': 'a', '/w/block.py': 'b' };
        const { drawn, runs } = cacheOver(files, run => { if (run === 1) { files['/w/top.py'] = 'a2'; } });

        expect(await drawn()).toContain('"a2"');
        expect(await drawn()).toContain('"a2"');
        expect(runs()).toBe(2);
    });

    it('does not answer a load asked after the write, though the file is written all the time', async () => {
        const files: Record<string, string> = { '/w/top.py': '0', '/w/block.py': 'b' };
        let late: Promise<string> | undefined;
        let written = 0;
        const cache = cacheOver(files, run => {
            if (run > 3) {
                return;
            }
            files['/w/top.py'] = String(++written);
            // Asked once the write of the last export the first load waits for is done.
            if (run === 3) {
                late = cache.drawn();
            }
        });

        // Three exports, each of a text older than the file's: the last is shown, and not kept.
        expect(await cache.drawn()).toContain('"2"');
        expect(await late).toContain('"3"');
        expect(cache.runs()).toBe(4);
        expect(await cache.drawn()).toContain('"3"');
        expect(cache.runs()).toBe(4);
    });

    it('is one whose two versions the export says, though it reads the same before and after', async () => {
        const files: Record<string, string> = { '/w/top.py': 'a', '/w/block.py': 'b' };
        const said = (version: string) => ({ ...graph('x').graph, meta: { sourceRevisions: { '/w/block.py': version } } });
        const { drawn, runs } = cacheOver(files, () => undefined, run => {
            const hierarchy = tree('/w/top.py', '/w/block.py');
            hierarchy.children[0].graph = { version: '1', graph: said(run === 1 ? 'older' : 'newer') };
            return { graph: said('newer'), hierarchy };
        });

        await drawn();
        expect(runs()).toBe(2);
        await drawn();
        expect(runs()).toBe(2);
    });

    it('is asked for again where the export failed on it, and where it learns of the file from the export alone', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'written-meanwhile-'));
        try {
            const top = path.join(dir, 'top.py');
            const block = path.join(dir, 'block.py');
            await fs.writeFile(top, 'top');
            await fs.writeFile(block, 'older');
            let runs = 0;
            const cache = new HierarchyCache(async () => {
                runs += 1;
                if (runs === 1) {
                    await fs.writeFile(top, 'top, whole');
                    return undefined;
                }
                const read = await fs.readFile(block, 'utf8');
                if (runs === 2) {
                    await fs.writeFile(block, 'newer');
                    const later = new Date(Date.now() + 5000);
                    await fs.utimes(block, later, later);
                }
                return JSON.stringify({ ...graph(read), hierarchy: tree(top, block) });
            });

            expect(((await cache.get(top, 'top', dir))!.graph as any).id).toBe('wf:newer');
            expect(runs).toBe(3);
        } finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
});

describe('the hash of a large file', () => {
    // A process that may read any file cannot make one unreadable.
    it.skipIf(process.getuid?.() === 0)('is not remembered as missing after one read that failed', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-hash-'));
        try {
            // Large enough for its hash to be kept while it stays as it was (file-memo.ts).
            const file = path.join(dir, 'netlist.v');
            await fs.writeFile(file, 'a'.repeat(1024 * 1024));
            await fs.chmod(file, 0o000);
            expect(await fileHash(file)).toBeUndefined();
            // Readable again, its size, time and inode as they were: it is hashed, and the hash then kept.
            await fs.chmod(file, 0o644);
            const hash = await fileHash(file);
            expect(hash).toMatch(/^[0-9a-f]{64}$/);
            expect(await fileHash(file)).toBe(hash);
        } finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
});

describe('a view read from the hierarchy', () => {
    async function source() {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hierarchy-view-'));
        const top = path.join(dir, 'top.py');
        const block = path.join(dir, 'block.py');
        await fs.writeFile(top, '@workflow\ndef top():\n    pass\n');
        await fs.writeFile(block, '@workflow\ndef block():\n    pass\n');
        let exports = 0;
        const fallback: any = {
            analysis: { pickDefaultWorkflowName: () => 'top' },
            attachDiagnostics: (doc: unknown) => doc
        };
        const cfg: any = {
            cliCommandDefault: 'runtime',
            cliGraphArgs: () => ['plan'],
            cliHierarchyArgs: (file: string, wf: string) => ['plan', file, '--workflow', wf, '--hierarchy']
        };
        const src: any = new CliGraphModelSource(cfg, fallback);
        src.exportHierarchy = async () => {
            exports += 1;
            return JSON.stringify({ ...graph('top-view'), hierarchy: tree(top, block) });
        };
        const trail = (...crumbs: object[]) => JSON.stringify(crumbs);
        return { src, top, block, trail, exports: () => exports };
    }

    it('serves the root and a nested view from one export, with the outline', async () => {
        const { src, top, block, trail, exports } = await source();
        const topUri = URI.file(top).toString();
        const blockUri = URI.file(block).toString();

        const rootDoc = await src.getGraph(topUri, { requestOptions: { networkName: 'top' } });
        const nestedDoc = await src.getGraph(blockUri, {
            requestOptions: {
                networkName: 'block',
                'wf:navTrail': trail(
                    { sourceUri: topUri, workflowName: 'top' },
                    { sourceUri: blockUri, workflowName: 'block', workflowInstanceName: 'b1' }
                )
            }
        });

        expect(rootDoc.graph.id).toBe('wf:top-view');
        expect(rootDoc.hierarchy.children.map((c: any) => c.path)).toEqual([['b1'], ['b2']]);
        expect(nestedDoc.graph.id).toBe('wf:b1-view');
        expect(nestedDoc.hierarchy.workflowName).toBe('top');
        // Both views carry the hierarchy's graphs, for a list of nodes across it.
        expect(rootDoc.hierarchyGraphs.map((g: any) => g.path)).toEqual([[], ['b1'], ['b1', 'leaf']]);
        expect(nestedDoc.hierarchyGraphs).toBe(rootDoc.hierarchyGraphs);
        expect(exports()).toBe(1);
    });

    it('plans again, with no hierarchy, when the file of a class a workflow imports changes', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-cache-'));
        const top = path.join(dir, 'top.py');
        const text = path.join(dir, 'text.py');
        const runs = path.join(dir, 'runs');
        await fs.writeFile(top, '@workflow\ndef top():\n    t = Text()\n');
        await fs.writeFile(text, 'class Text:\n    pass\n');
        const plan = path.join(dir, 'plan.cjs');
        const doc = { version: '1', graph: { id: 'wf:top', nodes: [{ id: 't', label: 't', metadata: { referencedSource: { file: text, line: 1 } } }], edges: [] } };
        await fs.writeFile(plan, `require('fs').appendFileSync(${JSON.stringify(runs)}, 'x'); process.stdout.write(${JSON.stringify(JSON.stringify(doc))});`);
        const fallback: any = { analysis: { pickDefaultWorkflowName: () => 'top' }, attachDiagnostics: (d: unknown) => d };
        const src: any = new CliGraphModelSource({ cliCommandDefault: 'runtime', cliGraphArgs: () => [] } as any, fallback);
        src.getCliInvocation = () => ({ cmd: process.execPath, argsPrefix: [plan] });
        const planned = async () => (await fs.readFile(runs, 'utf8')).length;
        const topUri = URI.file(top).toString();

        await src.getGraph(topUri, { requestOptions: { networkName: 'top' } });
        await src.getGraph(topUri, { requestOptions: { networkName: 'top' } });
        expect(await planned()).toBe(1);
        await fs.writeFile(text, 'class Text:\n    Extra = Port[str](direction="in")\n');
        await src.getGraph(topUri, { requestOptions: { networkName: 'top' } });
        expect(await planned()).toBe(2);
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('plans again where a file of the plan is written meanwhile, and keeps the plan under the text it is of', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-meanwhile-'));
        const top = path.join(dir, 'top.py');
        const runs = path.join(dir, 'runs');
        const next = path.join(dir, 'next');
        await fs.writeFile(top, 'older');
        await fs.writeFile(next, 'newer');
        // It reads its file, and then finds `next` to be written over it.
        const plan = path.join(dir, 'plan.cjs');
        await fs.writeFile(plan, `
            const fs = require('fs');
            const [top, runs, next] = ${JSON.stringify([top, runs, next])};
            fs.appendFileSync(runs, 'x');
            const read = fs.readFileSync(top, 'utf8');
            if (fs.existsSync(next)) { fs.renameSync(next, top); }
            process.stdout.write(JSON.stringify({ version: '1', graph: { id: read, nodes: [], edges: [] } }));
        `);
        const fallback: any = { analysis: { pickDefaultWorkflowName: () => 'top' }, attachDiagnostics: (d: unknown) => d };
        const src: any = new CliGraphModelSource({ cliCommandDefault: 'runtime', cliGraphArgs: () => [] } as any, fallback);
        src.getCliInvocation = () => ({ cmd: process.execPath, argsPrefix: [plan] });
        const drawn = async () => (await src.getGraph(URI.file(top).toString(), { requestOptions: { networkName: 'top' } })).graph.id;

        expect(await drawn()).toBe('newer');
        expect(await drawn()).toBe('newer');
        expect((await fs.readFile(runs, 'utf8')).length).toBe(2);
        // The file as it was before the write: nothing is kept for it that is of the other text.
        await fs.writeFile(top, 'older');
        expect(await drawn()).toBe('older');
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('leaves an instance that did not elaborate to a plan of its own', async () => {
        const { src, top, block, trail } = await source();
        const viewFromHierarchy = src.viewFromHierarchy.bind(src);

        const doc = await viewFromHierarchy(URI.file(block).toString(), block, 'block', {
            'wf:navTrail': trail(
                { sourceUri: URI.file(top).toString(), workflowName: 'top' },
                { sourceUri: URI.file(block).toString(), workflowName: 'block', workflowInstanceName: 'b2' }
            )
        }, path.dirname(block));

        expect(doc).toBeUndefined();
    });

    it('draws the root, its trail cut to its first crumb, for a nested view the root no longer has, and says so once', async () => {
        const { src, top, trail } = await source();
        const topUri = URI.file(top).toString();
        const root = { sourceUri: topUri, workflowName: 'top' };
        // `gone`, nested as `g` in the file shown, removed from it since the view was asked.
        const doc = await src.getGraph(topUri, {
            requestOptions: { networkName: 'gone', 'wf:navTrail': trail(root, { sourceUri: topUri, workflowName: 'gone', workflowInstanceName: 'g' }), 'wf:runId': 'r1' }
        });
        expect(doc.graph.id).toBe('wf:top-view');
        // A notice, not an error: which view is gone, from which file, and that the top is shown.
        expect(doc.errors).toEqual([
            { message: `The view g is no longer in ${path.basename(top)}: its top view, top, is shown.`, severity: 'info', code: 'view_gone' }
        ]);
        expect(doc.hierarchy.workflowName).toBe('top');
        expect(doc.goneTo).toBeUndefined();
        expect(doc.resolvedOptions).toEqual({ networkName: 'top', 'wf:navTrail': trail(root), 'wf:runId': 'r1' });
    });

    it('does not say gone an instance under one that failed, nor a view of another file than the root\'s', async () => {
        const { src, top, block, trail } = await source();
        const viewFromHierarchy = src.viewFromHierarchy.bind(src);
        const topUri = URI.file(top).toString();
        const blockUri = URI.file(block).toString();
        // Under `b2`, whose elaboration failed: what it holds is not known.
        expect(await viewFromHierarchy(topUri, top, 'leaf', {
            'wf:navTrail': trail(
                { sourceUri: topUri, workflowName: 'top' },
                { sourceUri: blockUri, workflowName: 'block', workflowInstanceName: 'b2' },
                { sourceUri: topUri, workflowName: 'leaf', workflowInstanceName: 'x' }
            )
        }, path.dirname(top))).toBeUndefined();
        // The editor shows `block.py`: the root's view is not this editor's to draw.
        expect(await viewFromHierarchy(blockUri, block, 'gone', {
            'wf:navTrail': trail({ sourceUri: topUri, workflowName: 'top' }, { sourceUri: blockUri, workflowName: 'gone', workflowInstanceName: 'g' })
        }, path.dirname(block))).toBeUndefined();
    });

    it('does not say gone an instance under an entry the export cut short', async () => {
        const { src, top, block, trail } = await source();
        src.exportHierarchy = async () => {
            const hierarchy = tree(top, block);
            hierarchy.children[0] = { ...hierarchy.children[0], truncated: true };
            return JSON.stringify({ ...graph('top-view'), hierarchy });
        };
        const topUri = URI.file(top).toString();
        // Under `b1`, cut short: `x` may be there.
        const doc = await src.viewFromHierarchy(topUri, top, 'leaf', {
            'wf:navTrail': trail(
                { sourceUri: topUri, workflowName: 'top' },
                { sourceUri: URI.file(block).toString(), workflowName: 'block', workflowInstanceName: 'b1' },
                { sourceUri: topUri, workflowName: 'leaf', workflowInstanceName: 'x' }
            )
        }, path.dirname(top));
        expect(doc).toBeUndefined();
    });

    it('leaves unsaved text being previewed to a plan of its own', async () => {
        const { src, top } = await source();
        const doc = await src.viewFromHierarchy(URI.file(top).toString(), top, 'top', { content: 'unsaved' }, path.dirname(top));
        expect(doc).toBeUndefined();
    });

    it('reads text that is the file\'s own (an edit the diagram wrote, which the editor then shows) from the hierarchy, with the outline', async () => {
        const { src, top, block, trail } = await source();
        const topUri = URI.file(top).toString();
        const blockUri = URI.file(block).toString();
        // The editor's text after an edit written to the file: the file's, byte for byte.
        const written = await fs.readFile(top, 'utf8');
        const rootDoc = await src.getGraph(topUri, { requestOptions: { networkName: 'top', content: written } });
        expect(rootDoc.graph.id).toBe('wf:top-view');
        expect(rootDoc.hierarchy.children.map((c: any) => c.path)).toEqual([['b1'], ['b2']]);
        // A nested view's own file, previewed in the editor of the file above it.
        const nestedDoc = await src.viewFromHierarchy(blockUri, block, 'block', {
            content: await fs.readFile(block, 'utf8'),
            'wf:navTrail': trail(
                { sourceUri: topUri, workflowName: 'top' },
                { sourceUri: blockUri, workflowName: 'block', workflowInstanceName: 'b1' }
            )
        }, path.dirname(block));
        expect(nestedDoc.graph.id).toBe('wf:b1-view');
        expect(nestedDoc.hierarchy.workflowName).toBe('top');
        // One character more than the file is unsaved text: no hierarchy.
        expect(await src.viewFromHierarchy(topUri, top, 'top', { content: `${written} ` }, path.dirname(top))).toBeUndefined();
        // A file with a byte order mark, which the editor's text leaves out.
        await fs.writeFile(top, `\uFEFF${written}`);
        expect((await src.viewFromHierarchy(topUri, top, 'top', { content: written }, path.dirname(top))).graph.id).toBe('wf:top-view');
        // A file that cannot be read is no file's text.
        expect(await src.viewFromHierarchy(URI.file(`${top}.gone`).toString(), `${top}.gone`, 'top', { content: written }, path.dirname(top))).toBeUndefined();
    });
});

/**
 * A unit answered by a past run (`c = inst(instance="wf-out/r1")`) runs
 * nothing with its parent, so the parent's export has nothing under it. A
 * workflow made by a factory inside it (`f = flow(design="d")()`) planned on
 * its own has no `design`; elaborated as the run did, from `inst` as a root,
 * it has.
 */
describe('a view under a unit answered by a past run', () => {
    const dirs: string[] = [];
    afterEach(async () => {
        await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
    });

    async function source() {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorded-hierarchy-'));
        dirs.push(dir);
        const files = { top: path.join(dir, 'top.py'), inst: path.join(dir, 'inst.py'), flow: path.join(dir, 'flow.py') };
        for (const [name, file] of Object.entries(files)) {
            await fs.writeFile(file, `@workflow\ndef ${name}():\n    pass\n`);
        }
        const exported: Record<string, HierarchyEntry> = {
            top: { path: [], workflowName: 'top', sourcePath: files.top, children: [] },
            inst: {
                path: [], workflowName: 'inst', sourcePath: files.inst,
                children: [{ path: ['f'], workflowName: 'flow', sourcePath: files.flow, graph: graph('f-view'), children: [] }]
            }
        };
        const asked: string[] = [];
        const fallback: any = { analysis: { pickDefaultWorkflowName: () => 'top' }, attachDiagnostics: (doc: unknown) => doc };
        const cfg: any = {
            cliCommandDefault: 'runtime',
            cliGraphArgs: () => ['plan'],
            cliHierarchyArgs: (file: string, wf: string) => ['plan', file, '--workflow', wf, '--hierarchy'],
            listsNodes: true
        };
        const src: any = new CliGraphModelSource(cfg, fallback);
        // `top` nests `c = inst(instance="wf-out/r1")`; its export has nothing under `c`.
        const unitNode = {
            id: 'node:c', kind: 'workflow', label: 'c', type: 'inst',
            meta: { workflowInstance: { run: 'wf-out/r1' }, referencedSource: { file: files.inst } }
        };
        const documentOf = (workflow: string) => workflow === 'top'
            ? { version: '1', graph: { id: 'wf:top-view', nodes: [unitNode], edges: [] } }
            : graph(`${workflow}-view`);
        src.exportHierarchy = async (_file: string, workflow: string) => {
            asked.push(workflow);
            return exported[workflow] ? JSON.stringify({ ...documentOf(workflow), hierarchy: exported[workflow] }) : undefined;
        };
        const uri = (file: string) => URI.file(file).toString();
        const toInst = [
            { sourceUri: uri(files.top), workflowName: 'top' },
            { sourceUri: uri(files.inst), workflowName: 'inst', workflowInstanceName: 'c', recordedRun: 'wf-out/r1' }
        ];
        const toFlow = [...toInst, { sourceUri: uri(files.flow), workflowName: 'flow', workflowInstanceName: 'f' }];
        return { src, files, uri, toInst, toFlow, asked };
    }

    it('keeps the person\'s view below a unit a past run answered, where the unit has no such instance', async () => {
        const { src, files, uri, toInst } = await source();
        // `g` is not under the unit's export: no root's view is drawn in its place.
        const below = [...toInst, { sourceUri: uri(files.inst), workflowName: 'gone', workflowInstanceName: 'g' }];
        const doc = await src.viewFromHierarchy(uri(files.inst), files.inst, 'gone', { 'wf:navTrail': JSON.stringify(below) }, path.dirname(files.inst));
        expect(doc).toBeUndefined();
    });

    it('reads the unit and the views under it from the hierarchy rooted at the unit', async () => {
        const { src, files, uri, toInst, toFlow, asked } = await source();

        const instDoc = await src.getGraph(uri(files.inst), { requestOptions: { networkName: 'inst', 'wf:navTrail': JSON.stringify(toInst) } });
        const flowDoc = await src.getGraph(uri(files.flow), { requestOptions: { networkName: 'flow', 'wf:navTrail': JSON.stringify(toFlow) } });

        expect(instDoc.graph.id).toBe('wf:inst-view');
        expect(flowDoc.graph.id).toBe('wf:f-view');
        expect([...asked].sort()).toEqual(['inst', 'top']);
    });

    it('keeps the outline of the trail root, whose paths the trail has, and its graphs with the unit\'s grafted', async () => {
        const { src, files, uri, toFlow } = await source();

        const flowDoc = await src.getGraph(uri(files.flow), { requestOptions: { networkName: 'flow', 'wf:navTrail': JSON.stringify(toFlow) } });

        expect(flowDoc.hierarchy.workflowName).toBe('top');
        // The list of nodes is the trail root's wherever the view is; the unit's part is its run's.
        expect(flowDoc.hierarchyGraphs.map((g: any) => [g.path.join('/'), g.recordedRun])).toEqual([
            ['', undefined],
            ['c', 'wf-out/r1'],
            ['c/f', undefined]
        ]);
    });

    it('grafts the unit under it at the parent too, from the export a view in it is read from', async () => {
        const { src, files, uri, asked } = await source();

        const topDoc = await src.getGraph(uri(files.top), { requestOptions: { networkName: 'top' } });

        expect(topDoc.graph.id).toBe('wf:top-view');
        expect(topDoc.hierarchyGraphs.map((g: any) => g.path.join('/'))).toEqual(['', 'c', 'c/f']);
        expect(topDoc.hierarchyGraphs[2].document.graph.id).toBe('wf:f-view');
        expect([...asked].sort()).toEqual(['inst', 'top']);
    });

    it('grafts nothing, and exports no unit, for a product that lists no nodes', async () => {
        const { src, files, uri, asked } = await source();
        src.cfg.listsNodes = false;

        const topDoc = await src.getGraph(uri(files.top), { requestOptions: { networkName: 'top' } });

        expect(topDoc.hierarchyGraphs.map((g: any) => g.path.join('/'))).toEqual(['']);
        expect(asked).toEqual(['top']);
    });

    it('grafts once while every export stays as it was, and again when one changes', async () => {
        const { src, files, uri } = await source();

        const first = await src.getGraph(uri(files.top), { requestOptions: { networkName: 'top' } });
        const again = await src.getGraph(uri(files.top), { requestOptions: { networkName: 'top' } });
        await fs.writeFile(files.flow, '@workflow\ndef flow():\n    return 1\n');
        const changed = await src.getGraph(uri(files.top), { requestOptions: { networkName: 'top' } });

        expect(again.hierarchyGraphs).toBe(first.hierarchyGraphs);
        expect(changed.hierarchyGraphs).not.toBe(first.hierarchyGraphs);
        expect(changed.hierarchyGraphs.map((g: any) => g.path.join('/'))).toEqual(['', 'c', 'c/f']);
    });

    it('draws the view without an outline when the trail root does not export', async () => {
        const { src, files, uri, toFlow } = await source();
        const exportHierarchy = src.exportHierarchy;
        src.exportHierarchy = async (file: string, workflow: string) => (workflow === 'top' ? undefined : exportHierarchy(file, workflow));

        const flowDoc = await src.getGraph(uri(files.flow), { requestOptions: { networkName: 'flow', 'wf:navTrail': JSON.stringify(toFlow) } });

        expect(flowDoc.graph.id).toBe('wf:f-view');
        expect(flowDoc.hierarchy).toBeUndefined();
    });

    it('reads a view through a unit with no past run from the trail root, as before', async () => {
        const { src, files, uri, toFlow, asked } = await source();
        const { recordedRun: _run, ...live } = toFlow[1] as { recordedRun?: string };

        const flowDoc = await src.viewFromHierarchy(uri(files.flow), files.flow, 'flow', {
            'wf:navTrail': JSON.stringify([toFlow[0], live, toFlow[2]])
        }, path.dirname(files.flow));

        // The trail root's export has nothing under `c`: a plan of its own.
        expect(flowDoc).toBeUndefined();
        expect(asked).toEqual(['top']);
    });

    it('takes the deepest unit answered by a past run, and none on the root crumb', () => {
        expect(hierarchyRootAt([{}, { recordedRun: 'a' }, {}, { recordedRun: ' b ' }, {}])).toBe(3);
        expect(hierarchyRootAt([{ recordedRun: 'a' }, {}, { recordedRun: '  ' }])).toBe(0);
        expect(hierarchyRootAt([])).toBe(0);
    });
});

describe('the units answered by a past run, grafted into a hierarchy\'s graphs', () => {
    const unitNode = (label: string, type: string, file: string, run?: string) => ({
        id: `node:${label}`, kind: 'workflow', label, type,
        meta: { ...(run ? { workflowInstance: { run } } : {}), referencedSource: { file } }
    });
    const exportOf = (nodes: unknown[], children: HierarchyEntry[] = []): HierarchyExport => ({
        version: '1',
        graph: { id: 'g', nodes, edges: [] },
        hierarchy: { path: [], workflowName: 'w', sourcePath: '/w/w.py', children }
    });

    it('reads a unit from a node that names a run and its workflow\'s file, and nothing else', () => {
        const doc = {
            graph: {
                nodes: [
                    unitNode('c', 'counted', '/w/child.py', 'wf-out/r1'),
                    unitNode('live', 'counted', '/w/child.py'),
                    { ...unitNode('t', 'Task', '/w/t.py', 'wf-out/r2'), kind: 'task' },
                    unitNode('rel', 'counted', 'child.py', 'wf-out/r3')
                ]
            }
        };
        expect(recordedUnitNodes(doc)).toEqual([{ name: 'c', workflow: 'counted', file: '/w/child.py', run: 'wf-out/r1' }]);
        expect(recordedUnitNodes(undefined)).toEqual([]);
    });

    it('grafts what a unit\'s workflow elaborated under it, one inside another too, each root marked with its run', async () => {
        const exports: Record<string, HierarchyExport> = {
            mid: exportOf([unitNode('deep', 'leaf', '/w/leaf.py', '../runs/r2')], [
                { path: ['x'], workflowName: 'x', sourcePath: '/w/x.py', graph: graph('x-view'), children: [] }
            ]),
            leaf: exportOf([])
        };
        const graphs = graphsOf(exportOf([unitNode('m', 'mid', '/w/mid.py', 'wf-out/r1')]));

        const grafted = await withRecordedUnits(graphs, async unit => exports[unit.workflow]);

        expect(grafted.map(g => [g.path.join('/'), g.recordedRun])).toEqual([
            ['', undefined],
            ['m', 'wf-out/r1'],
            ['m/x', undefined],
            ['m/deep', '../runs/r2']
        ]);
    });

    it('leaves a unit the export already has, one that does not export, and a workflow already on the way', async () => {
        const looping = exportOf([unitNode('again', 'loop', '/w/loop.py', 'wf-out/r9')]);
        const asked: string[] = [];
        const graphs = graphsOf(exportOf(
            [unitNode('had', 'mid', '/w/mid.py', 'wf-out/r1'), unitNode('gone', 'gone', '/w/gone.py', 'wf-out/r2'), unitNode('l', 'loop', '/w/loop.py', 'wf-out/r3')],
            [{ path: ['had'], workflowName: 'mid', sourcePath: '/w/mid.py', graph: graph('had-view'), children: [] }]
        ));

        const grafted = await withRecordedUnits(graphs, async unit => {
            asked.push(unit.workflow);
            return unit.workflow === 'loop' ? looping : undefined;
        });

        // The unit the export already elaborated is marked with its run, not exported again.
        expect(grafted.map(g => [g.path.join('/'), g.recordedRun])).toEqual([['', undefined], ['had', 'wf-out/r1'], ['l', 'wf-out/r3']]);
        expect(asked.sort()).toEqual(['gone', 'loop']);
    });
});
