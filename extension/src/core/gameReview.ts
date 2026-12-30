/**
 * The review of a whole game: replays the moves, judges each one from two engine results, and finds the
 * moments that decided the game. Everything here comes from the engine. No language model is involved.
 */

import { Chess } from 'chessops';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import type { Color } from 'chessops/types';
import { isNormal } from 'chessops/types';
import type { EngineEval } from '../types.js';
import { classifyMoveVerdict, missesShortMate, type VerdictTone } from './analysisInsights.js';
import { formatMoveUci } from './moveResolution.js';

export interface GamePly {
  /** 1 for the first move of the game. */
  ply: number;
  color: Color;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
}

export interface ReviewedMove extends GamePly {
  verdict: string;
  tone: VerdictTone;
  /** Win chance of the side that moved, 0 to 100. */
  chanceBefore: number;
  chanceAfter: number;
  /** The side had a mate in a few moves. The win chance hardly shows that when the side still wins. */
  missesMate: boolean;
}

export interface SideReview {
  /** 0 to 100, or null for a side without a judged move. */
  accuracy: number | null;
  inaccuracies: number;
  mistakes: number;
  blunders: number;
}

/** Moves with these verdicts are worth a second look. */
export const MOMENT_GLYPHS: Partial<Record<VerdictTone, string>> = {
  inaccuracy: '?!',
  mistake: '?',
  blunder: '??',
};

/** Replay a game from its SAN moves. Returns null when a move does not fit, because every later one is then a guess. */
export function replayGame(moves: string[], initialFen?: string): GamePly[] | null {
  const setup = parseFen(initialFen || INITIAL_FEN);
  if (setup.isErr) return null;
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) return null;
  const pos = start.value;
  const plies: GamePly[] = [];
  let fenBefore = makeFen(pos.toSetup());
  for (const [i, raw] of moves.entries()) {
    const move = parseSan(pos, raw.trim().replace(/[!?]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O'));
    if (!move || !isNormal(move)) return null;
    const color = pos.turn;
    const uci = formatMoveUci(pos, move);
    const san = makeSanAndPlay(pos, move);
    const fenAfter = makeFen(pos.toSetup());
    plies.push({ ply: i + 1, color, san, uci, fenBefore, fenAfter });
    fenBefore = fenAfter;
  }
  return plies;
}

/** The result of a position that needs no engine because the game is over, or null. */
export function finishedEval(fen: string): EngineEval | null {
  const pos = parseFen(fen).unwrap((setup) => Chess.fromSetup(setup).unwrap((p) => p, () => null), () => null);
  if (!pos?.isEnd()) return null;
  const score = pos.isCheckmate() ? { type: 'mate' as const, value: 0 } : { type: 'cp' as const, value: 0 };
  return { fen, pvs: [{ moves: [], score }], source: 'local' };
}

export function judgeMove(ply: GamePly, before: EngineEval, after: EngineEval): ReviewedMove {
  const { verdict, tone, winChanceBefore, winChanceAfter } = classifyMoveVerdict(before, after, ply.color, ply.uci, ply.fenAfter);
  const missesMate = tone !== 'best' && missesShortMate(before.pvs[0]?.score, after.pvs[0]?.score, ply.color === 'white');
  return { ...ply, verdict, tone, chanceBefore: winChanceBefore, chanceAfter: winChanceAfter, missesMate };
}

/** Win chance of White after a move, for the graph. */
export const whiteChanceAfter = (m: ReviewedMove): number => (m.color === 'white' ? m.chanceAfter : 100 - m.chanceAfter);

export const chanceLoss = (m: ReviewedMove): number => Math.max(0, m.chanceBefore - m.chanceAfter);

const clamp = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x));
const mean = (xs: number[]): number => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const deviation = (xs: number[]): number => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/** Lichess's formula: 100 for a move that loses nothing, 0 for one that gives the game away. */
function moveAccuracy(before: number, after: number): number {
  if (after >= before) return 100;
  return clamp(103.1668100711649 * Math.exp(-0.04354415386753951 * (before - after)) - 3.166924740191411 + 1, 0, 100);
}

/**
 * The accuracy of both sides, as Lichess computes it: moves in a tense part of the game count more, and one
 * terrible move weighs heavier than a few small slips. Each move counts with its own loss, as its verdict does.
 */
