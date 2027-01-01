/**
 * Content script for lichess.org and chess.com.
 *
 * 1. Detects page type from URL and DOM.
 * 2. Reads game ID, current FEN, and move list. On Lichess from the API, the page bridge and the
 *    DOM; on chess.com from its game endpoint and the page bridge.
 * 3. Observes move updates and communicates with extension side panel.
 */

import {
  detectPageType,
  checkGameStatus,
  getCachedFinishedGameData,
  isGameConfirmedFinished,
  isSamePage,
  pageKeyOf,
  siteFromUrl,
  wasGameLiveAtLastCheck,
  CHECK_FAILED_MESSAGE,
  UNREADABLE_BOARD_MESSAGE,
  UNREADABLE_GAME_MESSAGE,
  LOCK_OFF_MESSAGE,
  PUZZLE_OFF_MESSAGE,
  OTHER_PAGE_MESSAGE,
  VERIFYING_GAME_MESSAGE,
} from './lock.js';
import { canReplayVariant, chesscomVariantKey, readChesscomGame } from './api/chesscomApi.js';
import type {
  ExtensionMessage,
  BoardPageState,
  NavigateMoveDirection,
  PageType,
} from './types.js';
import {
  fetchLichessGameApi,
  clearApiGameCache,
  type ApiGameData,
} from './api/lichessApi.js';
import { clearBoardHighlight, destroyBoardArrows, hasActiveBoardHighlight, renderBoardHighlight, updateBoard } from './boardArrows.js';
import { readOrientation, reportFlip } from './boardFrame.js';
import {
  customStartFen,
  detectVariantFromPage,
  extractFenFromDom,
  extractInitialFenFromUrlAndDom,
  extractMovesFromDom,
  findMoveListScope,
  getMoveNodesWithFastPath,
  hasLichessGameEndCueInDom,
  invalidateMoveCaches,
  isLikelyFen,
  isRelevantMutation,
  readPlayersAndOpening,
  startPlyOf,
} from './lichessPage.js';
import {
  BRIDGE_NAV_TYPE,
  BRIDGE_PING_TYPE,
  CHESSCOM_EVENT_TYPE,
  LICHESS_EVENT_TYPE,
} from './bridgeMessages.js';
import type { ChesscomBoardState, ChesscomBridgePayload } from './chesscomBridge.js';
import type { BridgeNavDirection, LichessBridgePayload } from './lichessBridge.js';

export type { BoardPageState };
export { fetchLichessGameApi, clearApiGameCache };

interface BridgeObservedState {
  url: string;
  hasLichessApi: boolean;
  hasAnalysisApi: boolean;
  fen?: string;
  path?: string;
  ply?: number;
  hasGameData?: boolean;
  initialFen?: string;
  variant?: string;
  updatedAt: number;
}

let latestBridgeState: BridgeObservedState | null = null;
let latestChesscomBoard: { url: string; board: ChesscomBoardState } | null = null;
let onBridgeStateUpdated: (() => void) | null = null;

function getBridgeStateForUrl(url: string): BridgeObservedState | null {
  if (!latestBridgeState) return null;
  return isSamePage(latestBridgeState.url, url) ? latestBridgeState : null;
}

const TURN_MS = 400;

/** The chess.com board, if the page bridge reported it for the page that is open now. */
function getChesscomBoard(): ChesscomBoardState | null {
  if (!latestChesscomBoard) return null;
  return isSamePage(latestChesscomBoard.url, window.location.href) ? latestChesscomBoard.board : null;
}

export function resetBridgeState(): void {
  latestBridgeState = null;
  latestChesscomBoard = null;
  onBridgeStateUpdated = null;
  invalidateMoveCaches();
  if (activeMutationObserver) {
    activeMutationObserver.disconnect();
    activeMutationObserver = null;
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('message', handleBridgeMessage);
  }
}

