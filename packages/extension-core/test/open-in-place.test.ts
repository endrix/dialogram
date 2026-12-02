/**
 * An open reveals the editor a file already has, in the group it is in,
 * instead of opening a second one beside the diagram.
 */
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { afterEach } from 'vitest';
import { besideColumnFor, inPlace, openColumnFor, openWithArguments, plainOpenOptions, registerDiagramViewType } from '../src/extension/diagram/open-in-place';

const uri = (file: string) => vscode.Uri.file(file);
const text = (file: string) => ({ input: { uri: uri(file) } });
const custom = (file: string, viewType: string) => ({ input: { uri: uri(file), viewType } });
const notebook = (file: string) => ({ input: { uri: uri(file), notebookType: 'jupyter-notebook' } });
const diff = (file: string) => ({ input: { original: uri(file), modified: uri(file) } });
const group = (viewColumn: number, ...tabs: { input?: unknown }[]) => ({ viewColumn, tabs });

describe('where a file is already open', () => {
    const diagram = group(1, custom('/w/flow.py', 'workflow.networkDiagram'));
    const beside = group(2, text('/w/task.py'), text('/w/flow.py'), diff('/w/other.py'), custom('/w/out.gds', 'gds.viewer'), notebook('/w/n.ipynb'));

    it('is the group beside the diagram, for a text file open there', () => {
        expect(openColumnFor(uri('/w/task.py'), 'text', [diagram, beside], diagram)).toBe(2);
    });

    it('is nowhere to name when the active group has it, or none has', () => {
        expect(openColumnFor(uri('/w/task.py'), 'text', [diagram, beside], beside)).toBeUndefined();
        expect(openColumnFor(uri('/w/new.py'), 'text', [diagram, beside], diagram)).toBeUndefined();
        expect(openColumnFor(uri('/w/task.py'), 'text', [], undefined)).toBeUndefined();
    });

    it('is the kind of editor asked for: the diagram of a file is not its text, nor a diff its editor', () => {
        // flow.py is a diagram in group 1 and text in group 2.
        expect(openColumnFor(uri('/w/flow.py'), 'text', [diagram, beside], diagram)).toBe(2);
        expect(openColumnFor(uri('/w/flow.py'), { viewType: 'workflow.networkDiagram' }, [diagram, beside], beside)).toBe(1);
        expect(openColumnFor(uri('/w/other.py'), 'text', [diagram, beside], diagram)).toBeUndefined();
        expect(openColumnFor(uri('/w/out.gds'), 'text', [diagram, beside], diagram)).toBeUndefined();
    });

    it('takes whatever editor a default open gives, but not the diagram’s own', () => {
        expect(openColumnFor(uri('/w/out.gds'), { default: true }, [diagram, beside], diagram)).toBe(2);
        expect(openColumnFor(uri('/w/n.ipynb'), { default: true }, [diagram, beside], diagram)).toBe(2);
        const only = group(3, custom('/w/sub.py', 'workflow.networkDiagram'));
        expect(openColumnFor(uri('/w/sub.py'), { default: true, exceptViewType: 'workflow.networkDiagram' }, [diagram, only], diagram)).toBeUndefined();
        expect(openColumnFor(uri('/w/sub.py'), { default: true }, [diagram, only], diagram)).toBe(3);
    });

    it('leaves a column the caller named alone, and adds nothing when there is none to add', () => {
        expect(inPlace(uri('/w/x.py'), 'text', { viewColumn: 2, preview: true })).toEqual({ viewColumn: 2, preview: true });
        const options = { preview: true };
        expect(inPlace(uri('/w/x.py'), 'text', options)).toBe(options);
    });
});

