/**
 * What the diagram's own export calls on (svg-export-command.ts), recorded
 * once the container exists: the action dispatcher, which redraws the diagram
 * for a full-detail export, and the model's root, whose scroll and zoom are
 * put back after it. The export is started from outside the container (the
 * extension's command, the palette's button, a product's menu), so it finds
 * them here, by the diagram's dispatcher where a page holds more than one,
 * rather than being handed them.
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

    postModelInitialization(): void {
        setSvgExportContext({
            dispatcher: this.actionDispatcher,
            root: () => this.editorContext.modelRoot as unknown as { id: string; scroll?: { x: number; y: number }; zoom?: number },
            // The diagram's own element: a page may draw two.
            container: () => {
                const id = this.viewerOptions?.baseDiv;
                return id && typeof document !== 'undefined' ? document.getElementById(id) : null;
            }
        });
    }
}