export function handleBridgeMessage(event: MessageEvent): void {
  if (typeof window === 'undefined' || event.source !== window) return;
  const winOrigin = window.location?.origin;
  if (winOrigin && winOrigin !== 'null' && event.origin !== winOrigin) return;

  if (event.data?.type === CHESSCOM_EVENT_TYPE) {
    const { url, board } = event.data as ChesscomBridgePayload;
    const isReadable = typeof url === 'string' && Array.isArray(board?.moves) && Array.isArray(board?.line);
    const hasTurned = latestChesscomBoard?.board.isFlipped !== board?.isFlipped;
    latestChesscomBoard = board && isReadable ? { url, board } : null;
    reportFlip(isReadable ? board?.isFlipped : undefined);
    if (board && isReadable && board.mode === 'playing' && !board.isGameOver) {
      // A rematch can start on the address of the finished game: lock now, not after the next check
      lastObservedAllowed = false;
      clearBoardHighlight();
    }
    onBridgeStateUpdated?.();
    updateBoard({ canMark: isReadable ? board?.canMark : undefined, hasTurned });
    // The pieces slide to their new squares first
    if (hasTurned) setTimeout(() => onBridgeStateUpdated?.(), TURN_MS);
    return;
  }

  const data = event.data as Partial<LichessBridgePayload> | null;
  if (!data || typeof data !== 'object' || data.type !== LICHESS_EVENT_TYPE) return;

  const currentUrl = typeof data.url === 'string' && data.url ? data.url : window.location?.href ?? '';
  const prev = getBridgeStateForUrl(currentUrl);
  // FEN and path describe one position, so they are only ever replaced together.
  const hasPosition = data.fen !== undefined || data.path !== undefined;
  const nextFen = hasPosition
    ? typeof data.fen === 'string' && isLikelyFen(data.fen)
      ? data.fen.trim()
      : undefined
    : prev?.fen;
  const nextPath = hasPosition
    ? typeof data.path === 'string'
      ? data.path
      : undefined
    : prev?.path;
  const nextPly =
    typeof data.ply === 'number' && Number.isFinite(data.ply) ? data.ply : prev?.ply;
  const gameSource = typeof data.hasGameData === 'boolean' ? data : prev;
  const initialFen =
    typeof gameSource?.initialFen === 'string' && isLikelyFen(gameSource.initialFen)
      ? customStartFen(gameSource.initialFen)
      : undefined;
  const variant = typeof gameSource?.variant === 'string' ? gameSource.variant : undefined;

  const gameChanged = prev?.initialFen !== initialFen || prev?.variant !== variant;
  const changed =
    !prev ||
    prev.fen !== nextFen ||
    prev.ply !== nextPly ||
    prev.path !== nextPath ||
    prev.hasAnalysisApi !== Boolean(data.hasAnalysisApi);

  latestBridgeState = {
    url: currentUrl,
    hasLichessApi: Boolean(data.hasLichessApi),
    hasAnalysisApi: Boolean(data.hasAnalysisApi),
    fen: nextFen,
    path: nextPath,
    ply: nextPly,
    hasGameData: Boolean(gameSource?.hasGameData),
    initialFen,
    variant,
    updatedAt: Date.now(),
  };

  if (gameChanged || (changed && (data.fen !== undefined || data.ply !== undefined))) {
    onBridgeStateUpdated?.();
  }
}

/** True when the page itself says the game ended. Never unlocks: it only triggers a new check. */
function hasGameEndCue(): boolean {
  return siteFromUrl(window.location.href) === 'chesscom'
    ? getChesscomBoard()?.isGameOver === true
    : hasLichessGameEndCueInDom();
}

function navigateBoard(direction: NavigateMoveDirection, ply?: number): boolean {
  if (siteFromUrl(window.location.href) !== 'chesscom') return navigateLichessMove(direction, ply);
  if (!getChesscomBoard()) return false;
  window.postMessage({ type: BRIDGE_NAV_TYPE, direction, ply }, window.location.origin);
  return true;
}

/** Lichess's analysis board jumps on `pointerup`, its older move lists on `mousedown`. None listens to `click` alone. */
function pressMove(el: HTMLElement): void {
  for (const type of ['mousedown', 'pointerup', 'click']) {
    const init = { bubbles: true, cancelable: true, button: 0 };
    el.dispatchEvent(type === 'pointerup' ? new PointerEvent(type, init) : new MouseEvent(type, init));
  }
}

function pressKey(key: string): boolean {
  const target = document.body || document.documentElement;
  target?.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  return Boolean(target);
}

/**
 * A finished game on its own page: Lichess scrambles the move list there, but its arrow keys work. It plays a sound for
 * steps forward, so this goes to the end and then steps back.
 */
function navigateGamePage(targetPly: number): boolean {
  const page = detectPageType(window.location.href);
  const length = page.pageType === 'game' && page.gameId && getCachedFinishedGameData(page.gameId)?.moves.length;
  if (!length || targetPly > length) return false;
  pressKey('ArrowDown');
  for (let ply = length; ply > targetPly; ply--) pressKey('ArrowLeft');
  return true;
}

/**
 * Steps the Lichess board to the requested move direction or mainline ply.
 * Returns true if a navigation action was dispatched.
 */
