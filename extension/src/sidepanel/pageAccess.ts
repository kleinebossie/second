/** Reads the open page, and shows why the panel is locked or off. */

import { PENDING_EXPLAIN_COMMAND_KEY, type PendingExplainCommand } from '../runtime/platform.js';
import {
  BOTH_SITES_ACCESS_MESSAGE,
  CHECK_FAILED_MESSAGE,
  CHESSCOM_ACCESS_MESSAGE,
  type ChessSite,
  detectPageType,
  evaluatePageAccess,
  getCachedFinishedGameData,
  isSamePage,
  LOCK_OFF_MESSAGE,
  OTHER_PAGE_MESSAGE,
  SITE_ACCESS_MESSAGE,
  siteFromUrl,
} from '../lock.js';
import { findBlockedSites, injectContentScripts } from './siteAccess.js';
import { fetchLichessGameApi } from '../api/lichessApi.js';
import { startPlyOf } from '../lichessPage.js';
import type { ApiGameData, BoardPageState } from '../types.js';
import { ui } from './elements.js';
import { panel } from './state.js';
import { followTab, notifyTabBadge } from './board.js';
import { cancelLocalPreEval } from './evaluation.js';
import { isFairPlayLock } from './helpers.js';
import { setDockMode, setLongerButtonState, setRatingVoteState, setRestingStatus, syncActionControls } from './view.js';

/** Shows the button that asks for site access while a site is still blocked. */
export async function refreshSiteAccess(): Promise<void> {
  panel.blockedSites = await findBlockedSites();
  ui.btnAllowSites.style.display = panel.blockedSites.length > 0 ? '' : 'none';
  ui.btnAllowSites.querySelector('span')!.textContent =
    panel.blockedSites.includes('lichess') && panel.blockedSites.includes('chesscom')
      ? 'Allow Second on chess sites'
      : panel.blockedSites.includes('lichess')
        ? 'Allow Second on Lichess'
        : 'Use Second on Chess.com';
  if (panel.currentPageState && !panel.currentPageState.isAllowed) {
    applyAccessResult(false, panel.currentPageState.lockReason, panel.currentPageState.pageType);
  }
}

/**
 * Without access the browser hides the address of a page, so a blocked chess page looks like any
 * other page. The text must therefore explain the button that asks for access.
 */
function offPageMessage(): string {
  const chesscomBlocked = panel.blockedSites.includes('chesscom');
  if (panel.blockedSites.includes('lichess')) return chesscomBlocked ? BOTH_SITES_ACCESS_MESSAGE : SITE_ACCESS_MESSAGE;
  return chesscomBlocked ? CHESSCOM_ACCESS_MESSAGE : OTHER_PAGE_MESSAGE;
}

export async function resolveCurrentWindowId(): Promise<number | null> {
  if (typeof chrome === 'undefined' || !chrome.windows?.getCurrent) {
    return panel.currentWindowId;
  }
  return new Promise<number | null>((resolve) => {
    try {
      chrome.windows.getCurrent((win) => {
        void chrome.runtime?.lastError;
        if (typeof win?.id === 'number') {
          panel.currentWindowId = win.id;
          resolve(win.id);
        } else {
          resolve(panel.currentWindowId);
        }
      });
    } catch {
      resolve(panel.currentWindowId);
    }
  });
}

export async function consumePendingExplainCommand(): Promise<void> {
  if (
    typeof chrome === 'undefined' ||
    !chrome.storage?.session?.get
  ) {
    return;
  }
  try {
    const res = await chrome.storage.session.get([PENDING_EXPLAIN_COMMAND_KEY]);
    const pending = res?.[PENDING_EXPLAIN_COMMAND_KEY] as PendingExplainCommand | undefined;
    if (!pending || typeof pending.createdAt !== 'number') return;
    if (Date.now() - pending.createdAt > 10_000) {
      await chrome.storage.session.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
      return;
    }
    if (
      panel.currentWindowId !== null &&
      typeof pending.windowId === 'number' &&
      pending.windowId !== panel.currentWindowId
    ) {
      return;
    }
    panel.pendingExplainCommand = pending;
    await chrome.storage.session.remove?.([PENDING_EXPLAIN_COMMAND_KEY]).catch(() => {});
  } catch {
    // ignore unavailable session storage
  }
}

