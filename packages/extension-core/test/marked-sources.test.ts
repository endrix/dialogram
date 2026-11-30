// The open files a product's buttons show on: the paths whose text its
// source marker passes, kept in `<key>.diagramSources`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    markedPathOf,
    markedSourcesContextKey,
    markerOpenabilityCheck,
    pathSpellings,
    trackMarkedSources,
    type MarkedSourceDocument
} from '../src/extension/diagram/marked-sources';

const marker = (text: string): boolean => text.includes('@mine');

function doc(path: string, text: string, scheme = 'file'): MarkedSourceDocument & { text: string } {
    const document = {
        text,
        uri: { scheme, fsPath: path, toString: () => `${scheme}://${path}` },
        getText: () => document.text
    };
    return document;
}

/** A host whose events the test fires, and the context it was given. */
function harness(
    open: MarkedSourceDocument[],
    options: { marker?: (text: string, file: string) => boolean; setContext?: (key: string, paths: string[]) => unknown } = {}
) {
    const listeners = {
        open: [] as Array<(d: MarkedSourceDocument) => void>,
        change: [] as Array<(d: MarkedSourceDocument) => void>,
        close: [] as Array<(d: MarkedSourceDocument) => void>
    };
    const sets: Array<{ key: string; paths: string[] }> = [];
    const on = (list: Array<(d: MarkedSourceDocument) => void>) => (listener: (d: MarkedSourceDocument) => void) => {
        list.push(listener);
        return { dispose: () => list.splice(list.indexOf(listener), 1) };
    };
    const tracker = trackMarkedSources({
        contextKey: 'prod.diagramSources',
        marker: options.marker ?? marker,
        sourceExtensions: ['.py'],
        setContext: (key, paths) => {
            sets.push({ key, paths });
            return options.setContext?.(key, paths);
        },
        documents: () => open,
        onDidOpen: on(listeners.open),
        onDidChange: on(listeners.change),
        onDidClose: on(listeners.close),
        debounceMs: 300
    });
    return {
        tracker,
        sets,
        open: (d: MarkedSourceDocument) => listeners.open.forEach(l => l(d)),
        change: (d: MarkedSourceDocument) => listeners.change.forEach(l => l(d)),
        close: (d: MarkedSourceDocument) => listeners.close.forEach(l => l(d)),
        listenerCount: () => listeners.open.length + listeners.change.length + listeners.close.length
    };
}

