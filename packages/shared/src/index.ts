/**
 * @dialogram/shared
 *
 * Types, constants, and binding keys shared between
 * diagram-server (Node/extension host) and diagram-client (browser/webview).
 */

export * from './diagram-types';
export * from './diagram-constants';
export * from './port-anchor';
export * from './port-stub';
export * from './boundary-port-geometry';
export * from './binding-keys';
export * from './diagram-seams';
export * from './node-family';
export * from './loading';
export * from './hierarchy';
export * from './outline-pages';
export * from './chat-seams';
export * from './create-task-type-operation';
export * from './fact-lines';
export * from './client-behavior';
export * from './view-options';
export * from './whole-drawing';
export * from './command-ids';
export * from './chat-tools';
export * from './chat-images';
export * from './entity-names';
export * from './clipboard-payload';
export * from './port-bus';
export * from './header-lines';
export * from './node-summary';
export * from './group-title';
export * from './group-edits';
export * from './group-frames';
export * from './source-revisions';
export * from './inactive';
export * from './node-picture';
export * from './port-label-geometry';
export * from './symbol-geometry';
export * from './flow-symbols';
export * from './node-open';
export * from './node-actions';
export * from './transition-label';
export * from './prompt-words';
export * from './edit-outcome';
export * from './definition-catalog';
export * from './place-definition';
export * from './one-line';
export * from './read-only-parameters';
// The shapes of an automaton's transitions; `Box` and `Point` under names
// that say whose they are.
export {
    leaveState,
    transitionBetween,
    transitionStub,
    transitionLoop,
    loopDirection,
    curveAt,
    curveSamples,
    boxesCrossed,
    transitionAround,
    labelCandidates,
    stubLabelCandidates,
    labelBlockAt,
    overlapArea,
    placeLabelBlocks,
    labelLineBox,
    unionBox,
    type Box as GeometryBox,
    type Point as GeometryPoint,
    type TransitionShape,
    type LabelCandidate,
    type LabelBlock
} from './transition-geometry';
export * from './automaton-geometry';
export * from './run-stops';
