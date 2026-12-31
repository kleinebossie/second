/** What comes after a move that does nothing big itself: the next move of the same side in the line of Stockfish. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import { capturedRole, followLine, isEnPrise } from './claimBoard.js';
import { attackersOf, nameAt, type Purpose, type PurposeKind, purposesOf, roleAt, seenFrom, withTurn } from './movePurpose.js';

/** What a move has to do before it is worth to name it as the next step. */
const MIN_STEP_WEIGHT = 1.2;
/** These answer something, or every move does them, so they are no plan. */
const NO_STEP: PurposeKind[] = ['sacrifice', 'answers', 'saves', 'defends', 'trade', 'offers', 'air', 'unpins', 'king walk', 'hinders'];

const sees = (pos: Chess, text: string): boolean => [...text.matchAll(/(queen|rook|bishop|knight|pawn) on (\w\d)/g)].every(([, role, square]) => [...pos.board.occupied].some((at) => makeSquare(at) === square && roleAt(pos, at) === role));

/** " and prepares Ra8+": the piece that has just moved gives check next. The other side cannot take it there. */
export function nextCheck(pos: Chess, uciMoves: string[]): string {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 3));
  const [first, , second] = moves;
  if (!second || second.from !== first.to || all[1].isCheck() || all[2].isCheck() || pos.isLegal({ ...second, from: first.from }) || capturedRole(all[2], second)) return '';
  const alone = withTurn(all[1], pos.turn);
  return all[3].isCheck() && !isEnPrise(all[3], second.to) && !alone.isCheck() && alone.isLegal(second) ? ` and prepares ${makeSan(all[2], second)}` : '';
}

/** The next move can be played because of the first one: the piece itself goes on, or it stood in the way. */
function isEnabled(pos: Chess, first: NormalMove, second: NormalMove): boolean {
  if (second.from === first.to) return !pos.isLegal({ ...second, from: first.from });
  return !pos.isLegal(second) && (second.to === first.from || between(second.from, second.to).has(first.from));
}

function stepOf(pos: Chess, at: Chess, second: NormalMove): Purpose | undefined {
  return purposesOf(at, second).find(({ kind, text, weight }) => weight >= MIN_STEP_WEIGHT && !NO_STEP.includes(kind) && sees(pos, text));
}

/** The pawn or piece that only the king protected, and that we attack now that the king is gone. */
function leftBehind(before: Chess, after: Chess, king: NormalMove): string | undefined {
  const mine = after.turn;
  const left = [...seenFrom(before, king.from).intersect(before.board[before.turn])].find((square) => !seenFrom(after, king.to).has(square) && attackersOf(after, square, mine).length > 0 && attackersOf(after, square, opposite(mine)).length === 0);
  return left === undefined ? undefined : nameAt(after, left);
}

/** "forces the king to f8 and makes room for Rh3", for a check that wins nothing. Null when the check shows no plan. */
function describeCheck(pos: Chess, uciMoves: string[]): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 5));
  const [first, reply] = moves;
  if (!reply || roleAt(all[1], reply.from) !== 'king' || capturedRole(all[1], reply)) return null;
  const answers = [...all[1].allDests().values()].reduce((sum, dests) => sum + dests.size(), 0);
  const left = leftBehind(all[1], all[2], reply);
  if (left) return `drives the king away from the ${left}`;
  const isForced = answers === 1;
  const drives = isForced ? `forces the king to ${makeSquare(reply.to)}` : `drives the king away from ${makeSquare(reply.from)}`;
  // Rh3 can also come one move later
  const next = [2, 4].find((i) => moves[i] && !all[i].isCheck() && moves[i].to !== moves[i - 1].to && !capturedRole(all[i], moves[i]) && isEnabled(pos, first, moves[i]) && (i === 2 || pos.board.has(moves[i].from)) && !isEnPrise(all[i + 1], moves[i].to));
  if (next === undefined) return isForced ? drives : null;
  return `${drives} and ${moves[next].from === first.to ? 'prepares' : 'makes room for'} ${makeSan(all[next], moves[next])}`;
}

/** Follows the name of the move, like a purpose: "prepares Qc2, which attacks the pawn on g6". Null when the line shows no plan. */
export function followUp(pos: Chess, uciMoves: string[], played?: NormalMove): string | null {
  const { all, moves } = followLine(pos, uciMoves.slice(0, 3));
  const [first, reply, second] = moves;
  if (!first || !reply || capturedRole(pos, first)) return null;
  if (all[1].isCheck()) return describeCheck(pos, uciMoves);
  if (!second || all[2].isCheck() || second.to === reply.to || second.to === first.from || !all[2].board[pos.turn].has(first.to)) return null;
  const alone = withTurn(all[1], pos.turn);
  if (alone.isCheck() || !alone.isLegal(second) || !isEnabled(pos, first, second) || isEnPrise(all[3], second.to)) return null;
  // After the played move, the same step is there too
  if (played) {
    const other = pos.clone();
    other.play(played);
    const again = other.isEnd() ? null : withTurn(other, pos.turn);
    if (again && !again.isCheck() && again.isLegal(second)) return null;
  }
  // Out of danger first: then the next move shows no plan
  if (isEnPrise(withTurn(pos, opposite(pos.turn)), first.from)) return null;
  const step = stepOf(all[1], alone, second);
  if (step) return `prepares ${makeSan(all[2], second)}, which ${step.text}`;
  const isMinor = ['knight', 'bishop'].includes(roleAt(pos, first.from));
  return isMinor && second.from === first.to && seenFrom(all[3], second.to).intersects(all[3].board[opposite(pos.turn)]) ? `prepares ${makeSan(all[2], second)}` : null;
}
