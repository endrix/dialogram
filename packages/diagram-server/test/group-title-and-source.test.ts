/**
 * What a producer says of a group besides its name: a title drawn as it is
 * written, as a line of code, with the keyword it starts with, a note at the
 * band's right end, where the group is written and what is wrong with it.
 * Each field is optional, and each works alone.
 */
import { describe, expect, it } from 'vitest';
import {
    EditScopeOperation, groupBandWidth, WorkflowDiagramConstants, WorkflowDiagramCss, WorkflowDiagramMetadata, WorkflowDiagramTypes
} from '@dialogram/shared';
import { GraphGModelSource, type PyGraphDocument, type PyGraphScope } from '../src/model/graph-gmodel-source';
import { WorkflowContextMenuItemProvider } from '../src/server/context-menu-item-provider';
import { convertToGModelRoot } from '../src/server/gmodel-convert';
import { groupSizeAroundMembers } from '../src/server/group-geometry';

type Element = { id: string; type: string; args?: Record<string, any>; cssClasses?: string[]; layoutOptions?: Record<string, string>; children?: Element[]; parent?: Element };

const docWith = (scope: Partial<PyGraphScope>, meta?: Record<string, unknown>): PyGraphDocument => ({
    version: '1',
    graph: {
        id: 'root', ...(meta ? { meta } : {}),
        nodes: [{ id: 'node:a', kind: 'actor', label: 'a', scope: 'scope:root', ports: [] }],
        edges: [],
        subgraphs: [{ id: 'scope:root', kind: 'root' }, { id: 'block:1', kind: 'group', label: 'when ready and limit > 3', nodes: ['node:a'], ...scope }]
    }
});
const frameOf = (scope: Partial<PyGraphScope>, meta?: Record<string, unknown>): Element => {
    const root = new GraphGModelSource().transform(docWith(scope, meta)).graph as unknown as Element;
    return root.children!.find(child => child.type === WorkflowDiagramTypes.NODE_GROUP)!;
};
const PLAIN = frameOf({});

/** The frame as a saved layout opened again sizes it, round its one small member. */
const restoredWidth = (scope: Partial<PyGraphScope>): number => {
    const root = convertToGModelRoot(new GraphGModelSource().transform(docWith(scope)) as any);
    const frame = root.children.find(child => child.type === WorkflowDiagramTypes.NODE_GROUP) as any;
    const member = frame.children.find((child: any) => child.id === 'a');
    member.position = { x: 14, y: 38 };
    member.size = { width: 40, height: 30 };
    return groupSizeAroundMembers(frame).width;
};

describe('the title of a group', () => {
    it('is drawn as written with `titled`, and says nothing else', () => {
        const frame = frameOf({ titled: true });
        expect(frame.cssClasses).toEqual([...PLAIN.cssClasses!, WorkflowDiagramCss.GROUP_TITLED]);
        expect(frame.args).toEqual({ ...PLAIN.args, [WorkflowDiagramMetadata.FRAME_ROOM]: frame.args![WorkflowDiagramMetadata.FRAME_ROOM] });
    });

    it('is a line of code with `titleStyle: "code"`, as written whether `titled` says so or not', () => {
        for (const titled of [true, undefined]) {
            expect(frameOf({ titled, titleStyle: 'code' }).cssClasses)
                .toEqual([...PLAIN.cssClasses!, WorkflowDiagramCss.GROUP_TITLED, WorkflowDiagramCss.GROUP_TITLE_CODE, WorkflowDiagramCss.GROUP_BLOCK]);
        }
        expect(frameOf({ titleStyle: 'poem' })).toEqual(PLAIN);
    });

    it('has a lead where the label begins with it', () => {
        expect(frameOf({ titleLead: 'when' }).args).toEqual({ ...PLAIN.args, [WorkflowDiagramMetadata.GROUP_TITLE_LEAD]: 'when' });
        for (const titleLead of ['ready', '', '  ', 7 as unknown as string]) {
            expect(frameOf({ titleLead })).toEqual(PLAIN);
        }
    });

    it('has a note beside it', () => {
        expect(frameOf({ note: ' n = 3 ' }).args![WorkflowDiagramMetadata.GROUP_NOTE]).toBe('n = 3');
        for (const note of ['', '  ', 3 as unknown as string]) {
            expect(frameOf({ note })).toEqual(PLAIN);
        }
        // A group with no title has no band to put a note in.
        expect(frameOf({ label: '', note: 'n = 3' }).args).not.toHaveProperty(WorkflowDiagramMetadata.GROUP_NOTE);
    });

    it('can be edited where its producer gives the text an edit starts from', () => {
        for (const editTitle of ['ready and limit > 3', '']) {
            const args = frameOf({ editTitle }).args!;
            expect(args[WorkflowDiagramMetadata.GROUP_EDIT_TITLE]).toBe(editTitle);
            expect(args[WorkflowDiagramMetadata.GROUP_SCOPE_ID]).toBe('block:1');
        }
        for (const editTitle of [undefined, null as unknown as string, true as unknown as string]) {
            expect(frameOf({ editTitle })).toEqual(PLAIN);
        }
        expect(frameOf({ label: '', editTitle: 'x' })).toEqual(frameOf({ label: '' }));
    });

    it('is asked for in its producer’s words, where it can be edited', () => {
        const words = (given: Record<string, unknown>): unknown => frameOf(given).args![WorkflowDiagramMetadata.GROUP_EDIT_TITLE_PROMPT];
        expect(words({ editTitle: 'n', editTitlePrompt: ' How many times ' })).toBe('How many times');
        for (const editTitlePrompt of ['  ', 7, undefined]) {
            expect(frameOf({ editTitle: 'n', editTitlePrompt: editTitlePrompt as string })).toEqual(frameOf({ editTitle: 'n' }));
        }
        expect(frameOf({ editTitlePrompt: 'How many times' })).toEqual(PLAIN);
    });
});

