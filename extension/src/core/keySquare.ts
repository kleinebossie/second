/** The square that the better move watches and the played move leaves open. That is often the whole difference between the two. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove, Square } from 'chessops/types';
import { makeSquare, makeUci } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { capturedRole, isEnPrise } from './claimBoard.js';
import type { GamePly } from './gameReview.js';
import { CENTER, nameAt, purposesOf, roleAt, seenFrom, withTurn } from './movePurpose.js';
import { chanceOf, readFen } from './moveReason.js';
import { readMove } from './purposeReason.js';

/** Win chance that the same reply may still cost after the better move. */
const MAX_COST = 6;
const MIN_LATER_WEIGHT = 1.8;

export interface KeySquare {
  /** Follows the name of the better move: "covers c4, so that Bc4+ does not work". */
  text: string;
  /** The move of the other side that it stops. */
  san: string;
  /** It is the first reply to the played move. */
  isReply: boolean;
  /** Says little: use it only when nothing else is known. */
  isWeak?: boolean;
}

const play = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};

/** Null when the better move guards nothing that the line after the played move uses. */
export async function findKeySquare(move: Pick<GamePly, 'fenBefore' | 'fenAfter' | 'uci'>, before: EngineEval, after: EngineEval, search: (fen: string) => Promise<EngineEval | null>): Promise<KeySquare | null> {
  const start = readFen(move.fenBefore);
  const next = readFen(move.fenAfter);
  const best = start && readMove(start, before.pvs[0]?.moves[0]);
  const line = after.pvs[0]?.moves ?? [];
  const reply = next && readMove(next, line[0]);
  if (!start || !next || !best || !reply || makeUci(best) === move.uci) return null;
  const me = start.turn;
  const better = play(start, best);
  if (better.isEnd() || better.isCheck()) return null;
  const isCastling = next.board.getRole(reply.from) === 'king' && makeSan(next, reply).startsWith('O-O');
  if (isCastling && better.castles.castlingRights.intersects(better.board[better.turn]) && !better.isLegal(reply)) return { text: `stops ${me === 'white' ? 'Black' : 'White'} from castling`, san: makeSan(next, reply), isReply: true };
  // The better move stands in the way
  if (!better.isLegal(reply) && between(reply.from, reply.to).has(best.to) && better.board.getRole(reply.from) === next.board.getRole(reply.from) && !isEnPrise(better, best.to)) return { text: `keeps the ${roleAt(better, reply.from)} out of ${makeSquare(reply.to)}`, san: makeSan(next, reply), isReply: true, isWeak: true };
  // A guard that is taken right away watches nothing
  const isGuardTaken = before.pvs[0]?.moves[1]?.slice(2, 4) === makeSquare(best.to);
  // The piece watches it now, and it did not before
  const isGuarded = (square: Square): boolean => better.board.has(best.to) && seenFrom(better, best.to).has(square) && !seenFrom(start, best.from).has(square);
  const isGuardedByPlayed = (pos: Chess, square: Square, to: Square): boolean => pos.board[me].has(to) && seenFrom(pos, to).has(square);
  const playedTo = readMove(start, move.uci)?.to;

  const later = play(next, reply);
  const answer = readMove(later, line[1]);
  const third = answer && readMove(play(later, answer), line[2]);
  for (const [index, hit] of [reply, third].entries()) {
    // The piece that would be taken there has gone away
    if (!hit || hit.to === best.from || !better.isLegal(hit) || (playedTo !== undefined && isGuardedByPlayed(next, hit.to, playedTo))) continue;
    const from = roleAt(better, hit.from);
    // Later in the line another piece can stand there
    if (index > 0 && next.board.getRole(hit.from) !== from) continue;
    const san = makeSan(better, hit);
    const target = index > 0 ? undefined : purposesOf(next, hit).find(({ kind, square }) => ['attacks', 'fork', 'hits pinned'].includes(kind) && square !== undefined && next.board[me].has(square) && better.board[me].has(square) && isGuarded(square) && !(playedTo !== undefined && isGuardedByPlayed(next, square, playedTo)))?.square;
    // Later in the line, only a move that does something is worth stopping
    const isUseful = index === 0 || !later || purposesOf(play(later, answer!), hit).some(({ weight }) => weight >= MIN_LATER_WEIGHT);
    const isCovered = isUseful && isGuarded(hit.to);
    if (isCovered && isGuardTaken && !capturedRole(better, hit)) continue;
    const guard = better.board.getRole(best.to)!;
    const isTrade = index === 0 && isCovered && !capturedRole(better, hit) && ['knight', 'bishop'].includes(from) && ['pawn', 'knight', 'bishop'].includes(guard);
    const isPush = index === 0 && from === 'pawn' && CENTER.includes(hit.to) && !capturedRole(better, hit) && isCovered && better.board.pawn.has(best.to);
    if (!isCovered && target === undefined) continue;
    const both = play(better, hit);
    if (both.isEnd()) continue;
    const taken = capturedRole(better, hit);
    // A square is only taken away from a piece that would fall there
    if (isCovered && !taken && !isPush && !isTrade && !isEnPrise(both, hit.to)) continue;
    // Something else watched that square already
    if (isCovered && !taken && !isPush && !start.isCheck()) {
      const passed = withTurn(start, better.turn);
      if (!passed.isCheck() && passed.isLegal(hit) && isEnPrise(play(passed, hit), hit.to)) continue;
    }
    const score = (await search(makeFen(both.toSetup())))?.pvs[0]?.score;
    if (!score || chanceOf(score, me) < chanceOf(before.pvs[0]?.score, me) - MAX_COST) continue;
    const isReply = index === 0;
    if (isPush && !isEnPrise(both, hit.to)) return { text: `makes it harder for ${me === 'white' ? 'Black' : 'White'} to play ${san}`, san, isReply };
    if (!isCovered) return { text: `protects the ${nameAt(better, target!)}, so that ${san} is less strong`, san, isReply };
    if (!taken && isTrade && !isEnPrise(both, hit.to)) return { text: `covers ${makeSquare(hit.to)}, so that ${san} is less strong`, san, isReply };
    if (taken) return { text: `protects the ${nameAt(better, hit.to)}, so that ${san} does not work`, san, isReply };
    return { text: from === 'pawn' ? `covers ${makeSquare(hit.to)}, so that ${san} does not work` : `keeps the ${from} out of ${makeSquare(hit.to)}`, san, isReply };
  }
  return null;
}
