// @vitest-environment happy-dom
/**
 * The fields of a surface's selection (`SurfaceRow.edit`,
 * `DiagramSurface.commitField`) in the property panel: the controls of a
 * node's fields, committed as those are, kept as they are typed while the
 * surface reports its selection again, and each answer on the field it is of.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDiagramTypes as T } from '@dialogram/shared';
import { installPage } from './panel-harness/harness';
import { TestPanel, resetPanel, rootOf, section, tick } from './panel-harness/panel';
import { probeSurface } from './surface-probe';
import { summarizeSurfaceSelection, type DiagramSurface, type SurfaceRow, type SurfaceSelection } from '../src/diagram-surface';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());

const shape = (ids: string[], rows: SurfaceRow[]): SurfaceSelection => ({ ids, title: ids.join(', '), sections: [{ title: 'Size', rows }] });
const width = (value: string, edit: object = {}): SurfaceRow => ({ label: 'Width', value, edit: { field: 'w', ...edit } });
const height = (value: string): SurfaceRow => ({ label: 'Height', value, edit: { field: 'h' } });

const layer = (value: string, edit: object = {}): SurfaceRow => ({ label: 'Layer', value, edit: { field: 'l', choices: ['M1', 'M2'], ...edit } });

type Commit = NonNullable<DiagramSurface['commitField']>;

/** The panel on a surface that commits fields with `commit`. */
function panelOn(commit: Commit | undefined = () => undefined) {
    const probe = probeSurface(commit ? { commitField: commit, selectionCleared: () => undefined } : {});
    const panel = new TestPanel();
    (panel as any).surfaceHost = probe.host;
    (panel as any).installNodeSections();
    return { ...probe, panel, select: (selection: SurfaceSelection | undefined) => probe.context.setSelection(selection), commits: () => probe.told('commitField') };
}

const control = (label: string) => document.querySelector(`#property-content [aria-label="${label}"]`) as HTMLInputElement;
const refusal = (label: string) => document.getElementById((control(label).getAttribute('aria-describedby') ?? '').split(' ')[0])?.textContent;

function type(label: string, text: string): HTMLInputElement {
    const input = control(label);
    if (document.activeElement !== input) {
        input.focus();
    }
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
}

const press = (label: string, key: string) =>
    control(label).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

function choose(label: string, value: string): void {
    const select = control(label) as unknown as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
    resetPanel();
    installPage();
});
afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a row with `edit`', () => {
    it('is the control a node\'s field has: an input, its suggestions, or a list, with what is said of it', () => {
        const p = panelOn();
        p.select(shape(['a'], [
            { label: 'Area', value: 12 },
            width('1', { suggestions: ['1', '2'], description: 'In microns' }),
            height(''),
            { label: 'Layer', value: 'M9', edit: { field: 'l', choices: ['M1', 'M2'] } }
        ]));
        expect([...section('Size')!.querySelectorAll('.pp-arow .pp-akey')].map(each => each.textContent)).toEqual(['Area']);
        const input = control('Width');
        expect([input.tagName, input.value, input.className]).toEqual(['INPUT', '1', 'param-map-input']);
        expect([...document.getElementById(input.getAttribute('list')!)!.children].map(each => each.getAttribute('value'))).toEqual(['1', '2']);
        expect(document.getElementById(input.getAttribute('aria-describedby')!)!.textContent).toBe('In microns');
        expect(control('Height').placeholder).toBe('(unset)');
        // What it holds stays to pick, though the list lacks it.
        const list = control('Layer') as unknown as HTMLSelectElement;
        expect([list.tagName, list.value, [...list.options].map(each => each.value)]).toEqual(['SELECT', 'M9', ['M9', 'M1', 'M2']]);
    });

    it('is a plain row on a surface without `commitField`', () => {
        const drawn = (rows: SurfaceRow[]): string => {
            panelOn(null as never).select(shape(['a'], rows));
            return document.getElementById('property-content')!.textContent!.replace(/\s+/g, ' ');
        };
        expect(drawn([width('1')])).toBe(drawn([{ label: 'Width', value: '1' }]));
        expect(document.querySelector('#property-content input')).toBeNull();
    });

    it('is told to the chat as before', () => {
        const p = panelOn();
        p.select(shape(['a'], [width('1', { description: 'In microns' })]));
        expect(summarizeSurfaceSelection(p.context.selection()!)).toEqual(summarizeSurfaceSelection(shape(['a'], [{ label: 'Width', value: '1' }])));
    });
});

