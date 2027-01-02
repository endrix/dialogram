/**
 * A group's frame with what its producer says of its title (group-title.ts in
 * shared): code in the code font, the keyword it starts with, the note at the
 * right end, and what is cut where the frame has no room. A frame with none of
 * it is drawn as it always was. And how what is inactive is dimmed: part by
 * part, for a frame, so that what it holds is dimmed once.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    groupBandOf, groupBandWidth, groupEditRoom, groupNoteWidth, groupTitleWidth, WorkflowDiagramConstants, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes
} from '@dialogram/shared';
import { GroupNodeView } from '../src/views';
import { findNodeIdByEntityName } from '../src/hierarchy-outline';
import { applyExecutionStates } from '../src/execution-states';

const CONTEXT = { renderElement: () => undefined, renderChildren: () => [] } as any;
const all = (vnode: any): any[] => [vnode, ...((vnode?.children ?? []) as any[]).filter(child => child && typeof child === 'object').flatMap(all)];
const classOf = (vnode: any): Record<string, boolean> => vnode?.props?.class ?? vnode?.data?.class ?? {};
const attrsOf = (vnode: any): Record<string, unknown> => vnode?.props?.attrs ?? vnode?.data?.attrs ?? {};
const ownText = (vnode: any): string => [...(vnode.children ?? []), vnode.text].filter(t => typeof t === 'string').join('');
/** What a text element shows: its own words and its spans', never its hover's. */
const textOf = (vnode: any): string => ownText(vnode) + (vnode.children ?? []).filter((c: any) => c?.tag === 'tspan').map(textOf).join('');
const classed = (vnode: any, name: string): any => all(vnode).find(v => classOf(v)[name] === true);
const hoverOf = (vnode: any): string | undefined => {
    const title = (vnode.children ?? []).find((c: any) => c?.tag === 'title');
    return title && ownText(title);
};

const TITLE = 'if fast and limit > 3';
const draw = (args: Record<string, unknown>, width = 400, cssClasses: string[] = []): any => new (GroupNodeView as any)().render({
    id: 'g', type: WorkflowDiagramTypes.NODE_GROUP, position: { x: 0, y: 0 }, size: { width, height: 120 }, cssClasses, children: [],
    args: { [WorkflowDiagramMetadata.GROUP_LABEL]: TITLE, ...args }
}, CONTEXT);
const LEAD = { [WorkflowDiagramMetadata.GROUP_TITLE_LEAD]: 'if' };
const NOTE = { [WorkflowDiagramMetadata.GROUP_NOTE]: 'not built: the condition is true' };
const CODE = [WorkflowDiagramCss.GROUP_TITLED, WorkflowDiagramCss.GROUP_TITLE_CODE];

describe('the band of a frame', () => {
    it('is its title alone where its producer says nothing more, whole at any width', () => {
        for (const width of [400, 60]) {
            const label = classed(draw({}, width), 'group-label');
            expect(label.children).toEqual([TITLE]);
            expect(attrsOf(label)).toEqual({ x: 10, y: 12, 'text-anchor': 'start', 'dominant-baseline': 'central' });
            expect(classed(draw({}, width), 'group-note')).toBeUndefined();
        }
    });

    it('has the keyword its title starts with on its own', () => {
        const label = classed(draw(LEAD), 'group-label');
        const lead = classed(label, 'group-title-keyword');
        expect(textOf(lead)).toBe('if');
        expect(textOf(label)).toBe(TITLE);
    });

    it('has its note at the right end', () => {
        const vnode = draw({ ...LEAD, ...NOTE }, 500, CODE);
        const note = classed(vnode, 'group-note');
        expect(textOf(note)).toBe('not built: the condition is true');
        expect(attrsOf(note)).toMatchObject({ x: 490, y: 12, 'text-anchor': 'end' });
        expect(hoverOf(note)).toBeUndefined();
        expect(hoverOf(classed(vnode, 'group-label'))).toBeUndefined();
    });

    it('cuts a line of code that does not fit, then the note, and says both whole on hover', () => {
        const narrow = draw({ ...LEAD, ...NOTE }, 110, CODE);
        const label = classed(narrow, 'group-label');
        expect(textOf(label)).toMatch(/^if .*…$/);
        expect(textOf(label).length).toBeLessThan(TITLE.length);
        expect(classed(narrow, 'group-note')).toBeUndefined();
        expect(hoverOf(label)).toBe(`${TITLE}\nnot built: the condition is true`);
        const between = draw({ ...LEAD, ...NOTE }, 280, CODE);
        expect(textOf(classed(between, 'group-label'))).toBe(TITLE);
        expect(textOf(classed(between, 'group-note'))).toMatch(/^not .*…$/);
        expect(hoverOf(classed(between, 'group-note'))).toBe(`${TITLE}\nnot built: the condition is true`);
    });
});

