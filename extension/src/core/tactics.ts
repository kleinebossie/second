/** Why a move wins something: a double attack, a trapped piece, or a guard that is gone. Everything is read from the board. */

import { between } from 'chessops/attacks';
import type { Chess } from 'chessops/chess';
import type { NormalMove, Role, Square } from 'chessops/types';
import { makeSquare, opposite, parseSquare } from 'chessops/util';
import { PIECE_VALUES } from '../../../core/ts/src/facts.js';
import { capturedRole, isEnPrise, isUndefended, takingGain } from './claimBoard.js';
import { attackersOf, nameAt, pinnedTo, roleAt, seenFrom, skewerFrom, withTurn } from './movePurpose.js';

const worthOf = (role: Role): number => (role === 'king' ? 100 : PIECE_VALUES[role]);

const play = (pos: Chess, move: NormalMove): Chess => {
  const next = pos.clone();
  next.play(move);
  return next;
};

/** "attacks the king and the knight on c5 at once" or "gives check and uncovers an attack on the queen on d6", when one of the targets stands on `won`. */
export function doubleAttack(pos: Chess, move: NormalMove, won: Square): string | null {
  const after = play(pos, move);
  const me = pos.turn;
  if (after.isEnd() || isEnPrise(after, move.to)) return null;
  const line = skewerFrom(after, move.to);
  if (line && [line.front, line.behind].includes(won)) return line.text;
  const opponent = opposite(me);
  const isDirect = (square: Square): boolean => seenFrom(after, move.to).has(square);
  const isTarget = (square: Square): boolean => {
    // After castling, the rook stands on a square that was empty
    const attackers = attackersOf(after, square, me).filter((from) => from === move.to || !pos.board.has(from) || !seenFrom(pos, from).has(square));
    if (attackers.length === 0) return false;
    const role = roleAt(after, square);
    if (role === 'king') return true;
    return attackers.some((from) => worthOf(role) > worthOf(roleAt(after, from))) || (isUndefended(after, square) && (role !== 'pawn' || square === won));
  };
  const targets = [...after.board[opponent]].filter(isTarget).sort((a, b) => worthOf(roleAt(after, b)) - worthOf(roleAt(after, a)));
  if (targets.length < 2 || !targets.includes(won)) return null;
  const other = targets.find((square) => square !== won)!;
  const nameOf = (square: Square): string => (roleAt(after, square) === 'king' ? 'the king' : `the ${nameAt(after, square)}`);
  const pair = targets.filter((square) => square === won || square === other);
  const direct = pair.filter(isDirect);
  if (direct.length === 2) return `attacks ${pair.map(nameOf).join(' and ')} at once`;
  const [uncovered] = pair.filter((square) => !isDirect(square));
  if (direct.length === 0) return null;
  const hits = roleAt(after, direct[0]) === 'king' ? 'gives check' : `attacks ${nameOf(direct[0])}`;
  return `${hits} and uncovers ${roleAt(after, uncovered) === 'king' ? 'a check' : `an attack on ${nameOf(uncovered)}`}`;
}

/** The attacked piece is lost wherever it goes. `pos` is the position in which its owner moves. */
export function isTrapped(pos: Chess, square: Square): boolean {
  const role = pos.board.getRole(square);
  if (!role || role === 'pawn' || role === 'king' || !pos.board[pos.turn].has(square) || pos.isCheck()) return false;
  if (!isEnPrise(withTurn(pos, opposite(pos.turn)), square)) return false;
  return [...pos.dests(square)].every((to) => {
    const move = { from: square, to };
    const captured = capturedRole(pos, move);
    const next = play(pos, move);
    return !next.isEnd() && takingGain(next, to) > (captured ? worthOf(captured) : 0);
  });
}

