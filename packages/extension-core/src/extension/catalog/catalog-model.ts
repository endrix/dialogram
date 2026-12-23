/**
 * The catalog of definitions, apart from VS Code: what each project holds,
 * when it is indexed again, and the tree made of it.
 *
 * The indexer keeps, for each project the provider found, the items and
 * faults of its last index. A change of a file is held for the debounce, with
 * the other changes of its burst, and then indexed as one request per
 * project: only those files when the provider indexes files, the whole
 * project otherwise. One index of a project runs at a time: the changes that
 * come meanwhile wait for it and are indexed after it, in one request, so
 * that steady changes cannot keep an index from ending. Only a refresh, a
 * change of the workspace's folders and the disposal abort a running index;
 * the search for projects is held to the same rule. Every wait on the
 * provider ends when its signal is aborted or its time is up, whether the
 * provider answers or not. Nothing of the provider is called in a workspace
 * that is not trusted, unless the provider reads it as text only.
 *
 * Nothing here imports VS Code, GLSP or the rest of the platform: the light
 * entry `@dialogram/extension-core/catalog` is made of this module and
 * `definition-catalog-vscode.ts`, and `test/lazy-entry-light.test.ts` keeps it
 * so.
 */
import {
    DEFINITION_CATALOG_CONTRACT,
    type DefinitionCatalogProvider,
    type DefinitionFault,
    type DefinitionFolder,
    type DefinitionIndex,
    type DefinitionItem,
    type DefinitionKind,
    type DefinitionProject
} from '@dialogram/shared/definition-catalog';

/** How the tree is grouped: by kind, or by project and then kind. */
export type CatalogGrouping = 'kind' | 'project';

/**
 * What the view shows, for the `when` clauses of its welcome content:
 *
 * - `untrusted`: the workspace is not trusted and the provider does not read
 *   an untrusted one, so nothing was indexed;
 * - `indexing`: an index is running, or none has run yet (the first runs when
 *   the view is first shown), and nothing is there to show yet;
 * - `empty`: no index is running and nothing was found, not even a problem;
 * - `ready`: there are rows to show (definitions or problems);
 * - `unsupported`: the provider is written for a contract this platform does
 *   not read, and the view says so.
 *
 * A later version may add values: a `when` clause tests for the value it
 * means (`<view>.state == empty`), never for the absence of another.
 */
export type CatalogState = 'untrusted' | 'indexing' | 'empty' | 'ready' | 'unsupported';

/** Something the tree's problems group lists. */
export interface CatalogProblem {
    message: string;
    /** The file it is about, when it is about one. */
    uri?: string;
    /** Its line, from 0. */
    line?: number;
    /** The project it is about. */
    project?: DefinitionProject;
}

/** What the catalog holds of one project. */
export interface CatalogProjectSnapshot {
    project: DefinitionProject;
    /** Its definitions, one for each id: the first of two with one id. */
    items: readonly DefinitionItem[];
    faults: readonly DefinitionFault[];
    /** The definitions not shown because another of the project has their id. */
    duplicates: readonly DefinitionFault[];
    /** Why its last index failed, when it did: its items are those of the index before. */
    failure?: string;
    /** What its last index said when it stopped short of the whole project. */
    incomplete?: string;
}

/** The whole catalog at one moment. */
export interface CatalogSnapshot {
    state: CatalogState;
    projects: readonly CatalogProjectSnapshot[];
    /** Why the projects could not be found, when they could not. */
    discoveryFailure?: string;
}

/** What the indexer needs of its host (VS Code, or a test). */
export interface CatalogIndexerHost {
    /** The workspace's folders. */
    folders(): DefinitionFolder[];
    /** Whether the workspace is trusted. */
    trusted(): boolean;
    /** A URI in the one spelling the catalog compares URIs in. */
    canonical(uri: string): string;
    /** Called after every change of what the catalog holds or of its state. */
    changed(): void;
    /** Called with a promise that settles when the indexer is idle again, each time it starts work. */
    busy?(untilIdle: Promise<void>): void;
    /**
     * The files under a folder that match the globs (relative to that folder),
     * outside the ignored folders, by URI: what a folder created or moved in
     * brings. Without it, such a folder is an index of its whole project.
     */
    filesUnder?(folder: string, globs: readonly string[], ignoredFolders: readonly string[]): Promise<string[]>;
    /** A line for the log. */
    log?(message: string): void;
}

/** The folders a file under which is never indexed for a change, besides the provider's own. */
const IGNORED_FOLDERS = ['node_modules', '.git'];

/** The debounce of file changes, in milliseconds, unless the registration says another. */
export const CATALOG_DEBOUNCE_MS = 250;

