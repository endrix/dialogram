/**
 * "Add to Diagram" on a row of the catalog: the definition's node created on
 * the diagram editor in front, as the palette creates it.
 *
 * The catalog runs in the product's light bundle and knows no diagram: it
 * finds the diagram editor in front by the tab VS Code has in front (a
 * custom editor of the product's diagram view type), asks the platform's
 * place command what that editor shows (`target`), asks the provider whether
 * the definition may go there (`canPlace`), and has the platform send the
 * placement (`place`). The platform has the diagram send its palette's
 * create operation; the product's create handler does the write, its
 * questions, the place, undo and the outcome. Nothing here writes a file.
 *
 * "In front" is VS Code's active editor: the tab in front of the active
 * editor group, which stays the editor last used when the catalog has the
 * focus. Of two diagram editors of one document (a split), the one of that
 * group. A diagram that is open but not in front is not used.
 */
import type {
    DefinitionCatalogProvider,
    DefinitionItem,
    DefinitionPlacementReply,
    DefinitionPlacementRequest,
    DefinitionProject,
    PlacementAnswer,
    PlacementArgument,
    PlacementTarget
} from '@dialogram/shared/definition-catalog';
import { oneLine } from '@dialogram/shared/one-line';
import type { CatalogNode } from './catalog-model';

/** How the catalog reaches the platform's side of "Add to Diagram". */
export interface DefinitionPlacementOptions {
    /** The view type of the product's diagram editor (`contributes.customEditors`). */
    viewType: string;
    /** The platform's place command: the profile's `commands.placeDefinition`. */
    command: string;
}

/** The tab VS Code has in front, as far as "Add to Diagram" reads it. */
export interface FrontTab {
    /** The custom editor's view type, for a custom editor's tab. */
    viewType?: string;
    /** The document's URI. */
    documentUri?: string;
    /** Its editor group's column. */
    viewColumn?: number;
}

export interface AddToDiagramHost {
    frontTab(): FrontTab | undefined;
    executeCommand(command: string, request: DefinitionPlacementRequest): Promise<unknown>;
    /** The catalog's projects, as last found. */
    projects(): readonly DefinitionProject[];
    /** A notice that something was not done, and why. */
    tell(text: string): void;
}

/** The row is no definition (a group, a project, a problem): what the person is told. */
export const NOT_A_DEFINITION = 'Add to Diagram adds a definition: choose the row of a definition in the tree.';

/** The definition's row names no node to put on a diagram. */
export function noPlacement(item: DefinitionItem): string {
    return `'${item.name}' cannot be added to a diagram: this view gives it no node.`;
}

/** No diagram editor of the product in front. */
export function noDiagram(item: DefinitionItem): string {
    return `Open a diagram first: Add to Diagram puts '${item.name}' on the diagram in front.`;
}

/** The provider refused the placement: its reason made one line and cut as a product's line is, or a sentence of its own. */
export function refused(item: DefinitionItem, reason: unknown): string {
    const said = typeof reason === 'string' ? oneLine(reason)?.trim() : undefined;
    return said
        ? `'${item.name}' cannot be added to this diagram: ${said}`
        : `'${item.name}' cannot be added to this diagram, and its check gave no reason.`;
}

/** How long the provider's `canPlace` is waited for. */
export const CHECK_WAIT_MS = 5000;

/** The provider's check did not answer within `CHECK_WAIT_MS`. */
export function noAnswerInTime(item: DefinitionItem): string {
    return `'${item.name}' was not added: the check of whether it may go on this diagram did not answer within ${CHECK_WAIT_MS / 1000} seconds.`;
}

/** The provider's check answered something that is neither a yes nor a refusal. */
export function noReadableAnswer(item: DefinitionItem): string {
    return `'${item.name}' was not added: the check of whether it may go on this diagram gave no answer it could read.`;
}

/** The first line of what a check threw, made one line and cut as a product's line is. */
function thrown(error: unknown): string | undefined {
    const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    return oneLine(text.split(/\r\n|[\n\r\u2028\u2029]/)[0])?.trim() || undefined;
}