describe('a field', () => {
    it('is committed once on Enter, which leaves it, and when the focus leaves it', () => {
        const p = panelOn();
        p.select(shape(['a'], [width('1'), height('5')]));
        const input = type('Width', ' 2 ');
        press('Width', 'Enter');
        expect(document.activeElement).not.toBe(input);
        type('Height', '6');
        control('Width').focus();
        expect(p.commits()).toEqual([[['a'], 'w', '2'], [['a'], 'h', '6']]);
    });

    it('is not committed with the value it holds', () => {
        const p = panelOn();
        p.select(shape(['a'], [width('1')]));
        type('Width', '1 ').blur();
        expect(control('Width').value).toBe('1');
        press('Width', 'Enter');
        expect(p.commits()).toEqual([]);
    });

    describe('left with the window', () => {
        /** "2" typed over "1", and the window loses the focus and has it again, as VS Code 1.149 tells a page. */
        function awayAndBack() {
            const p = panelOn();
            p.select(shape(['a'], [width('1')]));
            const input = type('Width', '2');
            // What the browser sends, in its order: the field is still the active one.
            const told = (...events: string[]) => events.forEach(each => input.dispatchEvent(each === 'change' ? new Event(each, { bubbles: true }) : new FocusEvent(each)));
            const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
            told('change', 'blur');
            p.select(shape(['a'], [width('1')]));
            expect([p.commits(), control('Width') === input, input.value]).toEqual([[], true, '2']);
            // Given the focus and losing it to the page, some times over, with the window's focus there.
            focused.mockReturnValue(true);
            told('focus', 'blur', 'focus', 'blur');
            expect([p.commits(), input.value]).toEqual([[], '2']);
            return { ...p, input, told };
        }

        it.each([
            ['typed on', (p: ReturnType<typeof awayAndBack>) => { type('Width', '23'); p.told('change', 'blur'); }, '23'],
            ['clicked', (p: ReturnType<typeof awayAndBack>) => { p.input.dispatchEvent(new Event('pointerdown')); p.told('focus', 'blur'); }, '2'],
            ['left with a key', (p: ReturnType<typeof awayAndBack>) => { press('Width', 'Tab'); p.told('blur'); }, '2'],
            ['committed with Enter', () => press('Width', 'Enter'), '2']
        ])('is not committed and holds what was typed, nor is it on return; it is once %s', (_what, then, value) => {
            const p = awayAndBack();
            then(p);
            expect(p.commits()).toEqual([[['a'], 'w', value]]);
        });

        it('is committed when something else is selected, and given up with Escape on the page', () => {
            const p = awayAndBack();
            p.select(shape(['b'], [width('7')]));
            expect(p.commits()).toEqual([[['a'], 'w', '2']]);
            const q = awayAndBack();
            q.host.clearSelection('escape');
            expect([q.commits(), control('Width')]).toEqual([[], null]);
        });
    });

    it('gets its value back with Escape, which leaves the selection', () => {
        const p = panelOn();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2');
        press('Width', 'Escape');
        expect(control('Width').value).toBe('1');
        control('Width').blur();
        expect(p.commits()).toEqual([]);
        expect(p.context.selection()?.ids).toEqual(['a']);
    });

    it('that is a list is committed as it is chosen from', async () => {
        const p = panelOn((_ids, _field, value) => value === 'M2' ? 'No room on M2' : undefined);
        p.select(shape(['a'], [{ label: 'Layer', value: 'M1', edit: { field: 'l', choices: ['M1', 'M2', 'M3'] } }]));
        choose('Layer', 'M2');
        await tick();
        expect([control('Layer').value, refusal('Layer')]).toEqual(['M2', 'No room on M2']);
        press('Layer', 'Escape');
        expect([control('Layer').value, control('Layer').getAttribute('aria-invalid')]).toEqual(['M1', null]);
        choose('Layer', 'M3');
        expect(p.commits().map(([, , value]) => value)).toEqual(['M2', 'M3']);
    });

    it('that is mixed is empty, says so, and is committed only when something was typed or chosen', () => {
        const p = panelOn();
        p.select(shape(['a', 'b'], [
            width('1', { mixed: true }),
            { label: 'Layer', value: 'M1', edit: { field: 'l', choices: ['M1', 'M2'], mixed: true } }
        ]));
        expect([control('Width').value, control('Width').placeholder]).toEqual(['', '(mixed)']);
        const list = control('Layer') as unknown as HTMLSelectElement;
        expect([list.value, list.options[0].textContent]).toEqual(['', '(mixed)']);
        control('Width').focus();
        press('Width', 'Enter');
        type('Width', ' ').blur();
        expect(p.commits()).toEqual([]);
        // The value one of them has is a change of the others.
        type('Width', '1').blur();
        choose('Layer', 'M1');
        expect(p.commits()).toEqual([[['a', 'b'], 'w', '1'], [['a', 'b'], 'l', 'M1']]);
    });

    it('that is a list offers a blank choice, where the things differ too, and is a list without any choice', () => {
        const p = panelOn();
        const offered = () => [...(control('Layer') as unknown as HTMLSelectElement).options].map(each => `${each.textContent}${each.disabled ? ' -' : ''}`);
        p.select(shape(['a'], [layer('M1', { choices: ['', 'M1', 7] })]));
        expect(offered()).toEqual(['(unset)', 'M1']);
        choose('Layer', '');
        p.select(shape(['a', 'b'], [layer('', { choices: ['', 'M1'], mixed: true })]));
        expect(offered()).toEqual(['(mixed) -', '(unset)', 'M1']);
        const list = control('Layer') as unknown as HTMLSelectElement;
        expect([...list.options].map(each => each.selected)).toEqual([true, false, false]);
        list.selectedIndex = 1;
        list.dispatchEvent(new Event('change', { bubbles: true }));
        expect(p.commits()).toEqual([[['a'], 'l', ''], [['a', 'b'], 'l', '']]);
        p.select(shape(['c'], [layer('M1', { choices: [] })]));
        expect([control('Layer').tagName, offered()]).toEqual(['SELECT', ['M1']]);
    });
});

