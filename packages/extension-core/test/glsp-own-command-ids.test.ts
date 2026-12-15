/**
 * A profile command with one of GLSP's own ids is refused when the profile
 * activates, before anything is created or registered. GLSP registers
 * `<key>.fit`, `.center`, `.layout`, `.selectAll` and `.exportAsSVG` for the
 * profile's diagrams, and VS Code refused the profile's own registration of
 * the same id half way through the activation ("command already exists").
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagramProfile } from '../src/api';

const hoisted = vi.hoisted(() => ({ reached: vi.fn() }));

// The first step of the activation after the check. Reaching it is going on as
// before; it ends the activation there, so nothing heavier runs.
vi.mock('../src/extension/diagram/marked-sources-vscode', () => ({
    registerMarkedSources: (...args: unknown[]) => {
        hoisted.reached(...args);
        throw new Error('past the check');
    },
    openabilityOf: () => undefined
}));
vi.mock('@eclipse-glsp/vscode-integration', () => ({
    GlspEditorProvider: class {},
    GlspVscodeConnector: class {},
    configureDefaultCommands: vi.fn()
}));

const { activateGlspIntegration } = await import('../src/extension/diagram/glsp-activation');

function context() {
    return { subscriptions: [] as { dispose(): void }[] } as any;
}

/** A profile keyed `flow`, its command ids spelled as the toolkit spells them, `given` over them. */
function profile(given: Partial<Record<string, string>> = {}): DiagramProfile {
    const members = [
        'openDiagram', 'openDiagramSplit', 'layoutDiagram', 'refreshDiagramModel', 'renameEntityByName',
        'undo', 'redo', 'fitToScreen', 'center', 'exportSvg', 'toggleGrid', 'setQueueTraceVisible',
        'layoutDiagramIfNeeded'
    ];
    const commands = { ...Object.fromEntries(members.map(member => [member, `flow.glsp.${member}`])), ...given };
    return {
        key: 'flow',
        displayName: 'Flow',
        settingsNamespace: 'flow',
        customEditorViewType: 'flow.diagram',
        glspClientId: 'flow.client',
        glspClientName: 'flow',
        commands: commands as unknown as DiagramProfile['commands'],
        edits: 'read-only',
        modelSource: () => ({ getGraph: async () => undefined })
    };
}

afterEach(() => {
    hoisted.reached.mockClear();
});

describe('a profile command with one of GLSP\'s own ids', () => {
    it.each([
        ['center', 'flow.center'],
        ['fitToScreen', 'flow.fit'],
        ['layoutDiagram', 'flow.layout'],
        ['exportSvg', 'flow.exportAsSVG'],
        ['toggleGrid', 'flow.selectAll']
    ])('is refused at activation, commands.%s as %s, before anything is created or registered', async (member, id) => {
        const ctx = context();
        await expect(activateGlspIntegration(ctx, profile({ [member]: id }))).rejects.toThrow(
            `Flow: commands.${member} is '${id}', which is GLSP's own command for this profile's diagrams; `
            + `give commands.${member} another id.`
        );
        expect(hoisted.reached).not.toHaveBeenCalled();
        expect(ctx.subscriptions).toEqual([]);
    });

    it('is not in a profile that has none, which goes on as before', async () => {
        await expect(activateGlspIntegration(context(), profile())).rejects.toThrow('past the check');
        expect(hoisted.reached).toHaveBeenCalledTimes(1);
    });

    it('is let through in a deprecated member, which nothing registers', async () => {
        await expect(activateGlspIntegration(context(), profile({ chatAddViewerTask: 'flow.layout' }))).rejects.toThrow('past the check');
        expect(hoisted.reached).toHaveBeenCalledTimes(1);
    });

    it('is another product\'s, under another key, and goes on as before', async () => {
        await expect(activateGlspIntegration(context(), profile({ center: 'other.center' }))).rejects.toThrow('past the check');
        expect(hoisted.reached).toHaveBeenCalledTimes(1);
    });
});
