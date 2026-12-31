/** What the best reply leads to a few moves later, when that does not happen after the better move. For mistakes with a small reason or none. */

import type { Chess } from 'chessops/chess';
import type { Color, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile } from 'chessops/util';
import { balance, capturedRole, followLine, isEnPrise, type Line, takenAt } from './claimBoard.js';
import { withTurn } from './movePurpose.js';
import { isolatedPawns, passedPawns, rowFor } from './pawnFeatures.js';

const MIN_PLIES = 3;
const MAX_PLIES = 9;
/** With fewer pawns, every pawn is alone. */
const MIN_PAWNS = 5;

const nameOf = (side: Color): string => (side === 'white' ? 'White' : 'Black');
const hasQueen = (pos: Chess, side: Color): boolean => pos.board.pieces(side, 'queen').nonEmpty();

/** Nothing is being taken: the last move is quiet, and neither side can win a piece or a pawn right away. */
function isQuiet({ all, moves }: Line, count: number): boolean {
  const pos = all[count];
  const last = moves[count - 1];
  if (pos.isCheck() || pos.isEnd() || capturedRole(all[count - 1], last) || last.promotion) return false;
  const other = withTurn(pos, opposite(pos.turn));
  return ![...pos.board[other.turn]].some((square) => isEnPrise(pos, square)) && (other.isCheck() || ![...pos.board[pos.turn]].some((square) => isEnPrise(other, square)));
}

function lastQuiet(line: Line): number | null {
  for (let count = Math.min(MAX_PLIES, line.moves.length); count >= MIN_PLIES; count--) if (isQuiet(line, count)) return count;
  return null;
}

/** The pawns that still stand near the king, on its own file and the two beside it. */
function coverOf(pos: Chess, side: Color): number {
  const king = pos.board.kingOf(side)!;
  return [...pos.board.pieces(side, 'pawn')].filter((square) => Math.abs(squareFile(square) - squareFile(king)) <= 1 && rowFor(square, side) <= 3).length;
}

/** Two pawns side by side in the centre, on the fourth row or further, with nothing against them. */
function centrePawns(pos: Chess, side: Color): [Square, Square] | null {
  const isFar = (owner: Color) => (square: Square): boolean => rowFor(square, owner) >= 3 && [2, 3, 4, 5].includes(squareFile(square));
  if ([...pos.board.pieces(opposite(side), 'pawn')].some((square) => isFar(opposite(side))(square) && [3, 4].includes(squareFile(square)))) return null;
  const pawns = [...pos.board.pieces(side, 'pawn')].filter(isFar(side));
  const left = pawns.find((square) => pawns.includes(square + 1) && [square, square + 1].some((one) => [3, 4].includes(squareFile(one))));
  return left === undefined ? null : [left, left + 1];
}

/** Pieces that had to go back, not counting the king and captures. */
function retreats({ all, moves }: Line, count: number, side: Color): number {
  const back = moves.slice(0, count).filter(({ from, to }, i) => all[i].turn === side && !['pawn', 'king'].includes(all[i].board.getRole(from)!) && !capturedRole(all[i], moves[i]) && rowFor(to, side) < rowFor(from, side));
  return new Set(back.map(({ from }) => from)).size;
}

/** The pawn or piece that falls and that nobody takes back for. */
function wonPiece(before: Chess, line: Line, count: number, winner: Color): string | null {
  const start = line.all[0];
  const loser = opposite(winner);
  const net = balance(line.all[count], winner) - balance(before, winner);
  if (net !== 1) return net === 2 ? 'two pawns' : null;
  // The pawn that a reader sees on the board now, when only one of its pawns falls
  const fallen = line.moves.slice(0, count).flatMap((move, i) => (line.all[i].turn === winner && capturedRole(line.all[i], move) === 'pawn' ? [takenAt(line.all[i], move)] : []));
  const [square] = fallen;
  // The best reply takes it, so the text has said that already
  const first = line.moves[0];
  if (fallen.length === 1 && capturedRole(start, first) === 'pawn') return null;
  return fallen.length === 1 && start.board.getRole(square) === 'pawn' && start.board[loser].has(square) ? `the pawn on ${makeSquare(square)}` : 'a pawn';
}

