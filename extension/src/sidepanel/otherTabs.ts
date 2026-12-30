/** Fair play: the user may not analyse in one tab while playing in another one. */

import { panel } from './state.js';

/** A tab answers in a few milliseconds. A busy one, for example while it loads, takes longer, and a tab that hangs never answers. */
const FIRST_ANSWER_TIMEOUT_MS = 3000;
const ANSWER_TIMEOUT_MS = 1000;
/** Tabs that answered before, or that got the long wait already. */
const knownTabs = new Set<number>();
/** The tabs with a running game in their last answer. A slow tab counts as it did before. */
const playingTabs = new Set<number>();

/**
 * True while the user plays a game on this page. A game that the user only watches does not count, and
 * neither does a game against a chess.com bot or coach.
 *
 * The browser runs this function inside the other tab, so it cannot use anything outside itself.
 */
export function isPlayingOnThisPage(): boolean {
  if (location.hostname === 'www.chess.com') {
    const game = (document.querySelector('wc-chess-board') as any)?.game;
    const path = location.pathname.replace(/^\/[a-z]{2}(?:[-_][A-Za-z]{2})?(?=\/)/, ''); // e.g. /fr/play/online
    return (
      game?.getMode?.()?.name === 'playing' &&
      game.isGameOver?.() !== true &&
      /^\/(?:game|play|live|daily|variants)(?:$|\/(?!computer|coach))/.test(path)
    );
  }
  // Lichess marks the body only on the pages of players
  return (
    document.body?.classList.contains('playing') === true &&
    document.querySelector('.round__app') !== null &&
    !document.querySelector('.result-wrap .result, .result-wrap .status, .rcontrols .follow-up')
  );
}

/**
 * Reads the page itself. A message would only reach the tabs that already run Second: not the ones from
 * before an install or update, and not the Chess.com tabs that the panel never showed.
 */
async function isPlayingInTab(tabId: number): Promise<boolean> {
  try {
    const [answer] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN', // only the page itself can reach the chess.com board
      injectImmediately: true,
      func: isPlayingOnThisPage,
    });
    return answer?.result === true;
  } catch {
    return false;
  }
}

/** True when the user has a running game in another tab or window of this browser. A "yes" that comes too late goes to `onLateYes`. */
export async function isPlayingInOtherTab(onLateYes: () => void = () => {}): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query || !chrome.scripting?.executeScript) return false;
  const openTabId = panel.activeTabId; // the user can go to another tab while the browser answers
  try {
    const tabs = await chrome.tabs.query({ url: ['https://lichess.org/*', 'https://www.chess.com/*'] });
    const others = (tabs ?? []).filter(
      (tab) => tab.id !== undefined && tab.id !== openTabId && !tab.discarded && !tab.frozen
    );
    // The first "yes" is enough: do not wait for a slow tab then
    return await new Promise<boolean>((resolve) => {
      let isLate = false;
      const timeout = others.every((tab) => knownTabs.has(tab.id!)) ? ANSWER_TIMEOUT_MS : FIRST_ANSWER_TIMEOUT_MS;
      const timer = setTimeout(() => {
        isLate = true;
        for (const tab of others) knownTabs.add(tab.id!);
        resolve(others.some((tab) => playingTabs.has(tab.id!)));
      }, timeout);
      const answers = others.map(async ({ id }) => {
        const isPlaying = await isPlayingInTab(id!);
        playingTabs[isPlaying ? 'add' : 'delete'](id!);
        knownTabs.add(id!);
        if (isPlaying && isLate) onLateYes();
        if (isPlaying) resolve(true);
      });
      void Promise.all(answers).then(() => {
        clearTimeout(timer);
        resolve(false);
      });
    });
  } catch {
    return false;
  }
}