export function gameAccuracy(moves: Pick<ReviewedMove, 'color' | 'chanceBefore' | 'chanceAfter'>[]): Record<Color, number | null> {
  const ofWhite = (color: Color, chance: number) => (color === 'white' ? chance : 100 - chance);
  const chances = moves.map((m) => ofWhite(m.color, m.chanceAfter));
  if (moves.length > 0) chances.unshift(ofWhite(moves[0].color, moves[0].chanceBefore));
  const size = clamp(Math.floor(moves.length / 10), 2, 8);
  const window = (end: number) => chances.slice(Math.max(0, end - size), Math.max(size, end));
  const sides: Record<Color, { accuracy: number; weight: number }[]> = { white: [], black: [] };
  for (const [i, m] of moves.entries()) {
    const weight = clamp(deviation(window(i + 2)), 0.5, 12);
    sides[m.color].push({ accuracy: moveAccuracy(m.chanceBefore, m.chanceAfter), weight });
  }
  const accuracyOf = (side: { accuracy: number; weight: number }[]): number | null => {
    if (side.length === 0) return null;
    const weighted = side.reduce((sum, m) => sum + m.accuracy * m.weight, 0) / side.reduce((sum, m) => sum + m.weight, 0);
    const harmonic = side.length / side.reduce((sum, m) => sum + 1 / Math.max(1, m.accuracy), 0);
    return (weighted + harmonic) / 2;
  };
  return { white: accuracyOf(sides.white), black: accuracyOf(sides.black) };
}

export function reviewSides(moves: ReviewedMove[]): Record<Color, SideReview> {
  const count = (color: Color, tone: VerdictTone) => moves.filter((m) => m.color === color && m.tone === tone).length;
  const accuracy = gameAccuracy(moves);
  const side = (color: Color): SideReview => ({
    accuracy: accuracy[color],
    inaccuracies: count(color, 'inaccuracy'),
    mistakes: count(color, 'mistake'),
    blunders: count(color, 'blunder'),
  });
  return { white: side('white'), black: side('black') };
}

/** White's win chance before the first move. */
export const startChance = (first: ReviewedMove): number => (first.color === 'white' ? first.chanceBefore : 100 - first.chanceBefore);

/** In a lost position a mistake can cost next to nothing. There is little to learn from it. */
const MOMENT_MIN_LOSS = 5;
/** Losses of win chance at which the verdict changes. */
const VERDICT_BORDERS = [5, 10, 20];
/** Another search moves the loss by about this much. */
const BORDER_WIDTH = 1.5;

/** The next search could give this move another verdict. */
export const isBorderline = (m: ReviewedMove): boolean => !m.missesMate && VERDICT_BORDERS.some((border) => Math.abs(chanceLoss(m) - border) < BORDER_WIDTH);

/** A missed mate counts as a mistake, also when the side still wins. */
const MISSED_MATE_COST = 15;

/** What a move is worth to look at again. */
export const momentCost = (m: ReviewedMove): number => Math.max(chanceLoss(m), m.missesMate ? MISSED_MATE_COST : 0);

/** An inaccuracy is a small thing, but not when it overlooks a mate. */
export const isSerious = (m: ReviewedMove): boolean => m.tone !== 'inaccuracy' || m.missesMate;

const OPENING_MOVES = 5;
/** From this win chance on, a small loss changes nothing. */
const WON_CHANCE = 90;

/** Stockfish calls sound openings such as the Caro-Kann inaccurate, and a slip in a won game teaches nothing. */
function isHarmless(m: ReviewedMove): boolean {
  if (isSerious(m)) return false;
  const [board, , , , , fullmove] = m.fenBefore.split(' ');
  const isOpening = Number(fullmove) <= OPENING_MOVES && board.replace(/[^a-z]/gi, '').length >= 30;
  return isOpening || m.chanceAfter >= WON_CHANCE;
}

/** The mistakes of a side, the most expensive one first. */
export function keyMoments(moves: ReviewedMove[], color: Color): ReviewedMove[] {
  return moves
    .filter((m) => m.color === color && MOMENT_GLYPHS[m.tone] !== undefined && momentCost(m) >= MOMENT_MIN_LOSS && !isHarmless(m))
    .sort((a, b) => momentCost(b) - momentCost(a));
}

export const inGameOrder = (moves: ReviewedMove[]): ReviewedMove[] => [...moves].sort((a, b) => a.ply - b.ply);

/** "16. Nxe5 Bxd1 17. Bxf7+" for a line that starts in this position. */
export function formatLine(fen: string, sans: string[]): string {
  const [, turn, , , , fullmove] = fen.split(' ');
  let ply = (Number(fullmove) || 1) * 2 + (turn === 'b' ? 1 : 0);
  return sans
    .map((san, i) => {
      const label = ply % 2 === 0 ? `${ply / 2}. ` : i === 0 ? `${(ply - 1) / 2}... ` : '';
      ply++;
      return label + san;
    })
    .join(' ');
}
