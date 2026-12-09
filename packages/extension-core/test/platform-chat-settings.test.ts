import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import {
    CORE_CHAT_SECTION,
    PLATFORM_CHAT_SETTINGS,
    platformChatSetting,
    platformChatSettingName
} from '../src/extension/chat/platform-chat-settings';

/**
 * Settings as a person wrote them, by section and key (`settings.json`),
 * plus the defaults the manifests declare. `get` answers what is set, else
 * the declared default, else the default asked; `inspect` tells them apart.
 */
function settings(
    set: Record<string, Record<string, unknown>>,
    declared: Record<string, Record<string, unknown>> = {},
    workspace: Record<string, Record<string, unknown>> = {}
) {
    vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(((section?: string) => ({
        get: (key: string, fallback?: unknown) =>
            workspace[section ?? '']?.[key] ?? set[section ?? '']?.[key] ?? declared[section ?? '']?.[key] ?? fallback,
        inspect: (key: string) => ({
            key: `${section}.${key}`,
            defaultValue: declared[section ?? '']?.[key],
            globalValue: set[section ?? '']?.[key],
            workspaceValue: workspace[section ?? '']?.[key]
        })
    })) as any);
}

afterEach(() => vi.restoreAllMocks());

describe('the platform chat settings, read under the namespace of the product', () => {
    it('reads the product\'s own key when the person set it', () => {
        settings({ 'acme.chat': { useGlspMcp: false }, [CORE_CHAT_SECTION]: { useGlspMcp: true } });
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(false);
        expect(platformChatSettingName('acme.chat', 'useGlspMcp')).toBe('acme.chat.useGlspMcp');
    });

    it('falls back to the dialogram key a person set before the product had its own', () => {
        settings({ [CORE_CHAT_SECTION]: { autoLayoutAfterEdits: true } });
        expect(platformChatSetting('acme.chat', 'autoLayoutAfterEdits')).toBe(true);
        expect(platformChatSettingName('acme.chat', 'autoLayoutAfterEdits')).toBe('dialogram.chat.autoLayoutAfterEdits');
    });

    it('takes the default the product declares when neither is set, not the dialogram default', () => {
        settings({}, { 'acme.chat': { useGlspMcp: false }, [CORE_CHAT_SECTION]: { useGlspMcp: true } });
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(false);
        expect(platformChatSettingName('acme.chat', 'useGlspMcp')).toBe('acme.chat.useGlspMcp');
    });

    it('takes the platform default when nobody declares or sets the key', () => {
        settings({});
        for (const key of Object.keys(PLATFORM_CHAT_SETTINGS) as Array<keyof typeof PLATFORM_CHAT_SETTINGS>) {
            expect(platformChatSetting('acme.chat', key)).toBe(PLATFORM_CHAT_SETTINGS[key]);
        }
    });

    it('reads dialogram.chat alone without a product section', () => {
        settings({ 'acme.chat': { opencodeCodeMode: true }, [CORE_CHAT_SECTION]: { opencodeCodeMode: false } });
        expect(platformChatSetting(undefined, 'opencodeCodeMode')).toBe(false);
        expect(platformChatSettingName(undefined, 'opencodeCodeMode')).toBe('dialogram.chat.opencodeCodeMode');
    });

    it('lets the narrowest scope decide: a workspace that turns the old key off is not overruled from the user settings', () => {
        settings({ 'acme.chat': { useGlspMcp: true } }, {}, { [CORE_CHAT_SECTION]: { useGlspMcp: false } });
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(false);
        expect(platformChatSettingName('acme.chat', 'useGlspMcp')).toBe('dialogram.chat.useGlspMcp');
        // In one scope, the product's key wins.
        settings({}, {}, { 'acme.chat': { useGlspMcp: true }, [CORE_CHAT_SECTION]: { useGlspMcp: false } });
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(true);
    });

    it('keeps one product\'s key out of another product', () => {
        settings({ 'acme.chat': { useGlspMcp: false } });
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(false);
        expect(platformChatSetting('other.chat', 'useGlspMcp')).toBe(true);
    });

    it('takes a stand-in without inspect: a value given with no default asked is set', () => {
        vi.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(((section?: string) => ({
            get: (key: string, fallback?: unknown) => (section === CORE_CHAT_SECTION && key === 'useGlspMcp' ? false : fallback)
        })) as any);
        expect(platformChatSetting('acme.chat', 'useGlspMcp')).toBe(false);
    });
});
