// @vitest-environment happy-dom
/**
 * The property panel's contribution point for a node's panel
 * (`node-section.ts`): Basic Info rows, a section after Annotations and one
 * last, a preparation before a selected node is drawn, the in-place update
 * while the model changes, and a one-time install with a redraw for answers
 * that arrive later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Container, ContainerModule } from 'inversify';
import { ChangeBoundsTool, TYPES } from '@eclipse-glsp/client';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes } from '@dialogram/shared';
import { NodeSectionContribution, type NodeSectionHost } from '../src/node-section';
import { createPropertySection } from '../src/property-section';
import { PropertyPanel } from '../src/property-panel';
import { workflowFeaturesModule } from '../src/stock-features.module';
import { installPage, taskNode } from './panel-harness/harness';
import { TestPanel, resetPanel, rootOf, section } from './panel-harness/panel';

vi.mock('../src/vscode-ui', async () => (await import('./panel-harness/harness')).vscodeUiModule());
// The stock module starts loading the edge router's WASM; nothing here routes.
vi.mock('../src/libavoid-loader', async (original) => ({
    ...(await original<typeof import('../src/libavoid-loader')>()),
    preloadLibavoid: async () => undefined
}));

type Call = [hook: string, ...args: unknown[]];

/** A contribution that records each call and draws one row and two sections. */
function probe(calls: Call[] = [], tag = 'probe', id = tag): NodeSectionContribution & { host?: NodeSectionHost } {
    const contribution: NodeSectionContribution & { host?: NodeSectionHost } = {
        id,
        install(host) {
            calls.push(['install']);
            contribution.host = host;
        },
        prepare(node, root) {
            calls.push(['prepare', node.id, root]);
        },
        infoRows(node) {
            calls.push(['infoRows', node.id]);
            return [{ label: `${tag} row`, value: `for ${node.id}` }];
        },
        afterAnnotations(node, context) {
            calls.push(['afterAnnotations', node.id, context.entityName]);
            return createPropertySection(`${tag} after`);
        },
        last(node, context) {
            calls.push(['last', node.id, context.entityName]);
            return createPropertySection(`${tag} last`);
        },
        modelChanged(node, content) {
            calls.push(['modelChanged', node.id, content.id]);
        }
    };
    return contribution;
}

function panelWith(contributions: NodeSectionContribution[] | undefined): TestPanel {
    const panel = new TestPanel();
    (panel as any).contributedNodeSections = contributions;
    return panel;
}

const content = () => document.getElementById('property-content')!;
const sectionTitles = () =>
    [...content().children].map(s => s.querySelector('.section-title')?.textContent?.replace(/\s*\(\d+\)$/, '') ?? '');
const infoKeys = () => [...section('Basic Info')!.querySelectorAll('.pp-akey')].map(k => k.textContent!.trim());

beforeEach(() => {
    resetPanel();
    installPage();
});

afterEach(() => {
    delete (globalThis as any).diagramIdentifier;
});