describe('a commit the surface has not answered', () => {
    /** A surface that holds one value, and takes or refuses a commit when it is told to. */
    function slow() {
        const answers: Array<(refusal?: string) => Promise<void>> = [];
        const surface = { held: '1' };
        const p = panelOn((_ids, _field, value) => new Promise(resolve => answers.push(refusal => {
            surface.held = refusal ? surface.held : value;
            resolve(refusal);
            return tick();
        })));
        return { ...p, surface, answers, sent: () => p.commits().map(([, , value]) => value) };
    }

    it('is what a value is compared with: one put back meanwhile is committed too', async () => {
        const p = slow();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        type('Width', '1').blur();
        expect(p.sent()).toEqual(['2', '1']);
        await p.answers[0]();
        expect(control('Width').value).toBe('1');
        await p.answers[1]();
        expect([p.surface.held, control('Width').value]).toEqual(['1', '1']);
        // A list as well, chosen from and back; the value in flight is not sent again.
        p.surface.held = 'M1';
        p.select(shape(['b'], [layer('M1')]));
        choose('Layer', 'M2');
        choose('Layer', 'M2');
        choose('Layer', 'M1');
        expect(p.sent().slice(2)).toEqual(['M2', 'M1']);
        await p.answers[2]();
        await p.answers[3]();
        expect([p.surface.held, control('Layer').value]).toEqual(['M1', 'M1']);
    });

    it('once taken is what the field holds, though the person typed on', async () => {
        const p = slow();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        type('Width', '3');
        await p.answers[0]();
        expect(control('Width').value).toBe('3');
        press('Width', 'Escape');
        expect(control('Width').value).toBe('2');
        // So the first value is a change again, and the one held is none.
        type('Width', '2').blur();
        type('Width', '1').blur();
        expect(p.sent()).toEqual(['2', '1']);
        // The next one refused: the field goes back to the one taken, not to the first.
        type('Width', '4').blur();
        await p.answers[1]();
        await p.answers[2]('Too wide');
        press('Width', 'Escape');
        expect([p.surface.held, control('Width').value]).toEqual(['1', '1']);
    });

    it('answered after a later one does not bring its value back', async () => {
        const p = slow();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        type('Width', '3').blur();
        await p.answers[1]();
        await p.answers[0]();
        expect(control('Width').value).toBe('3');
    });

    it('is what Escape puts back, with its answer shown', async () => {
        const p = slow();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        type('Width', '3');
        press('Width', 'Escape');
        expect(control('Width').value).toBe('2');
        await p.answers[0]('Too wide');
        expect([control('Width').value, refusal('Width')]).toEqual(['2', 'Too wide']);
        press('Width', 'Escape');
        expect(control('Width').value).toBe('1');
    });

    it('says nothing of the value the surface reported since', async () => {
        const p = slow();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2.50').blur();
        p.select(shape(['a'], [width('2.5')]));
        await p.answers[0]();
        expect(control('Width').value).toBe('2.5');
    });
});

