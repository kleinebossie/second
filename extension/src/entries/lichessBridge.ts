/** Starts the Lichess bridge in the page's own JavaScript world. */

import { initLichessBridge } from '../lichessBridge.js';

if (window.location.hostname === 'lichess.org' || window.location.hostname.endsWith('.lichess.org')) {
  initLichessBridge(window);
}