describe('a node section contribution', () => {
    it('adds Basic Info rows after the type, a section after Annotations, and the last section', () => {
        const calls: Call[] = [];
        panelWith([probe(calls)]).show(taskNode('probed', []));
        expect(infoKeys()).toEqual(['Name', 'Type', 'probe row']);
        const titles = sectionTitles();
        expect(titles[titles.indexOf('Annotations') + 1]).toBe('probe after');
        expect(titles.at(-1)).toBe('probe last');
        expect(calls.map(c => c[0])).toEqual(['prepare', 'infoRows', 'afterAnnotations', 'last']);
        expect(calls[2]).toEqual(['afterAnnotations', 'node:scope:root:probed', 'probed']);
    });

    it('has the rows of a frame that is no node to itself: its title alone without them, and no type, annotations nor parameters', () => {
        const frame = (args: Record<string, unknown>): any => ({ id: 'scope:one', type: WorkflowDiagramTypes.NODE_GROUP, args, children: [] });
        const titled = { [WorkflowDiagramMetadata.GROUP_LABEL]: 'if a > 3' };
        const row = (key: string) => [...section('Basic Info')!.querySelectorAll('.pp-arow')].find(each => each.querySelector('.pp-akey')?.textContent === key)?.querySelector('.pp-aval')?.textContent?.trim();
        panelWith(undefined).show(frame(titled));
        expect(infoKeys()).toEqual(['Name']);
        expect(row('Name')).toBe('if a > 3');
        expect(sectionTitles()).toEqual(['Basic Info']);

        const calls: Call[] = [];
        panelWith([probe(calls)]).show(frame(titled));
        expect(infoKeys()).toEqual(['probe row']);
        expect(sectionTitles()).toEqual(['Basic Info', 'probe after', 'probe last']);
        expect(calls.at(-1)).toEqual(['last', 'scope:one', 'if a > 3']);

        // The frame a node opened in place is drawn as is that node.
        panelWith([probe()]).show(frame({ ...titled, ...taskNode('opened', []).args, [WorkflowDiagramMetadata.OPEN_NODE_KEY]: 'opened' }));
        expect(infoKeys()).toEqual(['Name', 'Type', 'probe row']);
        expect(row('Name')).toBe('opened');
        expect(sectionTitles()).toEqual(['Basic Info', 'Annotations', 'probe after', 'Definition Parameters', 'probe last']);
    });

    it('comes after the note the producer adds about the node, a row of its own', () => {
        const noted = taskNode('noted', []);
        noted.args[WorkflowDiagramMetadata.NODE_NOTE] = 'One connection of it is not drawn.';
        panelWith([probe()]).show(noted);
        expect(infoKeys()).toEqual(['Name', 'Type', 'Note', 'probe row']);
        expect(section('Basic Info')!.textContent).toContain('One connection of it is not drawn.');
    });

    it('asks contributions in the order they were bound', () => {
        panelWith([probe([], 'first'), probe([], 'second')]).show(taskNode('two', []));
        expect(infoKeys().slice(2)).toEqual(['first row', 'second row']);
        const titles = sectionTitles();
        const after = titles.indexOf('Annotations') + 1;
        expect(titles.slice(after, after + 2)).toEqual(['first after', 'second after']);
        expect(titles.slice(-2)).toEqual(['first last', 'second last']);
    });

    it('is replaced by a later contribution of the same id, which keeps its place', () => {
        const first: Call[] = [];
        panelWith([probe(first, 'first', 'shared'), probe([], 'other'), probe([], 'second', 'shared')]).show(taskNode('swapped', []));
        expect(first).toEqual([]);
        expect(infoKeys().slice(2)).toEqual(['second row', 'other row']);
        expect(sectionTitles().slice(-2)).toEqual(['second last', 'other last']);
    });

    it('prepares a selected node with the root, but not the node of a selected port', () => {
        const calls: Call[] = [];
        const node = taskNode('ported', []);
        const port = { id: `${node.id}:in`, type: 'port', args: { [WorkflowDiagramMetadata.IS_INPUT_PORT]: true }, parent: node, children: [] };
        node.children = [port];
        const root = rootOf(node, port);
        const panel = panelWith([probe(calls)]);
        panel.show(node, root);
        expect(calls[0]).toEqual(['prepare', node.id, root]);
        calls.length = 0;
        (panel as any).updateContent(port);
        expect(calls.map(c => c[0])).toEqual(['infoRows', 'afterAnnotations', 'last']);
    });

    it('updates in place when the model changes for the node shown, and the panel does not redraw', () => {
        const calls: Call[] = [];
        const node = taskNode('streaming', []);
        const panel = panelWith([probe(calls)]);
        panel.show(node);
        const drawn = content().firstElementChild;
        calls.length = 0;
        panel.modelRootChanged(rootOf({ ...node, args: { ...node.args, extra: 1 } }) as any);
        expect(calls).toEqual([['modelChanged', node.id, 'property-content']]);
        expect(content().firstElementChild).toBe(drawn);
    });

    it('is not told of model changes while the panel is collapsed or shows no node', () => {
        const calls: Call[] = [];
        const node = taskNode('quiet', []);
        const panel = panelWith([probe(calls)]);
        panel.show(node);
        calls.length = 0;
        document.getElementById('property-panel')!.classList.add('collapsed');
        panel.modelRootChanged(rootOf(node) as any);
        document.getElementById('property-panel')!.classList.remove('collapsed');
        (panel as any).showNoSelection();
        panel.modelRootChanged(rootOf(node) as any);
        expect(calls.filter(c => c[0] === 'modelChanged')).toEqual([]);
    });

    it('redraws through its host only the node shown, and only while the panel is open', () => {
        const calls: Call[] = [];
        const contribution = probe(calls);
        const panel = panelWith([contribution]);
        (panel as any).installNodeSections();
        expect(calls).toEqual([['install']]);
        const node = taskNode('shown', []);
        panel.show(node);
        calls.length = 0;

        contribution.host!.redrawIfShowing('node:scope:root:other');
        expect(calls).toEqual([]);

        document.getElementById('property-panel')!.classList.add('collapsed');
        contribution.host!.redrawIfShowing(node.id);
        expect(calls).toEqual([]);

        document.getElementById('property-panel')!.classList.remove('collapsed');
        contribution.host!.redrawIfShowing(node.id);
        expect(calls.map(c => c[0])).toEqual(['prepare', 'infoRows', 'afterAnnotations', 'last']);
    });
});

