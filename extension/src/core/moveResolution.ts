/**
 * Board and Move Timing Resolution.
 *
 * Solves Lichess FEN timing desynchronization by replaying moves from start position:
 * - Computes accurate fenBefore, moveUci, and fenAfter for any active ply.
 * - Enables precise win-rate drop calculation and move verdicts (Blunder, Mistake, Inaccuracy, Good, Best).
 */

import { Chess } from 'chessops';
import { parseFen, makeFen } from 'chessops/fen';
import { makeSan, makeSanAndPlay, parseSan } from 'chessops/san';
import type { NormalMove, Role } from 'chessops/types';
import { isNormal } from 'chessops/types';
import { kingCastlesTo, roleToChar, squareRank } from 'chessops/util';

export interface MoveContext {
  fenBefore: string;
  fenAfter?: string;
  moveUci?: string;
  moveSan?: string;
}

const DEFAULT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MAX_MOVE_CONTEXT_CACHE = 256;
const MAX_PREFIX_LINES = 8;
const moveContextCache = new Map<string, MoveContext>();

interface PrefixReplayStep {
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  /** Lazily canonicalized SAN (undefined until this ply is actually requested). */
  moveSan?: string;
}

interface PrefixReplayEntry {
  initialFen: string;
  moves: string[];
  /** contexts[i] holds the resolved step for ply (i + 1). */
  contexts: PrefixReplayStep[];
  /** Board state after playing all `moves.length` moves. */
  endChess: Chess;
}

const SQUARE_NAMES: readonly string[] = Array.from({ length: 64 }, (_, sq) =>
  String.fromCharCode(97 + (sq & 7), 49 + (sq >> 3))
);

const prefixReplayCache: PrefixReplayEntry[] = [];

function findBestPrefixEntry(
  initialFen: string,
  moves: string[],
  maxNeededPly: number
): { entry: PrefixReplayEntry; commonLen: number } | null {
  let best: PrefixReplayEntry | null = null;
  let bestLen = 0;

  for (let idx = prefixReplayCache.length - 1; idx >= 0; idx--) {
    const entry = prefixReplayCache[idx];
    if (entry.initialFen !== initialFen) continue;
    const limit = Math.min(entry.moves.length, moves.length, maxNeededPly);
    let common = 0;
    while (common < limit && entry.moves[common] === moves[common]) {
      common++;
    }
    if (common > bestLen) {
      bestLen = common;
      best = entry;
      if (bestLen >= maxNeededPly) break;
    }
  }

  return best && bestLen > 0 ? { entry: best, commonLen: bestLen } : null;
}

function recordPrefixEntry(entry: PrefixReplayEntry): void {
  const existingIdx = prefixReplayCache.indexOf(entry);
  if (existingIdx !== -1) {
    prefixReplayCache.splice(existingIdx, 1);
  } else if (prefixReplayCache.length >= MAX_PREFIX_LINES) {
    prefixReplayCache.shift();
  }
  prefixReplayCache.push(entry);
}

function squareToString(sq: number): string {
  return SQUARE_NAMES[sq];
}

function materializeStepContext(entry: PrefixReplayEntry, idx: number): MoveContext {
  const step = entry.contexts[idx];
  if (step.moveSan === undefined) {
    let canonical = entry.moves[idx];
    const parseRes = parseFen(step.fenBefore);
    if (parseRes.isOk) {
      const fromSetup = Chess.fromSetup(parseRes.value);
      if (fromSetup.isOk) {
        const pos = fromSetup.value;
        const resolved = resolveSanMove(pos, entry.moves[idx]);
        if (resolved) {
          canonical = makeSan(pos, resolved);
        }
      }
    }
    step.moveSan = canonical;
  }
  return {
    fenBefore: step.fenBefore,
    fenAfter: step.fenAfter,
    moveUci: step.moveUci,
    moveSan: step.moveSan,
  };
}

