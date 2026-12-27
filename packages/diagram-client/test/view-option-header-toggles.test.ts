// @vitest-environment happy-dom
/**
 * A view option declared as a toggle of the palette's header
 * (`ViewOptionGroup.header`): a button among the editing tools, pressed while
 * its line is checked, the same line and the same choice as the section it
 * replaces, and no section under the tools.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
    isHeaderToggle,
    NODE_PICTURES_VIEW_OPTION,
    normalizeViewOptionGroups,
    VIEW_OPTIONS_ARG,
    VIEW_OPTIONS_CHANGED_MESSAGE,
    type ViewOptionGroup
} from '@dialogram/shared';
import { ViewOptionsService } from '../src/view-options';
import { EMPTY_PALETTE_BODY_CLASS, ViewToolPalette } from '../src/view-tool-palette';

const FILE = 'file:///w/top.wf';
const pictures: ViewOptionGroup = structuredClone(NODE_PICTURES_VIEW_OPTION) as ViewOptionGroup;
const kinds: ViewOptionGroup = { id: 'kinds', label: 'Kinds', items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };

const rootOf = (groups: ViewOptionGroup[]): unknown => ({ id: 'root', args: { sourceUri: FILE, [VIEW_OPTIONS_ARG]: JSON.stringify(groups) } });

class TestService extends ViewOptionsService {
    readonly sent: any[] = [];
    constructor() {
        super();
        (this as any).dispatcher = { dispatch: () => Promise.resolve() };
    }
    protected override postToHost(message: unknown): void {
        this.sent.push(message);
    }
}

describe('a group declared as a toggle of the header', () => {
    it('is kept as one where it is one line that is on or off, with a codicon', () => {
        const [kept, many, one, badIcon] = normalizeViewOptionGroups([
            { id: 'p', label: 'P', items: [{ id: 'x', label: 'X' }], header: { icon: 'file-media' } },
            { ...kinds, header: { icon: 'eye' } },
            { id: 'o', label: 'O', choice: 'one', items: [{ id: 'x', label: 'X' }], header: { icon: 'eye' } },
            { id: 'b', label: 'B', items: [{ id: 'x', label: 'X' }], header: { icon: 'eye other' } }
        ]);
        expect(kept.header).toEqual({ icon: 'file-media' });
        expect(isHeaderToggle(kept)).toBe(true);
        for (const section of [many, one, badIcon]) {
            expect(section.header).toBeUndefined();
            expect(isHeaderToggle(section)).toBe(false);
        }
    });

    it('is how the platform declares the pictures on nodes, the line and its default as they were', () => {
        const [group] = normalizeViewOptionGroups([NODE_PICTURES_VIEW_OPTION]);
        expect(isHeaderToggle(group)).toBe(true);
        expect(group).toMatchObject({ id: 'dialogram.pictures', reload: true, items: [{ id: 'on-nodes', label: 'Pictures on nodes', checked: true }] });
    });
});

describe('the palette', () => {
    let container: HTMLElement;
    let header: HTMLElement;

    beforeEach(() => {
        document.body.replaceChildren();
        container = document.createElement('div');
        header = document.createElement('div');
        document.body.append(header, container);
    });

    function palette(service: ViewOptionsService, tools: unknown[] = []): any {
        const made: any = new ViewToolPalette();
        made.viewOptions = service;
        made.paletteItems = tools;
        made.containerElement = container;
        made.searchField = document.createElement('input');
        made.headerTools = header;
        made.createBody();
        return made;
    }
    const toggle = (): HTMLButtonElement | null => header.querySelector<HTMLButtonElement>('[data-button="view-option:dialogram.pictures"]');
    const body = (): HTMLElement => container.querySelector('.palette-body')!;

    it('draws it as a header button, pressed while the line is checked, and as no section', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([pictures, kinds]));
        palette(service, [{ label: 'Nodes', children: [{ label: 'Add a node' }] }]);

        const button = toggle()!;
        expect(button.getAttribute('aria-pressed')).toBe('true');
        expect(button.title).toBe('Hide Pictures on nodes');
        expect(button.getAttribute('aria-label')).toBe('Hide Pictures on nodes');
        expect(button.dataset.cluster).toBe('tools');
        expect(button.querySelector('i')!.className).toBe('codicon codicon-file-media clicked');
        const sections = Array.from(body().querySelectorAll<HTMLElement>('.view-options-group')).map(group => group.dataset.group);
        expect(sections).toEqual(['kinds']);
    });

    it('turns the same line as the section did, and follows it', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([pictures]));
        palette(service);

        toggle()!.click();
        expect(service.sent).toEqual([{ type: VIEW_OPTIONS_CHANGED_MESSAGE, payload: { sourceUri: FILE, changes: [{ group: 'dialogram.pictures', item: 'on-nodes', checked: false }] } }]);
        expect(service.isChecked('dialogram.pictures', 'on-nodes')).toBe(false);
        expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
        expect(toggle()!.title).toBe('Show Pictures on nodes');
        expect(toggle()!.querySelector('i')!.className).toBe('codicon codicon-file-media');

        // The host's word, from another view of the file or a chat tool.
        service.hostTurned(FILE, [{ group: 'dialogram.pictures', item: 'on-nodes', checked: true }]);
        expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    });

    it('starts as the choice kept for the file says', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([{ ...pictures, items: [{ ...pictures.items[0], checked: false }] }]));
        palette(service);
        expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    });

    it('is pressed by the keyboard as a button is, and keeps the focus as it turns', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([pictures]));
        palette(service);
        const button = toggle()!;
        expect(button.tagName).toBe('BUTTON');
        expect(button.tabIndex).toBe(1);
        button.focus();
        button.click();
        expect(toggle()).toBe(button);
        expect(document.activeElement).toBe(button);
    });

    it('says why a line that cannot change cannot, and does nothing when pressed', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([{ ...pictures, items: [{ ...pictures.items[0], disabled: 'Not in this view' }] }]));
        palette(service);
        expect(toggle()!.getAttribute('aria-disabled')).toBe('true');
        expect(toggle()!.title).toBe('Pictures on nodes: Not in this view');
        toggle()!.click();
        expect(service.sent).toEqual([]);
    });

    it('leaves no empty section, and a body with nothing else is not drawn', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([pictures]));
        palette(service);
        expect(body().querySelector('.view-options')!.childElementCount).toBe(0);
        expect(body().classList.contains(EMPTY_PALETTE_BODY_CLASS)).toBe(true);
        expect(toggle()).not.toBeNull();
    });

    it('goes when the view shown has it no more', () => {
        const service = new TestService();
        service.modelRootChanged(rootOf([pictures]));
        palette(service);
        expect(toggle()).not.toBeNull();
        service.modelRootChanged({ id: 'root', args: { sourceUri: 'file:///w/other.wf' } });
        expect(toggle()).toBeNull();
    });
});
