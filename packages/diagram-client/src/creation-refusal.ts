/**
 * Why a click of the palette's tool made nothing, in the product's words.
 *
 * Where the element under the pointer does not take what the chosen tool
 * makes, GLSP's tool sends nothing and ends: all the person had was the
 * pointer's "not allowed" before the click. Only the product knows what its
 * elements take, and what to click instead. It binds a contribution in a
 * feature module:
 *
 *     bind(CreationRefusalContribution).toConstantValue(myWords);
 *
 * and the first line a contribution gives is shown as the client's other short
 * notices are (`VscodeUi.infoMessage`). With none, nothing is shown, as
 * before. One contribution per `id`, a later binding replacing an earlier one.
 */
import {
    DisposableCollection, NodeCreationTool, NodeCreationToolMouseListener, type Action, type Disposable, type GhostElement, type GModelElement
} from '@eclipse-glsp/client';
import { injectable, multiInject, optional } from 'inversify';
import { lastPerKey } from './contributions';
import type { PropertyElement } from './property-model';
import { VscodeUi } from './vscode-ui';

export const CreationRefusalContribution = Symbol.for('dialogram.CreationRefusalContribution');

export interface CreationRefusalContribution {
    /** What the contribution is, for a later binding to replace it. */
    readonly id: string;

    /**
     * One line for the person who clicked on `element` with the tool that
     * makes an `elementTypeId`, or nothing. `element` is the one that was
     * asked and does not take it: the innermost under the pointer that holds
     * others (a group, not the title or the port in it), else the one clicked.
     */
    refusalOf(element: PropertyElement, elementTypeId: string): string | undefined;
}

@injectable()
export class ExplainingNodeCreationTool extends NodeCreationTool {
    @multiInject(CreationRefusalContribution) @optional()
    protected readonly contributions: readonly CreationRefusalContribution[] | undefined;

    /** Show what a product says of a click on `element` that made nothing. */
    sayRefusal(element: PropertyElement, elementTypeId: string): void {
        for (const contribution of lastPerKey(this.contributions, ({ id }) => id)) {
            const line = contribution.refusalOf(element, elementTypeId)?.trim();
            if (line) {
                VscodeUi.instance.infoMessage(line);
                return;
            }
        }
    }

    protected override createNodeCreationListener(ghostElement: GhostElement): Disposable {
        const listener = new ExplainingNodeCreationMouseListener(this.triggerAction, this, ghostElement);
        return new DisposableCollection(listener, this.mouseTool.registerListener(listener));
    }
}

/** GLSP's own, which also has a click on a place that takes nothing explained. */
export class ExplainingNodeCreationMouseListener extends NodeCreationToolMouseListener {
    override nonDraggingMouseUp(ctx: GModelElement, event: MouseEvent): Action[] {
        const { valid, container } = this.getTrackedInsert(ctx, event);
        if (!valid) {
            (this.tool as ExplainingNodeCreationTool).sayRefusal((container ?? ctx) as unknown as PropertyElement, this.elementTypeId);
        }
        return super.nonDraggingMouseUp(ctx, event);
    }
}