export function navigateLichessMove(direction: NavigateMoveDirection, ply?: number): boolean {
  if (typeof document === 'undefined') return false;

  const clickFirstEnabled = (selectors: string[]): boolean => {
    for (const sel of selectors) {
      const btn = document.querySelector<HTMLButtonElement>(sel);
      if (btn && !btn.disabled && !btn.classList.contains('disabled')) {
        btn.click();
        return true;
      }
    }
    return false;
  };

  if (direction === 'ply' && typeof ply === 'number' && Number.isFinite(ply)) {
    const targetPly = Math.max(0, Math.floor(ply));
    if (targetPly === 0) {
      return navigateLichessMove('first');
    }
    const scope = findMoveListScope();
    if (scope) {
      const { mainlineNodes } = getMoveNodesWithFastPath(scope);
      const targetNode = mainlineNodes[targetPly - 1];
      if (targetNode?.el) {
        pressMove(targetNode.el);
        return true;
      }
    }
    return document.querySelector('.round__app') !== null && navigateGamePage(targetPly);
  }

  // 1. Prefer Lichess's official public JS API (window.lichess.analysis.navigate) when available
  if (direction !== 'ply' && typeof window !== 'undefined') {
    const bridge = getBridgeStateForUrl(window.location.href);
    if (bridge?.hasAnalysisApi) {
      const origin = window.location?.origin;
      window.postMessage(
        { type: BRIDGE_NAV_TYPE, direction: direction as BridgeNavDirection },
        origin && origin !== 'null' ? origin : '*'
      );
      return true;
    }
  }

  // 2. Prefer Lichess's native transport controls when present
  const actMap: Record<Exclude<NavigateMoveDirection, 'ply'>, string[]> = {
    first: [
      '.analyse__controls button[data-act="first"]',
      '.rcontrols button[data-act="first"]',
      '.replay button[data-act="first"]',
      'button.fbt[data-act="first"]',
      'button[data-act="first"]',
    ],
    prev: [
      '.analyse__controls button[data-act="prev"]',
      '.rcontrols button[data-act="prev"]',
      '.replay button[data-act="prev"]',
      'button.fbt[data-act="prev"]',
      'button[data-act="prev"]',
    ],
    next: [
      '.analyse__controls button[data-act="next"]',
      '.rcontrols button[data-act="next"]',
      '.replay button[data-act="next"]',
      'button.fbt[data-act="next"]',
      'button[data-act="next"]',
    ],
    last: [
      '.analyse__controls button[data-act="last"]',
      '.rcontrols button[data-act="last"]',
      '.replay button[data-act="last"]',
      'button.fbt[data-act="last"]',
      'button[data-act="last"]',
    ],
  };

  if (direction !== 'ply' && clickFirstEnabled(actMap[direction])) {
    return true;
  }

  // 2. Fall back to clicking adjacent mainline move nodes directly in the DOM
  const scope = findMoveListScope();
  if (scope && direction !== 'ply') {
    const { mainlineNodes, activeNode } = getMoveNodesWithFastPath(scope);
    if (mainlineNodes.length > 0) {
      const activeIdx = activeNode ? mainlineNodes.indexOf(activeNode) : -1;
      if (direction === 'last') {
        pressMove(mainlineNodes[mainlineNodes.length - 1].el);
        return true;
      }
      if (direction === 'next') {
        const nextIdx = activeIdx >= 0 ? Math.min(activeIdx + 1, mainlineNodes.length - 1) : 0;
        if (nextIdx !== activeIdx) {
          pressMove(mainlineNodes[nextIdx].el);
          return true;
        }
      }
      if (direction === 'prev' && activeIdx > 0) {
        pressMove(mainlineNodes[activeIdx - 1].el);
        return true;
      }
    }
  }

  // 3. Final fallback: dispatch Lichess's standard keyboard shortcuts
  if (direction !== 'ply') {
    const keyMap: Record<Exclude<NavigateMoveDirection, 'ply'>, string> = {
      prev: 'ArrowLeft',
      next: 'ArrowRight',
      first: 'ArrowUp',
      last: 'ArrowDown',
    };
    return pressKey(keyMap[direction]);
  }

  return false;
}


/**
 * Fail-closed veto for analysis and study URLs: the address looks safe, but the page shows a
 * running broadcast, a round board or a puzzle. This can only lock, never unlock.
 */
function hasUnsafePageInDom(pageType: PageType): boolean {
  if (typeof document === 'undefined' || (pageType !== 'analysis' && pageType !== 'study')) return false;
  return document.querySelector('main.is-relay, .round__app, main.puzzle, .storm, .racer') !== null;
}