describe('the word that edits the title', () => {
    const EDIT = { [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'fast and limit > 3' };

    it('is at the right end, after the note, and the title can be double-clicked', () => {
        const vnode = draw({ ...LEAD, ...NOTE, ...EDIT }, 520, CODE);
        const edit = classed(vnode, 'group-title-edit');
        expect(attrsOf(edit)).toEqual({ 'data-group-title-edit': 'g' });
        expect(hoverOf(edit)).toBe('Edit the title');
        const word = classed(edit, 'group-title-edit-word');
        expect(textOf(word)).toBe('edit');
        expect(attrsOf(word)).toMatchObject({ x: 510, 'text-anchor': 'end' });
        expect(attrsOf(classed(vnode, 'group-note')).x).toBe(510 - groupEditRoom(true));
        expect(attrsOf(classed(vnode, 'group-label'))['data-group-title']).toBe('g');
    });

    it('is not there where the title cannot be edited, nor in a view that is read-only', () => {
        const frames = [draw({ ...LEAD, ...NOTE }, 520, CODE), new (GroupNodeView as any)().render({
            id: 'g', type: WorkflowDiagramTypes.NODE_GROUP, position: { x: 0, y: 0 }, size: { width: 520, height: 120 }, cssClasses: CODE, children: [],
            args: { [WorkflowDiagramMetadata.GROUP_LABEL]: TITLE, ...EDIT, ...NOTE }, root: { args: { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true } }
        }, CONTEXT)];
        for (const vnode of frames) {
            expect(classed(vnode, 'group-title-edit')).toBeUndefined();
            expect(attrsOf(classed(vnode, 'group-note')).x).toBe(510);
            expect(attrsOf(classed(vnode, 'group-label'))).not.toHaveProperty('data-group-title');
        }
    });

    it('keeps its room where a line of code is cut, and leaves it to a name that takes it', () => {
        expect(groupBandOf(TITLE, true, 'n = 3', 110, 10, true)).toMatchObject({ title: expect.stringMatching(/…$/), edit: true });
        const name = groupTitleWidth(TITLE, false) + 20;
        expect(groupBandOf(TITLE, false, '', name, 10, true)).toEqual({ title: TITLE });
        expect(groupBandOf(TITLE, false, '', name + groupEditRoom(true), 10, true)).toEqual({ title: TITLE, edit: true });
    });
});

describe('the width a band asks for', () => {
    it('is the one it is drawn whole in, and one pixel less than it takes cuts something', () => {
        for (const editable of [false, true]) {
            for (const note of ['', 'n = 3', 'not built: the condition is true']) {
                const width = groupBandWidth(TITLE, true, note, editable);
                const inset = WorkflowDiagramConstants.GROUP_TITLE_INSET_PX;
                expect(groupBandOf(TITLE, true, note, width, inset, editable))
                    .toEqual({ title: TITLE, ...(note ? { note } : {}), ...(editable ? { edit: true } : {}) });
                expect(groupBandOf(TITLE, true, note, width - 1, inset, editable).whole).toBeDefined();
            }
        }
    });

    it('is never less than the text it draws', () => {
        expect(groupTitleWidth('xxxx', true)).toBe(2 * groupTitleWidth('xx', true));
        expect(groupNoteWidth('n = 3')).toBeGreaterThan(20);
        expect(groupBandWidth('', false, '')).toBe(2 * WorkflowDiagramConstants.GROUP_TITLE_INSET_PX);
    });
});

describe('the styles', () => {
    const CSS = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/diagram-client.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = CSS.split('}').map(block => block.split('{')).filter(parts => parts.length >= 2)
        .map(parts => ({ selectors: parts[parts.length - 2].split(',').map(each => each.trim()), body: parts[parts.length - 1] }));
    const bodyOf = (selector: string): string => rules.filter(rule => rule.selectors.includes(selector)).map(rule => rule.body).join('\n');
    const at = (selector: string): number => rules.findIndex(rule => rule.selectors.includes(selector));

    it('take the code font and the keyword’s colour from the editor, each with one to fall back on', () => {
        expect(bodyOf('.workflow-node-group.workflow-group-title-code > .group-label')).toMatch(/var\(--vscode-editor-font-family, monospace\)/);
        expect(bodyOf('.workflow-node-group > .group-label > .group-title-keyword')).toMatch(/fill: var\(--vscode-[\w-]+, #[0-9a-f]{6}\)/);
        expect(bodyOf('.workflow-node-group > .group-note')).not.toMatch(/uppercase/);
    });

    it('dim a frame by its own parts, so that what it holds is dimmed once', () => {
        expect(bodyOf('.workflow-inactive')).toMatch(/opacity: 0\.45/);
        for (const frame of ['.workflow-node-group.workflow-inactive', '.workflow-node-structure-arm.workflow-inactive']) {
            expect(bodyOf(frame), frame).toMatch(/opacity: 1;/);
            expect(at(frame)).toBeGreaterThanOrEqual(at('.workflow-inactive'));
        }
        // Each part the view draws on a frame, but the border, which is dashed instead.
        const view = draw({
            ...LEAD, ...NOTE, [WorkflowDiagramMetadata.GROUP_LOOP]: true, [WorkflowDiagramMetadata.GROUP_INITIAL]: true, [WorkflowDiagramMetadata.GROUP_EDIT_TITLE]: 'x'
        }, 560, CODE);
        const parts = (view.children as any[]).filter(child => child && typeof child === 'object')
            .map(child => Object.keys(classOf(child)).find(name => name.startsWith('group-'))!);
        expect(parts).toContain('group-title-edit');
        expect(parts.length).toBeGreaterThan(6);
        for (const part of parts) {
            expect(bodyOf(`.workflow-inactive > .${part}`), part).toMatch(part === 'group-frame' ? /stroke-dasharray/ : /opacity: 0\.45/);
        }
    });

    it('let a selection fade what is dimmed already', () => {
        expect(at('.wf-trace-faded')).toBeGreaterThan(at('.workflow-inactive'));
        expect(at('.wf-focus-faded')).toBeGreaterThan(at('.workflow-inactive'));
    });
});

describe('what takes no part in a run, in the window', () => {
    const named = (id: string, name: string, inactive = false, children: any[] = []): any => ({
        id, type: 'node:actor', cssClasses: [], children,
        args: { [WorkflowDiagramMetadata.ENTITY_NAME]: name, [WorkflowDiagramMetadata.GRAPH_NODE_ID]: `p:${id}`, ...(inactive ? { [WorkflowDiagramMetadata.INACTIVE]: true } : {}) }
    });

    it('takes no state a product publishes, nor does what it holds', () => {
        const root = { id: 'root', children: [named('a', 'a'), named('b', 'b', true, [named('c', 'c')])] } as any;
        const states = ['p:a', 'p:b', 'p:c'].map(nodeId => ({ nodeId, status: 'running' as const }));
        expect(applyExecutionStates(root, states as any)).toEqual(['a']);
        expect(root.children[1].cssClasses).toEqual([]);
    });

    it('is gone to by its name only where nothing that runs has it', () => {
        expect(findNodeIdByEntityName({ id: 'root', children: [named('on', 'x'), named('off', 'x', true)] }, 'x')).toBe('on');
        expect(findNodeIdByEntityName({ id: 'root', children: [named('off', 'x', true), named('on', 'x')] }, 'x')).toBe('on');
        expect(findNodeIdByEntityName({ id: 'root', children: [named('off', 'x', true)] }, 'x')).toBe('off');
    });
});
