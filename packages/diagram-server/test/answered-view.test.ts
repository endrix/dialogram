/**
 * A view the producer answered with, not asked for: a file that holds one
 * unit's view and nothing else is answered with that view, and the document
 * says so (`meta.view`). The view is then the one shown, as if asked: the
 * root says it, its layout is kept under the view's key, and an edit made in
 * it names it. A view the request names is never replaced.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { URI } from 'vscode-uri';
import type { GModelElement } from '@eclipse-glsp/server';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { VIEW_ARG, withAnsweredView } from '../src/server/graph-load-request-options';
import { WorkflowSourceModelStorage } from '../src/server/source-model-storage';

const doc = (view?: string) => ({
    version: '1',
    graph: {
        id: 'wf:Counter',
        nodes: [{ id: 'state:idle', kind: 'state', label: 'idle', scope: 'root', ports: [] }],
        edges: [],
        ...(view ? { meta: { view } } : {})
    }
});

describe('the view a request is shown as', () => {
    it('is the one the answer says it drew, when the request names none', () => {
        expect(withAnsweredView({ sourceUri: 'file:///w/counter.py' }, doc('actor'))).toEqual({ sourceUri: 'file:///w/counter.py', [VIEW_ARG]: 'actor' });
    });

    it('is the one the request names, whatever the answer says', () => {
        const asked = { networkName: 'Counter', [VIEW_ARG]: 'other' };
        expect(withAnsweredView(asked, doc('actor'))).toBe(asked);
    });

    it('is the structure for an answer that names no view', () => {
        const asked = { networkName: 'top' };
        expect(withAnsweredView(asked, doc())).toBe(asked);
        expect(withAnsweredView(asked, doc('  '))).toBe(asked);
        expect(withAnsweredView(asked, undefined)).toBe(asked);
    });
});

/** Load `document` as a request with `opts`; the root built and the layout keys asked. */
async function load(document: unknown, opts: Record<string, unknown>): Promise<{ root?: any; layoutKeys: string[]; askedAgain?: Record<string, unknown> }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'answered-view-'));
    const file = path.join(dir, 'counter.py');
    await fs.writeFile(file, '# counter\n');
    const uri = URI.file(file).toString();
    const state = new Map<string, unknown>();
    const layoutKeys: string[] = [];
    let root: GModelElement | undefined;
    const storage: any = new (WorkflowSourceModelStorage as any)();
    storage.storageOptions = { settingsNamespace: 'wf', operationPrefix: 'wf' };
    storage.ensureModelSource = () => undefined;
    // The callers' refresh, which loads the file again with the options it is given.
    let askedAgain: Record<string, unknown> | undefined;
    storage.scheduleDeferredCallerDiscovery = (...args: unknown[]) => { askedAgain = args[4] as Record<string, unknown>; };
    storage.modelState = {
        root: undefined,
        set: (k: string, v: unknown) => state.set(k, v),
        get: (k: string) => state.get(k),
        updateRoot: (r: GModelElement) => { root = r; }
    };
    storage.layoutPersistence = {
        loadLayout: async (_file: string, key: string) => { layoutKeys.push(key); return undefined; },
        loadEdgeRoutes: async () => undefined,
        loadPortBuses: async () => undefined,
        loadPortOrders: async () => undefined,
        loadUnwrittenStates: async () => undefined
    };
    try {
        await storage.finishLoadFromDoc(document, uri, file, { sourceUri: uri, ...opts });
    } catch {
        // Past the root the load needs a live session; the root is what this tests.
    }
    await fs.rm(dir, { recursive: true, force: true });
    return { root, layoutKeys, askedAgain };
}

describe('a file opened as the view its producer answered with', () => {
    it('is shown, kept and edited as that view', async () => {
        const { root, layoutKeys, askedAgain } = await load(doc('actor'), {});
        expect(root).toBeDefined();
        expect(root?.args?.[VIEW_ARG]).toBe('actor');
        expect(root?.args?.[WorkflowDiagramMetadata.VIEW_REQUEST]).toEqual({ view: 'actor' });
        expect(layoutKeys).toEqual(['Counter@actor']);
        // A load made again from here asks what was asked, not the view answered.
        expect(askedAgain).toBeDefined();
        expect(askedAgain?.[VIEW_ARG]).toBeUndefined();
    });

    it('is its structure when the answer names no view, as before', async () => {
        const { root, layoutKeys } = await load(doc(), {});
        expect(root).toBeDefined();
        expect(root?.args?.[VIEW_ARG]).toBeUndefined();
        expect(root?.args?.[WorkflowDiagramMetadata.VIEW_REQUEST]).toEqual({});
        expect(layoutKeys).toEqual(['Counter']);
    });
});