/**
 * State of a chess.com tab. chess.com only answers its own pages, so the content script does the
 * check there. When it cannot run, the panel stays locked and does not ask chess.com itself.
 */
export async function readChesscomTab(tabId: number | undefined, url: string): Promise<BoardPageState> {
  const state = tabId ? await injectAndReadState(tabId, 'chesscom', url) : undefined;
  if (state) return state;
  await refreshSiteAccess();
  if (!panel.blockedSites.includes('chesscom')) return lockedPageState(url, CHECK_FAILED_MESSAGE);
  // Not a fair-play lock: this page type shows the button that asks for access
  return { ...lockedPageState(url, OTHER_PAGE_MESSAGE), pageType: 'other' };
}

export function lockedPageState(url: string, lockReason: string): BoardPageState {
  const page = detectPageType(url);
  return {
    url,
    pageType: page.pageType,
    gameId: page.pageType === 'game' ? page.gameId : undefined,
    isAllowed: false,
    lockReason,
    timestamp: Date.now(),
  };
}

/** A finished Lichess game at the move in the address (`#12`), or at its last move. */
export function stateFromLichessApi(url: string, gameId: string | undefined, game: ApiGameData): BoardPageState {
  const moves = game.moves || [];
  const hash = /^[^#]*#(\d+)$/.exec(url);
  // Lichess counts from the start of the game, also when it began from a later position
  const hashPly = hash ? Number(hash[1]) - startPlyOf(game.initialFen) : moves.length;
  const activePly = hashPly >= 0 && hashPly <= moves.length ? hashPly : moves.length;
  return {
    url,
    pageType: 'game',
    gameId,
    isAllowed: true,
    moves,
    selectedMoveSan: activePly > 0 ? moves[activePly - 1] : undefined,
    activePly,
    whitePlayer: game.whitePlayer,
    blackPlayer: game.blackPlayer,
    opening: game.opening,
    initialFen: game.initialFen,
    variant: game.variant,
    resignedBy: game.resignedBy,
    timestamp: Date.now(),
  };
}

/** Longer than a page needs when the chess site itself is slow: two requests of at most 5 seconds. */
const PAGE_ANSWER_TIMEOUT_MS = 12_000;

/** The answer of a page. Null when it takes too long, so a page that hangs cannot block the panel. */
function answerInTime<T>(answer: Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), PAGE_ANSWER_TIMEOUT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** An answer about the page that the tab just left says nothing about the page that is open now. */
const isAbout = (state: BoardPageState, url: string): boolean => !state.url || isSamePage(state.url, url);

/** State of the page at `url`, after a new start of the page script. */
export async function injectAndReadState(
  tabId: number,
  site: ChessSite,
  url: string
): Promise<BoardPageState | undefined> {
  try {
    const answer = injectContentScripts(tabId, site).then(() =>
      chrome.tabs.sendMessage<unknown, BoardPageState | undefined>(tabId, { type: 'GET_PAGE_STATE' })
    );
    const state = await answerInTime(answer);
    return state && isAbout(state, url) ? state : undefined;
  } catch {
    return undefined;
  }
}

async function findActiveBoardTab(): Promise<chrome.tabs.Tab | undefined> {
  if (panel.currentWindowId !== null) {
    const pinnedTabs = await chrome.tabs.query({ active: true, windowId: panel.currentWindowId });
    if (pinnedTabs && pinnedTabs.length > 0) {
      return pinnedTabs.find((t) => siteFromUrl(t.url)) || pinnedTabs[0];
    }
    return undefined;
  }

  const queries: chrome.tabs.QueryInfo[] = [
    { active: true, currentWindow: true },
    { active: true, lastFocusedWindow: true },
    { active: true },
  ];

  for (const queryInfo of queries) {
    const tabs = await chrome.tabs.query(queryInfo);
    if (tabs && tabs.length > 0) {
      return tabs.find((t) => siteFromUrl(t.url)) || tabs[0];
    }
  }
  return undefined;
}

export async function revalidateFreshTabState(): Promise<BoardPageState | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return panel.currentPageState;
  }

  try {
    const tab = await findActiveBoardTab();
    if (!tab || !tab.url) {
      followTab(null);
      return {
        url: '',
        pageType: 'other',
        isAllowed: false,
        lockReason: tab
          ? OTHER_PAGE_MESSAGE
          : 'Open a chess tab to use Second.',
        timestamp: Date.now(),
      };
    }

    if (typeof tab.id === 'number') {
      followTab(tab.id);
    }

    if (tab.id && chrome.tabs.sendMessage) {
      try {
        const response = await answerInTime<BoardPageState | undefined>(
          chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' })
        );
        if (response === null) return lockedPageState(tab.url, CHECK_FAILED_MESSAGE);
        if (response && isAbout(response, tab.url)) return response;
      } catch {
        // Content script unreachable; evaluate access directly below
      }
    }

    if (siteFromUrl(tab.url) === 'chesscom' && detectPageType(tab.url).isAllowedType) {
      return await readChesscomTab(tab.id, tab.url);
    }

    const evalResult = await evaluatePageAccess(tab.url);
    if (!evalResult.allowed) return lockedPageState(tab.url, evalResult.reason);

    if (tab.id) {
      const state = await injectAndReadState(tab.id, 'lichess', tab.url);
      if (state) return state;
    }

    if (evalResult.pageType === 'game') {
      try {
        const apiData =
          getCachedFinishedGameData(evalResult.gameId) ??
          (await fetchLichessGameApi(evalResult.gameId));
        if (apiData) return stateFromLichessApi(tab.url, evalResult.gameId, apiData);
      } catch {
        // ignore API fallback error
      }
    }

    return {
      url: tab.url,
      pageType: evalResult.pageType,
      gameId: evalResult.pageType === 'game' ? evalResult.gameId : undefined,
      isAllowed: true,
      moves: [],
      timestamp: Date.now(),
    };
  } catch {
    return {
      url: '',
      pageType: 'other',
      isAllowed: false,
      lockReason: 'Could not inspect active tab.',
      timestamp: Date.now(),
    };
  }
}