/** How long an index or a search may take, unless the provider says another. */
export const CATALOG_TIMEOUT_MS = 60_000;

/** A group of a kind with more rows than this starts collapsed. */
export const CATALOG_LARGE_GROUP = 200;

/** The longest wait a timer of JavaScript takes: a longer one fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * The deadline a provider's `timeoutMs` says: `Infinity` for none, a positive
 * number cut to what a timer takes, and the default for anything else.
 */
export function deadlineOf(timeoutMs: unknown): number {
    if (timeoutMs === Infinity) {
        return Infinity;
    }
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return CATALOG_TIMEOUT_MS;
    }
    return Math.min(timeoutMs, LONGEST_TIMER_MS);
}

/** A deadline in words: milliseconds under a second, seconds above. */
function spoken(ms: number): string {
    return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}

/** What is asked of an index: some files, or the whole project. */
type Request = Set<string> | 'whole';

interface RunningIndex {
    controller: AbortController;
}

interface ProjectEntry {
    project: DefinitionProject;
    /** The project's root, canonical and without a trailing slash. */
    root: string;
    /** Everything its indexes gave, two items of one id included. */
    all: DefinitionItem[];
    /** One item for each id. */
    items: DefinitionItem[];
    duplicates: DefinitionFault[];
    faults: DefinitionFault[];
    /** The canonical URIs of the files its items and faults are in. */
    files: Set<string>;
    /** The folders below the root that hold one of those files, so that a deleted path is looked up, not searched for. */
    folders: Set<string>;
    failure?: string;
    /**
     * The last index of the whole project failed: until one succeeds, each
     * request is for the whole project, and the failure is not cleared by
     * an index of some files.
     */
    wholeFailed?: boolean;
    incomplete?: string;
    running?: RunningIndex;
    /** What waits for the running index. */
    queued?: Request;
    /** The running index and those queued after it, as one promise. */
    chain?: Promise<void>;
}

type Outcome<T> = { kind: 'answer'; value: T } | { kind: 'error'; error: unknown } | { kind: 'aborted' } | { kind: 'timeout' };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A path segment as written, `%` escapes undone where they are escapes. */
function decoded(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/** Why this platform cannot read a provider, or undefined when it can. */
export function providerFault(provider: DefinitionCatalogProvider): string | undefined {
    if (!provider || typeof provider !== 'object') {
        return 'the provider is missing.';
    }
    if ((provider.contract as unknown) !== DEFINITION_CATALOG_CONTRACT) {
        return `the provider is written for contract ${String(provider.contract)}, and this platform reads contract ${DEFINITION_CATALOG_CONTRACT}.`;
    }
    if (!Array.isArray(provider.kinds)) {
        return 'the provider gives no kinds.';
    }
    if (typeof provider.index !== 'function') {
        return 'the provider has no index function.';
    }
    return undefined;
}

/** Refuses a provider this platform cannot read, with what is wrong. */
export function checkProvider(provider: DefinitionCatalogProvider): void {
    const fault = providerFault(provider);
    if (fault) {
        throw new Error(`registerDefinitionCatalog: ${fault}`);
    }
}

/** Whether an answer has the shape of an index. */
function isIndex(answer: unknown): answer is DefinitionIndex {
    const index = answer as Partial<DefinitionIndex> | undefined;
    return !!index && Array.isArray(index.items) && Array.isArray(index.faults);
}

/**
 * Waits for the provider, and for no longer than its signal and its time
 * allow: a provider that ignores the signal, or never answers, ends the wait
 * all the same. The time aborts the signal too.
 */
function settle<T>(work: () => Promise<T> | T, controller: AbortController, timeoutMs: number): Promise<Outcome<T>> {
    return new Promise(resolve => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (outcome: Outcome<T>): void => {
            if (done) {
                return;
            }
            done = true;
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            controller.signal.removeEventListener('abort', onAbort);
            resolve(outcome);
        };
        const onAbort = (): void => finish({ kind: 'aborted' });
        if (controller.signal.aborted) {
            onAbort();
            return;
        }
        controller.signal.addEventListener('abort', onAbort);
        if (timeoutMs !== Infinity) {
            timer = setTimeout(() => {
                finish({ kind: 'timeout' });
                controller.abort();
            }, timeoutMs);
        }
        let answer: Promise<T>;
        try {
            answer = Promise.resolve(work());
        } catch (error) {
            finish({ kind: 'error', error });
            return;
        }
        answer.then(value => finish({ kind: 'answer', value }), error => finish({ kind: 'error', error }));
    });
}

/** The same items in the same order, by what the tree and a listener would see of them. */
function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let at = 0; at < a.length; at++) {
        if (a[at] !== b[at] && JSON.stringify(a[at]) !== JSON.stringify(b[at])) {
            return false;
        }
    }
    return true;
}