describe('an open, through the window’s own tabs', () => {
    const window = vscode.window as unknown as { tabGroups?: unknown };
    const before = window.tabGroups;
    afterEach(() => { window.tabGroups = before; });

    /** The window with the diagram's group active and `beside` next to it. */
    function tabs(...besideTabs: { input?: unknown }[]): void {
        const active = group(1, custom('/w/flow.py', 'workflow.networkDiagram'));
        window.tabGroups = { all: [active, group(2, ...besideTabs)], activeTabGroup: active };
    }

    it('adds the column of the group that has the file to a text open', () => {
        tabs(text('/w/task.py'));
        expect(inPlace(uri('/w/task.py'), 'text', { preview: true })).toEqual({ preview: true, viewColumn: 2 });
        expect(inPlace(uri('/w/absent.py'), 'text', { preview: true })).toEqual({ preview: true });
    });

    it('opens a custom editor where one of that kind shows the file, and as before where none does', () => {
        tabs(custom('/w/out.gds', 'gds.viewer'));
        expect(openWithArguments(uri('/w/out.gds'), 'gds.viewer')).toEqual([uri('/w/out.gds'), 'gds.viewer', 2]);
        expect(openWithArguments(uri('/w/out.gds'), 'other.viewer')).toEqual([uri('/w/out.gds'), 'other.viewer']);
    });

    it('shows a double-click\u2019s file at its line in the group that has it, not in the diagram\u2019s', () => {
        // What a double-click on a node with no diagram behind it sends: the
        // file, the line, for real. GLSP's handler showed it in the active group.
        tabs(text('/w/cpu.py'));
        const sent = { jsonOpenerOptions: JSON.stringify({ selection: { start: { line: 41, character: 4 }, end: { line: 41, character: 4 } }, preview: false, preserveFocus: false }) };
        const options = plainOpenOptions(uri('/w/cpu.py'), sent);
        expect(options.viewColumn).toBe(2);
        expect(options.preview).toBe(false);
        expect(options.preserveFocus).toBe(false);
        expect([options.selection?.start.line, options.selection?.start.character]).toEqual([41, 4]);
        // A file no group has opens where it did, the active group.
        expect(plainOpenOptions(uri('/w/absent.py'), sent).viewColumn).toBeUndefined();
        // A column the diagram named, or no options at all, are taken as they are.
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: JSON.stringify({ viewColumn: 3 }) }).viewColumn).toBe(3);
        expect(plainOpenOptions(uri('/w/cpu.py'), undefined)).toEqual({ viewColumn: 2 });
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: 'not json' })).toEqual({ viewColumn: 2 });
    });

    it('shows the file beside the diagram when asked to, in the group that has it if one does', () => {
        // "Go to line N" over a stale graph: the diagram stays in sight.
        const beside = JSON.stringify({ selection: { start: { line: 4, character: 0 }, end: { line: 4, character: 0 } }, beside: true });
        tabs(text('/w/cpu.py'));
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: beside }).viewColumn).toBe(2);
        expect(plainOpenOptions(uri('/w/absent.py'), { jsonOpenerOptions: beside }).viewColumn).toBe(vscode.ViewColumn.Beside);
        // A column the diagram named is taken as it is.
        expect(plainOpenOptions(uri('/w/absent.py'), { jsonOpenerOptions: JSON.stringify({ beside: true, viewColumn: 3 }) }).viewColumn).toBe(3);
    });

    it('never shows the text over the diagram when beside it is asked for', () => {
        const diagramTab = { ...custom('/w/cpu.py', 'workflow.networkDiagram'), isActive: true };
        const textTab = { ...text('/w/cpu.py'), isActive: false };
        // The diagram's group has the text in a tab behind the diagram: a new group beside.
        expect(besideColumnFor(uri('/w/cpu.py'), [group(1, diagramTab, textTab)], group(1, diagramTab, textTab))).toBe(vscode.ViewColumn.Beside);
        // The reader is in the text, the diagram in another group: the text's group.
        const inText = group(2, { ...text('/w/cpu.py'), isActive: true });
        expect(besideColumnFor(uri('/w/cpu.py'), [group(1, diagramTab), inText], inText)).toBe(2);
        // Another group has the text: that one, whatever is active.
        expect(besideColumnFor(uri('/w/cpu.py'), [group(1, diagramTab, textTab), group(3, text('/w/cpu.py'))], group(1, diagramTab, textTab))).toBe(3);
    });

    it('takes options sent as args as GLSP did, the JSON over them', () => {
        tabs(text('/w/cpu.py'));
        const selection = { start: { line: 3, character: 0 }, end: { line: 3, character: 0 } };
        const options = plainOpenOptions(uri('/w/cpu.py'), { selection, preview: false, jsonOpenerOptions: JSON.stringify({ preview: true }) });
        expect(options.selection?.start.line).toBe(3);
        expect(options.preview).toBe(true);
        expect(options.viewColumn).toBe(2);
    });

    it('leaves out what VS Code would refuse: a negative or broken range, a column with no group', () => {
        // `vscode.Range` throws on a negative line, and the throw would leave the message hook unanswered.
        tabs(text('/w/cpu.py'));
        const at = (line: number, character = 0) => ({ start: { line, character }, end: { line, character } });
        for (const selection of [at(-1), at(2, -3), at(1.5), { start: { line: 1 } }]) {
            expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: JSON.stringify({ selection }) }).selection).toBeUndefined();
        }
        // Column 0 is no group: the lookup goes on and finds the one with the file.
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: JSON.stringify({ viewColumn: 0 }) }).viewColumn).toBe(2);
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: JSON.stringify({ viewColumn: 2.5 }) }).viewColumn).toBe(2);
        expect(plainOpenOptions(uri('/w/cpu.py'), { jsonOpenerOptions: JSON.stringify({ viewColumn: -2 }) }).viewColumn).toBe(-2);
    });

    it('never takes a diagram for the editor of a default open', () => {
        registerDiagramViewType('workflow.networkDiagram');
        tabs(custom('/w/sub.py', 'workflow.networkDiagram'));
        expect(openColumnFor(uri('/w/sub.py'), { default: true })).toBeUndefined();
        // Asked for by name, the diagram is what is wanted.
        expect(openColumnFor(uri('/w/sub.py'), { viewType: 'workflow.networkDiagram' })).toBe(2);
    });
});
