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
export { framePin } from './model/group-edges';
