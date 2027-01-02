/**
 * What the palette makes may be made in a group that takes nodes.
 *
 * GLSP asks the innermost element under the pointer whether it can hold what
 * the chosen tool makes, and reads the answer from its type's hint. A group's
 * hint names nothing it can hold, so a click over any group was refused and
 * nothing was sent. Which groups take nodes is not a matter of their type:
 * each says so (`GROUP_ACCEPTS`), and the one under the pointer is asked
 * here. Any other group refuses as before.
 *
 * GLSP looks for that element where the ghost of the new node is, which goes
 * from line to line of the grid: at the edge of a group it stood in the next
 * one, or beside it, with the pointer still in the group. Where groups take
 * nodes, the one the pointer is in is asked, and the request names it.
 */
import { ContainerManager, type ContainerElement, type GModelElement, type InsertOptions, type Point } from '@eclipse-glsp/client';
import { injectable } from 'inversify';
import { goesInGroups, groupsTakingNodes, takesNodes } from '@dialogram/shared';

@injectable()
export class GroupContainerManager extends ContainerManager {
    override isCreationAllowed(container: ContainerElement | undefined, elementTypeId: string, opts?: Partial<InsertOptions>): boolean {
        return super.isCreationAllowed(container, elementTypeId, opts) || (takesNodes(container) && goesInGroups(elementTypeId));
    }

    override findContainer(location: Point, ctx: GModelElement, evt?: MouseEvent): ContainerElement | undefined {
        const pointer = (this.changeBoundsManager as { positionTracker?: { lastPositionOnDiagram?: Point } }).positionTracker?.lastPositionOnDiagram;
        return super.findContainer(pointer && groupsTakingNodes(ctx.root).length > 0 ? pointer : location, ctx, evt);
    }
}