/**
 * The list with the members that `replaced` takes out, and `by` put where the
 * first of them was (at the end when there was none): a file indexed again
 * keeps its place, so that of two items of one id the same stays first.
 */
function replacedInPlace<T>(list: readonly T[], replaced: (member: T) => boolean, by: readonly T[]): T[] {
    const out: T[] = [];
    let placed = false;
    for (const member of list) {
        if (!replaced(member)) {
            out.push(member);
        } else if (!placed) {
            out.push(...by);
            placed = true;
        }
    }
    if (!placed) {
        out.push(...by);
    }
    return out;
}

export class CatalogIndexer {
    private entries = new Map<string, ProjectEntry>();
    private search: AbortController | undefined;
    /** A reason to look for the projects again came during the search. */
    private searchAgain = false;
    private discoveryFailure: string | undefined;
    private pendingFiles = new Map<string, Set<string>>();
    private pendingFolders = new Set<string>();
    private pendingWhole = new Set<string>();
    private rediscover = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly work = new Set<Promise<unknown>>();
    private idleSignal: { promise: Promise<void>; resolve: () => void } | undefined;
    private disposed = false;
    /** Whether the projects were ever looked for. */
    private started = false;
    /** Raised at each change of what the tree or a listener is shown. */
    private versionValue = 0;
    private readonly ignoredFolders: readonly string[];
    private readonly timeoutMs: number;
    /** URIs as given, in the catalog's spelling: each is spelled once. */
    private readonly spellings = new Map<string, string>();

    constructor(
        readonly provider: DefinitionCatalogProvider,
        private readonly host: CatalogIndexerHost,
        private readonly debounceMs: number = CATALOG_DEBOUNCE_MS
    ) {
        checkProvider(provider);
        this.ignoredFolders = [...IGNORED_FOLDERS, ...(provider.watch?.ignoreFolders ?? [])];
        this.timeoutMs = deadlineOf(provider.timeoutMs);
    }

    /** A URI in the host's one spelling, without a trailing slash. */
    private canon(uri: string): string {
        let spelled = this.spellings.get(uri);
        if (spelled === undefined) {
            spelled = this.host.canonical(uri).replace(/\/+$/, '');
            if (this.spellings.size > 200_000) {
                this.spellings.clear();
            }
            this.spellings.set(uri, spelled);
        }
        return spelled;
    }

    /** Whether the provider may be called now. */
    private allowed(): boolean {
        return this.host.trusted() || this.provider.readsUntrusted === true;
    }

    private busyNow(): boolean {
        return this.search !== undefined || [...this.entries.values()].some(entry => entry.running !== undefined);
    }

    /** Raised at each change of the definitions, faults, failures or projects held. */
    get version(): number {
        return this.versionValue;
    }

    get state(): CatalogState {
        if (!this.allowed()) {
            return 'untrusted';
        }
        const shown = this.discoveryFailure !== undefined
            || [...this.entries.values()].some(entry =>
                entry.items.length > 0 || entry.faults.length > 0 || entry.duplicates.length > 0 || entry.failure !== undefined);
        if (shown) {
            return 'ready';
        }
        return !this.started || this.busyNow() ? 'indexing' : 'empty';
    }

    /** Whether any project holds a definition. */
    get hasDefinitions(): boolean {
        return [...this.entries.values()].some(entry => entry.items.length > 0);
    }

    snapshot(): CatalogSnapshot {
        return {
            state: this.state,
            projects: [...this.entries.values()].map(entry => ({
                project: entry.project,
                items: [...entry.items],
                faults: [...entry.faults],
                duplicates: [...entry.duplicates],
                ...(entry.failure !== undefined ? { failure: entry.failure } : {}),
                ...(entry.incomplete !== undefined ? { incomplete: entry.incomplete } : {})
            })),
            ...(this.discoveryFailure !== undefined ? { discoveryFailure: this.discoveryFailure } : {})
        };
    }

    /**
     * Looks for the projects again and indexes each one whole, aborting what
     * runs: the refresh a person asks for, and a change of the folders.
     * Settles when they are indexed.
     */
    refresh(): Promise<void> {
        return this.track(this.searchNow(true));
    }

    /** Indexes one project whole, aborting its running index. Settles when it is indexed. */
    refreshProject(projectId: string): Promise<void> {
        const entry = this.entries.get(projectId);
        if (!entry || !this.allowed() || this.disposed) {
            return Promise.resolve();
        }
        return this.track(this.request(entry, 'whole', true));
    }