describe('the same ids reported again', () => {
    it('keep the focus, the caret and what is typed, and the other fields show what they hold now', () => {
        const p = panelOn();
        p.select(shape(['a', 'b'], [width('1'), height('5')]));
        const input = type('Width', '123');
        input.setSelectionRange(1, 2);
        const set = vi.spyOn(input, 'value', 'set');
        p.select({ ...shape(['b', 'a'], [{ label: 'Area', value: 6 }, width('1'), height('6')]), note: 'edited' });
        expect(control('Width')).toBe(input);
        expect(document.activeElement).toBe(input);
        expect(set).not.toHaveBeenCalled();
        expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['123', 1, 2]);
        expect(control('Height').value).toBe('6');
        expect(document.getElementById('property-content')!.textContent).toContain('edited');
        expect(document.getElementById('property-content')!.textContent).toContain('Area');
        expect(p.commits()).toEqual([]);
    });

    it('show what an edit made of the value once the surface took it, and what was typed on is kept', async () => {
        const p = panelOn((_ids, _field, value) => { p.select(shape(['a'], [width(String(Number(value)))])); return undefined; });
        p.select(shape(['a'], [width('1')]));
        type('Width', '2.50').blur();
        await tick();
        expect(control('Width').value).toBe('2.5');
        const input = type('Width', '3.0');
        input.dispatchEvent(new Event('change', { bubbles: true }));
        type('Width', '3.04');
        await tick();
        expect(input.value).toBe('3.04');
        input.blur();
        expect(p.commits().map(([, , value]) => value)).toEqual(['2.50', '3.0', '3.04']);
    });

    it('drop a field that is not among them, or not to edit, with what is typed in it', () => {
        for (const now of [[height('5')], [{ label: 'Width', value: '1' }, height('5')]]) {
            const p = panelOn();
            p.select(shape(['a'], [width('1'), height('5')]));
            type('Width', '2');
            p.select(shape(['a'], now));
            p.select(shape(['a'], [width('9'), height('5')]));
            expect(control('Width').value).toBe('9');
            p.select(shape(['b'], [height('5')]));
            expect(p.commits()).toEqual([]);
            document.getElementById('property-content')!.innerHTML = '';
        }
    });

    it('commit nothing by a field they take out of the page, though it is told that it lost the focus', () => {
        // As Chrome does it: the events come while the element is being taken out.
        const remove = Element.prototype.remove;
        vi.spyOn(Element.prototype, 'remove').mockImplementation(function (this: Element) {
            const typed = this.contains(document.activeElement) ? document.activeElement : null;
            for (const event of typed ? ['change', 'blur'] : []) {
                typed!.dispatchEvent(new Event(event, { bubbles: event === 'change' }));
            }
            remove.call(this);
        });
        const p = panelOn();
        p.select(shape(['a'], [width('1'), height('5')]));
        const input = type('Width', '2');
        const heard = vi.fn();
        input.addEventListener('blur', heard);
        p.select(shape(['a'], [height('5')]));
        expect([heard.mock.calls.length, control('Width'), p.commits()]).toEqual([1, null, []]);
    });

    it('a surface that takes a value and reports nothing has it shown', async () => {
        const p = panelOn();
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        await tick();
        type('Width', '9');
        press('Width', 'Escape');
        expect(control('Width').value).toBe('2');
    });
});

