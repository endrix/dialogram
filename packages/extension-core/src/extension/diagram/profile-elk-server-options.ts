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
    return {
        engine: ENGINES.includes(engine as LayoutEngineChoice) ? (engine as LayoutEngineChoice) : 'auto',
        jar: path.resolve(extensionPath, profile.elkServer.jar),
        javaPath: read<string>('javaPath') || undefined,
        javaOpts: read<string>('javaOpts') || DEFAULT_ELK_SERVER_JAVA_OPTS,
        timeoutMs: typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined,
        // The product's own, not a setting: they belong to the options it lays out with.
        ...(profile.elkServer.rates ? { rates: profile.elkServer.rates } : {})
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