    /** A file was changed, created or deleted: it is indexed after the debounce. */
    fileChanged(uri: string): void {
        if (!this.accepts()) {
            return;
        }
        const canonical = this.canon(uri);
        if (this.ignored(canonical, false)) {
            return;
        }
        const entry = this.projectOf(canonical);
        if (entry) {
            this.pend(entry, canonical);
        } else if (!this.provider.watch?.projectGlobs) {
            // Without markers, a file under no project may be in a project not found yet.
            this.rediscover = true;
        }
        this.schedule();
    }

    /** A file that marks a project was changed, created or deleted: the projects are looked for again. */
    markerChanged(uri: string): void {
        if (!this.accepts() || this.ignored(this.canon(uri), false)) {
            return;
        }
        this.rediscover = true;
        this.schedule();
    }

    /**
     * A file or a folder was deleted, or moved away: every file the catalog
     * holds under it is indexed, and a project whose root it held is looked
     * for again. VS Code reports the deletion or the move of a folder as one
     * event for the folder.
     */
    pathDeleted(uri: string): void {
        if (!this.accepts()) {
            return;
        }
        const path = this.canon(uri);
        if (this.ignored(path, true)) {
            return;
        }
        for (const entry of this.entries.values()) {
            const holdsRoot = entry.root === path || entry.root.startsWith(`${path}/`);
            if (holdsRoot) {
                this.rediscover = true;
            }
            if (entry.files.has(path)) {
                this.pend(entry, path);
            } else if (holdsRoot || entry.folders.has(path)) {
                // A folder that holds files of the project: only then are its files looked through.
                for (const file of entry.files) {
                    if (file.startsWith(`${path}/`)) {
                        this.pend(entry, file);
                    }
                }
            }
        }
        this.schedule();
    }

    /**
     * A folder was created, or moved in: the files under it that the provider
     * watches are indexed (its project whole, for a provider that does not
     * index files, or a host that cannot list them).
     */
    folderCreated(uri: string): void {
        if (!this.accepts()) {
            return;
        }
        const path = this.canon(uri);
        if (this.ignored(path, true)) {
            return;
        }
        this.pendingFolders.add(path);
        this.schedule();
    }

    /** Whether a change of a folder at this URI is never looked at. */
    ignoresFolder(uri: string): boolean {
        return this.ignored(this.canon(uri), true);
    }

    /** Settles once no index or search is running (a change still in its debounce is not waited for). */
    async idle(): Promise<void> {
        while (this.work.size > 0) {
            await Promise.allSettled([...this.work]);
        }
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        this.search?.abort();
        for (const entry of this.entries.values()) {
            entry.queued = undefined;
            entry.running?.controller.abort();
        }
        this.idleSignal?.resolve();
    }

    private accepts(): boolean {
        return !this.disposed && this.started && this.allowed();
    }

    private pend(entry: ProjectEntry, file: string): void {
        const files = this.pendingFiles.get(entry.project.id) ?? new Set<string>();
        files.add(file);
        this.pendingFiles.set(entry.project.id, files);
    }

    private schedule(): void {
        this.timer ??= setTimeout(() => void this.track(this.flush()), this.debounceMs);
    }

    private async flush(): Promise<void> {
        this.timer = undefined;
        if (this.disposed) {
            return;
        }
        const files = this.pendingFiles;
        const folders = [...this.pendingFolders];
        const whole = this.pendingWhole;
        this.pendingFiles = new Map();
        this.pendingFolders = new Set();
        this.pendingWhole = new Set();
        let rediscover = this.rediscover;
        this.rediscover = false;

        for (const folder of folders) {
            const entry = this.projectOf(folder);
            const markers = this.provider.watch?.projectGlobs;
            if (!entry) {
                // A folder under no project: a project may have come with it.
                rediscover ||= !markers || (await this.filesUnder(folder, markers)).length > 0;
                continue;
            }
            if (markers && (await this.filesUnder(folder, markers)).length > 0) {
                rediscover = true;
            }
            if (this.provider.indexesFiles !== true || !this.host.filesUnder) {
                whole.add(entry.project.id);
                continue;
            }
            for (const file of await this.filesUnder(folder, this.provider.watch?.globs ?? [])) {
                const canonical = this.canon(file);
                if (!this.ignored(canonical, false)) {
                    const owner = this.projectOf(canonical);
                    if (owner) {
                        const pending = files.get(owner.project.id) ?? new Set<string>();
                        pending.add(canonical);
                        files.set(owner.project.id, pending);
                    }
                }
            }
        }
        if (this.disposed) {
            return;
        }
        const requests: Array<Promise<void>> = [];
        if (rediscover) {
            requests.push(this.searchNow(false));
        }
        for (const projectId of new Set([...files.keys(), ...whole])) {
            const entry = this.entries.get(projectId);
            if (!entry) {
                continue;
            }
            const asked: Request = whole.has(projectId) || this.provider.indexesFiles !== true ? 'whole' : files.get(projectId)!;
            requests.push(this.request(entry, asked, false));
        }
        await Promise.all(requests);
    }

