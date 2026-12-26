/**
 * The start of a run releases the run an editor of its file asked for.
 *
 * An editor on a run the reader chose in the run picker keeps asking for it:
 * the host records it as the editor's run and refreshes the editor with it,
 * and patches the file's requests with it for a moment after it was asked
 * (the recent memory). A run's own refreshes do not carry it, so a run
 * started in that editor was drawn while it ran; once it ended the editor
 * went back to the chosen run, the run that had just ended no longer shown
 * and its live ends drawn over the chosen run's record. Now the start of a
 * run of the file, as the run's events say it live, releases the run each
 * editor of that file asked for: the editor follows the run that started.
 * An editor of another file keeps its run, whatever view it shows.
 */
import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { DiagramProfile } from '../src/api';

vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {
        constructor(protected readonly glspVscodeConnector: any) {}
        get onDidChangeCustomDocument(): unknown {
            return this.glspVscodeConnector?.onDidChangeCustomDocument;
        }
    },
    GlspVscodeConnector: class {}
}));

const { WorkflowEditorProvider } = await import('../src/extension/diagram/diagram-editor-provider');
const { releaseChosenRunAtStart, releasingAtRunStart } = await import('../src/extension/diagram/run-start-release');

const TOP = vscode.Uri.file('/w/top.py');
const OTHER = vscode.Uri.file('/w/other.py');

function makeProvider() {
    const dispatched: Array<{ action: any; clientId: string }> = [];
    const connector = {
        onDidChangeCustomDocument: undefined,
        dispatchAction: (action: any, clientId: string) => dispatched.push({ action, clientId })
    } as any;
    const provider: any = new WorkflowEditorProvider({ subscriptions: [] } as unknown as vscode.ExtensionContext, connector, {} as unknown as DiagramProfile);
    return { provider, dispatched };
}

/** The run a refresh of `clientId` asks for, and the view it keeps. */
function refreshOf(provider: any, dispatched: Array<{ action: any; clientId: string }>, clientId: string, document: vscode.Uri) {
    dispatched.length = 0;
    provider.dispatchModelRefresh(clientId, provider.canonicalizeUriString(document), { forceReloadFromDisk: true });
    const options = dispatched[0].action.options;
    return { runId: options['wf:runId'], networkName: options.networkName };
}

/** The host as the activation wires it: the provider's editors, and a recent memory that records what it is told. */
function hostOf(provider: any) {
    const forgotten: string[] = [];
    return {
        forgotten,
        host: {
            releaseChosenRun: (uri: string) => provider.releaseChosenRun(uri),
            forgetRecentRun: (uri: string) => { forgotten.push(uri); }
        }
    };
}

const started = [{ type: 'run.started', runId: 'r9' }];

describe('the start of a run of a file', () => {
    it('releases the run an editor of the file chose: its refresh asks for none, and keeps the view', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r5' });
        expect(refreshOf(provider, dispatched, 'client-top', TOP)).toEqual({ runId: 'r5', networkName: 'top' });

        const { host } = hostOf(provider);
        expect(releaseChosenRunAtStart(TOP.toString(), started, host)).toBe(true);
        expect(refreshOf(provider, dispatched, 'client-top', TOP)).toEqual({ runId: undefined, networkName: 'top' });
    });

    it('releases it in every editor of the file', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-a');
        provider.trackEditor(TOP, 'client-b');
        provider.setRefreshContextForClient('client-a', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r5' });
        provider.setRefreshContextForClient('client-b', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r4' });
        releaseChosenRunAtStart(TOP.toString(), started, hostOf(provider).host);
        expect(refreshOf(provider, dispatched, 'client-a', TOP).runId).toBeUndefined();
        expect(refreshOf(provider, dispatched, 'client-b', TOP).runId).toBeUndefined();
    });

    it('releases nothing in an editor of another file, though it shows the file in place', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.trackEditor(OTHER, 'client-other');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r5' });
        provider.setRefreshContextForClient('client-other', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r7' });
        // A run of `top.py`: the editor of `other.py` that shows `top.py` in place keeps its run.
        releaseChosenRunAtStart(TOP.toString(), started, hostOf(provider).host);
        expect(refreshOf(provider, dispatched, 'client-other', OTHER).runId).toBe('r7');
        expect(refreshOf(provider, dispatched, 'client-top', TOP).runId).toBeUndefined();
        // A run of `other.py`: the editor of `top.py` keeps the run it chose since.
        provider.setRefreshContextForClient('client-top', { runId: 'r6' });
        releaseChosenRunAtStart(OTHER.toString(), started, hostOf(provider).host);
        expect(refreshOf(provider, dispatched, 'client-top', TOP).runId).toBe('r6');
        expect(refreshOf(provider, dispatched, 'client-other', OTHER).runId).toBeUndefined();
    });

    it('tells the recent memory of the file, and of the file each released editor shows in place', () => {
        const { provider } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.trackEditor(OTHER, 'client-other');
        const CHILD = vscode.Uri.file('/w/layers/block.py');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: CHILD.toString(), networkName: 'block', runId: 'r5' });
        provider.setRefreshContextForClient('client-other', { shownSourceUri: CHILD.toString(), networkName: 'block', runId: 'r7' });
        const { host, forgotten } = hostOf(provider);
        releaseChosenRunAtStart(TOP.toString(), started, host);
        expect(forgotten).toEqual([TOP.toString(), CHILD.toString()]);
    });
});

