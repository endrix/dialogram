/**
 * The ELK server options: the product's jar, the person's settings.
 *
 * Nothing without a jar in the profile, so a product that ships none never
 * starts Java. With one, the jar resolves against the extension's root and
 * the settings pick the engine and the JVM, with `auto` and a 2 GB heap when
 * they are unset or nonsense. A former key the product names is read while
 * the new one is not set, and only then.
 */
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_ELK_SERVER_JAVA_OPTS,
    composeElkServerOptions,
    elkServerOptionsOf,
    formerElkServerKeysInUse,
    isSetIn,
    type SettingsSection
} from '../src/extension/diagram/profile-elk-server-options';

const settings = (values: Record<string, unknown>) => <T>(key: string): T | undefined => values[key] as T | undefined;
const setIn = (values: Record<string, unknown>) => (key: string): boolean => key in values;

describe('composeElkServerOptions', () => {
    it('is nothing for a product that ships no server', () => {
        expect(composeElkServerOptions({}, '/ext', settings({ 'layout.engine': 'elk-server' }), setIn({ 'layout.engine': 'elk-server' }))).toBeUndefined();
    });

    it('resolves the jar against the extension and defaults the rest', () => {
        expect(composeElkServerOptions({ elkServer: { jar: 'resources/elk.jar' } }, '/ext', settings({}), setIn({}))).toEqual({
            engine: 'auto',
            jar: path.resolve('/ext', 'resources/elk.jar'),
            javaPath: undefined,
            javaOpts: DEFAULT_ELK_SERVER_JAVA_OPTS,
            timeoutMs: undefined
        });
    });

    it('takes the person’s engine, JVM and timeout, and ignores an engine it does not know', () => {
        const values = {
            'layout.engine': 'elkjs',
            'layout.javaPath': '/opt/java/bin/java',
            'layout.javaOpts': '-Xmx6g',
            'layout.serverTimeoutMs': 30000
        };
        const chosen = composeElkServerOptions({ elkServer: { jar: '/abs/elk.jar' } }, '/ext', settings(values), setIn(values));
        const nonsense = { 'layout.engine': 'graphviz' };
        const unknown = composeElkServerOptions({ elkServer: { jar: '/abs/elk.jar' } }, '/ext', settings(nonsense), setIn(nonsense));

        expect(chosen).toMatchObject({ engine: 'elkjs', jar: '/abs/elk.jar', javaPath: '/opt/java/bin/java', javaOpts: '-Xmx6g', timeoutMs: 30000 });
        expect(unknown?.engine).toBe('auto');
    });

    it('hands on the rates of a product that measured its own layout, and names none for one that did not', () => {
        const rates = {
            elkjs: { msPerSpanUnit: 1.4, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0.02 },
            'elk-server': { msPerSpanUnit: 0.16, msPerSpanUnitSquared: 0, msPerNode: 4.5, msPerNodeSquared: 0 }
        };
        const measured = composeElkServerOptions({ elkServer: { jar: '/abs/elk.jar', rates } }, '/ext', settings({}), setIn({}));
        const platform = composeElkServerOptions({ elkServer: { jar: '/abs/elk.jar' } }, '/ext', settings({}), setIn({}));

        expect(measured?.rates).toBe(rates);
        expect(platform).not.toHaveProperty('rates');
    });

    it('leaves out rates that cannot price a layout, and says so: an engine missing, a rate that is no number', () => {
        const elkjs = { msPerSpanUnit: 1.4, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0.02 };
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const compose = (rates: unknown): unknown =>
                composeElkServerOptions({ elkServer: { jar: '/abs/elk.jar', rates: rates as never } }, '/ext', settings({}), setIn({}));

            expect(compose({ elkjs })).not.toHaveProperty('rates');
            expect(compose({ elkjs, 'elk-server': { ...elkjs, msPerNode: Number.NaN } })).not.toHaveProperty('rates');
            expect(compose({ elkjs, 'elk-server': { ...elkjs, msPerNode: -1 } })).not.toHaveProperty('rates');
            expect(compose({ elkjs, 'elk-server': { msPerSpanUnit: 1 } })).not.toHaveProperty('rates');
            // The optional ones: a rate that is no number would make every estimate one too, and refuse nothing.
            const none = { msPerSpanUnit: 0, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0 };
            for (const besides of [{ msPerNodeCubed: Number.NaN }, { msPerNodeCubed: -1 }, { unconnected: {} }, { unconnected: null }, { unconnected: { msPerNode: -1 } }, { unconnected: { msPerNode: 1, upTo: Number.NaN } }]) {
                expect(compose({ elkjs: { ...elkjs, ...besides }, 'elk-server': elkjs }), JSON.stringify(besides)).not.toHaveProperty('rates');
            }
            for (const besides of [{ msPerNodeCubed: 2e-6 }, { ...elkjs, unconnected: { msPerNode: 1 } }, { ...elkjs, unconnected: { msPerNode: 1, upTo: 1500 } }]) {
                expect(compose({ elkjs: { ...none, ...besides }, 'elk-server': elkjs }), JSON.stringify(besides)).toHaveProperty('rates');
            }
            expect(compose(null)).not.toHaveProperty('rates');
            // All zero prices every graph at nothing.
            const zero = { msPerSpanUnit: 0, msPerSpanUnitSquared: 0, msPerNode: 0, msPerNodeSquared: 0 };
            expect(compose({ elkjs: zero, 'elk-server': elkjs })).not.toHaveProperty('rates');
            expect(warned).toHaveBeenCalledTimes(12);
            expect(String(warned.mock.calls[0][0])).toContain('elkServer.rates');
        } finally {
            warned.mockRestore();
        }
    });
});