    private async filesUnder(folder: string, globs: readonly string[]): Promise<string[]> {
        if (!this.host.filesUnder || globs.length === 0) {
            return [];
        }
        try {
            return await this.host.filesUnder(folder, globs, this.ignoredFolders);
        } catch (error) {
            this.host.log?.(`[dialogram] the definition catalog could not list ${folder}: ${messageOf(error)}`);
            return [];
        }
    }

    /**
     * Whether a change at this canonical URI is never looked at: a folder of
     * its path below the deepest project root or workspace folder that holds
     * it is ignored. The folders above that root are not looked at, so a
     * workspace that lives under a folder named `build` still sees changes.
     */
    private ignored(uri: string, isFolder: boolean): boolean {
        const roots = [
            ...[...this.entries.values()].map(entry => entry.root),
            ...this.host.folders().map(folder => this.canon(folder.uri))
        ];
        let base = '';
        for (const root of roots) {
            if ((uri === root || uri.startsWith(`${root}/`)) && root.length > base.length) {
                base = root;
            }
        }
        const inside = (base ? uri.slice(base.length) : uri.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, '')).split(/[?#]/)[0];
        const segments = inside.split('/').filter(Boolean);
        const folders = isFolder ? segments : segments.slice(0, -1);
        return folders.some(segment => this.ignoredFolders.includes(decoded(segment)));
    }

    /** The project whose root holds the file: the deepest, when roots nest. */
    private projectOf(uri: string): ProjectEntry | undefined {
        let found: ProjectEntry | undefined;
        for (const entry of this.entries.values()) {
            if (uri.startsWith(`${entry.root}/`) && (!found || entry.root.length > found.root.length)) {
                found = entry;
            }
        }
        return found;
    }

    private track<T>(work: Promise<T>): Promise<T> {
        if (this.work.size === 0 && !this.disposed) {
            let resolve!: () => void;
            const promise = new Promise<void>(settled => (resolve = settled));
            this.idleSignal = { promise, resolve };
            this.host.busy?.(promise);
        }
        this.work.add(work);
        const settled = (): void => {
            this.work.delete(work);
            if (this.work.size === 0) {
                this.idleSignal?.resolve();
                this.idleSignal = undefined;
            }
        };
        work.then(settled, settled);
        return work;
    }

    private bump(): void {
        this.versionValue++;
    }

    /**
     * Looks for the projects. `whole` (a refresh, a change of the folders)
     * aborts the running search and every running index, and indexes every
     * project whole; otherwise (a marker, a file under no project, a folder)
     * it waits for the running search, and indexes whole only the projects
     * that are new, whose root changed, or whose root nests in or holds one
     * that came or went.
     */
    private async searchNow(whole: boolean): Promise<void> {
        if (this.disposed) {
            return;
        }
        if (!whole && this.search) {
            this.searchAgain = true;
            return;
        }
        this.started = true;
        if (whole) {
            if (this.timer) {
                clearTimeout(this.timer);
                this.timer = undefined;
            }
            this.pendingFiles.clear();
            this.pendingFolders.clear();
            this.pendingWhole.clear();
            this.rediscover = false;
            this.searchAgain = false;
            this.search?.abort();
            this.search = undefined;
            for (const entry of this.entries.values()) {
                entry.queued = undefined;
                entry.running?.controller.abort();
            }
        }
        if (!this.allowed()) {
            // Nothing of a workspace that is not trusted is kept, either.
            if (this.entries.size > 0 || this.discoveryFailure !== undefined) {
                this.bump();
            }
            this.entries.clear();
            this.discoveryFailure = undefined;
            this.host.changed();
            return;
        }
        const controller = new AbortController();
        this.search = controller;
        this.host.changed();
        const folders = this.host.folders();
        const outcome = await settle<DefinitionProject[]>(
            () => (this.provider.findProjects
                ? this.provider.findProjects(folders, controller.signal)
                : folders.map(folder => ({ id: folder.uri, label: folder.name, root: folder.uri }))),
            controller,
            this.timeoutMs
        );
        if (this.search !== controller || this.disposed) {
            return;
        }
        this.search = undefined;
        let projects: DefinitionProject[] | undefined;
        let failure: string | undefined;
        if (outcome.kind === 'answer') {
            projects = outcome.value;
            if (!Array.isArray(projects) || projects.some(project => !project || typeof project.id !== 'string' || typeof project.root !== 'string')) {
                failure = 'the provider answered no list of projects, each with an id and a root';
            }
        } else if (outcome.kind === 'error') {
            failure = messageOf(outcome.error);
        } else if (outcome.kind === 'timeout') {
            failure = `the search took longer than ${spoken(this.timeoutMs)}`;
        } else {
            return;
        }
        const searchAgain = this.searchAgain;
        this.searchAgain = false;
        if (failure !== undefined) {
            if (this.discoveryFailure !== failure) {
                this.bump();
            }
            this.discoveryFailure = failure;
            this.host.log?.(`[dialogram] the definition catalog found no projects: ${failure}`);
            this.host.changed();
            if (searchAgain) {
                await this.searchNow(false);
            }
            return;
        }
        if (this.discoveryFailure !== undefined) {
            this.discoveryFailure = undefined;
            this.bump();
        }
        const before = this.entries;
        const next = new Map<string, ProjectEntry>();
        const moved: string[] = [];
        let relabelled = false;
        for (const project of projects!) {
            if (next.has(project.id)) {
                continue;
            }
            const root = this.canon(project.root);
            const kept = before.get(project.id);
            if (kept && kept.root === root) {
                // A project found again under another label is shown under the new one.
                relabelled ||= JSON.stringify(kept.project) !== JSON.stringify(project);
                kept.project = project;
                next.set(project.id, kept);
                continue;
            }
            kept?.running?.controller.abort();
            moved.push(root);
            if (kept) {
                moved.push(kept.root);
            }
            // A project found again keeps what it showed until its new index arrives.
            next.set(project.id, {
                project,
                root,
                all: kept?.all ?? [],
                items: kept?.items ?? [],
                duplicates: kept?.duplicates ?? [],
                faults: kept?.faults ?? [],
                files: kept?.files ?? new Set<string>(),
                folders: kept?.folders ?? new Set<string>(),
                ...(kept?.incomplete !== undefined ? { incomplete: kept.incomplete } : {})
            });
        }
        for (const [id, entry] of before) {
            if (!next.has(id)) {
                entry.queued = undefined;
                entry.running?.controller.abort();
                moved.push(entry.root);
            }
        }
        if (moved.length > 0 || next.size !== before.size || relabelled) {
            this.bump();
        }
        this.entries = next;
        this.host.changed();
        const nests = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
        const toIndex = [...next.values()].filter(entry => whole || moved.some(root => nests(entry.root, root)));
        const indexes = toIndex.map(entry => this.request(entry, 'whole', whole || !before.has(entry.project.id)));
        if (searchAgain) {
            indexes.push(this.searchNow(false));
        }
        await Promise.all(indexes);
    }

    /**
     * Asks for an index of a project. With `preempt` (a refresh, a project
     * found anew) the running index is aborted; otherwise the request waits
     * for it, joined with any other that waits.
     */
    private request(entry: ProjectEntry, asked: Request, preempt: boolean): Promise<void> {
        if (this.disposed || !this.allowed() || this.entries.get(entry.project.id) !== entry) {
            return Promise.resolve();
        }
        if (entry.running && !preempt) {
            entry.queued = entry.queued === 'whole' || asked === 'whole'
                ? 'whole'
                : new Set([...(entry.queued ?? []), ...asked]);
            return entry.chain ?? Promise.resolve();
        }
        if (entry.running) {
            entry.running.controller.abort();
            entry.queued = asked === 'whole' ? undefined : entry.queued;
        }
        const chain = this.runChain(entry, asked);
        entry.chain = chain;
        return chain;
    }

    /** Runs one index, then what was queued behind it, until nothing waits. */
    private async runChain(entry: ProjectEntry, first: Request): Promise<void> {
        let asked: Request | undefined = first;
        while (asked !== undefined) {
            if (entry.wholeFailed) {
                // What a failed index of the whole project left unread is read before anything else is said.
                asked = 'whole';
            }
            const running: RunningIndex = { controller: new AbortController() };
            entry.running = running;
            this.host.changed();
            await this.runOne(entry, asked, running);
            if (entry.running !== running) {
                // Another index took the project over, or the catalog let it go.
                return;
            }
            entry.running = undefined;
            asked = this.disposed || this.entries.get(entry.project.id) !== entry ? undefined : entry.queued;
            entry.queued = undefined;
            this.host.changed();
        }
    }

    private async runOne(entry: ProjectEntry, asked: Request, running: RunningIndex): Promise<void> {
        const files = asked === 'whole' ? undefined : asked;
        const outcome = await settle<DefinitionIndex>(
            () => this.provider.index(
                entry.project,
                { trusted: this.host.trusted(), ...(files ? { files: [...files] } : {}) },
                running.controller.signal
            ),
            running.controller,
            this.timeoutMs
        );
        const current = !this.disposed && entry.running === running && this.entries.get(entry.project.id) === entry;
        if (!current || outcome.kind === 'aborted') {
            return;
        }
        let failure: string | undefined;
        if (outcome.kind === 'answer') {
            if (isIndex(outcome.value)) {
                this.apply(entry, outcome.value, files);
            } else {
                failure = 'the provider answered no index (items and faults)';
            }
        } else if (outcome.kind === 'error') {
            failure = messageOf(outcome.error);
        } else {
            failure = `the index took longer than ${spoken(this.timeoutMs)}`;
        }
        if (failure !== undefined) {
            this.host.log?.(`[dialogram] the definition catalog could not index ${entry.project.label}: ${failure}`);
        }
        if (!files) {
            entry.wholeFailed = failure !== undefined;
        }
        if (entry.failure !== failure) {
            entry.failure = failure;
            this.bump();
        }
    }

    private apply(entry: ProjectEntry, answer: DefinitionIndex, files: Set<string> | undefined): void {
        const canonical = (uri: string | undefined): string | undefined => (uri === undefined ? undefined : this.canon(uri));
        let all: DefinitionItem[];
        let faults: DefinitionFault[];
        let changed: boolean;
        if (!files) {
            all = [...answer.items];
            faults = [...answer.faults];
            changed = !sameItems(entry.all, all) || !sameItems(entry.faults, faults);
        } else {
            const inFiles = (uri: string | undefined): boolean => {
                const spelled = canonical(uri);
                return spelled !== undefined && files.has(spelled);
            };
            // Only the files asked for are compared: the rest is kept as it is.
            const items = answer.items.filter(item => inFiles(item.location?.uri));
            const fileFaults = answer.faults.filter(fault => inFiles(fault.uri));
            changed = !sameItems(entry.all.filter(item => inFiles(item.location?.uri)), items)
                || !sameItems(entry.faults.filter(fault => inFiles(fault.uri)), fileFaults);
            all = changed ? replacedInPlace(entry.all, item => inFiles(item.location?.uri), items) : entry.all;
            faults = changed ? entry.faults.filter(fault => !inFiles(fault.uri)).concat(fileFaults) : entry.faults;
        }
        changed ||= entry.incomplete !== answer.incomplete;
        entry.all = all;
        entry.faults = faults;
        entry.incomplete = answer.incomplete;
        if (!changed) {
            return;
        }
        entry.files = new Set<string>();
        for (const item of all) {
            if (item.location) {
                entry.files.add(this.canon(item.location.uri));
            }
        }
        for (const fault of faults) {
            entry.files.add(this.canon(fault.uri));
        }
        entry.folders = new Set<string>();
        for (const file of entry.files) {
            // Each folder from the file's up to the root, and no further once one is known.
            for (let at = file.lastIndexOf('/'); at > entry.root.length; at = file.lastIndexOf('/', at - 1)) {
                const folder = file.slice(0, at);
                if (!folder.startsWith(`${entry.root}/`) || entry.folders.has(folder)) {
                    break;
                }
                entry.folders.add(folder);
            }
        }
        const kept = new Map<string, DefinitionItem>();
        const duplicates: DefinitionFault[] = [];
        const where = (item: DefinitionItem): string => {
            if (!item.location) {
                return '';
            }
            const path = item.location.uri.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, '');
            return ` (${decoded(path.slice(path.lastIndexOf('/') + 1))}:${item.location.line + 1})`;
        };
        for (const item of all) {
            const first = kept.get(item.id);
            if (first) {
                duplicates.push({
                    uri: item.location?.uri ?? entry.project.root,
                    ...(item.location ? { line: item.location.line } : {}),
                    message: `${item.name} is not shown: ${first.name}${where(first)} has its id, "${item.id}"`
                });
            } else {
                kept.set(item.id, item);
            }
        }
        entry.items = [...kept.values()];
        entry.duplicates = duplicates;
        this.bump();
    }
}

