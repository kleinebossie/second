/** The threat behind a quiet mistake. Stockfish shows it when the other side skips a turn. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan, parseSan } from 'chessops/san';
import { type Color, isNormal, type NormalMove } from 'chessops/types';
import { opposite, parseUci } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { type Chase, findChase } from './chase.js';
import { balance, capturedRole, followLine, isEnPrise, type Line } from './claimBoard.js';
import { formatLine, type GamePly } from './gameReview.js';
import { changes, isConvincing, mateFor, type MoveReason, nameLoss, negate, outcomeOf, readFen, wasOnlyBestGood } from './moveReason.js';

type Search = (fen: string) => Promise<EngineEval | null>;

interface Threat {
  /** Points that it wins. A mate counts as more than all pieces together. */
  gain: number;
  /** What it threatens: "to win a rook", "mate" */
  name: string;
  moves: string;
  /** Short enough to follow. A longer threat only counts in a comparison. */
  isClear: boolean;
  first?: NormalMove;
}

const NO_THREAT: Threat = { gain: 0, name: '', moves: '', isClear: false };
const MATE_GAIN = 100;
const MAX_MATE = 3;
/** A threat that is hardly bigger than one in the other line explains little. */
const MIN_DIFFERENCE = 2;
/** A threat to a knight or a bishop is easy to meet, so a move that does not make one misses little. */
const MIN_MISSED = 5;
/** Nobody follows a longer line that starts with a move that the other side only could have played. */
const MAX_THREAT_PLIES = 4;

/** True when the threatened piece can take something as valuable itself. That is a trade, not a threat. */
function canTradeFirst(pos: Chess, line: Line): boolean {
  const target = line.moves.find((move, i) => capturedRole(line.all[i], move) !== undefined)?.to;
  const worth = (square: number) => PIECE_VALUES[pos.board.getRole(square) ?? 'pawn'];
  return target !== undefined && pos.board.get(target)?.color === pos.turn && [...pos.dests(target)].some((to) => pos.board.has(to) && worth(to) >= worth(target));
}

/** What `side` does when it may move again. Null when nobody can tell. */
async function threatOf(pos: Chess, side: Color, search: Search): Promise<Threat | null> {
  const flipped = pos.clone();
  flipped.turn = side;
  flipped.epSquare = undefined;
  // The other side has to answer a check, so it cannot skip its turn
  if (pos.turn !== side && pos.isCheck()) return null;
  if (flipped.isEnd()) return NO_THREAT;
  const scores = await search(makeFen(flipped.toSetup()));
  if (!scores) return null;
  const line = followLine(flipped, scores.pvs[0]?.moves ?? []);
  const movesOf = (plies: number) => line.moves.slice(0, plies).map((move, i) => makeSan(line.all[i], move)).join(' ');
  const mate = mateFor(scores, side);
  if (mate > 0 && mate <= MAX_MATE) return { gain: MATE_GAIN, name: 'mate', moves: movesOf(mate * 2 - 1), isClear: true };
  const outcome = outcomeOf(line, balance(flipped, side), side);
  if (!outcome || outcome.gain <= 0 || !isConvincing(outcome) || canTradeFirst(pos, line)) return NO_THREAT;
  const { pieces, promotions } = changes(line, outcome.plies, side);
  // Next to a piece, the pawns only make the sentence longer
  if ([...pieces].some(([role, n]) => role !== 'pawn' && n !== 0)) pieces.set('pawn', 0);
  // After "the queen and a bishop", only the first piece is sure
  const name = nameLoss(negate(pieces)).replace(/^(the queen|the exchange|a (?:rook|bishop|knight)) and .*/, '$1');
  // A quiet move is no threat that a reader sees
  const isClear = outcome.plies <= MAX_THREAT_PLIES && /[x+=]/.test(movesOf(1));
  return { gain: outcome.gain, name: promotions > 0 ? 'to promote' : `to win ${name}`, moves: movesOf(outcome.plies), isClear, first: line.moves[0] };
}

