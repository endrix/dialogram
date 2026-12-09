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
 * Read here: `<ns>.chat.<key>` when it is set, else `dialogram.chat.<key>`
 * when it is set, else the default `<ns>.chat.<key>` has (the product's
 * declared default, or the platform's). A person who set the old key keeps
 * what they set until they set the product's own.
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

/** A settings section as `getConfiguration` gives it; a test's stand-in may have no `inspect`. */
type Section = Pick<vscode.WorkspaceConfiguration, 'get'> & Partial<Pick<vscode.WorkspaceConfiguration, 'inspect'>>;

/**
 * Whether the person set `key` in `section`: in the user, workspace or
 * folder settings, not only by a default. A stand-in with no `inspect` has
 * it set when it gives a value with no default asked.
 */
function isSet(section: Section, key: string): boolean {
    if (typeof section.inspect !== 'function') {
        return section.get(key) !== undefined;
    }
    const where = section.inspect(key);
    return !!where && [where.globalValue, where.workspaceValue, where.workspaceFolderValue].some(value => value !== undefined);
}

/**
 * The section that decides `key` for the product whose chat settings are
 * under `chatSection` (`<ns>.chat`): its own when the person set the key
 * there, else `dialogram.chat` when the person set it there, else its own.
 * Without a product section, `dialogram.chat`.
 */
function decidingSection(chatSection: string | undefined, key: PlatformChatSetting): { name: string; section: Section } {
    const core = { name: CORE_CHAT_SECTION, section: vscode.workspace.getConfiguration(CORE_CHAT_SECTION) as Section };
    if (!chatSection) {
        return core;
    }
    const own = { name: chatSection, section: vscode.workspace.getConfiguration(chatSection) as Section };
    if (isSet(own.section, key) || !isSet(core.section, key)) {
        return own;
    }
    return core;
}

/** The value of a platform chat setting for the product whose chat section is `chatSection` (`<ns>.chat`). */
export function platformChatSetting(chatSection: string | undefined, key: PlatformChatSetting): boolean {
    return decidingSection(chatSection, key).section.get<boolean>(key, PLATFORM_CHAT_SETTINGS[key]) ?? PLATFORM_CHAT_SETTINGS[key];
}

/** The full name of the setting that decides `key`, for a message that tells the person which to change. */
export function platformChatSettingName(chatSection: string | undefined, key: PlatformChatSetting): string {
    return `${decidingSection(chatSection, key).name}.${key}`;
}
