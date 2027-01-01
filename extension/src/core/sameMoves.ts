/** The same moves of the other side, after the played move and after the better one. What works in the second line and fails in the first is the difference. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove, Square } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { capturedRole, isEnPrise, takenAt, takingGain } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { attackersOf, nameAt, roleAt } from './movePurpose.js';
import { chanceOf, readFen } from './moveReason.js';
import { namedGain, ONLY_PAWNS, readMove } from './purposeReason.js';

type Search = (fen: string) => Promise<EngineEval | null>;

/** Win chance that the same moves may still cost after the better move. */
const MAX_COST = 10;
/** Win chance between the same answer in both lines. */
const MIN_GAP = 20;
/** A reader can follow one move of the other side, or two with an answer in between. */
const MAX_PLIES = 3;

const play = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};
const isSameMove = (a: Chess, b: Chess, move: NormalMove): boolean =>
  a.isLegal(move) && b.isLegal(move) && a.board.getRole(move.from) === b.board.getRole(move.from) && capturedRole(a, move) === capturedRole(b, move);

export interface SameMoves {
  /** "After d5, f3 and Qf6, White cannot take the knight on e4 with fxe4, because Qxf4 wins the queen." */
  played: string;
  /** "After Rae1, White can take the knight, because the rook on f1 protects the queen on f4." */
  better: string;
  /** The square of the capture that only works after the better move. */
  square: string;
}

/** Null when both lines differ in another way, or when a reader would not see the difference on the board. */
export async function compareSameMoves(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, after: EngineEval, search: Search): Promise<SameMoves | null> {
  const [start, next] = [readFen(move.fenBefore), readFen(move.fenAfter)];
  const played = start && readMove(start, move.uci);
  const best = start && readMove(start, before.pvs[0]?.moves[0]);
  if (!start || !next || !played || !best) return null;
  const me = start.turn;
  const bestChance = chanceOf(before.pvs[0].score, me);
  let [real, better] = [next, play(start, best)];
  const names: string[] = [];
  for (const uci of (after.pvs[0]?.moves ?? []).slice(0, MAX_PLIES)) {
    const shared = readMove(real, uci);
    if (!shared || !isSameMove(real, better, shared)) return null;
    names.push(makeSan(real, shared));
    [real, better] = [play(real, shared), play(better, shared)];
    if (real.isEnd() || better.isEnd()) return null;
    if (real.turn !== me) continue;
    const found = await compareAnswer(real, better, best, bestChance, search);
    if (!found) continue;
    // After three moves, the last one has to be the one that punishes
    if (names.length > 1 && found.from !== shared.to) return null;
    const moves = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const side = me === 'white' ? 'White' : 'Black';
    return { played: `After ${moves}, ${side} cannot ${found.deed}, because ${found.punish}.`, square: found.square, better: `After ${makeSan(start, best)}, ${side} can take the ${found.taken}${found.guard ? `, because ${found.guard}` : ''}.` };
  }
  return null;
}

/** The capture that is good after the better move, and that loses a piece after the played one. */
async function compareAnswer(real: Chess, better: Chess, best: NormalMove, bestChance: number, search: Search): Promise<{ taken: string; deed: string; punish: string; guard: string | null; from: Square; square: string } | null> {
  const me = real.turn;
  const pv = (await search(makeFen(better.toSetup())))?.pvs[0];
  const answer = pv && readMove(better, pv.moves[0]);
  if (!answer || !isSameMove(real, better, answer) || answer.from === best.to || chanceOf(pv.score, me) < bestChance - MAX_COST) return null;
  const taken = capturedRole(better, answer);
  const [bad, good] = [play(real, answer), play(better, answer)];
  if (!taken || bad.isEnd() || good.isEnd()) return null;
  const punished = (await search(makeFen(bad.toSetup())))?.pvs[0];
  const punish = punished && readMove(bad, punished.moves[0]);
  if (!punish || chanceOf(pv.score, me) - chanceOf(punished.score, me) < MIN_GAP) return null;
  const lost = capturedRole(bad, punish);
  const gain = namedGain(bad, punished.moves);
  if (!lost || lost === 'pawn' || (gain && ONLY_PAWNS.test(gain)) || takingGain(bad, punish.to) < 2) return null;
  // The piece that takes back only stands there after the better move
  const isSafe = good.board[me].has(punish.to) && !(good.isLegal(punish) && isEnPrise(good, punish.to));
  if (!isSafe) return null;
  const guard = attackersOf(good, punish.to, me).find((from) => !attackersOf(bad, punish.to, me).includes(from));
  return {
    taken,
    from: punish.from,
    square: makeSquare(answer.to),
    deed: `take the ${taken} on ${makeSquare(takenAt(real, answer))} with ${makeSan(real, answer)}`,
    punish: `${makeSan(bad, punish)} wins the ${lost}`,
    guard: guard === undefined ? null : `the ${nameAt(good, guard)} protects the ${roleAt(good, punish.to)} on ${makeSquare(punish.to)}`,
  };
}
