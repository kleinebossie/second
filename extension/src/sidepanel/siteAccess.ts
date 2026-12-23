/**
 * Access to the chess sites.
 *
 * On Chrome and Edge, chess.com is an optional permission: a new required one would switch the
 * extension off after an update until the user accepts it. Firefox users can take back any site.
 */

import type { ChessSite } from '../lock.js';

const ORIGINS: Record<ChessSite, string> = {
  lichess: 'https://lichess.org/*',
  chesscom: 'https://www.chess.com/*',
};

/** Sites that the user has not allowed yet. Empty when the browser cannot tell. */
export async function findBlockedSites(): Promise<ChessSite[]> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return [];
  const sites = Object.keys(ORIGINS) as ChessSite[];
  const allowed = await Promise.all(
    sites.map((site) => chrome.permissions.contains({ origins: [ORIGINS[site]] }).catch(() => true))
  );
  return sites.filter((_, i) => !allowed[i]);
}

/** Opens the browser's permission prompt. Must run directly inside a click. */
export function requestSites(sites: ChessSite[]): Promise<boolean> {
  return chrome.permissions.request({ origins: sites.map((site) => ORIGINS[site]) });
}

/** Injects the content script and page bridge into a tab that was open before Second could run there. */
export async function injectContentScripts(tabId: number, site: ChessSite): Promise<void> {
  const target = { tabId };
  await Promise.all([
    chrome.scripting.executeScript({ target, files: ['content.js'] }),
    chrome.scripting
      .executeScript({
        target,
        files: [site === 'chesscom' ? 'chesscomBridge.js' : 'lichessBridge.js'],
        world: 'MAIN',
      })
      .catch(() => undefined),
  ]);
}