/** "traps the knight on g5" when that is what an attack comes down to. */
export function nameTrap(text: string, start: Chess, move: NormalMove): string {
  const square = parseSquare(/^attacks the (?:queen|rook|bishop|knight) on (\w\d)$/.exec(text)?.[1] ?? '');
  return square !== undefined && isTrapped(play(start, move), square) ? text.replace('attacks', 'traps') : text;
}

/** "attacks the knight on g5, which has no safe square" */
export function sharpenAttack(text: string, after: Chess): string {
  const square = parseSquare(/^attacks the (?:queen|rook|bishop|knight) on (\w\d)$/.exec(text)?.[1] ?? '');
  return square !== undefined && isTrapped(after, square) ? `${text}, which has no safe square` : text;
}

/**
 * "now that the bishop has left e7": the reply was not possible, or not good, while the moved piece stood on its old square.
 * `target` is what the reply takes or attacks.
 */
export function departed(start: Chess, played: NormalMove, reply: NormalMove, target?: Square): string | null {
  const isCastling = start.board.getRole(played.from) === 'king' && start.board[start.turn].has(played.to);
  if (isCastling || start.isCheck() || reply.to === played.to) return null;
  const phrase = `now that the ${roleAt(start, played.from)} has left ${makeSquare(played.from)}`;
  const next = play(start, played);
  const passed = withTurn(start, next.turn);
  if (passed.isCheck()) return null;
  const pinned = pinnedTo(start, played.from, reply.from);
  if (pinned !== undefined && next.board[start.turn].has(played.to) && pinnedTo(next, played.to, reply.from) === undefined) {
    return `now that the ${roleAt(start, played.from)} no longer pins the ${nameAt(start, reply.from)}`;
  }
  const isLineOpened = between(reply.from, reply.to).has(played.from) || (target !== undefined && target !== reply.to && between(reply.to, target).has(played.from));
  if (isLineOpened && !between(reply.from, reply.to).has(played.to)) return phrase;
  const blocked = [...start.board[start.turn]].find((from) => from !== played.from && between(from, reply.to).has(played.to) && seenFrom(start, from).has(reply.to));
  if (blocked !== undefined && capturedRole(next, reply) !== undefined && isEnPrise(next, reply.to) && !(passed.isLegal(reply) && isEnPrise(passed, reply.to))) {
    return `now that the ${roleAt(start, played.from)} on ${makeSquare(played.to)} blocks the ${nameAt(start, blocked)}`;
  }
  // The moved piece watched the square of the reply, and nothing else does
  if (!passed.isLegal(reply) || !seenFrom(start, played.from).has(reply.to) || seenFrom(next, played.to).has(reply.to)) return null;
  if (capturedRole(next, reply) !== undefined) return isEnPrise(next, reply.to) && !isEnPrise(passed, reply.to) ? phrase : null;
  return attackersOf(next, reply.to, start.turn).length === 0 ? phrase : null;
}

/** The piece that the reply takes could already be taken before the move. */
export function wasHanging(start: Chess, played: NormalMove, reply: NormalMove): boolean {
  const passed = withTurn(start, opposite(start.turn));
  return !start.isCheck() && !passed.isCheck() && reply.to !== played.to && capturedRole(play(start, played), reply) !== undefined && passed.isLegal(reply) && isEnPrise(passed, reply.to);
}

/** The capture still wins the piece. When something can take back now, the threat is over. */
export const isStillThreat = (next: Chess, reply: NormalMove): boolean => capturedRole(next, reply) === undefined || isEnPrise(next, reply.to);

/** "The pawn on g2 is pinned and cannot take back." Null when something can, or when nothing even aims at the square. */
export function pinnedGuard(next: Chess, square: Square): string | null {
  const guards = attackersOf(next, square, next.turn).filter((from) => roleAt(next, from) !== 'king');
  if (guards.length !== 1 || next.isCheck() || [...next.allDests().values()].some((dests) => dests.has(square))) return null;
  return `The ${nameAt(next, guards[0])} is pinned and cannot take back.`;
}