/** The provider's answer, waited for `CHECK_WAIT_MS` at most: a yes with its arguments, or what the person is told. */
async function checked(
    item: DefinitionItem,
    provider: DefinitionCatalogProvider,
    target: PlacementTarget
): Promise<{ args?: Record<string, PlacementArgument> } | { told: string }> {
    if (!provider.canPlace) {
        return {};
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>(resolve => {
        timer = setTimeout(() => resolve('late'), CHECK_WAIT_MS);
    });
    let answer: unknown;
    try {
        const asked = Promise.resolve().then(() => provider.canPlace!(item, target));
        // A check that answers after the bound answers nothing: its answer, or its error, is dropped.
        asked.catch(() => undefined);
        answer = await Promise.race([asked, late]);
    } catch (error) {
        const said = thrown(error);
        return { told: `'${item.name}' cannot be added to this diagram: the check of it failed${said ? ` (${said})` : ''}.` };
    } finally {
        clearTimeout(timer);
    }
    if (answer === 'late') {
        return { told: noAnswerInTime(item) };
    }
    const reply = answer as Partial<PlacementAnswer> | null | undefined;
    if (!reply || typeof reply !== 'object' || (reply.ok !== true && reply.ok !== false)) {
        return { told: noReadableAnswer(item) };
    }
    if (reply.ok === false) {
        return { told: refused(item, (reply as { reason?: unknown }).reason) };
    }
    const args = (reply as { args?: unknown }).args;
    return args && typeof args === 'object' && !Array.isArray(args) ? { args: args as Record<string, PlacementArgument> } : {};
}

/** The deepest project root that holds `uri`. */
export function projectOf(uri: string, projects: readonly DefinitionProject[]): DefinitionProject | undefined {
    let found: DefinitionProject | undefined;
    for (const project of projects) {
        const root = project.root.replace(/\/$/, '');
        if ((uri === root || uri.startsWith(`${root}/`)) && (!found || root.length > found.root.replace(/\/$/, '').length)) {
            found = project;
        }
    }
    return found;
}

/** The reason of a refusal, or undefined for a yes. */
function reasonOf(answer: { ok: boolean; reason?: string } | undefined): string | undefined {
    return answer && !answer.ok ? answer.reason ?? '' : undefined;
}

function isReply(value: unknown): value is DefinitionPlacementReply {
    return !!value && typeof value === 'object' && typeof (value as { ok?: unknown }).ok === 'boolean'
        && ((value as { ok: boolean }).ok || typeof (value as { reason?: unknown }).reason === 'string');
}

/**
 * Puts the definition of `node` on the diagram editor in front, or tells the
 * person why not. Resolves once the placement is sent (the product's create
 * handler then asks what it must, and says its outcome), or refused.
 */
export async function addToDiagram(
    node: CatalogNode | undefined,
    provider: DefinitionCatalogProvider,
    placement: DefinitionPlacementOptions | undefined,
    host: AddToDiagramHost
): Promise<'sent' | 'refused'> {
    if (node?.type !== 'item') {
        host.tell(NOT_A_DEFINITION);
        return 'refused';
    }
    const item = node.item;
    if (!placement || !item.place) {
        host.tell(noPlacement(item));
        return 'refused';
    }
    const tab = host.frontTab();
    if (!tab || tab.viewType !== placement.viewType || !tab.documentUri) {
        host.tell(noDiagram(item));
        return 'refused';
    }
    const label = `'${item.name}'`;
    const ask = async (request: DefinitionPlacementRequest): Promise<DefinitionPlacementReply | undefined> => {
        try {
            const reply = await host.executeCommand(placement.command, request);
            return isReply(reply) ? reply : undefined;
        } catch {
            // The platform is not there to answer: no diagram editor of it is open.
            return undefined;
        }
    };
    const where = { documentUri: tab.documentUri, ...(tab.viewColumn !== undefined ? { viewColumn: tab.viewColumn } : {}) };
    const shown = await ask({ step: 'target', ...where, label });
    if (!shown) {
        host.tell(noDiagram(item));
        return 'refused';
    }
    const shownRefusal = reasonOf(shown as { ok: boolean; reason?: string });
    if (shownRefusal !== undefined) {
        host.tell(oneLine(shownRefusal) ?? noDiagram(item));
        return 'refused';
    }
    if (!shown.ok || !shown.target) {
        host.tell(noDiagram(item));
        return 'refused';
    }
    const project = projectOf(shown.target.uri, host.projects());
    const target: PlacementTarget = {
        ...shown.target,
        ...(project ? { rootUri: project.root, projectId: project.id } : {})
    };
    const answer = await checked(item, provider, target);
    if ('told' in answer) {
        host.tell(answer.told);
        return 'refused';
    }
    const added = answer.args;
    const sent = await ask({
        step: 'place',
        ...where,
        label,
        checked: { documentUri: shown.target.documentUri, uri: shown.target.uri, ...(shown.target.view !== undefined ? { view: shown.target.view } : {}) },
        placement: {
            elementTypeId: item.place.elementTypeId,
            args: { ...(item.place.args ?? {}), ...(added ?? {}) }
        }
    });
    if (!sent || !sent.ok) {
        const reason = reasonOf(sent as { ok: boolean; reason?: string } | undefined);
        host.tell((reason !== undefined ? oneLine(reason) : undefined) ?? noDiagram(item));
        return 'refused';
    }
    return 'sent';
}
