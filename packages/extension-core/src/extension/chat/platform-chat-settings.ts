/**
 * The platform's chat settings, read under the namespace of the product.
 *
 * Three chat settings belong to the platform, not to a product:
 * `useGlspMcp` (the chat edits through the tools of the diagram),
 * `autoLayoutAfterEdits` (the diagram is laid out again after the edits of
 * the agent) and `opencodeCodeMode` (opencode 2 keeps its Code Mode). The
 * Dialogram extension declares them as `dialogram.chat.<key>`. A product
 * that bundles the platform cannot declare that key too, since VS Code
 * takes one declaration of a key and warns about the rest, so each product
 * declares them as `<ns>.chat.<key>`, beside its other chat settings.
 *
 * Read here as VS Code reads one key: the narrowest scope that sets either
 * decides (folder, then workspace, then user). In it, `<ns>.chat.<key>`
 * when it is set there, else `dialogram.chat.<key>`. Set in no scope, the
 * default `<ns>.chat.<key>` has (the product's declared default, or the
 * platform's). A person who set the old key keeps what they set until they
 * set the product's own, and a workspace that turns the old key off is not
 * overruled by the product's key in the user settings.
 *
 * Language-specific values (`"[lang]": {…}`) are not read: the sections
 * are asked for with no language, as `get` reads them.
 */
import * as vscode from 'vscode';

/**
 * The section the Dialogram extension declares the platform's chat settings
 * in. Shared by every reader of a platform chat setting so the key is
 * spelled in one place.
 */
export const CORE_CHAT_SECTION = 'dialogram.chat';

/** The platform's chat settings, each with its default. */
export const PLATFORM_CHAT_SETTINGS = {
    useGlspMcp: true,
    autoLayoutAfterEdits: false,
    opencodeCodeMode: false
} as const;

export type PlatformChatSetting = keyof typeof PLATFORM_CHAT_SETTINGS;

/** The section a product's chat settings are in: `<ns>.chat`. */
export function productChatSection(settingsNamespace: string): string {
    return `${settingsNamespace}.chat`;
}

/** A settings section as `getConfiguration` gives it; a test's stand-in may have no `inspect`. */
type Section = Pick<vscode.WorkspaceConfiguration, 'get'> & Partial<Pick<vscode.WorkspaceConfiguration, 'inspect'>>;

/** The scopes a person sets a key in, narrowest first. */
const SCOPES = ['workspaceFolderValue', 'workspaceValue', 'globalValue'] as const;
type Scope = (typeof SCOPES)[number];

/**
 * Whether the person set `key` in `section` at `scope`, not only by a
 * default. A test's stand-in with no `inspect` has it set at user level
 * when it gives a value with no default asked.
 */
function isSetAt(section: Section, key: string, scope: Scope): boolean {
    if (typeof section.inspect !== 'function') {
        return scope === 'globalValue' && section.get(key) !== undefined;
    }
    return section.inspect(key)?.[scope] !== undefined;
}

/**
 * The section that decides `key` for the product whose chat settings are
 * under `chatSection` (`<ns>.chat`): in the narrowest scope that sets the
 * key in either, its own when set there, else `dialogram.chat`; its own when
 * no scope sets it. Without a product section, `dialogram.chat`.
 */
function decidingSection(chatSection: string | undefined, key: PlatformChatSetting): { name: string; section: Section } {
    const core = { name: CORE_CHAT_SECTION, section: vscode.workspace.getConfiguration(CORE_CHAT_SECTION) as Section };
    if (!chatSection) {
        return core;
    }
    const own = { name: chatSection, section: vscode.workspace.getConfiguration(chatSection) as Section };
    for (const scope of SCOPES) {
        if (isSetAt(own.section, key, scope)) {
            return own;
        }
        if (isSetAt(core.section, key, scope)) {
            return core;
        }
    }
    return own;
}

/** The value of a platform chat setting for the product whose chat section is `chatSection` (`<ns>.chat`). */
export function platformChatSetting(chatSection: string | undefined, key: PlatformChatSetting): boolean {
    return decidingSection(chatSection, key).section.get<boolean>(key, PLATFORM_CHAT_SETTINGS[key]) ?? PLATFORM_CHAT_SETTINGS[key];
}

/** The full name of the setting that decides `key`, for a message that tells the person which to change. */
export function platformChatSettingName(chatSection: string | undefined, key: PlatformChatSetting): string {
    return `${decidingSection(chatSection, key).name}.${key}`;
}
