/**
 * The files a sidecar product draws, told from their text, and the extensions
 * of its sources: what a product's light entry needs before the toolkit loads
 * (extension-core's `@dialogram/extension-core/lazy`), and what the profile is
 * assembled with (`createSidecarDiagramProfile`), from one place.
 *
 * Only type imports and the Python marker, which imports nothing: a product's
 * light bundle imports this module by its path,
 * `@dialogram/sidecar-toolkit/sidecar-source-marker`.
 */
import type { DiagramOpenabilityPredicate } from './diagram-openability.js';
import type { SidecarProfileInput } from './sidecar-diagram-profile.js';
import { pythonDecoratorMarker } from './python-source-marker.js';

/** The product's source extensions: `sourceExtensions` when given, else the one `sourceExtension`. */
export function sourceExtensionsOf(input: Pick<SidecarProfileInput, 'sourceExtension' | 'sourceExtensions'>): string[] {
    const many = (input.sourceExtensions ?? []).map(ext => ext.trim()).filter(ext => ext !== '');
    return many.length > 0 ? many : [input.sourceExtension];
}

/** The product's own answer: its predicate, or the one its Python imports and decorators give. */
export function openabilityPredicateOf(openability: SidecarProfileInput['openability']): DiagramOpenabilityPredicate | undefined {
    return openability?.predicate
        ?? (openability?.python ? pythonDecoratorMarker(openability.python) : undefined);
}

/**
 * The marked sources of a profile input, as the profile has them (`key`,
 * `sourceMarker`, `sourceExtensions`): for a light entry, which keeps
 * `<key>.diagramSources` before the platform loads.
 */
export function sidecarMarkedSources(
    input: Pick<SidecarProfileInput, 'key' | 'sourceExtension' | 'sourceExtensions' | 'openability'>
): { key: string; sourceMarker?: DiagramOpenabilityPredicate; sourceExtensions: string[] } {
    return {
        key: input.key,
        sourceMarker: openabilityPredicateOf(input.openability),
        sourceExtensions: sourceExtensionsOf(input)
    };
}