describe('something else shown while a value is typed', () => {
    it('has the value committed to the ids it was typed for, before the new ones show', () => {
        const seen: string[] = [];
        const p = panelOn((ids, _field, value) => { seen.push(`${ids} ${value}, ${control('Width').value} shown`); return undefined; });
        p.select(shape(['a'], [width('1')]));
        type('Width', '2');
        p.select(shape(['b'], [width('7')]));
        expect(seen).toEqual(['a 2, 2 shown']);
        expect(control('Width').value).toBe('7');
        // Once, and nothing when nothing is typed.
        p.select(shape(['a'], [width('2')]));
        expect(seen).toHaveLength(1);
    });

    it('a cleared selection and a node too', () => {
        const p = panelOn();
        const node = { id: 'n', type: T.NODE_TASK, args: {}, children: [], position: { x: 0, y: 0 } };
        for (const other of [() => p.select(undefined), () => p.panel.show(node, rootOf(node))]) {
            p.select(shape(['a'], [width('1')]));
            type('Width', '2');
            other();
            expect(control('Width')).toBeNull();
            expect(p.commits()).toEqual([[['a'], 'w', '2']]);
            p.calls.length = 0;
        }
    });

    it('shows the selection the surface reports as it takes the value, not the one before it', () => {
        const p = panelOn(() => { p.select(shape(['b'], [width('8')])); return undefined; });
        p.select(shape(['a'], [width('1')]));
        type('Width', '2');
        p.select(shape(['b'], [width('7')]));
        expect(control('Width').value).toBe('8');
    });

    it('never gets the late answer', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const answers: Array<(refusal?: string) => void> = [];
        const p = panelOn(() => new Promise(resolve => answers.push(resolve)));
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        p.select(shape(['b'], [width('7')]));
        type('Width', '9');
        answers[0]('Too wide');
        await tick();
        expect(control('Width').getAttribute('aria-invalid')).toBeNull();
        expect(control('Width').value).toBe('9');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Too wide'));
    });
});

