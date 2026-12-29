// @vitest-environment happy-dom
/**
 * The run controls of the palette's header, as a page draws them: the words
 * of Run and Stop and the eye are the product's to say (`clientBehavior.run`),
 * and as they were for a product that says nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductClientBehavior } from '@dialogram/shared';
import { installToolPaletteHeaderControls } from '../src/tool-palette-header-controls';
import { VscodeUi } from '../src/vscode-ui';

const STORED = 'dialogram.queueTraceVisible';
const EYE = 'Hide what the run put on the edges (tokens, queue sizes)';

let commands: Array<[string, unknown]>;

beforeEach(() => {
    commands = [];
    vi.spyOn(VscodeUi.instance, 'executeCommand').mockImplementation(async (command: string, args?: unknown[]) => void commands.push([command, args?.[0]]));
});

afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
    localStorage.clear();
    document.body.className = '';
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

/** The header's icons for a product that says `run`, with a run driver behind it or not. */
function header(run?: unknown, runDriver = true): HTMLElement[] {
    const said = run === undefined ? {} : { run: run as ProductClientBehavior['run'] };
    (globalThis as any).diagramIdentifier = { clientBehavior: { ...said, runDriver } };
    document.body.innerHTML = '<div class="tool-palette"><div class="palette-header"><div class="header-tools">'
        + '<i class="codicon codicon-screen-normal"></i><i class="codicon codicon-search"></i></div></div></div>';
    installToolPaletteHeaderControls();
    // The Running agents panel's button (after Stop) has words of its own: running-agents-shown.test.ts.
    return Array.from(document.querySelectorAll<HTMLElement>('.header-tools i:not(.cal-show-running-agents)'));
}

const said = (icons: HTMLElement[]): string[][] => icons.slice(0, 3).map(icon => [icon.title, icon.getAttribute('aria-label') ?? '']);
const both = (...words: string[]): string[][] => words.map(word => [word, word]);

describe('the run controls of the header', () => {
    it('are the three they were, in order, with their words and commands, for a product that says nothing', () => {
        for (const run of [undefined, {}, { start: '', stop: ' ', edgeToggle: true }, { start: 7, stop: ['x'], edgeToggle: 0 }, null, 'Simulate']) {
            commands = [];
            const icons = header(run);
            expect(said(icons)).toEqual(both('Run workflow', 'Stop workflow run', EYE));
            expect(icons.slice(0, 3).map(icon => icon.className)).toEqual([
                'codicon codicon-play cal-run-workflow',
                'codicon codicon-debug-stop cal-stop-workflow',
                'codicon codicon-eye cal-toggle-queues'
            ]);
            expect(icons).toHaveLength(7);
            icons[0].click();
            icons[1].click();
            expect(commands.map(([command]) => command)).toEqual([
                'dialogram.glsp.setQueueTraceVisible', 'dialogram.glsp.runWorkflow', 'dialogram.glsp.stopWorkflow'
            ]);
        }
    });

    it('say the product\'s words, as text, and run as before', () => {
        const icons = header({ start: 'Simulate <b>now</b>', stop: 'Stop "it" & wait' });
        expect(said(icons)).toEqual(both('Simulate <b>now</b>', 'Stop "it" & wait', EYE));
        expect(document.querySelector('.header-tools b')).toBeNull();
        icons[0].click();
        expect(commands.at(-1)?.[0]).toBe('dialogram.glsp.runWorkflow');
        // One word said, the other stays the platform's.
        expect(said(header({ stop: 'Halt' })).slice(0, 2)).toEqual(both('Run workflow', 'Halt'));
    });

    it('are without the eye where the product leaves it out, and what it hid is shown', () => {
        localStorage.setItem(STORED, '0');
        const icons = header({ edgeToggle: false });
        expect(icons).toHaveLength(6);
        expect(document.querySelector('.cal-toggle-queues')).toBeNull();
        expect(said(icons).slice(0, 2)).toEqual(both('Run workflow', 'Stop workflow run'));
        expect(localStorage.getItem(STORED)).toBe('1');
        expect(document.body.classList.contains('workflow-queue-hidden')).toBe(false);
        expect(commands).toEqual([['dialogram.glsp.setQueueTraceVisible', expect.objectContaining({ visible: true })]]);
    });

    it('are none without a run driver, whatever the product says', () => {
        const run = { start: 'Simulate', stop: 'Halt', edgeToggle: true };
        for (const says of [run, { ...run, edgeToggle: false }]) {
            expect(header(says, false).map(icon => icon.className).join(' ')).not.toMatch(/cal-(run|stop)-workflow|cal-toggle-queues/);
            expect(commands).toEqual([]);
        }
    });
});

describe('what a command of the header answers', () => {
    async function answered(answer: unknown): Promise<string[]> {
        const shown: string[] = [];
        vi.spyOn(VscodeUi.instance, 'errorMessage').mockImplementation(message => void shown.push(message));
        vi.spyOn(VscodeUi.instance, 'executeCommand').mockImplementation(async (command: string) => command.endsWith('runWorkflow') ? answer : undefined);
        header()[0].click();
        await new Promise(resolve => setTimeout(resolve, 0));
        return shown;
    }

    it('is shown where it is an error nobody told', async () => {
        expect(await answered({ error: 'Run cancelled.' })).toEqual(['Run cancelled.']);
    });

    it('is not shown a second time where the person was told: one failure, one message', async () => {
        expect(await answered({ error: 'Run failed in x: ValueError', told: true })).toEqual([]);
    });
});