describe('the marked sources', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('names the key after the profile', () => {
        expect(markedSourcesContextKey('prod')).toBe('prod.diagramSources');
    });

    it('sets the key at once with the open files that pass, even when none do', () => {
        const h = harness([doc('/w/a.py', '@mine'), doc('/w/b.py', 'plain'), doc('/w/c.txt', '@mine')]);
        expect(h.sets).toEqual([{ key: 'prod.diagramSources', paths: ['/w/a.py'] }]);
        const empty = harness([doc('/w/b.py', 'plain')]);
        expect(empty.sets).toEqual([{ key: 'prod.diagramSources', paths: [] }]);
    });

    it('asks a file as it opens, and drops it when it closes', () => {
        const h = harness([]);
        const a = doc('/w/a.py', '@mine');
        h.open(a);
        expect(h.tracker.paths()).toEqual(['/w/a.py']);
        h.close(a);
        expect(h.tracker.paths()).toEqual([]);
        expect(h.sets.map(s => s.paths)).toEqual([[], ['/w/a.py'], []]);
    });

    it('asks again once the typing stops, and only then', () => {
        const a = doc('/w/a.py', 'plain');
        const h = harness([a]);
        a.text = '@mi';
        h.change(a);
        a.text = '@mine';
        h.change(a);
        vi.advanceTimersByTime(299);
        expect(h.tracker.paths()).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(h.tracker.paths()).toEqual(['/w/a.py']);
        a.text = 'plain again';
        h.change(a);
        vi.advanceTimersByTime(300);
        expect(h.tracker.paths()).toEqual([]);
    });

    it('sets the key again only when the list changes', () => {
        const a = doc('/w/a.py', '@mine');
        const h = harness([a]);
        h.change(a);
        vi.advanceTimersByTime(300);
        h.open(doc('/w/b.py', 'plain'));
        expect(h.sets).toHaveLength(1);
    });

    it('does not ask a file closed while its change waited', () => {
        const a = doc('/w/a.py', 'plain');
        const h = harness([a]);
        a.text = '@mine';
        h.change(a);
        h.close(a);
        vi.advanceTimersByTime(300);
        expect(h.tracker.paths()).toEqual([]);
    });

    it('asks only files on disk: a diff of the same path neither adds nor removes it', () => {
        const file = doc('/w/a.py', '@mine');
        const original = doc('/w/a.py', 'plain', 'git');
        const h = harness([file, original]);
        expect(h.tracker.paths()).toEqual(['/w/a.py']);
        h.close(original);
        expect(h.tracker.paths()).toEqual(['/w/a.py']);
        expect(markedPathOf(original, marker, ['.py'])).toBeUndefined();
    });

    it('takes a marker that throws as a no', () => {
        const h = harness([doc('/w/a.py', '@mine')], {
            marker: () => {
                throw new Error('bad pattern');
            }
        });
        expect(h.tracker.paths()).toEqual([]);
    });

    it('lets go of its listeners and its pending asks when disposed, and shows no button after', () => {
        const a = doc('/w/a.py', 'plain');
        const b = doc('/w/b.py', '@mine');
        const h = harness([a, b]);
        a.text = '@mine';
        h.change(a);
        h.tracker.dispose();
        vi.advanceTimersByTime(300);
        expect(h.listenerCount()).toBe(0);
        expect(h.tracker.paths()).toEqual([]);
        expect(h.sets.at(-1)?.paths).toEqual([]);
    });

    it('keeps a Windows path in both spellings of its drive letter', () => {
        expect(pathSpellings('c:\\w\\a.py')).toEqual(['c:\\w\\a.py', 'C:\\w\\a.py']);
        expect(pathSpellings('/w/a.py')).toEqual(['/w/a.py']);
        const h = harness([doc('c:\\w\\a.py', '@mine')]);
        expect(h.tracker.paths()).toEqual(['C:\\w\\a.py', 'c:\\w\\a.py']);
    });

    it('arms no wait for a change to a document it is never asked about', () => {
        const h = harness([]);
        h.change(doc('/w/out', 'line', 'output'));
        h.change(doc('/w/notes.txt', '@mine'));
        expect(vi.getTimerCount()).toBe(0);
    });

    it('sets the key again after a set that failed, though the list did not change', async () => {
        let fail = true;
        const h = harness([doc('/w/a.py', '@mine')], {
            setContext: () => (fail ? Promise.reject(new Error('no window')) : undefined)
        });
        fail = false;
        await Promise.resolve();
        await Promise.resolve();
        h.open(doc('/w/b.py', 'plain'));
        expect(h.sets.map(s => s.paths)).toEqual([['/w/a.py'], ['/w/a.py']]);
    });
});

describe('the openability a marker gives', () => {
    const read = (files: Record<string, string>) => async (uri: string) => {
        const path = uri.replace('file://', '');
        return path in files ? { path, text: files[path] } : undefined;
    };

    it('opens a file whose text passes, and refuses one that does not', async () => {
        const check = markerOpenabilityCheck(marker, ['.py'], read({ '/w/a.py': '@mine', '/w/b.py': 'plain' }));
        expect(await check('file:///w/a.py', {})).toBe(true);
        expect(await check('file:///w/b.py', {})).toBe(false);
    });

    it('leaves a file it cannot read, or of another extension, to the default (unknown)', async () => {
        const check = markerOpenabilityCheck(marker, ['.py'], read({ '/w/c.txt': '@mine' }));
        expect(await check('file:///w/missing.py', {})).toBeUndefined();
        expect(await check('file:///w/c.txt', {})).toBeUndefined();
        const failing = markerOpenabilityCheck(marker, ['.py'], async () => {
            throw new Error('EACCES');
        });
        expect(await failing('file:///w/a.py', {})).toBeUndefined();
    });
});