/** The same capture is there in this position too, so a reader does not see what the better move changes. */
function hasCapture(pos: Chess, side: Color, san: string): boolean {
  const flipped = pos.clone();
  flipped.turn = side;
  const move = parseSan(flipped, san);
  return move !== undefined && isNormal(move) && capturedRole(flipped, move) !== undefined;
}

const plies = (fen: string, line: Line, count: number): string => formatLine(fen, line.moves.slice(0, count).map((move, i) => makeSan(line.all[i], move)));

/** The piece can leave, so the reason is the attack and what falls after it. */
const nameChase = ({ deed, target, loot }: Chase): { text: string; deed: string } => ({ text: loot ? `loses ${loot.role === 'queen' ? 'the' : 'a'} ${loot.role} to an attack on ${target}` : `allows an attack on ${target}`, deed });

/** Call it for a mistake without a reason of its own: it takes a few short searches. */
export async function findThreatReason(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, after: EngineEval, search: Search): Promise<MoveReason | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  if (!start || !next) return null;
  const mover = start.turn;
  const opponent = opposite(mover);
  const best = followLine(start, before.pvs[0]?.moves ?? []);
  const reply = followLine(next, after.pvs[0]?.moves ?? []);
  /** In the middle of an exchange, the other side does not skip its turn. */
  const isQuiet = (line: Line) => !isEnPrise(line.all[1], line.moves[0].to) || line.all[0].board.get(line.moves[0].to) === undefined;
  const firstOf = (fen: string, line: Line) => formatLine(fen, [makeSan(line.all[0], line.moves[0])]);
  if (best.moves.length === 0 || reply.moves.length === 0) return null;

  const isMissed = wasOnlyBestGood(move.uci, before, after, mover);
  // Taking back is part of the exchange, and what it attacks next is seldom the point
  const isTakingBack = reply.moves[0].to === (parseUci(move.uci) as NormalMove).to;
  const allowed = !isMissed && !isTakingBack && isQuiet(reply) ? await threatOf(reply.all[1], opponent, search) : null;
  if (allowed?.isClear && allowed.gain >= MIN_DIFFERENCE) {
    const usual = best.all[2] ? await threatOf(best.all[2], opponent, search) : NO_THREAT;
    // What was threatened before the move already is not something that it allows. In check, nobody can tell.
    const known = await threatOf(start, opponent, search);
    if (usual && allowed.gain - Math.max(usual.gain, known?.gain ?? 0) >= MIN_DIFFERENCE) {
      const chase = findChase(reply, allowed.first, allowed.name.replace(/^to win /, ''));
      if (chase) return { kind: 'threat', isMinor: true, ...nameChase(chase), line: chase.loot ? plies(move.fenAfter, reply, chase.loot.plies) : `${firstOf(move.fenAfter, reply)}, then ${allowed.moves}` };
      return { kind: 'threat', isMinor: allowed.name !== 'mate', text: allowed.name === 'mate' ? 'allows a mate threat' : `allows a threat ${allowed.name}`, line: `${firstOf(move.fenAfter, reply)}, then ${allowed.moves}` };
    }
  }
  const missed = isMissed && isQuiet(best) ? await threatOf(best.all[1], mover, search) : null;
  if (missed?.isClear && missed.gain >= MIN_MISSED) {
    const usual = await threatOf(next, mover, search);
    if (usual && missed.gain - usual.gain >= MIN_DIFFERENCE && !hasCapture(next, mover, missed.moves.split(' ')[0])) {
      const chase = findChase(best, missed.first, missed.name.replace(/^to win /, ''));
      if (chase) return { kind: 'misses', text: `misses an attack on ${chase.target}`, deed: chase.deed, line: chase.loot ? plies(move.fenBefore, best, chase.loot.plies) : `${firstOf(move.fenBefore, best)}, then ${missed.moves}` };
      return { kind: 'misses', text: `misses a move that threatens ${missed.name}`, line: `${firstOf(move.fenBefore, best)}, then ${missed.moves}` };
    }
  }
  return null;
}
