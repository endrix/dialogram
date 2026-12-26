/**
 * The catalog of definitions, `@dialogram/extension-core/catalog`: a tree view
 * of the product's that lists the definitions its workspace holds, grouped by
 * kind or by project, read by a provider the product supplies
 * (`extension/catalog/definition-catalog-vscode.ts`).
 *
 * Nothing here imports GLSP, the diagram server or the chat, so a product
 * registers its catalog from its light bundle, beside the lazy platform, and
 * the catalog loads nothing of the diagrams. `test/lazy-entry-light.test.ts`
 * keeps it so.
 */
export {
    registerDefinitionCatalog,
    type DefinitionCatalogCommands,
    type DefinitionCatalogHandle,
    type DefinitionCatalogOptions
} from './extension/catalog/definition-catalog-vscode';
export {
    type CatalogGrouping,
    type CatalogProblem,
    type CatalogProjectSnapshot,
    type CatalogSnapshot,
    type CatalogState
} from './extension/catalog/catalog-model';
export {
    DEFINITION_CATALOG_CONTRACT,
    type DefinitionCatalogProvider,
    type DefinitionFault,
    type DefinitionFolder,
    type DefinitionIndex,
    type DefinitionIndexRequest,
    type DefinitionItem,
    type DefinitionKind,
    type DefinitionLocation,
    type DefinitionPlacement,
    type DefinitionPlacementReply,
    type DefinitionPlacementRequest,
    type DefinitionProject,
    type DefinitionWatch,
    type PlacementAnswer,
    type PlacementArgument,
    type PlacementChecked,
    type PlacementTarget
} from '@dialogram/shared/definition-catalog';
export { type DefinitionPlacementOptions } from './extension/catalog/add-to-diagram';
