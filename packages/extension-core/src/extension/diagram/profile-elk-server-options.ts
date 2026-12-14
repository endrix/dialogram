/**
 * Pure assembly of the ELK server options the diagram server lays out with.
 *
 * The product says where its jar is (`DiagramProfile.elkServer`); the person
 * says which engine and which JVM, in the product's settings
 * (`<settingsNamespace>.layout.*`). The rates of a product that measured its
 * own layout (`elkServer.rates`) go through as they are. Read once, when the diagram server starts:
 * a change takes effect after a window reload.
 *
 * A product that renamed these settings names the keys it used before
 * (`elkServer.formerKeys`): a former key the person has set is read while the
 * new one is not.
 */
import * as path from 'node:path';
import type { DiagramProfile, ElkServerSettingName } from '../../api';
import type { ElkServerOptions, LayoutEngineChoice } from '@dialogram/diagram-server';

const ENGINES: readonly LayoutEngineChoice[] = ['auto', 'elkjs', 'elk-server'];

/** The key of each setting, under the product's namespace. */
const KEYS: Readonly<Record<ElkServerSettingName, string>> = {
    engine: 'layout.engine',
    javaPath: 'layout.javaPath',
    javaOpts: 'layout.javaOpts',
    serverTimeoutMs: 'layout.serverTimeoutMs'
};

/** JVM options when the setting is empty: enough heap for a few thousand nodes. */
export const DEFAULT_ELK_SERVER_JAVA_OPTS = '-Xmx2g';

const ENGINE_NAMES = ['elkjs', 'elk-server'] as const;
const RATE_NAMES = ['msPerSpanUnit', 'msPerSpanUnitSquared', 'msPerNode', 'msPerNodeSquared'] as const;

/**
 * The rates a profile names, when they can price a layout: both engines, each
 * with its four rates and the ones it may have besides, finite, not negative
 * and not all zero. A profile reaches the
 * platform across the extension API, from code no compiler of ours has seen.
 * Rates with one missing would fail every layout, and one that is not a
 * number would make every estimate one too: no graph would go to the server,
 * and none would be refused. Such rates are said once and left out, and the
 * layouts are priced with the rates of the platform.
 */
export function usableRates(rates: unknown): ElkServerOptions['rates'] {
    if (rates === undefined) {
        return undefined;
    }
    const usable = ENGINE_NAMES.every(engine => {
        const ofEngine = (rates as Record<string, unknown> | null)?.[engine] as Record<string, unknown> | undefined;
        const apart = ofEngine?.unconnected as Record<string, unknown> | undefined;
        // What grows with the graph, and then the price and the bound of the nodes without an edge.
        const growing = [...RATE_NAMES.map(name => ofEngine?.[name]), ofEngine?.msPerNodeCubed ?? 0];
        const others = apart === undefined ? [] : [apart?.msPerNode, apart?.upTo ?? 0];
        // Rates that are all zero price every graph at nothing: none would go to the server, and none be refused.
        return [...growing, ...others].every(rate => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0) && growing.some(rate => (rate as number) > 0);
    });
    if (!usable) {
        console.warn('[dialogram layout] the layout rates of the profile (elkServer.rates) are not numbers of zero or more, one of them above zero, for each of elkjs and elk-server: layouts are priced with the rates of the platform');
        return undefined;
    }
    return rates as ElkServerOptions['rates'];
}

/** The rates of a profile are declared in the API beside the ones the diagram server reads: one shape, both ways. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const RATES_ARE_ONE_SHAPE: Same<NonNullable<NonNullable<DiagramProfile['elkServer']>['rates']>, NonNullable<ElkServerOptions['rates']>> = true;
void RATES_ARE_ONE_SHAPE;

/**
 * `setting` answers a key's value, its default included; `isSet` whether the
 * person set it, which a default does not count as (`isSetIn`). Both are
 * needed: a product's default for a new key must not hide a former key the
 * person set.
 */
export function composeElkServerOptions(
    profile: Pick<DiagramProfile, 'elkServer'>,
    extensionPath: string,
    setting: <T>(key: string) => T | undefined,
    isSet: (key: string) => boolean
): ElkServerOptions | undefined {
    if (!profile.elkServer?.jar) {
        return undefined;
    }
    const read = <T>(name: ElkServerSettingName): T | undefined => {
        const key = KEYS[name];
        const former = profile.elkServer?.formerKeys?.[name];
        return former && !isSet(key) && isSet(former) ? setting<T>(former) : setting<T>(key);
    };
    const engine = read<string>('engine');
    const timeoutMs = read<number>('serverTimeoutMs');
    const rates = usableRates(profile.elkServer.rates);
    return {
        engine: ENGINES.includes(engine as LayoutEngineChoice) ? (engine as LayoutEngineChoice) : 'auto',
        jar: path.resolve(extensionPath, profile.elkServer.jar),
        javaPath: read<string>('javaPath') || undefined,
        javaOpts: read<string>('javaOpts') || DEFAULT_ELK_SERVER_JAVA_OPTS,
        timeoutMs: typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined,
        // The product's own, not a setting: they belong to the options it lays out with.
        ...(rates ? { rates } : {})
    };
}

/**
 * The former keys read because the person set them and not the new ones,
 * each beside the key that now names it. A former key set beside its new
 * one is not read, and is not listed.
 */
export function formerElkServerKeysInUse(
    profile: Pick<DiagramProfile, 'elkServer'>,
    isSet: (key: string) => boolean
): Array<{ former: string; key: string }> {
    const formerKeys = profile.elkServer?.formerKeys ?? {};
    return (Object.keys(KEYS) as ElkServerSettingName[]).flatMap(name => {
        const former = formerKeys[name];
        return former && isSet(former) && !isSet(KEYS[name]) ? [{ former, key: KEYS[name] }] : [];
    });
}

/**
 * A section of settings, as `vscode.workspace.getConfiguration(namespace)`
 * answers: a value, its default included, and where it was set.
 */
export interface SettingsSection {
    get<T>(key: string): T | undefined;
    inspect<T>(key: string): Partial<Record<'globalValue' | 'workspaceValue' | 'workspaceFolderValue', T>> | undefined;
}

/**
 * Whether a person set a key for the user, the workspace or a folder, rather
 * than leaving its default. A value set for one language only is not counted:
 * the section is read without a language, so `get` would not answer it.
 */
export function isSetIn(section: SettingsSection, key: string): boolean {
    const where = section.inspect(key);
    return !!where && [where.globalValue, where.workspaceValue, where.workspaceFolderValue].some(value => value !== undefined);
}

/**
 * The ELK server options of a profile, read from its settings section: the
 * ones the diagram server lays out with, for a product's own code that weighs
 * what a layout will cost on the engine chosen.
 */
export function elkServerOptionsOf(
    profile: Pick<DiagramProfile, 'elkServer'>,
    extensionPath: string,
    section: SettingsSection
): ElkServerOptions | undefined {
    return composeElkServerOptions(profile, extensionPath, key => section.get(key), key => isSetIn(section, key));
}