/**
 * A run the person starts takes the view: its driver says its process
 * started (`run.process.started`), and the choice is released there, whether
 * or not the run's own events are ever read (a run that ends before its
 * stream is found, a resume the runtime refuses).
 */
describe('the start of a run\'s process, as its driver says it', () => {
    it('releases the run an editor of the file chose, and tells the recent memory', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r5' });
        const { host, forgotten } = hostOf(provider);
        expect(releaseChosenRunAtStart(TOP.toString(), [{ type: 'run.process.started' }], host)).toBe(true);
        expect(refreshOf(provider, dispatched, 'client-top', TOP)).toEqual({ runId: undefined, networkName: 'top' });
        expect(forgotten).toEqual([TOP.toString()]);
    });
});

describe('a batch of events without a run’s start', () => {
    it('releases nothing: a firing, a run’s end, a stop', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: TOP.toString(), networkName: 'top', runId: 'r5' });
        const { host, forgotten } = hostOf(provider);
        const batch = [
            { type: 'agent.message.start', instance: 'a', fire: 0 },
            { type: 'run.finished', status: 'ok' },
            { type: 'run.stop.requested' },
            { type: 'run.process.ended', status: 'failed' },
            { kind: 'run.started' },
            'run.started'
        ];
        expect(releaseChosenRunAtStart(TOP.toString(), batch, host)).toBe(false);
        expect(refreshOf(provider, dispatched, 'client-top', TOP).runId).toBe('r5');
        expect(forgotten).toEqual([]);
    });
});

describe('an editor that chose no run', () => {
    it('keeps its view as it was', () => {
        const { provider, dispatched } = makeProvider();
        provider.trackEditor(TOP, 'client-top');
        provider.setRefreshContextForClient('client-top', { shownSourceUri: TOP.toString(), networkName: 'top' });
        releaseChosenRunAtStart(TOP.toString(), started, hostOf(provider).host);
        expect(refreshOf(provider, dispatched, 'client-top', TOP)).toEqual({ runId: undefined, networkName: 'top' });
    });
});

describe('the listener of a file’s run events', () => {
    it('releases at a run’s start before it sends the batch on, and sends every batch', () => {
        const done: string[] = [];
        const listener = releasingAtRunStart({
            releaseChosenRun: uri => { done.push(`release ${uri}`); return []; },
            forgetRecentRun: uri => { done.push(`forget ${uri}`); }
        }, (uri, events) => { done.push(`send ${uri} ${events.length}`); });
        listener('file:///w/top.py', [{ type: 'run.started' }]);
        listener('file:///w/top.py', [{ type: 'agent.message.start' }, { type: 'run.finished' }]);
        expect(done).toEqual(['release file:///w/top.py', 'forget file:///w/top.py', 'send file:///w/top.py 1', 'send file:///w/top.py 2']);
    });
});

describe('the recent memory of a file’s requests', () => {
    it('forgets the run it adds and keeps the view it adds', async () => {
        const { rememberRecentNavigation, getRecentNavigation, forgetRecentRun } = await import('../src/extension/diagram/glsp-activation');
        const state: any = { recentNavigationBySourceUri: new Map() };
        rememberRecentNavigation(state, TOP.toString(), { networkName: 'top', navTrail: '[]', runId: 'r5' });
        rememberRecentNavigation(state, OTHER.toString(), { networkName: 'other', runId: 'r7' });
        expect(getRecentNavigation(state, TOP.toString())).toMatchObject({ networkName: 'top', runId: 'r5' });
        forgetRecentRun(state, TOP.toString());
        expect(getRecentNavigation(state, TOP.toString())).toMatchObject({ networkName: 'top', navTrail: '[]', runId: undefined });
        expect(getRecentNavigation(state, OTHER.toString())).toMatchObject({ networkName: 'other', runId: 'r7' });
        forgetRecentRun(state, 'file:///w/never.py');
        expect(getRecentNavigation(state, 'file:///w/never.py')).toBeUndefined();
    });
});
