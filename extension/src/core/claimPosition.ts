/** Everything the claim check knows about one position: the board, both engine lines and the win chances. */

import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { type Color, isNormal } from 'chessops/types';
import { parseUci } from 'chessops/util';
import { type EngineEval, winChance } from '../../../core/ts/src/facts.js';
import { missesShortMate, wasLostAnyway } from './analysisInsights.js';
import { followLine, type Line, type LineMove, MAX_LINE_PLIES, plain } from './claimBoard.js';

export interface ClaimContext {
  fen: string;
  /** The move to explain. Leave it out when the text explains a position. */
  moveUci?: string;
  evalBefore: EngineEval;
  evalAfter?: EngineEval | null;
  facts: string[];
  verdict?: string | null;
}

/** Why a sentence is false. */
export type Reason =
  // Tactics
  | 'fork' | 'skewer' | 'discovered' | 'pin' | 'mate' | 'check' | 'threat'
  // Moves and captures
  | 'attacks' | 'defends' | 'protects' | 'captured piece' | 'free' | 'trade' | 'even trade' | 'queen trade' | 'develops'
  | 'best move' | 'side' | 'verdict'
  // The board
  | 'piece' | 'undefended' | 'pawns' | 'file' | 'rooks' | 'rook lift' | 'center' | 'phase' | 'castling rights' | 'castling side' | 'king safety'
  // Material and win chances
  | 'material' | 'loss' | 'who is better' | 'balance' | 'advantage' | 'win' | 'chances' | 'draw';

/** One sentence of the model, with what it is about. */
export interface Claim {
  sentence: string;
  previous: string;
  /** The engine move that "this move" means, without a check sign. */
  topicSan: string | null;
  topic: LineMove | undefined;
  /** The moves of a line that the sentence itself names, as in "After dxc6 Nxe5, Qd4 attacks the knight". */
  named: LineMove[];
  /** The line that this move belongs to, when the played and the best move differ. */
  line: 'played' | 'best' | null;
}

/** The known facts of one position. */
export interface ClaimPosition {
  facts: string[];
  factText: string;
  verdict: string | null;
  isGoodVerdict: boolean;
  /** The move is only "Good" because the position was lost already. */
  isLostAnyway: boolean;
  wasBad: boolean;
  /** The move lets a short forced mate go. It can still win, but it is not a good move. */
  missedMate: boolean;
  before: Chess;
  /** After the played move, or `before` when the text explains a position. */
  after: Chess;
  mover: Color;
  /** SAN with its check sign. */
  moveSan: string | null;
  bestSan: string | null;
  replySan: string | null;
  /** The prompt fact about the best reply. */
  replyFact: string;
  /** The line that starts with the played move, and the one that starts with the best move. */
  played: Line;
  best: Line;
  /** Every position on both lines. */
  positions: Chess[];
  /** The positions on both lines where no exchange is under way. */
  settled: Chess[];
  /** The moves of both lines by their SAN without a check sign, the earliest first. */
  lineMoves: Map<string, LineMove>;
  /** Moves of the other side with the same SAN: White takes on f3 with Bxf3, and so can Black. */
  namesakes: Map<string, LineMove>;
  hasMate: boolean;
  hasDiscoveredCheck: boolean;
  mateDistances: number[];
  /** Win chances of the side that moves, after the played and after the best move. */
  chanceAfter: number | undefined;
  chanceBest: number | undefined;
  chances: number[];
}

/** Find the moves of both engine lines by their SAN, with the position around each one. */
function nameMoves(played: Line, best: Line): Pick<ClaimPosition, 'lineMoves' | 'namesakes'> {
  const lineMoves = new Map<string, LineMove>();
  const namesakes = new Map<string, LineMove>();
  for (let i = 0; i < MAX_LINE_PLIES; i++) {
    for (const { all, moves } of [played, best]) {
      if (!moves[i]) continue;
      const entry = { move: moves[i], from: all[i], to: all[i + 1] };
      const san = plain(makeSan(all[i], moves[i]));
      const known = lineMoves.get(san);
      if (!known) lineMoves.set(san, entry);
      else if (known.from.turn !== entry.from.turn && !namesakes.has(san)) namesakes.set(san, entry);
    }
  }
  return { lineMoves, namesakes };
}

