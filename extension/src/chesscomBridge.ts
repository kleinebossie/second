/**
 * MAIN-world bridge for the chess.com board (`<wc-chess-board>.game`).
 *
 * chess.com keeps the position, the move tree and the selected move on this object, which content
 * scripts cannot reach. The bridge only reads it, steps through moves that are already there, and draws arrows with the board's
 * own marks. It never calls `move`, `resign` or anything else that changes a game.
 */

import {
  type BoardMarks,
  BRIDGE_MARK_TYPE,
  BRIDGE_NAV_TYPE,
  BRIDGE_PING_TYPE,
  CHESSCOM_EVENT_TYPE,
  isSameOriginMessage,
  targetOrigin,
} from './bridgeMessages.js';
import { BoardMarker, canMark, type MarkableGame } from './chesscomMarker.js';

export interface ChesscomBoardState {
  /** `playing`, `observing` or `analysis`. Missing when the board could not be read. */
  mode?: string;
  isGameOver: boolean;
  variant?: string;
  startFen?: string;
  fen?: string;
  /** Main line in SAN. */
  moves: string[];
  /** SAN moves from the start position to the position on the board. */
  line: string[];
  isVariation: boolean;
  /** Black is at the bottom. Missing when the board does not say it. */
  isFlipped?: boolean;
  /** The board can draw arrows itself. Those fit in every layout. */
  canMark?: boolean;
  whitePlayer?: string;
  blackPlayer?: string;
}

export interface ChesscomBridgePayload {
  type: typeof CHESSCOM_EVENT_TYPE;
  url: string;
  /** Null while the page has no board. */
  board: ChesscomBoardState | null;
}

interface MoveNode {
  san?: string;
  beforeFen?: string;
  ids?: { line?: number; move?: number };
}

interface ChesscomGameApi extends MarkableGame {
  getMode?: () => { name?: string } | undefined;
  getVariant?: () => string;
  getFEN?: () => string;
  getHeaders?: () => Record<string, string>;
  getRawLines?: () => MoveNode[][];
  getCurrentFullLine?: () => MoveNode[];
  getSelectedNode?: () => MoveNode | null;
  isGameOver?: () => boolean;
  moveBackward?: () => void;
  moveForward?: () => void;
  selectNode?: (line: number, move: number) => void;
  selectLineStart?: () => void;
  on?: (event: string, cb: () => void) => void;
  off?: (event: string, cb: () => void) => void;
}

const BOARD_CHECK_MS = 400;
const SNAPSHOT_DELAY_MS = 20;
const LAST_MOVE_CHECK_MS = 60;

const sans = (nodes: MoveNode[] | undefined): string[] =>
  (nodes ?? []).map((node) => node.san ?? '').filter(Boolean);

const knownName = (name: string | undefined): string | undefined =>
  name && name !== '?' ? name : undefined;

function readBoard(game: ChesscomGameApi): ChesscomBoardState {
  try {
    const mainLine = game.getRawLines?.()[0] ?? [];
    const line = sans(game.getCurrentFullLine?.());
    const fen = game.getFEN?.();
    const headers = game.getHeaders?.() ?? {};
    const flipped = game.getOptions?.()?.flipped;
    return {
      mode: game.getMode?.()?.name,
      isGameOver: game.isGameOver?.() === true,
      variant: game.getVariant?.(),
      startFen: mainLine[0]?.beforeFen ?? (line.length === 0 ? fen : undefined),
      fen,
      moves: sans(mainLine),
      line,
      isVariation: (game.getSelectedNode?.()?.ids?.line ?? 0) !== 0,
      isFlipped: typeof flipped === 'boolean' ? flipped : undefined,
      whitePlayer: knownName(headers.White),
      blackPlayer: knownName(headers.Black),
    };
  } catch {
    // A board without a known mode keeps the panel locked
    return { isGameOver: false, moves: [], line: [], isVariation: false };
  }
}