describe('a value refused', () => {
    const css = (file: string): string => readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src', file), 'utf8').replace(/\/\*[\s\S]*?\*\/|@import [^;]*;/g, '');
    /** What the panel's styles give an element, the more specific rule winning, then the later: `diagram-client.css` imports the panel's first. */
    function styled(element: Element, ...properties: string[]): string {
        let won = { weight: 0, value: '' };
        for (const [, selectors, body] of (css('property-panel.css') + css('diagram-client.css')).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            const value = body.split(';').map(each => each.split(/:(.*)/s)).filter(([name]) => properties.includes(name.trim())).pop()?.[1].trim();
            for (const selector of value ? selectors.split(',').filter(each => /param-map-input|pp-field-refusal/.test(each) && element.matches(each.trim())) : []) {
                const weight = selector.match(/[.:[]/g)!.length;
                won = weight >= won.weight ? { weight, value: value! } : won;
            }
        }
        return won.value;
    }
    /** A colour as a theme gives it, and the contrast of two. */
    function coloured(value: string, theme: Record<string, string>): string {
        const told = value.replace(/var\(--vscode-([\w-]+)(?:, ((?:[^()]|\([^()]*\))*))?\)/, (_all, name, otherwise) => theme[name] ?? otherwise);
        return told === value ? value : coloured(told, theme);
    }
    function contrast(colours: string[]): number {
        const [dark, light] = colours.map(colour => [1, 3, 5]
            .map(at => parseInt(colour.slice(at, at + 2), 16) / 255)
            .map(each => each <= 0.03928 ? each / 12.92 : ((each + 0.055) / 1.055) ** 2.4)
            .reduce((sum, each, at) => sum + each * [0.2126, 0.7152, 0.0722][at], 0)).sort((a, b) => a - b);
        return (light + 0.05) / (dark + 0.05);
    }

    it('is red, with the focus in it too, and its sentence can be read in a light theme and in a dark one', async () => {
        const p = panelOn(() => 'Too wide');
        document.getElementById('property-panel')!.className = 'property-panel';
        p.select(shape(['a'], [width('1')]));
        const border = () => styled(control('Width'), 'border', 'border-color');
        type('Width', '2');
        expect(border()).toBe('var(--pp-accent)');
        control('Width').blur();
        await tick();
        expect(border()).toContain('--vscode-inputValidation-errorBorder');
        control('Width').focus();
        expect(border()).toContain('--vscode-inputValidation-errorBorder');
        const sentence = document.querySelector('.pp-field-refusal')!;
        // VS Code's own two themes, and what it gives a theme that sets no such colour.
        for (const theme of [
            { foreground: '#3b3b3b', errorForeground: '#f85149', 'sideBar-background': '#f8f8f8', 'inputValidation-errorBackground': '#f2dede' },
            { foreground: '#cccccc', errorForeground: '#f85149', 'sideBar-background': '#181818', 'inputValidation-errorBackground': '#5a1d1d' }
        ]) {
            const colours = [styled(sentence, 'color'), styled(sentence, 'background') || 'var(--vscode-sideBar-background)'].map(each => coloured(each, theme));
            expect(contrast(colours), colours.join(' on ')).toBeGreaterThan(4.5);
        }
    });

    it('is kept, with the sentence under it, for a screen reader too, until it is changed', async () => {
        const p = panelOn(() => 'Too wide');
        p.select(shape(['a'], [width('1', { description: 'In microns' })]));
        type('Width', '2').blur();
        await tick();
        // Reported again, as a surface may after a refusal too.
        p.select(shape(['a'], [width('1', { description: 'In microns' })]));
        expect([control('Width').value, control('Width').getAttribute('aria-invalid'), refusal('Width')]).toEqual(['2', 'true', 'Too wide']);
        expect(control('Width').getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)!.textContent)).toEqual(['Too wide', 'In microns']);
        type('Width', '23');
        expect(control('Width').getAttribute('aria-invalid')).toBeNull();
        expect(document.getElementById('property-content')!.textContent).not.toContain('Too wide');
    });

    it('is asked again with Enter, not by leaving the field, and the sentence goes when it is taken', async () => {
        let answer: string | undefined = 'Locked';
        const p = panelOn(async () => answer);
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        await tick();
        control('Width').focus();
        control('Width').blur();
        expect(p.commits()).toHaveLength(1);
        answer = undefined;
        press('Width', 'Enter');
        await tick();
        expect(p.commits()).toHaveLength(2);
        expect([control('Width').value, control('Width').getAttribute('aria-invalid')]).toEqual(['2', null]);
    });

    it('an answer to an older value says nothing of the newer one', async () => {
        const answers: Array<(refusal?: string) => void> = [];
        const p = panelOn(() => new Promise(resolve => answers.push(resolve)));
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        type('Width', '3');
        answers[0]('Too wide');
        await tick();
        expect([control('Width').value, control('Width').getAttribute('aria-invalid')]).toEqual(['3', null]);
        control('Width').blur();
        expect(p.commits().map(([, , value]) => value)).toEqual(['2', '3']);
    });

    it('so is one the surface failed on, which is logged', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const p = panelOn(() => { throw new Error('no file'); });
        p.select(shape(['a'], [width('1')]));
        type('Width', '2').blur();
        await tick();
        expect(refusal('Width')).toBe('This could not be changed.');
        expect(warn).toHaveBeenCalledWith('[dialogram] surface probe: commitField failed:', expect.any(Error));
    });
});