function normalizeSan(san: string): string {
  let s = san.trim().replace(/[!?]+$/g, '');
  if (s.startsWith('0-0-0')) {
    s = 'O-O-O' + s.slice(5);
  } else if (s.startsWith('0-0')) {
    s = 'O-O' + s.slice(3);
  }
  return s;
}

function sanMatches(candidateSan: string, targetSan: string): boolean {
  const a = normalizeSan(candidateSan);
  const b = normalizeSan(targetSan);
  if (a === b) return true;
  return a.replace(/[+#]+$/, '') === b.replace(/[+#]+$/, '');
}

const PROMO_ROLES: readonly Role[] = ['queen', 'rook', 'bishop', 'knight'];

function* iterateLegalMoves(pos: Chess): Generator<NormalMove> {
  const turn = pos.turn;
  const promoRank = turn === 'white' ? 7 : 0;

  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const dest of dests) {
      if (piece.role === 'king' && pos.board[turn].has(dest)) {
        yield { from, to: kingCastlesTo(turn, dest > from ? 'h' : 'a') };
      } else if (piece.role === 'pawn' && squareRank(dest) === promoRank) {
        for (const promotion of PROMO_ROLES) {
          yield { from, to: dest, promotion };
        }
      } else {
        yield { from, to: dest };
      }
    }
  }
}

function resolveSanMove(chess: Chess, san: string): NormalMove | undefined {
  const normalized = normalizeSan(san);
  if (normalized) {
    const parsed = parseSan(chess, normalized);
    if (parsed && isNormal(parsed)) {
      return parsed;
    }
  }
  // Fallback for any non-standard SAN notation
  for (const move of iterateLegalMoves(chess)) {
    if (sanMatches(makeSan(chess, move), san)) {
      return move;
    }
  }
  return undefined;
}

export function formatMoveUci(chess: Chess, move: NormalMove): string {
  const piece = chess.board.get(move.from);
  // Castling is "e1g1", but in Chess960 only king-takes-rook ("c1f1") names every castling move
  const isStandard = (move.from & 7) === 4 && ((move.to & 7) === 0 || (move.to & 7) === 7);
  const toSq =
    piece?.role === 'king' && isStandard && chess.board[chess.turn].has(move.to)
      ? kingCastlesTo(chess.turn, move.to > move.from ? 'h' : 'a')
      : move.to;
  const promo = move.promotion ? roleToChar(move.promotion) : '';
  return `${squareToString(move.from)}${squareToString(toSq)}${promo}`;
}

/**
 * Reconstructs accurate fenBefore, moveUci, and fenAfter by replaying moves.
 */
export function resolveMoveContext(
  moves: string[] = [],
  activePly?: number,
  selectedMoveSan?: string,
  currentFen?: string,
  initialFen?: string
): MoveContext {
  const cacheKey = `${initialFen ?? ''}\0${currentFen ?? ''}\0${activePly ?? ''}\0${selectedMoveSan ?? ''}\0${moves.join('\x01')}`;
  const cached = moveContextCache.get(cacheKey);
  if (cached) {
    moveContextCache.delete(cacheKey);
    moveContextCache.set(cacheKey, cached);
    return { ...cached };
  }

  const result = computeMoveContext(moves, activePly, selectedMoveSan, currentFen, initialFen);
  if (moveContextCache.size >= MAX_MOVE_CONTEXT_CACHE) {
    const oldestKey = moveContextCache.keys().next().value;
    if (oldestKey !== undefined) {
      moveContextCache.delete(oldestKey);
    }
  }
  moveContextCache.set(cacheKey, { ...result });
  return result;
}