/** Steps the board. Returns true when this step goes to the last move of the main line. */
function navigate(game: ChesscomGameApi, direction: unknown, ply: unknown): boolean {
  const length = game.getRawLines?.()[0]?.length ?? 0;
  const isNextLast =
    game.getCurrentFullLine?.().length === length - 1 && (game.getSelectedNode?.()?.ids?.line ?? 0) === 0;
  const select = (target: number) => {
    if (target <= 0) game.selectLineStart?.();
    else if (target <= length) game.selectNode?.(0, target - 1);
  };
  if (direction === 'prev') game.moveBackward?.();
  else if (direction === 'next') game.moveForward?.();
  else if (direction === 'first') select(0);
  else if (direction === 'last') select(length);
  else if (direction === 'ply' && typeof ply === 'number') select(Math.floor(ply));
  return length > 0 && (direction === 'last' || (direction === 'next' ? isNextLast : direction === 'ply' && ply === length));
}

/** Starts the bridge. Safe to call again on the same window. Returns a teardown function for tests. */
export function initChesscomBridge(win: Window = window): () => void {
  const cleanupKey = '__secondChesscomBridgeCleanup';
  const running = (win as any)[cleanupKey];
  if (typeof running === 'function') return running;

  let attached: ChesscomGameApi | null = null;
  let marker: BoardMarker | null = null;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMoveTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = '';

  const currentGame = (): ChesscomGameApi | null =>
    (win.document.querySelector('wc-chess-board') as any)?.game ?? null;

  const postSnapshot = (force = false) => {
    marker?.clearOld();
    const payload: ChesscomBridgePayload = {
      type: CHESSCOM_EVENT_TYPE,
      url: win.location.href,
      board: attached ? { ...readBoard(attached), canMark: marker !== null && !marker.hasFailed } : null,
    };
    // Clocks and hover effects also raise board events; only a changed position is news.
    const signature = JSON.stringify(payload);
    if (!force && signature === lastSent) return;
    lastSent = signature;
    win.postMessage(payload, targetOrigin(win));
  };

  const scheduleSnapshot = () => {
    snapshotTimer ??= setTimeout(() => {
      snapshotTimer = null;
      postSnapshot();
    }, SNAPSHOT_DELAY_MS);
  };

  /**
   * chess.com changes the address, replaces the board and loads moves without a reload, and not
   * all of that raises a board event. So each check also compares the page with the last report.
   * It also runs while the panel is closed: a check is cheap, and an old board report could unlock
   * the panel during a new game when the user opens it.
   */
  const checkBoard = () => {
    const game = currentGame();
    if (game !== attached) {
      attached?.off?.('all', scheduleSnapshot);
      marker?.clear();
      attached = game;
      marker = null;
      attached?.on?.('all', scheduleSnapshot);
    }
    // The board can load its marks a moment later
    if (attached && !marker && canMark(attached)) marker = new BoardMarker(attached);
    scheduleSnapshot();
  };

  const onMessage = (event: MessageEvent) => {
    if (!isSameOriginMessage(event, win)) return;
    if (event.data?.type === BRIDGE_PING_TYPE) {
      checkBoard();
      postSnapshot(true);
    } else if (event.data?.type === BRIDGE_MARK_TYPE && attached) {
      const { mode, isGameOver } = readBoard(attached);
      if (!mode || (mode === 'playing' && !isGameOver)) marker?.clear();
      else marker?.draw(event.data.marks as BoardMarks);
      if (marker?.hasFailed) postSnapshot();
    } else if (event.data?.type === BRIDGE_NAV_TYPE && attached) {
      try {
        const game = attached;
        clearTimeout(lastMoveTimer);
        if (!navigate(game, event.data.direction, event.data.ply)) return;
        // At the last move chess.com drops "?move=" from the address. Once after a page load, its own
        // code then reads the missing number as "go to the start".
        lastMoveTimer = setTimeout(() => {
          if (game === attached && game.getCurrentFullLine?.().length === 0) navigate(game, 'last', undefined);
        }, LAST_MOVE_CHECK_MS);
      } catch (err) {
        console.debug('Second could not step the chess.com board:', err);
      }
    }
  };

  win.addEventListener('message', onMessage);
  const boardTimer = setInterval(checkBoard, BOARD_CHECK_MS);
  checkBoard();
  postSnapshot();

  const cleanup = () => {
    clearInterval(boardTimer);
    if (snapshotTimer !== null) clearTimeout(snapshotTimer);
    clearTimeout(lastMoveTimer);
    marker?.clear();
    attached?.off?.('all', scheduleSnapshot);
    win.removeEventListener('message', onMessage);
    delete (win as any)[cleanupKey];
  };
  (win as any)[cleanupKey] = cleanup;
  return cleanup;
}
