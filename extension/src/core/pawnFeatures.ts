/** Pawns and squares that matter in a quiet position. Everything is read from the board, without an engine. */

import { pawnAttacks } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { SquareSet } from 'chessops/squareSet';
import type { Color, Square } from 'chessops/types';
import { opposite, squareFile, squareRank } from 'chessops/util';

/** The row of a square as its own side counts it: 0 is the back row, 7 is where pawns promote. */
export const rowFor = (square: Square, side: Color): number => (side === 'white' ? squareRank(square) : 7 - squareRank(square));

export const fileSquares = (file: number): SquareSet => (file < 0 || file > 7 ? SquareSet.empty() : SquareSet.fromFile(file));
const neighborFiles = (square: Square): SquareSet => fileSquares(squareFile(square) - 1).union(fileSquares(squareFile(square) + 1));
export const squareInFront = (square: Square, side: Color): Square => square + (side === 'white' ? 8 : -8);

/** Pawns with no pawn of their own side on the files next to them. */
export function isolatedPawns(pos: Chess, side: Color): Square[] {
  const pawns = pos.board.pieces(side, 'pawn');
  return [...pawns].filter((square) => pawns.intersect(neighborFiles(square)).isEmpty());
}

/** Pawns that no own pawn can protect, and that cannot move up safely. */
export function backwardPawns(pos: Chess, side: Color): Square[] {
  const pawns = pos.board.pieces(side, 'pawn');
  const enemies = pos.board.pieces(opposite(side), 'pawn');
  return [...pawns].filter((square) => {
    const neighbors = [...pawns.intersect(neighborFiles(square))];
    const isLast = neighbors.length > 0 && neighbors.every((other) => rowFor(other, side) > rowFor(square, side));
    const isStopped = pawnAttacks(side, squareInFront(square, side)).intersects(enemies);
    return isLast && isStopped && rowFor(square, side) <= 3 && enemies.intersect(fileSquares(squareFile(square))).isEmpty();
  });
}

/** Pawns that no enemy pawn can stop anymore, from the middle of the board on. */
export function passedPawns(pos: Chess, side: Color): Square[] {
  const enemies = pos.board.pieces(opposite(side), 'pawn');
  return [...pos.board.pieces(side, 'pawn')].filter((square) => {
    const ahead = enemies.intersect(neighborFiles(square).union(fileSquares(squareFile(square))));
    return rowFor(square, side) >= 3 && ![...ahead].some((enemy) => rowFor(enemy, side) > rowFor(square, side));
  });
}

/** True for a square that an own pawn protects and that no enemy pawn can attack anymore. */
export function isStrongSquare(pos: Chess, square: Square, side: Color): boolean {
  const row = rowFor(square, side);
  if (row < 3 || row > 5 || squareFile(square) === 0 || squareFile(square) === 7) return false;
  const isHeld = pawnAttacks(opposite(side), square).intersects(pos.board.pieces(side, 'pawn'));
  const chasers = pos.board.pieces(opposite(side), 'pawn').intersect(neighborFiles(square));
  return isHeld && ![...chasers].some((pawn) => rowFor(pawn, side) > row);
}

/** Pawns right in front of a king that is still on its first two rows. */
export function kingShield(pos: Chess, side: Color): Square[] {
  const king = pos.board.kingOf(side)!;
  const row = rowFor(king, side);
  if (row > 1) return [];
  const near = fileSquares(squareFile(king)).union(neighborFiles(king));
  return [...pos.board.pieces(side, 'pawn').intersect(near)].filter((pawn) => rowFor(pawn, side) > row && rowFor(pawn, side) <= row + 2);
}

/** Knights and bishops that are still on the back row. */
export const piecesAtHome = (pos: Chess, side: Color): Square[] =>
  [...pos.board[side].intersect(pos.board.knight.union(pos.board.bishop))].filter((square) => rowFor(square, side) === 0);