describe('the width of a frame', () => {
    const title = 'when the first of the two inputs is longer';
    const note = 'not built: the condition is true';

    it('is at least what its title and its note take, in the layout and in a saved one opened again', () => {
        for (const [scope, width] of [
            [{ titled: true }, groupBandWidth(title, false, '')],
            [{ titleStyle: 'code' }, groupBandWidth(title, true, '')],
            [{ note }, groupBandWidth(title, false, note)],
            [{ titled: true, titleStyle: 'code', note }, groupBandWidth(title, true, note)],
            [{ editTitle: title }, groupBandWidth(title, false, '', true)],
            [{ titleStyle: 'code', note, editTitle: title }, groupBandWidth(title, true, note, true)]
        ] as Array<[Partial<PyGraphScope>, number]>) {
            const frame = frameOf({ label: title, ...scope });
            expect(width).toBeGreaterThan(WorkflowDiagramConstants.GROUP_MIN_WIDTH_PX);
            expect(frame.layoutOptions!['elk.nodeSize.minimum']).toBe(`(${width},${WorkflowDiagramConstants.GROUP_MIN_HEIGHT_PX})`);
            expect(restoredWidth({ label: title, ...scope })).toBe(width);
        }
    });

    it('is left alone where the title is short, or says none of it, and its room and padding are the same', () => {
        expect(frameOf({ label: 'then', titled: true }).layoutOptions).toEqual(PLAIN.layoutOptions);
        expect(frameOf({ label: 'then', titled: true }).args).not.toHaveProperty(WorkflowDiagramMetadata.FRAME_ROOM);
        expect(frameOf({ label: title }).layoutOptions).toEqual(PLAIN.layoutOptions);
        const wide = frameOf({ label: title, titled: true });
        expect({ ...wide.layoutOptions, 'elk.nodeSize.minimum': '' }).toEqual({ ...PLAIN.layoutOptions, 'elk.nodeSize.minimum': '' });
    });

    it('stops growing for a line of code no frame should be made for', () => {
        expect(groupBandWidth('x'.repeat(400), true, 'y'.repeat(400))).toBeLessThan(700);
    });
});

describe('where a group is written', () => {
    const source = { file: '/src/flow.src', line: 26, endLine: 33 };

    /** What "Go to Source" on the element opens, and the items beside it. */
    const menuOf = (frame: Element, of: Element = frame): { uri?: string; selection?: unknown; definition?: unknown; ids: string[] } => {
        const root: any = { id: 'root', type: 'graph', args: {}, children: [frame] };
        const link = (element: any, parent: any): void => {
            element.parent = parent;
            (element.children ?? []).forEach((child: any) => link(child, element));
        };
        link(frame, root);
        const provider: any = new WorkflowContextMenuItemProvider();
        provider.modelState = { sourceUri: 'file:///src/other.src', root, index: { find: (id: string) => id === of.id ? of : undefined } };
        const items = provider.getItems([of.id], { x: 0, y: 0 }) as any[];
        const action = items.find(item => item.label === 'Go to Source')?.actions[0];
        const target = action?.target ?? action;
        return {
            uri: target?.uri,
            selection: target?.args?.jsonOpenerOptions ? JSON.parse(target.args.jsonOpenerOptions).selection : undefined,
            definition: target?.args?.['wf:navigateTargetIsDefinition'],
            ids: items.map(item => item.id)
        };
    };

    it('is opened from its frame as from a node, its lines selected', () => {
        const menu = menuOf(frameOf({ source }));
        expect(menu.uri).toBe('file:///src/flow.src');
        expect(menu.selection).toEqual({ start: { line: 25, character: 0 }, end: { line: 33, character: 0 } });
        expect(menu.definition).toBe(true);
        expect(menuOf(frameOf({})).uri).toBeUndefined();
    });

    it('may leave out its file, the graph’s own, and its last line', () => {
        const menu = menuOf(frameOf({ source: { line: 26 } }, { file: '/src/flow.src' }));
        expect(menu.uri).toBe('file:///src/flow.src');
        expect(menu.selection).toEqual({ start: { line: 25, character: 0 }, end: { line: 25, character: 0 } });
    });

    it('is no place without a line, or a file', () => {
        for (const place of [{ file: '/src/flow.src' }, { line: 4 }, { file: '/src/flow.src', line: 0 }, null, undefined]) {
            expect(frameOf({ source: place })).toEqual(PLAIN);
        }
    });
});

