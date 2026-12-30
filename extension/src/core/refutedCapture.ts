/** Why the natural capture does not work. The lines of Stockfish never show it, because nobody plays it there. */

import type { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare, opposite, parseSquare } from 'chessops/util';
import type { EngineEval } from '../types.js';
import { capturedRole, takingGain } from './claimBoard.js';
import { chanceOf, mateFor } from './moveReason.js';
import { namedGain, ONLY_PAWNS, readMove } from './purposeReason.js';
import { doubleAttack } from './tactics.js';

/** Win chance that the capture has to cost. */
const MIN_COST = 10;
const MAX_MATE = 4;
/** Win chance of a lost position. */
const LOST = 12;

/** In a lost position, no capture costs much win chance any more. */
const isCostly = (before: number, after: number, takesPiece: boolean): boolean => before - after >= (after < LOST && takesPiece ? 1 : MIN_COST);

/** The capture that looks best on the board, by what it takes and what comes back on that square. */
function naturalCapture(pos: Chess, bestUci: string | undefined): NormalMove | null {
  let found: { move: NormalMove; gain: number } | null = null;
  const squares = new Set([...pos.allDests().values()].flatMap((dests) => [...dests].filter((to) => pos.board.has(to) && !pos.board[pos.turn].has(to))));
  for (const to of squares) {
    if (bestUci?.slice(2, 4) === makeSquare(to)) continue;
    const gain = takingGain(pos, to);
    if (gain < 1 || (found && gain <= found.gain)) continue;
    const from = [...pos.allDests()].filter(([, dests]) => dests.has(to)).map(([square]) => square);
    const [cheapest] = from.sort((a, b) => valueAt(pos, a) - valueAt(pos, b));
    const promotes = pos.board.getRole(cheapest) === 'pawn' && (to < 8 || to >= 56);
    if (!promotes) found = { move: { from: cheapest, to }, gain };
  }
  return found?.move ?? null;
}

/** Whether the opponent could already make this capture or promotion before the natural capture. */
function wasPossible(pos: Chess, reply: NormalMove): boolean {
  if (!pos.board.has(reply.to) && !reply.promotion) return false;
  const turned = pos.clone();
  turned.turn = opposite(pos.turn);
  return turned.isLegal(reply);
}

const ORDER = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
const valueAt = (pos: Chess, square: number): number => ORDER.indexOf(pos.board.getRole(square)!);

/** "If Black takes the pawn on a5 with bxa5, Nxc5+ wins the queen." Null when no natural capture fails. */
export async function findRefutedCapture(pos: Chess, scores: Pick<EngineEval, 'pvs'>, search: (fen: string) => Promise<EngineEval | null>): Promise<string | null> {
  const [best] = scores.pvs;
  const move = best && naturalCapture(pos, best.moves[0]);
  if (!move) return null;
  const taker = pos.turn;
  const next = pos.clone();
  next.play(move);
  if (next.isEnd()) return null;
  const answer = await search(makeFen(next.toSetup()));
  const [pv] = answer?.pvs ?? [];
  const reply = pv && readMove(next, pv.moves[0]);
  if (!answer || !reply || !isCostly(chanceOf(best.score, taker), chanceOf(pv.score, taker), capturedRole(pos, move) !== 'pawn')) return null;
  const start = `If ${taker === 'white' ? 'White' : 'Black'} takes the ${capturedRole(pos, move)} on ${makeSquare(move.to)} with ${makeSan(pos, move)}`;
  const san = makeSan(next, reply);
  const mate = mateFor(answer, next.turn);
  if (mate === 1) return `${start}, ${san} is checkmate.`;
  if (mate > 0) return mate <= MAX_MATE ? `${start}, ${san} leads to checkmate.` : null;
  // Taking back on the same square is no surprise, and what was already possible is not the fault of the capture
  if (reply.to === move.to || wasPossible(pos, reply)) return null;
  const gain = namedGain(next, pv.moves);
  // A quiet move can be the answer. Then only a won position proves it.
  if (!gain || ONLY_PAWNS.test(gain)) return chanceOf(pv.score, taker) < LOST ? `${start}, ${san} leaves ${taker === 'white' ? 'Black' : 'White'} winning.` : null;
  const target = pv.moves[2] ? parseSquare(pv.moves[2].slice(2, 4)) : undefined;
  const double = target === undefined ? null : doubleAttack(next, reply, target);
  return double ? `${start}, ${san} ${double}.` : `${start}, ${san} wins ${gain}.`;
}
