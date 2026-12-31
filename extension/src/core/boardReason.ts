/** Reasons that a player sees on the board, and that the lines of Stockfish confirm: a trapped piece, an attack on the king, a centre that opens. */

import { kingAttacks, pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import type { NormalMove } from 'chessops/types';
import { makeSquare, opposite, squareFile } from 'chessops/util';
import { capturedRole, followLine, isEnPrise } from './claimBoard.js';
import { attackersOf, nameAt, roleAt, seenFrom } from './movePurpose.js';
import { piecesAtHome } from './pawnFeatures.js';
import { isTrapped } from './tactics.js';

const LONG_PIECES = ['queen', 'rook'];
const sideName = (pos: Chess): string => (pos.turn === 'white' ? 'White' : 'Black');

function play(pos: Chess, move: NormalMove): Chess {
  const next = pos.clone();
  next.play(move);
  return next;
}

/** Without its own piece on `blocker`, the piece gets away. */
function hasWayOut(pos: Chess, square: number, blocker: number): boolean {
  if (!pos.board[pos.turn].has(blocker) || roleAt(pos, blocker) === 'king') return false;
  const open = pos.clone();
  open.board.take(blocker);
  return !isTrapped(open, square);
}

/**
 * "traps the bishop on h5": the first move of the line attacks a piece without a safe square, and the line takes it.
 * It can still take a pawn before it falls. `blocker` is where the other side has just put a piece.
 */
export function findTrap(pos: Chess, uciMoves: string[], blocker?: number): { text: string; square: number } | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 5));
  const [first, reply, second] = moves;
  if (!first || !second || capturedRole(pos, first) || all[1].isCheck()) return null;
  const square = [...seenFrom(all[1], first.to).intersect(all[1].board[all[1].turn])].find((at) => ['queen', 'rook', 'bishop', 'knight'].includes(roleAt(all[1], at)) && isTrapped(all[1], at) && !isEnPrise(pos, at));
  if (square === undefined) return null;
  const isLost = reply.from === square ? second.to === reply.to : second.to === square;
  if (!isLost || !capturedRole(all[2], second)) return null;
  const isBlocked = blocker !== undefined && blocker !== square && seenFrom(all[1], square).has(blocker) && hasWayOut(all[1], square, blocker);
  return { square, text: `traps the ${nameAt(all[1], square)}${isBlocked ? `, because the ${nameAt(all[1], blocker)} blocks its way out` : ''}` };
}

/** "joins the knight on b5 in the attack on the king": both attack a square next to it, only the king guards that square, and the line goes on there. */
export function findKingAttack(pos: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 5));
  const [first] = moves;
  if (!first || ['pawn', 'king'].includes(roleAt(pos, first.from)) || capturedRole(pos, first) || all[1].isCheck() || isEnPrise(all[1], first.to)) return null;
  const me = pos.turn;
  if (pos.board.pieces(me, 'queen').isEmpty()) return null;
  const near = kingAttacks(all[1].board.kingOf(opposite(me))!).intersect(seenFrom(all[1], first.to)).diff(seenFrom(pos, first.from));
  const entry = [2, 4].map((i) => moves[i]?.to).find((to) => to !== undefined && near.has(to));
  if (entry === undefined || attackersOf(all[1], entry, opposite(me)).some((from) => roleAt(all[1], from) !== 'king')) return null;
  const helper = attackersOf(all[1], entry, me).find((from) => from !== first.to && roleAt(all[1], from) !== 'king');
  // Two small pieces do not make an attack
  if (helper === undefined || ![first.to, helper].some((from) => LONG_PIECES.includes(roleAt(all[1], from)))) return null;
  return `joins the ${nameAt(all[1], helper)} in the attack on the king`;
}

/** "challenges the pawn on d4 and opens the centre before White has castled" */
export function opensCentre(pos: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 5));
  const [first] = moves;
  if (!first || roleAt(pos, first.from) !== 'pawn' || capturedRole(pos, first)) return null;
  const other = all[1].turn;
  const target = [...pawnAttacks(pos.turn, first.to).intersect(all[1].board.pieces(other, 'pawn'))].find((square) => [3, 4].includes(squareFile(square)));
  const king = pos.board.kingOf(other)!;
  const canCastle = pos.castles.castlingRights.intersects(pos.board[other]);
  const isInMiddle = [3, 4].includes(squareFile(king)) && canCastle && !moves.some(({ from, to }, i) => i % 2 === 1 && from === king && pos.board[other].has(to));
  const isTraded = moves.some(({ to, from }, i) => i > 0 && ((to === target && from === first.to) || (to === first.to && from === target)));
  // An open centre only helps the side that has more pieces out
  const isAhead = piecesAtHome(pos, other).length - piecesAtHome(pos, pos.turn).length >= 2;
  if (target === undefined || !isAhead || !isInMiddle || !isTraded || pos.board.queen.size() < 2) return null;
  return `challenges the ${nameAt(all[1], target)} and opens the centre before ${sideName(all[1])} has castled`;
}

/** "attacks the knight on d5 and chases it to a6 with a3": two pawn moves in a row that gain time, until it stands on the edge. */
export function chasesToEdge(pos: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 4));
  const [first, away, again, last] = moves;
  if (!last || roleAt(pos, first.from) !== 'pawn' || roleAt(all[2], again.from) !== 'pawn' || roleAt(all[1], away.from) !== 'knight') return null;
  const isHit = (by: NormalMove, at: number): boolean => pawnAttacks(pos.turn, by.to).has(at);
  if (!isHit(first, away.from) || !isHit(again, away.to) || last.from !== away.to || ![0, 7].includes(squareFile(last.to)) || capturedRole(all[1], away) || capturedRole(all[3], last)) return null;
  return `attacks the ${nameAt(all[1], away.from)} and chases it to ${makeSquare(last.to)} with ${makeSquare(again.to)}`;
}

/** After the better move, the same reply does not trap that piece. */
export const isTrapAfter = (afterBest: Chess, reply: NormalMove, square: number): boolean => afterBest.isLegal(reply) && afterBest.board.has(square) && isTrapped(play(afterBest, reply), square);