// ---------------------------------------------------------------- the tree

export type CatalogNode =
    | { type: 'project'; id: string; project: DefinitionProject; count: number; children: CatalogNode[] }
    | { type: 'kind'; id: string; kind: DefinitionKind; count: number; project?: DefinitionProject; children: CatalogNode[] }
    | { type: 'item'; id: string; item: DefinitionItem; kind?: DefinitionKind; project: DefinitionProject; showProject: boolean }
    | { type: 'problems'; id: string; children: CatalogNode[] }
    | { type: 'problem'; id: string; problem: CatalogProblem };

export interface CatalogTreeOptions {
    grouping: CatalogGrouping;
    /** The filter as typed; empty for none. */
    filter: string;
}

/** A part of a row's id, so that no two parts can join into another's. */
const part = (text: string): string => encodeURIComponent(text);

/** Whether an item matches the filter: its name, its detail or one of its tags holds the text, in any case. */
export function matchesFilter(item: DefinitionItem, filter: string): boolean {
    const text = filter.trim().toLowerCase();
    if (!text) {
        return true;
    }
    return [item.name, item.detail ?? '', ...(item.tags ?? [])].some(word => word.toLowerCase().includes(text));
}

/** Everything the problems group lists, the project failures first. */
export function catalogProblems(snapshot: CatalogSnapshot): CatalogProblem[] {
    const problems: CatalogProblem[] = [];
    if (snapshot.discoveryFailure !== undefined) {
        problems.push({ message: `The projects could not be found: ${snapshot.discoveryFailure}` });
    }
    for (const entry of snapshot.projects) {
        if (entry.failure !== undefined) {
            problems.push({ message: `${entry.project.label} could not be indexed: ${entry.failure}`, project: entry.project });
        }
    }
    for (const entry of snapshot.projects) {
        const faults = [...entry.faults, ...entry.duplicates].sort((a, b) => a.uri.localeCompare(b.uri) || (a.line ?? 0) - (b.line ?? 0));
        for (const fault of faults) {
            problems.push({
                message: fault.message,
                uri: fault.uri,
                ...(fault.line !== undefined ? { line: fault.line } : {}),
                project: entry.project
            });
        }
    }
    return problems;
}

