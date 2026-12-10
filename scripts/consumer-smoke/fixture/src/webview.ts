/**
 * The webview of a product on the stock client, with a view of its own: the
 * stylesheet of the platform first, then the start-up, as README §3 has it.
 */
import '@dialogram/diagram-client/diagram-client.css';
import { startStockDiagram } from '@dialogram/diagram-client/stock-starter';
import { ViewerMouseListener } from '@dialogram/diagram-client/viewer-mouse-listener';

export { ViewerMouseListener };

startStockDiagram();
