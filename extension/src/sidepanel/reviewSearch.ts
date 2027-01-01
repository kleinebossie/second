/** Stockfish for a review: it gives way to everything that the user asks for. */

import { finishedEval, type GamePly, type ReviewedMove } from '../core/gameReview.js';
import { completeLine } from '../core/lineCompletion.js';
import { findMoveReason, type MoveReason } from '../core/moveReason.js';
import { findReason } from '../core/openingSentence.js';
import type { EngineEval } from '../types.js';
import { isWritingAhead } from './coachText.js';
import type { StockfishEngine } from '../engine/stockfish.js';
import { deriveEvalAfterFromPv, type MoveScores, stockfish } from './evaluation.js';
import { panel } from './state.js';

/** The first look at every position: fast, and good enough to see which moves need a second look. */
export const QUICK = { depth: 12, timeMs: 150, multiPv: 1 };
const THREAT = { depth: 12, timeMs: 150, multiPv: 1 };
/** The second look is the same search that Explain does. */
const FULL_BEFORE = { multiPv: 3 };
const FULL_AFTER = { multiPv: 1 };
const LONG = { depth: 20, timeMs: 2500 };
const MAX_TRIES = 6;

type SearchOptions = { depth?: number; timeMs?: number; multiPv: number };
type PlayedMove = Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The engine keeps finished searches, so a search that is not there was pushed aside and has to run again. */
export async function searchPosition(fen: string, options: SearchOptions, signal: AbortSignal, engine: StockfishEngine = stockfish): Promise<EngineEval | null> {
  const finished = finishedEval(fen);
  if (finished) return finished;
  for (let tries = 0; tries < MAX_TRIES && !signal.aborted; tries++) {
    // The language model needs the processor for itself
    while ((panel.isGenerating || panel.isWarmingModel || isWritingAhead()) && !signal.aborted) await pause(150);
    if (signal.aborted) break;
    // A helper that does not start, for example without enough memory, leaves its work to the main engine
    await (tries < 2 ? engine : stockfish).evaluate(fen, { ...options, priority: 'low', signal }).catch(() => null);
    const result = stockfish.getCached(fen, options);
    if (result) return result;
    await pause(60);
  }
  return null;
}

const finishLine = (fen: string, scores: EngineEval, signal: AbortSignal, engine?: StockfishEngine): Promise<EngineEval> =>
  completeLine(fen, scores, (end) => searchPosition(end, QUICK, signal, engine));

/** Without a time, each search gets as long as one for Explain. */
export async function searchMove(move: PlayedMove, signal: AbortSignal, timeMs?: number, engine?: StockfishEngine): Promise<MoveScores | null> {
  const before = await searchPosition(move.fenBefore, { ...FULL_BEFORE, timeMs }, signal, engine);
  if (!before) return null;
  const after =
    deriveEvalAfterFromPv(before, move.uci, move.fenAfter) ?? (await searchPosition(move.fenAfter, { ...FULL_AFTER, timeMs }, signal, engine));
  if (!after) return null;
  return { before: await finishLine(move.fenBefore, before, signal, engine), after: await finishLine(move.fenAfter, after, signal, engine) };
}

/** A mistake from the review keeps the scores that the review showed. */
export async function searchReviewed(move: PlayedMove, signal: AbortSignal): Promise<MoveScores | null> {
  // The engine keeps one search per position, and that can be the one for the next mistake
  const { before, after } = remembered.get(keyOf(move)) ?? {};
  if (!before?.pvs[0]?.moves.length || !after) return searchMove(move, signal);
  return { before: await finishLine(move.fenBefore, before, signal), after: await finishLine(move.fenAfter, after, signal) };
}

/** Judges a move again with two equally long searches, before the panel calls it bad. The engine keeps the first scores. */
export async function searchAgain(move: PlayedMove, first: MoveScores, signal: AbortSignal, engine?: StockfishEngine): Promise<MoveScores | null> {
  const before = await searchPosition(move.fenBefore, { ...FULL_BEFORE, ...LONG }, signal, engine);
  // Right away: Hint and Show answer can ask for them during the next search
  rememberScores(move, first);
  const after = before && (await searchPosition(move.fenAfter, { ...FULL_AFTER, ...LONG }, signal, engine));
  if (after) stockfish.seedCache(move.fenAfter, first.after, FULL_AFTER);
  return after && { before, after };
}

/** A verdict on the border between two of them would change from one review to the next, so it gets more time. */
export async function searchLonger(move: PlayedMove, first: MoveScores, signal: AbortSignal, engine?: StockfishEngine): Promise<MoveScores | null> {
  const again = await searchAgain(move, first, signal, engine);
  if (!again) return null;
  const scores = { before: await finishLine(move.fenBefore, again.before, signal, engine), after: await finishLine(move.fenAfter, again.after, signal, engine) };
  rememberScores(move, scores);
  return scores;
}

/** Looks for the reason of a mistake that shows no mate or lost material. An inaccuracy is too small to tell. */
export async function searchThreat(move: ReviewedMove, { before, after }: MoveScores, signal: AbortSignal, engine?: StockfishEngine): Promise<MoveReason | null> {
  if (!['mistake', 'blunder'].includes(move.tone) || findMoveReason(move, before, after)) return null;
  return findReason(move, before, after, (fen) => searchPosition(fen, THREAT, signal, engine));
}

const remembered = new Map<string, MoveScores>();
const MAX_REMEMBERED = 200;
const keyOf = (move: PlayedMove): string => `${move.fenBefore}|${move.uci}`;

/** Gives scores of an earlier session back to the engine. */
export function rememberScores(move: PlayedMove, { before, after }: MoveScores): void {
  if (remembered.size >= MAX_REMEMBERED) remembered.clear();
  remembered.set(keyOf(move), { before, after });
  if (after.pvs[0]?.moves.length) stockfish.seedCache(move.fenAfter, after, FULL_AFTER);
  stockfish.seedCache(move.fenBefore, before, FULL_BEFORE);
}
