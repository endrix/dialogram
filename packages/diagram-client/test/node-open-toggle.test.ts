/**
 * The toggle in the header of a node holding a graph of its own, and in its
 * frame's header when open: a left press asks the server to open or close
 * it, a press anywhere else is left to the tools. The drawing is read from
 * the sources, as the other view tests do.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ToggleNodeOpenOperation, WorkflowDiagramMetadata } from '@dialogram/shared';
import { NODE_OPEN_TOGGLE_ATTR, NodeOpenToggleMouseListener, nodeOpenToggle, nodeOpenToggleOf, openTitleOf } from '../src/node-open-toggle';
import { bindNodeOpenToggle, nodeOpenToggleModule } from '../src/node-open-toggle.module';
import { recordModuleRegistrations, sortEntries } from './container-registration-recorder';

function pressOn(nodeId: string | undefined, button = 0): MouseEvent & { stopped: boolean } {
    const toggle = nodeId ? { getAttribute: (name: string) => (name === NODE_OPEN_TOGGLE_ATTR ? nodeId : null) } : null;
    const event = {
        button,
        stopped: false,
        target: { closest: (selector: string) => (selector === `[${NODE_OPEN_TOGGLE_ATTR}]` ? toggle : null) },
        preventDefault() {},
        stopPropagation() { event.stopped = true; }
    };
    return event as unknown as MouseEvent & { stopped: boolean };
}

describe('the node toggle', () => {
    const listener = new NodeOpenToggleMouseListener();

    it('opens or closes the node it belongs to', () => {
        const event = pressOn('EndBusy');
        expect(listener.mouseDown({} as any, event)).toEqual([ToggleNodeOpenOperation.create({ nodeId: 'EndBusy' })]);
        expect(event.stopped).toBe(true);
    });

    it('leaves a press elsewhere, or with another button, to the tools', () => {
        expect(listener.mouseDown({} as any, pressOn(undefined))).toEqual([]);
        expect(listener.mouseDown({} as any, pressOn('EndBusy', 2))).toEqual([]);
        expect(nodeOpenToggleOf({ target: null })).toBeUndefined();
    });

    it('is a + to open and a − to close, carrying the element it toggles', () => {
        const drawn = (open: boolean) => nodeOpenToggle('n1', open, 'q', 10, 10) as any;
        // The test stub's svg: { tag, props, children }.
        expect(drawn(false).props.attrs[NODE_OPEN_TOGGLE_ATTR]).toBe('n1');
        const marks = (open: boolean) => drawn(open).children.filter((c: any) => c.props?.class?.['node-open-toggle-mark']).length;
        expect([marks(false), marks(true)]).toEqual([2, 1]);
    });

    it('says what its producer says when pointed at, else that it opens the node', () => {
        const titleOf = (title?: string) => (nodeOpenToggle('n1', false, 'scf.for', 10, 10, title) as any).children
            .find((c: any) => c.tag === 'title').children.join('');
        expect(titleOf()).toBe('Open scf.for: show what it is made of');
        expect(titleOf('Open scf.for: 1200 operations inside')).toBe('Open scf.for: 1200 operations inside');
        // The node's own text, where it has one that says something.
        expect(openTitleOf({ args: { [WorkflowDiagramMetadata.NODE_OPEN_TITLE]: 'Open it: slow' } })).toBe('Open it: slow');
        expect(openTitleOf({ args: { [WorkflowDiagramMetadata.NODE_OPEN_TITLE]: '  ' } })).toBeUndefined();
        expect(openTitleOf({ args: {} })).toBeUndefined();
        expect(openTitleOf(undefined)).toBeUndefined();
        // The header hands it to the toggle it draws.
        const here = path.dirname(fileURLToPath(import.meta.url));
        const views = readFileSync(path.resolve(here, '../src/views.ts'), 'utf8');
        const header = /export class HeaderCompartmentView[\s\S]*?\n}\n/.exec(views)?.[0] ?? '';
        expect(header).toContain('openTitleOf(parent)');
    });

    it('is drawn in an openable node’s header and an open frame’s, and its listener is bound', () => {
        const here = path.dirname(fileURLToPath(import.meta.url));
        const views = readFileSync(path.resolve(here, '../src/views.ts'), 'utf8');
        const module = readFileSync(path.resolve(here, '../src/node-open-toggle.module.ts'), 'utf8');
        const features = readFileSync(path.resolve(here, '../src/stock-features.module.ts'), 'utf8');
        expect(views).toMatch(/NODE_OPENABLE\] === true\s*\?\s*\[nodeOpenToggle\(/);
        expect(views).toMatch(/openNode \? \[nodeOpenToggle\(String\(node\.id\), true/);
        expect(module).toMatch(/bindAsService\(context, TYPES\.MouseListener, NodeOpenToggleMouseListener\)/);
        expect(features).toContain('bindNodeOpenToggle(context);');
    });

    it('comes as a module of its own, with its anchor, for a product without the stock features', () => {
        expect(recordModuleRegistrations([nodeOpenToggleModule])).toEqual(sortEntries([
            { op: 'bindAsService', service: 'Symbol(stub.MouseListener)', impl: 'NodeOpenToggleMouseListener' },
            { op: 'bind', id: 'ToggleAnchor', scope: 'singleton', to: 'self' },
            { op: 'bind', id: 'Symbol(stub.IGModelRootListener)', to: 'service:ToggleAnchor' },
            { op: 'bind', id: 'FeedbackAwareUpdateModelCommand', to: 'AnchoredUpdateModelCommand' }
        ]));
        // Loaded with the stock features, which bind the same, it binds nothing twice.
        const bound = new Set<unknown>();
        const recorded: unknown[] = [];
        const context = {
            isBound: (id: unknown) => bound.has(id),
            bind: (id: unknown) => {
                bound.add(id);
                recorded.push(id);
                const chain: any = { toSelf: () => chain, inSingletonScope: () => chain, to: () => chain, toService: () => chain, toDynamicValue: () => chain };
                return chain;
            },
            rebind: (id: unknown) => context.bind(id)
        };
        bindNodeOpenToggle(context as any);
        const once = recorded.length;
        bindNodeOpenToggle(context as any);
        expect(recorded.length).toBe(once);
        const here = path.dirname(fileURLToPath(import.meta.url));
        const barrel = readFileSync(path.resolve(here, '../src/index.ts'), 'utf8');
        expect(barrel).toContain("export { bindNodeOpenToggle, bindToggleAnchor, nodeOpenToggleModule } from './node-open-toggle.module';");
        expect(barrel).toContain("export { NodeOpenToggleMouseListener } from './node-open-toggle';");
        // And the operation, which a page with no server answers in the client.
        expect(barrel).toContain("export { ToggleNodeOpenOperation } from '@dialogram/shared';");
    });
});