/** The order `localeCompare` gives, at a fraction of its cost for thousands of rows. */
const collator = new Intl.Collator();

const compareItems = (a: { item: DefinitionItem; project: DefinitionProject }, b: { item: DefinitionItem; project: DefinitionProject }): number =>
    collator.compare(a.item.name, b.item.name) || collator.compare(a.project.label, b.project.label) || collator.compare(a.item.id, b.item.id);

/** The groups of kinds for some items: in the provider's order, a kind it does not list after them, an empty kind left out. */
function kindGroups(
    kinds: readonly DefinitionKind[],
    rows: Array<{ item: DefinitionItem; project: DefinitionProject }>,
    idPrefix: string,
    showProject: boolean,
    project?: DefinitionProject
): CatalogNode[] {
    const byKind = new Map<string, Array<{ item: DefinitionItem; project: DefinitionProject }>>();
    for (const row of rows) {
        const list = byKind.get(row.item.kind) ?? [];
        list.push(row);
        byKind.set(row.item.kind, list);
    }
    const listed = new Set(kinds.map(kind => kind.id));
    const order: DefinitionKind[] = [
        ...kinds,
        ...[...byKind.keys()].filter(id => !listed.has(id)).sort().map(id => ({ id, label: id }))
    ];
    const groups: CatalogNode[] = [];
    for (const kind of order) {
        const members = byKind.get(kind.id);
        if (!members || members.length === 0) {
            continue;
        }
        members.sort(compareItems);
        groups.push({
            type: 'kind',
            id: `${idPrefix}kind/${part(kind.id)}`,
            kind,
            count: members.length,
            ...(project ? { project } : {}),
            children: members.map(({ item, project: owner }) => ({
                type: 'item' as const,
                id: `item/${part(owner.id)}/${part(item.id)}`,
                item,
                kind,
                project: owner,
                showProject
            }))
        });
    }
    return groups;
}