export function applyAccessResult(allowed: boolean, reason?: string, pageType?: string): void {
  if (allowed) {
    ui.lockBanner.style.display = 'none';
    ui.lockBannerActions.style.display = 'none';
    notifyTabBadge('ready');
    syncActionControls();
    if (panel.lastExplanation) {
      setLongerButtonState(panel.lastExplanation.detail === 'long' ? 'longer-complete' : 'ready');
    }
    if (!panel.isGenerating && ['Locked', 'Off'].includes(ui.statusIndicator.textContent || '')) {
      setRestingStatus();
    }
  } else {
    cancelLocalPreEval();
    ui.lockBanner.style.display = 'flex';
    const isLiveOrPuzzle = isFairPlayLock(pageType);
    ui.lockBanner.classList.toggle('is-neutral', !isLiveOrPuzzle);
    ui.lockBannerTitle.textContent = isLiveOrPuzzle
      ? 'Fair-Play Lock'
      : 'Open a game to review';
    ui.lockBannerText.textContent = reason === OTHER_PAGE_MESSAGE ? offPageMessage() : reason || LOCK_OFF_MESSAGE;
    ui.lockBannerActions.style.display = isLiveOrPuzzle ? 'none' : 'flex';
    notifyTabBadge(isLiveOrPuzzle ? 'locked' : 'off');
    setRestingStatus();
    syncActionControls();
    setLongerButtonState('idle');
    setRatingVoteState(null, false);
    setDockMode(false);
  }
}