const plainSan = (san: string): string => san.replace(/[+#]$/, '');

/** True when the board's main line starts with every move of the verified game. */
function boardShowsGame(board: ChesscomBoardState, gameMoves: string[]): boolean {
  return (
    gameMoves.length > 0 &&
    gameMoves.every((san, i) => plainSan(board.moves[i] ?? '') === plainSan(san))
  );
}

/**
 * Fail-closed veto: the address and the API say this page is safe, but the board on it may belong
 * to a running game, for example a rematch that started before the address changed. Only board
 * modes that are known to be safe pass. Returns the reason to lock, if there is one.
 */
function findChesscomBoardLock(
  board: ChesscomBoardState,
  pageType: PageType,
  game: ApiGameData | null
): string | undefined {
  switch (board.mode) {
    case 'analysis':
      return undefined;
    case 'observing':
      return pageType === 'game' && board.isGameOver ? undefined : LOCK_OFF_MESSAGE;
    case 'playing':
      // Without readable moves there is no position to show either, so a verified game may pass
      return board.isGameOver && game && (!game.moves.length || boardShowsGame(board, game.moves))
        ? undefined
        : LOCK_OFF_MESSAGE;
    default:
      return UNREADABLE_BOARD_MESSAGE;
  }
}

/** Position on the chess.com board. Without a readable board there is nothing to explain yet. */
function readChesscomPosition(
  board: ChesscomBoardState | null,
  game: ApiGameData | null
): Partial<BoardPageState> {
  const players = {
    whitePlayer: game?.whitePlayer ?? board?.whitePlayer,
    blackPlayer: game?.blackPlayer ?? board?.blackPlayer,
  };
  if (!board || (game && !boardShowsGame(board, game.moves))) {
    return { ...players, variant: game?.variant, moves: [] };
  }
  const variant = game?.variant ?? chesscomVariantKey(board.variant);
  return {
    ...players,
    variant: variant === 'standard' ? undefined : variant,
    fen: board.fen,
    initialFen: board.startFen ? customStartFen(board.startFen) : undefined,
    // On a finished game the user can play on. Those moves are not part of the game.
    moves: game?.moves.length ? board.moves.slice(0, game.moves.length) : board.moves,
    activeLine: board.line,
    activePly: board.line.length,
    selectedMoveSan: board.line.at(-1),
    activeIsVariation: board.isVariation,
  };
}

export interface GetPageStateOptions {
  bypassLiveCache?: boolean;
}

/** Reads the page state, and asks the site first when the page shows a game. */
export async function getPageState(
  fetchFn: typeof fetch = fetch,
  options: GetPageStateOptions = {}
): Promise<BoardPageState> {
  const url = typeof window !== 'undefined' ? window.location.href : 'https://lichess.org';
  const detection = detectPageType(url);

  const isChesscom = siteFromUrl(url) === 'chesscom';

  let isAllowed = false;
  let lockReason: string | undefined;
  let gameData: ApiGameData | null = null;
  let whitePlayer: string | undefined;
  let blackPlayer: string | undefined;
  let opening: string | undefined;
  let apiMoves: string[] | undefined;
  let apiInitialFen: string | undefined;
  let variant: string | undefined;

  if (detection.pageType === 'puzzle') {
    return {
      url,
      pageType: 'puzzle',
      isAllowed: false,
      lockReason: PUZZLE_OFF_MESSAGE,
      timestamp: Date.now(),
    };
  }

  if (detection.pageType === 'other' || hasUnsafePageInDom(detection.pageType)) {
    return {
      url,
      pageType: 'other',
      isAllowed: false,
      lockReason: OTHER_PAGE_MESSAGE,
      timestamp: Date.now(),
    };
  }

  if (detection.pageType === 'analysis' || detection.pageType === 'study') {
    isAllowed = true;
  } else if (detection.pageType === 'game' && detection.gameId) {
    // Chess.com's callback endpoint returns 404 while a live game is still running. When the
    // page's own board already reports an active game, lock immediately with the live-game
    // message instead of polling an endpoint that cannot confirm termination yet. This only
    // locks earlier; unlocking still requires the API and the board to both agree the game ended.
    if (isChesscom) {
      const board = getChesscomBoard();
      if (board && (board.mode === 'playing' || board.mode === 'observing') && !board.isGameOver) {
        return {
          url,
          pageType: 'game',
          gameId: detection.gameId,
          isAllowed: false,
          lockReason: LOCK_OFF_MESSAGE,
          timestamp: Date.now(),
        };
      }
    }
    const status = await checkGameStatus(detection.gameId, fetchFn, {
      bypassLiveCache: options.bypassLiveCache,
    });
    const cachedData = status.isFinished ? getCachedFinishedGameData(detection.gameId) : undefined;
    let apiData: ApiGameData | null = null;
    if (cachedData) {
      apiData = cachedData.chesscomGame ? readChesscomGame(cachedData.chesscomGame) : cachedData;
    } else if (status.isFinished && !isChesscom) {
      apiData = await fetchLichessGameApi(detection.gameId, fetchFn);
    }
    gameData = apiData;
    // The page may have moved on while the API answered; never report the old page's result.
    if (typeof window !== 'undefined' && !isSamePage(window.location.href, url)) {
      return getPageState(fetchFn, options);
    }
    if (status.isFinished) {
      isAllowed = true;
      if (apiData) {
        if (apiData.moves.length > 0) apiMoves = apiData.moves;
        if (apiData.whitePlayer) whitePlayer = apiData.whitePlayer;
        if (apiData.blackPlayer) blackPlayer = apiData.blackPlayer;
        if (apiData.opening) opening = apiData.opening;
        if (apiData.initialFen) apiInitialFen = apiData.initialFen;
        if (apiData.variant) variant = apiData.variant;
      }
    } else {
      return {
        url,
        pageType: 'game',
        gameId: detection.gameId,
        isAllowed: false,
        lockReason: status.error ? CHECK_FAILED_MESSAGE : LOCK_OFF_MESSAGE,
        timestamp: Date.now(),
      };
    }
  }

  if (isChesscom) {
    const board = getChesscomBoard();
    const boardLock = board && findChesscomBoardLock(board, detection.pageType, gameData);
    if (boardLock) return lockedState('game', boardLock);
    if (board?.moves.length && gameData && !gameData.moves.length && canReplayVariant(gameData.variant ?? 'standard')) {
      return lockedState('game', UNREADABLE_GAME_MESSAGE);
    }
    return {
      url,
      pageType: detection.pageType,
      gameId: detection.pageType === 'game' ? detection.gameId : undefined,
      isAllowed,
      ...readChesscomPosition(board, gameData),
      orientation: readOrientation(),
      canTryMoves: board?.mode === 'analysis',
      resignedBy: gameData?.resignedBy,
      timestamp: Date.now(),
    };
  }

  // Fallback to the page if the API did not provide them.
  ({ whitePlayer, blackPlayer, opening } = readPlayersAndOpening({ whitePlayer, blackPlayer, opening }));

  const bridge = getBridgeStateForUrl(url);
  const domMovesResult = extractMovesFromDom();
  // Lichess throttles position events, so its FEN counts only while it is for the selected move.
  const bridgeFenIsCurrent =
    domMovesResult.moves.length === 0 ||
    bridge?.path === (domMovesResult.activePath ?? (domMovesResult.selectedMoveSan ? undefined : ''));
  const fen = (bridgeFenIsCurrent ? bridge?.fen : undefined) || extractFenFromDom();
  // The loaded game is the best source: a PGN import can leave an old FEN in the URL.
  let initialFen =
    apiInitialFen ||
    (bridge?.hasGameData ? bridge.initialFen : extractInitialFenFromUrlAndDom(url));
  if (!variant) {
    const pageVariant =
      bridge?.variant ?? (typeof document !== 'undefined' ? detectVariantFromPage(url) : undefined);
    if (pageVariant !== 'standard') variant = pageVariant;
  }
  let moves = apiMoves && apiMoves.length > 0 ? apiMoves : domMovesResult.moves;

  let activePly = domMovesResult.activePly;
  let selectedMoveSan = domMovesResult.selectedMoveSan;
  let activeLine = domMovesResult.activeLine;
  const activePath = domMovesResult.activePath;
  const activeIsVariation = domMovesResult.activeIsVariation;

  // When the DOM could not give the full line to a mainline move, rebuild it from the
  // API move list. A complete tree path is exact and wins: the user may have promoted
  // their own line over the game's moves.
  const domLineIsComplete = Boolean(
    activePath && activeLine && activeLine.length * 2 === activePath.length
  );
  if (
    !domLineIsComplete &&
    apiMoves &&
    apiMoves.length > 0 &&
    selectedMoveSan &&
    !activeIsVariation &&
    activePly &&
    activePly > 0 &&
    activePly <= apiMoves.length
  ) {
    if (apiMoves[activePly - 1] === selectedMoveSan) {
      activeLine = apiMoves.slice(0, activePly);
    } else {
      const candidates = apiMoves
        .map((san, index) => (san === selectedMoveSan ? index + 1 : -1))
        .filter((ply) => ply > 0);
      if (candidates.length === 1) {
        activePly = candidates[0];
        activeLine = apiMoves.slice(0, activePly);
      }
    }
  }

  // If the selected move is a variation but its line could not be rebuilt, offer only
  // the board position. A game move with the same name would be a different move.
  if (activeIsVariation && (!activeLine || activeLine.length === 0)) {
    activePly = undefined;
    selectedMoveSan = undefined;
    moves = [];
    // The start position is not what the board shows
    if (!fen) initialFen = undefined;
  }

  // If DOM had no move list at all, use the ply Lichess reports (round pages scramble their
  // move list markup), then the hash ply, then the final move from API moves.
  if (activePly === undefined && !selectedMoveSan && moves.length > 0 && !activeIsVariation) {
    let reportedPly: number | undefined;
    if (typeof document !== 'undefined' && document.querySelector('.round__app')) {
      reportedPly = bridge?.ply;
    }
    if (reportedPly === undefined && typeof window !== 'undefined') {
      const hashMatch = window.location?.hash.match(/^#(\d+)$/);
      if (hashMatch) reportedPly = parseInt(hashMatch[1], 10);
    }
    const linePly = reportedPly === undefined ? undefined : reportedPly - startPlyOf(initialFen);
    if (linePly === 0) {
      activePly = 0;
      activeLine = [];
      selectedMoveSan = undefined;
    } else if (linePly && linePly > 0 && linePly <= moves.length) {
      activePly = linePly;
      activeLine = moves.slice(0, linePly);
      selectedMoveSan = moves[linePly - 1];
    } else {
      selectedMoveSan = moves[moves.length - 1];
      activePly = moves.length;
      activeLine = [...moves];
    }
  } else if (!selectedMoveSan && activePly && activePly > 0 && moves.length >= activePly) {
    selectedMoveSan = moves[activePly - 1];
  }

  return {
    url,
    pageType: detection.pageType,
    gameId: detection.pageType === 'game' ? detection.gameId : undefined,
    isAllowed,
    lockReason,
    fen,
    initialFen,
    variant,
    moves,
    selectedMoveSan,
    activePly,
    activeLine,
    activePath,
    activeIsVariation,
    orientation: readOrientation(),
    // A study keeps every move that a member plays, also a wrong try
    canTryMoves: detection.pageType !== 'study' && document.querySelector('.round__app') === null,
    resignedBy: gameData?.resignedBy,
    whitePlayer,
    blackPlayer,
    opening,
    timestamp: Date.now(),
  };
}

let broadcastSequenceId = 0;
let lastBroadcastSignature: string | null = null;
let sidepanelListening = true;
let lastObservedAllowed = false;
let lastAllowedUrl = '';
/** A provisional lock was sent, so the panel still needs the real result even if it is unchanged. */
let provisionalLockSent = false;
/** Move that was selected when the current arrows were drawn. */
let highlightedMoveKey: string | null = null;
let lastLockedLiveGameId: string | null = null;
let lastLiveCheckAt = 0;
let gameEndRecheckAttempts = 0;
let gameEndRecheckTimer: ReturnType<typeof setTimeout> | null = null;
let lastGameEndRecheckAt = 0;

const MAX_GAME_END_RECHECK_ATTEMPTS = 3;
const GAME_END_RECHECK_COOLDOWN_MS = 2000;
/** Without a game-end cue, board changes in a live game ask the API again at most this often. */
const LIVE_GAME_RECHECK_MS = 20_000;

/** Wait times before the next try when the site could not be asked about a game. */
const CHECK_RETRY_DELAYS_MS = [3_000, 10_000, 30_000, 60_000, 120_000];
let checkRetryTimer: ReturnType<typeof setTimeout> | null = null;
let checkRetryAttempts = 0;

function clearCheckRetry(): void {
  if (checkRetryTimer !== null) clearTimeout(checkRetryTimer);
  checkRetryTimer = null;
  checkRetryAttempts = 0;
}

/** The page stays locked after a failed check. Ask again later, so that a finished game still opens. */
function scheduleCheckRetry(): void {
  if (checkRetryTimer !== null) return;
  // After the first tries, keep asking at the last, slowest pace while the panel is open
  const delay = CHECK_RETRY_DELAYS_MS[Math.min(checkRetryAttempts++, CHECK_RETRY_DELAYS_MS.length - 1)];
  checkRetryTimer = setTimeout(() => {
    checkRetryTimer = null;
    if (sidepanelListening && lastLockedLiveGameId) void broadcastState({ bypassLiveCache: true });
  }, delay);
}

function clearGameEndRecheckState(): void {
  clearCheckRetry();
  if (gameEndRecheckTimer !== null) {
    clearTimeout(gameEndRecheckTimer);
    gameEndRecheckTimer = null;
  }
  gameEndRecheckAttempts = 0;
  lastGameEndRecheckAt = 0;
}

function computeBroadcastSignature(state: BoardPageState): string {
  return [
    pageKeyOf(state.url), // without the hash, which Lichess rewrites after every move
    state.pageType,
    state.gameId ?? '',
    state.isAllowed ? '1' : '0',
    state.lockReason ?? '',
    state.fen ?? '',
    state.initialFen ?? '',
    state.variant ?? '',
    state.activePath ?? '',
    state.activePly ?? '',
    state.selectedMoveSan ?? '',
    state.moves?.length ?? 0,
    state.activeLine?.join(',') ?? '',
    state.orientation ?? '',
    state.canTryMoves ? '1' : '0',
    state.resignedBy ?? '',
  ].join('|');
}

function recordObservedState(state: BoardPageState): void {
  lastObservedAllowed = Boolean(state.isAllowed);
  lastAllowedUrl = state.isAllowed ? state.url : '';
  if (state.pageType === 'game' && !state.isAllowed && state.gameId) {
    if (lastLockedLiveGameId !== state.gameId) {
      lastLockedLiveGameId = state.gameId;
      clearGameEndRecheckState();
    }
    lastLiveCheckAt = Date.now();
    if (state.lockReason === CHECK_FAILED_MESSAGE) scheduleCheckRetry();
    else clearCheckRetry();
  } else {
    lastLockedLiveGameId = null;
    clearGameEndRecheckState();
  }
}

/** True only while the page on screen is the exact page that was last verified as allowed. */
/**
 * E explains while the board has the focus too. A key that the page uses itself never gets here: Lichess opens its explorer
 * with E on the analysis board, and stops the event. Without an open panel, nobody answers.
 */
function explainOnKey(e: KeyboardEvent): void {
  if (e.key.toLowerCase() !== 'e' || e.repeat || e.defaultPrevented || e.isComposing) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  // The page can keep its text box inside a component, and then only the path of the event shows it
  const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
  if (target?.isContentEditable || target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
  if (!isCurrentPageUnlocked() || typeof chrome === 'undefined') return;
  try {
    void Promise.resolve(chrome.runtime?.sendMessage({ type: 'COMMAND_EXPLAIN_MOVE', isSingleKey: true })).catch(() => {});
  } catch {
    // The extension was updated, and this copy of the script is old
  }
}

function isCurrentPageUnlocked(): boolean {
  if (!lastObservedAllowed || typeof window === 'undefined') return false;
  const url = window.location.href;
  const detection = detectPageType(url);
  return (
    detection.isAllowedType &&
    isSamePage(url, lastAllowedUrl) &&
    !hasUnsafePageInDom(detection.pageType)
  );
}

/** Identifies the move on the board, so arrows for another move can be removed at once. */
function currentMoveKey(): string {
  if (siteFromUrl(window.location.href) === 'chesscom') {
    return getChesscomBoard()?.line.join(' ') ?? '';
  }
  const { moves, activePath, activePly, selectedMoveSan } = extractMovesFromDom();
  const ply = moves.length > 0 ? activePly : getBridgeStateForUrl(window.location.href)?.ply;
  const fen = moves.length > 0 ? '' : (getBridgeStateForUrl(window.location.href)?.fen ?? '');
  return `${activePath ?? ''}|${ply ?? ''}|${selectedMoveSan ?? ''}|${fen}`;
}

function clearHighlightIfMoveChanged(): void {
  if (hasActiveBoardHighlight() && currentMoveKey() !== highlightedMoveKey) {
    clearBoardHighlight();
  }
}

function lockedState(pageType: PageType, lockReason: string, gameId?: string): BoardPageState {
  return {
    url: window.location.href,
    pageType,
    gameId,
    isAllowed: false,
    lockReason,
    timestamp: Date.now(),
  };
}

/** Sends state to the side panel. Resolves to false when no panel is listening to this tab. */
async function sendState(state: BoardPageState): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return true;
  const message: ExtensionMessage = { type: 'PAGE_STATE_UPDATE', payload: state };
  try {
    const resp: any = await chrome.runtime.sendMessage(message);
    sidepanelListening = resp?.ack === true;
  } catch {
    sidepanelListening = false;
  }
  if (!sidepanelListening) {
    // Side panel is closed or on another tab: pause background work and drop stale DOM caches
    clearGameEndRecheckState();
    clearBoardHighlight();
    invalidateMoveCaches();
  }
  return sidepanelListening;
}

/** The board shows that the game ended, but the site still answers that it runs: ask again a few times. */
function scheduleGameEndRecheck(): void {
  if (
    !sidepanelListening ||
    !lastLockedLiveGameId ||
    !hasGameEndCue() ||
    gameEndRecheckAttempts >= MAX_GAME_END_RECHECK_ATTEMPTS ||
    gameEndRecheckTimer !== null
  ) {
    return;
  }
  gameEndRecheckAttempts++;
  gameEndRecheckTimer = setTimeout(() => {
    gameEndRecheckTimer = null;
    if (!sidepanelListening || !lastLockedLiveGameId) return;
    void broadcastState({ bypassLiveCache: true });
  }, 2500);
}

/**
 * Broadcast current state to extension runtime, dropping stale async results and duplicate payloads.
 *
 * On a game that is not yet confirmed as finished, the panel is locked first and the API is asked
 * second. Otherwise the panel would keep the previous page unlocked while the request runs.
 */
export async function broadcastState(
  options: GetPageStateOptions & { announceLock?: boolean } = {}
): Promise<void> {
  const seq = ++broadcastSequenceId;
  try {
    const page = detectPageType(window.location.href);
    if (
      page.pageType === 'game' &&
      !isGameConfirmedFinished(page.gameId) &&
      (options.announceLock || lastLockedLiveGameId !== page.gameId)
    ) {
      lastObservedAllowed = false;
      provisionalLockSent = true;
      clearBoardHighlight();
      const listening = await sendState(lockedState('game', VERIFYING_GAME_MESSAGE, page.gameId));
      if (!listening || seq !== broadcastSequenceId) return;
    }

    const state = await getPageState(fetch, options);
    if (seq !== broadcastSequenceId) return;
    recordObservedState(state);
    scheduleGameEndRecheck();

    const signature = computeBroadcastSignature(state);
    if (signature === lastBroadcastSignature && !provisionalLockSent) return;

    lastBroadcastSignature = signature;
    provisionalLockSent = false;

    if (state.isAllowed) {
      clearHighlightIfMoveChanged();
    } else {
      clearBoardHighlight();
    }

    void sendState(state);
  } catch (err) {
    // A page that cannot be read is not verified: lock until the next successful read.
    console.debug('Failed to broadcast page state:', err);
    if (seq !== broadcastSequenceId) return;
    lastObservedAllowed = false;
    lastBroadcastSignature = null;
    clearBoardHighlight();
    void sendState(lockedState('other', OTHER_PAGE_MESSAGE));
  }
}

let activeMutationObserver: MutationObserver | null = null;

export function initContentScript(): void {
  // The panel can inject this file into a page that already runs it. The first copy has the board
  // and answers the panel; a second copy knows nothing and must not report an empty page.
  if (typeof window !== 'undefined') {
    if ((window as any).__secondContentScriptInitialized) return;
    (window as any).__secondContentScriptInitialized = true;
  }

  lastBroadcastSignature = null;
  sidepanelListening = true;
  lastObservedAllowed = false;
  provisionalLockSent = false;
  lastLockedLiveGameId = null;
  invalidateMoveCaches();
  clearGameEndRecheckState();

  const pingBridge = () => {
    if (typeof window === 'undefined' || typeof window.postMessage !== 'function') return;
    const origin = window.location?.origin;
    window.postMessage(
      { type: BRIDGE_PING_TYPE },
      origin && origin !== 'null' ? origin : '*'
    );
  };

  if (activeMutationObserver) {
    activeMutationObserver.disconnect();
    activeMutationObserver = null;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingBypassLiveCache = false;
  const scheduleBroadcast = (delayMs = 45, options: GetPageStateOptions = {}) => {
    if (options.bypassLiveCache) {
      pendingBypassLiveCache = true;
    }
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const bypassLiveCache = pendingBypassLiveCache;
      pendingBypassLiveCache = false;
      void broadcastState(bypassLiveCache ? { bypassLiveCache: true } : {});
    }, delayMs);
  };

  let lastCheckedHref = typeof window !== 'undefined' ? window.location.href : '';
  let lastUrlAllowedType = detectPageType(lastCheckedHref).isAllowedType;

  const resetForNavigation = () => {
    lastObservedAllowed = false;
    latestBridgeState = null;
    latestChesscomBoard = null;
    invalidateMoveCaches();
    clearBoardHighlight();
    clearGameEndRecheckState();
    pingBridge();
  };

  /** Drops everything known about the old page. Returns false when only the hash changed. */
  const handleUrlChange = (): boolean => {
    const href = window.location.href;
    if (href === lastCheckedHref) return false;
    const samePage = isSamePage(href, lastCheckedHref);
    lastCheckedHref = href;
    if (samePage) return false;
    lastUrlAllowedType = detectPageType(href).isAllowedType;
    resetForNavigation();
    return true;
  };

  // Boards need a moment to render after navigation; locking does not.
  const scheduleNavigationBroadcast = () => {
    if (!sidepanelListening) return;
    const { pageType } = detectPageType(window.location.href);
    scheduleBroadcast(pageType === 'analysis' || pageType === 'study' ? 80 : 0);
  };

  const isLiveGameRecentlyChecked = () =>
    lastLockedLiveGameId !== null &&
    wasGameLiveAtLastCheck(lastLockedLiveGameId) &&
    Date.now() - lastLiveCheckAt < LIVE_GAME_RECHECK_MS;

  /**
   * When a locked game shows that it ended, asks the API again past the 5s live cache (throttled),
   * so Second unlocks as soon as the API confirms it.
   */
  const recheckEndedGame = (): boolean => {
    const now = Date.now();
    if (
      !lastLockedLiveGameId ||
      !hasGameEndCue() ||
      gameEndRecheckAttempts >= MAX_GAME_END_RECHECK_ATTEMPTS ||
      now - lastGameEndRecheckAt < GAME_END_RECHECK_COOLDOWN_MS
    ) {
      return false;
    }
    lastGameEndRecheckAt = now;
    gameEndRecheckAttempts++;
    scheduleBroadcast(120, { bypassLiveCache: true });
    return true;
  };

  onBridgeStateUpdated = () => {
    if (!sidepanelListening || !lastUrlAllowedType) return;
    if (siteFromUrl(window.location.href) === 'chesscom' && recheckEndedGame()) return;
    if (!isLiveGameRecentlyChecked()) {
      clearHighlightIfMoveChanged();
      scheduleBroadcast(25);
    }
  };
  if (typeof window !== 'undefined') {
    window.removeEventListener('message', handleBridgeMessage);
    window.addEventListener('message', handleBridgeMessage);
    pingBridge();
  }

  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', explainOnKey);
    window.addEventListener('keydown', explainOnKey);
  }

  // Listen for queries & commands from side panel.
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message: ExtensionMessage | undefined, _sender, sendResponse) => {
      if (message?.type === 'GET_PAGE_STATE') {
        if (!sidepanelListening) {
          invalidateMoveCaches();
        }
        sidepanelListening = true;
        handleUrlChange();
        const shouldBypass = Boolean(lastLockedLiveGameId && hasGameEndCue());
        const reply = getPageState(fetch, shouldBypass ? { bypassLiveCache: true } : {});
        const page = detectPageType(window.location.href);
        if (page.pageType === 'game' && !isGameConfirmedFinished(page.gameId)) {
          // The panel may still show another tab as unlocked, so lock it while the API answers.
          void broadcastState({ announceLock: true });
        }
        reply
          .then((state) => {
            recordObservedState(state);
            // The panel drops an answer when another message overtakes the request, so the next
            // broadcast must go out even if it says the same.
            lastBroadcastSignature = null;
            sendResponse(state);
          })
          .catch(() => {
            lastObservedAllowed = false;
            clearBoardHighlight();
            sendResponse(lockedState('other', OTHER_PAGE_MESSAGE));
          });
        return true; // async response
      }

      if (message?.type === 'HIGHLIGHT_BOARD') {
        if (!isCurrentPageUnlocked()) {
          clearBoardHighlight();
          sendResponse({ ok: false });
          return false;
        }
        const ok = renderBoardHighlight(message.payload);
        highlightedMoveKey = currentMoveKey();
        sendResponse({ ok });
        return false;
      }

      if (message?.type === 'CLEAR_BOARD_HIGHLIGHT') {
        clearBoardHighlight();
        sendResponse({ ok: true });
        return false;
      }

      if (message?.type === 'NAVIGATE_MOVE') {
        if (!isCurrentPageUnlocked()) {
          clearBoardHighlight();
          sendResponse({ ok: false });
          return false;
        }
        sidepanelListening = true;
        const ok = navigateBoard(message.direction, message.ply);
        if (ok) {
          scheduleBroadcast(35);
        }
        sendResponse({ ok });
        return false;
      }

      return false;
    });
  }

  // Observe board & move list changes, ignoring noisy clock/chat/eval/board-drag ticks.
  const targetNode = document.body;
  if (targetNode) {
    const observer = new MutationObserver((mutations) => {
      if (typeof window === 'undefined' || typeof document === 'undefined') {
        return;
      }
      if (handleUrlChange()) {
        scheduleNavigationBroadcast();
        return;
      }
      // On chess.com the page bridge reports moves, so the DOM only shows that the address changed.
      if (!sidepanelListening || !lastUrlAllowedType || siteFromUrl(lastCheckedHref) === 'chesscom') {
        return;
      }

      // Check every record: each one can invalidate a cache, not only the first relevant one.
      const moveScope = findMoveListScope();
      let relevant = false;
      for (const mutation of mutations) {
        if (isRelevantMutation(mutation, moveScope)) relevant = true;
      }
      if (!relevant) {
        return;
      }
      clearHighlightIfMoveChanged();

      if (recheckEndedGame()) return;
      if (!(lastLockedLiveGameId && hasGameEndCue()) && isLiveGameRecentlyChecked()) return;

      scheduleBroadcast(45);
    });

    observer.observe(targetNode, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'value', 'p', 'data-path'],
    });
    activeMutationObserver = observer;
  }

  // Handle URL navigation without a page load. The Navigation API also reports pushState and
  // replaceState; without it they are caught by the URL check on the next DOM mutation.
  (window as any).navigation?.addEventListener?.('currententrychange', () => {
    if (handleUrlChange()) scheduleNavigationBroadcast();
  });
  window.addEventListener('popstate', () => {
    handleUrlChange(); // resets by itself when this is another page
    scheduleNavigationBroadcast();
  });
  window.addEventListener('hashchange', () => {
    if (!sidepanelListening || !detectPageType(window.location.href).isAllowedType) return;
    scheduleBroadcast(30);
  });
  window.addEventListener('pagehide', () => {
    lastObservedAllowed = false;
    clearGameEndRecheckState();
    destroyBoardArrows();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    // Restored from the back/forward cache: verify the page again and tell the panel.
    sidepanelListening = true;
    lastBroadcastSignature = null;
    resetForNavigation();
    scheduleNavigationBroadcast();
  });

  // Initial broadcast
  void broadcastState();
}
