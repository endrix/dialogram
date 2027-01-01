/**
 * What the palette makes may be made in a group that takes nodes.
 *
 * GLSP asks the innermost element under the pointer whether it can hold what
 * the chosen tool makes, and reads the answer from its type's hint. A group's
 * hint names nothing it can hold, so a click over any group was refused and
 * nothing was sent. Which groups take nodes is not a matter of their type:
 * each says so (`GROUP_ACCEPTS`), and the one under the pointer is asked
 * here. Any other group refuses as before. The server reads the same group
 * from the place of the click (`groupAt`).
 */
import { ContainerManager, type ContainerElement, type InsertOptions } from '@eclipse-glsp/client';
import { injectable } from 'inversify';
import { goesInGroups, takesNodes } from '@dialogram/shared';

@injectable()
export class GroupContainerManager extends ContainerManager {
    override isCreationAllowed(container: ContainerElement | undefined, elementTypeId: string, opts?: Partial<InsertOptions>): boolean {
        return super.isCreationAllowed(container, elementTypeId, opts) || (takesNodes(container) && goesInGroups(elementTypeId));
    }
}
