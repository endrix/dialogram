// @vitest-environment happy-dom
/**
 * What a surface says of the whole it draws (`DiagramSurface.overview`): in
 * the property panel while nothing is selected, after the view's own name,
 * with links that go back to the surface; drawn again when the surface says
 * it changed; and back after a click on nothing. And the room a surface may
 * ask for under the palette (`freeArea`, `paletteArea`).
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramMetadata as M } from '@dialogram/shared';
import { installPage } from './panel-harness/harness';
import { TestPanel, resetPanel, rootOf, section } from './panel-harness/panel';
import { probeSurface } from './surface-probe';
import type { DiagramSurface, SurfaceSection } from '../src/diagram-surface';
import { SURFACE_MOUNTED_EVENT } from '../src/diagram-surface-host';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());

const run: SurfaceSection[] = [
    { title: 'Run', rows: [{ label: 'Length', value: 10069 }, { label: 'Costs the most', value: 'lif0.update', link: 'action:3' }] },
    { title: 'Files', rows: [{ label: 'Design', value: 'snn.json' }], collapsed: true }
];
const root = (cells = '1') => ({ ...rootOf({ id: 'n1', type: 'node:task', args: { [M.ENTITY_NAME]: 'first' }, children: [] }), args: { [M.READ_ONLY_VIEW]: true, [M.NETWORK_NAME]: 'perf', [M.FACTS]: [{ label: 'Cells', value: cells }] } }) as any;
const rows = (title: string) => [...section(title)?.querySelectorAll('.pp-arow') ?? []].map(row => row.textContent!.replace(/\s+/g, ' ').trim());
const titles = () => [...document.querySelectorAll('#property-content > *')].map(each => each.querySelector('.property-section-title, .property-section-header')?.textContent?.replace(/\(\d+\)/, '').trim());
const selection = { ids: ['r1'], title: 'lif0', sections: [{ title: 'Row', rows: [{ label: 'Copies', value: 5 }] }] };

function panelOver(members: Partial<DiagramSurface>) {
    const probe = probeSurface(members);
    probe.render();
    const panel = new TestPanel();
    (panel as any).surfaceHost = probe.host;
    (panel as any).installNodeSections();
    panel.modelRootChanged(root() as never);
    return { ...probe, panel };
}

beforeEach(() => {
    resetPanel();
    installPage();
});
afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('what a surface says of the whole it draws', () => {
    it('is in the panel while nothing is selected, after the view\'s own name and facts', () => {
        const p = panelOver({ overview: () => run, followLink: () => undefined });
        expect(titles()).toEqual(['View', 'Facts', 'Run', 'Files']);
        expect(rows('Run')).toEqual(['Length 10069', 'Costs the most lif0.update']);
        expect(section('Files')!.classList.contains('collapsed')).toBe(true);
        section('Run')!.querySelector<HTMLElement>('.pp-surface-link')!.click();
        expect(p.told('followLink')).toEqual([['action:3']]);
    });

    it('comes back after a click on nothing, and gives way to what is selected', () => {
        const p = panelOver({ overview: () => run });
        p.context.setSelection(selection);
        expect(titles()).toEqual(['Basic Info', 'Row']);
        p.host.click({ clientX: 40, clientY: 30, button: 0, detail: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
        expect(titles()).toEqual(['View', 'Facts', 'Run', 'Files']);
        p.context.setSelection(selection);
        p.context.setSelection(undefined);
        expect(rows('Run')).toHaveLength(2);
    });

    it('is there where the surface comes after a view that has facts of its own', () => {
        const probe = probeSurface({ overview: () => run });
        const panel = new TestPanel();
        (panel as any).surfaceHost = probe.host;
        (panel as any).installNodeSections();
        installPage({ viewFactsWhileNothingSelected: true });
        const mounted = vi.spyOn(probe.host, 'mounted').mockReturnValue(false);
        panel.modelRootChanged(root() as never);
        const before = titles();
        mounted.mockRestore();
        document.dispatchEvent(new Event(SURFACE_MOUNTED_EVENT));
        expect([before, titles()]).toEqual([['View', 'Facts'], ['View', 'Facts', 'Run', 'Files']]);
    });

    it('is drawn into where it changes: a section open stays open and in its place', () => {
        let now = run;
        const p = panelOver({ overview: () => now });
        const [kept, files] = [section('Run')!, section('Files')!];
        files.classList.remove('collapsed');
        now = [{ title: 'Limits', rows: [] }, { title: 'Run', rows: [{ label: 'Length', value: 5 }] }, run[1]];
        p.context.overviewChanged();
        expect(titles()).toEqual(['View', 'Facts', 'Limits', 'Run', 'Files']);
        expect(section('Run')).toBe(kept);
        expect(rows('Run')).toEqual(['Length 5']);
        expect(section('Files')!.classList.contains('collapsed')).toBe(false);
        // With another model the view is drawn anew, and the sections once.
        p.panel.modelRootChanged(root('2') as never);
        expect(titles()).toEqual(['View', 'Facts', 'Limits', 'Run', 'Files']);
    });

    it('does not replace a selection when it changes', () => {
        const p = panelOver({ overview: () => run });
        p.context.setSelection(selection);
        p.context.overviewChanged();
        expect(titles()).toEqual(['Basic Info', 'Row']);
    });

    it('has no field to edit, and a surface that fails leaves the view\'s own', () => {
        panelOver({ overview: () => [{ title: 'Run', rows: [{ label: 'Length', value: 1, edit: { field: 'length' } }] }], commitField: () => undefined });
        expect(section('Run')!.querySelector('input, select, textarea, button.pp-edit')).toBeNull();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        document.body.innerHTML = '';
        installPage();
        panelOver({ overview: () => { throw new Error('no'); } });
        expect(titles()).toEqual(['View', 'Facts']);
        expect(warn).toHaveBeenCalled();
    });
});

describe('the room under the palette', () => {
    const at = (element: Element, x: number, y: number, width: number, height: number) => {
        element.getBoundingClientRect = () => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => undefined }) as DOMRect;
    };

    it('is the surface\'s where it asks for it, and it is told what the palette covers', () => {
        const p = panelOver({});
        expect(p.context.paletteArea()).toBeUndefined();
        document.body.insertAdjacentHTML('beforeend', '<div class="tool-palette"></div><section class="workflow-tables-panel"></section>');
        const palette = document.querySelector('.tool-palette')!;
        at(palette, 500, 0, 300, 400);
        at(document.querySelector('.workflow-tables-panel')!, 0, 500, 800, 100);
        expect(p.context.freeArea()).toEqual({ x: 0, y: 0, width: 500, height: 500 });
        expect(p.context.freeArea({ underPalette: true })).toEqual({ x: 0, y: 0, width: 800, height: 500 });
        expect(p.context.paletteArea()).toEqual({ x: 500, y: 0, width: 300, height: 400 });
        at(palette, 500, 0, 300, 0);
        expect(p.context.paletteArea()).toBeUndefined();
    });
});