/** The pawns that a side pushes on the wing of the other king, when the two kings stand on different wings. */
function stormMoves({ all, moves }: Line, side: Color): number {
  const pushes = moves.slice(0, MAX_PLIES).filter((move, i) => {
    const pos = all[i];
    const [own, other] = [squareFile(pos.board.kingOf(side)!), squareFile(pos.board.kingOf(opposite(side))!)];
    const isApart = (own >= 5 && other <= 2) || (own <= 2 && other >= 5);
    const isSameWing = other >= 5 ? squareFile(move.to) >= 5 : squareFile(move.to) <= 2;
    return isApart && isSameWing && pos.turn === side && pos.board.pawn.has(move.from) && !capturedRole(pos, move) && rowFor(pos.board.kingOf(opposite(side))!, opposite(side)) <= 1;
  });
  return pushes.some(({ to }) => rowFor(to, side) >= 3) ? pushes.length : 0;
}

/**
 * "White wins the pawn on b5". `next` is the position after the mistake, with the line from there.
 * `start` is the position before it, with the line of the better move.
 */
export function describeOutcome(start: Chess, bestLine: string[], next: Chess, replyLine: string[]): string | null {
  const [played, better] = [followLine(next, replyLine.slice(0, MAX_PLIES)), followLine(start, bestLine.slice(0, MAX_PLIES + 1))];
  const me = start.turn;
  const opponent = next.turn;
  const storm = hasQueen(next, opponent) && stormMoves(played, opponent) >= 2 && stormMoves(better, opponent) < 2 ? `${nameOf(opponent)} pushes the pawns towards the ${me} king` : null;
  const [count, other] = [lastQuiet(played), lastQuiet(better)];
  if (count === null || other === null) return storm;
  const [end, usual] = [played.all[count], better.all[other]];

  const won = wonPiece(start, played, count, opponent);
  if (won && balance(usual, me) >= balance(start, me)) return `${nameOf(opponent)} wins ${won}`;
  // Someone who is a pawn up has other things to be happy about
  if (balance(end, me) > balance(start, me)) return null;

  const isAtHome = (pos: Chess): boolean => rowFor(pos.board.kingOf(me)!, me) <= 1 && ![3, 4].includes(squareFile(pos.board.kingOf(me)!));
  if (storm) return storm;
  if (hasQueen(end, opponent) && isAtHome(next) && isAtHome(end) && coverOf(next, me) >= 2 && coverOf(end, me) === 0 && coverOf(usual, me) > 0) return `the pawns in front of the ${me} king are gone`;

  const fresh = (now: Square[], before: Square[], instead: Square[]): Square | undefined => (now.length > before.length && now.length > instead.length ? now.find((square) => !before.includes(square)) : undefined);
  const passer = fresh(passedPawns(end, opponent), passedPawns(next, opponent), passedPawns(usual, opponent));
  if (passer !== undefined && rowFor(passer, opponent) >= 3) return `${nameOf(opponent)} gets a passed pawn on ${makeSquare(passer)}`;

  const centre = centrePawns(end, opponent);
  if (centre && !centrePawns(next, opponent) && !centrePawns(usual, opponent)) return `${nameOf(opponent)} controls the centre with the pawns on ${makeSquare(centre[0])} and ${makeSquare(centre[1])}`;
  if (retreats(played, count, me) >= 2 && retreats(better, other, me) === 0) return `the pieces of ${nameOf(me)} are pushed back`;

  const alone = fresh(isolatedPawns(end, me), isolatedPawns(next, me), isolatedPawns(usual, me));
  return alone !== undefined && end.board.pieces(me, 'pawn').size() >= MIN_PAWNS && ![0, 7].includes(squareFile(alone)) ? `${nameOf(me)} is left with an isolated pawn on ${makeSquare(alone)}` : null;
}
