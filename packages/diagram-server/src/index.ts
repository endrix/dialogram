/**
 * @dialogram/diagram-server
 *
 * GLSP diagram server for workflow diagrams.
 * Runs in the VS Code extension host (Node.js).
 */

export * from './model/graph-gmodel-source';
export * from './services/index';
export * from './operations/index';
export * from './server/index';
// One node of the stock look, for a product whose server builds its own model.
export { stockFrame, stockNode, type StockNode, type StockNodeOptions } from './model/stock-node';
export { stockAutomaton, type StockAutomaton, type StockState, type StockTransition } from './model/stock-automaton';
export { framePin, settleFrames } from './model/group-edges';
// A product whose layout engine is its own keeps a frame's unwired pins out
// of the layout and places them after it, as the stock engine does.
export { isUnwiredPin, placeUnwiredPins } from './server/group-geometry';
// The server's libavoid from a folder an activation names (the asset contract).
export { useLibavoidFrom } from './routing/libavoid-router';
