/**
 * What the diagram's own export calls on (svg-export-command.ts), recorded
 * once the container exists: the action dispatcher, which redraws the diagram
 * for a full-detail export, and the model's root, whose scroll and zoom are
 * put back after it. The export is started from outside the container (the
 * extension's command, the palette's button, a product's menu), so it finds
 * them here, by the diagram's dispatcher where a page holds more than one,
 * rather than being handed them.
 *
 * Recorded as soon as the dispatcher is ready, and again once the model is
 * drawn, which makes the diagram the last one shown. A diagram whose host
 * pushes its model, with a client that answers no request (the panes of a
 * product's diff), never reaches the second: its load stops before, and an
 * export asked of its dispatcher copied the first diagram on the page. The
 * first record does not make the diagram the last one shown: a picture asked
 * for while a second diagram loads is still of the one drawn.
 */
import { EditorContextService, TYPES, type IActionDispatcher, type IDiagramStartup } from '@eclipse-glsp/client';
import { inject, injectable, optional } from 'inversify';
import { setSvgExportContext } from './svg-export-command';

@injectable()
export class SvgExportStartup implements IDiagramStartup {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    @inject(EditorContextService)
    protected readonly editorContext!: EditorContextService;

    @inject(TYPES.ViewerOptions) @optional()
    protected readonly viewerOptions?: { baseDiv?: string };

    preInitialize(): void {
        this.record(false);
    }

    postModelInitialization(): void {
        this.record(true);
    }

    protected record(shown: boolean): void {
        const id = this.viewerOptions?.baseDiv;
        setSvgExportContext(
            {
                dispatcher: this.actionDispatcher,
                // GLSP's getter throws while there is no model yet.
                root: () => {
                    try {
                        return this.editorContext.modelRoot as unknown as { id: string; scroll?: { x: number; y: number }; zoom?: number };
                    } catch {
                        return undefined;
                    }
                },
                // The diagram's own element, where it says which: a page may
                // draw two.
                ...(id && typeof document !== 'undefined' ? { container: () => document.getElementById(id) } : {})
            },
            { shown }
        );
    }
}
