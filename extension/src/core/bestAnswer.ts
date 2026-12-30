/** The reply that punishes the played move fails after the better move. That answer is often the real difference between the two. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { capturedRole, isEnPrise } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { purposesOf, roleAt } from './movePurpose.js';
import { chanceOf, mateFor, readFen } from './moveReason.js';
import { namedGain, ONLY_PAWNS, readMove } from './purposeReason.js';

/** Win chance that the same reply may still cost after the better move. */
const MAX_COST = 6;
/** Win chance between the two moves, so that there is something to explain. */
const MIN_GAP = 8;
const MAX_MATE = 3;

const play = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};

/** "After Qd7, exf5 allows Qxf7#." Null when the reply is not possible there, or when the answer shows nothing. */
export async function findBestAnswer(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, after: EngineEval, search: (fen: string) => Promise<EngineEval | null>): Promise<string | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const best = start && readMove(start, before.pvs[0]?.moves[0]);
  const reply = next && readMove(next, after.pvs[0]?.moves[0]);
  if (!start || !next || !best || !reply) return null;
  const me = start.turn;
  const better = play(start, best);
  if (better.isEnd() || better.isCheck() || !better.isLegal(reply) || reply.to === best.to || capturedRole(better, reply) !== capturedRole(next, reply)) return null;
  const [bestChance, playedChance] = [chanceOf(before.pvs[0].score, me), chanceOf(after.pvs[0].score, me)];
  if (bestChance - playedChance < MIN_GAP) return null;
  const both = play(better, reply);
  if (both.isEnd()) return null;
  const scores = await search(makeFen(both.toSetup()));
  const [pv] = scores?.pvs ?? [];
  const answer = pv && readMove(both, pv.moves[0]);
  if (!scores || !answer || chanceOf(pv.score, me) < bestChance - MAX_COST) return null;

  const [bestSan, replySan, answerSan] = [makeSan(start, best), makeSan(better, reply), makeSan(both, answer)];
  const them = me === 'white' ? 'Black' : 'White';
  const mate = mateFor(scores, me);
  if (mate === 1) return `After ${bestSan}, ${replySan} allows ${answerSan}.`;
  if (mate > 0) return mate <= MAX_MATE ? `After ${bestSan}, ${replySan} allows checkmate, starting with ${answerSan}.` : null;

  // The same answer after the played move shows no difference
  const real = play(next, reply);
  const same = real.isEnd() ? null : readMove(real, pv.moves[0]);
  const isSame = same !== null && makeSan(real, same) === answerSan && isEnPrise(real, same.to) === isEnPrise(both, answer.to);
  const gain = namedGain(both, pv.moves);
  if (answer.to === reply.to) {
    // Taking back is no news, and after a capture the count is not about the reply alone
    if (capturedRole(better, reply) || isSame || !isEnPrise(both, reply.to) || !gain) return null;
    return `After ${bestSan}, ${replySan} loses ${roleAt(both, reply.to) === 'pawn' ? 'a pawn' : gain} to ${answerSan}.`;
  }
  if (isSame) return null;
  if (gain && !ONLY_PAWNS.test(gain) && capturedRole(both, answer) && !capturedRole(better, reply)) return `After ${bestSan}, if ${them} plays ${replySan}, ${answerSan} wins ${gain}.`;

  // The attacked piece has a square that it does not have after the played move
  const hit = purposesOf(better, reply).find(({ kind, square }) => ['attacks', 'fork', 'hits pinned'].includes(kind) && square === answer.from);
  if (!hit || capturedRole(both, answer) || makeSan(both, answer).startsWith('O-O') || !next.board[me].has(answer.from) || roleAt(next, answer.from) !== roleAt(both, answer.from)) return null;
  const safe = play(both, answer);
  if (safe.isEnd() || isEnPrise(safe, answer.to)) return null;
  const there = same && play(real, same);
  if (there && !there.isEnd() && !isEnPrise(there, same.to)) return null;
  const isBlocked = real.board[me].has(answer.to) || between(answer.from, answer.to).intersect(real.board[me]).nonEmpty();
  if (!isBlocked && !there) return null;
  return `After ${bestSan}, the ${roleAt(both, answer.from)} can answer ${replySan} with ${answerSan}${isBlocked && best.from === answer.to ? `, because ${makeSquare(answer.to)} is free` : ''}.`;
}