/** A piece other than the one that moved gives check somewhere on the line. */
function givesDiscoveredCheck({ all }: Line): boolean {
  return all.some((p, i) => {
    if (i === 0) return false;
    const previous = all[i - 1];
    const landed = p.board[previous.turn].diff(previous.board[previous.turn]);
    return p.ctx().checkers.diff(landed).nonEmpty();
  });
}

/** Read the position and the engine lines. Return null when they do not fit together. */
export function readPosition(ctx: ClaimContext): ClaimPosition | null {
  const setup = parseFen(ctx.fen);
  if (setup.isErr) return null;
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) return null;
  const before = start.value;
  const move = ctx.moveUci ? parseUci(ctx.moveUci) : undefined;
  if (ctx.moveUci && (!move || !isNormal(move) || !before.isLegal(move))) return null;

  const mover = before.turn;
  const moveSan = move ? makeSan(before, move) : null;
  const pvAfter = ctx.evalAfter?.pvs?.[0];
  const pvBest = ctx.evalBefore.pvs?.[0];
  const played = followLine(before, ctx.moveUci ? [ctx.moveUci, ...(pvAfter?.moves ?? [])] : []);
  const best = followLine(before, pvBest?.moves ?? []);
  const positions = [...played.all, ...best.all];
  const { lineMoves, namesakes } = nameMoves(played, best);
  const bestMove = pvBest?.moves?.[0] ? parseUci(pvBest.moves[0]) : undefined;
  const bestSan = bestMove && isNormal(bestMove) && before.isLegal(bestMove) ? makeSan(before, bestMove) : null;
  const after = played.all[1] ?? before;
  const isGoodVerdict = ctx.verdict === 'Best' || ctx.verdict === 'Only move' || ctx.verdict === 'Good';
  const factText = ctx.facts.join('\n').toLowerCase();
  const scores = [pvAfter?.score, pvBest?.score].filter((s) => s !== undefined);
  const hasMate = after.isCheckmate() || scores.some((s) => s!.type === 'mate') || /\bcheckmate\b|#/.test(factText);
  const hasDiscoveredCheck = [played, best].some(givesDiscoveredCheck);
  const mateDistances = scores.filter((s) => s!.type === 'mate').map((s) => Math.abs(Number(s!.value)));
  // "mate 0" does not say who won: the side to move is mated
  const chanceIn = (pos: Chess, score: EngineEval['pvs'][number]['score']): number =>
    pos.isCheckmate() ? (pos.turn === mover ? 0 : 100) : winChance(score, mover === 'white');
  const chanceAfter = pvAfter?.score ? chanceIn(after, pvAfter.score) : undefined;
  const chanceBest = pvBest?.score ? chanceIn(before, pvBest.score) : undefined;
  const chances = after.isStalemate() ? [50] : ([chanceAfter, chanceBest].filter((c) => c !== undefined) as number[]);
  const wasBad = ctx.verdict === 'Blunder' || ctx.verdict === 'Mistake' || ctx.verdict === 'Inaccuracy';
  const replyFact = ctx.facts.find((f) => /best reply is/.test(f))?.replace(/#\.$/, '#, which is checkmate.') ?? '';
  const replySan = /best reply is ([^\s,]+?)[+#]?[.,]/.exec(replyFact)?.[1] ?? null;

  return {
    facts: ctx.facts,
    factText,
    verdict: ctx.verdict ?? null,
    isGoodVerdict,
    isLostAnyway: ctx.verdict === 'Good' && chanceBest !== undefined && wasLostAnyway(chanceBest, chanceAfter ?? chanceBest),
    wasBad,
    missedMate: wasBad && missesShortMate(pvBest?.score, pvAfter?.score, mover === 'white'),
    before,
    after,
    mover,
    moveSan,
    bestSan,
    replySan,
    replyFact,
    played,
    best,
    positions,
    settled: [before, ...played.quiet, ...best.quiet],
    lineMoves,
    namesakes,
    hasMate,
    hasDiscoveredCheck,
    mateDistances,
    chanceAfter,
    chanceBest,
    chances,
  };
}
