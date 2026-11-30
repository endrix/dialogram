/**
 * Which open files are the product's own, for the buttons that open its
 * diagram.
 *
 * A product's source extensions are not enough when several products share
 * one: every file of a language has its extension, and few of them are any one
 * product's. Its Open Diagram button, shown on every file of the extension,
 * then sat on files it could only draw empty, beside the buttons of the other
 * products.
 *
 * A menu's `when` clause cannot read a file, so the platform reads it for the
 * product. With a {@link DiagramProfile.sourceMarker}, the paths of the open
 * files whose text passes are kept in the context key `<key>.diagramSources`,
 * and the product's clause asks `resourcePath in <key>.diagramSources`. The
 * clause is evaluated for each editor's own file, so the two sides of a split
 * are each right, where one key saying "the active file is ours" would be
 * wrong in the group without the focus.
 *
 * Kept by document and published by path: a file and its original in a diff
 * share a path, and the path stays while either passes.
 *
 * The vscode surface is passed in, so the bookkeeping is tested without it.
 */
import type { DiagramOpenabilityCheck, DiagramSourceMarker } from '@dialogram/shared';
import { matchesSourceExtension } from './source-extensions';

/** How long after the last change a file's text is asked again. */
export const MARKED_SOURCES_DEBOUNCE_MS = 300;

/** The context key a profile's marked files are kept in. */
export function markedSourcesContextKey(profileKey: string): string {
    return `${profileKey}.diagramSources`;
}

/** What is read of a URI: VS Code's `Uri` has all of it. */
export interface MarkedSourceUri {
    scheme: string;
    fsPath: string;
    toString(): string;
}

/** What is read of an open document. */
export interface MarkedSourceDocument {
    uri: MarkedSourceUri;
    getText(): string;
}

interface Disposable {
    dispose(): void;
}

export interface MarkedSourcesHost {
    contextKey: string;
    marker: DiagramSourceMarker;
    sourceExtensions?: readonly string[];
    /** `setContext`: the key and the paths, sorted. */
    setContext(key: string, paths: string[]): unknown;
    documents(): readonly MarkedSourceDocument[];
    onDidOpen(listener: (document: MarkedSourceDocument) => void): Disposable;
    onDidChange(listener: (document: MarkedSourceDocument) => void): Disposable;
    onDidClose(listener: (document: MarkedSourceDocument) => void): Disposable;
    debounceMs?: number;
}

/**
 * Whether the marker is asked about a document at all: not about one that is
 * not on disk (a diff's original, an output, an untitled file), nor one of
 * another extension. A diagram opens on a file on disk alone.
 */
function isAsked(document: MarkedSourceDocument, sourceExtensions: readonly string[] | undefined): boolean {
    return document.uri.scheme === 'file' && matchesSourceExtension(document.uri.fsPath, sourceExtensions);
}

/** The marker's answer for a document, or undefined for a document it is not asked about. */
export function markedPathOf(
    document: MarkedSourceDocument,
    marker: DiagramSourceMarker,
    sourceExtensions: readonly string[] | undefined
): { path: string; passes: boolean } | undefined {
    if (!isAsked(document, sourceExtensions)) {
        return undefined;
    }
    const path = document.uri.fsPath;
    return { path, passes: passesMarker(marker, document.getText(), path) };
}

/**
 * The spellings a `when` clause may compare a path in. `Uri.fsPath` writes a
 * Windows drive letter in lower case, and `resourcePath` keeps the case the
 * file was opened with, so a path with a drive letter is kept in both.
 */
export function pathSpellings(path: string): string[] {
    const drive = /^([a-zA-Z]):/.exec(path);
    if (!drive) {
        return [path];
    }
    const rest = path.slice(1);
    return [`${drive[1].toLowerCase()}${rest}`, `${drive[1].toUpperCase()}${rest}`];
}

function passesMarker(marker: DiagramSourceMarker, text: string, path: string): boolean {
    try {
        return marker(text, path) === true;
    } catch {
        return false;
    }
}

/**
 * Keep `<key>.diagramSources` up to date until disposed: every open file now,
 * each file as it opens, a moment after its text changes, and out when it
 * closes. The key is set at once, empty if nothing passes, and again only when
 * the list changes.
 */
export function trackMarkedSources(host: MarkedSourcesHost): Disposable & { paths(): string[] } {
    const debounceMs = host.debounceMs ?? MARKED_SOURCES_DEBOUNCE_MS;
    /** The path of each passing document, by its URI. */
    const passing = new Map<string, string>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    let published: string | undefined;

    const paths = (): string[] => [...new Set([...passing.values()].flatMap(pathSpellings))].sort();
    const publish = (): void => {
        const list = paths();
        const shown = JSON.stringify(list);
        if (shown === published) {
            return;
        }
        published = shown;
        // A key that was not set is set again at the next change.
        const notSet = (): void => {
            if (published === shown) {
                published = undefined;
            }
        };
        try {
            Promise.resolve(host.setContext(host.contextKey, list)).catch(notSet);
        } catch {
            notSet();
        }
    };
    const ask = (document: MarkedSourceDocument): void => {
        const key = document.uri.toString();
        const answer = markedPathOf(document, host.marker, host.sourceExtensions);
        if (answer?.passes) {
            passing.set(key, answer.path);
        } else {
            passing.delete(key);
        }
    };
    const cancel = (key: string): void => {
        const timer = timers.get(key);
        if (timer !== undefined) {
            clearTimeout(timer);
            timers.delete(key);
        }
    };

    for (const document of host.documents()) {
        ask(document);
    }
    publish();

    const subscriptions: Disposable[] = [
        host.onDidOpen(document => {
            ask(document);
            publish();
        }),
        // Typing asks once the typing stops: a pattern over a large file on
        // every keystroke is work nobody waits for.
        host.onDidChange(document => {
            // An output, a diff's original or a file of another extension
            // changes nothing here: no wait is armed for it.
            if (!isAsked(document, host.sourceExtensions)) {
                return;
            }
            const key = document.uri.toString();
            cancel(key);
            timers.set(
                key,
                setTimeout(() => {
                    timers.delete(key);
                    ask(document);
                    publish();
                }, debounceMs)
            );
        }),
        host.onDidClose(document => {
            const key = document.uri.toString();
            cancel(key);
            passing.delete(key);
            publish();
        })
    ];

    return {
        paths,
        dispose: () => {
            for (const key of [...timers.keys()]) {
                cancel(key);
            }
            for (const subscription of subscriptions) {
                subscription.dispose();
            }
            // No runtime is behind the buttons any more: none is shown.
            passing.clear();
            publish();
        }
    };
}

/**
 * The openability check a marker gives a profile with no `canOpenSource` of
 * its own: the file's open text, unsaved edits included, or else its text on
 * disk. A file the marker is not asked about (not on disk, unreadable, or of
 * another extension) answers undefined, unknown, and the caller's default
 * decides, as with no marker.
 */
export function markerOpenabilityCheck(
    marker: DiagramSourceMarker,
    sourceExtensions: readonly string[] | undefined,
    readText: (uri: string) => Promise<{ path: string; text: string } | undefined>
): DiagramOpenabilityCheck {
    return async uri => {
        const read = await readText(uri.toString()).catch(() => undefined);
        if (!read || !matchesSourceExtension(read.path, sourceExtensions)) {
            return undefined;
        }
        return passesMarker(marker, read.text, read.path);
    };
}