describe('a redraw a contribution asks for', () => {
    it('tells the annotation editors not to ask for discovery again', () => {
        const asked: boolean[] = [];
        const editor = {
            annotationName: 'probe',
            reservedArgs: [],
            render: (context: { requestDiscovery: boolean }) => { asked.push(context.requestDiscovery); }
        };
        const contribution = probe();
        const panel = panelWith([contribution]);
        (panel as any).contributedAnnotationEditors = [editor];
        (panel as any).installNodeSections();
        const node = taskNode('asking', [{ name: 'probe', arguments: [] }]);
        panel.show(node);
        contribution.host!.redrawIfShowing(node.id);
        expect(asked).toEqual([true, false]);
    });
});

describe('the node sections the panel is given', () => {
    const dispatcher = { dispatch: async () => undefined, dispatchAll: async () => undefined };

    function stockContainer(...products: ContainerModule[]): Container {
        const container = new Container();
        // What the stock module rebinds, as GLSP's default modules bind it.
        container.bind(ChangeBoundsTool).toSelf().inSingletonScope();
        container.bind(TYPES.IActionDispatcher).toConstantValue(dispatcher);
        container.load(workflowFeaturesModule, ...products);
        return container;
    }

    const kinds = (panel: PropertyPanel) =>
        (panel as any).nodeSections().map((s: NodeSectionContribution) => s.constructor?.name === 'Object' ? 'product' : s.constructor?.name);

    it('are none in the stock diagram, and only a product’s, installed once, when it binds one', () => {
        const calls: Call[] = [];
        const product = new ContainerModule(bind => {
            bind(NodeSectionContribution).toConstantValue(probe(calls));
        });
        expect(kinds(stockContainer().get(PropertyPanel))).toEqual([]);
        expect(kinds(stockContainer(product).get(PropertyPanel))).toEqual(['product']);
        expect(calls).toEqual([['install']]);
    });

    it('are those every module binds, in the order they were bound, each installed once after injection', () => {
        const first: Call[] = [];
        const second: Call[] = [];
        const one = probe(first, 'one');
        const two = probe(second, 'two');
        const panel = stockContainer(
            new ContainerModule(bind => { bind(NodeSectionContribution).toConstantValue(one); }),
            new ContainerModule(bind => { bind(NodeSectionContribution).toConstantValue(two); })
        ).get(PropertyPanel);
        expect((panel as any).nodeSections()).toEqual([one, two]);
        expect([first, second]).toEqual([[['install']], [['install']]]);
    });

    it('take a later module’s contribution in place of an earlier one’s of the same id', () => {
        const earlier: Call[] = [];
        const calls: Call[] = [];
        const mine = probe(calls, 'mine', 'agent');
        const panel = stockContainer(
            new ContainerModule(bind => { bind(NodeSectionContribution).toConstantValue(probe(earlier, 'theirs', 'agent')); }),
            new ContainerModule(bind => { bind(NodeSectionContribution).toConstantValue(mine); })
        ).get(PropertyPanel);
        expect((panel as any).nodeSections()).toEqual([mine]);
        expect([earlier, calls]).toEqual([[], [['install']]]);
    });

    it('are none when nothing is bound', () => {
        const container = new Container();
        container.bind(TYPES.IActionDispatcher).toConstantValue(dispatcher);
        container.bind(PropertyPanel).toSelf();
        expect(kinds(container.get(PropertyPanel))).toEqual([]);
    });
});