function computeMoveContext(
  moves: string[] = [],
  activePly?: number,
  selectedMoveSan?: string,
  currentFen?: string,
  initialFen?: string
): MoveContext {
  let startChess: Chess | null = null;
  let hasValidInitialFen = false;
  let startingFenStr = DEFAULT_FEN;
  if (initialFen) {
    const parseRes = parseFen(initialFen);
    if (parseRes.isOk) {
      const fromSetup = Chess.fromSetup(parseRes.value);
      if (fromSetup.isOk) {
        startChess = fromSetup.value;
        hasValidInitialFen = true;
        startingFenStr = makeFen(startChess.toSetup());
      }
    }
  }

  if (moves.length > 0) {
    // `activePly === 0` explicitly means the initial position (no move yet).
    if (activePly === 0 && !selectedMoveSan?.trim()) {
      return {
        fenBefore: hasValidInitialFen ? startingFenStr : (currentFen || startingFenStr),
      };
    }

    let targetPly =
      activePly !== undefined && activePly > 0 && activePly <= moves.length
        ? activePly
        : activePly === 0
          ? 1
          : moves.length;

    // A stale/lossy ply must never silently analyze a different move. If the
    // requested ply does not match the selected SAN, locate the SAN in the
    // move list instead.
    if (selectedMoveSan && !sanMatches(moves[targetPly - 1], selectedMoveSan)) {
      const matches: number[] = [];
      for (let i = 0; i < moves.length; i++) {
        if (sanMatches(moves[i], selectedMoveSan)) matches.push(i + 1);
      }

      if (matches.length === 0) {
        // The selected move is not part of this line (e.g. a variation the
        // caller could not reconstruct). Fall back to a custom FEN position.
        return resolveCustomPosition(currentFen, selectedMoveSan);
      }

      // Prefer the occurrence closest to the requested ply.
      targetPly = matches.reduce((best, ply) =>
        Math.abs(ply - targetPly) < Math.abs(best - targetPly) ? ply : best
      );
    }

    const targetSan = selectedMoveSan || moves[targetPly - 1];
    const targetMatchesListMove = sanMatches(moves[targetPly - 1], targetSan);

    // Fast O(1) lookup or incremental continuation from cached prefix checkpoints
    const prefixMatch = findBestPrefixEntry(startingFenStr, moves, targetPly);
    if (prefixMatch && prefixMatch.commonLen >= targetPly && targetMatchesListMove) {
      recordPrefixEntry(prefixMatch.entry);
      return materializeStepContext(prefixMatch.entry, targetPly - 1);
    }

    let chess: Chess;
    let startIdx = 0;
    let extendingEntry: PrefixReplayEntry | null = null;
    let builtMoves: string[] = [];
    let builtContexts: PrefixReplayStep[] = [];

    if (prefixMatch && prefixMatch.commonLen === prefixMatch.entry.moves.length) {
      // Extending the tail of an existing cached game line in O(delta); clone chess so
      // a broken variation sharing this prefix can never corrupt the cached mainline entry.
      extendingEntry = prefixMatch.entry;
      chess = extendingEntry.endChess.clone();
      startIdx = extendingEntry.moves.length;
    } else if (prefixMatch && prefixMatch.commonLen > 0) {
      // Branching off an earlier ply of a cached line: restore board at commonLen
      const branchFen = prefixMatch.entry.contexts[prefixMatch.commonLen - 1]?.fenAfter;
      const parsedBranch = branchFen ? parseFen(branchFen) : null;
      const restored = parsedBranch?.isOk ? Chess.fromSetup(parsedBranch.value) : null;
      if (restored?.isOk) {
        chess = restored.value;
        startIdx = prefixMatch.commonLen;
        builtMoves = prefixMatch.entry.moves.slice(0, startIdx);
        builtContexts = prefixMatch.entry.contexts.slice(0, startIdx);
      } else {
        chess = startChess ?? Chess.default();
      }
    } else {
      chess = startChess ?? Chess.default();
    }

    let replayBroken = false;
    const pendingMoves: string[] = [];
    const pendingContexts: PrefixReplayStep[] = [];
    let currentFenBefore = startIdx === 0
      ? startingFenStr
      : (extendingEntry
          ? extendingEntry.contexts[startIdx - 1]?.fenAfter
          : builtContexts[startIdx - 1]?.fenAfter) || makeFen(chess.toSetup());

    for (let i = startIdx; i < targetPly - 1; i++) {
      const matchedMove = resolveSanMove(chess, moves[i]);
      if (!matchedMove) {
        replayBroken = true;
        break;
      }
      const stepUci = formatMoveUci(chess, matchedMove);
      chess.play(matchedMove);
      const stepFenAfter = makeFen(chess.toSetup());
      const stepCtx: PrefixReplayStep = {
        fenBefore: currentFenBefore,
        fenAfter: stepFenAfter,
        moveUci: stepUci,
      };
      if (extendingEntry) {
        pendingMoves.push(moves[i]);
        pendingContexts.push(stepCtx);
      } else {
        builtMoves.push(moves[i]);
        builtContexts.push(stepCtx);
      }
      currentFenBefore = stepFenAfter;
    }

    if (replayBroken) {
      // The moves start from a position that we do not have. The board shows the one after the move,
      // so explain that: the same move name can be legal for the other side there.
      return resolveCustomPosition(currentFen);
    }

    const fenBefore = currentFenBefore;
    let moveUci: string | undefined;
    let fenAfter: string | undefined;
    let canonicalSan: string = targetSan;

    const targetMove = resolveSanMove(chess, targetSan);
    if (targetMove) {
      moveUci = formatMoveUci(chess, targetMove);
      canonicalSan = makeSanAndPlay(chess, targetMove);
      fenAfter = makeFen(chess.toSetup());
    }

    if (!moveUci && !hasValidInitialFen && currentFen) {
      return resolveCustomPosition(currentFen, targetSan);
    }

    const finalCtx: MoveContext = {
      fenBefore,
      fenAfter,
      moveUci,
      moveSan: canonicalSan,
    };

    // Atomically persist prefix checkpoint only after full replay + target move succeed
    if (moveUci && fenAfter && targetMatchesListMove) {
      const finalStep: PrefixReplayStep = {
        fenBefore,
        fenAfter,
        moveUci,
        moveSan: canonicalSan,
      };
      if (extendingEntry) {
        extendingEntry.moves.push(...pendingMoves, moves[targetPly - 1]);
        extendingEntry.contexts.push(...pendingContexts, finalStep);
        extendingEntry.endChess = chess;
        recordPrefixEntry(extendingEntry);
      } else {
        builtMoves.push(moves[targetPly - 1]);
        builtContexts.push(finalStep);
        recordPrefixEntry({
          initialFen: startingFenStr,
          moves: builtMoves,
          contexts: builtContexts,
          endChess: chess,
        });
      }
    }

    return finalCtx;
  }

  // Fallback for custom positions without move history
  return resolveCustomPosition(
    currentFen || (hasValidInitialFen ? startingFenStr : DEFAULT_FEN),
    selectedMoveSan
  );
}

/**
 * Resolves a single move from a custom FEN position.
 */
function resolveCustomPosition(currentFen?: string, selectedMoveSan?: string): MoveContext {
  const fen = currentFen || DEFAULT_FEN;
  let moveUci: string | undefined;
  let fenAfter: string | undefined;
  let canonicalSan = selectedMoveSan;

  if (selectedMoveSan) {
    try {
      const parseRes = parseFen(fen);
      if (parseRes.isOk) {
        const chessRes = Chess.fromSetup(parseRes.value);
        if (chessRes.isOk) {
          const chess = chessRes.value;
          const targetMove = resolveSanMove(chess, selectedMoveSan);
          if (targetMove) {
            moveUci = formatMoveUci(chess, targetMove);
            canonicalSan = makeSanAndPlay(chess, targetMove);
            fenAfter = makeFen(chess.toSetup());
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    fenBefore: fen,
    fenAfter,
    moveUci,
    moveSan: canonicalSan,
  };
}
