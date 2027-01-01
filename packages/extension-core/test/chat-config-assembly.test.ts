import { describe, expect, it, vi } from 'vitest';

// `profile-runtime` imports `glsp-activation`, which pulls in
// `@eclipse-glsp/vscode-integration` (a CJS `require('vscode')` that escapes the
// vitest alias). `assembleChatRuntimeConfig` is a pure function that never
// touches the GLSP layer, so stub the module out — matching the guard in the
// sibling `profile-runtime-*.test.ts` suites — to import the module cleanly.
vi.mock('../src/extension/diagram/glsp-activation', () => ({
    activateGlspIntegration: vi.fn(async () => ({
        connector: {},
        editorProvider: {},
        executionOverlay: {},
        dispose: () => undefined
    }))
}));

import { assembleChatRuntimeConfig } from '../src/extension/profile-runtime';

function makeProfile(chat: Record<string, any>): any {
    return {
        key: 'mlirViewer',
        displayName: 'MLIR Viewer',
        settingsNamespace: 'mlir',
        commands: {},
        edits: 'read-only',
        chat: { name: 'mlir', fullName: 'MLIR Chat', operationPrefix: 'mlir', ...chat }
    };
}

function makeCapability(): any {
    return {
        slashCommands: [
            { command: 'create-task', description: 'cap', modes: ['build'], handler: async () => ({ success: true }) },
            { command: 'layout', description: 'cap-layout', handler: async () => ({ success: true }) }
        ],
        graphContextProvider: vi.fn(async () => 'capability-graph'),
        postTurnHook: vi.fn(async () => undefined),
        dispose: () => undefined
    };
}

describe('assembleChatRuntimeConfig', () => {
    it('passes the profile chat-only fields through (read-only profile, no capability)', async () => {
        const tools = [{ name: 't', description: 'd', inputSchema: {}, handler: () => 'x' }];
        const turn = async () => [{ type: 'text', text: 'turn' }];
        const selection = { render: () => 'sel' };
        const slash = [{ command: 'explain', description: 'Explain an op' }];
        const cfg = assembleChatRuntimeConfig(
            makeProfile({ tools, turnContextProvider: turn, selectionContext: selection, slashCommands: slash, graphContextProvider: async () => 'profile-graph' }),
            undefined
        );
        expect(cfg.key).toBe('mlirViewer');
        expect(cfg.displayName).toBe('MLIR Chat');
        expect(cfg.settingsSection).toBe('mlir.chat');
        // The profile's tools come through in order, followed by the
        // platform's own `list_viewer_editors` — "what can open this file" is a
        // question about the EDITOR rather than about any product's graph, so
        // the platform answers it for every profile instead of each shell
        // contributing its own copy.
        expect(cfg.tools?.slice(0, tools.length)).toEqual(tools);
        expect(cfg.tools?.map(t => t.name)).toContain('list_viewer_editors');
        expect(cfg.turnContextProvider).toBe(turn);
        expect(cfg.selectionContext).toBe(selection);
        expect(cfg.slashCommands).toEqual(slash);
        await expect(Promise.resolve(cfg.graphContextProvider!('/f.mlir'))).resolves.toBe('profile-graph');
        expect(cfg.postTurnHook).toBeUndefined();
    });

    it('the profile field wins over the capability graph provider when set', async () => {
        // A profile that renders its own graph context (a summary by reference)
        // is heard; without one the capability's JSON export is the fallback.
        const cfg = assembleChatRuntimeConfig(
            makeProfile({ graphContextProvider: async () => 'profile-graph' }),
            makeCapability()
        );
        await expect(Promise.resolve(cfg.graphContextProvider!('/f.py'))).resolves.toBe('profile-graph');
        const fallback = assembleChatRuntimeConfig(makeProfile({}), makeCapability());
        await expect(Promise.resolve(fallback.graphContextProvider!('/f.py'))).resolves.toBe('capability-graph');
    });

    it('slash merge: capability first, profile appended (so profile can override by name)', () => {
        const cfg = assembleChatRuntimeConfig(
            makeProfile({ slashCommands: [{ command: 'layout', description: 'profile-layout' }] }),
            makeCapability()
        );
        expect(cfg.slashCommands!.map(c => c.command)).toEqual(['create-task', 'layout', 'layout']);
        expect(cfg.slashCommands![2].description).toBe('profile-layout');
    });

    it('slash merge: the platform\'s own commands after the capability\'s, before the profile\'s', () => {
        const untangle = { command: 'untangle', description: 'platform' };
        const withCapability = assembleChatRuntimeConfig(
            makeProfile({ slashCommands: [{ command: 'explain', description: 'profile' }] }),
            makeCapability(),
            undefined,
            [untangle]
        );
        expect(withCapability.slashCommands!.map(c => c.command)).toEqual(['create-task', 'layout', 'untangle', 'explain']);
        // A product with no edit backend (read-only) is offered them too.
        const readOnly = assembleChatRuntimeConfig(makeProfile({}), undefined, undefined, [untangle]);
        expect(readOnly.slashCommands).toEqual([untangle]);
    });

    it('a declared ACP connector becomes the runtime\'s agent resolver; none means opencode', () => {
        const declared = assembleChatRuntimeConfig(makeProfile({ acpConnector: { settingKey: 'acp.connector', files: { user: 'r/connectors.toml', workspace: '.r/connectors.toml' } } }), undefined);
        expect(typeof declared.acpAgent).toBe('function');
        const plain = assembleChatRuntimeConfig(makeProfile({}), undefined);
        expect(plain.acpAgent).toBeUndefined();
    });

    it('absent optional fields stay undefined', () => {
        const cfg = assembleChatRuntimeConfig(makeProfile({}), undefined);
        // `tools` is the one optional that is no longer absent: the platform
        // always contributes the viewer-editor tool. Note what this implies —
        // a profile with no tools of its own now has a non-empty list, so the
        // chat runtime will start its MCP server (still subject to the
        // `chat.enableMcpTools` setting). Every shipped profile already
        // contributed tools, so nothing changes in practice.
        expect(cfg.tools?.map(t => t.name)).toEqual(['list_viewer_editors']);
        expect(cfg.turnContextProvider).toBeUndefined();
        expect(cfg.selectionContext).toBeUndefined();
        expect(cfg.slashCommands).toEqual([]);
    });

    it('threads the GLSP-MCP url and its key and marks glspMcpEnabled when the profile opts in', () => {
        const profile = { ...makeProfile({}), mcp: { enabled: true } };
        const headers = { Authorization: 'Bearer the-key' };
        const cfg = assembleChatRuntimeConfig(profile, undefined, 'http://127.0.0.1:5123/mcp', [], headers);
        expect(cfg.glspMcpEnabled).toBe(true);
        expect(cfg.mcpServerUrl).toBe('http://127.0.0.1:5123/mcp');
        expect(cfg.mcpServerHeaders).toEqual(headers);
    });

    it('leaves glspMcpEnabled false when the profile omits mcp (0.4.x parity)', () => {
        const cfg = assembleChatRuntimeConfig(makeProfile({}), undefined, undefined);
        expect(cfg.glspMcpEnabled).toBe(false);
        expect(cfg.mcpServerUrl).toBeUndefined();
    });
});
