/**
 * The toolkit's public surface: the one-call profile assembler and the types a
 * product needs to author its `SidecarProfileInput` literal. Everything else is
 * internal to the toolkit (tests import modules by path).
 */
export {
    createSidecarDiagramProfile,
    type SidecarProfileInput,
    type SidecarDialogramApi,
    type RunInput,
    type RunInputsRequest
} from './sidecar-diagram-profile.js';

export {
    type SidecarStatusSourceInput,
    type StatusCli
} from './cli-status-source.js';

export {
    type DiagramOpenabilityPredicate
} from './diagram-openability.js';

export { type PythonSourceMarkerSpec } from './python-source-marker.js';

export { runPictureBase, recordedRunFolder } from './picture-base.js';

export {
    type CreateNodeStrings,
    type CreateNodeBehavior,
    type CreateNodeVariant,
    type CreateNodeVariantCandidate,
    type CreateNodeVariantChoice,
    type CreateNodeVariantChoicesQuery,
    type CreateNodeVariantFollowUp,
    type CreateNodeVariantPick,
    type CreateNodeVariantInput,
    type CreateNodeVariantTarget,
    type CreateNodeTypeKind,
    type CliFolderListVariable,
    CREATE_NODE_FEATURES
} from './server/sidecar-runtime-config.js';

export { type RunQuestion, type RunAnswer, type CliRunRequest, type RunWorkflowArgs, type BeforeRunQuestion, type BeforeRunAnswer, type FailedRun, type RunFailureSaid, type RunDoor, RUN_EXTRA_ARGS } from './cli-run-driver.js';

export { type CliRunResult } from './cli-invocation.js';

export { type WorkflowStopStages } from './process-control.js';
export { type NoStepReason, type ResumeAnswer, type ResumeQuestion, type ResumeWay } from './resume-at-step.js';

// Installing a product's Python tool from PyPI (pip in a terminal, the
// product's command settings pointed at what it installed). A product's
// own code imports it by its path, `@dialogram/sidecar-toolkit/python-tool-install-host`,
// and bundles it: it needs no platform API, and it imports nothing but
// `vscode`, Node and `python-tool-install.ts`. Only its types are here.
// The path resolves in a bundle built with `dialogramBuild` or
// `dialogramAlias` (scripts/esbuild-dialogram.mjs), which map
// `@dialogram/<pkg>/<path>` to `packages/<pkg>/src/<path>.ts`; a product
// with a resolver of its own maps it so too, and its tsconfig `paths`
// give the type check the same folder.
export type {
    PythonToolCommand,
    PythonToolFound,
    PythonToolInstallConfig,
    PythonToolInstallOutcome
} from './python-tool-install-host.js';
