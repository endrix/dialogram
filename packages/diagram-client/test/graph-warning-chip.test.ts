// @vitest-environment happy-dom
/**
 * The warning chip says a fault's place against the file the diagram shows:
 * the line alone for a fault in that file, the file's name and the line for
 * a fault in another (a module the shown one imports). The chip reads the
 * shown file from the model it is told of.
 */
import { afterEach, expect, it } from 'vitest';
import { WorkflowNavigationUi } from '../src/navigation-ui';

afterEach(() => {
    document.body.innerHTML = '';
});

const SOURCE = 'file:///w/src/flow.py';

function rootWith(errors: unknown[]): any {
    return {
        id: 'graph', type: 'graph', scroll: { x: 0, y: 0 }, zoom: 1, children: [],
        args: {
            sourceUri: SOURCE,
            'wf:workflowName': 'flow',
            'wf:selectedWorkflow': 'flow',
            'wf:availableWorkflows': ['flow'],
            'wf:errors': errors
        }
    };
}

function navigation(): WorkflowNavigationUi {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return new WorkflowNavigationUi({ dispatch: async () => undefined } as any, { sourceUri: SOURCE, container } as any);
}

const chip = (): HTMLElement | null => document.getElementById('workflow-graph-warning');

it('names the other file of a fault outside the file shown, and the line alone of one in it', () => {
    const ui = navigation();
    ui.onModelChanged(rootWith([{ message: 'SyntaxError: invalid syntax', file: '/w/src/pkg/a.py', line: 3 }]));
    expect(chip()?.hidden).toBe(false);
    expect(chip()?.textContent).toBe('SyntaxError: invalid syntax (a.py, line 3)');

    ui.onModelChanged(rootWith([{ message: 'SyntaxError: invalid syntax', file: '/w/src/flow.py', line: 5 }]));
    expect(chip()?.textContent).toBe('SyntaxError: invalid syntax (line 5)');
});

it('keeps what the message leaves out for the hover', () => {
    navigation().onModelChanged(rootWith([{ message: 'A connection is not drawn.', detail: 'n:9 is not in the graph' }]));
    expect(chip()?.textContent).toBe('A connection is not drawn.');
    expect(chip()?.title).toBe('A connection is not drawn.\nn:9 is not in the graph');
});
