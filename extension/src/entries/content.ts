/** Starts the content script. Only this file starts it, so tests and other code can import content.ts. */

import { initContentScript } from '../content.js';
import { siteFromUrl } from '../lock.js';

// The panel also injects this file, so it checks the site itself
if (siteFromUrl(window.location.href) !== null || window.location.hostname.endsWith('.lichess.org')) {
  initContentScript();
}