/** The tree's top level, with every child below it. */
export function catalogTree(snapshot: CatalogSnapshot, kinds: readonly DefinitionKind[], options: CatalogTreeOptions): CatalogNode[] {
    const several = snapshot.projects.length > 1;
    const rowsOf = (entry: CatalogProjectSnapshot) =>
        entry.items.filter(item => matchesFilter(item, options.filter)).map(item => ({ item, project: entry.project }));
    const nodes: CatalogNode[] = [];
    if (options.grouping === 'project') {
        const projects = [...snapshot.projects].sort((a, b) => a.project.label.localeCompare(b.project.label));
        for (const entry of projects) {
            const rows = rowsOf(entry);
            const children = kindGroups(kinds, rows, `project/${part(entry.project.id)}/`, false, entry.project);
            if (children.length > 0) {
                nodes.push({ type: 'project', id: `project/${part(entry.project.id)}`, project: entry.project, count: rows.length, children });
            }
        }
    } else {
        nodes.push(...kindGroups(kinds, snapshot.projects.flatMap(rowsOf), '', several));
    }
    const problems = catalogProblems(snapshot);
    if (problems.length > 0) {
        nodes.push({
            type: 'problems',
            id: 'problems',
            children: problems.map((problem, at) => ({ type: 'problem' as const, id: `problem/${at}`, problem }))
        });
    }
    return nodes;
}
