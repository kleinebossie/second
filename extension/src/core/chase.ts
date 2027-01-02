/** An attack on a piece that can simply leave is no threat to win it. What falls after it left is the point. */

import { between, ray } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import { makeSan } from 'chessops/san';
import type { NormalMove, Square } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import { balance, capturedRole, isEnPrise, type Line, takenAt } from './claimBoard.js';
import { purposesOf, withTurn } from './movePurpose.js';

export interface Chase {
  /** "attacks the rook on d4. When the rook leaves, White wins the pawn on a7 behind it with Bxa7" */
  deed: string;
  /** "the rook" */
  target: string;
  /** What falls after the piece left, and the number of plies that show it. */
  loot?: { role: string; plies: number };
}

/** Nobody follows a longer line. */
const MAX_PLIES = 7;

const nameOn = (pos: Chess, square: Square): string => `the ${pos.board.getRole(square)} on ${makeSquare(square)}`;

/** The side to move can bring this piece to a square where it is safe. */
const canLeave = (pos: Chess, square: Square): boolean =>
  [...pos.dests(square)].some((to) => {
    const next = pos.clone();
    next.play({ from: square, to });
    return !isEnPrise(next, to);
  });

/** What the attacking piece takes for good, after the attacked piece left. */
function findLoot({ all, moves }: Line, target: Square): { at: number; square: Square } | null {
  const side = all[0].turn;
  let hunter = moves[0].to;
  let hasLeft = false;
  for (let i = 1; i < Math.min(moves.length, MAX_PLIES); i++) {
    const move = moves[i];
    if (move.from === target) hasLeft = true;
    else if (move.to === hunter) return null;
    if (move.from !== hunter || all[i].turn !== side) continue;
    hunter = move.to;
    if (!capturedRole(all[i], move)) continue;
    const isSafe = !isEnPrise(all[i + 1], move.to) && moves[i + 1]?.to !== move.to;
    const square = takenAt(all[i], move);
    // A piece that only came there to help was not what the attack was for
    const wasThere = all[1].board.get(square)?.role === all[i].board.get(square)?.role && !moves.slice(1, i).some(({ to }) => to === square);
    return hasLeft && isSafe && wasThere && balance(all[i + 1], side) > balance(all[0], side) ? { at: i, square } : null;
  }
  return null;
}

/** Every attack of the first move in `line` that only looks like a threat, with the capture that it would threaten. */
export function findChases(line: Line): { san: string; role: string; deed: string }[] {
  const [start, pos] = line.all;
  if (!pos || pos.isCheck() || pos.isEnd()) return [];
  const free = withTurn(pos, start.turn);
  return [...free.allDests()].flatMap(([from, dests]) => [...dests.intersect(pos.board[pos.turn])].flatMap((to) => {
    const role = pos.board.getRole(to)!;
    const chase = findChase(line, { from, to }, `a ${role}`);
    return chase ? [{ san: makeSan(free, { from, to }), role, deed: chase.deed }] : [];
  }));
}

/**
 * `line` starts with the attack, and `take` is the capture that it would threaten. Null when the threat is real:
 * the piece is trapped, two pieces are attacked at once, or the capture wins something else.
 */
export function findChase(line: Line, take: NormalMove | undefined, prize: string): Chase | null {
  const [start, pos] = line.all;
  const [attack] = line.moves;
  if (!pos || !take || pos.isCheck() || pos.board.get(take.to)?.color !== pos.turn) return null;
  const role = pos.board.getRole(take.to)!;
  const isOwnAttack = take.from === attack.to;
  // Kh1 ends the pin of the pawn that attacks the knight. That is no discovered attack
  if (!isOwnAttack && !between(take.from, take.to).has(attack.from)) return null;
  if (role === 'pawn' || role === 'king' || !new RegExp(`^(?:the|an?) ${role}\\b(?! and )`).test(prize) || (!isOwnAttack && start.isLegal(take))) return null;
  if (purposesOf(start, attack).some(({ kind }) => ['fork', 'hits pinned', 'pins', 'mate threat'].includes(kind)) || !canLeave(pos, take.to)) return null;
  const target = `the ${role}`;
  const hit = `${isOwnAttack ? 'attacks' : 'uncovers an attack on'} ${nameOn(pos, take.to)}`;
  const loot = isOwnAttack ? findLoot(line, take.to) : null;
  if (!loot) return { deed: hit, target };
  const isBehind = ray(attack.to, take.to).has(loot.square) && between(attack.to, loot.square).has(take.to);
  const taken = line.all[loot.at];
  const fallen = taken.board.getRole(loot.square)!;
  const side = start.turn === 'white' ? 'White' : 'Black';
  return { deed: `${hit}. When ${target} leaves, ${side} wins ${nameOn(taken, loot.square)}${isBehind ? ' behind it' : ''} with ${makeSan(taken, line.moves[loot.at])}`, target, loot: { role: fallen, plies: loot.at + 1 } };
}