describe('what a producer offers on a group', () => {
    const SIDE = { id: 'add-side', label: 'Add a side…', ask: 'When is it taken' };
    const LAST = { id: 'add-last', label: 'Add a last side' };
    /** The menu of `frame`, with `selected` besides it. */
    const entriesOf = (frame: Element, args: Record<string, unknown> = {}, ...selected: string[]): any[] => {
        const root: any = { id: 'root', type: 'graph', args, children: [frame] };
        frame.parent = root;
        const provider: any = new WorkflowContextMenuItemProvider();
        provider.modelState = { sourceUri: 'file:///src/flow.src', root, index: { find: (id: string) => id === frame.id ? frame : undefined } };
        return provider.getItems([frame.id, ...selected], { x: 0, y: 0 });
    };
    const offered = (frame: Element): unknown => frame.args![WorkflowDiagramMetadata.GROUP_EDITS];

    it('is in the menu of its frame, in its order, in a group of its own after the rest', () => {
        const source = { file: '/src/flow.src', line: 26 };
        const plain = entriesOf(frameOf({ source }));
        const frame = frameOf({ source, edits: [SIDE, LAST] });
        const items = entriesOf(frame);
        expect(items.slice(0, plain.length)).toEqual(plain);
        const own = items.slice(plain.length);
        expect(own.map(item => [item.label, item.actions])).toEqual([
            ['Add a side…', [EditScopeOperation.create(frame.id, 'add-side')]],
            ['Add a last side', [EditScopeOperation.create(frame.id, 'add-last')]]
        ]);
        expect(new Set(own.map(item => item.group)).size).toBe(1);
        expect(plain.map(item => item.group)).not.toContain(own[0].group);
    });

    it('is in no menu of a view that is read only, nor of several things selected', () => {
        const edited = { edits: [SIDE, LAST] };
        const labels = (items: any[]): string[] => items.map(item => item.label);
        expect(labels(entriesOf(frameOf(edited), { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true }))).toEqual(labels(entriesOf(frameOf({}), { [WorkflowDiagramMetadata.READ_ONLY_VIEW]: true })));
        expect(labels(entriesOf(frameOf(edited), {}, 'other'))).toEqual(labels(entriesOf(frameOf({}), {}, 'other')));
    });

    it('is read as what somebody else wrote: an entry with no id or no label is left out', () => {
        const edits = [
            SIDE, null, 'add', { id: 'x' }, { label: 'x' }, { id: 7, label: 'x' }, { id: ' ', label: 'x' }, { id: 'x', label: '' },
            { ...SIDE, label: 'again' }, { ...LAST, ask: 3, more: {} }
        ] as never;
        expect(offered(frameOf({ edits }))).toEqual([SIDE, LAST]);
        for (const none of [undefined, null, 'add-side', { id: 'x', label: 'x' }, [], [{}]]) {
            expect(frameOf({ edits: none as never })).toEqual(PLAIN);
        }
    });
});

describe('what a producer says of a group', () => {
    it('is carried as a node’s is, under the group’s own id', () => {
        const meta = { actions: [{ id: 'x', label: 'Do x' }] };
        expect(frameOf({ meta }).args).toEqual({
            ...PLAIN.args, [WorkflowDiagramMetadata.NODE_META]: meta, [WorkflowDiagramMetadata.GRAPH_NODE_ID]: 'block:1'
        });
    });

    it('marks its frame with an error or a warning in its source, as the frame of an open node', () => {
        const error = frameOf({ meta: { diagnostics: [{ severity: 'warning', message: 'w' }, { severity: 'error', message: 'e' }] } });
        expect(error.cssClasses).toContain(WorkflowDiagramCss.GROUP_SOURCE_ERROR);
        expect(error.cssClasses).not.toContain(WorkflowDiagramCss.GROUP_SOURCE_WARNING);
        expect(error.args!['wf:errorMessage']).toBe('w');
        expect(frameOf({ meta: { isErrored: true, errorMessage: 'cannot be read' } }).args!['wf:errorMessage']).toBe('cannot be read');
        const warning = frameOf({ meta: { diagnostics: [{ severity: 'warning', message: 'w' }] } });
        expect(warning.cssClasses).toContain(WorkflowDiagramCss.GROUP_SOURCE_WARNING);
    });
});