describe('former keys', () => {
    const profile = {
        elkServer: {
            jar: '/abs/elk.jar',
            formerKeys: { engine: 'elk.layoutEngine', javaOpts: 'elk.javaOpts', serverTimeoutMs: 'elk.serverTimeoutMs' }
        }
    };

    /** A settings section: what the person set, over the product's defaults. */
    function section(set: Record<string, unknown>, defaults: Record<string, unknown> = {}): SettingsSection {
        return {
            get: <T>(key: string) => (key in set ? set[key] : defaults[key]) as T | undefined,
            inspect: <T>(key: string) => (key in set ? { globalValue: set[key] as T } : {})
        };
    }

    it('reads a former key the person set while the new one is not', () => {
        const options = elkServerOptionsOf(profile, '/ext', section(
            { 'elk.layoutEngine': 'elk-server', 'elk.serverTimeoutMs': 5000 },
            { 'layout.engine': 'auto', 'layout.javaOpts': '-Xmx8g' }
        ));
        expect(options).toMatchObject({ engine: 'elk-server', timeoutMs: 5000, javaOpts: '-Xmx8g' });
    });

    it('takes the new key when the person set it, whatever the former one says', () => {
        const options = elkServerOptionsOf(profile, '/ext', section(
            { 'layout.engine': 'elkjs', 'elk.layoutEngine': 'elk-server' },
            { 'layout.engine': 'auto' }
        ));
        expect(options?.engine).toBe('elkjs');
    });

    it('leaves a former key alone when only its default is there', () => {
        const options = elkServerOptionsOf(profile, '/ext', section({}, { 'layout.engine': 'elkjs', 'elk.layoutEngine': 'elk-server' }));
        expect(options?.engine).toBe('elkjs');
    });

    it('reads no former key for a setting the product named none for', () => {
        const options = elkServerOptionsOf(profile, '/ext', section({ 'elk.javaPath': '/old/java' }));
        expect(options?.javaPath).toBeUndefined();
    });

    it('lists the former keys read, beside their new names, and not one set beside its new key', () => {
        const set = section({ 'elk.layoutEngine': 'elkjs', 'layout.javaOpts': '-Xmx4g', 'elk.javaOpts': '-Xmx1g' });
        expect(formerElkServerKeysInUse(profile, key => isSetIn(set, key))).toEqual([{ former: 'elk.layoutEngine', key: 'layout.engine' }]);
        expect(formerElkServerKeysInUse({ elkServer: { jar: '/abs/elk.jar' } }, () => true)).toEqual([]);
    });

    it('counts a value set for the user, a workspace or a folder, and not a default or one language', () => {
        const where = (values: Record<string, unknown>): SettingsSection => ({ get: () => undefined, inspect: () => values });
        expect(isSetIn(where({ globalValue: 'elkjs' }), 'k')).toBe(true);
        expect(isSetIn(where({ workspaceFolderValue: 'elkjs' }), 'k')).toBe(true);
        expect(isSetIn(where({ globalLanguageValue: 'elkjs' }), 'k')).toBe(false);
        expect(isSetIn(where({ defaultValue: 'auto' }), 'k')).toBe(false);
        expect(isSetIn({ get: () => undefined, inspect: () => undefined }, 'k')).toBe(false);
    });
});
